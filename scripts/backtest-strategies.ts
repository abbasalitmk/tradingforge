/**
 * Backtest every cash intraday strategy with the real engine on Upstox 5-minute history, and rank them.
 *
 *   npm run backtest -- fetch  [from] [to]   prices of the 330 most traded Nifty 500 stocks (public API, no token);
 *                                            run it again later and it only adds the new days, today included
 *   npm run backtest -- run    [workers]     replay; saves after every day and continues where it stopped. May start
 *                                            during the fetch: each group of stocks waits for its own prices
 *   npm run backtest -- status               progress of fetch and run
 *   npm run backtest -- rank                 ranking, also written to data/backtest/ranking.json. With
 *                                            data/backtest/own-ranking.json (`.paperRanking` of the same GET) the
 *                                            system's own closed trades count too, one for one
 *
 * Each strategy is tested alone as the one that finds the trade, with every rule of `decide()` on and all other
 * strategies voting, as live. Entry at the next bar's open; exit as the engine does (target, stop, stop 0.4R behind
 * from +1R, 15:05); charges and slippage 0.14%. Claude is not part of it: it costs money and sees more than prices.
 * Known limit: the universe is chosen by turnover over the whole period, so it knows which stocks stayed liquid.
 * `data/backtest/config.json` holds the equity settings to test with (`.auto` of GET /engines/equity/analysis).
 */
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { Candle, Clock } from '@tradeforger/core';
import { fetchMasterRows, parseEquities } from '@tradeforger/fno';
import { STRATEGY_CATALOG, sectorOf } from '@tradeforger/strategy';
import { DEFAULT_AUTO, LiveAnalyzer, type AutoConfig, type ClosedBarCacheEntry, type DecisionContext, type Target } from '../apps/engine/src/live.ts';

const DIR = process.env.BT_DIR ?? new URL('../data/backtest/', import.meta.url).pathname;
const BARS = `${DIR}bars/`;
const OUT = `${DIR}out/`;
const STOCKS = 330;
const PARTS = 12;
const WARM_DAYS = 14;
const COST = 0.0014;
const BAR = 300_000;
const NIFTY = { symbol: 'NIFTY', key: 'NSE_INDEX|Nifty 50' };

type Raw = [ts: number, o: number, h: number, l: number, c: number, v: number];
interface Stock { readonly symbol: string; readonly key: string }
interface Row { d: string; s: string; m: number; side: 'BUY' | 'SELL'; id: string; q: number; ok: boolean; r: number; nifty: boolean; bl?: string[] }

const json = <T>(f: string): T => JSON.parse(readFileSync(DIR + f, 'utf8')) as T;
/** Whole or not at all: a full disk or a stopped process never leaves half a file behind. */
const save = (f: string, data: string | Buffer): void => { writeFileSync(`${DIR}${f}.tmp`, data); renameSync(`${DIR}${f}.tmp`, DIR + f); };
const dayOf = (ts: number): string => new Date(ts + 19_800_000).toISOString().slice(0, 10);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// ───────────────────────────── prices ─────────────────────────────

let slot = 0;
/** 4 requests a second, inside Upstox's limit. */
async function candles(key: string, unit: string, from: string, to: string): Promise<Raw[]> {
  for (let attempt = 0; attempt < 8; attempt++) {
    slot = Math.max(slot + 250, Date.now());
    await sleep(slot - Date.now());
    try {
      const path = to === 'intraday' ? `intraday/${encodeURIComponent(key)}/${unit}` : `${encodeURIComponent(key)}/${unit}/${to}/${from}`;
      const r = await fetch(`https://api.upstox.com/v3/historical-candle/${path}`,
        { headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(20_000) });
      if (r.status === 429) { slot = Date.now() + 15_000 * (attempt + 1); continue; }
      if (r.status === 400 || r.status === 404) return [];
      if (!r.ok) continue;
      const rows = ((await r.json()) as { data: { candles: [string, number, number, number, number, number][] } }).data.candles;
      return rows.map((c): Raw => [Date.parse(c[0]), c[1], c[2], c[3], c[4], c[5]]).reverse();
    } catch { await sleep(2_000); }
  }
  throw new Error(`no answer for ${key} ${from}`);
}

/** Upstox gives at most a month of 5-minute bars a request. */
function months(from: string, to: string): [string, string][] {
  const out: [string, string][] = [];
  for (let a = Date.parse(from); a <= Date.parse(to); a += 28 * 86_400_000) out.push([new Date(a).toISOString().slice(0, 10), new Date(Math.min(a + 27 * 86_400_000, Date.parse(to))).toISOString().slice(0, 10)]);
  return out;
}

