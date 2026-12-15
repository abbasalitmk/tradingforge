import { istMinutes, type Signal, type Side, type TradingStyle } from '@tradeforger/core';
import { closes, latest, ema, atr, adx, rsi, openingRange } from '@tradeforger/indicators';
import {
  type StrategyProfile, type StrategyContext, type Confluence, scoreConfluence,
} from '../profile.ts';
import { type StrategyDefinition, tagged, clampParams } from '../definition.ts';
import {
  intradayFrame, priorSession, dayLevels, sessionVwap, sessionVwapBands,
  timeOfDayRvol, avgVolume, openingVolumes, structuralStop, riskGeometry, buildSignal,
  rejectionWick, closeLocation, fmt,
} from './common.ts';

/*
 * Phase 3 Institutional 15m Intraday Alpha Strategies (NSE-calibrated).
 */

// ───────────────────── 1. RS-Leader First VWAP Pullback (15m) ─────────────────────

export interface RsVwapPullbackParams {
  readonly atrPeriod: number;
  readonly minAdx: number;
  readonly minRvol: number;
  /** The pullback bar's low must come within this many ATRs of VWAP or EMA20. */
  readonly touchAtr: number;
  /** Refuse a trigger closing more than this many ATRs beyond VWAP. */
  readonly maxStretchAtr: number;
  readonly stopBufferAtr: number;
  readonly minStopAtr: number;
  readonly maxStopAtr: number;
  readonly targetRR: number;
  readonly minConfidence: number;
}

export const DEFAULT_RS_VWAP_PULLBACK: RsVwapPullbackParams = {
  atrPeriod: 14,
  minAdx: 18,
  minRvol: 1.2,
  touchAtr: 0.1,
  maxStretchAtr: 0.8,
  stopBufferAtr: 0.2,
  minStopAtr: 0.75,
  maxStopAtr: 2.5,
  targetRR: 2.0,
  minConfidence: 60,
};

/**
 * Trend-day leader pulling back on contracting volume to rising session VWAP / EMA9
 * and reclaiming the prior 15m bar's extreme on expanding time-of-day RVOL.
 */
export class RsVwapPullbackProfile implements StrategyProfile {
  readonly style: TradingStyle = 'INTRADAY';
  readonly name = 'RS-Leader VWAP Pullback (15m)';
  readonly warmupBars: number;
  private readonly p: RsVwapPullbackParams;

  constructor(params: RsVwapPullbackParams = DEFAULT_RS_VWAP_PULLBACK) {
    this.p = params;
    this.warmupBars = Math.max(params.atrPeriod * 2, 52) + 2;
  }

