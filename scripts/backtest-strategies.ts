/**
 * The backtest, done as a trading desk would: the engine's own code on past prices, without Claude or any other AI.
 *
 *   npm run backtest -- fetch [from] [to]   prices from Upstox's public history; each month's stocks are chosen with
 *                                           what was known before it (`backtest-prices.ts`)
 *   npm run backtest -- run [workers]       the engine over every 5 minutes (`backtest-replay.ts`); continues where it stopped
 *   npm run backtest -- status              progress of both
 *   npm run backtest -- report              orders, costs and money (`backtest-trades.ts`, `backtest-money.ts`), old rules
 *                                           against the present ones, year by year
 *   npm run backtest -- rank [save]         ranking of the strategies; `save` writes it into the engine
 *
 * `data/backtest/pro/config.json` holds the equity settings to test with (`.auto` of GET /engines/equity/analysis) and
 * `own-ranking.json` its `.paperRanking`: the system's own closed trades then count one for one, the backtest as 50.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { breadthBlocker, lateEntryBlocker, type AutoConfig } from '../apps/engine/src/live.ts';
import { BACKTEST_RESULTS } from '../apps/engine/src/backtest-ranking.ts';
import { replayed, seenIn, type Seen } from './backtest-load.ts';
import { tradeDay, type Candidate, type Day } from './backtest-money.ts';
import { DIR, fetchAll, json, save } from './backtest-prices.ts';
import { settings, type Setup } from './backtest-replay.ts';
import { runAll, status } from './backtest-run.ts';
import { MONEY, filled, trade, type Fill, type NoFill } from './backtest-trades.ts';

/** The rules added on 2 Jan 2027, and the same engine without them. */
const RULES = { lateEntryFilter: true, buyBreadthFilter: true, recheckWaiting: true, retestMaxMin: 10 } as const;
const variants = (): Record<string, AutoConfig> => {
  const now = settings();
  return { now: { ...now, ...RULES }, before: { ...now, lateEntryFilter: false, buyBreadthFilter: false, recheckWaiting: false, retestMaxMin: 15 } };
};

/** The replay may have been made with a rule off: here it is applied with the engine's own function. */
function refusedNow({ x, before }: Seen, cfg: AutoConfig): boolean {
  const midnight = Date.parse(`${x.d}T00:00:00+05:30`);
  const today = before.filter((b) => b.ts > midnight);
  const setup = {
    style: 'INTRADAY' as const, side: x.side, primaryStrategyId: x.id, entry: x.e, atr: x.atr, dailyAtr: x.da, aboveVwapPct: x.br,
    closeBefore30: before.at(-7)?.close ?? null, dayHigh: Math.max(...today.map((b) => b.high)), dayLow: Math.min(...today.map((b) => b.low)),
  };
  return breadthBlocker(setup, 'EQ_INTRADAY', cfg) !== null || lateEntryBlocker(setup, 'EQ_INTRADAY', cfg) !== null;
}

interface Row { v: string; x: Setup; first: boolean; t: Fill | NoFill; twice: number | null }
/** Every setup of a month with what it made, under each set of rules; the money is done by the caller. */
function monthTrades(month: string): { rows: Row[]; seen: Map<string, Seen> } {
  const all = [...seenIn(month)];
  const key = (x: Setup, m = x.m): string => `${x.d}|${x.s}|${x.side}|${x.id}|${m}`;
  const rows: Row[] = [];
  for (const [v, cfg] of Object.entries(variants())) {
    const may = all.filter((s) => !refusedNow(s, cfg));
    const alive = new Set(may.map((s) => key(s.x)));
    const had = new Set<string>();
    for (const { x, after } of may) {
      const cancel = cfg.recheckWaiting ? (since: readonly unknown[]): boolean => !alive.has(key(x, x.m + since.length * 5)) : undefined;
      const t = trade(x, after, cfg, cancel ? { cancel } : {});
      const again = trade(x, after, cfg, { ...(cancel ? { cancel } : {}), costs: 2 });
      const k = `${x.d}|${x.s}|${x.side}|${x.id}`;
      rows.push({ v, x, first: !had.has(k), t, twice: filled(again) ? again.r : null });
      had.add(k);
    }
  }
  return { rows, seen: new Map(all.map((s) => [key(s.x), s])) };
}

