import type { Signal, TradingStyle } from '@tradeforger/core';
import { closes, latest, sma, ema, atr, adx, rsi } from '@tradeforger/indicators';
import {
  type StrategyProfile, type StrategyContext, type Confluence, scoreConfluence,
} from '../profile.ts';
import { type StrategyDefinition, tagged, clampParams } from '../definition.ts';
import {
  dailyVisibleCandles, clampStop, riskGeometry, buildSignal, closeLocation, fmt,
} from './common.ts';

/*
 * Phase 3 Institutional Daily Swing Delivery Strategies (NSE CNC Long-Only).
 */

// ───────────────────── 1. Minervini VCP Breakout (1d) ─────────────────────

export interface VcpBreakoutParams {
  readonly atrPeriod: number;
  readonly pivotPeriod: number;
  readonly maxContractionRatio: number;
  readonly minVolumeRatio: number;
  readonly minStopAtr: number;
  readonly maxStopAtr: number;
  readonly targetRR: number;
  readonly minConfidence: number;
}

export const DEFAULT_VCP_BREAKOUT: VcpBreakoutParams = {
  atrPeriod: 14,
  pivotPeriod: 10,
  maxContractionRatio: 0.72,
  minVolumeRatio: 1.5,
  minStopAtr: 1.2,
  maxStopAtr: 2.5,
  targetRR: 2.8,
  minConfidence: 60,
};

/**
 * Mark Minervini Volatility Contraction Pattern (VCP), long-only CNC delivery:
 * Stage-2 uptrend (Close > SMA50 > SMA150/EMA100, within 25% of 52W/200d high),
 * progressive range contraction + volume dry-up, then breakout above pivot high on >= 1.5x RVOL.
 */
export class VcpBreakoutProfile implements StrategyProfile {
  readonly style: TradingStyle = 'SWING';
  readonly name = 'VCP Volatility Contraction Breakout';
  readonly warmupBars: number;
  private readonly p: VcpBreakoutParams;

  constructor(params: VcpBreakoutParams = DEFAULT_VCP_BREAKOUT) {
    this.p = params;
    this.warmupBars = 110;
  }