  evaluate(ctx: StrategyContext): Signal | null {
    const frame = intradayFrame(ctx, this.warmupBars);
    if (!frame) return null;
    const { candles, session, sessionStart, last } = frame;
    const n = session.length;
    if (n < 4) return null;
    const p = this.p;

    const c = closes(candles);
    const atrNow = latest(atr(candles, p.atrPeriod));
    const adxNow = latest(adx(candles, 14).adx);
    const e9 = latest(ema(c, 9));
    const e20Series = ema(c, 20);
    const e21 = latest(ema(c, 21));
    const e50 = latest(ema(c, 50));
    const rsiNow = latest(rsi(c, 14));
    if (atrNow === null || atrNow <= 0 || adxNow === null || adxNow < p.minAdx || e9 === null || e21 === null || e50 === null) return null;

    const vw = sessionVwap(session);
    const vwNow = vw[n - 1]!;
    const vwPrev = vw[Math.max(0, n - 4)]!;
    const price = last.close;

    let side: Side;
    if (price > vwNow && e9 > e21 && e21 > e50 && (vwNow - vwPrev) >= 0) side = 'BUY';
    else if (price < vwNow && e9 < e21 && e21 < e50 && (vwNow - vwPrev) <= 0) side = 'SELL';
    else return null;
    const long = side === 'BUY';
    const dir = long ? 1 : -1;

    // Optional daily higherTf trend alignment when supplied.
    if (ctx.higherTf && ctx.higherTf.length >= 22) {
      const dc = closes(ctx.higherTf);
      const dEma20 = latest(ema(dc, 20));
      if (dEma20 !== null && (dc[dc.length - 1]! - dEma20) * dir <= 0) return null;
    }

    if (rsiNow !== null && (long ? rsiNow < 48 || rsiNow >= 74 : rsiNow > 52 || rsiNow <= 26)) return null;

    // A real pullback: the bar before the trigger came down to VWAP or EMA20
    // (each on its own — not 0.5 ATR above whichever is higher, which almost any
    // bar satisfies), made a lower high than the bar before it, and did not
    // close through VWAP.
    const pull = session[n - 2]!;
    const pullPrior = session[n - 3]!;
    const vwPull = vw[n - 2]!;
    const e20Pull = e20Series[sessionStart + n - 2];
    const reaches = (zone: number | null | undefined): boolean => zone != null
      && (long ? pull.low <= zone + p.touchAtr * atrNow : pull.high >= zone - p.touchAtr * atrNow);
    if (!reaches(vwPull) && !reaches(e20Pull)) return null;
    if (long ? pull.high >= pullPrior.high : pull.low <= pullPrior.low) return null;
    if (long ? pull.close < vwPull - 0.25 * atrNow : pull.close > vwPull + 0.25 * atrNow) return null;

    // First pullback only: once price first closed on the trend side of VWAP,
    // no earlier bar may already have come back to test it.
    let firstSide = -1;
    for (let i = 0; i < n - 2; i++) {
      if ((session[i]!.close - vw[i]!) * dir > 0) { firstSide = i; break; }
    }
    if (firstSide < 0) return null;
    for (let i = firstSide + 1; i < n - 2; i++) {
      const b = session[i]!;
      if (long ? b.low <= vw[i]! + p.touchAtr * atrNow : b.high >= vw[i]! - p.touchAtr * atrNow) return null;
    }

    // Trigger bar reclaims prior bar extreme with directional close & time-of-day RVOL.
    if ((last.close - last.open) * dir <= 0) return null;
    if (long ? last.close <= pull.high : last.close >= pull.low) return null;
    if ((price - vwNow) * dir > p.maxStretchAtr * atrNow) return null;

    const rvol = timeOfDayRvol(candles, sessionStart, 20);
    if (rvol === null || rvol < p.minRvol) return null;

    const triggerPrice = long ? pull.high : pull.low;
    const checks: Confluence[] = [
      { name: 'contractingPull', passed: pull.volume < last.volume, weight: 2, detail: 'Volume contracted on pullback and expanded on reclaim' },
      { name: 'rvolStrong', passed: rvol >= p.minRvol * 1.2, weight: 2, detail: `Time-of-day RVOL ${fmt(rvol, 2)}x` },
      { name: 'adxStrong', passed: adxNow >= p.minAdx + 4, weight: 2, detail: `ADX ${fmt(adxNow, 1)} strong trend` },
      { name: 'closeStrong', passed: closeLocation(last, side) >= 0.65, weight: 2, detail: 'Reclaim bar closed near its extreme' },
      { name: 'vwapSlope', passed: (vwNow - vwPrev) * dir > 0, weight: 2, detail: `Session VWAP sloping ${long ? 'up' : 'down'}` },
    ];
    const confidence = scoreConfluence(checks);
    if (confidence < p.minConfidence) return null;

    // Stop beyond the pullback / trigger bar extreme — VWAP is not the invalidation.
    const extreme = long ? Math.min(pull.low, last.low) : Math.max(pull.high, last.high);
    const stopDistance = structuralStop((price - extreme) * dir + p.stopBufferAtr * atrNow, atrNow, p.minStopAtr, p.maxStopAtr);
    if (stopDistance === null) return null;
    const geometry = riskGeometry(side, price, stopDistance, stopDistance * p.targetRR);
    if (!geometry) return null;

    return buildSignal({
      ctx, style: this.style, side, geometry, atr: atrNow, confidence, checks,
      indicators: { atr: atrNow, adx: adxNow, vwap: vwNow, ema9: e9, ema21: e21, rvol, rsi: rsiNow ?? 0, triggerPrice },
    });
  }
}

export const RS_VWAP_PULLBACK_15M: StrategyDefinition = {
  id: 'RS_VWAP_PULLBACK_15M',
  name: 'RS-Leader VWAP Pullback (15m)',
  style: 'INTRADAY',
  timeframe: '15m',
  description: 'Trend-day leader making its first pullback (lower high) to rising VWAP/EMA20 and reclaiming the pullback bar high/low within 0.8 ATR of VWAP on time-of-day RVOL.',
  defaults: DEFAULT_RS_VWAP_PULLBACK as unknown as StrategyDefinition['defaults'],
  bounds: {
    minAdx: { min: 14, max: 32, step: 2 },
    minRvol: { min: 1.0, max: 2.5, step: 0.1 },
    touchAtr: { min: 0, max: 0.4, step: 0.05 },
    maxStretchAtr: { min: 0.5, max: 1.5, step: 0.1 },
    stopBufferAtr: { min: 0.1, max: 0.6, step: 0.1 },
    minStopAtr: { min: 0.5, max: 1.5, step: 0.25 },
    maxStopAtr: { min: 1.5, max: 3.5, step: 0.25 },
    targetRR: { min: 1.5, max: 3.5, step: 0.25 },
    minConfidence: { min: 50, max: 90, step: 5 },
  },
  create(params) {
    return tagged('RS_VWAP_PULLBACK_15M', new RsVwapPullbackProfile(
      clampParams(RS_VWAP_PULLBACK_15M, params) as unknown as RsVwapPullbackParams,
    ));
  },
};

