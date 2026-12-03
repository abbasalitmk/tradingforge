import type { Signal, Side, TradingStyle } from '@tradeforger/core';
import { closes, latest, ema, atr, adx, relativeVolume, rsi } from '@tradeforger/indicators';
import {
  type StrategyProfile, type StrategyContext, type Confluence, scoreConfluence,
} from '../profile.ts';
import { type StrategyDefinition, tagged, clampParams } from '../definition.ts';
import { completeBars15 } from '../bias.ts';
import { intradayFrame, sessionVwap, structuralStop, riskGeometry, buildSignal, closeLocation, fmt } from './common.ts';

export interface EmaCrossParams {
  readonly atrPeriod: number;
  readonly emaFast: number;
  readonly emaSlow: number;
  /** 5-minute ADX the cross needs — a cross in a flat market is a coin flip. */
  readonly minAdx: number;
  readonly minRelativeVolume: number;
  /**
   * Maximum bars back for the pullback swing the stop sits beyond: the swing
   * is the extreme since EMA9 last crossed to the other side of EMA21.
   */
  readonly swingBars: number;
  /** Skip when the close is more than this many ATR beyond EMA21 (a chase). */
  readonly maxExtensionAtr: number;
  readonly stopBufferAtr: number;
  readonly minStopAtr: number;
  readonly maxStopAtr: number;
  readonly targetRR: number;
  readonly minConfidence: number;
}

export const DEFAULT_EMA_CROSS: EmaCrossParams = {
  atrPeriod: 14,
  emaFast: 9,
  emaSlow: 21,
  minAdx: 22,
  minRelativeVolume: 1.2,
  swingBars: 12,
  maxExtensionAtr: 1.0,
  stopBufferAtr: 0.1,
  minStopAtr: 0.5,
  maxStopAtr: 2.5,
  targetRR: 2,
  minConfidence: 60,
};

/**
 * 9/21 EMA crossover on closed 5-minute bars, taken only when the 15-minute
 * EMA20/50 trend points the same way and the 5-minute ADX shows a trend. The
 * cross alone whipsaws; aligned with the higher timeframe it is the moment a
 * pullback inside that trend ends. Stop beyond that pullback's extreme —
 * the lowest low (highest high) since EMA9 crossed to the other side of
 * EMA21 — and the trade is skipped when that is too far away, or when the
 * cross bar has already run more than 1 ATR from EMA21.
 */
export class EmaCrossProfile implements StrategyProfile {
  readonly style: TradingStyle = 'INTRADAY';
  readonly name = '9/21 EMA Crossover';
  readonly warmupBars: number;
  private readonly p: EmaCrossParams;

  constructor(params: EmaCrossParams = DEFAULT_EMA_CROSS) {
    this.p = params;
    this.warmupBars = Math.max(params.emaSlow * 2 + 2, params.atrPeriod * 2 + 2, 55);
  }

