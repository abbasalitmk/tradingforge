import type { Signal, Side, TradingStyle } from '@tradeforger/core';
import { closes, latest, ema, atr, adx, rsi } from '@tradeforger/indicators';
import {
  type StrategyProfile, type StrategyContext, type Confluence, scoreConfluence,
} from '../profile.ts';
import { type StrategyDefinition, tagged, clampParams } from '../definition.ts';
import {
  intradayFrame, sessionVwap, priorSession, dayLevels, avgVolume, structuralStop, riskGeometry, buildSignal, closeLocation, fmt,
} from './common.ts';

/*
 * Setups from the audit checklist that the catalog lacked. Each signals
 * on a CLOSED bar that has already broken its trigger, because the engine
 * enters at that close (the next bar's open in backtests), never on a resting
 * stop order.
 */

// ─────────────────────────────── Holy Grail ───────────────────────────────

export interface HolyGrailParams {
  readonly atrPeriod: number;
  readonly emaPeriod: number;
  /** ADX(14) the trend needs — Raschke's original is 30. */
  readonly minAdx: number;
  /** Bars back the pullback to the EMA may have touched it. */
  readonly touchBars: number;
  /** The session high (low) must have been made within this many bars before the touch. */
  readonly thrustBars: number;
  readonly stopBufferAtr: number;
  readonly minStopAtr: number;
  readonly maxStopAtr: number;
  readonly targetRR: number;
  readonly minConfidence: number;
}

export const DEFAULT_HOLY_GRAIL: HolyGrailParams = {
  atrPeriod: 14,
  emaPeriod: 20,
  minAdx: 30,
  touchBars: 3,
  thrustBars: 8,
  stopBufferAtr: 0.1,
  minStopAtr: 0.75,
  maxStopAtr: 2.5,
  targetRR: 2,
  minConfidence: 60,
};

/**
 * Linda Raschke's Holy Grail: in a strong trend (ADX ≥ 30, DI lines agreeing)
 * price pulls back to the 20-EMA, and the first bar to break the pullback
 * bar's extreme resumes the trend. Stop beyond the pullback's swing.
 */
export class HolyGrailProfile implements StrategyProfile {
  readonly style: TradingStyle = 'INTRADAY';
  readonly name = 'Holy Grail Pullback';
  readonly warmupBars: number;
  private readonly p: HolyGrailParams;

  constructor(params: HolyGrailParams = DEFAULT_HOLY_GRAIL) {
    this.p = params;
    this.warmupBars = Math.max(params.emaPeriod, params.atrPeriod) * 3;
  }

