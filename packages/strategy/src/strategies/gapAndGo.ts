import type { Signal, Side, TradingStyle } from '@tradeforger/core';
import { istDateKey, istMinutes, SESSION } from '@tradeforger/core';
import { latest, atr } from '@tradeforger/indicators';
import {
  type StrategyProfile, type StrategyContext, type Confluence, scoreConfluence,
} from '../profile.ts';
import { type StrategyDefinition, tagged, clampParams } from '../definition.ts';
import { dailyAtr } from '../intraday.ts';
import {
  intradayFrame, priorSession, openingVolumes, sessionVwap, structuralStop, riskGeometry, buildSignal, closeLocation, fmt,
} from './common.ts';

export interface GapAndGoParams {
  readonly atrPeriod: number;
  /**
   * Opening gap from the previous close, %: below the floor is noise, above
   * the cap is exhausted. Used only when no daily bars are available.
   */
  readonly minGapPct: number;
  readonly maxGapPct: number;
  /** Opening gap in daily ATR (preferred when daily bars are available). */
  readonly minGapDailyAtr: number;
  readonly maxGapDailyAtr: number;
  /** The first 15-minute candle, in 5-minute bars. */
  readonly openingBars: number;
  /** Opening volume versus earlier sessions' openings. */
  readonly minOpeningRvol: number;
  /** A gap play is a morning play: no trigger after this many session bars. */
  readonly maxSessionBars: number;
  readonly stopBufferAtr: number;
  readonly minStopAtr: number;
  readonly maxStopAtr: number;
  readonly targetRR: number;
  readonly minConfidence: number;
}

export const DEFAULT_GAP_AND_GO: GapAndGoParams = {
  atrPeriod: 14,
  minGapPct: 1.0,
  maxGapPct: 4.5,
  minGapDailyAtr: 0.5,
  maxGapDailyAtr: 2.0,
  openingBars: 3,
  minOpeningRvol: 1.6,
  maxSessionBars: 18,
  stopBufferAtr: 0.1,
  minStopAtr: 0.5,
  maxStopAtr: 3,
  targetRR: 2,
  minConfidence: 60,
};

/**
 * Gap-and-go: a 1–4.5% opening gap on 1.6x opening volume, entered when a
 * 5-minute bar closes beyond the first 15-minute candle in the gap's
 * direction. The heavy opening says the gap is news being acted on, not a
 * thin overnight print; the break of the first candle says the open did not
 * fill it. Stop beyond the other end of that first candle.
 */
export class GapAndGoProfile implements StrategyProfile {
  readonly style: TradingStyle = 'INTRADAY';
  readonly name = 'Gap and Go';
  readonly warmupBars: number;
  private readonly p: GapAndGoParams;

  constructor(params: GapAndGoParams = DEFAULT_GAP_AND_GO) {
    this.p = params;
    this.warmupBars = params.atrPeriod + params.openingBars + 2;
  }