// ───────────────────── 2. NR7 / Inside-Day Volatility Expansion (15m) ─────────────────────

export interface Nr7InsideDayParams {
  readonly atrPeriod: number;
  readonly lookbackDays: number;
  /** Compression resolves in the morning: on 15m bars 8 bars = until ~11:15 IST. */
  readonly maxSessionBars: number;
  readonly minRvol: number;
  readonly stopBufferAtr: number;
  readonly minStopAtr: number;
  readonly maxStopAtr: number;
  readonly targetRR: number;
  readonly minConfidence: number;
}

export const DEFAULT_NR7_INSIDE_DAY: Nr7InsideDayParams = {
  atrPeriod: 14,
  lookbackDays: 7,
  maxSessionBars: 8,
  minRvol: 1.3,
  stopBufferAtr: 0.2,
  minStopAtr: 0.75,
  maxStopAtr: 2.5,
  targetRR: 2.0,
  minConfidence: 60,
};

/**
 * Genuine daily volatility compression (Inside Day or Narrowest Range of last 7 days
 * from `ctx.higherTf` daily bars) resolving via the first 15m breakout of PDH/PDL.
 */
export class Nr7InsideDayProfile implements StrategyProfile {
  readonly style: TradingStyle = 'INTRADAY';
  readonly name = 'NR7 / Inside-Day Expansion (15m)';
  readonly warmupBars: number;
  private readonly p: Nr7InsideDayParams;

  constructor(params: Nr7InsideDayParams = DEFAULT_NR7_INSIDE_DAY) {
    this.p = params;
    this.warmupBars = Math.max(params.atrPeriod, 20) + 2;
  }

  evaluate(ctx: StrategyContext): Signal | null {
    const frame = intradayFrame(ctx, this.warmupBars);
    if (!frame) return null;
    const { candles, session, sessionStart, last } = frame;
    const p = this.p;
    if (session.length < 2 || session.length > p.maxSessionBars) return null;

    const daily = ctx.higherTf ?? [];
    if (daily.length < p.lookbackDays + 1) return null;
    const yest = daily[daily.length - 1]!;
    const dayBefore = daily[daily.length - 2]!;
    const yestRange = yest.high - yest.low;
    const insideDay = yest.high <= dayBefore.high && yest.low >= dayBefore.low;
    const recentRanges = daily.slice(-p.lookbackDays).map((d) => d.high - d.low);
    const nr7 = yestRange > 0 && yestRange <= Math.min(...recentRanges) * 1.001;
    if (!insideDay && !nr7) return null;

    const before = session[session.length - 2]!;
    let side: Side;
    if (last.close > yest.high && before.close <= yest.high) side = 'BUY';
    else if (last.close < yest.low && before.close >= yest.low) side = 'SELL';
    else return null;
    const long = side === 'BUY';
    const dir = long ? 1 : -1;
    const level = long ? yest.high : yest.low;

    // First break of the day only.
    for (let i = 0; i < session.length - 1; i++) {
      if ((session[i]!.close - level) * dir > 0) return null;
    }

    const atrNow = latest(atr(candles, p.atrPeriod));
    if (atrNow === null || atrNow <= 0) return null;
    const rvol = timeOfDayRvol(candles, sessionStart, 20);
    if (rvol === null || rvol < p.minRvol) return null;
    const vwNow = sessionVwap(session)[session.length - 1]!;
    const price = last.close;
    if ((price - vwNow) * dir <= 0) return null;
    if ((last.close - last.open) * dir <= 0) return null;

    const checks: Confluence[] = [
      { name: 'bothCompressed', passed: insideDay && nr7, weight: 2, detail: `${insideDay ? 'Inside Day' : ''}${insideDay && nr7 ? ' + ' : ''}${nr7 ? `NR${p.lookbackDays}` : ''} compression` },
      { name: 'rvolStrong', passed: rvol >= p.minRvol * 1.2, weight: 3, detail: `RVOL ${fmt(rvol, 2)}x breakout expansion` },
      { name: 'closeStrong', passed: closeLocation(last, side) >= 0.65, weight: 3, detail: 'Decisive expansion candle close' },
      { name: 'cleanBreak', passed: (price - level) * dir <= 1.8 * atrNow, weight: 2, detail: `Fresh break beyond ${long ? 'PDH' : 'PDL'} ₹${level.toFixed(2)}` },
    ];
    const confidence = scoreConfluence(checks);
    if (confidence < p.minConfidence) return null;

    const stopDistance = structuralStop((price - level) * dir + p.stopBufferAtr * atrNow, atrNow, p.minStopAtr, p.maxStopAtr);
    if (stopDistance === null) return null;
    const geometry = riskGeometry(side, price, stopDistance, stopDistance * p.targetRR);
    if (!geometry) return null;

    return buildSignal({
      ctx, style: this.style, side, geometry, atr: atrNow, confidence, checks,
      indicators: { atr: atrNow, pdh: yest.high, pdl: yest.low, triggerPrice: level, rvol, vwap: vwNow, insideDay: insideDay ? 1 : 0, nr7: nr7 ? 1 : 0 },
    });
  }
}