  evaluate(ctx: StrategyContext): Signal | null {
    const candles = dailyVisibleCandles(ctx.candles, ctx.clock.ms());
    const n = candles.length;
    if (n < this.warmupBars) return null;
    const p = this.p;
    const c = closes(candles);
    const last = candles[n - 1]!;
    const price = last.close;

    const sma50 = latest(sma(c, 50));
    const longTrend = n >= 160 ? latest(sma(c, 150)) : latest(ema(c, 100));
    const atrNow = latest(atr(candles, p.atrPeriod));
    if (sma50 === null || longTrend === null || atrNow === null || atrNow <= 0) return null;

    // Stage-2 uptrend template: Close > SMA50 > longTrend and within 25% of 200d high.
    if (!(price > sma50 && sma50 > longTrend)) return null;
    const highWindow = candles.slice(Math.max(0, n - 250), n);
    const peak52w = Math.max(...highWindow.map((b) => b.high));
    if (price < peak52w * 0.75) return null;

    // Contraction check: recent 10-day range strictly tighter than prior 20-day range.
    const recentBase = candles.slice(n - 1 - p.pivotPeriod, n - 1);
    const earlierBase = candles.slice(n - 1 - p.pivotPeriod * 3, n - 1 - p.pivotPeriod);
    if (recentBase.length < p.pivotPeriod || earlierBase.length < p.pivotPeriod) return null;
    const recentHi = Math.max(...recentBase.map((b) => b.high));
    const recentLo = Math.min(...recentBase.map((b) => b.low));
    const earlierHi = Math.max(...earlierBase.map((b) => b.high));
    const earlierLo = Math.min(...earlierBase.map((b) => b.low));
    const recentRange = recentHi - recentLo;
    const earlierRange = earlierHi - earlierLo;
    if (!(earlierRange > 0) || recentRange / earlierRange > p.maxContractionRatio) return null;

    // Pivot breakout on expanding volume.
    if (price <= recentHi || candles[n - 2]!.close > recentHi) return null;
    if (price - recentHi > 1.5 * atrNow) return null;
    const avgVol = candles.slice(n - 21, n - 1).reduce((s, b) => s + b.volume, 0) / 20;
    const volRatio = avgVol > 0 ? last.volume / avgVol : 0;
    if (volRatio < p.minVolumeRatio) return null;

    const baseAvgVol = recentBase.reduce((s, b) => s + b.volume, 0) / recentBase.length;
    const earlierAvgVol = earlierBase.reduce((s, b) => s + b.volume, 0) / earlierBase.length;

    const checks: Confluence[] = [
      { name: 'tightContraction', passed: recentRange / earlierRange <= 0.55, weight: 2, detail: `VCP tightened to ${fmt((recentRange / earlierRange) * 100, 0)}% of prior swing` },
      { name: 'volDryUp', passed: baseAvgVol < earlierAvgVol, weight: 2, detail: 'Volume dried up inside tight right side of base' },
      { name: 'volSurge', passed: volRatio >= p.minVolumeRatio * 1.2, weight: 2, detail: `Breakout volume ${fmt(volRatio, 2)}x 20d avg` },
      { name: 'nearHighs', passed: price >= peak52w * 0.9, weight: 2, detail: 'Within 10% of 52W/250d high' },
      { name: 'closeStrong', passed: closeLocation(last, 'BUY') >= 0.7, weight: 2, detail: 'Closed in top 30% of breakout day' },
    ];
    const confidence = scoreConfluence(checks);
    if (confidence < p.minConfidence) return null;

    const structural = (price - recentLo) + 0.2 * atrNow;
    const stopDistance = clampStop(structural, atrNow, p.minStopAtr, p.maxStopAtr);
    const geometry = riskGeometry('BUY', price, stopDistance, stopDistance * p.targetRR);
    if (!geometry) return null;

    return buildSignal({
      ctx, style: this.style, side: 'BUY', geometry, atr: atrNow, confidence, checks,
      indicators: { atr: atrNow, pivotHigh: recentHi, contractionLow: recentLo, triggerPrice: recentHi, volumeRatio: volRatio, sma50 },
    });
  }
}

export const VCP_BREAKOUT_SWING: StrategyDefinition = {
  id: 'VCP_BREAKOUT_SWING',
  name: 'VCP Volatility Contraction Breakout',
  style: 'SWING',
  timeframe: '1d',
  description: 'Minervini Stage-2 VCP: progressive volatility contraction + volume dry-up breaking out above tight pivot on >=1.5x volume (CNC long-only).',
  defaults: DEFAULT_VCP_BREAKOUT as unknown as StrategyDefinition['defaults'],
  bounds: {
    pivotPeriod: { min: 6, max: 15, step: 1 },
    maxContractionRatio: { min: 0.45, max: 0.85, step: 0.05 },
    minVolumeRatio: { min: 1.2, max: 3.0, step: 0.2 },
    minStopAtr: { min: 0.75, max: 1.75, step: 0.25 },
    maxStopAtr: { min: 1.75, max: 3.5, step: 0.25 },
    targetRR: { min: 1.8, max: 4.5, step: 0.2 },
    minConfidence: { min: 50, max: 90, step: 5 },
  },
  create(params) {
    return tagged('VCP_BREAKOUT_SWING', new VcpBreakoutProfile(
      clampParams(VCP_BREAKOUT_SWING, params) as unknown as VcpBreakoutParams,
    ));
  },
};

// ───────────────────── 2. Pocket Pivot Accumulation (1d) ─────────────────────

export interface PocketPivotParams {
  readonly atrPeriod: number;
  readonly downVolLookback: number;
  readonly minStopAtr: number;
  readonly maxStopAtr: number;
  readonly targetRR: number;
  readonly minConfidence: number;
}

export const DEFAULT_POCKET_PIVOT: PocketPivotParams = {
  atrPeriod: 14,
  downVolLookback: 10,
  minStopAtr: 1.0,
  maxStopAtr: 2.5,
  targetRR: 2.5,
  minConfidence: 60,
};