async function pool<T>(items: readonly T[], n: number, work: (x: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) await work(items[i++]!); }));
}

async function fetchAll(from: string, to: string): Promise<void> {
  mkdirSync(BARS, { recursive: true });
  if (!existsSync(`${DIR}universe.json`)) {
    const listed = parseEquities(await fetchMasterRows()).filter((e) => sectorOf(e.symbol) !== null);
    const turnover: (Stock & { cr: number })[] = [];
    await pool(listed, 8, async (e) => {
      const d = await candles(e.instrumentKey, 'days/1', from, to);
      const t = d.map((x) => (x[4] * x[5]) / 1e7).sort((a, b) => a - b);
      turnover.push({ symbol: e.symbol, key: e.instrumentKey, cr: t[t.length >> 1] ?? 0 });
      if (turnover.length % 25 === 0) save('fetch.json', JSON.stringify({ step: 'choosing stocks', done: turnover.length, of: listed.length, at: Date.now() }));
    });
    save('universe.json', JSON.stringify(turnover.sort((a, b) => b.cr - a.cr).slice(0, STOCKS)));
  }
  const all: Stock[] = [NIFTY, ...json<Stock[]>('universe.json')];
  const started = Date.now();
  const have = all.filter((s) => existsSync(`${BARS}${s.symbol}.gz`)).length;
  let done = have;
  await pool(all.filter((s) => !existsSync(`${BARS}${s.symbol}.gz`)), 8, async (s) => {
    const bars: Raw[] = [];
    for (const [a, b] of months(from, to)) bars.push(...await candles(s.key, 'minutes/5', a, b));
    save(`bars/${s.symbol}.gz`, gzipSync(JSON.stringify(bars)));
    done++;
    save('fetch.json', JSON.stringify({ step: 'prices', done, of: all.length, at: Date.now(), msEach: (Date.now() - started) / (done - have) }));
  });
  // Days since the last fetch, and today: the history only has closed days.
  let topped = 0;
  await pool(all, 8, async (s) => {
    const bars = JSON.parse(gunzipSync(readFileSync(`${BARS}${s.symbol}.gz`)).toString('utf8')) as Raw[];
    const last = bars.at(-1)?.[0] ?? 0;
    if (last && dayOf(last) < to) {
      const fresh: Raw[] = [];
      const isToday = to === dayOf(Date.now());
      // The history has no bars of today, so a stock that has yesterday's needs one request only.
      if (!isToday || Date.parse(to) - Date.parse(dayOf(last)) > 86_400_000) for (const [a, b] of months(dayOf(last + 86_400_000), to)) fresh.push(...await candles(s.key, 'minutes/5', a, b));
      if (isToday) fresh.push(...await candles(s.key, 'minutes/5', '', 'intraday'));
      const add = [...new Map(fresh.filter((x) => x[0] > last).map((x) => [x[0], x])).values()].sort((x, y) => x[0] - y[0]);
      if (add.length) save(`bars/${s.symbol}.gz`, gzipSync(JSON.stringify([...bars, ...add])));
    }
    if (++topped % 10 === 0) save('fetch.json', JSON.stringify({ step: 'newest days', done: topped, of: all.length, at: Date.now() }));
  });
  save('fetch.json', JSON.stringify({ step: 'prices', done: all.length, of: all.length, at: Date.now(), finished: true }));
}

// ───────────────────────────── replay ─────────────────────────────

const loadBars = (symbol: string): Candle[] => (JSON.parse(gunzipSync(readFileSync(`${BARS}${symbol}.gz`)).toString('utf8')) as Raw[])
  .filter(([ts]) => { const min = ((ts + 19_800_000) % 86_400_000) / 60_000; return min >= 555 && min < 930; })
  .map(([ts, open, high, low, close, volume]) => ({ ts, open, high, low, close, volume }));

const tradingDays = (): string[] => {
  const n = new Map<string, number>();
  for (const b of loadBars(NIFTY.symbol)) { const d = dayOf(b.ts); n.set(d, (n.get(d) ?? 0) + 1); }
  return [...n].filter(([, c]) => c >= 70).map(([d]) => d).sort();
};

/** A group's stocks: neighbours in turnover, so a group is ready as soon as its share of the fetch is. */
const group = (part: number): Stock[] => { const u = json<Stock[]>('universe.json'); const n = Math.ceil(u.length / PARTS); return u.slice(part * n, (part + 1) * n); };

