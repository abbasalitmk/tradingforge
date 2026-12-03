import {
  type Candle, type Side, type Signal, type TradingStyle, type Paise,
  istDateKey, istMinutes, SESSION, rupeesToPaise, newSignalId,
} from '@tradeforger/core';
import type { StrategyContext } from '../profile.ts';
import { type Confluence, passedNames } from '../profile.ts';

/*
 * Plumbing shared by the catalog strategies. Everything here is pure: the
 * only notion of "now" is the clock carried in the context.
 */

/**
 * Bars that had already started before `nowMs`.
 *
 * A caller that hands a strategy the whole day while asking "what would you
 * have done at 11:00?" would otherwise leak the afternoon into the decision.
 * The comparison is strict because in a backtest the clock sits on a bar's
 * close, which is exactly the next bar's open timestamp — that next bar has
 * not happened yet. Scanning from the end keeps the common case (nothing in
 * the future) allocation-free.
 */
export function visibleCandles(candles: readonly Candle[], nowMs: number): readonly Candle[] {
  let end = candles.length;
  while (end > 0 && candles[end - 1]!.ts >= nowMs) end--;
  return end === candles.length ? candles : candles.slice(0, end);
}

/**
 * Daily bars strictly closed at `nowMs`.
 *
 * Upstox stamps daily candles at 00:00 IST, so during live market hours
 * (09:15–15:30 IST) today's partial daily bar has `ts < nowMs` and would leak
 * an unfinished close into swing strategies. Strip today's bar whenever the
 * cash session has not yet closed (`istMinutes < SESSION.CLOSE`).
 */
export function dailyVisibleCandles(candles: readonly Candle[], nowMs: number): readonly Candle[] {
  const vis = visibleCandles(candles, nowMs);
  if (vis.length === 0) return vis;
  const now = new Date(nowMs);
  if (istMinutes(now) < SESSION.CLOSE) {
    const today = istDateKey(now);
    let end = vis.length;
    while (end > 0 && istDateKey(new Date(vis[end - 1]!.ts)) === today) end--;
    return end === vis.length ? vis : vis.slice(0, end);
  }
  return vis;
}

/** Inside the window in which new intraday entries are allowed (full 09:15–15:05 when `marketHours` is true). */
export function inEntryWindow(now: Date, marketHours = false): boolean {
  const m = istMinutes(now);
  return marketHours
    ? m >= SESSION.OPEN && m < SESSION.SQUARE_OFF
    : m >= SESSION.ENTRY_START && m < SESSION.ENTRY_END;
}

/**
 * Index of the first bar of the LAST bar's IST session.
 *
 * Intraday callers pass several prior sessions for indicator warmup, so any
 * session-anchored level (VWAP, day high/low, opening range) must be computed
 * from this index onwards — yesterday's VWAP is a different reference price.
 */
export function sessionStartIndex(candles: readonly Candle[]): number {
  const last = candles[candles.length - 1];
  if (!last) return 0;
  const key = istDateKey(new Date(last.ts));
  let i = candles.length - 1;
  while (i > 0 && istDateKey(new Date(candles[i - 1]!.ts)) === key) i--;
  return i;
}

/**
 * Cumulative VWAP over one session's bars, aligned index-for-index.
 *
 * Computed here rather than via the indicators package's `vwap`, which resets
 * on the UTC date: identical for the NSE cash session, but anchoring on the
 * IST session explicitly removes any doubt about which day's volume counts.
 */
export function sessionVwap(session: readonly Candle[]): number[] {
  const out: number[] = [];
  let pv = 0, vol = 0;
  for (const c of session) {
    const typical = (c.high + c.low + c.close) / 3;
    pv += typical * c.volume;
    vol += c.volume;
    out.push(vol === 0 ? typical : pv / vol);
  }
  return out;
}

/**
 * Session VWAP with volume-weighted standard deviation bands (±1σ / ±2σ).
 */
export function sessionVwapBands(session: readonly Candle[]): {
  readonly vwap: number[];
  readonly stdev: number[];
  readonly upper2: number[];
  readonly lower2: number[];
} {
  const vwapArr: number[] = [];
  const stdevArr: number[] = [];
  const upper2: number[] = [];
  const lower2: number[] = [];
  let pv = 0, p2v = 0, vol = 0;
  for (const c of session) {
    const typical = (c.high + c.low + c.close) / 3;
    const w = c.volume > 0 ? c.volume : 1;
    pv += typical * w;
    p2v += typical * typical * w;
    vol += w;
    const mean = pv / vol;
    const variance = Math.max(0, p2v / vol - mean * mean);
    const sd = Math.sqrt(variance);
    vwapArr.push(mean);
    stdevArr.push(sd);
    upper2.push(mean + 2 * sd);
    lower2.push(mean - 2 * sd);
  }
  return { vwap: vwapArr, stdev: stdevArr, upper2, lower2 };
}

