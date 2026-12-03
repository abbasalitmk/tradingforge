import type { Signal, TradingStyle } from '@tradeforger/core';
import {
  closes, latest, prior, sma, ema, atr, macd, adx,
  rsi, relativeVolume, findLevels,
} from '@tradeforger/indicators';
import {
  type StrategyProfile, type StrategyContext, type Confluence,
  scoreConfluence,
} from './profile.ts';
import { dailyVisibleCandles, riskGeometry, buildSignal, structuralStop } from './strategies/common.ts';

export interface SwingParams {
  readonly emaFastPeriod: number;
  readonly emaSlowPeriod: number;
  readonly atrPeriod: number;
  /**
   * Widest structural stop accepted, in ATRs. The stop sits under the
   * pullback low and the slow EMA; a setup whose invalidation level is
   * further away than this is skipped rather than given a stop that means
   * nothing.
   */
  readonly stopAtrMultiple: number;
  /** Target in R when the prior swing high is nearer than 1.5R (or price is already above it). */
  readonly targetRR: number;
  /** Pullback-day RVOL at or below this reads as drying volume (sellers absent). */
  readonly maxPullbackRvol: number;
  readonly minAdx: number;
  readonly rsiMin: number;
  readonly rsiMax: number;
  /** 0/1. Equity delivery cannot be held short overnight in India, so off by default. */
  readonly allowShort?: number;
  readonly minConfidence: number;
}

export const DEFAULT_SWING: SwingParams = {
  emaFastPeriod: 20,
  emaSlowPeriod: 50,
  atrPeriod: 14,
  stopAtrMultiple: 2,
  targetRR: 2,
  maxPullbackRvol: 0.9,
  minAdx: 18,
  rsiMin: 40,
  rsiMax: 65,
  minConfidence: 65,
};

/** Long-term trend filter: close above a rising SMA200 (slope over one month). */
const TREND_SMA = 200;
const TREND_SLOPE_BARS = 21;
/** Bars whose extreme is the pullback's invalidation level. */
const PULLBACK_BARS = 5;
/** Bars searched for the prior swing high used as the natural objective. */
const SWING_TARGET_BARS = 20;
/** The swing high is used as the target only when it pays at least this many R. */
const MIN_SWING_RR = 1.5;
/** Floor on the structural stop so ordinary daily noise does not take it. */
const MIN_STOP_ATR = 1;

/**
 * Swing equity profile.
 *
 * Designed for multi-day position holding using daily candles.
 * Focuses on high-expectancy trend pullbacks:
 *  - Long-term trend: close above a rising SMA200 (hard gate)
 *  - Primary trend defined by EMA20 / EMA50 alignment, separated by ≥ 1%
 *  - Pullback to value zone near EMA20 or horizontal pivot S/R
 *  - Momentum turning back up: MACD histogram rising, RSI in prime zone
 *  - Volume drying up on the pullback (sellers absent)
 *  - Structural stop under the pullback low and EMA50 (skipped if > 2 ATR);
 *    target the prior 20-day swing high when it pays ≥ 1.5R, else 2R
 *  - Product type is 'D' (Delivery/CNC) — positions survive across sessions;
 *    the engine trails a chandelier stop once in the trade
 */
export class SwingProfile implements StrategyProfile {
  readonly style: TradingStyle = 'SWING';
  readonly name = 'EMA Trend + MACD + RSI Pullback';
  readonly warmupBars: number;
  private readonly p: SwingParams;

  constructor(params: SwingParams = DEFAULT_SWING) {
    this.p = params;
    this.warmupBars = Math.max(params.emaSlowPeriod + 10, TREND_SMA + TREND_SLOPE_BARS);
  }

