import type { Signal, Side, TradingStyle } from '@tradeforger/core';
import { closes, latest, sma, ema, atr, adx } from '@tradeforger/indicators';
import {
  type StrategyProfile, type StrategyContext, type Confluence, scoreConfluence,
} from '../profile.ts';
import { type StrategyDefinition, tagged, clampParams } from '../definition.ts';
import { dailyVisibleCandles, clampStop, riskGeometry, buildSignal, closeLocation, fmt } from './common.ts';

export interface DonchianBreakoutParams {
  readonly channelPeriod: number;
  readonly volumePeriod: number;
  /** Breakout-day volume vs the trailing average. */
  readonly minVolumeRatio: number;
  readonly minAdx: number;
  readonly adxRisingBars: number;
  readonly trendPeriod: number;
  readonly atrPeriod: number;
  readonly minStopAtr: number;
  readonly stopAtrMultiple: number;
  readonly targetRR: number;
  /** 0/1. Equity delivery cannot be held short overnight in India, so off by default. */
  readonly allowShort: number;
  readonly minConfidence: number;
}

/** Long-term trend average, gated once the history is long enough to compute it. */
const LONG_TREND = 200;

export const DEFAULT_DONCHIAN_BREAKOUT: DonchianBreakoutParams = {
  channelPeriod: 20,
  volumePeriod: 20,
  minVolumeRatio: 1.5,
  minAdx: 20,
  adxRisingBars: 3,
  trendPeriod: 50,
  atrPeriod: 14,
  minStopAtr: 1.25,
  stopAtrMultiple: 2,
  targetRR: 2.5,
  allowShort: 0,
  minConfidence: 60,
};

/**
 * Donchian channel breakout (Turtle-style), daily.
 *
 * A close above the highest high of the previous N days — today excluded,
 * otherwise the channel would include the very bar being tested and could
 * never be broken — on above-average volume. Only the FIRST close beyond the
 * channel is taken; every subsequent day of a trend is also "a new N-day
 * high", and buying each of them is chasing.
 *
 * Only breakouts with the trend are taken: the close must be above a rising
 * EMA50 and, once 200 bars exist, above the SMA200 (hard gates — a channel
 * break under a falling average is a bear-market rally).
 *
 * The stop is the tighter of k·ATR and the N/2-day low (the classic Turtle
 * exit): whichever invalidates the breakout first, never closer than a
 * floor of ATR so ordinary noise does not stop it out.
 */
export class DonchianBreakoutProfile implements StrategyProfile {
  readonly style: TradingStyle = 'SWING';
  readonly name = 'Donchian Channel Breakout';
  readonly warmupBars: number;
  private readonly p: DonchianBreakoutParams;

  constructor(params: DonchianBreakoutParams = DEFAULT_DONCHIAN_BREAKOUT) {
    this.p = params;
    this.warmupBars = Math.max(params.channelPeriod + 2, params.volumePeriod + 1, params.trendPeriod + 5, 14 * 2 + params.adxRisingBars) + 2;
  }