export const NR7_INSIDE_DAY_15M: StrategyDefinition = {
  id: 'NR7_INSIDE_DAY_15M',
  name: 'NR7 / Inside-Day Expansion (15m)',
  style: 'INTRADAY',
  timeframe: '15m',
  description: 'Daily NR7 or Inside-Day volatility compression resolving via the first 15m breakout of PDH/PDL (until ~11:15 IST) on >=1.3x RVOL and VWAP alignment.',
  defaults: DEFAULT_NR7_INSIDE_DAY as unknown as StrategyDefinition['defaults'],
  bounds: {
    lookbackDays: { min: 4, max: 10, step: 1 },
    maxSessionBars: { min: 4, max: 12, step: 1 },
    minRvol: { min: 1.0, max: 2.5, step: 0.1 },
    stopBufferAtr: { min: 0.1, max: 0.6, step: 0.1 },
    minStopAtr: { min: 0.5, max: 1.5, step: 0.25 },
    maxStopAtr: { min: 1.5, max: 3.5, step: 0.25 },
    targetRR: { min: 1.5, max: 3.5, step: 0.25 },
    minConfidence: { min: 50, max: 90, step: 5 },
  },
  create(params) {
    return tagged('NR7_INSIDE_DAY_15M', new Nr7InsideDayProfile(
      clampParams(NR7_INSIDE_DAY_15M, params) as unknown as Nr7InsideDayParams,
    ));
  },
};

// ───────────────────── 3. Gap-and-Go First Pullback (15m) ─────────────────────

export interface GapPullbackParams {
  readonly atrPeriod: number;
  readonly minGapPct: number;
  readonly maxGapPct: number;
  readonly maxSessionBars: number;
  /** Opening-bar volume versus earlier sessions' opening bars: a gap nobody traded is no catalyst. */
  readonly minOpeningRvol: number;
  readonly touchAtr: number;
  readonly stopBufferAtr: number;
  readonly minStopAtr: number;
  readonly maxStopAtr: number;
  readonly targetRR: number;
  readonly minConfidence: number;
}

export const DEFAULT_GAP_PULLBACK: GapPullbackParams = {
  atrPeriod: 14,
  minGapPct: 1.2,
  maxGapPct: 4.5,
  maxSessionBars: 10,
  minOpeningRvol: 1.5,
  touchAtr: 0.6,
  stopBufferAtr: 0.2,
  minStopAtr: 0.75,
  maxStopAtr: 2.5,
  targetRR: 2.0,
  minConfidence: 60,
};

/**
 * Catalyst 1.2–4.5% opening gap that holds unfilled, pulls back cleanly toward
 * session VWAP / opening midpoint instead of chasing bar 1, then reclaims prior bar high/low.
 */
export class GapPullbackProfile implements StrategyProfile {
  readonly style: TradingStyle = 'INTRADAY';
  readonly name = 'Gap-and-Go First Pullback (15m)';
  readonly warmupBars: number;
  private readonly p: GapPullbackParams;

  constructor(params: GapPullbackParams = DEFAULT_GAP_PULLBACK) {
    this.p = params;
    this.warmupBars = params.atrPeriod + 5;
  }