  evaluate(ctx: StrategyContext): Signal | null {
    const candles = dailyVisibleCandles(ctx.candles, ctx.clock.ms());
    const n = candles.length;
    if (n < this.warmupBars) return null;

    const last = candles[n - 1]!;
    const price = last.close;
    const c = closes(candles);

    const atrSeries = atr(candles, this.p.atrPeriod);
    const atrNow = latest(atrSeries);
    if (atrNow === null || atrNow <= 0) return null;

    const emaFast = latest(ema(c, this.p.emaFastPeriod));
    const emaSlow = latest(ema(c, this.p.emaSlowPeriod));
    if (emaFast === null || emaSlow === null) return null;

    const adxNow = latest(adx(candles, 14).adx);
    if (adxNow === null || adxNow < this.p.minAdx) return null;

    // Minimum EMA separation (1%) to ensure an active trend rather than intertwined chop
    const emaSep = Math.abs(emaFast - emaSlow) / emaSlow;
    if (emaSep < 0.01) return null;

    // Trend direction determined by EMA alignment (delivery is long-only unless allowShort >= 1)
    const isBullTrend = emaFast > emaSlow && price > emaSlow;
    const isBearTrend = (this.p.allowShort ?? 0) >= 1 && emaFast < emaSlow && price < emaSlow;
    if (!isBullTrend && !isBearTrend) return null;

    const side = isBullTrend ? 'BUY' : 'SELL';
    const long = side === 'BUY';
    const dir = long ? 1 : -1;

    // Long-term trend hard gate: on the right side of a SMA200 sloping the same way.
    const trendSma = sma(c, TREND_SMA);
    const smaNow = trendSma[n - 1] ?? null;
    const smaThen = trendSma[n - 1 - TREND_SLOPE_BARS] ?? null;
    if (smaNow === null || smaThen === null) return null;
    if (!((price - smaNow) * dir > 0 && (smaNow - smaThen) * dir > 0)) return null;

    // Pullback proximity hard gate: avoid chasing stocks extended > 6% above EMA20.
    const emaDistancePct = Math.abs(price - emaFast) / price;
    if (emaDistancePct > 0.06) return null;
    const nearEma = emaDistancePct <= 0.035;

    const macdRes = macd(c, 12, 26, 9);
    const macdHist = latest(macdRes.histogram);
    const macdHistPrior = prior(macdRes.histogram, 1);
    const rsiNow = latest(rsi(c, 14));
    const rvol = latest(relativeVolume(candles, 20));

    // Support and Resistance pivots
    const levels = findLevels(candles, 3, 0.015);
    const nearbyLevel = long
      ? levels.support.find((s) => Math.abs(price - s.price) / price <= 0.02)
      : levels.resistance.find((r) => Math.abs(price - r.price) / price <= 0.02);

    // MACD momentum: at the end of a pullback the histogram must be turning back
    // in the trend direction. A positive-but-falling histogram is the pullback
    // still in progress.
    const macdTurning = macdHist !== null && macdHistPrior !== null && (macdHist - macdHistPrior) * dir > 0;

    // RSI criteria: healthy momentum, not exhausted
    const rsiValid = rsiNow !== null && (long
      ? rsiNow >= this.p.rsiMin && rsiNow <= this.p.rsiMax
      : rsiNow >= (100 - this.p.rsiMax) && rsiNow <= (100 - this.p.rsiMin));

    const checks: Confluence[] = [
      {
        name: 'pullback_zone',
        passed: nearEma,
        weight: 3,
        detail: `Price near EMA${this.p.emaFastPeriod} (${(emaDistancePct * 100).toFixed(1)}% distance)`,
      },
      {
        name: 'macd_momentum',
        passed: macdTurning,
        weight: 3,
        detail: `MACD histogram turning ${long ? 'up' : 'down'}`,
      },
      {
        name: 'rsi_acceleration',
        passed: rsiValid,
        weight: 2,
        detail: `RSI ${rsiNow?.toFixed(1) ?? 'n/a'} in optimal swing zone`,
      },
      {
        name: 'adx_trend_strength',
        passed: adxNow >= this.p.minAdx + 2,
        weight: 2,
        detail: `ADX ${adxNow.toFixed(1)} strong trend`,
      },
      {
        // A healthy pullback comes on light volume: sellers are absent, not in control.
        name: 'volume_participation',
        passed: rvol !== null && rvol < this.p.maxPullbackRvol,
        weight: 2,
        detail: `Pullback volume drying up (RVOL ${rvol?.toFixed(2) ?? 'n/a'}x)`,
      },
      {
        name: 'pivot_confluence',
        passed: nearbyLevel !== undefined,
        weight: 2,
        detail: nearbyLevel
          ? `Near pivot ${long ? 'support' : 'resistance'} ₹${nearbyLevel.price.toFixed(2)} (${nearbyLevel.touches} touches)`
          : 'No immediate pivot confluence',
      },
    ];

    const confidence = scoreConfluence(checks);
    if (confidence < this.p.minConfidence) return null;

    // Structural stop: beyond both the pullback extreme and the slow EMA, plus a buffer.
    const recent = candles.slice(n - PULLBACK_BARS);
    const pullbackExtreme = long
      ? Math.min(...recent.map((b) => b.low))
      : Math.max(...recent.map((b) => b.high));
    const invalidation = long ? Math.min(pullbackExtreme, emaSlow) : Math.max(pullbackExtreme, emaSlow);
    const stopDistance = structuralStop((price - invalidation) * dir + 0.25 * atrNow, atrNow, MIN_STOP_ATR, this.p.stopAtrMultiple);
    if (stopDistance === null) return null;

    // Target: the prior swing extreme — the natural objective of a pullback — when it pays ≥ 1.5R.
    const swingWindow = candles.slice(n - 1 - SWING_TARGET_BARS, n - 1);
    const swingLevel = long
      ? Math.max(...swingWindow.map((b) => b.high))
      : Math.min(...swingWindow.map((b) => b.low));
    const swingRoom = (swingLevel - price) * dir;
    const useSwing = swingRoom >= stopDistance * MIN_SWING_RR;
    const targetDistance = useSwing ? swingRoom : stopDistance * this.p.targetRR;

    const geometry = riskGeometry(side, price, stopDistance, targetDistance);
    if (!geometry) return null;

    return buildSignal({
      ctx, style: this.style, side, geometry, atr: atrNow, confidence, checks,
      indicators: {
        atr: atrNow,
        triggerPrice: Number((long ? last.high + 0.05 : last.low - 0.05).toFixed(2)),
        emaFast,
        emaSlow,
        sma200: smaNow,
        rsi: rsiNow ?? 0,
        macdHist: macdHist ?? 0,
        adx: adxNow,
        rvol: rvol ?? 0,
        pivotLevel: nearbyLevel?.price ?? 0,
        swingLevel,
        targetFromSwing: useSwing ? 1 : 0,
      },
    });
  }
}
