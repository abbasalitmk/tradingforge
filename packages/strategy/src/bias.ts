import { type Candle, type Side, istDateKey, istMinutes } from '@tradeforger/core';
import { adx, ema, latest, vwap } from '@tradeforger/indicators';
import { resample15 } from './strategies/gmma.ts';
import { sessionStartIndex, priorSession } from './strategies/common.ts';

/** The 15-minute trend a 5-minute entry must agree with. */
export interface TrendBias {
  /** Full alignment: VWAP side, EMA20/50 and ADX all agree. */
  readonly side: Side | null;
  /** Which side of session VWAP the last complete 15-min close is on; null without volume. */
  readonly vwapSide: Side | null;
  /** Which way EMA20 sits against EMA50 on the 15-min chart. */
  readonly emaSide: Side | null;
  readonly close: number | null;
  readonly vwap: number | null;
  readonly ema20: number | null;
  readonly ema50: number | null;
  readonly adx: number | null;
  readonly reason: string;
}

/** Below this ADX the 15-minute chart is ranging, and neither side has a trend to trade with. */
export const BIAS_MIN_ADX = 20;

const SESSION_OPEN_MIN = 9 * 60 + 15;

/** A 15-minute bar is complete once its third 5-minute bar has closed. */
export function completeBars15(closed5m: readonly Candle[]): Candle[] {
  if (closed5m.length >= 2) {
    const recent = closed5m.slice(-6);
    let minStep = Infinity;
    for (let i = 1; i < recent.length; i++) minStep = Math.min(minStep, recent[i]!.ts - recent[i - 1]!.ts);
    // Already 15m+ bars (e.g. direct 15m feed or backtest resample) — do not drop the final completed bar.
    if (minStep >= 15 * 60_000) return [...closed5m];
  }
  const bars = resample15(closed5m);
  const last = closed5m[closed5m.length - 1];
  if (last && (istMinutes(new Date(last.ts)) - SESSION_OPEN_MIN) % 15 !== 10) bars.pop();
  return bars;
}

/**
 * Higher-timeframe bias from CLOSED bars only: long when the last complete
 * 15-minute close is above session VWAP, EMA20 is above EMA50 and ADX shows a
 * trend; short on the mirror; otherwise none. An index (no volume) skips VWAP.
 * Intraday entries trade only with it, so a 5-minute trigger against the
 * 15-minute trend is skipped.
 */
export function trendBias15(closed5m: readonly Candle[], minAdx = BIAS_MIN_ADX): TrendBias {
  const bars = completeBars15(closed5m);
  const closes = bars.map((b) => b.close);
  const close = closes[closes.length - 1] ?? null;
  const e20 = latest(ema(closes, 20));
  const e50 = latest(ema(closes, 50));
  const a = latest(adx(bars, 14).adx);
  const vw = latest(vwap(closed5m));
  const sideOf = (x: number | null, y: number | null): Side | null => (x === null || y === null || x === y ? null : x > y ? 'BUY' : 'SELL');
  const base = { close, vwap: vw, ema20: e20, ema50: e50, adx: a, vwapSide: sideOf(close, vw), emaSide: sideOf(e20, e50) };
  if (close === null || e20 === null || e50 === null || a === null) {
    return { ...base, side: null, reason: `not enough 15-min history (${bars.length} bars, EMA50 needs 50)` };
  }
  const f = (x: number): string => x.toFixed(2);
  if (a < minAdx) return { ...base, side: null, reason: `15-min ADX ${a.toFixed(1)} < ${minAdx} — no trend` };
  // An index trades no volume, so it has no VWAP; its bias rests on the EMAs and ADX.
  const above = vw === null || close > vw;
  const below = vw === null || close < vw;
  const vwapNote = vw === null ? 'no volume, VWAP n/a' : `close ${f(close)} ${close > vw ? '>' : '<'} VWAP ${f(vw)}`;
  if (above && e20 > e50) return { ...base, side: 'BUY', reason: `15-min up: ${vwapNote}, EMA20 > EMA50, ADX ${a.toFixed(1)}` };
  if (below && e20 < e50) return { ...base, side: 'SELL', reason: `15-min down: ${vwapNote}, EMA20 < EMA50, ADX ${a.toFixed(1)}` };
  return { ...base, side: null, reason: `15-min mixed: ${vwapNote}, EMA20 ${e20 > e50 ? 'above' : 'below'} EMA50` };
}