  evaluate(ctx: StrategyContext): Signal | null {
    const p = this.p;
    const candles = dailyVisibleCandles(ctx.candles, ctx.clock.ms());
    const n = candles.length;
    if (n < this.warmupBars) return null;

    const last = candles[n - 1]!;
    const price = last.close;
    const prev = candles[n - 2]!;

    const channel = (end: number) => {
      const w = candles.slice(end - p.channelPeriod, end);
      return { high: Math.max(...w.map((b) => b.high)), low: Math.min(...w.map((b) => b.low)) };
    };
    const ch = channel(n - 1);
    const prevCh = channel(n - 2);

    let side: Side;
    if (price > ch.high && prev.close <= prevCh.high) side = 'BUY';
    else if (p.allowShort >= 1 && price < ch.low && prev.close >= prevCh.low) side = 'SELL';
    else return null;
    const long = side === 'BUY';
    const dir = long ? 1 : -1;

    const vols = candles.slice(n - 1 - p.volumePeriod, n - 1).map((b) => b.volume);
    const avgVol = vols.reduce((a, b) => a + b, 0) / vols.length;
    const volRatio = avgVol > 0 ? last.volume / avgVol : 0;
    if (volRatio < p.minVolumeRatio) return null;

    const atrNow = latest(atr(candles, p.atrPeriod));
    if (atrNow === null || atrNow <= 0) return null;

    const adxSeries = adx(candles, 14).adx;
    const adxNow = adxSeries[n - 1] ?? null;
    const adxThen = adxSeries[n - 1 - p.adxRisingBars] ?? null;

    const c = closes(candles);
    const trend = ema(c, p.trendPeriod);
    const tNow = trend[n - 1] ?? null;
    const tThen = trend[n - 6] ?? null;
    // Trend hard gate: with a rising (falling, for shorts) EMA, and the right side of the SMA200 when it exists.
    if (tNow === null || tThen === null || !((price - tNow) * dir > 0 && (tNow - tThen) * dir > 0)) return null;
    const sma200 = n >= LONG_TREND ? latest(sma(c, LONG_TREND)) : null;
    if (sma200 !== null && (price - sma200) * dir <= 0) return null;
    const level = long ? ch.high : ch.low;
    // Hard extension cap: refuse chasing +1.5 ATR earnings gaps past the breakout level.
    if ((price - level) * dir > 1.5 * atrNow) return null;

    const checks: Confluence[] = [
      {
        name: 'adx', passed: adxNow !== null && adxNow >= p.minAdx, weight: 2,
        detail: `ADX ${fmt(adxNow, 1)} ≥ ${p.minAdx}`,
      },
      {
        name: 'adxRising', passed: adxNow !== null && adxThen !== null && adxNow > adxThen, weight: 2,
        detail: 'ADX rising',
      },
      {
        // Price and the trend gate are given; stacked averages mark a mature uptrend.
        name: 'trendStack', passed: sma200 !== null && (tNow - sma200) * dir > 0,
        weight: 3,
        detail: `EMA${p.trendPeriod} ${long ? 'above' : 'below'} the SMA${LONG_TREND}`,
      },
      {
        name: 'volumeSurge', passed: volRatio >= Math.max(p.minVolumeRatio * 1.15, 1.5), weight: 2,
        detail: `Volume ${volRatio.toFixed(2)}x the ${p.volumePeriod}-day average`,
      },
      {
        name: 'strongClose', passed: closeLocation(last, side) >= 0.7, weight: 2,
        detail: `Closed near the day's ${long ? 'high' : 'low'}`,
      },
      {
        name: 'notExtended', passed: (price - level) * dir <= atrNow, weight: 2,
        detail: 'Within 1 ATR of the breakout level',
      },
    ];

    const confidence = scoreConfluence(checks);
    if (confidence < p.minConfidence) return null;

    const half = Math.max(2, Math.floor(p.channelPeriod / 2));
    const exitWindow = candles.slice(n - 1 - half, n - 1);
    const exitLevel = long
      ? Math.min(...exitWindow.map((b) => b.low))
      : Math.max(...exitWindow.map((b) => b.high));
    const structural = (price - exitLevel) * dir;
    const atrStop = atrNow * p.stopAtrMultiple;
    const stopDistance = clampStop(structural > 0 ? Math.min(structural, atrStop) : atrStop, atrNow, p.minStopAtr, p.stopAtrMultiple);
    const geometry = riskGeometry(side, price, stopDistance, stopDistance * p.targetRR);
    if (!geometry) return null;

    return buildSignal({
      ctx, style: this.style, side, geometry, atr: atrNow, confidence, checks,
      indicators: {
        atr: atrNow,
        triggerPrice: Number(level.toFixed(2)),
        channelHigh: ch.high,
        channelLow: ch.low,
        exitLevel,
        volumeRatio: volRatio,
        adx: adxNow ?? 0,
        trendEma: tNow,
        sma200: sma200 ?? 0,
      },
    });
  }
}

export const DONCHIAN_BREAKOUT: StrategyDefinition = {
  id: 'DONCHIAN_BREAKOUT',
  name: 'Donchian Channel Breakout',
  style: 'SWING',
  timeframe: '1d',
  description: 'First daily close beyond the prior N-day high on above-average volume, above a rising EMA50 and the SMA200, with ADX filter; stop at the tighter of k·ATR and the N/2-day low.',
  defaults: DEFAULT_DONCHIAN_BREAKOUT as unknown as StrategyDefinition['defaults'],
  bounds: {
    channelPeriod: { min: 10, max: 55, step: 5 },
    volumePeriod: { min: 10, max: 50, step: 5 },
    minVolumeRatio: { min: 1, max: 3, step: 0.25 },
    minAdx: { min: 10, max: 35, step: 1 },
    adxRisingBars: { min: 1, max: 6, step: 1 },
    trendPeriod: { min: 20, max: 100, step: 10 },
    minStopAtr: { min: 0.25, max: 1.5, step: 0.25 },
    stopAtrMultiple: { min: 1, max: 4, step: 0.25 },
    targetRR: { min: 1.5, max: 5, step: 0.25 },
    minConfidence: { min: 40, max: 90, step: 5 },
  },
  create(params) {
    return tagged('DONCHIAN_BREAKOUT', new DonchianBreakoutProfile(
      clampParams(DONCHIAN_BREAKOUT, params) as unknown as DonchianBreakoutParams,
    ));
  },
};