/**
 * Morales & Kacher Pocket Pivot: up-day volume exceeds the highest down-day volume
 * of the prior 10 sessions while rebounding off rising EMA10/EMA20 inside an uptrend.
 */
export class PocketPivotProfile implements StrategyProfile {
  readonly style: TradingStyle = 'SWING';
  readonly name = 'Pocket Pivot Accumulation';
  readonly warmupBars: number;
  private readonly p: PocketPivotParams;

  constructor(params: PocketPivotParams = DEFAULT_POCKET_PIVOT) {
    this.p = params;
    this.warmupBars = 60;
  }

  evaluate(ctx: StrategyContext): Signal | null {
    const candles = dailyVisibleCandles(ctx.candles, ctx.clock.ms());
    const n = candles.length;
    if (n < this.warmupBars) return null;
    const p = this.p;
    const c = closes(candles);
    const last = candles[n - 1]!;
    const prev = candles[n - 2]!;
    const price = last.close;

    // Must be a decisive up day.
    if (!(price > prev.close && price > last.open)) return null;

    const e10 = ema(c, 10);
    const e20 = ema(c, 20);
    const e50 = ema(c, 50);
    const e10Now = e10[n - 1], e20Now = e20[n - 1], e20Prev = e20[n - 6], e50Now = e50[n - 1];
    const atrNow = latest(atr(candles, p.atrPeriod));
    if (e10Now == null || e20Now == null || e20Prev == null || e50Now == null || atrNow === null || atrNow <= 0) return null;

    // Constructive uptrend: above EMA50 and rising EMA20.
    if (!(price > e50Now && e20Now > e50Now && e20Now > e20Prev)) return null;

    // Rebounding from EMA10 or EMA20 support (not extended > 1.8 ATR above EMA20).
    const nearSupport = last.low <= Math.max(e10Now, e20Now) + 0.5 * atrNow;
    if (!nearSupport || price - e20Now > 1.8 * atrNow) return null;

    // Pocket pivot signature: today's volume > highest down-day volume over prior 10 sessions.
    let maxDownVol = 0;
    for (let i = n - 1 - p.downVolLookback; i < n - 1; i++) {
      if (candles[i]!.close < candles[i - 1]!.close) {
        maxDownVol = Math.max(maxDownVol, candles[i]!.volume);
      }
    }
    if (!(maxDownVol > 0) || last.volume <= maxDownVol) return null;

    const avgVol = candles.slice(n - 21, n - 1).reduce((s, b) => s + b.volume, 0) / 20;
    const volRatio = avgVol > 0 ? last.volume / avgVol : 1;
    const rsiNow = latest(rsi(c, 14));

    const checks: Confluence[] = [
      { name: 'strongPocketVol', passed: last.volume >= maxDownVol * 1.25, weight: 3, detail: `Volume ${fmt(last.volume / maxDownVol, 2)}x max 10d down-day vol` },
      { name: 'aboveAvgVol', passed: volRatio >= 1.2, weight: 2, detail: `RVOL ${fmt(volRatio, 2)}x 20d avg` },
      { name: 'closeStrong', passed: closeLocation(last, 'BUY') >= 0.65, weight: 3, detail: 'Closed in upper 35% of day range' },
      { name: 'rsiRoom', passed: rsiNow === null || (rsiNow >= 50 && rsiNow < 72), weight: 2, detail: `RSI ${fmt(rsiNow, 1)} healthy momentum` },
    ];
    const confidence = scoreConfluence(checks);
    if (confidence < p.minConfidence) return null;

    const stopRef = Math.min(last.low, e20Now);
    const stopDistance = clampStop((price - stopRef) + 0.25 * atrNow, atrNow, p.minStopAtr, p.maxStopAtr);
    const geometry = riskGeometry('BUY', price, stopDistance, stopDistance * p.targetRR);
    if (!geometry) return null;

    return buildSignal({
      ctx, style: this.style, side: 'BUY', geometry, atr: atrNow, confidence, checks,
      indicators: { atr: atrNow, ema10: e10Now, ema20: e20Now, ema50: e50Now, maxDownVol, volumeRatio: volRatio, triggerPrice: Number((last.high + 0.05).toFixed(2)) },
    });
  }
}

