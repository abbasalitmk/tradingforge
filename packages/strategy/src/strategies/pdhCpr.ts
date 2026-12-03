import type { Signal, Side, TradingStyle } from '@tradeforger/core';
import { latest, atr } from '@tradeforger/indicators';
import {
  type StrategyProfile, type StrategyContext, type Confluence, scoreConfluence,
} from '../profile.ts';
import { type StrategyDefinition, tagged, clampParams } from '../definition.ts';
import {
  intradayFrame, priorSession, dayLevels, timeOfDayRvol, sessionVwap, structuralStop, riskGeometry, buildSignal, closeLocation, fmt,
} from './common.ts';

export interface PdhCprParams {
  readonly atrPeriod: number;
  /**
   * Central pivot range width as % of the pivot: below this the day is coiled.
   * |TC − BC| is at most a third of yesterday's range, so 0.9% only bound
   * after a 2.7%+ day; floor traders call a CPR under ~0.3% narrow.
   */
  readonly maxCprWidthPct: number;
  /**
   * Breakout bar volume versus the same time-of-day slot of earlier sessions
   * (falls back to the trailing `volumePeriod` bars when there are too few).
   */
  readonly minVolumeRatio: number;
  readonly volumePeriod: number;
  /** A clean break: the signal close is at most this many ATR past the level. */
  readonly maxBreakAtr: number;
  readonly stopBufferAtr: number;
  readonly minStopAtr: number;
  readonly maxStopAtr: number;
  readonly targetRR: number;
  readonly minConfidence: number;
}

export const DEFAULT_PDH_CPR: PdhCprParams = {
  atrPeriod: 14,
  maxCprWidthPct: 0.3,
  minVolumeRatio: 1.3,
  volumePeriod: 20,
  maxBreakAtr: 1.0,
  stopBufferAtr: 0.3,
  minStopAtr: 1.0,
  maxStopAtr: 3.0,
  targetRR: 2,
  minConfidence: 60,
};

/** Pivot, bottom and top of the central pivot range from a session's high, low and close. */
export function cpr(h: number, l: number, c: number): { pivot: number; bc: number; tc: number; widthPct: number } {
  const pivot = (h + l + c) / 3;
  const bc = (h + l) / 2;
  const tc = 2 * pivot - bc;
  return { pivot, bc, tc, widthPct: pivot > 0 ? (Math.abs(tc - bc) / pivot) * 100 : Infinity };
}

/**
 * Previous-day high/low breakout on a narrow-CPR day. A narrow central pivot
 * range means yesterday closed mid-range — balance — and balance days tend
 * to resolve into a trend. The first 5-minute close beyond the previous
 * day's high (or low) on 1.8x volume is that resolution. Stop back inside
 * the level.
 */
export class PdhCprProfile implements StrategyProfile {
  readonly style: TradingStyle = 'INTRADAY';
  readonly name = 'PDH/PDL Narrow-CPR Breakout';
  readonly warmupBars: number;
  private readonly p: PdhCprParams;

  constructor(params: PdhCprParams = DEFAULT_PDH_CPR) {
    this.p = params;
    this.warmupBars = Math.max(params.atrPeriod, params.volumePeriod) + 2;
  }

