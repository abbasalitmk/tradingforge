import {
  type Candle, type Signal, type TradingStyle, type Paise,
  rupeesToPaise, istMinutes, istDateKey, SESSION,
} from '@tradeforger/core';
import {
  closes, latest, ema, atr, supertrend, adx,
  rsi, openingRange, orbState,
} from '@tradeforger/indicators';
import {
  type StrategyProfile, type StrategyContext, type Confluence,
  scoreConfluence,
} from './profile.ts';
import { type StrategyDefinition, type Params, tagged, clampParams } from './definition.ts';
import {
  inEntryWindow, sessionStartIndex, sessionVwap, timeOfDayRvol,
  riskGeometry, buildSignal,
} from './strategies/common.ts';

/**
 * Daily ATR from the higher-timeframe (daily) bars an intraday strategy is
 * handed, ignoring any bar stamped `todayKey` — a partial daily bar would
 * leak an unfinished range. Null when there is not enough history.
 */
export function dailyAtr(daily: readonly Candle[] | undefined, todayKey: string, period = 14): number | null {
  if (!daily || daily.length === 0) return null;
  let end = daily.length;
  while (end > 0 && istDateKey(new Date(daily[end - 1]!.ts)) >= todayKey) end--;
  if (end < period + 1) return null;
  const v = latest(atr(daily.slice(0, end), period));
  return v !== null && v > 0 ? v : null;
}

export interface IntradayParams {
  readonly orbMinutes: number;
  readonly atrPeriod: number;
  /**
   * Upper bound on the range-anchored stop, in 5m/15m ATR, used only when no
   * daily ATR is available (with daily bars the bound is `maxStopDailyAtr`).
   */
  readonly stopAtrMultiple: number;
  readonly targetRR: number;
  /** Time-of-day relative volume of the breakout bar (same slot, prior sessions). */
  readonly minRelativeVolume: number;
  readonly minAdx: number;
  readonly rsiUpper: number;
  readonly rsiLower: number;
  /** Maximum consecutive closed bars outside the opening range (0 = unlimited). */
  readonly freshBars: number;
  /** Minimum confluence score to emit a signal at all. */
  readonly minConfidence: number;
  /** Stop buffer beyond the opening-range anchor, in ATR. */
  readonly stopBufferAtr: number;
  /** Skip when the range-anchored stop is further than this many daily ATRs. */
  readonly maxStopDailyAtr: number;
  /** Opening-range width bounds in daily ATR (hard gate; skipped without daily bars). */
  readonly minRangeDailyAtr: number;
  readonly maxRangeDailyAtr: number;
  /** Skip when the signal close is more than this many ATR past the range edge. */
  readonly maxChaseAtr: number;
  /** ORB is a morning trade: no signal from a bar starting at/after this IST minute-of-day. */
  readonly lastEntryMinute: number;
}

export const DEFAULT_INTRADAY: IntradayParams = {
  orbMinutes: 15,
  atrPeriod: 14,
  stopAtrMultiple: 1.5,
  targetRR: 2,
  minRelativeVolume: 1.5,
  minAdx: 20,
  rsiUpper: 74,
  rsiLower: 26,
  freshBars: 2,
  minConfidence: 70,
  stopBufferAtr: 0.1,
  maxStopDailyAtr: 0.6,
  minRangeDailyAtr: 0.15,
  maxRangeDailyAtr: 1.0,
  maxChaseAtr: 0.5,
  lastEntryMinute: 10 * 60 + 45,
};

/**
 * Intraday equity profile — the only profile live in v1.
 *
 * Entry is an Opening Range Breakout confirmed by four independent things:
 * trend (Supertrend + EMA), strength (ADX), participation (relative volume),
 * and location (VWAP side). Hard exhaustion (RSI 80/20), participation
 * (time-of-day RVOL), freshness, chase (≤ 0.5 ATR past the range) and
 * morning-only gates block late chases.
 *
 * A breakout is only taken once the opening range is CLOSED. Trading a range
 * that is still forming means breaking out of a level that is still moving.
 * The range itself must be a sensible size against the daily ATR (0.15–1.0×),
 * and the stop is anchored to it — the range midpoint (15-min range) or the
 * opposite end (30-min range) — skipping the trade when that is more than
 * 0.6 daily ATR away rather than pulling the stop inside the structure.
 */