export const POCKET_PIVOT_SWING: StrategyDefinition = {
  id: 'POCKET_PIVOT_SWING',
  name: 'Pocket Pivot Accumulation',
  style: 'SWING',
  timeframe: '1d',
  description: 'Institutional accumulation: up-day volume exceeds highest down-day volume of prior 10 sessions while rebounding off rising EMA10/20 (CNC long-only).',
  defaults: DEFAULT_POCKET_PIVOT as unknown as StrategyDefinition['defaults'],
  bounds: {
    downVolLookback: { min: 5, max: 15, step: 1 },
    minStopAtr: { min: 0.75, max: 1.75, step: 0.25 },
    maxStopAtr: { min: 1.75, max: 3.5, step: 0.25 },
    targetRR: { min: 1.5, max: 4.0, step: 0.25 },
    minConfidence: { min: 50, max: 90, step: 5 },
  },
  create(params) {
    return tagged('POCKET_PIVOT_SWING', new PocketPivotProfile(
      clampParams(POCKET_PIVOT_SWING, params) as unknown as PocketPivotParams,
    ));
  },
};

// ───────────────────── 3. Episodic Pivot / PEAD Drift (1d) ─────────────────────

export interface EpisodicPivotParams {
  readonly atrPeriod: number;
  readonly minGapPct: number;
  readonly minVolumeRatio: number;
  readonly minStopAtr: number;
  readonly maxStopAtr: number;
  readonly targetRR: number;
  readonly minConfidence: number;
}

export const DEFAULT_EPISODIC_PIVOT: EpisodicPivotParams = {
  atrPeriod: 14,
  minGapPct: 4.0,
  minVolumeRatio: 2.5,
  minStopAtr: 1.25,
  maxStopAtr: 3.5,
  targetRR: 2.5,
  minConfidence: 60,
};

/**
 * Post-Earnings / Catalyst Announcement Drift (PEAD):
 * Stock gaps up >= 4% on >= 2.5x 20-day average volume closing in top 35% of its range
 * above SMA50, entering institutional earnings drift with stop below gap-day low.
 */
export class EpisodicPivotProfile implements StrategyProfile {
  readonly style: TradingStyle = 'SWING';
  readonly name = 'Episodic Pivot (Catalyst Drift)';
  readonly warmupBars: number;
  private readonly p: EpisodicPivotParams;

  constructor(params: EpisodicPivotParams = DEFAULT_EPISODIC_PIVOT) {
    this.p = params;
    this.warmupBars = 55;
  }