  evaluate(ctx: StrategyContext): Signal | null {
    const frame = intradayFrame(ctx, this.warmupBars);
    if (!frame) return null;
    const { candles, session, sessionStart, last } = frame;
    const p = this.p;
    const prev = dayLevels(priorSession(candles, sessionStart));
    if (!prev) return null;
    const range = cpr(prev.high, prev.low, prev.close);
    if (range.widthPct > p.maxCprWidthPct) return null;
    // Require at least 2 bars today so bar-0 never compares against yesterday's 15:25 close (gap-open bug).
    if (session.length < 2) return null;

    const before = session[session.length - 2]!;
    let side: Side;
    if (last.close > prev.high && before.close <= prev.high) side = 'BUY';
    else if (last.close < prev.low && before.close >= prev.low) side = 'SELL';
    else return null;
    const long = side === 'BUY';
    const dir = long ? 1 : -1;
    const level = long ? prev.high : prev.low;

    // First break of the day only: ignore choppy re-crosses after an earlier break already occurred.
    for (let i = 0; i < session.length - 1; i++) {
      if ((session[i]!.close - level) * dir > 0) return null;
    }

    // Time-of-day RVOL: a morning break compared with yesterday's quiet
    // afternoon would always look loud.
    const volRatio = timeOfDayRvol(candles, sessionStart, p.volumePeriod) ?? 0;
    if (volRatio < p.minVolumeRatio) return null;
    const atrNow = latest(atr(candles, p.atrPeriod));
    if (atrNow === null || atrNow <= 0) return null;
    // Clean break only: a close already far past the level is a chase.
    if ((last.close - level) * dir > p.maxBreakAtr * atrNow) return null;

    // Avoid wide balanced outside days that have narrow CPR despite huge prior-day range.
    const prevRange = prev.high - prev.low;
    if (ctx.higherTf && ctx.higherTf.length >= 16) {
      const dailyAtr = latest(atr(ctx.higherTf, 14));
      if (dailyAtr !== null && dailyAtr > 0 && prevRange > 1.35 * dailyAtr) return null;
    }

    const price = last.close;
    const vwNow = sessionVwap(session)[session.length - 1]!;
    // Hard VWAP & candle direction alignment.
    if ((price - vwNow) * dir <= 0) return null;
    if ((last.close - last.open) * dir <= 0) return null;

    const checks: Confluence[] = [
      { name: 'tightCpr', passed: range.widthPct <= p.maxCprWidthPct * 0.75, weight: 2, detail: `Narrow CPR ${fmt(range.widthPct)}% of pivot` },
      { name: 'volumeSurge', passed: volRatio >= Math.max(p.minVolumeRatio, 1.5), weight: 3, detail: `Breakout volume ${fmt(volRatio, 1)}x average` },
      { name: 'closeStrong', passed: closeLocation(last, side) >= 0.6, weight: 3, detail: 'Breakout bar closed near its extreme' },
      { name: 'cleanBreak', passed: true, weight: 2, detail: `Fresh break beyond ${long ? 'PDH' : 'PDL'} ₹${level.toFixed(2)} (≤ ${p.maxBreakAtr} ATR past it)` },
    ];
    const confidence = scoreConfluence(checks);
    if (confidence < p.minConfidence) return null;

    const structural = (price - level) * dir + p.stopBufferAtr * atrNow;
    const stopDistance = structuralStop(structural, atrNow, p.minStopAtr, p.maxStopAtr);
    if (stopDistance === null) return null;
    const geometry = riskGeometry(side, price, stopDistance, stopDistance * p.targetRR);
    if (!geometry) return null;

    return buildSignal({
      ctx, style: this.style, side, geometry, atr: atrNow, confidence, checks,
      indicators: {
        atr: atrNow, pdh: prev.high, pdl: prev.low, pivot: range.pivot, cprWidthPct: range.widthPct,
        volumeRatio: volRatio, vwap: vwNow, triggerPrice: level,
      },
    });
  }
}

export const PDH_PDL_CPR: StrategyDefinition = {
  id: 'PDH_PDL_CPR',
  name: 'PDH/PDL Narrow-CPR Breakout',
  style: 'INTRADAY',
  timeframe: '5m',
  description: 'On a narrow central-pivot-range day (<=0.3%), the first 5-min close beyond the previous day high or low (<= 1 ATR past it) on 1.3x time-of-day volume; structural stop back inside the level (skip if > 3 ATR).',
  defaults: DEFAULT_PDH_CPR as unknown as StrategyDefinition['defaults'],
  bounds: {
    maxCprWidthPct: { min: 0.15, max: 1.5, step: 0.05 },
    maxBreakAtr: { min: 0.5, max: 1.5, step: 0.1 },
    minVolumeRatio: { min: 1.1, max: 2.5, step: 0.1 },
    stopBufferAtr: { min: 0.1, max: 1, step: 0.1 },
    minStopAtr: { min: 0.5, max: 1.75, step: 0.25 },
    maxStopAtr: { min: 1.5, max: 4, step: 0.25 },
    targetRR: { min: 1.5, max: 3.5, step: 0.25 },
    minConfidence: { min: 45, max: 85, step: 5 },
  },
  create(params) {
    return tagged('PDH_PDL_CPR', new PdhCprProfile(clampParams(PDH_PDL_CPR, params) as unknown as PdhCprParams));
  },
};

export const PDH_PDL_CPR_15M: StrategyDefinition = {
  id: 'PDH_PDL_CPR_15M',
  name: 'PDH/PDL Narrow-CPR Breakout (15m)',
  style: 'INTRADAY',
  timeframe: '15m',
  description: '15-minute narrow-CPR PDH/PDL breakout (<= 1 ATR past the level) on >=1.5x time-of-day volume; structural stop back inside the level (skip if > 2.5 ATR).',
  defaults: {
    ...DEFAULT_PDH_CPR,
    minVolumeRatio: 1.5,
    minStopAtr: 0.75,
    maxStopAtr: 2.5,
    targetRR: 2,
  } as unknown as StrategyDefinition['defaults'],
  bounds: PDH_PDL_CPR.bounds,
  create(params) {
    return tagged('PDH_PDL_CPR_15M', new PdhCprProfile(clampParams(PDH_PDL_CPR_15M, params) as unknown as PdhCprParams));
  },
};