export interface IntradayOptions {
  /** Enforce Supertrend, EMA9/21, VWAP, ADX and close-location as hard prerequisites (used by 15m v2). */
  readonly hardGates?: boolean;
  /** Hard minimum breakout candle close-location (0–1, e.g. 0.65 = close in top/bottom 35% of bar with directional body). */
  readonly minCloseLoc?: number;
  /** Minimum volatility/cost stop floor as % of entry price (e.g. 0.75 on 15m). */
  readonly minStopPct?: number;
  /** Maximum stop distance as % of entry price — skips exhausted huge opening ranges (e.g. >1.15% on 5m ORB). */
  readonly maxStopPct?: number;
  /** Require Supertrend direction to agree with the breakout side (hard gate). */
  readonly requireSupertrend?: boolean;
  /**
   * Where the stop is anchored: the range midpoint ('mid', default — the
   * 15-min range on 5m bars) or the opposite end of the range ('opposite',
   * the 30-min range on 15m bars).
   */
  readonly rangeStop?: 'mid' | 'opposite';
}

export class IntradayProfile implements StrategyProfile {
  readonly style: TradingStyle = 'INTRADAY';
  readonly name = 'ORB + Supertrend + VWAP';
  readonly warmupBars: number;
  private readonly p: IntradayParams;
  private readonly opts: IntradayOptions;

  constructor(params: IntradayParams = DEFAULT_INTRADAY, opts: IntradayOptions = {}) {
    this.p = params;
    this.opts = opts;
    this.warmupBars = Math.max(params.atrPeriod, 26) + 5;
  }