type Small = { v: string; x: Setup; first: boolean; r: number | null; gross: number | null; twice: number | null; w: number | null };
/** Worker: results of the months for the ranking. */
function tradesOf(months: readonly string[]): void {
  for (const m of months) {
    save(`trades/${m}.json`, JSON.stringify(monthTrades(m).rows.filter((r) => r.first).map((r): Small => ({ v: r.v, x: r.x, first: true, r: filled(r.t) ? r.t.r : null, gross: filled(r.t) ? r.t.gross : null, twice: r.twice, w: filled(r.t) ? r.t.waited : null }))));
  }
}
const mean = (v: readonly number[]): number | null => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
const PRIOR_TRADES = 50;
/** A strategy's record pulled toward the average of all while it has few trades. */
const scores = (rows: readonly Small[]): Map<string, { trades: number; avgR: number | null; r: number }> => {
  const ok = rows.filter((x) => x.r !== null);
  const pooled = mean(ok.map((x) => x.r!)) ?? 0;
  return new Map([...new Set([...Object.keys(BACKTEST_RESULTS), ...ok.map((x) => x.x.id)])].map((id) => {
    const r = ok.filter((x) => x.x.id === id).map((x) => x.r!);
    return [id, { trades: r.length, avgR: mean(r), r: (r.reduce((a, b) => a + b, 0) + pooled * PRIOR_TRADES) / (r.length + PRIOR_TRADES) }];
  }));
};
/** Worker: the money of each day, strategies placed by what was known before the month. */
function moneyOf(months: readonly string[]): void {
  const every = replayed();
  const cfgs = variants();
  for (const m of months) {
    const { rows, seen } = monthTrades(m);
    const out: Record<string, { day: string; rs: number; low: number; r: number[]; skipped: Day['skipped']; top: number[] }[]> = {};
    for (const [v, cfg] of Object.entries(cfgs)) {
      const past = every.filter((x) => x < m).flatMap((x) => json<Small[]>(`trades/${x}.json`)).filter((r) => r.v === v);
      const order = [...scores(past)].sort((a, b) => b[1].r - a[1].r).map(([id]) => id);
      const place = (id: string): number => { const i = order.indexOf(id); return i < 0 ? 99 : i + 1; };
      const byDay = new Map<string, Candidate[]>();
      for (const r of rows) if (r.v === v && !cfg.offStrategies.includes(r.x.id)) byDay.set(r.x.d, [...(byDay.get(r.x.d) ?? []), { x: r.x, result: r.t, after: seen.get(`${r.x.d}|${r.x.s}|${r.x.side}|${r.x.id}|${r.x.m}`)!.after }]);
      out[v] = [...byDay].map(([day, list]) => { const d = tradeDay(day, list, place, cfg); return { day, rs: Math.round(d.rs), low: Math.round(d.low), r: d.taken.map((t) => Math.round(t.t.r * 1000) / 1000), skipped: d.skipped, top: d.taken.map((t) => place(t.x.id)) }; });
    }
    save(`money/${m}.json`, JSON.stringify(out));
  }
}
/** Splits the months over 3 processes. */
async function inParallel(cmd: string): Promise<void> {
  mkdirSync(`${DIR}trades`, { recursive: true });
  mkdirSync(`${DIR}money`, { recursive: true });
  const months = replayed();
  const codes = await Promise.all([0, 1, 2].map((i) => new Promise<number>((done) => {
    spawn('nice', ['-n', '5', process.execPath, '--experimental-strip-types', '--no-warnings', '--max-old-space-size=1100', new URL(import.meta.url).pathname, cmd, ...months.filter((_, n) => n % 3 === i)], { stdio: 'inherit' }).on('exit', (c) => done(c ?? 1));
  })));
  if (codes.some((c) => c !== 0)) throw new Error(`${cmd} failed`);
}

// ───────────────────────────── what it says ─────────────────────────────

const f = (v: number | null, n = 2): string => (v === null ? '–' : `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(n)}`);
/** 95% range of the mean, whole days drawn at random: trades of one day stand or fall together. */
function range(rows: readonly { d: string; r: number }[]): [number, number] {
  const days = new Map<string, [number, number]>();
  for (const x of rows) { const v = days.get(x.d) ?? [0, 0]; days.set(x.d, [v[0] + x.r, v[1] + 1]); }
  const list = [...days.values()];
  let seed = 7;
  const rnd = (): number => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed / 2_147_483_648; };
  const z = Array.from({ length: 1000 }, () => { let [a, n] = [0, 0]; for (let i = 0; i < list.length; i++) { const v = list[Math.floor(rnd() * list.length)]!; a += v[0]; n += v[1]; } return a / n; }).sort((a, b) => a - b);
  return [z[25]!, z[974]!];
}
const allTrades = (v: string): Small[] => replayed().flatMap((m) => json<Small[]>(`trades/${m}.json`)).filter((r) => r.v === v && r.r !== null);