  evaluate(ctx: StrategyContext): Signal | null {
    const frame = intradayFrame(ctx, this.warmupBars);
    if (!frame) return null;
    const { candles, session, sessionStart, last } = frame;
    const p = this.p;
    const n = session.length;
    if (n < 3 || n > p.maxSessionBars) return null;

    const prev = dayLevels(priorSession(candles, sessionStart));
    if (!prev || !(prev.close > 0)) return null;
    const gapPct = ((session[0]!.open - prev.close) / prev.close) * 100;
    if (Math.abs(gapPct) < p.minGapPct || Math.abs(gapPct) > p.maxGapPct) return null;
    const side: Side = gapPct > 0 ? 'BUY' : 'SELL';
    const long = side === 'BUY';
    const dir = long ? 1 : -1;

    // Hard catalyst check: the opening bar traded ≥ 1.5× a normal opening bar.
    const openingBaseline = openingVolumes(candles, sessionStart, 1);
    if (openingBaseline.length === 0) return null;
    const baseOpen = openingBaseline.reduce((a, b) => a + b, 0) / openingBaseline.length;
    const openingRvol = baseOpen > 0 ? session[0]!.volume / baseOpen : 0;
    if (openingRvol < p.minOpeningRvol) return null;

    // Gap must remain completely unfilled.
    const sessLow = Math.min(...session.map((b) => b.low));
    const sessHigh = Math.max(...session.map((b) => b.high));
    if (long ? sessLow <= prev.close : sessHigh >= prev.close) return null;

    const atrNow = latest(atr(candles, p.atrPeriod));
    if (atrNow === null || atrNow <= 0) return null;
    const vw = sessionVwap(session);
    const vwNow = vw[n - 1]!;
    const openMid = (session[0]!.high + session[0]!.low) / 2;
    const pull = session[n - 2]!;
    const anchor = long ? Math.max(vw[n - 2]!, openMid) : Math.min(vw[n - 2]!, openMid);
    const pulledBack = long ? pull.low <= anchor + p.touchAtr * atrNow : pull.high >= anchor - p.touchAtr * atrNow;
    if (!pulledBack) return null;

    const price = last.close;
    if ((price - vwNow) * dir <= 0) return null;
    if ((last.close - last.open) * dir <= 0) return null;
    if (long ? price <= pull.high : price >= pull.low) return null;

    const rvol = timeOfDayRvol(candles, sessionStart, 20) ?? 1;
    const triggerPrice = long ? pull.high : pull.low;

    const checks: Confluence[] = [
      { name: 'gapSweetSpot', passed: Math.abs(gapPct) >= 1.5 && Math.abs(gapPct) <= 4.0, weight: 2, detail: `Healthy ${fmt(gapPct)}% opening gap` },
      { name: 'volExpansion', passed: last.volume > pull.volume || rvol >= 1.3, weight: 2, detail: `Reclaim volume expanding (${fmt(rvol, 2)}x RVOL)` },
      { name: 'closeStrong', passed: closeLocation(last, side) >= 0.65, weight: 3, detail: 'Strong directional reclaim bar' },
      { name: 'heldOpen', passed: long ? sessLow >= session[0]!.open - 0.5 * atrNow : sessHigh <= session[0]!.open + 0.5 * atrNow, weight: 2, detail: 'Held near opening print' },
      { name: 'rejectionWick', passed: rejectionWick(pull, side) >= 0.25 || rejectionWick(last, side) >= 0.25, weight: 1, detail: 'Rejection wick off VWAP/midpoint' },
    ];
    const confidence = scoreConfluence(checks);
    if (confidence < p.minConfidence) return null;

    const extreme = long ? Math.min(pull.low, last.low) : Math.max(pull.high, last.high);
    const stopDistance = structuralStop((price - extreme) * dir + p.stopBufferAtr * atrNow, atrNow, p.minStopAtr, p.maxStopAtr);
    if (stopDistance === null) return null;
    const geometry = riskGeometry(side, price, stopDistance, stopDistance * p.targetRR);
    if (!geometry) return null;

    return buildSignal({
      ctx, style: this.style, side, geometry, atr: atrNow, confidence, checks,
      indicators: { atr: atrNow, gapPct, vwap: vwNow, openMid, triggerPrice, rvol, openingRvol },
    });
  }
}

export const GAP_PULLBACK_15M: StrategyDefinition = {
  id: 'GAP_PULLBACK_15M',
  name: 'Gap-and-Go First Pullback (15m)',
  style: 'INTRADAY',
  timeframe: '15m',
  description: '1.2–4.5% unfilled opening gap on >=1.5x opening RVOL that pulls back cleanly to VWAP/opening midpoint and reclaims the prior 15m bar extreme.',
  defaults: DEFAULT_GAP_PULLBACK as unknown as StrategyDefinition['defaults'],
  bounds: {
    minGapPct: { min: 0.75, max: 3.0, step: 0.25 },
    maxGapPct: { min: 3.0, max: 7.0, step: 0.5 },
    maxSessionBars: { min: 5, max: 16, step: 1 },
    minOpeningRvol: { min: 1.2, max: 3.0, step: 0.1 },
    touchAtr: { min: 0.2, max: 1.2, step: 0.1 },
    stopBufferAtr: { min: 0.1, max: 0.6, step: 0.1 },
    minStopAtr: { min: 0.5, max: 1.5, step: 0.25 },
    maxStopAtr: { min: 1.5, max: 3.5, step: 0.25 },
    targetRR: { min: 1.5, max: 3.5, step: 0.25 },
    minConfidence: { min: 50, max: 90, step: 5 },
  },
  create(params) {
    return tagged('GAP_PULLBACK_15M', new GapPullbackProfile(
      clampParams(GAP_PULLBACK_15M, params) as unknown as GapPullbackParams,
    ));
  },
};