  evaluate(ctx: StrategyContext): Signal | null {
    const frame = intradayFrame(ctx, this.warmupBars);
    if (!frame) return null;
    const { candles, session, sessionStart, last } = frame;
    const p = this.p;
    const n = candles.length;
    if (session.length < 2) return null;
    const c = closes(candles);
    const e = ema(c, p.emaPeriod);
    const dx = adx(candles, 14);
    // The trend is judged on the bar before the trigger: the pullback is what weakens it.
    const [adxPrev, pdi, mdi] = [dx.adx[n - 2], dx.plusDi[n - 2], dx.minusDi[n - 2]];
    const atrNow = latest(atr(candles, p.atrPeriod));
    if (adxPrev == null || pdi == null || mdi == null || atrNow === null || atrNow <= 0) return null;
    if (adxPrev < p.minAdx || pdi === mdi) return null;
    const side: Side = pdi > mdi ? 'BUY' : 'SELL';
    const long = side === 'BUY';
    const dir = long ? 1 : -1;

    const pull = session[session.length - 2]!;
    // Restrict pullback touch strictly to today's session (prevents overnight gap leakage).
    let touched = false;
    let touchIdx = -1;
    let firstTouchIdx = -1;
    for (let k = 2; k <= p.touchBars + 1 && n - k >= sessionStart; k++) {
      const b = candles[n - k]!;
      const ev = e[n - k];
      if (ev == null) continue;
      if (long ? b.low <= ev && b.close >= ev * 0.998 : b.high >= ev && b.close <= ev * 1.002) {
        touched = true;
        if (touchIdx < 0) touchIdx = n - k;
        firstTouchIdx = n - k;
      }
    }
    if (!touched) return null;
    // Raschke's pullback follows a THRUST: within the 8 bars before the touch a
    // bar printed the session high (low), and ADX was still rising into it.
    if (firstTouchIdx <= sessionStart) return null;
    const before = candles.slice(sessionStart, firstTouchIdx);
    const extremeIdx = sessionStart + (long
      ? before.reduce((bi, b, i) => (b.high >= before[bi]!.high ? i : bi), 0)
      : before.reduce((bi, b, i) => (b.low <= before[bi]!.low ? i : bi), 0));
    if (extremeIdx < firstTouchIdx - p.thrustBars) return null;
    const adxBack = dx.adx[n - 6];
    if (adxBack == null || !(adxPrev > adxBack)) return null;
    if (long ? last.close <= pull.high : last.close >= pull.low) return null;
    // First trigger bar only: if an earlier bar after the touch already broke the prior bar's extreme, skip repeat chases.
    if (touchIdx >= 0 && touchIdx < n - 2) {
      for (let j = touchIdx + 1; j < n - 1; j++) {
        const prevB = candles[j - 1]!;
        const curB = candles[j]!;
        if (long ? curB.close > prevB.high : curB.close < prevB.low) return null;
      }
    }
    const eNow = e[n - 1];
    if (eNow == null || (last.close - eNow) * dir <= 0) return null;

    const rsiNow = latest(rsi(c, 14));
    if (rsiNow !== null && (long ? rsiNow >= 74 : rsiNow <= 26)) return null;

    const swingStart = Math.max(sessionStart, n - (p.touchBars + 1));
    const swingBars = candles.slice(swingStart, n - 1);
    const swing = long ? Math.min(...swingBars.map((b) => b.low)) : Math.max(...swingBars.map((b) => b.high));
    const price = last.close;
    const vw = sessionVwap(session)[session.length - 1]!;
    // Hard VWAP alignment so pullback never fights session institutional benchmark.
    if ((price - vw) * dir <= 0) return null;
    const avgVol = avgVolume(candles, n - 1, 20);
    const volRatio = avgVol && avgVol > 0 ? last.volume / avgVol : 1;

    const checks: Confluence[] = [
      { name: 'strongTrend', passed: adxPrev >= p.minAdx + 5, weight: 2, detail: `ADX ${fmt(adxPrev, 1)} (≥ ${p.minAdx} required)` },
      { name: 'rvol', passed: volRatio >= 1.1, weight: 2, detail: `RVOL ${fmt(volRatio, 2)}x` },
      { name: 'closeStrong', passed: closeLocation(last, side) >= 0.6, weight: 2, detail: 'Trigger bar closed near its extreme' },
      { name: 'volume', passed: last.volume > pull.volume, weight: 2, detail: 'Trigger volume above the pullback bar' },
      { name: 'rsiRoom', passed: rsiNow === null || (long ? rsiNow < 68 : rsiNow > 32), weight: 1, detail: `RSI ${fmt(rsiNow, 1)} not stretched` },
    ];
    const confidence = scoreConfluence(checks);
    if (confidence < p.minConfidence) return null;

    const stopDistance = structuralStop((price - swing) * dir + p.stopBufferAtr * atrNow, atrNow, p.minStopAtr, p.maxStopAtr);
    if (stopDistance === null) return null;
    const geometry = riskGeometry(side, price, stopDistance, stopDistance * p.targetRR);
    if (!geometry) return null;
    return buildSignal({
      ctx, style: this.style, side, geometry, atr: atrNow, confidence,
      checks: [{ name: 'holyGrail', passed: true, weight: 0, detail: `ADX ${fmt(adxPrev, 1)} pullback to EMA${p.emaPeriod}, broke the pullback bar` }, ...checks],
      indicators: { atr: atrNow, adx: adxPrev, ema: eNow, swing, vwap: vw, rvol: volRatio, rsi: rsiNow ?? 0, triggerPrice: long ? pull.high : pull.low },
    });
  }
}