/** Which way EMA20 sits against EMA50 on the 5-minute chart. */
function emaSide5(closed5m: readonly Candle[]): Side | null {
  const closes = closed5m.map((c) => c.close);
  const e20 = latest(ema(closes, 20));
  const e50 = latest(ema(closes, 50));
  return e20 === null || e50 === null || e20 === e50 ? null : e20 > e50 ? 'BUY' : 'SELL';
}

/**
 * The market's direction today, from the index's closed 5-minute bars: up
 * when its 15-minute EMA20 is over EMA50, down on the mirror. Professionals
 * buy strength in a rising market and short weakness in a falling one.
 *
 * `requireAboveOpen` also demands the index be above (below) today's open.
 * It is the main source of "no clear direction", but over 20 months of NSE
 * data (Mar 2025 – Nov 2026) entries taken with it did better in 3 of 4
 * periods (−0.196R vs −0.226R a trade), so live runs with it on.
 *
 * `trend: '5M'` reads the same two EMAs on the 5-minute chart. The 15-minute
 * ones still carry yesterday: on 23 Dec 2026 the NIFTY rose from 12:30 to its
 * day high and they never turned. See `marketTrend` in the engine config.
 */
export function marketDirection(closed5m: readonly Candle[], o: { requireAboveOpen?: boolean; trend?: '5M' | '15M' } = {}): Side | null {
  const last = closed5m[closed5m.length - 1];
  if (!last) return null;
  const open = closed5m[sessionStartIndex(closed5m)]!.open;
  const emaSide = o.trend === '5M' ? emaSide5(closed5m) : trendBias15(closed5m).emaSide;
  const withOpen = (side: Side): boolean => !o.requireAboveOpen || (side === 'BUY' ? last.close > open : last.close < open);
  if (emaSide === 'BUY' && withOpen('BUY')) return 'BUY';
  if (emaSide === 'SELL' && withOpen('SELL')) return 'SELL';
  return null;
}

/**
 * Whether the market lets a trend entry on `side` through. With the market,
 * always. When the index has no clear direction, a stock beating it by at
 * least `flatRsPct` % today (lagging it, for a short) still goes: it is moving
 * on its own news or sector, not with the index. Against a market clearly the
 * other way, only at `againstRsPct`. 0 turns either exemption off.
 */
export function marketAllows(
  side: Side, marketSide: Side | null, rsPct: number | null,
  o: { flatRsPct?: number | undefined; againstRsPct?: number | undefined } = {},
): boolean {
  if (marketSide === side) return true;
  const need = marketSide === null ? (o.flatRsPct ?? 0) : (o.againstRsPct ?? 0);
  if (!(need > 0) || rsPct === null) return false;
  return (side === 'BUY' ? rsPct : -rsPct) >= need;
}

/** Today's change from the previous session's close, %, or null without a previous session. */
export function dayChangePct(closed5m: readonly Candle[]): number | null {
  const last = closed5m[closed5m.length - 1];
  const prev = priorSession(closed5m, sessionStartIndex(closed5m));
  const prevClose = prev[prev.length - 1]?.close;
  return last && prevClose ? ((last.close - prevClose) / prevClose) * 100 : null;
}

/**
 * Pure intraday change from today's 09:15 session open, %.
 * Strips out overnight gap noise so intraday relative strength reflects how
 * the stock is actually moving TODAY vs the NIFTY (a stock that gapped up +2%
 * and is selling off -1.5% intraday is weak today, not strong).
 */
export function intradayChangePct(closed5m: readonly Candle[]): number | null {
  if (closed5m.length === 0) return null;
  const start = sessionStartIndex(closed5m);
  const open = closed5m[start]?.open;
  const last = closed5m[closed5m.length - 1];
  return last && open && open > 0 ? ((last.close - open) / open) * 100 : null;
}

/**
 * Stock-specific daily trend from strictly completed prior daily bars (zero lookahead):
 *   BUY  when prior daily close > EMA20 > EMA50
 *   SELL when prior daily close < EMA20 < EMA50
 *   null when mixed or fewer than 50 prior daily bars are available.
 * Independent of the NIFTY index so strong individual stocks still trade on weak index days.
 */
export function dailyTrendSide(daily: readonly Candle[], todayKey: string): Side | null {
  const prior = daily.filter((c) => istDateKey(new Date(c.ts)) < todayKey);
  if (prior.length < 50) return null;
  const closes = prior.map((c) => c.close);
  const lastClose = closes[closes.length - 1] ?? null;
  const e20 = latest(ema(closes, 20));
  const e50 = latest(ema(closes, 50));
  if (lastClose === null || e20 === null || e50 === null) return null;
  if (lastClose > e20 && e20 > e50) return 'BUY';
  if (lastClose < e20 && e20 < e50) return 'SELL';
  return null;
}