// ───────────────────── 4. Afternoon Tight-Box Breakout (15m) ─────────────────────

export interface AfternoonBoxParams {
  readonly atrPeriod: number;
  readonly boxBars: number;
  readonly maxBoxAtr: number;
  readonly minRvol: number;
  readonly stopBufferAtr: number;
  readonly minStopAtr: number;
  readonly maxStopAtr: number;
  readonly targetRR: number;
  readonly minConfidence: number;
}

export const DEFAULT_AFTERNOON_BOX: AfternoonBoxParams = {
  atrPeriod: 14,
  boxBars: 6,
  maxBoxAtr: 1.0,
  minRvol: 1.4,
  stopBufferAtr: 0.15,
  minStopAtr: 0.75,
  maxStopAtr: 2.25,
  targetRR: 1.8,
  minConfidence: 70,
};

/**
 * Tight lunch-hour box (6–8 bars, ≤ 1 ATR tall, holding VWAP side) breaking
 * out 13:15–14:15 IST on expanding RVOL — only WITH the day: beyond the
 * opening range and in the outer 40% of the day's range on the breakout side.
 * Paper had it shorting above VWAP in the upper half of the day.
 */
export class AfternoonBoxProfile implements StrategyProfile {
  readonly style: TradingStyle = 'INTRADAY';
  readonly name = 'Afternoon Tight-Box Breakout (15m)';
  readonly warmupBars: number;
  private readonly p: AfternoonBoxParams;

  constructor(params: AfternoonBoxParams = DEFAULT_AFTERNOON_BOX) {
    this.p = params;
    this.warmupBars = Math.max(params.atrPeriod, 20) + 2;
  }

  evaluate(ctx: StrategyContext): Signal | null {
    const frame = intradayFrame(ctx, this.warmupBars);
    if (!frame) return null;
    const { candles, session, sessionStart, last } = frame;
    const mins = istMinutes(ctx.clock.now());
    // Afternoon breakout window, 13:15–14:15 IST: later leaves too little day for the move.
    if (mins < 13 * 60 + 15 || mins > 14 * 60 + 15) return null;
    const p = this.p;
    if (session.length < p.boxBars + 2) return null;

    const atrNow = latest(atr(candles, p.atrPeriod));
    if (atrNow === null || atrNow <= 0) return null;

    const box = session.slice(-(p.boxBars + 1), -1);
    const boxHigh = Math.max(...box.map((b) => b.high));
    const boxLow = Math.min(...box.map((b) => b.low));
    const boxHeight = boxHigh - boxLow;
    if (!(boxHeight > 0) || boxHeight > p.maxBoxAtr * atrNow) return null;

    const price = last.close;
    let side: Side;
    if (price > boxHigh) side = 'BUY';
    else if (price < boxLow) side = 'SELL';
    else return null;
    const long = side === 'BUY';
    const dir = long ? 1 : -1;

    const vwNow = sessionVwap(session)[session.length - 1]!;
    if ((price - vwNow) * dir <= 0) return null;
    if ((last.close - last.open) * dir <= 0) return null;
    // Decisive expansion close + EMA9/21 trend agreement: blocks lunch-hour false pokes (0/5 WR prior).
    if (closeLocation(last, side) < 0.6) return null;
    const cArr = closes(candles);
    const e9 = latest(ema(cArr, 9));
    const e21 = latest(ema(cArr, 21));
    if (e9 !== null && e21 !== null && (e9 - e21) * dir <= 0) return null;

    // With the day only: beyond the opening range on the breakout side, and in
    // the upper 40% of today's range for a long (lower 40% for a short).
    const orb = openingRange(candles, 30);
    if (!orb || !(long ? price > orb.high : price < orb.low)) return null;
    const dayHigh = Math.max(...session.map((b) => b.high));
    const dayLow = Math.min(...session.map((b) => b.low));
    if (!(dayHigh > dayLow)) return null;
    const rangePos = (price - dayLow) / (dayHigh - dayLow);
    if (long ? rangePos < 0.6 : rangePos > 0.4) return null;

    const rvol = timeOfDayRvol(candles, sessionStart, 20);
    if (rvol === null || rvol < p.minRvol) return null;

    const boxAvgVol = box.reduce((s, b) => s + b.volume, 0) / box.length;
    const level = long ? boxHigh : boxLow;

    const checks: Confluence[] = [
      { name: 'tightBox', passed: boxHeight <= p.maxBoxAtr * 0.75 * atrNow, weight: 2, detail: `Tight midday box (${fmt(boxHeight / atrNow, 1)} ATR)` },
      { name: 'boxVolSurge', passed: last.volume >= boxAvgVol * 1.5, weight: 3, detail: `Breakout volume ${fmt(last.volume / Math.max(1, boxAvgVol), 1)}x box avg` },
      { name: 'closeStrong', passed: closeLocation(last, side) >= 0.65, weight: 3, detail: 'Decisive afternoon expansion close' },
      { name: 'withDayTrend', passed: long ? rangePos >= 0.8 : rangePos <= 0.2, weight: 2, detail: `Beyond the opening range, at ${fmt(rangePos * 100, 0)}% of the day's range` },
    ];
    const confidence = scoreConfluence(checks);
    if (confidence < p.minConfidence) return null;

    const stopRef = long ? boxLow : boxHigh;
    const stopDistance = structuralStop((price - stopRef) * dir + p.stopBufferAtr * atrNow, atrNow, p.minStopAtr, p.maxStopAtr);
    if (stopDistance === null) return null;
    const geometry = riskGeometry(side, price, stopDistance, stopDistance * p.targetRR);
    if (!geometry) return null;

    return buildSignal({
      ctx, style: this.style, side, geometry, atr: atrNow, confidence, checks,
      indicators: { atr: atrNow, boxHigh, boxLow, triggerPrice: level, rvol, vwap: vwNow, rangePos },
    });
  }
}

