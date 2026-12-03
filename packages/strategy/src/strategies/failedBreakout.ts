import { istMinutes, SESSION, type Candle, type Signal, type Side, type TradingStyle } from '@tradeforger/core';
import { latest, atr, adx } from '@tradeforger/indicators';
import {
  type StrategyProfile, type StrategyContext, type Confluence, scoreConfluence,
} from '../profile.ts';
import { type StrategyDefinition, tagged, clampParams } from '../definition.ts';
import {
  intradayFrame, priorSession, dayLevels, timeOfDayRvol, sessionVwap, structuralStop, riskGeometry, buildSignal,
  rejectionWick, closeLocation, fmt,
} from './common.ts';

export interface FailedBreakoutParams {
  readonly atrPeriod: number;
  /** The opening range, in 5-minute bars. */
  readonly openingBars: number;
  /** A breakout on less than this multiple of average volume had no conviction behind it. */
  readonly maxBreakoutVolumeRatio: number;
  readonly volumePeriod: number;
  /** The breakout must fail — close back inside — within this many bars. */
  readonly maxBarsOutside: number;
  readonly stopBufferAtr: number;
  readonly minStopAtr: number;
  readonly maxStopAtr: number;
  readonly targetRR: number;
  /** Below this reward-to-risk to the mean-reversion magnet the fade is not worth taking. */
  readonly minRewardRisk: number;
  /** The reclaim bar must close at least this many ATRs back inside the level. */
  readonly reclaimAtr: number;
  readonly minConfidence: number;
  /** Refuse to fade a day whose ADX before the break is at least this — a trend day, not a trap. */
  readonly maxFadeAdx: number;
}

export const DEFAULT_FAILED_BREAKOUT: FailedBreakoutParams = {
  atrPeriod: 14,
  openingBars: 3,
  maxBreakoutVolumeRatio: 1.2,
  volumePeriod: 20,
  maxBarsOutside: 2,
  stopBufferAtr: 0.1,
  minStopAtr: 0.5,
  maxStopAtr: 2.5,
  targetRR: 2,
  minRewardRisk: 1.5,
  reclaimAtr: 0.25,
  minConfidence: 70,
  maxFadeAdx: 30,
};

interface Level { readonly name: string; readonly price: number; readonly fade: Side }

/**
 * Failed-breakout trap: a thin-volume close beyond the opening-range or
 * previous-day high (or low) that closes back inside within two bars. The
 * breakout buyers are now trapped above a level that rejected them, and
 * their stops are the fuel for the move the other way. Stop beyond the
 * failed breakout's extreme.
 */
export class FailedBreakoutProfile implements StrategyProfile {
  readonly style: TradingStyle = 'INTRADAY';
  readonly name = 'Failed Breakout Trap';
  readonly warmupBars: number;
  private readonly p: FailedBreakoutParams;

  constructor(params: FailedBreakoutParams = DEFAULT_FAILED_BREAKOUT) {
    this.p = params;
    this.warmupBars = Math.max(params.atrPeriod, params.volumePeriod) + params.maxBarsOutside + 2;
  }

  evaluate(ctx: StrategyContext): Signal | null {
    const frame = intradayFrame(ctx, this.warmupBars);
    if (!frame) return null;
    const { candles, session, sessionStart, last } = frame;
    const p = this.p;
    const n = session.length;
    if (n < p.openingBars + 2) return null;

    const levels: Level[] = [];
    let orMid: number | null = null;
    if (istMinutes(new Date(session[0]!.ts)) <= SESSION.OPEN + 5) {
      const opening = session.slice(0, p.openingBars);
      orMid = (Math.max(...opening.map((b) => b.high)) + Math.min(...opening.map((b) => b.low))) / 2;
      levels.push(
        { name: 'opening-range high', price: Math.max(...opening.map((b) => b.high)), fade: 'SELL' },
        { name: 'opening-range low', price: Math.min(...opening.map((b) => b.low)), fade: 'BUY' },
      );
    }
    const prev = dayLevels(priorSession(candles, sessionStart));
    if (prev) {
      levels.push({ name: 'previous-day high', price: prev.high, fade: 'SELL' });
      levels.push({ name: 'previous-day low', price: prev.low, fade: 'BUY' });
    }

    for (const lv of levels) {
      const dir = lv.fade === 'BUY' ? 1 : -1;
      // The break is AGAINST the fade direction: beyond means (close - level) * dir < 0.
      const inside = (b: Candle): boolean => (b.close - lv.price) * dir >= 0;
      if (!inside(last)) continue;
      for (let k = 1; k <= p.maxBarsOutside; k++) {
        const firstOut = n - 1 - k;
        if (firstOut < p.openingBars) break;
        const outside = session.slice(firstOut, n - 1);
        if (!outside.every((b) => !inside(b))) continue;
        if (!inside(session[firstOut - 1]!)) continue;
        // Time-of-day RVOL: a trailing average makes every opening poke look loud
        // and every lunchtime break look thin.
        const idx = sessionStart + firstOut;
        const volRatio = timeOfDayRvol(candles.slice(0, idx + 1), sessionStart, p.volumePeriod) ?? Infinity;
        if (volRatio >= p.maxBreakoutVolumeRatio) continue;
        const sig = this.signal(ctx, candles, session, last, lv, outside, volRatio, k, orMid);
        if (sig) return sig;
      }
    }
    return null;
  }