/** What the trade made in R, entered at the open of the first bar in `after`. Null when the open is already past a level. */
function outcome(side: 'BUY' | 'SELL', stop: number, target: number, after: readonly Candle[], squareOff: number): number | null {
  const s = side === 'BUY' ? 1 : -1;
  const entry = after[0]?.open;
  if (entry === undefined || after[0]!.ts >= squareOff) return null;
  const risk = (entry - stop) * s;
  const reach = (target - entry) * s;
  if (risk <= 0 || reach <= 0) return null;
  let cur = stop;
  let best = entry;
  let out: number | null = null;
  let last = entry;
  for (const [i, b] of after.entries()) {
    if (b.ts >= squareOff) { last = b.open; break; }
    const [against, inFavour] = s > 0 ? [b.low, b.high] : [b.high, b.low];
    if ((against - cur) * s <= 0) { out = ((i === 0 || (b.open - cur) * s > 0 ? cur : b.open) - entry) * s; break; }
    if ((inFavour - entry) * s >= reach) { out = reach; break; }
    best = s > 0 ? Math.max(best, inFavour) : Math.min(best, inFavour);
    if ((best - entry) * s >= risk) cur = s > 0 ? Math.max(cur, best - 0.4 * risk) : Math.min(cur, best + 0.4 * risk);
    last = b.close;
  }
  return ((out ?? (last - entry) * s) - COST * entry) / risk;
}