async function report(): Promise<void> {
  await inParallel('trades');
  await inParallel('money');
  const off = settings().offStrategies;
  for (const v of ['before', 'now']) {
    const rows = allTrades(v).filter((r) => !off.includes(r.x.id));
    const line = (name: string, x: Small[]): void => {
      const won = x.filter((r) => r.r! > 0).reduce((a, r) => a + r.r!, 0);
      const lost = -x.filter((r) => r.r! <= 0).reduce((a, r) => a + r.r!, 0);
      const [lo, hi] = range(x.map((r) => ({ d: r.x.d, r: r.r! })));
      console.log(`${name.padEnd(8)} ${String(x.length).padStart(5)} trades · won ${Math.round((x.filter((r) => r.r! > 0).length / x.length) * 100)}% · ${f(mean(x.map((r) => r.r!)))}R (${f(lo)} to ${f(hi)}) · PF ${(won / lost).toFixed(2)} · before costs ${f(mean(x.map((r) => r.gross!)))}R · costs doubled ${f(mean(x.flatMap((r) => r.twice ?? [])))}R`);
    };
    console.log(`\n${v === 'now' ? 'RULES OF 2 JAN 2027' : 'RULES BEFORE'} · each setup on its own`);
    for (const y of [...new Set(rows.map((r) => r.x.d.slice(0, 4)))]) line(y, rows.filter((r) => r.x.d.startsWith(y)));
    line('all', rows);
    const days = replayed().flatMap((m) => json<Record<string, { day: string; rs: number; low: number; r: number[]; skipped: Record<string, number>; top: number[] }[]>>(`money/${m}.json`)[v]!).sort((a, b) => a.day.localeCompare(b.day));
    console.log(`with ₹${MONEY.capital.toLocaleString('en-IN')} × ${MONEY.leverage} in ${MONEY.shares} parts, ${MONEY.riskPct}% a trade, ${MONEY.lossPct}% a day, strategies placed month by month on earlier months only`);
    for (const y of [...new Set(days.map((d) => d.day.slice(0, 4))), '']) {
      const x = days.filter((d) => d.day.startsWith(y));
      let [sum, peak, dd] = [0, 0, 0];
      for (const d of x) { sum += d.rs; peak = Math.max(peak, sum); dd = Math.min(dd, sum - peak); }
      const worst = x.reduce((a, d) => (d.rs < a.rs ? d : a));
      const rs = x.flatMap((d) => d.r);
      const skipped: Record<string, number> = {};
      for (const d of x) for (const [k, n] of Object.entries(d.skipped)) skipped[k] = (skipped[k] ?? 0) + n;
      const [t, rest] = [x.flatMap((d) => d.r.filter((_, i) => d.top[i]! <= 10)), x.flatMap((d) => d.r.filter((_, i) => d.top[i]! > 10))];
      console.log(`${(y || 'all').padEnd(8)} ${String(rs.length).padStart(5)} trades · ${f(mean(rs))}R · ₹${Math.round(sum).toLocaleString('en-IN')} (${f((sum / MONEY.capital) * 100, 0)}%) · deepest fall ₹${Math.round(dd).toLocaleString('en-IN')} · worst day ${f((worst.rs / MONEY.capital) * 100, 1)}% (${worst.day}) · days won ${Math.round((x.filter((d) => d.rs > 0).length / x.length) * 100)}% · places 1–10 ${f(mean(t))}R (${t.length}), others ${f(mean(rest))}R (${rest.length}) · not taken ${JSON.stringify(skipped)}`);
    }
  }
}