const HOLY_GRAIL_BOUNDS = {
  minAdx: { min: 20, max: 40, step: 1 },
  touchBars: { min: 1, max: 6, step: 1 },
  thrustBars: { min: 4, max: 12, step: 1 },
  stopBufferAtr: { min: 0, max: 1, step: 0.1 },
  minStopAtr: { min: 0.25, max: 1.5, step: 0.25 },
  maxStopAtr: { min: 1.5, max: 4, step: 0.25 },
  targetRR: { min: 1.2, max: 4, step: 0.25 },
  minConfidence: { min: 50, max: 90, step: 5 },
};

export const HOLY_GRAIL_15M: StrategyDefinition = {
  id: 'HOLY_GRAIL_15M',
  name: 'Holy Grail Pullback (15m)',
  style: 'INTRADAY',
  timeframe: '15m',
  description: 'Raschke: ADX ≥ 30 and rising after a thrust to a session high/low, pullback to the 20-EMA, enter when a closed 15-min bar breaks the pullback bar; stop beyond the pullback swing.',
  defaults: DEFAULT_HOLY_GRAIL as unknown as StrategyDefinition['defaults'],
  bounds: HOLY_GRAIL_BOUNDS,
  create(params) {
    return tagged('HOLY_GRAIL_15M', new HolyGrailProfile(clampParams(HOLY_GRAIL_15M, params) as unknown as HolyGrailParams));
  },
};

// ─────────────────────────────── Inside bar at a key level ───────────────────────────────

export interface InsideBarParams {
  readonly atrPeriod: number;
  /** The inside bar must sit within this many ATRs of PDH, PDL or VWAP. */
  readonly levelAtr: number;
  readonly minVolumeRatio: number;
  readonly volumePeriod: number;
  readonly minStopAtr: number;
  readonly maxStopAtr: number;
  readonly targetRR: number;
  readonly minConfidence: number;
}

export const DEFAULT_INSIDE_BAR: InsideBarParams = {
  atrPeriod: 14,
  levelAtr: 0.5,
  minVolumeRatio: 1.2,
  volumePeriod: 20,
  minStopAtr: 0.75,
  maxStopAtr: 2.5,
  targetRR: 2,
  minConfidence: 60,
};

/**
 * Inside-bar breakout at a key level (Al Brooks style price action): a
 * mother bar, a smaller bar fully inside it near yesterday's high/low or
 * session VWAP — compression at a level traders watch — then a close beyond
 * the mother bar on volume. Stop at the mother bar's other end.
 */
export class InsideBarProfile implements StrategyProfile {
  readonly style: TradingStyle = 'INTRADAY';
  readonly name = 'Inside Bar at Key Level';
  readonly warmupBars: number;
  private readonly p: InsideBarParams;

  constructor(params: InsideBarParams = DEFAULT_INSIDE_BAR) {
    this.p = params;
    this.warmupBars = Math.max(params.atrPeriod, params.volumePeriod) + 5;
  }