function worker(part: number): void {
  const file = `${OUT}${String(part).padStart(2, '0')}.jsonl`;
  const finished = new Set(existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => (JSON.parse(l) as { day: string }).day) : []);
  const ids = STRATEGY_CATALOG.filter((d) => d.style === 'INTRADAY' && !d.fnoOnly && !d.voteOnly).map((d) => d.id);
  const everyId = STRATEGY_CATALOG.map((d) => d.id);
  const base: AutoConfig = { ...DEFAULT_AUTO, ...(existsSync(`${DIR}config.json`) ? json<Partial<AutoConfig>>('config.json') : {}), enabled: true, offStrategies: [] };
  const alone = new Map(ids.map((id) => [id, { ...base, offStrategies: everyId.filter((x) => x !== id) }]));
  const stocks = group(part);
  const bars = new Map(stocks.map((s) => [s.key, loadBars(s.symbol)]));
  const daily = new Map([...bars].map(([k, list]): [string, Candle[]] => {
    const d = new Map<string, { ts: number; open: number; high: number; low: number; close: number; volume: number }>();
    for (const b of list) {
      const key = dayOf(b.ts);
      const x = d.get(key);
      if (!x) d.set(key, { ...b, ts: Date.parse(`${key}T00:00:00+05:30`) });
      else { x.high = Math.max(x.high, b.high); x.low = Math.min(x.low, b.low); x.close = b.close; x.volume += b.volume; }
    }
    return [k, [...d.values()]];
  }));
  const nifty = loadBars(NIFTY.symbol);
  const days = tradingDays();
  for (const [n, day] of days.entries()) {
    if (n < WARM_DAYS || finished.has(day)) continue;
    const t0 = Date.now();
    const start = Date.parse(`${day}T00:00:00+05:30`);
    const from = Date.parse(`${days[n - 5]}T00:00:00+05:30`);
    const squareOff = start + 905 * 60_000;
    const window = (list: readonly Candle[]): Candle[] => list.filter((b) => b.ts >= from && b.ts < start + 86_400_000);
    const prior = new Map([...daily].map(([k, l]) => [k, l.filter((x) => x.ts < start)]));
    const today = new Map([...bars].map(([k, l]) => [k, window(l)]));
    // As the stock finder: enough money traded (14-day average) and a price between 50 and 3,000 rupees.
    const live = stocks.filter((s) => {
      const p = prior.get(s.key)!.slice(-WARM_DAYS);
      const close = p.at(-1)?.close ?? 0;
      return p.length === WARM_DAYS && close >= 50 && close <= 3000 && p.reduce((a, x) => a + x.close * x.volume, 0) / p.length >= 30e7 && today.get(s.key)!.some((b) => b.ts > start);
    });
    let now = 0;
    const clock = { now: () => new Date(now), ms: () => now } as Clock;
    const closedOf = (list: readonly Candle[]): Candle[] => { let i = list.length; while (i > 0 && list[i - 1]!.ts + BAR > now) i--; return list.slice(0, i); };
    let at = -1;
    const cache = new Map<string, Candle[]>();
    const closed = (k: string): Candle[] => {
      if (at !== now) { cache.clear(); at = now; }
      let v = cache.get(k);
      if (!v) cache.set(k, v = closedOf(today.get(k)!));
      return v;
    };
    const index = window(nifty);
    const src = { intraday: closed, partial: () => null, daily: (k: string) => prior.get(k)!, ltp: (k: string) => closed(k).at(-1)?.close ?? null, market: () => closedOf(index) };
    const shared = new Map<string, ClosedBarCacheEntry>();
    const all = new LiveAnalyzer(clock, src, shared);
    const each = new Map(ids.map((id) => [id, new LiveAnalyzer(clock, src, shared)]));
    const ctx: DecisionContext = { mode: 'LIVE', approved: () => false, paperLive: () => false, entriesToday: 0 };
    const seen = new Set<string>();
    const rows: Row[] = [];
    for (let m = 565; m < 870; m += 5) {
      now = start + m * 60_000 + 6_000;
      const targets = live.map((s): Target => {
        const b = closed(s.key).filter((x) => x.ts > start);
        const pc = prior.get(s.key)!.at(-1)!.close;
        const ltp = b.at(-1)?.close ?? pc;
        const hi = Math.max(ltp, ...b.map((x) => x.high));
        const lo = Math.min(ltp, ...b.map((x) => x.low));
        return { instrumentKey: s.key, symbol: s.symbol, fnoUnderlying: false, cashTradeable: true, dayMovePct: (ltp / pc - 1) * 100, dayRangePct: ((hi - lo) / ltp) * 100 };
      });
      const byKey = new Map(targets.map((t) => [t.instrumentKey, t]));
      const firing = new Map<string, Target[]>();
      for (const a of all.analyze(targets, {}, undefined, base, ctx)) {
        for (const v of a.votes) if (v.signal && alone.has(v.strategyId)) firing.set(v.strategyId, [...(firing.get(v.strategyId) ?? []), byKey.get(a.instrumentKey)!]);
      }
      for (const [id, tt] of firing) {
        for (const a of each.get(id)!.analyze(tt, {}, undefined, alone.get(id)!, ctx)) {
          for (const x of a.setups) {
            if (x.style !== 'INTRADAY' || x.primaryStrategyId !== id) continue;
            const ok = x.blockers.length === 0;
            const key = `${a.symbol}|${x.side}|${id}|${ok}`;
            if (seen.has(key)) continue;
            const r = outcome(x.side, x.stopLoss, x.target, today.get(a.instrumentKey)!.filter((b) => b.ts >= start + m * 60_000), squareOff);
            if (r === null) continue;
            seen.add(key);
            rows.push({ d: day, s: a.symbol, m, side: x.side, id, q: x.quality, ok, r: Math.round(r * 1000) / 1000, nifty: x.confirmFor?.some((c) => c !== 'UNRANKED') ?? false, ...(ok ? {} : { bl: x.blockers.map((b) => b.slice(0, 40)) }) });
          }
        }
      }
    }
    appendFileSync(file, `${JSON.stringify({ day, ms: Date.now() - t0, stocks: live.length, rows })}\n`);
  }
}

async function run(workers: number): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  save('run.json', JSON.stringify({ workers, startedAt: Date.now(), pid: process.pid }));
  const failed: number[] = [];
  await pool(Array.from({ length: PARTS }, (_, i) => i), workers, async (part) => {
    while (![NIFTY, ...group(part)].every((s) => existsSync(`${BARS}${s.symbol}.gz`))) await sleep(3_000);
    const code = await new Promise<number>((done) => {
      spawn('nice', ['-n', '10', process.execPath, '--experimental-strip-types', '--no-warnings', new URL(import.meta.url).pathname, 'worker', String(part)], { stdio: 'inherit' })
        .on('exit', (c) => done(c ?? 1));
    });
    if (code !== 0) failed.push(part + 1);
  });
  if (failed.length) throw new Error(`groups ${failed.join(', ')} stopped early: run the same command again to continue`);
  console.log('run finished');
}

// ───────────────────────────── progress and ranking ─────────────────────────────

const bar = (p: number): string => '█'.repeat(Math.round(p * 20)).padEnd(20, '░');
interface DayLine { day: string; ms: number; stocks: number; rows: Row[] }
const results = (): Map<string, DayLine[]> => new Map((existsSync(OUT) ? readdirSync(OUT) : []).filter((f) => f.endsWith('.jsonl')).sort()
  .map((f) => [f, readFileSync(OUT + f, 'utf8').split('\n').flatMap((l) => { try { return l ? [JSON.parse(l) as DayLine] : []; } catch { return []; } })]));