  evaluate(ctx: StrategyContext): Signal | null {
    const candles = dailyVisibleCandles(ctx.candles, ctx.clock.ms());
    const n = candles.length;
    if (n < this.warmupBars) return null;
    const p = this.p;
    const c = closes(candles);
    const last = candles[n - 1]!;
    const prev = candles[n - 2]!;
    const price = last.close;

    if (!(prev.close > 0)) return null;
    const gapPct = ((last.open - prev.close) / prev.close) * 100;
    if (gapPct < p.minGapPct) return null;
    if (price < last.open) return null;

    const avgVol = candles.slice(n - 21, n - 1).reduce((s, b) => s + b.volume, 0) / 20;
    const volRatio = avgVol > 0 ? last.volume / avgVol : 0;
    if (volRatio < p.minVolumeRatio) return null;

    const atrNow = latest(atr(candles, p.atrPeriod));
    const sma50 = latest(sma(c, 50));
    if (atrNow === null || atrNow <= 0 || sma50 === null || price <= sma50) return null;

    const closeLoc = closeLocation(last, 'BUY');
    if (closeLoc < 0.6) return null;

    const prior20High = Math.max(...candles.slice(n - 21, n - 1).map((b) => b.high));
    const checks: Confluence[] = [
      { name: 'massiveVol', passed: volRatio >= p.minVolumeRatio * 1.25, weight: 3, detail: `Catalyst volume ${fmt(volRatio, 1)}x 20d avg` },
      { name: 'freshBaseBreak', passed: price > prior20High, weight: 3, detail: 'Gapped out above 20-day range' },
      { name: 'closeNearHigh', passed: closeLoc >= 0.72, weight: 2, detail: `Closed at ${(closeLoc * 100).toFixed(0)}% of gap day range` },
      { name: 'gapHeld', passed: last.low > prev.close, weight: 2, detail: 'Opening gap stayed completely unfilled' },
    ];
    const confidence = scoreConfluence(checks);
    if (confidence < p.minConfidence) return null;

    const stopDistance = clampStop((price - last.low) + 0.15 * atrNow, atrNow, p.minStopAtr, p.maxStopAtr);
    const geometry = riskGeometry('BUY', price, stopDistance, stopDistance * p.targetRR);
    if (!geometry) return null;

    return buildSignal({
      ctx, style: this.style, side: 'BUY', geometry, atr: atrNow, confidence, checks,
      indicators: { atr: atrNow, gapPct, volumeRatio: volRatio, gapLow: last.low, triggerPrice: Number((last.high + 0.05).toFixed(2)) },
    });
  }
}

export const EPISODIC_PIVOT_SWING: StrategyDefinition = {
  id: 'EPISODIC_PIVOT_SWING',
  name: 'Episodic Pivot (Catalyst Drift)',
  style: 'SWING',
  timeframe: '1d',
  description: 'Post-earnings / catalyst gap up >= 4% on >= 2.5x volume closing near highs above SMA50; stop below gap-day low (CNC long-only).',
  defaults: DEFAULT_EPISODIC_PIVOT as unknown as StrategyDefinition['defaults'],
  bounds: {
    minGapPct: { min: 2.5, max: 10.0, step: 0.5 },
    minVolumeRatio: { min: 1.8, max: 5.0, step: 0.2 },
    minStopAtr: { min: 0.75, max: 2.0, step: 0.25 },
    maxStopAtr: { min: 2.0, max: 4.5, step: 0.25 },
    targetRR: { min: 1.8, max: 4.5, step: 0.25 },
    minConfidence: { min: 50, max: 90, step: 5 },
  },
  create(params) {
    return tagged('EPISODIC_PIVOT_SWING', new EpisodicPivotProfile(
      clampParams(EPISODIC_PIVOT_SWING, params) as unknown as EpisodicPivotParams,
    ));
  },
};

// ───────────────────── 4. 55-Day Darvas Breakout + Chandelier Trail (1d) ─────────────────────

export interface DarvasChandelierParams {
  readonly breakoutPeriod: number;
  readonly atrPeriod: number;
  readonly minAdx: number;
  readonly minVolumeRatio: number;
  readonly chandelierAtr: number;
  readonly targetRR: number;
  readonly minConfidence: number;
}

export const DEFAULT_DARVAS_CHANDELIER: DarvasChandelierParams = {
  breakoutPeriod: 55,
  atrPeriod: 14,
  minAdx: 20,
  minVolumeRatio: 1.3,
  chandelierAtr: 2.8,
  targetRR: 3.5,
  minConfidence: 60,
};

/**
 * Right-tail multi-week trend follower (Darvas Box / 55-Day Turtle Breakout + Chandelier Stop):
 * First daily close above prior 55-day high with rising EMA50, ADX >= 20, and >= 1.3x volume.
 */
export class DarvasChandelierProfile implements StrategyProfile {
  readonly style: TradingStyle = 'SWING';
  readonly name = '55-Day Darvas + Chandelier Trail';
  readonly warmupBars: number;
  private readonly p: DarvasChandelierParams;

  constructor(params: DarvasChandelierParams = DEFAULT_DARVAS_CHANDELIER) {
    this.p = params;
    this.warmupBars = Math.max(params.breakoutPeriod + 3, 60);
  }

