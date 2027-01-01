/**
 * Replays the real engine over past 5-minute bars and writes every setup it would have seen, one month per file
 * (`signals/<month>.jsonl`, one line a day, so a stopped run continues where it was).
 *
 * Nothing here knows the future: at each step the engine gets only closed bars, the daily bars of earlier days and the
 * stocks chosen before the month began. What a setup then made is worked out later, in `backtest-trades.ts`.
 * Each strategy is asked alone as the one that finds the trade, with every rule of `decide()` on and the others voting.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { entrySession, type Candle, type Clock } from '@tradeforger/core';
import { STRATEGY_CATALOG, sectorOf } from '@tradeforger/strategy';
import { DEFAULT_AUTO, LiveAnalyzer, type AutoConfig, type ClosedBarCacheEntry, type DecisionContext, type Target } from '../apps/engine/src/live.ts';
import { DIR, NIFTY, dayOf, json, monthBars, monthBefore, unzip, type Stock } from './backtest-prices.ts';

/** One setup at one 5-minute step. Prices in rupees, `m` = minute of the day it was seen. */
export interface Setup {
  d: string; s: string; m: number; side: 'BUY' | 'SELL'; id: string; q: number; ok: boolean;
  e: number; sl: number; tg: number; atr: number; tr: number | null; da: number | null;
  /** Needs Claude's CONFIRM for the NIFTY or the early hour. */ cf: string[];
  /** Strategies for and against it. */ ag: number; ag0: number;
  /** Distance from the VWAP in ATR, place in the day's range, NIFTY side, % of stocks above their VWAP. */
  vs: number | null; pos: number | null; mk: 'BUY' | 'SELL' | null; br: number | null;
  /** Why it was refused; only on the first refusal of a stock, side and strategy a day. */ bl?: string[];
}
export interface DayLine { day: string; ms: number; stocks: number; rows: Setup[] }

const BAR = 300_000;
const WINDOW_DAYS = 5;
const r2 = (v: number): number => Math.round(v * 100) / 100;
const r3 = (v: number | null | undefined): number | null => (v == null ? null : Math.round(v * 1000) / 1000);

export const intradayIds = STRATEGY_CATALOG.filter((d) => d.style === 'INTRADAY' && !d.fnoOnly && !d.voteOnly).map((d) => d.id);
export const settings = (): AutoConfig => ({ ...DEFAULT_AUTO, ...(existsSync(`${DIR}config.json`) ? json<Partial<AutoConfig>>('config.json') : {}), enabled: true });

/** Trading days of a month by the NIFTY's own bars. */
export function sessionDays(month: string): string[] {
  const n = new Map<string, number>();
  for (const b of monthBars(month, NIFTY.symbol)) { const d = dayOf(b.ts); n.set(d, (n.get(d) ?? 0) + 1); }
  return [...n].filter(([, c]) => c >= 70).map(([d]) => d).sort();
}

export function replayMonth(month: string, only?: string): void {
  mkdirSync(`${DIR}signals`, { recursive: true });
  const file = `${DIR}signals/${month}.jsonl`;
  const finished = new Set(existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => (JSON.parse(l) as DayLine).day) : []);
  // Strategies that are switched off are tested too: only the test can show that one has recovered.
  const base: AutoConfig = { ...settings(), offStrategies: [] };
  const everyId = STRATEGY_CATALOG.map((d) => d.id);
  const alone = new Map(intradayIds.map((id) => [id, { ...base, offStrategies: everyId.filter((x) => x !== id) }]));
  const stocks = json<Record<string, Stock[]>>('plan.json')[month]!;
  const before = monthBefore(month);
  const both = (symbol: string): Candle[] => [...monthBars(before, symbol), ...monthBars(month, symbol)];
  const nifty = both(NIFTY.symbol);
  const bars = new Map(stocks.map((s) => [s.key, both(s.symbol)]));
  const daily = new Map(stocks.map((s): [string, Candle[]] => [s.key, unzip(`${DIR}days/${s.symbol}.gz`).map(([ts, open, high, low, close, volume]) => ({ ts, open, high, low, close, volume }))]));
  const days = [...sessionDays(before), ...sessionDays(month)];
  for (const [n, day] of days.entries()) {
    if (!day.startsWith(month) || n < WINDOW_DAYS || finished.has(day) || (only && day !== only)) continue;
    const t0 = Date.now();
    const start = Date.parse(`${day}T00:00:00+05:30`);
    const from = Date.parse(`${days[n - WINDOW_DAYS]}T00:00:00+05:30`);
    const window = (list: readonly Candle[]): Candle[] => list.filter((b) => b.ts >= from && b.ts < start + 86_400_000);
    const prior = new Map([...daily].map(([k, l]) => [k, l.filter((x) => x.ts < start).slice(-130)]));
    const today = new Map([...bars].map(([k, l]) => [k, window(l)]));
    const live = stocks.filter((s) => prior.get(s.key)!.length >= 30 && today.get(s.key)!.some((b) => b.ts > start) && today.get(s.key)!.some((b) => b.ts < start));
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
    const each = new Map(intradayIds.map((id) => [id, new LiveAnalyzer(clock, src, shared)]));
    const ctx: DecisionContext = { mode: 'LIVE', approved: () => false, paperLive: () => false, entriesToday: 0, get session() { return entrySession(clock.now()); } };
    const refused = new Set<string>();
    const rows: Setup[] = [];
    for (let m = 560; m < 870; m += 5) {
      now = start + m * 60_000 + 6_000;
      const targets = live.map((s): Target => {
        const b = closed(s.key).filter((x) => x.ts > start);
        const pc = prior.get(s.key)!.at(-1)!.close;
        const ltp = b.at(-1)?.close ?? pc;
        const hi = Math.max(ltp, ...b.map((x) => x.high));
        const lo = Math.min(ltp, ...b.map((x) => x.low));
        return { instrumentKey: s.key, symbol: s.symbol, fnoUnderlying: false, cashTradeable: true, sector: sectorOf(s.symbol), dayMovePct: (ltp / pc - 1) * 100, dayRangePct: ((hi - lo) / ltp) * 100 } as Target;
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
            const key = `${a.symbol}|${x.side}|${id}`;
            if (!ok && refused.has(key)) continue;
            if (!ok) refused.add(key);
            rows.push({
              d: day, s: a.symbol, m, side: x.side, id, q: x.quality, ok, e: r2(x.entry), sl: r2(x.stopLoss), tg: r2(x.target), atr: r3(x.atr) ?? 0, tr: x.signalEntry == null ? null : r2(x.signalEntry), da: r3(x.dailyAtr),
              cf: (x.confirmFor ?? []).filter((c) => c !== 'UNRANKED'), ag: x.agreeing.length, ag0: x.conflicting.length,
              vs: r3(x.vwapStretchAtr), pos: r3(x.dayRangePos), mk: x.marketSide ?? null, br: x.aboveVwapPct ?? null,
              ...(ok ? {} : { bl: x.blockers.map((b) => b.slice(0, 60)) }),
            });
          }
        }
      }
    }
    appendFileSync(file, `${JSON.stringify({ day, ms: Date.now() - t0, stocks: live.length, rows })}\n`);
  }
}

if (process.argv[1] === new URL(import.meta.url).pathname) replayMonth(process.argv[2]!, process.argv[3]);