export const AFTERNOON_BOX_15M: StrategyDefinition = {
  id: 'AFTERNOON_BOX_15M',
  name: 'Afternoon Tight-Box Breakout (15m)',
  style: 'INTRADAY',
  timeframe: '15m',
  description: 'Tight (<=1 ATR, 6–8 bar) lunch box holding VWAP side breaking out 13:15–14:15 IST with the day (beyond the opening range, outer 40% of the day range) on >=1.4x RVOL.',
  defaults: DEFAULT_AFTERNOON_BOX as unknown as StrategyDefinition['defaults'],
  bounds: {
    boxBars: { min: 6, max: 8, step: 1 },
    maxBoxAtr: { min: 0.5, max: 1.5, step: 0.25 },
    minRvol: { min: 1.1, max: 2.5, step: 0.1 },
    stopBufferAtr: { min: 0.1, max: 0.5, step: 0.05 },
    minStopAtr: { min: 0.5, max: 1.5, step: 0.25 },
    maxStopAtr: { min: 1.5, max: 3.5, step: 0.25 },
    targetRR: { min: 1.4, max: 3.0, step: 0.2 },
    minConfidence: { min: 50, max: 90, step: 5 },
  },
  create(params) {
    return tagged('AFTERNOON_BOX_15M', new AfternoonBoxProfile(
      clampParams(AFTERNOON_BOX_15M, params) as unknown as AfternoonBoxParams,
    ));
  },
};

// ───────────────────── 5. VWAP ± 2SD Institutional Mean Reversion (15m) ─────────────────────

export interface VwapSdReversionParams {
  readonly atrPeriod: number;
  readonly maxAdx: number;
  readonly rsiOversold: number;
  readonly rsiOverbought: number;
  readonly minRewardRisk: number;
  readonly stopBufferAtr: number;
  readonly minStopAtr: number;
  readonly maxStopAtr: number;
  readonly minConfidence: number;
}

export const DEFAULT_VWAP_SD_REVERSION: VwapSdReversionParams = {
  atrPeriod: 14,
  maxAdx: 24,
  rsiOversold: 15,
  rsiOverbought: 85,
  minRewardRisk: 1.5,
  stopBufferAtr: 0.2,
  minStopAtr: 0.6,
  maxStopAtr: 2.5,
  minConfidence: 60,
};

/**
 * Institutional counter-trend mean reversion on 15m bars: fades extremes beyond
 * Session VWAP ± 2σ during balanced low-ADX days with RSI(3) < 15 / > 85 and a
 * reversal reclaim bar targeting Session VWAP.
 */
export class VwapSdReversionProfile implements StrategyProfile {
  readonly style: TradingStyle = 'INTRADAY';
  readonly name = 'VWAP ± 2SD Mean Reversion (15m)';
  readonly warmupBars: number;
  private readonly p: VwapSdReversionParams;

  constructor(params: VwapSdReversionParams = DEFAULT_VWAP_SD_REVERSION) {
    this.p = params;
    this.warmupBars = Math.max(params.atrPeriod * 2, 28) + 2;
  }