  private signal(
    ctx: StrategyContext, candles: readonly Candle[], session: readonly Candle[], last: Candle,
    lv: Level, outside: readonly Candle[], volRatio: number, barsOutside: number, orMid: number | null,
  ): Signal | null {
    const p = this.p;
    const side = lv.fade;
    const long = side === 'BUY';
    const dir = long ? 1 : -1;
    const atrNow = latest(atr(candles, p.atrPeriod));
    if (atrNow === null || atrNow <= 0) return null;
    // Require an actual reversal reclaim bar; refuse fading strong directional trend days (ADX >= 30).
    const adxSeries = adx(candles, 14).adx;
    const adxPre = adxSeries[Math.max(0, candles.length - 1 - barsOutside - 1)] ?? null;
    if (adxPre !== null && adxPre >= p.maxFadeAdx) return null;
    if ((last.close - last.open) * dir <= 0) return null;
    if (closeLocation(last, side) < 0.5) return null;
    // A real reclaim, not a tick back over the line: the close is ≥ 0.25 ATR back
    // inside the level AND beyond the first breakout bar's open (engulfing the break).
    if ((last.close - lv.price) * dir < p.reclaimAtr * atrNow) return null;
    if ((last.close - outside[0]!.open) * dir <= 0) return null;

    const price = last.close;
    const extreme = long ? Math.min(...outside.map((b) => b.low), last.low) : Math.max(...outside.map((b) => b.high), last.high);
    const vwNow = sessionVwap(session)[session.length - 1]!;
    // Mean-reversion magnet: session VWAP, else the opening-range midpoint, on the target side.
    const magnet = (vwNow - last.close) * dir > 0 ? vwNow
      : orMid !== null && (orMid - last.close) * dir > 0 ? orMid : null;
    if (magnet === null) return null;

    const checks: Confluence[] = [
      { name: 'thinBreakout', passed: volRatio <= Math.min(1.0, p.maxBreakoutVolumeRatio), weight: 2, detail: `Breakout volume only ${fmt(volRatio, 2)}x average (trapped ${barsOutside} bar${barsOutside > 1 ? 's' : ''})` },
      { name: 'rejectionWick', passed: rejectionWick(last, side) >= 0.25, weight: 1, detail: 'Rejection wick through the level' },
      { name: 'closeStrong', passed: closeLocation(last, side) >= 0.6, weight: 3, detail: 'Reclaim bar closed near its extreme' },
      { name: 'vwapRoom', passed: (vwNow - price) * dir > 0, weight: 2, detail: `Session VWAP ₹${vwNow.toFixed(2)} on the target side` },
      { name: 'rangeRegime', passed: adxPre === null || adxPre < 25, weight: 2, detail: `Pre-break ADX ${fmt(adxPre, 1)} non-trending regime` },
    ];
    const confidence = scoreConfluence(checks);
    if (confidence < p.minConfidence) return null;

    const structural = (price - extreme) * dir + p.stopBufferAtr * atrNow;
    const stopDistance = structuralStop(structural, atrNow, p.minStopAtr, p.maxStopAtr);
    if (stopDistance === null) return null;
    // Counter-trend: the engine keeps this target, so aim at the nearer of 2R
    // and the magnet — a fade rarely runs through VWAP — and skip when that is < 1.5R.
    const targetDistance = Math.min(stopDistance * p.targetRR, (magnet - price) * dir);
    if (targetDistance < stopDistance * p.minRewardRisk) return null;
    const geometry = riskGeometry(side, price, stopDistance, targetDistance);
    if (!geometry) return null;

    return buildSignal({
      ctx, style: this.style, side, geometry, atr: atrNow, confidence, checks,
      indicators: { atr: atrNow, level: lv.price, triggerPrice: lv.price, breakoutVolumeRatio: volRatio, trapExtreme: extreme, vwap: vwNow, magnet, adx: adxPre ?? 0 },
    });
  }
}

export const FAILED_BREAKOUT_TRAP: StrategyDefinition = {
  id: 'FAILED_BREAKOUT_TRAP',
  name: 'Failed Breakout Trap',
  style: 'INTRADAY',
  timeframe: '5m',
  description: 'A low time-of-day-RVOL (<1.2x) close beyond the opening-range or previous-day high/low that is engulfed back inside (>= 0.25 ATR) within 2 bars; fade it toward VWAP (>= 1.5R), stop beyond the failed extreme. Respects the NIFTY direction.',
  counterTrend: true,
  // Paper: n=8, −0.51R fading against the NIFTY. The engine's market filter
  // applies, so a SELL fade needs the NIFTY not rising (and vice versa).
  marketAware: true,
  defaults: DEFAULT_FAILED_BREAKOUT as unknown as StrategyDefinition['defaults'],
  bounds: {
    maxBreakoutVolumeRatio: { min: 0.8, max: 1.8, step: 0.1 },
    maxBarsOutside: { min: 1, max: 4, step: 1 },
    stopBufferAtr: { min: 0, max: 1, step: 0.1 },
    minStopAtr: { min: 0.25, max: 1.5, step: 0.25 },
    maxStopAtr: { min: 1.5, max: 4, step: 0.25 },
    targetRR: { min: 1.5, max: 4, step: 0.25 },
    minRewardRisk: { min: 1.2, max: 3, step: 0.1 },
    reclaimAtr: { min: 0, max: 1, step: 0.05 },
    minConfidence: { min: 40, max: 90, step: 5 },
    maxFadeAdx: { min: 20, max: 100, step: 5 },
  },
  create(params) {
    return tagged('FAILED_BREAKOUT_TRAP', new FailedBreakoutProfile(clampParams(FAILED_BREAKOUT_TRAP, params) as unknown as FailedBreakoutParams));
  },
};