  evaluate(ctx: StrategyContext): Signal | null {
    const { candles } = ctx;
    if (candles.length < this.warmupBars) return null;

    const now = ctx.clock.now();
    if (!inEntryWindow(now, Boolean(ctx.marketHoursEntry))) return null;

    const last = candles[candles.length - 1]!;
    const todayKey = istDateKey(now);
    // Warmup history spans prior sessions; before today's first bar exists the
    // last bar is yesterday's close, and its breakout is not today's trade.
    if (istDateKey(new Date(last.ts)) !== todayKey) return null;
    const sessionStart = sessionStartIndex(candles);
    const session = candles.slice(sessionStart);
    const price = last.close;
    const c = closes(candles);

    // Morning only: an opening-range break after late morning is a different trade.
    if (istMinutes(new Date(last.ts)) >= this.p.lastEntryMinute) return null;

    const range = openingRange(candles, this.p.orbMinutes);
    if (!range || !range.complete) return null;

    // Range size in daily ATR: a tiny range is noise, a huge one has no edge left.
    const orbWidth = range.high - range.low;
    const dAtr = dailyAtr(ctx.higherTf, todayKey);
    if (dAtr !== null && (orbWidth > this.p.maxRangeDailyAtr * dAtr || orbWidth < this.p.minRangeDailyAtr * dAtr)) return null;

    const state = orbState(range, price);
    if (state === 'INSIDE') return null;
    const side = state === 'ABOVE' ? 'BUY' : 'SELL';
    const long = side === 'BUY';

    // Freshness gate: only accept an ORB breakout while the current move outside
    // the opening range is fresh, never 1–2 hours after it already left the range.
    if (this.p.freshBars > 0) {
      const rangeEndMin = SESSION.OPEN + this.p.orbMinutes;
      let streak = 0;
      for (let i = candles.length - 1; i >= 0; i--) {
        const bar = candles[i]!;
        const d = new Date(bar.ts);
        if (istDateKey(d) !== todayKey || istMinutes(d) < rangeEndMin) break;
        if (orbState(range, bar.close) !== state) break;
        streak++;
        if (streak > this.p.freshBars) return null;
      }
    }

    const atrSeries = atr(candles, this.p.atrPeriod);
    const atrNow = latest(atrSeries);
    if (atrNow === null || atrNow <= 0) return null;

    const rsiNow = latest(rsi(c, 14));
    // Hard exhaustion gate: refuse vertical moves already overbought/oversold.
    if (rsiNow === null || (long ? rsiNow >= this.p.rsiUpper : rsiNow <= this.p.rsiLower)) return null;

    // Same-time-of-day RVOL: the opening is always loud, so the breakout bar is
    // compared with the same slot of earlier sessions, not yesterday's afternoon.
    const rvol = timeOfDayRvol(candles, sessionStart);
    // Hard participation gate: low-volume ORB pokes reverse frequently.
    if (this.p.minRelativeVolume > 0 && (rvol === null || rvol < this.p.minRelativeVolume)) return null;

    const st = supertrend(candles, 10, 3);
    const stDir = st.direction[st.direction.length - 1];
    const ema9 = latest(ema(c, 9));
    const ema21 = latest(ema(c, 21));
    const adxNow = latest(adx(candles, 14).adx);
    const vwArr = sessionVwap(session);
    const vwapNow = vwArr[vwArr.length - 1] ?? null;
    const barRange = last.high - last.low;
    const closeLoc = barRange > 0
      ? (long ? (last.close - last.low) / barRange : (last.high - last.close) / barRange)
      : 0.5;

    // Always trade on the right side of session VWAP (trade study: counter-VWAP ORB entries went 0/4).
    if (vwapNow !== null && (long ? price <= vwapNow : price >= vwapNow)) return null;

    // Decisive breakout candle guard: skip weak-wick pokes that close back inside the bar range.
    if (this.opts.minCloseLoc && this.opts.minCloseLoc > 0 && closeLoc < this.opts.minCloseLoc) return null;
    if (this.opts.requireSupertrend && stDir !== (long ? 1 : -1)) return null;

    if (this.opts.hardGates) {
      if (stDir !== (long ? 1 : -1)) return null;
      if (ema9 === null || ema21 === null || (long ? ema9 <= ema21 : ema9 >= ema21)) return null;
      if (adxNow === null || adxNow < this.p.minAdx) return null;
      if (vwapNow === null || (long ? price <= vwapNow : price >= vwapNow)) return null;
      if (closeLoc < 0.55) return null;
    }

    const triggerPrice = long ? range.high : range.low;
    const dir = long ? 1 : -1;
    // Do not chase: the signal close must still be near the range edge.
    if ((price - triggerPrice) * dir > this.p.maxChaseAtr * atrNow) return null;

    const checks: Confluence[] = [
      {
        name: 'orb',
        // Hard-gated in daily ATR above; without daily bars fall back to a loose 5m-ATR sanity check.
        passed: dAtr !== null || orbWidth <= atrNow * 6,
        weight: 2,
        detail: `ORB ${state} (${range.low.toFixed(2)}–${range.high.toFixed(2)})`,
      },
      {
        name: 'supertrend',
        passed: stDir === (long ? 1 : -1),
        weight: 2,
        detail: `Supertrend ${stDir === 1 ? 'up' : 'down'}`,
      },
      {
        name: 'ema',
        passed: ema9 !== null && ema21 !== null && (long ? ema9 > ema21 : ema9 < ema21),
        weight: 2,
        detail: `EMA9 ${long ? '>' : '<'} EMA21`,
      },
      {
        name: 'adx',
        passed: adxNow !== null && adxNow >= this.p.minAdx,
        weight: 2,
        detail: `ADX ${adxNow?.toFixed(1) ?? 'n/a'}`,
      },
      {
        name: 'volume',
        passed: rvol !== null && rvol >= Math.max(this.p.minRelativeVolume, 1.2),
        weight: 3,
        detail: `RVOL ${rvol?.toFixed(2) ?? 'n/a'}x`,
      },
      {
        name: 'vwap',
        passed: vwapNow !== null && (long ? price > vwapNow : price < vwapNow),
        weight: 2,
        detail: `price ${long ? 'above' : 'below'} VWAP`,
      },
      {
        name: 'rsi',
        passed: long ? rsiNow > 50 : rsiNow < 50,
        weight: 1,
        detail: `RSI ${rsiNow.toFixed(1)}`,
      },
      {
        name: 'closeStrong',
        passed: closeLoc >= 0.55 && (last.close - last.open) * (long ? 1 : -1) > 0,
        weight: 1,
        detail: `decisive close (${(closeLoc * 100).toFixed(0)}% of bar)`,
      },
    ];

    const confidence = scoreConfluence(checks);
    if (confidence < this.p.minConfidence) return null;

    // Stop anchored to the opening range: midpoint (15-min range) or the
    // opposite end (30-min range), plus a small buffer.
    const anchor = this.opts.rangeStop === 'opposite'
      ? (long ? range.low : range.high)
      : (range.high + range.low) / 2;
    const structural = (price - anchor) * dir + this.p.stopBufferAtr * atrNow;
    const maxStop = dAtr !== null ? this.p.maxStopDailyAtr * dAtr : this.p.stopAtrMultiple * atrNow;
    if (!(structural > 0) || structural > maxStop) return null;
    const minFloor = this.opts.minStopPct && this.opts.minStopPct > 0 ? price * (this.opts.minStopPct / 100) : 0;
    const stopDistance = Math.max(structural, minFloor);
    if (this.opts.maxStopPct && this.opts.maxStopPct > 0 && (stopDistance / price) * 100 > this.opts.maxStopPct) return null;
    const geometry = riskGeometry(side, price, stopDistance, stopDistance * this.p.targetRR);
    if (!geometry) return null;

    return buildSignal({
      ctx, style: this.style, side, geometry, atr: atrNow, confidence, checks,
      indicators: {
        atr: atrNow,
        adx: adxNow ?? 0,
        rsi: rsiNow,
        vwap: vwapNow ?? 0,
        rvol: rvol ?? 0,
        ema9: ema9 ?? 0,
        ema21: ema21 ?? 0,
        orbHigh: range.high,
        orbLow: range.low,
        triggerPrice,
        orbStop: anchor,
        dailyAtr: dAtr ?? 0,
        supertrend: st.value[st.value.length - 1] ?? 0,
      },
    });
  }
}