/** Share of `values` strictly below `x`, as 0-100 (50 on a completely flat series). */
export function percentileRank(values: readonly number[], x: number): number {
  if (values.length === 0) return 50;
  if (values.every((v) => Math.abs(v - x) <= 1e-12)) return 50;
  const below = values.filter((v) => v < x).length;
  return (below / values.length) * 100;
}

/**
 * The session before the last bar's, from the same 5-minute series (callers
 * pass prior days for warmup). Empty when the series starts today.
 */
export function priorSession(candles: readonly Candle[], sessionStart: number): readonly Candle[] {
  if (sessionStart <= 0) return [];
  const key = istDateKey(new Date(candles[sessionStart - 1]!.ts));
  let i = sessionStart - 1;
  while (i > 0 && istDateKey(new Date(candles[i - 1]!.ts)) === key) i--;
  return candles.slice(i, sessionStart);
}

/** High, low and close of a session's bars, or null when there are none. */
export function dayLevels(bars: readonly Candle[]): { high: number; low: number; close: number } | null {
  if (bars.length === 0) return null;
  return {
    high: Math.max(...bars.map((b) => b.high)),
    low: Math.min(...bars.map((b) => b.low)),
    close: bars[bars.length - 1]!.close,
  };
}

/**
 * Volume of the first `n` bars of each earlier complete session in the
 * series — the baseline for a time-of-day RVOL. The opening is always the
 * busiest stretch of the day, so it is compared only with other openings.
 */
export function openingVolumes(candles: readonly Candle[], sessionStart: number, n: number): number[] {
  const out: number[] = [];
  let i = 0;
  while (i < sessionStart) {
    const key = istDateKey(new Date(candles[i]!.ts));
    let j = i;
    while (j < sessionStart && istDateKey(new Date(candles[j]!.ts)) === key) j++;
    if (j - i >= n && istMinutes(new Date(candles[i]!.ts)) === SESSION.OPEN) {
      out.push(candles.slice(i, i + n).reduce((a, b) => a + b.volume, 0));
    }
    i = j;
  }
  return out;
}

/** Mean volume of the `period` bars before index `end` (exclusive), or null. */
export function avgVolume(candles: readonly Candle[], end: number, period: number): number | null {
  const from = Math.max(0, end - period);
  if (end - from < Math.min(period, 5)) return null;
  const vols = candles.slice(from, end).map((b) => b.volume);
  const avg = vols.reduce((a, b) => a + b, 0) / vols.length;
  return avg > 0 ? avg : null;
}

/**
 * Time-of-day normalized RVOL for the final bar.
 *
 * NSE volume is strongly U-shaped (09:15–09:45 is 3–4× louder than 11:30–13:30),
 * so a trailing-20 bar average falsely inflates opening pokes and suppresses
 * mid-morning breakouts. When ≥2 prior sessions contain the exact same IST
 * minute slot, compare against those slots; otherwise fall back to `avgVolume`.
 */
export function timeOfDayRvol(candles: readonly Candle[], sessionStart: number, fallbackPeriod = 20): number | null {
  const last = candles[candles.length - 1];
  if (!last) return null;
  const slot = istMinutes(new Date(last.ts));
  const sameSlot: number[] = [];
  for (let i = 0; i < sessionStart; i++) {
    const c = candles[i]!;
    if (istMinutes(new Date(c.ts)) === slot && c.volume > 0) sameSlot.push(c.volume);
  }
  if (sameSlot.length >= 2) {
    const mean = sameSlot.reduce((a, b) => a + b, 0) / sameSlot.length;
    if (mean > 0) return last.volume / mean;
  }
  const avg = avgVolume(candles, candles.length - 1, fallbackPeriod);
  return avg && avg > 0 ? last.volume / avg : null;
}

export interface IntradayFrame {
  /** Candles visible at evaluation time (prior sessions included). */
  readonly candles: readonly Candle[];
  /** Index into `candles` where today's session starts. */
  readonly sessionStart: number;
  /** Today's bars only. */
  readonly session: readonly Candle[];
  readonly last: Candle;
}