  evaluate(ctx: StrategyContext): Signal | null {
    const frame = intradayFrame(ctx, this.warmupBars);
    if (!frame) return null;
    const { candles, session, last } = frame;
    const n = session.length;
    if (n < 5) return null;
    const p = this.p;

    const adxNow = adx(candles, 14).adx[candles.length - 3] ?? null;
    if (adxNow !== null && adxNow >= p.maxAdx) return null;

    const bands = sessionVwapBands(session);
    const vwNow = bands.vwap[n - 1]!;
    const u2Now = bands.upper2[n - 1]!;
    const l2Now = bands.lower2[n - 1]!;
    const u2Prev = bands.upper2[n - 2]!;
    const l2Prev = bands.lower2[n - 2]!;
    const prev = session[n - 2]!;

    const r3 = rsi(closes(candles), 3);
    const rNow = r3[r3.length - 1];
    const rPrev = r3[r3.length - 2];
    if (rNow == null || rPrev == null) return null;

    let side: Side;
    // The reclaim must close back INSIDE the ±2σ band: a bar still closing beyond it is the trend, not the fade.
    if ((last.low <= l2Now || prev.low <= l2Prev) && Math.min(rNow, rPrev) <= p.rsiOversold && last.close > last.open && last.close > prev.low && last.close > l2Now) {
      side = 'BUY';
    } else if ((last.high >= u2Now || prev.high >= u2Prev) && Math.max(rNow, rPrev) >= p.rsiOverbought && last.close < last.open && last.close < prev.high && last.close < u2Now) {
      side = 'SELL';
    } else return null;
    const long = side === 'BUY';
    const dir = long ? 1 : -1;

    const atrNow = latest(atr(candles, p.atrPeriod));
    if (atrNow === null || atrNow <= 0) return null;
    const price = last.close;
    const reward = (vwNow - price) * dir;
    if (reward <= 0) return null;

    const extreme = long ? Math.min(last.low, prev.low) : Math.max(last.high, prev.high);
    const stopDistance = structuralStop((price - extreme) * dir + p.stopBufferAtr * atrNow, atrNow, p.minStopAtr, p.maxStopAtr);
    if (stopDistance === null) return null;
    if (reward / stopDistance < p.minRewardRisk) return null;

    const avgVol = avgVolume(candles, candles.length - 1, 20);
    const climaxVol = avgVol ? Math.max(last.volume, prev.volume) / avgVol : 1;

    const checks: Confluence[] = [
      { name: 'balancedRegime', passed: adxNow === null || adxNow <= p.maxAdx - 4, weight: 2, detail: `ADX ${fmt(adxNow, 1)} balanced day` },
      { name: 'climaxVolume', passed: climaxVol >= 1.3, weight: 2, detail: `Exhaustion volume ${fmt(climaxVol, 2)}x` },
      { name: 'rejectionWick', passed: rejectionWick(last, side) >= 0.25 || rejectionWick(prev, side) >= 0.25, weight: 2, detail: 'Rejection wick past VWAP ± 2SD' },
      { name: 'closeStrong', passed: closeLocation(last, side) >= 0.6, weight: 2, detail: 'Reclaim bar closed strong' },
      { name: 'goodRR', passed: reward / stopDistance >= 1.5, weight: 2, detail: `R:R ${(reward / stopDistance).toFixed(2)} back to VWAP` },
    ];
    const confidence = scoreConfluence(checks);
    if (confidence < p.minConfidence) return null;

    const geometry = riskGeometry(side, price, stopDistance, reward);
    if (!geometry) return null;

    return buildSignal({
      ctx, style: this.style, side, geometry, atr: atrNow, confidence, checks,
      indicators: { atr: atrNow, vwap: vwNow, upper2Sd: u2Now, lower2Sd: l2Now, rsi3: long ? Math.min(rNow, rPrev) : Math.max(rNow, rPrev), adx: adxNow ?? 0, triggerPrice: long ? l2Now : u2Now },
    });
  }
}

export const VWAP_SD_REVERSION_15M: StrategyDefinition = {
  id: 'VWAP_SD_REVERSION_15M',
  name: 'VWAP ± 2SD Mean Reversion (15m)',
  style: 'INTRADAY',
  timeframe: '15m',
  description: 'Balanced-day counter-trend fade of Session VWAP ± 2SD extremes with RSI(3) < 15 / > 85 and climax rejection targeting Session VWAP.',
  counterTrend: true,
  defaults: DEFAULT_VWAP_SD_REVERSION as unknown as StrategyDefinition['defaults'],
  bounds: {
    maxAdx: { min: 15, max: 30, step: 1 },
    rsiOversold: { min: 5, max: 25, step: 2 },
    rsiOverbought: { min: 75, max: 95, step: 2 },
    minRewardRisk: { min: 1.2, max: 2.5, step: 0.1 },
    stopBufferAtr: { min: 0.1, max: 0.6, step: 0.1 },
    minStopAtr: { min: 0.4, max: 1.5, step: 0.1 },
    maxStopAtr: { min: 1.5, max: 3.5, step: 0.25 },
    minConfidence: { min: 50, max: 90, step: 5 },
  },
  create(params) {
    return tagged('VWAP_SD_REVERSION_15M', new VwapSdReversionProfile(
      clampParams(VWAP_SD_REVERSION_15M, params) as unknown as VwapSdReversionParams,
    ));
  },
};