function rank(saveToEngine: boolean): void {
  const rows = allTrades('now');
  const table = scores(rows);
  const own = new Map((existsSync(`${DIR}own-ranking.json`) ? json<{ strategyId: string; trades: number; expectancyR: number }[]>('own-ranking.json') : []).map((r) => [r.strategyId, r]));
  const months = replayed();
  const list = [...table].map(([id, t]) => { const mine = own.get(id); const n = mine?.trades ?? 0; return { id, ...t, n, mine: n ? mine!.expectancyR : null, score: (n * (mine?.expectancyR ?? 0) + PRIOR_TRADES * t.r) / (n + PRIOR_TRADES) }; }).sort((a, b) => b.score - a.score);
  const years = [...new Set(months.map((m) => m.slice(0, 4)))];
  const off = settings().offStrategies;
  for (const [i, l] of list.entries()) {
    const x = rows.filter((r) => r.x.id === l.id);
    const [lo, hi] = x.length > 20 ? range(x.map((r) => ({ d: r.x.d, r: r.r! }))) : [NaN, NaN];
    console.log(`${String(i + 1).padStart(2)}. ${l.id.padEnd(22)} ${f(l.score, 3)} | backtest ${f(l.avgR)}R (${l.trades}) ${x.length > 20 ? `${f(lo)} to ${f(hi)}` : ''} | ${years.map((y) => { const v = x.filter((r) => r.x.d.startsWith(y)).map((r) => r.r!); return `${y} ${f(mean(v))} (${v.length})`; }).join(', ')} | own ${f(l.mine)} (${l.n})${off.includes(l.id) ? ' | SWITCHED OFF' : ''}`);
  }
  // Does a place mean anything? Placed on all earlier months, judged on the month after.
  for (const [name, lo, hi] of [['places 1–5', 1, 5], ['6–10', 6, 10], ['11 and later', 11, 99]] as const) {
    const got: { d: string; r: number }[] = [];
    for (const m of months.slice(6)) {
      const order = [...scores(rows.filter((r) => r.x.d.slice(0, 7) < m))].sort((a, b) => b[1].r - a[1].r).map(([id]) => id);
      for (const r of rows) if (r.x.d.startsWith(m)) { const p = order.indexOf(r.x.id) + 1; if (p >= lo && p <= hi) got.push({ d: r.x.d, r: r.r! }); }
    }
    const [a, b] = range(got);
    console.log(`placed on earlier months, ${name}: ${f(mean(got.map((g) => g.r)))}R (${got.length}), ${f(a)} to ${f(b)}`);
  }
  if (!saveToEngine) return;
  const r3 = (v: number): string => v.toFixed(3);
  const days = months.flatMap((m) => readFileSync(`${DIR}signals/${m}.jsonl`, 'utf8').split('\n').filter(Boolean).map((l) => (JSON.parse(l) as { day: string }).day)).sort();
  writeFileSync(new URL('../apps/engine/src/backtest-ranking.ts', import.meta.url), `/**
 * Written by \`npm run backtest -- rank save\`: do not edit by hand. How each cash intraday strategy did on the 300 most
 * traded NSE stocks of each month, every rule of \`decide\` applied, orders filled as the engine places them, charges and
 * slippage paid, without Claude. See docs/BACKTEST.md.
 *
 * \`trades\` and \`avgR\`: the trades that passed every rule. \`r\`: that average, pulled toward the average of all
 * strategies while it has few trades. This is what the ranking uses.
 */
export interface BacktestResult { readonly trades: number; readonly avgR: number | null; readonly r: number }
export const BACKTEST = { from: '${days[0]}', to: '${days.at(-1)}', days: ${days.length}, trades: ${rows.length}, avgR: ${r3(mean(rows.map((r) => r.r!))!)} } as const;
export const BACKTEST_RESULTS: Readonly<Record<string, BacktestResult>> = {
${[...table].sort((a, b) => b[1].r - a[1].r).map(([id, l]) => `  ${id}: { trades: ${l.trades}, avgR: ${l.avgR === null ? 'null' : r3(l.avgR)}, r: ${r3(l.r)} },`).join('\n')}
};
`);
  console.log('written to apps/engine/src/backtest-ranking.ts');
}

const [cmd, ...args] = process.argv.slice(2);
mkdirSync(DIR, { recursive: true });
if (cmd === 'fetch') await fetchAll(args[0] ?? '2024-01-01', args[1] ?? new Date(Date.now() - 86_400_000).toISOString().slice(0, 10));
else if (cmd === 'run') await runAll(Number(args[0] ?? 3));
else if (cmd === 'trades') tradesOf(args);
else if (cmd === 'money') moneyOf(args);
else if (cmd === 'report') await report();
else if (cmd === 'rank') rank(args[0] === 'save');
else status();