  evaluate(ctx: StrategyContext): Signal | null {
    const frame = intradayFrame(ctx, this.warmupBars);
    if (!frame) return null;
    const { candles, session, sessionStart, last } = frame;
    const p = this.p;
    const n = session.length;
    if (n <= p.openingBars || n > p.maxSessionBars) return null;
    if (istMinutes(new Date(session[0]!.ts)) !== SESSION.OPEN) return null;

    const prev = priorSession(candles, sessionStart);
    const pdc = prev[prev.length - 1]?.close;
    if (!pdc) return null;
    const open = session[0]!.open;
    const gapPct = ((open - pdc) / pdc) * 100;
    // Gap size relative to the stock's own daily range; % bounds only as a fallback.
    const dAtr = dailyAtr(ctx.higherTf, istDateKey(new Date(last.ts)));
    const gapAtr = dAtr !== null ? Math.abs(open - pdc) / dAtr : null;
    if (gapAtr !== null) {
      if (gapAtr < p.minGapDailyAtr || gapAtr > p.maxGapDailyAtr) return null;
    } else if (Math.abs(gapPct) < p.minGapPct || Math.abs(gapPct) > p.maxGapPct) return null;
    const side: Side = gapPct > 0 ? 'BUY' : 'SELL';
    const long = side === 'BUY';
    const dir = long ? 1 : -1;

    const first = session.slice(0, p.openingBars);
    const firstHigh = Math.max(...first.map((b) => b.high));
    const firstLow = Math.min(...first.map((b) => b.low));
    const level = long ? firstHigh : firstLow;
    const before = session[n - 2]!;
    // First break of the day only: neither the prior bar nor any earlier post-opening bar broke it.
    if (!((last.close - level) * dir > 0 && (before.close - level) * dir <= 0)) return null;
    for (let i = p.openingBars; i < n - 1; i++) {
      if ((session[i]!.close - level) * dir > 0) return null;
    }

    const baseline = openingVolumes(candles, sessionStart, p.openingBars);
    const avgOpening = baseline.length ? baseline.reduce((a, b) => a + b, 0) / baseline.length : 0;
    const openingVol = first.reduce((a, b) => a + b.volume, 0);
    const rvol = avgOpening > 0 ? openingVol / avgOpening : null;
    if (rvol === null || rvol < p.minOpeningRvol) return null;

    const atrNow = latest(atr(candles, p.atrPeriod));
    if (atrNow === null || atrNow <= 0) return null;
    const vw = sessionVwap(session);
    const vwNow = vw[n - 1]!;
    const price = last.close;
    const sessionLow = Math.min(...session.map((b) => b.low));
    const sessionHigh = Math.max(...session.map((b) => b.high));
    // Hard gates: gap must not have been filled and break must hold VWAP side.
    if (long ? sessionLow <= pdc : sessionHigh >= pdc) return null;
    if ((price - vwNow) * dir <= 0) return null;
    const volSample = n > p.openingBars + 1 ? session.slice(1, n - 1) : session.slice(0, n - 1);
    const avgSessionVol = volSample.reduce((a, b) => a + b.volume, 0) / Math.max(1, volSample.length);

    const checks: Confluence[] = [
      {
        name: 'gapSweetSpot',
        passed: gapAtr !== null ? gapAtr >= 0.75 && gapAtr <= 1.75 : Math.abs(gapPct) >= 1.5 && Math.abs(gapPct) <= 4.0,
        weight: 2, detail: `Opened ${fmt(gapPct)}% ${long ? 'above' : 'below'} the previous close ₹${pdc.toFixed(2)}` },
      { name: 'openingRvol', passed: rvol >= p.minOpeningRvol * 1.25, weight: 2, detail: `Opening volume ${fmt(rvol, 1)}x earlier sessions' openings` },
      { name: 'cleanOpen', passed: long ? sessionLow >= open - 0.5 * atrNow : sessionHigh <= open + 0.5 * atrNow, weight: 2, detail: 'Opening pullback stayed shallow' },
      { name: 'breakVolume', passed: last.volume >= avgSessionVol, weight: 2, detail: 'Break bar volume ≥ session average' },
      { name: 'closeStrong', passed: closeLocation(last, side) >= 0.6, weight: 2, detail: 'Break bar closed near its extreme' },
    ];
    const confidence = scoreConfluence(checks);
    if (confidence < p.minConfidence) return null;

    const structural = (price - (long ? firstLow : firstHigh)) * dir + p.stopBufferAtr * atrNow;
    const stopDistance = structuralStop(structural, atrNow, p.minStopAtr, p.maxStopAtr);
    if (stopDistance === null) return null;
    const geometry = riskGeometry(side, price, stopDistance, stopDistance * p.targetRR);
    if (!geometry) return null;

    return buildSignal({
      ctx, style: this.style, side, geometry, atr: atrNow, confidence, checks,
      indicators: { atr: atrNow, gapPct, gapDailyAtr: gapAtr ?? 0, openingRvol: rvol, firstHigh, firstLow, prevClose: pdc, vwap: vwNow, triggerPrice: level },
    });
  }
}

export const GAP_AND_GO: StrategyDefinition = {
  id: 'GAP_AND_GO',
  name: 'Gap and Go',
  style: 'INTRADAY',
  timeframe: '5m',
  description: 'Opening gap of 0.5–2.0x daily ATR (1–4.5% without daily bars) on 1.6x opening volume; enter on a 5-min close beyond the first 15-min candle in the gap direction; stop beyond its other end (skip if > 3 ATR).',
  defaults: DEFAULT_GAP_AND_GO as unknown as StrategyDefinition['defaults'],
  bounds: {
    minGapPct: { min: 0.75, max: 3, step: 0.25 },
    maxGapPct: { min: 3, max: 8, step: 0.5 },
    minGapDailyAtr: { min: 0.3, max: 1.0, step: 0.05 },
    maxGapDailyAtr: { min: 1.5, max: 3.0, step: 0.25 },
    minOpeningRvol: { min: 1.2, max: 4, step: 0.2 },
    maxSessionBars: { min: 6, max: 36, step: 3 },
    stopBufferAtr: { min: 0, max: 1, step: 0.1 },
    minStopAtr: { min: 0.25, max: 1.5, step: 0.25 },
    maxStopAtr: { min: 1.5, max: 4, step: 0.25 },
    targetRR: { min: 1.2, max: 4, step: 0.25 },
    minConfidence: { min: 40, max: 90, step: 5 },
  },
  create(params) {
    return tagged('GAP_AND_GO', new GapAndGoProfile(clampParams(GAP_AND_GO, params) as unknown as GapAndGoParams));
  },
};
