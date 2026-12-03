import type { Signal, Side, TradingStyle } from '@tradeforger/core';
import { closes, ema, atr, adx, rsi, bollinger, obv, sma, relativeVolume, latest } from '@tradeforger/indicators';
import {
  type StrategyProfile, type StrategyContext, type Confluence, scoreConfluence,
} from '../profile.ts';
import { type StrategyDefinition, tagged, clampParams } from '../definition.ts';
import { intradayFrame, sessionVwap, structuralStop, riskGeometry, buildSignal, closeLocation, fmt } from './common.ts';

export interface TechnicalCompositeParams {
  readonly emaFast: number;
  readonly emaSlow: number;
  readonly adxThreshold: number;
  readonly rsiOverbought: number;
  readonly rsiOversold: number;
  readonly bbPeriod: number;
  readonly obvMaPeriod: number;
  readonly atrPeriod: number;
  readonly minRelativeVolume: number;
  readonly minStopAtr: number;
  /** Swing stop further than this many ATR → skip (the stop is never pulled inside the swing). */
  readonly stopAtrMultiple: number;
  /** Bars of today's session the swing stop sits beyond. */
  readonly swingBars: number;
  readonly stopBufferAtr: number;
  readonly targetRR: number;
  readonly minConfidence: number;
}

export const DEFAULT_TECHNICAL_COMPOSITE: TechnicalCompositeParams = {
  emaFast: 12,
  emaSlow: 26,
  adxThreshold: 25,
  rsiOverbought: 70,
  rsiOversold: 30,
  bbPeriod: 20,
  obvMaPeriod: 20,
  atrPeriod: 14,
  minRelativeVolume: 1.2,
  minStopAtr: 1,
  stopAtrMultiple: 2.5,
  swingBars: 6,
  stopBufferAtr: 0.1,
  targetRR: 1.8,
  minConfidence: 60,
};

/**
 * Three-dimension technical vote, 5-minute (after Vibe-Trading's
 * `technical-basic` skill): trend (EMA12/26 + ADX), mean reversion (RSI and
 * Bollinger room) and volume-price (OBV against its average).
 *
 * The skill holds a position while all three agree; a signal engine has to
 * say when, so this fires on the bar where trend and OBV first line up —
 * every later bar of the same alignment is the same trade, already late.
 *
 * An indicator vote has no structural trigger of its own, so the definition
 * is `voteOnly`: in the ensemble it agrees or disagrees with a setup but never
 * leads one. Its stop is structural — beyond the 6-bar swing — and the
 * signal is skipped when that swing is more than 2.5 ATR away.
 */
export class TechnicalCompositeProfile implements StrategyProfile {
  readonly style: TradingStyle = 'INTRADAY';
  readonly name = 'Technical Composite';
  readonly warmupBars: number;
  private readonly p: TechnicalCompositeParams;

  constructor(params: TechnicalCompositeParams = DEFAULT_TECHNICAL_COMPOSITE) {
    this.p = params;
    this.warmupBars = Math.max(params.emaSlow * 2, params.bbPeriod + 2, params.obvMaPeriod + 2, 14 * 3);
  }