/**
 * Common preconditions for an intraday evaluation: inside the entry window,
 * enough bars, and data that is actually from today. A feed that stalled
 * overnight would otherwise let yesterday's 15:25 bar trigger a morning entry.
 */
export function intradayFrame(ctx: StrategyContext, warmupBars: number): IntradayFrame | null {
  const now = ctx.clock.now();
  if (!inEntryWindow(now, Boolean(ctx.marketHoursEntry))) return null;
  const candles = visibleCandles(ctx.candles, now.getTime());
  if (candles.length < warmupBars) return null;
  const last = candles[candles.length - 1]!;
  if (istDateKey(new Date(last.ts)) !== istDateKey(now)) return null;
  const sessionStart = sessionStartIndex(candles);
  return { candles, sessionStart, session: candles.slice(sessionStart), last };
}

/** Clamp a structural stop distance into a sane ATR band. */
export function clampStop(raw: number, atr: number, minAtr: number, maxAtr: number): number {
  return Math.min(maxAtr * atr, Math.max(minAtr * atr, raw));
}

/**
 * Stop distance for a structural stop (`raw` = distance from price to the
 * level that invalidates the setup, buffer included): floored at
 * `minAtr`×ATR, and **null — skip the trade — when the structure is beyond
 * `maxAtr`×ATR**. Pulling the stop inside the structure (as `clampStop`
 * does) leaves a stop that means nothing; professionals pass on the trade.
 */
export function structuralStop(raw: number, atr: number, minAtr: number, maxAtr: number): number | null {
  if (!(atr > 0) || !Number.isFinite(raw)) return null;
  if (raw > maxAtr * atr) return null;
  return Math.max(minAtr * atr, raw);
}

export interface Geometry {
  readonly entry: Paise;
  readonly stopLoss: Paise;
  readonly target: Paise;
}

/**
 * Entry/stop/target in paise, or null if the geometry is degenerate.
 *
 * A stop that rounds onto the entry is a zero-risk denominator for sizing —
 * infinite quantity — so it is refused outright rather than nudged.
 */
export function riskGeometry(
  side: Side,
  price: number,
  stopDistance: number,
  targetDistance: number,
): Geometry | null {
  if (!Number.isFinite(stopDistance) || !Number.isFinite(targetDistance)) return null;
  if (stopDistance <= 0 || targetDistance <= 0 || price <= 0) return null;
  const long = side === 'BUY';
  const entry = rupeesToPaise(price);
  const stopLoss = rupeesToPaise(long ? price - stopDistance : price + stopDistance);
  const target = rupeesToPaise(long ? price + targetDistance : price - targetDistance);
  if (stopLoss === entry || target === entry) return null;
  if (stopLoss <= 0 || target <= 0) return null;
  return { entry, stopLoss, target };
}

export function buildSignal(args: {
  readonly ctx: StrategyContext;
  readonly style: TradingStyle;
  readonly side: Side;
  readonly geometry: Geometry;
  readonly atr: number;
  readonly confidence: number;
  readonly checks: readonly Confluence[];
  readonly indicators: Readonly<Record<string, number>>;
}): Signal {
  const { ctx, geometry } = args;
  return {
    id: newSignalId(),
    instrumentKey: ctx.instrumentKey,
    symbol: ctx.symbol,
    style: args.style,
    side: args.side,
    entry: geometry.entry,
    stopLoss: geometry.stopLoss,
    target: geometry.target,
    atr: args.atr,
    confidence: args.confidence,
    reasons: passedNames(args.checks),
    indicators: args.indicators,
    generatedAt: ctx.clock.ms(),
  };
}

/** Fraction of the bar's range covered by the wick against `side`. */
export function rejectionWick(c: Candle, side: Side): number {
  const range = c.high - c.low;
  if (range <= 0) return 0;
  return side === 'BUY'
    ? (Math.min(c.open, c.close) - c.low) / range
    : (c.high - Math.max(c.open, c.close)) / range;
}

/** Where the close sits in the bar's range, measured from the adverse end (0-1). */
export function closeLocation(c: Candle, side: Side): number {
  const range = c.high - c.low;
  if (range <= 0) return 0.5;
  return side === 'BUY' ? (c.close - c.low) / range : (c.high - c.close) / range;
}

export const fmt = (n: number | null | undefined, d = 2): string =>
  n === null || n === undefined || !Number.isFinite(n) ? 'n/a' : n.toFixed(d);
