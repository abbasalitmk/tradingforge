/**
 * Prices for the professional backtest (`npm run backtest`), from Upstox's public history (no token).
 *
 * The stocks of a month are chosen with what was known on its first day: the `STOCKS` with the highest median turnover
 * over the 20 sessions before it, priced ₹50 – ₹3,000. So a stock that became popular in December is not in June's test.
 * Known limit: a stock that has left the exchange since is not in Upstox's list any more.
 *
 * Files: `days/<symbol>.gz` daily bars, `plan.json` the stocks of each month, `bars/<month>/<symbol>.gz` 5-minute bars.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { Candle } from '@tradeforger/core';
import { NSE_INTRADAY_URL, fetchMasterRows, parseEquities, parseIntradayKeys } from '@tradeforger/fno';

export const DIR = process.env.BT_DIR ?? new URL('../data/backtest/pro/', import.meta.url).pathname;
/** The one-year set of December 2026: its 5-minute bars are reused, not asked for again. */
const OLD_BARS = new URL('../data/backtest/bars/', import.meta.url).pathname;
export const STOCKS = 300;
const MIN_TURNOVER = 30e7;
const WARM = 20;
export const NIFTY = { symbol: 'NIFTY', key: 'NSE_INDEX|Nifty 50' };

export type Raw = [ts: number, o: number, h: number, l: number, c: number, v: number];
export interface Stock { readonly symbol: string; readonly key: string }

export const json = <T>(f: string): T => JSON.parse(readFileSync(DIR + f, 'utf8')) as T;
/** Whole or not at all: a full disk or a stopped process never leaves half a file behind. */
export const save = (f: string, data: string | Buffer): void => { writeFileSync(`${DIR}${f}.tmp`, data); renameSync(`${DIR}${f}.tmp`, DIR + f); };
export const dayOf = (ts: number): string => new Date(ts + 19_800_000).toISOString().slice(0, 10);
export const unzip = (path: string): Raw[] => JSON.parse(gunzipSync(readFileSync(path)).toString('utf8')) as Raw[];
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let [y, m] = from.split('-').map(Number) as [number, number]; `${y}-${String(m).padStart(2, '0')}` <= to.slice(0, 7); m === 12 ? (y++, m = 1) : m++) out.push(`${y}-${String(m).padStart(2, '0')}`);
  return out;
}
export const monthBefore = (month: string): string => new Date(Date.parse(`${month}-01`) - 86_400_000).toISOString().slice(0, 7);
const lastDay = (month: string): string => { const [y, m] = month.split('-').map(Number) as [number, number]; return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };

let slot = 0;
let gap = 220;
async function candles(key: string, unit: string, from: string, to: string): Promise<Raw[]> {
  for (let attempt = 0; attempt < 12; attempt++) {
    slot = Math.max(slot + gap, Date.now());
    await sleep(slot - Date.now());
    try {
      const r = await fetch(`https://api.upstox.com/v3/historical-candle/${encodeURIComponent(key)}/${unit}/${to}/${from}`,
        { headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(20_000) });
      if (r.status === 429) { slot = Date.now() + 20_000; gap = Math.min(900, gap * 1.15); continue; }
      if (r.status === 400 || r.status === 404) return [];
      if (!r.ok) continue;
      const rows = ((await r.json()) as { data: { candles: [string, number, number, number, number, number][] } }).data.candles;
      return rows.map((c): Raw => [Date.parse(c[0]), c[1], c[2], c[3], c[4], c[5]]).reverse();
    } catch { await sleep(2_000); }
  }
  throw new Error(`no answer for ${key} ${from}`);
}

async function pool<T>(items: readonly T[], n: number, work: (x: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) await work(items[i++]!); }));
}

const median = (v: number[]): number => v.sort((a, b) => a - b)[v.length >> 1] ?? 0;

/** The stocks of a month, from daily bars that ended before it began. */
export function choose(daily: ReadonlyMap<string, readonly Raw[]>, keyOf: ReadonlyMap<string, string>, month: string): Stock[] {
  const start = Date.parse(`${month}-01T00:00:00+05:30`);
  return [...daily].flatMap(([symbol, d]) => {
    const before = d.filter((x) => x[0] < start && x[0] > start - 45 * 86_400_000).slice(-WARM);
    const close = before.at(-1)?.[4] ?? 0;
    const turnover = median(before.map((x) => x[4] * x[5]));
    return before.length === WARM && close >= 50 && close <= 3000 && turnover >= MIN_TURNOVER ? [{ symbol, key: keyOf.get(symbol)!, turnover }] : [];
  }).sort((a, b) => b.turnover - a.turnover).slice(0, STOCKS).map(({ symbol, key }) => ({ symbol, key }));
}

/** A file that ends more than 5 days (weekend and holidays) before `until` was written before those days were over. */
const ends = (path: string, until: string): boolean => existsSync(path) && Date.parse(until) - (unzip(path).at(-1)?.[0] ?? Infinity) < 5 * 86_400_000;