function status(): void {
  if (existsSync(`${DIR}fetch.json`)) {
    const f = json<{ step: string; done: number; of: number; at: number; msEach?: number }>('fetch.json');
    const left = f.msEach ? ` · about ${Math.ceil(((f.of - f.done) * f.msEach) / 60_000)} min left` : '';
    console.log(`1. Prices    ${bar(f.done / f.of)} ${f.done}/${f.of} (${f.step})${f.done < f.of ? left : ' done'}`);
  }
  if (!existsSync(`${DIR}run.json`)) return;
  const { workers, pid } = json<{ workers: number; pid: number }>('run.json');
  if (!existsSync(`${BARS}${NIFTY.symbol}.gz`)) return;
  const days = tradingDays().length - WARM_DAYS;
  const parts = results();
  const all = [...parts.values()].flat();
  const count = (i: number): number => parts.get(`${String(i).padStart(2, '0')}.jsonl`)?.length ?? 0;
  const p = all.length / (days * PARTS);
  let alive = true;
  try { process.kill(pid, 0); } catch { alive = false; }
  const recent = all.slice().sort((x, y) => x.day.localeCompare(y.day)).map((x) => x.ms);
  const left = recent.length ? ((days * PARTS - all.length) * (recent.reduce((a, x) => a + x, 0) / recent.length)) / workers : 0;
  console.log(`2. Backtest  ${bar(p)} ${Math.floor(p * 100)}% · ${days} days × ${PARTS} stock groups · ${p >= 1 ? 'done' : alive ? `about ${Math.ceil(left / 60_000)} min of work left` : 'STOPPED: run it again to continue'}`);
  for (let i = 0; i < PARTS; i++) console.log(`   group ${String(i + 1).padStart(2)}  ${bar(count(i) / days)} ${count(i)}/${days} days`);
}