export const ORB_SUPERTREND_15M: StrategyDefinition = {
  id: 'ORB_SUPERTREND_15M',
  name: 'ORB + Supertrend + VWAP (15m)',
  style: 'INTRADAY',
  timeframe: '15m',
  description: '30-min opening range (0.15–1.0x daily ATR) breakout on closed 15m bars until 11:30 IST (first breakout bar only, <= 0.5 ATR past the range) with hard Supertrend, EMA9/21, ADX >= 25, time-of-day RVOL >= 1.5x, VWAP alignment, RSI room (<80 / >20), close strength; stop beyond the opposite end of the range (skip if > 0.6 daily ATR), >= 0.75% floor.',
  defaults: {
    ...DEFAULT_INTRADAY,
    orbMinutes: 30,
    minRelativeVolume: 1.5,
    minAdx: 25,
    rsiUpper: 74,
    rsiLower: 26,
    freshBars: 1,
    stopAtrMultiple: 2.0,
    targetRR: 2.0,
    minConfidence: 70,
    lastEntryMinute: 11 * 60 + 30,
  } as unknown as Params,
  bounds: {
    orbMinutes: { min: 15, max: 45, step: 15 },
    stopAtrMultiple: { min: 1.5, max: 3, step: 0.25 },
    targetRR: { min: 1.5, max: 3, step: 0.25 },
    minRelativeVolume: { min: 1.3, max: 2.5, step: 0.2 },
    minAdx: { min: 20, max: 32, step: 2 },
    rsiUpper: { min: 66, max: 85, step: 2 },
    rsiLower: { min: 15, max: 34, step: 2 },
    freshBars: { min: 1, max: 3, step: 1 },
    minConfidence: { min: 60, max: 85, step: 5 },
  },
  create(params) {
    return tagged(
      this.id,
      new IntradayProfile(clampParams(this, params) as unknown as IntradayParams, { hardGates: true, minStopPct: 0.75, rangeStop: 'opposite' }),
    );
  },
};

/** Trailing stop: only ever moves in the favourable direction. */
export function trailStop(
  side: 'BUY' | 'SELL',
  currentStop: Paise,
  price: Paise,
  atrValue: number,
  multiple: number,
): Paise {
  const gap = rupeesToPaise(atrValue * multiple);
  const candidate = (side === 'BUY' ? price - gap : price + gap) as Paise;
  // A stop that can loosen is not a stop.
  return (side === 'BUY'
    ? Math.max(currentStop, candidate)
    : Math.min(currentStop, candidate)) as Paise;
}