  evaluate(ctx: StrategyContext): Signal | null {
    const candles = dailyVisibleCandles(ctx.candles, ctx.clock.ms());
    const n = candles.length;
    if (n < this.warmupBars) return null;
    const p = this.p;
    const last = candles[n - 1]!;
    const prev = candles[n - 2]!;
    const price = last.close;

    const hi = (end: number) => Math.max(...candles.slice(end - p.breakoutPeriod, end).map((b) => b.high));
    const level = hi(n - 1);
    const prevLevel = hi(n - 2);
    // First close above 55-day high only.
    if (!(price > level && prev.close <= prevLevel)) return null;

    const atrNow = latest(atr(candles, p.atrPeriod));
    if (atrNow === null || atrNow <= 0) return null;
    if (price - level > 1.75 * atrNow) return null;

    const avgVol = candles.slice(n - 21, n - 1).reduce((s, b) => s + b.volume, 0) / 20;
    const volRatio = avgVol > 0 ? last.volume / avgVol : 0;
    if (volRatio < p.minVolumeRatio) return null;

    const c = closes(candles);
    const e50 = ema(c, 50);
    const e50Now = e50[n - 1], e50Prev = e50[n - 6];
    const adxNow = latest(adx(candles, 14).adx);
    if (e50Now == null || e50Prev == null || !(price > e50Now && e50Now > e50Prev)) return null;

    const checks: Confluence[] = [
      { name: 'adxTrend', passed: adxNow !== null && adxNow >= p.minAdx, weight: 3, detail: `ADX ${fmt(adxNow, 1)} ≥ ${p.minAdx}` },
      { name: 'volSurge', passed: volRatio >= p.minVolumeRatio * 1.15, weight: 2, detail: `Breakout volume ${fmt(volRatio, 2)}x 20d avg` },
      { name: 'closeStrong', passed: closeLocation(last, 'BUY') >= 0.7, weight: 3, detail: 'Closed near 55-day high' },
      { name: 'cleanBreak', passed: price - level <= atrNow, weight: 2, detail: 'Within 1 ATR of 55-day pivot' },
    ];
    const confidence = scoreConfluence(checks);
    if (confidence < p.minConfidence) return null;

    const stopDistance = atrNow * p.chandelierAtr;
    const geometry = riskGeometry('BUY', price, stopDistance, stopDistance * p.targetRR);
    if (!geometry) return null;

    return buildSignal({
      ctx, style: this.style, side: 'BUY', geometry, atr: atrNow, confidence, checks,
      indicators: { atr: atrNow, channelHigh: level, triggerPrice: Number(level.toFixed(2)), volumeRatio: volRatio, adx: adxNow ?? 0, chandelierStop: Number((price - stopDistance).toFixed(2)) },
    });
  }
}

export const DARVAS_CHANDELIER_SWING: StrategyDefinition = {
  id: 'DARVAS_CHANDELIER_SWING',
  name: '55-Day Darvas + Chandelier Trail',
  style: 'SWING',
  timeframe: '1d',
  description: 'Right-tail multi-week trend breakout above prior 55-day high with rising EMA50, volume confirmation, and 2.8-ATR Chandelier stop (CNC long-only).',
  defaults: DEFAULT_DARVAS_CHANDELIER as unknown as StrategyDefinition['defaults'],
  bounds: {
    breakoutPeriod: { min: 25, max: 80, step: 5 },
    minAdx: { min: 15, max: 35, step: 2 },
    minVolumeRatio: { min: 1.0, max: 2.5, step: 0.1 },
    chandelierAtr: { min: 2.0, max: 4.0, step: 0.2 },
    targetRR: { min: 2.0, max: 5.0, step: 0.25 },
    minConfidence: { min: 50, max: 90, step: 5 },
  },
  create(params) {
    return tagged('DARVAS_CHANDELIER_SWING', new DarvasChandelierProfile(
      clampParams(DARVAS_CHANDELIER_SWING, params) as unknown as DarvasChandelierParams,
    ));
  },
};