/** Trades a strategy's general record counts for, against its own trades that passed every rule. */
const PRIOR_TRADES = 50;
function rank(saveToEngine: boolean): void {
  const lines = [...results().values()].flat();
  const every = lines.flatMap((l) => l.rows);
  const rows = every.filter((r) => r.ok);
  const own = new Map((existsSync(`${DIR}own-ranking.json`) ? json<{ strategyId: string; trades: number; expectancyR: number }[]>('own-ranking.json') : []).map((r) => [r.strategyId, r]));
  const days = [...new Set(lines.map((l) => l.day))].sort();
  const cut = [days[Math.floor(days.length / 3)]!, days[Math.floor((days.length * 2) / 3)]!];
  const third = (d: string): number => (d < cut[0]! ? 0 : d < cut[1]! ? 1 : 2);
  const mean = (v: readonly number[]): number | null => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
  const pooled = mean(rows.map((r) => r.r)) ?? 0;
  const pooledAll = mean(every.map((r) => r.r)) ?? 0;
  const list = [...new Set(every.map((r) => r.id))].map((id) => {
    const signals = every.filter((r) => r.id === id).map((r) => r.r);
    const x = rows.filter((r) => r.id === id);
    const avg = mean(x.map((r) => r.r));
    const byDay = new Map<string, number>();
    for (const r of x) byDay.set(r.d, (byDay.get(r.d) ?? 0) + r.r - avg!);
    const won = x.filter((r) => r.r > 0);
    const lost = -x.filter((r) => r.r <= 0).reduce((a, r) => a + r.r, 0);
    const mine = own.get(id);
    // Few trades say little. The rest is judged by how all the strategy's signals did, blocked ones included,
    // against all signals of all strategies: 2 lucky trades do not outrank 276.
    const prior = pooled + (mean(signals)! - pooledAll) * (signals.length / (signals.length + PRIOR_TRADES));
    const backtestR = ((avg ?? 0) * x.length + prior * PRIOR_TRADES) / (x.length + PRIOR_TRADES);
    const ownTrades = mine?.trades ?? 0;
    return {
      id, trades: x.length, avgR: avg, se: x.length ? Math.sqrt([...byDay.values()].reduce((a, v) => a + v * v, 0)) / x.length : null, winPct: x.length ? (won.length / x.length) * 100 : null,
      profitFactor: lost > 0 ? won.reduce((a, r) => a + r.r, 0) / lost : null,
      thirds: [0, 1, 2].map((t) => { const y = x.filter((r) => third(r.d) === t).map((r) => r.r); return { trades: y.length, avgR: mean(y) }; }),
      signals: signals.length, signalAvgR: mean(signals)!, ownTrades, ownAvgR: ownTrades ? mine!.expectancyR : null, backtestR,
      // As the engine ranks (`paperLiveRanking`): the system's own trades, the backtest counting for 50 of them.
      score: (ownTrades * (mine?.expectancyR ?? 0) + PRIOR_TRADES * backtestR) / (ownTrades + PRIOR_TRADES),
    };
  }).sort((a, b) => b.score - a.score);
  save('ranking.json', JSON.stringify({ at: Date.now(), from: days[0], to: days.at(-1), days: days.length, cut, pooled, trades: rows.length, signals: every.length, pooledAll, list }, null, 1));
  if (saveToEngine) {
    const r3 = (v: number): string => v.toFixed(3);
    writeFileSync(new URL('../apps/engine/src/backtest-ranking.ts', import.meta.url), `/**
 * Written by \`npm run backtest -- rank save\`: do not edit by hand. How each cash intraday strategy did on the
 * most traded NSE stocks, every rule of \`decide\` applied, charges paid, without Claude. See docs/BACKTEST-2026.md.
 *
 * \`trades\` and \`avgR\`: the trades that passed every rule. \`r\`: that average, pulled toward how all the
 * strategy's signals did when it had few trades. This is what the ranking uses.
 */
export interface BacktestResult { readonly trades: number; readonly avgR: number | null; readonly r: number }
export const BACKTEST = { from: '${days[0]}', to: '${days.at(-1)}', days: ${days.length}, trades: ${rows.length}, avgR: ${r3(pooled)} } as const;
export const BACKTEST_RESULTS: Readonly<Record<string, BacktestResult>> = {
${[...list].sort((a, b) => b.backtestR - a.backtestR).map((l) => `  ${l.id}: { trades: ${l.trades}, avgR: ${l.avgR === null ? 'null' : r3(l.avgR)}, r: ${r3(l.backtestR)} },`).join('\n')}
};
`);
    console.log('written to apps/engine/src/backtest-ranking.ts');
  }
  const f = (v: number | null): string => (v === null ? '  –  ' : `${v >= 0 ? '+' : ''}${v.toFixed(2)}`);
  console.log(`${days[0]} – ${days.at(-1)}, ${days.length} days, ${rows.length} trades that passed every rule, average ${f(pooled)}R; all ${every.length} signals ${f(pooledAll)}R`);
  console.log(`thirds: until ${cut[0]}, until ${cut[1]}, after`);
  for (const [i, l] of list.entries()) console.log(`${String(i + 1).padStart(2)}. ${l.id.padEnd(23)} score ${f(l.score)} | backtest ${f(l.avgR)} ±${l.se?.toFixed(2) ?? ' –  '} (${String(l.trades).padStart(3)}) win ${l.winPct?.toFixed(0) ?? '–'}% PF ${l.profitFactor?.toFixed(2) ?? '–'} | thirds ${l.thirds.map((t) => `${f(t.avgR)} (${t.trades})`).join(', ')} | own ${f(l.ownAvgR)} (${l.ownTrades}) | all signals ${f(l.signalAvgR)} (${l.signals})`);
  // A switched-off strategy makes no trades of its own, so only this test can show that it has turned positive.
  const off = existsSync(`${DIR}config.json`) ? json<{ offStrategies?: string[] }>('config.json').offStrategies ?? [] : [];
  for (const l of list.filter((x) => off.includes(x.id))) {
    const positive = l.trades >= 30 && (l.avgR ?? 0) > 0 && (l.thirds[2]!.avgR ?? 0) > 0;
    console.log(`switched off: ${l.id} ${f(l.avgR)}R (${l.trades}), latest third ${f(l.thirds[2]!.avgR)}R: ${positive ? 'POSITIVE, ask the owner to switch it on again' : 'still losing or too few trades, stays off'}`);
  }
}

const [cmd, a, b] = process.argv.slice(2);
mkdirSync(DIR, { recursive: true });
if (cmd === 'fetch') await fetchAll(a ?? '2026-01-01', b ?? new Date().toISOString().slice(0, 10));
else if (cmd === 'run') await run(Number(a ?? 6));
else if (cmd === 'worker') worker(Number(a));
else if (cmd === 'rank') rank(a === 'save');
else status();
