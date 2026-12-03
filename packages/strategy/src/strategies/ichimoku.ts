import type { Candle, Signal, Side, TradingStyle } from '@tradeforger/core';
import { latest, atr } from '@tradeforger/indicators';
import {
  type StrategyProfile, type StrategyContext, type Confluence, scoreConfluence,
} from '../profile.ts';
import { type StrategyDefinition, tagged, clampParams } from '../definition.ts';
import { dailyVisibleCandles, structuralStop, riskGeometry, buildSignal, fmt } from './common.ts';

export interface IchimokuParams {
  readonly tenkanPeriod: number;
  readonly kijunPeriod: number;
  readonly senkouBPeriod: number;
  /** Cloud shift forward and Chikou shift back, in bars. */
  readonly displacement: number;
  readonly atrPeriod: number;
  readonly minStopAtr: number;
  readonly stopAtrMultiple: number;
  readonly targetRR: number;
  /** 0/1. Equity delivery cannot be held short overnight in India, so off by default. */
  readonly allowShort: number;
  readonly minConfidence: number;
}

export const DEFAULT_ICHIMOKU: IchimokuParams = {
  tenkanPeriod: 9,
  kijunPeriod: 26,
  senkouBPeriod: 52,
  displacement: 26,
  atrPeriod: 14,
  minStopAtr: 1.25,
  stopAtrMultiple: 2.5,
  targetRR: 2,
  allowShort: 0,
  minConfidence: 60,
};

/** Midpoint of the highest high and lowest low over `period` bars ending at `end` (inclusive). */
function midpoint(candles: readonly Candle[], end: number, period: number): number | null {
  if (end - period + 1 < 0) return null;
  let hi = -Infinity, lo = Infinity;
  for (let i = end - period + 1; i <= end; i++) {
    hi = Math.max(hi, candles[i]!.high);
    lo = Math.min(lo, candles[i]!.low);
  }
  return (hi + lo) / 2;
}

/**
 * Ichimoku Kinko Hyo, daily (after Vibe-Trading's `ichimoku` skill).
 *
 * Fires only on a Tenkan/Kijun cross. The cloud under today's bar is the one
 * projected `displacement` bars ago, so nothing here reads the future: Senkou
 * spans are computed from bars that had already closed. Price above the cloud
 * and the Kijun, and a free Chikou — today's close above the close
 * `displacement` bars ago AND above the cloud as it stood then — are hard
 * gates: without them the cross is noise inside a range. The stop sits 0.25
 * ATR beyond the Kijun, the system's own equilibrium line; when that is
 * further than `stopAtrMultiple` ATR the trade is skipped, not tightened.
 */
export class IchimokuProfile implements StrategyProfile {
  readonly style: TradingStyle = 'SWING';
  readonly name = 'Ichimoku Cloud';
  readonly warmupBars: number;
  private readonly p: IchimokuParams;

  constructor(params: IchimokuParams = DEFAULT_ICHIMOKU) {
    this.p = params;
    // The Chikou is checked against the cloud as it stood `displacement` bars ago,
    // itself projected from `displacement` bars before that.
    this.warmupBars = params.senkouBPeriod + params.displacement * 2 + 2;
  }