  evaluate(ctx: StrategyContext): Signal | null {
    const frame = intradayFrame(ctx, this.warmupBars);
    if (!frame) return null;
    const { candles, session, last } = frame;
    const p = this.p;
    const c = closes(candles);
    const n = c.length;
    const fast = ema(c, p.emaFast);
    const slow = ema(c, p.emaSlow);
    const [f1, s1, f0, s0] = [fast[n - 1], slow[n - 1], fast[n - 2], slow[n - 2]];
    if (f1 == null || s1 == null || f0 == null || s0 == null) return null;
    let side: Side;
    if (f1 > s1 && f0 <= s0) side = 'BUY';
    else if (f1 < s1 && f0 >= s0) side = 'SELL';
    else return null;
    const long = side === 'BUY';
    const dir = long ? 1 : -1;

    // Higher-timeframe alignment: 5m checks 15m EMA20/50; 15m checks daily higherTf EMA20 (when supplied) or 15m EMA20/50.
    const bars15 = completeBars15(candles);
    const isAlready15m = bars15.length === candles.length;
    const c15 = bars15.map((b) => b.close);
    const e20 = latest(ema(c15, 20));
    const e50 = latest(ema(c15, 50));
    if (e20 === null || e50 === null || (e20 - e50) * dir <= 0) return null;
    if (isAlready15m && ctx.higherTf && ctx.higherTf.length >= 22) {
      const dc = closes(ctx.higherTf);
      const dEma20 = latest(ema(dc, 20));
      const dLast = dc[dc.length - 1]!;
      if (dEma20 !== null && (dLast - dEma20) * dir <= 0) return null;
    }

    const adxNow = latest(adx(candles, 14).adx);
    if (adxNow === null || adxNow <= p.minAdx) return null;
    const atrNow = latest(atr(candles, p.atrPeriod));
    if (atrNow === null || atrNow <= 0) return null;
    const rvol = latest(relativeVolume(candles, 20));
    if (p.minRelativeVolume > 0 && (rvol === null || rvol < p.minRelativeVolume)) return null;
    const rsiNow = latest(rsi(c, 14));
    if (rsiNow === null || (long ? rsiNow >= 72 : rsiNow <= 28)) return null;

    const price = last.close;
    const vwNow = sessionVwap(session)[session.length - 1]!;
    // Hard VWAP & candle direction gates.
    if ((price - vwNow) * dir <= 0) return null;
    if ((last.close - last.open) * dir <= 0) return null;

    // Do not chase: a cross bar already stretched far from EMA21 is late.
    if ((price - s1) * dir > p.maxExtensionAtr * atrNow) return null;

    // The pullback the cross ends: every bar since EMA9 crossed to the other
    // side of EMA21 (capped at swingBars, and kept inside today's session so
    // an overnight gap never bloats the stop).
    const sessionStart = n - session.length;
    const earliest = Math.max(sessionStart, n - Math.max(1, p.swingBars));
    let from = n - 2;
    while (from - 1 >= earliest) {
      const fp = fast[from - 1], sp = slow[from - 1];
      if (fp == null || sp == null || (fp - sp) * dir > 0) break;
      from--;
    }
    from = Math.max(earliest, Math.min(from, n - 1));
    const recent = candles.slice(from, n);
    const swing = long ? Math.min(...recent.map((b) => b.low)) : Math.max(...recent.map((b) => b.high));

    const checks: Confluence[] = [
      { name: 'adxStrong', passed: adxNow >= p.minAdx + 3, weight: 2, detail: `ADX ${fmt(adxNow, 1)} strong trend` },
      { name: 'volumeSurge', passed: (rvol ?? 0) >= Math.max(p.minRelativeVolume * 1.15, 1.3), weight: 2, detail: `RVOL ${fmt(rvol)}x` },
      { name: 'closeStrong', passed: closeLocation(last, side) >= 0.6, weight: 2, detail: 'Cross bar closed near its extreme' },
      { name: 'rsiRoom', passed: long ? rsiNow >= 50 && rsiNow < 68 : rsiNow <= 50 && rsiNow > 32, weight: 2, detail: `RSI ${fmt(rsiNow, 1)} with room` },
      { name: 'priceSide', passed: (price - f1) * dir > 0, weight: 2, detail: `Price ${long ? 'above' : 'below'} EMA${p.emaFast}` },
    ];
    const confidence = scoreConfluence(checks);
    if (confidence < p.minConfidence) return null;

    const structural = (price - swing) * dir + p.stopBufferAtr * atrNow;
    const stopDistance = structuralStop(structural, atrNow, p.minStopAtr, p.maxStopAtr);
    if (stopDistance === null) return null;
    const geometry = riskGeometry(side, price, stopDistance, stopDistance * p.targetRR);
    if (!geometry) return null;

    return buildSignal({
      ctx, style: this.style, side, geometry, atr: atrNow, confidence, checks,
      indicators: { atr: atrNow, emaFast: f1, emaSlow: s1, ema20_15m: e20, ema50_15m: e50, adx: adxNow, vwap: vwNow, swing, triggerPrice: f1, rvol: rvol ?? 0, rsi: rsiNow },
    });
  }
}

export const EMA_CROSS: StrategyDefinition = {
  id: 'EMA_CROSS_9_21',
  name: '9/21 EMA Crossover (15-min aligned)',
  style: 'INTRADAY',
  timeframe: '5m',
  description: '5-min EMA9/21 cross on a closed bar, with the 15-min EMA20/50 trend agreeing and 5-min ADX above 22, within 1 ATR of EMA21; stop beyond the pullback swing since EMA9 crossed EMA21 (skip if > 2.5 ATR).',
  defaults: DEFAULT_EMA_CROSS as unknown as StrategyDefinition['defaults'],
  bounds: {
    minAdx: { min: 15, max: 35, step: 1 },
    minRelativeVolume: { min: 0.8, max: 2.5, step: 0.1 },
    swingBars: { min: 3, max: 20, step: 1 },
    maxExtensionAtr: { min: 0.5, max: 2, step: 0.25 },
    stopBufferAtr: { min: 0, max: 1, step: 0.1 },
    minStopAtr: { min: 0.25, max: 1.5, step: 0.25 },
    maxStopAtr: { min: 1.5, max: 4, step: 0.25 },
    targetRR: { min: 1.2, max: 4, step: 0.25 },
    minConfidence: { min: 40, max: 90, step: 5 },
  },
  create(params) {
    return tagged('EMA_CROSS_9_21', new EmaCrossProfile(clampParams(EMA_CROSS, params) as unknown as EmaCrossParams));
  },
};

export const EMA_CROSS_9_21_15M: StrategyDefinition = {
  id: 'EMA_CROSS_9_21_15M',
  name: '9/21 EMA Crossover (15m)',
  style: 'INTRADAY',
  timeframe: '15m',
  description: '15-minute EMA9/21 crossover aligned with 15-min EMA20/50 trend, ADX > 22, >=1.2x RVOL and fresh RSI room.',
  defaults: {
    ...DEFAULT_EMA_CROSS,
    swingBars: 12,
    minStopAtr: 0.75,
    maxStopAtr: 2.5,
    targetRR: 2,
  } as unknown as StrategyDefinition['defaults'],
  bounds: EMA_CROSS.bounds,
  create(params) {
    return tagged('EMA_CROSS_9_21_15M', new EmaCrossProfile(clampParams(EMA_CROSS_9_21_15M, params) as unknown as EmaCrossParams));
  },
};