export async function fetchAll(from: string, to: string): Promise<void> {
  mkdirSync(`${DIR}days`, { recursive: true });
  const progress = (step: string, done: number, of: number, started: number, had: number): void =>
    save('fetch.json', JSON.stringify({ step, done, of, at: Date.now(), msEach: done > had ? (Date.now() - started) / (done - had) : null }));
  const old = existsSync(`${DIR}listed.json`) ? json<Stock[]>('listed.json') : [];
  if (old.length === 0 || Date.now() - statSync(`${DIR}listed.json`).mtimeMs > 20 * 86_400_000) {
    const allowed = parseIntradayKeys(await fetchMasterRows(NSE_INTRADAY_URL));
    const fresh = parseEquities(await fetchMasterRows()).filter((e) => allowed.has(e.instrumentKey)).map((e): Stock => ({ symbol: e.symbol, key: e.instrumentKey }));
    // A stock that has left the list since stays in the months it was traded in.
    save('listed.json', JSON.stringify([...new Map([...old, ...fresh].map((e) => [e.symbol, e])).values()]));
  }
  const listed = json<Stock[]>('listed.json');
  const dailyFrom = new Date(Date.parse(from) - 200 * 86_400_000).toISOString().slice(0, 10);
  const everyDaily = [NIFTY, ...listed];
  let missing = everyDaily.filter((s) => !ends(`${DIR}days/${s.symbol}.gz`, to));
  let done = everyDaily.length - missing.length;
  let had = done;
  let started = Date.now();
  await pool(missing, 8, async (s) => {
    save(`days/${s.symbol}.gz`, gzipSync(JSON.stringify(await candles(s.key, 'days/1', dailyFrom, to))));
    if (++done % 10 === 0) progress('daily prices', done, everyDaily.length, started, had);
  });
  const daily = new Map(listed.map((s): [string, Raw[]] => [s.symbol, unzip(`${DIR}days/${s.symbol}.gz`)]));
  const keyOf = new Map(listed.map((s) => [s.symbol, s.key]));
  const months = monthsBetween(from, to);
  const plan = { ...(existsSync(`${DIR}plan.json`) ? json<Record<string, Stock[]>>('plan.json') : {}), ...Object.fromEntries(months.map((m) => [m, choose(daily, keyOf, m)])) };
  save('plan.json', JSON.stringify(plan));
  // A month also needs its stocks' last days of the month before, for the indicators.
  const jobs = new Map<string, { m: string; s: Stock }>();
  for (const m of [...months].reverse()) for (const s of [NIFTY, ...plan[m]!]) for (const x of [m, monthBefore(m)]) jobs.set(`${x}/${s.symbol}`, { m: x, s });
  for (const m of new Set([...jobs.values()].map((j) => j.m))) mkdirSync(`${DIR}bars/${m}`, { recursive: true });
  // First what the older one-year test already holds.
  const bySymbol = new Map<string, { m: string; s: Stock }[]>();
  for (const [k, j] of jobs) if (!existsSync(`${DIR}bars/${k}.gz`) && j.m >= '2026-01' && existsSync(`${OLD_BARS}${j.s.symbol}.gz`)) bySymbol.set(j.s.symbol, [...(bySymbol.get(j.s.symbol) ?? []), j]);
  for (const [symbol, list] of bySymbol) {
    const old = unzip(`${OLD_BARS}${symbol}.gz`);
    for (const j of list) { const part = old.filter((b) => dayOf(b[0]).startsWith(j.m)); if (part.length) save(`bars/${j.m}/${symbol}.gz`, gzipSync(JSON.stringify(part))); }
  }
  missing = [];
  const todo = [...jobs].filter(([k, j]) => (j.m === to.slice(0, 7) ? !ends(`${DIR}bars/${k}.gz`, to) : !existsSync(`${DIR}bars/${k}.gz`) || (j.m === monthBefore(to.slice(0, 7)) && !ends(`${DIR}bars/${k}.gz`, lastDay(j.m)))));
  done = jobs.size - todo.length;
  had = done;
  started = Date.now();
  await pool(todo, 8, async ([k, j]) => {
    save(`bars/${k}.gz`, gzipSync(JSON.stringify(await candles(j.s.key, 'minutes/5', `${j.m}-01`, lastDay(j.m) < to ? lastDay(j.m) : to))));
    if (++done % 10 === 0) progress('5-minute prices', done, jobs.size, started, had);
  });
  save('fetch.json', JSON.stringify({ step: '5-minute prices', done: jobs.size, of: jobs.size, at: Date.now(), finished: true }));
}

/** 5-minute candles of the trading session in a month; empty when not fetched. */
export function monthBars(month: string, symbol: string): Candle[] {
  const path = `${DIR}bars/${month}/${symbol}.gz`;
  if (!existsSync(path)) return [];
  return unzip(path).filter(([ts]) => { const min = ((ts + 19_800_000) % 86_400_000) / 60_000; return min >= 555 && min < 930; })
    .map(([ts, open, high, low, close, volume]) => ({ ts, open, high, low, close, volume }));
}

if (process.argv[1] === new URL(import.meta.url).pathname) await fetchAll(process.argv[2] ?? '2024-01-01', process.argv[3] ?? '2026-12-31');