  evaluate(ctx: StrategyContext): Signal | null {
    const p = this.p;
    const candles = dailyVisibleCandles(ctx.candles, ctx.clock.ms());
    const n = candles.length;
    if (n < this.warmupBars) return null;

    const tenkan = (i: number) => midpoint(candles, i, p.tenkanPeriod);
    const kijun = (i: number) => midpoint(candles, i, p.kijunPeriod);
    const tNow = tenkan(n - 1), kNow = kijun(n - 1);
    const tPrev = tenkan(n - 2), kPrev = kijun(n - 2);
    if (tNow === null || kNow === null || tPrev === null || kPrev === null) return null;

    let side: Side;
    if (tNow > kNow && tPrev <= kPrev) side = 'BUY';
    else if (p.allowShort >= 1 && tNow < kNow && tPrev >= kPrev) side = 'SELL';
    else return null;
    const long = side === 'BUY';
    const dir = long ? 1 : -1;

    const at = n - 1 - p.displacement;
    const tAt = tenkan(at), kAt = kijun(at);
    const spanA = tAt !== null && kAt !== null ? (tAt + kAt) / 2 : null;
    const spanB = midpoint(candles, at, p.senkouBPeriod);
    if (spanA === null || spanB === null) return null;
    const cloudTop = Math.max(spanA, spanB);
    const cloudBottom = Math.min(spanA, spanB);

    const last = candles[n - 1]!;
    const price = last.close;
    const chikouBar = candles[n - 1 - p.displacement]!;
    const chikouRef = chikouBar.close;
    const kijunThen = kijun(n - 6);

    // The cloud under the Chikou's bar: projected from `displacement` bars before it.
    const atC = n - 1 - p.displacement * 2;
    const tC = tenkan(atC), kC = kijun(atC);
    const spanBC = midpoint(candles, atC, p.senkouBPeriod);
    if (tC === null || kC === null || spanBC === null) return null;
    const chikouCloudTop = Math.max((tC + kC) / 2, spanBC);
    const chikouCloudBottom = Math.min((tC + kC) / 2, spanBC);

    const atrNow = latest(atr(candles, p.atrPeriod));
    if (atrNow === null || atrNow <= 0) return null;

    // Hard gates: price must be cleanly outside the Kumo cloud AND on the right side of Kijun.
    if (long ? price <= cloudTop || price <= kNow : price >= cloudBottom || price >= kNow) return null;
    // Chikou hard gate: free of the price and the cloud `displacement` bars back.
    if (long ? price <= chikouRef || price <= chikouCloudTop : price >= chikouRef || price >= chikouCloudBottom) return null;

    // Leading cloud projected forward from today's bar (future Kumo color).
    const leadSpanA = (tNow + kNow) / 2;
    const leadSpanB = midpoint(candles, n - 1, p.senkouBPeriod);
    const vols = candles.slice(Math.max(0, n - 21), n - 1).map((b) => b.volume);
    const avgVol = vols.length ? vols.reduce((a, b) => a + b, 0) / vols.length : 0;
    const volRatio = avgVol > 0 ? last.volume / avgVol : 1;

    const checks: Confluence[] = [
      {
        name: 'leadingCloud', passed: leadSpanB !== null && (leadSpanA - leadSpanB) * dir > 0, weight: 3,
        detail: `${long ? 'Bullish' : 'Bearish'} leading cloud`,
      },
      {
        name: 'cloudColour', passed: (spanA - spanB) * dir > 0, weight: 2,
        detail: `${long ? 'Bullish' : 'Bearish'} cloud (Span A ${long ? '>' : '<'} Span B)`,
      },
      {
        // The gate needs the close clear; a Chikou clear of that bar's whole range has open space.
        name: 'chikouClear', passed: long ? price > chikouBar.high : price < chikouBar.low, weight: 2,
        detail: `Chikou clear of the ${p.displacement}-bars-ago range and cloud`,
      },
      {
        name: 'kijunSlope', passed: kijunThen !== null && (kNow - kijunThen) * dir > 0, weight: 2,
        detail: `Kijun ${long ? 'rising' : 'falling'}`,
      },
      {
        name: 'volume', passed: volRatio >= 1.1, weight: 1,
        detail: `Volume ${volRatio.toFixed(2)}x average`,
      },
    ];

    const confidence = scoreConfluence(checks);
    if (confidence < p.minConfidence) return null;

    const structural = (price - kNow) * dir + 0.25 * atrNow;
    const stopDistance = structuralStop(structural, atrNow, p.minStopAtr, p.stopAtrMultiple);
    if (stopDistance === null) return null;
    const geometry = riskGeometry(side, price, stopDistance, stopDistance * p.targetRR);
    if (!geometry) return null;

    return buildSignal({
      ctx, style: this.style, side, geometry, atr: atrNow, confidence, checks,
      indicators: {
        atr: atrNow, tenkan: tNow, kijun: kNow, spanA, spanB, chikouRef, volumeRatio: volRatio,
        // A trend-continuation cross: the live price must trade through the signal bar.
        triggerPrice: Number((long ? last.high + 0.05 : last.low - 0.05).toFixed(2)),
      },
    });
  }
}

export const ICHIMOKU_CLOUD: StrategyDefinition = {
  id: 'ICHIMOKU_CLOUD',
  name: 'Ichimoku Cloud',
  style: 'SWING',
  timeframe: '1d',
  description: 'Daily Tenkan/Kijun cross above the cloud with a free Chikou (above price and cloud 26 bars back); stop 0.25 ATR beyond the Kijun, skipped if wider than 2.5 ATR.',
  defaults: DEFAULT_ICHIMOKU as unknown as StrategyDefinition['defaults'],
  bounds: {
    tenkanPeriod: { min: 5, max: 20, step: 1 },
    kijunPeriod: { min: 15, max: 40, step: 1 },
    senkouBPeriod: { min: 30, max: 80, step: 2 },
    displacement: { min: 15, max: 35, step: 1 },
    atrPeriod: { min: 7, max: 28, step: 1 },
    minStopAtr: { min: 0.75, max: 1.5, step: 0.25 },
    stopAtrMultiple: { min: 1.5, max: 4, step: 0.25 },
    targetRR: { min: 1.5, max: 4, step: 0.25 },
    minConfidence: { min: 40, max: 90, step: 5 },
  },
  create(params) {
    return tagged('ICHIMOKU_CLOUD', new IchimokuProfile(clampParams(ICHIMOKU_CLOUD, params) as unknown as IchimokuParams));
  },
};