  evaluate(ctx: StrategyContext): Signal | null {
    const frame = intradayFrame(ctx, this.warmupBars);
    if (!frame) return null;
    const { candles, session, sessionStart, last } = frame;
    const p = this.p;
    const n = candles.length;
    if (session.length < 3) return null;
    const mother = candles[n - 3]!;
    const inside = candles[n - 2]!;
    if (!(inside.high <= mother.high && inside.low >= mother.low)) return null;
    let side: Side;
    if (last.close > mother.high) side = 'BUY';
    else if (last.close < mother.low) side = 'SELL';
    else return null;
    const long = side === 'BUY';
    const atrNow = latest(atr(candles, p.atrPeriod));
    if (atrNow === null || atrNow <= 0) return null;
    // Reject micro-doji mother bars.
    if (mother.high - mother.low < 0.45 * atrNow) return null;
    const adxNow = latest(adx(candles, 14).adx);
    const c = closes(candles);
    const e9 = latest(ema(c, 9));
    const e21 = latest(ema(c, 21));

    const prev = dayLevels(priorSession(candles, sessionStart));
    const vw = sessionVwap(session)[session.length - 2]!;
    const mid = (inside.high + inside.low) / 2;
    const near = [prev?.high, prev?.low, vw].filter((x): x is number => x != null)
      .some((lv) => Math.abs(mid - lv) <= p.levelAtr * atrNow);
    if (!near) return null;
    const avg = avgVolume(candles, n - 1, p.volumePeriod);
    const volRatio = avg ? last.volume / avg : 0;
    if (volRatio < p.minVolumeRatio) return null;

    const price = last.close;
    const dir = long ? 1 : -1;
    const vwNow = sessionVwap(session)[session.length - 1]!;
    // Hard VWAP side + don't break directly against an established EMA9/21 trend.
    if ((price - vwNow) * dir <= 0) return null;
    if (e9 !== null && e21 !== null && (e9 - e21) * dir < -0.05 * atrNow) return null;

    const checks: Confluence[] = [
      { name: 'trendBias', passed: e9 !== null && e21 !== null && (e9 - e21) * dir > 0, weight: 2, detail: `EMA9 ${long ? '>' : '<'} EMA21` },
      { name: 'trendStrength', passed: adxNow !== null && adxNow >= 20, weight: 1, detail: `ADX ${fmt(adxNow, 1)} trending` },
      { name: 'closeStrong', passed: closeLocation(last, side) >= 0.6, weight: 2, detail: 'Breakout bar closed near its extreme' },
      { name: 'tightInside', passed: inside.high - inside.low <= 0.6 * (mother.high - mother.low), weight: 2, detail: 'Inside bar well inside the mother bar' },
      { name: 'volumeSurge', passed: volRatio >= p.minVolumeRatio * 1.2, weight: 1, detail: `Volume ${fmt(volRatio)}x average` },
    ];
    const confidence = scoreConfluence(checks);
    if (confidence < p.minConfidence) return null;

    // 0.15 ATR stop buffer beyond the mother bar's extreme avoids exact-wick sweeps.
    const stopDistance = structuralStop((price - (long ? mother.low : mother.high)) * dir + 0.15 * atrNow, atrNow, p.minStopAtr, p.maxStopAtr);
    if (stopDistance === null) return null;
    const geometry = riskGeometry(side, price, stopDistance, stopDistance * p.targetRR);
    if (!geometry) return null;
    return buildSignal({
      ctx, style: this.style, side, geometry, atr: atrNow, confidence,
      checks: [{ name: 'insideBreak', passed: true, weight: 0, detail: `Inside bar at a key level broke the mother bar on ${fmt(volRatio)}x volume` }, ...checks],
      indicators: { atr: atrNow, adx: adxNow ?? 0, motherHigh: mother.high, motherLow: mother.low, vwap: vwNow, volRatio, rvol: volRatio, triggerPrice: long ? mother.high : mother.low },
    });
  }
}

export const INSIDE_BAR_15M: StrategyDefinition = {
  id: 'INSIDE_BAR_15M',
  name: 'Inside Bar at Key Level (15m)',
  style: 'INTRADAY',
  timeframe: '15m',
  description: 'A 15-min inside bar near PDH, PDL or VWAP, then a close beyond the mother bar on 1.2x volume; stop at the mother bar\'s other end.',
  defaults: DEFAULT_INSIDE_BAR as unknown as StrategyDefinition['defaults'],
  bounds: {
    levelAtr: { min: 0.2, max: 1.5, step: 0.1 },
    minVolumeRatio: { min: 0.8, max: 2.5, step: 0.1 },
    minStopAtr: { min: 0.25, max: 1.5, step: 0.25 },
    maxStopAtr: { min: 1.5, max: 4, step: 0.25 },
    targetRR: { min: 1.2, max: 4, step: 0.25 },
    minConfidence: { min: 50, max: 90, step: 5 },
  },
  create(params) {
    return tagged('INSIDE_BAR_15M', new InsideBarProfile(clampParams(INSIDE_BAR_15M, params) as unknown as InsideBarParams));
  },
};