  evaluate(ctx: StrategyContext): Signal | null {
    const p = this.p;
    const f = intradayFrame(ctx, this.warmupBars);
    if (!f) return null;
    const candles = f.candles;
    const n = candles.length;
    const c = closes(candles);

    const fast = ema(c, p.emaFast), slow = ema(c, p.emaSlow);
    const ob = obv(candles);
    const obMa = sma(ob, p.obvMaPeriod);
    const dirAt = (i: number): 1 | -1 | 0 => {
      const fi = fast[i], si = slow[i], o = ob[i], m = obMa[i];
      if (fi == null || si == null || o === undefined || m == null) return 0;
      if (fi > si && o > m) return 1;
      if (fi < si && o < m) return -1;
      return 0;
    };
    const now = dirAt(n - 1);
    if (now === 0 || dirAt(n - 2) === now) return null;
    const side: Side = now === 1 ? 'BUY' : 'SELL';
    const long = side === 'BUY';
    const dir = now;

    const price = f.last.close;
    const adxNow = adx(candles, 14).adx[n - 1] ?? null;
    const rsiNow = rsi(c, 14)[n - 1] ?? null;
    const rvol = latest(relativeVolume(candles, 20));
    const bb = bollinger(c, p.bbPeriod, 2);
    const bandUp = bb.upper[n - 1] ?? null, bandLo = bb.lower[n - 1] ?? null;
    const vwapNow = sessionVwap(f.session).at(-1) ?? price;

    const atrNow = atr(candles, p.atrPeriod)[n - 1] ?? null;
    if (atrNow === null || atrNow <= 0) return null;
    // Hard quality gates: trend strength, VWAP side, directional RSI, and directional candle.
    if (adxNow === null || adxNow < p.adxThreshold) return null;
    if ((price - vwapNow) * dir <= 0) return null;
    if ((f.last.close - f.last.open) * dir <= 0) return null;
    if (rsiNow === null || (long ? rsiNow < 48 || rsiNow >= p.rsiOverbought : rsiNow > 52 || rsiNow <= p.rsiOversold)) return null;
    if (p.minRelativeVolume > 0 && (rvol === null || rvol < p.minRelativeVolume)) return null;

    const emaFastNow = fast[n - 1] ?? price;
    const emaSlowNow = slow[n - 1] ?? price;
    const checks: Confluence[] = [
      {
        name: 'adxStrength', passed: adxNow >= p.adxThreshold + 3, weight: 2,
        detail: `ADX ${fmt(adxNow, 1)} strong trend`,
      },
      {
        name: 'rsiSweetSpot', passed: long ? rsiNow >= 52 && rsiNow < p.rsiOverbought - 4 : rsiNow <= 48 && rsiNow > p.rsiOversold + 4, weight: 2,
        detail: `RSI ${fmt(rsiNow, 1)} in directional momentum zone`,
      },
      {
        name: 'bandRoom', passed: long ? bandUp !== null && price < bandUp : bandLo !== null && price > bandLo, weight: 2,
        detail: `Inside the Bollinger ${long ? 'upper' : 'lower'} band`,
      },
      {
        name: 'volumeSurge', passed: (rvol ?? 0) >= Math.max(p.minRelativeVolume * 1.15, 1.3), weight: 2,
        detail: `RVOL ${fmt(rvol, 2)}x confirming OBV alignment`,
      },
      {
        name: 'closeStrong', passed: closeLocation(f.last, side) >= 0.6, weight: 2,
        detail: 'Trigger candle closed near its extreme',
      },
      {
        name: 'priceAboveFast', passed: (price - emaFastNow) * dir > 0, weight: 2,
        detail: `Price ${long ? 'above' : 'below'} EMA${p.emaFast}`,
      },
    ];

    const confidence = scoreConfluence(checks);
    if (confidence < p.minConfidence) return null;

    // Structural stop: beyond the swing extreme of the last few session bars.
    const swing = f.session.slice(-Math.max(1, p.swingBars));
    const extreme = long ? Math.min(...swing.map((k) => k.low)) : Math.max(...swing.map((k) => k.high));
    const stopDistance = structuralStop((price - extreme) * dir + p.stopBufferAtr * atrNow, atrNow, p.minStopAtr, p.stopAtrMultiple);
    if (stopDistance === null) return null;
    const geometry = riskGeometry(side, price, stopDistance, stopDistance * p.targetRR);
    if (!geometry) return null;

    return buildSignal({
      ctx, style: this.style, side, geometry, atr: atrNow, confidence, checks,
      indicators: {
        atr: atrNow,
        emaFast: emaFastNow,
        emaSlow: emaSlowNow,
        adx: adxNow,
        rsi: rsiNow,
        rvol: rvol ?? 0,
        obv: ob[n - 1] ?? 0,
        vwap: vwapNow,
        swing: extreme,
        triggerPrice: emaFastNow,
      },
    });
  }
}

export const TECHNICAL_COMPOSITE: StrategyDefinition = {
  id: 'TECHNICAL_COMPOSITE',
  name: 'Technical Composite (EMA/ADX + RSI/BB + OBV)',
  style: 'INTRADAY',
  timeframe: '5m',
  voteOnly: true,
  description: 'Vote-only: fires when EMA12/26 trend and OBV first align, weighted by ADX strength, RSI and Bollinger room and VWAP side; stop beyond the 6-bar swing (skip if > 2.5 ATR).',
  defaults: DEFAULT_TECHNICAL_COMPOSITE as unknown as StrategyDefinition['defaults'],
  bounds: {
    emaFast: { min: 5, max: 14, step: 1 },
    emaSlow: { min: 18, max: 50, step: 1 },
    adxThreshold: { min: 15, max: 35, step: 1 },
    rsiOverbought: { min: 60, max: 85, step: 5 },
    rsiOversold: { min: 15, max: 40, step: 5 },
    bbPeriod: { min: 10, max: 40, step: 2 },
    obvMaPeriod: { min: 10, max: 40, step: 5 },
    atrPeriod: { min: 7, max: 28, step: 1 },
    minRelativeVolume: { min: 0.8, max: 2.5, step: 0.1 },
    minStopAtr: { min: 0.5, max: 1.0, step: 0.25 },
    stopAtrMultiple: { min: 1.5, max: 3.5, step: 0.25 },
    swingBars: { min: 3, max: 12, step: 1 },
    stopBufferAtr: { min: 0, max: 0.5, step: 0.05 },
    targetRR: { min: 1.2, max: 4, step: 0.2 },
    minConfidence: { min: 40, max: 90, step: 5 },
  },
  create(params) {
    return tagged('TECHNICAL_COMPOSITE', new TechnicalCompositeProfile(
      clampParams(TECHNICAL_COMPOSITE, params) as unknown as TechnicalCompositeParams,
    ));
  },
};
