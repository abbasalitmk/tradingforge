import type { Signal, Side, TradingStyle } from '@tradeforger/core';
import { closes, latest, ema, atr, adx, rsi, relativeVolume, openingRange, orbState } from '@tradeforger/indicators';
import {
  type StrategyProfile, type StrategyContext, type Confluence, scoreConfluence,
} from '../profile.ts';
import { type StrategyDefinition, tagged, clampParams } from '../definition.ts';
import {
  intradayFrame, sessionVwap, structuralStop, riskGeometry, buildSignal, closeLocation, fmt,
} from './common.ts';

/*
 * Institutional NSE F&O / Options-native strategies.
 *
 * Each reads live option-chain positioning + rolling intraday 15m deltas
 * (`ctx.options`) alongside price/VWAP structure on the underlying future or
 * equity, so it only fires on F&O underlyings with fresh chain telemetry.
 */

// ───────────────────── 1. Gamma Wall Short-Covering Breakout (5m) ─────────────────────

export interface GammaWallBreakoutParams {
  readonly atrPeriod: number;
  readonly maxChainAgeMin: number;
  readonly minRelativeVolume: number;
  readonly stopBufferAtr: number;
  readonly minStopAtr: number;
  readonly maxStopAtr: number;
  readonly targetRR: number;
  readonly minConfidence: number;
}

export const DEFAULT_GAMMA_WALL_BREAKOUT: GammaWallBreakoutParams = {
  atrPeriod: 14,
  maxChainAgeMin: 5,
  minRelativeVolume: 1.3,
  stopBufferAtr: 0.25,
  minStopAtr: 0.6,
  maxStopAtr: 2.5,
  targetRR: 2.0,
  minConfidence: 60,
};

/**
 * Highest-payoff NSE long-option breakout: price breaks cleanly through the
 * dominant call OI wall (for CE) or put OI wall (for PE) WHILE writers are
 * actively unwinding (`ΔOI_15m < 0` or `oiChange < 0`), forcing gamma/short
 * covering acceleration.
 */
export class GammaWallBreakoutProfile implements StrategyProfile {
  readonly style: TradingStyle = 'INTRADAY';
  readonly name = 'Gamma Wall Short-Covering Breakout (F&O)';
  readonly warmupBars: number;
  private readonly p: GammaWallBreakoutParams;

  constructor(params: GammaWallBreakoutParams = DEFAULT_GAMMA_WALL_BREAKOUT) {
    this.p = params;
    this.warmupBars = Math.max(params.atrPeriod, 20) + 5;
  }

  evaluate(ctx: StrategyContext): Signal | null {
    const oi = ctx.options;
    if (!oi || !(oi.spot > 0)) return null;
    const frame = intradayFrame(ctx, this.warmupBars);
    if (!frame) return null;
    if (ctx.clock.ms() - oi.at > this.p.maxChainAgeMin * 60_000) return null;

    const { candles, session, last } = frame;
    if (session.length < 2) return null;
    const p = this.p;
    const prev = session[session.length - 2]!;
    const atrNow = latest(atr(candles, p.atrPeriod));
    if (atrNow === null || atrNow <= 0) return null;

    // Strikes are in spot terms; the bars may be the near future's. The basis
    // must be measured at one instant (the desk supplies it): deriving it as
    // `last.close - oi.spot` makes `price > callWall + basis` collapse to
    // `oi.spot > callWall`, which the chain never reports — it always picks the
    // call wall strictly ABOVE spot — so the breakout could never fire.
    const basis = oi.basis;
    if (basis === undefined || !Number.isFinite(basis)) return null;
    const price = last.close;

    // A break re-picks the wall beyond the new spot, so the strike just crossed
    // is either the current wall (chain fetched before the break) or the
    // previous snapshot's wall (fetched after it).
    type Candidate = { strike: number; unwinding: number | undefined };
    const crossed = (cands: readonly Candidate[], up: boolean): Candidate | null => {
      for (const c of cands) {
        const level = c.strike + basis;
        if (up ? price > level && prev.close <= level : price < level && prev.close >= level) return c;
      }
      return null;
    };
    const callCands: Candidate[] = [{ strike: oi.callWall, unwinding: oi.callWallDeltaOi15m ?? oi.callWallOiChange }];
    if (oi.prevCallWall !== undefined && oi.prevCallWall !== oi.callWall) {
      callCands.push({ strike: oi.prevCallWall, unwinding: oi.prevCallWallDeltaOi15m });
    }
    const putCands: Candidate[] = [{ strike: oi.putWall, unwinding: oi.putWallDeltaOi15m ?? oi.putWallOiChange }];
    if (oi.prevPutWall !== undefined && oi.prevPutWall !== oi.putWall) {
      putCands.push({ strike: oi.prevPutWall, unwinding: oi.prevPutWallDeltaOi15m });
    }

    let side: Side;
    let hit: Candidate | null;
    if ((hit = crossed(callCands, true))) side = 'BUY';
    else if ((hit = crossed(putCands, false))) side = 'SELL';
    else return null;
    // OI flow at the strike that was actually broken; unknown flow is no confirmation.
    if (hit.unwinding === undefined) return null;
    const strike = hit.strike;
    const wall = strike + basis;
    const unwindingOi = hit.unwinding;

    // Must see genuine writer unwinding (short covering), never breakout into heavy fresh writing.
    if (unwindingOi >= 0) return null;
    const long = side === 'BUY';
    const dir = long ? 1 : -1;

    const vwNow = sessionVwap(session)[session.length - 1]!;
    if ((price - vwNow) * dir <= 0) return null;
    if ((last.close - last.open) * dir <= 0) return null;

    const rvol = latest(relativeVolume(candles, 20));
    if (rvol === null || rvol < p.minRelativeVolume) return null;
    const rsiNow = latest(rsi(closes(candles), 14));
    if (rsiNow !== null && (long ? rsiNow >= 78 : rsiNow <= 22)) return null;

    const checks: Confluence[] = [
      {
        name: 'unwinding',
        passed: unwindingOi < 0,
        weight: 3,
        detail: `${long ? 'Call' : 'Put'} wall ${strike} unwinding (${fmt(unwindingOi, 0)} OI)`,
      },
      {
        name: 'shortCoveringBuildup',
        passed: long
          ? oi.callBuildup === 'SHORT_COVERING' || (oi.nearPcrDelta15m ?? 0) > 0
          : oi.putBuildup === 'SHORT_COVERING' || (oi.nearPcrDelta15m ?? 0) < 0,
        weight: 2,
        detail: `Chain flow confirms ${long ? 'call' : 'put'} short covering`,
      },
      {
        name: 'volumeSurge',
        passed: rvol >= p.minRelativeVolume * 1.2,
        weight: 2,
        detail: `RVOL ${fmt(rvol, 2)}x on wall breakout`,
      },
      {
        name: 'closeStrong',
        passed: closeLocation(last, side) >= 0.65,
        weight: 2,
        detail: 'Decisive breakout close beyond OI wall',
      },
      {
        name: 'straddleExpanding',
        passed: (oi.straddleDeltaPct15m ?? 0) > 0,
        weight: 1,
        detail: 'ATM straddle expanding (directional volatility)',
      },
    ];
    const confidence = scoreConfluence(checks);
    if (confidence < p.minConfidence) return null;

    const structural = (price - wall) * dir + p.stopBufferAtr * atrNow;
    const stopDistance = structuralStop(structural, atrNow, p.minStopAtr, p.maxStopAtr);
    if (stopDistance === null) return null;
    const geometry = riskGeometry(side, price, stopDistance, stopDistance * p.targetRR);
    if (!geometry) return null;

    return buildSignal({
      ctx, style: this.style, side, geometry, atr: atrNow, confidence, checks,
      indicators: {
        atr: atrNow, callWall: oi.callWall, putWall: oi.putWall, wallStrike: strike, basis, triggerPrice: wall,
        unwindingOi, rvol, vwap: vwNow, rsi: rsiNow ?? 0, spot: oi.spot,
      },
    });
  }
}

export const GAMMA_WALL_BREAKOUT_FNO: StrategyDefinition = {
  id: 'GAMMA_WALL_BREAKOUT_FNO',
  name: 'Gamma Wall Short-Covering Breakout (F&O)',
  style: 'INTRADAY',
  timeframe: '5m',
  description: 'F&O breakout beyond the dominant call/put OI wall confirmed by writer unwinding (ΔOI < 0), session VWAP alignment, and >=1.3x RVOL.',
  fnoOnly: true,
  defaults: DEFAULT_GAMMA_WALL_BREAKOUT as unknown as StrategyDefinition['defaults'],
  bounds: {
    maxChainAgeMin: { min: 1, max: 15, step: 1 },
    minRelativeVolume: { min: 1.0, max: 2.5, step: 0.1 },
    stopBufferAtr: { min: 0.1, max: 1.0, step: 0.1 },
    minStopAtr: { min: 0.3, max: 1.5, step: 0.1 },
    maxStopAtr: { min: 1.5, max: 4.0, step: 0.25 },
    targetRR: { min: 1.5, max: 3.5, step: 0.25 },
    minConfidence: { min: 50, max: 90, step: 5 },
  },
  create(params) {
    return tagged('GAMMA_WALL_BREAKOUT_FNO', new GammaWallBreakoutProfile(
      clampParams(GAMMA_WALL_BREAKOUT_FNO, params) as unknown as GammaWallBreakoutParams,
    ));
  },
};

// ───────────────────── 2. VWAP + Intraday ΔPCR Trend (15m) ─────────────────────

export interface VwapOiTrendParams {
  readonly atrPeriod: number;
  readonly maxChainAgeMin: number;
  readonly minAdx: number;
  readonly minPcrDelta: number;
  /** A pullback bar within this many ATRs of VWAP / EMA9 counts as touching it. */
  readonly touchAtr: number;
  /** The touch must be among the last this-many bars before the trigger. */
  readonly touchBars: number;
  readonly stopBufferAtr: number;
  /** Refuse a trigger closing more than this many ATRs beyond the touched VWAP / EMA9. */
  readonly maxStretchAtr: number;
  readonly minStopAtr: number;
  readonly maxStopAtr: number;
  readonly targetRR: number;
  /** Target ceiling in 15-minute ATRs: what the move can cover inside the option time stop. */
  readonly maxTargetAtr: number;
  readonly minRewardRisk: number;
  readonly minConfidence: number;
}

export const DEFAULT_VWAP_OI_TREND: VwapOiTrendParams = {
  atrPeriod: 14,
  maxChainAgeMin: 5,
  minAdx: 21,
  minPcrDelta: 0.03,
  touchAtr: 0.1,
  touchBars: 3,
  stopBufferAtr: 0.2,
  maxStretchAtr: 0.6,
  minStopAtr: 0.5,
  maxStopAtr: 2.5,
  targetRR: 2.0,
  maxTargetAtr: 1.5,
  minRewardRisk: 1.5,
  minConfidence: 75,
};

/**
 * Trend-continuation F&O strategy on 15m bars: underlying holds VWAP + EMA9/21
 * with active ADX trend while intraday near-ATM writers accelerate on the
 * supporting side (ΔPCR > +0.03 or put SHORT_BUILDUP for CE; mirror for PE).
 *
 * Entry is a pullback, never a chase: one of the 1–3 bars before the trigger
 * must have dipped to VWAP or EMA9, and only the FIRST bar to clear the prior
 * bar's extreme after that touch triggers. Stop just beyond the pullback's
 * extreme; target capped at ~1.5 × 15-min ATR so an option bought on it can
 * get there inside its 45–75 minute time stop.
 */
export class VwapOiTrendProfile implements StrategyProfile {
  readonly style: TradingStyle = 'INTRADAY';
  readonly name = 'VWAP + Intraday ΔPCR Trend (F&O 15m)';
  readonly warmupBars: number;
  private readonly p: VwapOiTrendParams;

  constructor(params: VwapOiTrendParams = DEFAULT_VWAP_OI_TREND) {
    this.p = params;
    this.warmupBars = Math.max(params.atrPeriod * 2, 28) + 2;
  }

  evaluate(ctx: StrategyContext): Signal | null {
    const oi = ctx.options;
    if (!oi || !(oi.spot > 0)) return null;
    const frame = intradayFrame(ctx, this.warmupBars);
    if (!frame) return null;
    if (ctx.clock.ms() - oi.at > this.p.maxChainAgeMin * 60_000) return null;

    const { candles, session, last } = frame;
    if (session.length < 2) return null;
    const p = this.p;
    const c = closes(candles);
    const atrNow = latest(atr(candles, p.atrPeriod));
    const adxNow = latest(adx(candles, 14).adx);
    const e9 = latest(ema(c, 9));
    const e21 = latest(ema(c, 21));
    const rsiNow = latest(rsi(c, 14));
    if (atrNow === null || atrNow <= 0 || adxNow === null || adxNow < p.minAdx || e9 === null || e21 === null) return null;

    const vw = sessionVwap(session);
    const vwNow = vw[vw.length - 1]!;
    const e9Series = ema(c, 9);
    const price = last.close;
    const n = candles.length;
    const sn = session.length;

    let side: Side;
    if (price > vwNow && e9 > e21 && last.close > last.open) side = 'BUY';
    else if (price < vwNow && e9 < e21 && last.close < last.open) side = 'SELL';
    else return null;
    const long = side === 'BUY';
    const dir = long ? 1 : -1;

    if (rsiNow !== null && (long ? rsiNow >= 74 : rsiNow <= 26)) return null;
    const rvol = latest(relativeVolume(candles, 20));
    if (rvol !== null && rvol < 1.05) return null;
    if (oi.straddleDeltaPct15m !== undefined && oi.straddleDeltaPct15m !== null && oi.straddleDeltaPct15m <= -2.0) {
      return null;
    }
    if (closeLocation(last, side) < 0.55) return null;

    // Require intraday OI flow confirmation: accelerating near-ATM PCR or writer buildup on our side.
    const pcrDelta = oi.nearPcrDelta15m;
    const pcrFlowOk = pcrDelta !== undefined
      ? (long ? pcrDelta >= p.minPcrDelta : pcrDelta <= -p.minPcrDelta)
      : (long ? oi.putWallOiChange > 0 && oi.putWallOiChange > oi.callWallOiChange : oi.callWallOiChange > 0 && oi.callWallOiChange > oi.putWallOiChange);
    const buildupOk = long
      ? oi.putBuildup === 'SHORT_BUILDUP' || (oi.biasScore ?? 0) >= 20
      : oi.callBuildup === 'SHORT_BUILDUP' || (oi.biasScore ?? 0) <= -20;
    if (!pcrFlowOk && !buildupOk) return null;

    // The pullback: the most recent of the prior 1–3 session bars that dipped
    // to VWAP or EMA9 (low ≤ zone + 0.1 ATR; mirrored for shorts).
    let touchSi = -1;
    let touchedZone: 'vwap' | 'ema9' = 'vwap';
    for (let k = 1; k <= p.touchBars && sn - 1 - k >= 0; k++) {
      const si = sn - 1 - k;
      const b = session[si]!;
      const vwB = vw[si]!;
      const e9B = e9Series[n - 1 - k];
      const touches = (zone: number): boolean => (long ? b.low <= zone + p.touchAtr * atrNow : b.high >= zone - p.touchAtr * atrNow);
      if (touches(vwB)) { touchSi = si; touchedZone = 'vwap'; break; }
      if (e9B != null && touches(e9B)) { touchSi = si; touchedZone = 'ema9'; break; }
    }
    if (touchSi < 0) return null;

    // Trigger: the first close beyond the prior bar's extreme since the touch.
    const prev = session[sn - 2]!;
    if (long ? last.close <= prev.high : last.close >= prev.low) return null;
    for (let j = touchSi + 1; j < sn - 1; j++) {
      const a = session[j - 1]!;
      const b = session[j]!;
      if (long ? b.close > a.high : b.close < a.low) return null;
    }

    // No chasing: the trigger closes within 0.6 ATR of the value it bounced off.
    const zoneNow = touchedZone === 'vwap' ? vwNow : e9;
    if ((price - zoneNow) * dir > p.maxStretchAtr * atrNow) return null;

    const checks: Confluence[] = [
      { name: 'pcrAccel', passed: pcrFlowOk, weight: 3, detail: `Near-ATM ΔPCR ${fmt(pcrDelta ?? 0, 3)} confirming ${long ? 'put' : 'call'} writing` },
      { name: 'buildup', passed: buildupOk, weight: 2, detail: `Option chain bias ${oi.biasScore ?? 0} supports ${side}` },
      { name: 'adxStrong', passed: adxNow >= p.minAdx + 5, weight: 2, detail: `ADX ${fmt(adxNow, 1)} trending` },
      { name: 'closeStrong', passed: closeLocation(last, side) >= 0.6, weight: 2, detail: `Pullback to ${touchedZone === 'vwap' ? 'VWAP' : 'EMA9'} resumed with a strong close` },
      { name: 'wallRoom', passed: long ? oi.callWall > oi.spot * 1.003 : oi.putWall < oi.spot * 0.997, weight: 1, detail: 'Clear room to opposing OI wall' },
    ];
    const confidence = scoreConfluence(checks);
    if (confidence < p.minConfidence) return null;

    // Stop beyond the pullback's extreme (touch bar through the trigger), never VWAP.
    const pullBars = session.slice(touchSi);
    const extreme = long ? Math.min(...pullBars.map((b) => b.low)) : Math.max(...pullBars.map((b) => b.high));
    const stopDistance = structuralStop((price - extreme) * dir + p.stopBufferAtr * atrNow, atrNow, p.minStopAtr, p.maxStopAtr);
    if (stopDistance === null) return null;
    const targetDistance = Math.min(stopDistance * p.targetRR, p.maxTargetAtr * atrNow);
    if (targetDistance < stopDistance * p.minRewardRisk) return null;
    const geometry = riskGeometry(side, price, stopDistance, targetDistance);
    if (!geometry) return null;

    return buildSignal({
      ctx, style: this.style, side, geometry, atr: atrNow, confidence, checks,
      indicators: {
        atr: atrNow, adx: adxNow, vwap: vwNow, ema9: e9, ema21: e21, rsi: rsiNow ?? 0,
        nearPcr: oi.nearPcrOi ?? 0, nearPcrDelta15m: pcrDelta ?? 0,
        pullbackExtreme: extreme, triggerPrice: long ? prev.high : prev.low, spot: oi.spot,
      },
    });
  }
}

export const VWAP_OI_TREND_FNO: StrategyDefinition = {
  id: 'VWAP_OI_TREND_FNO',
  name: 'VWAP + Intraday ΔPCR Trend (F&O 15m)',
  style: 'INTRADAY',
  timeframe: '15m',
  description: '15-min F&O trend continuation: first trigger after a 1–3 bar pullback to VWAP/EMA9, confirmed by accelerating intraday near-ATM writer OI (ΔPCR) and ADX >= 21; stop beyond the pullback, target within 1.5x 15-min ATR.',
  fnoOnly: true,
  defaults: DEFAULT_VWAP_OI_TREND as unknown as StrategyDefinition['defaults'],
  bounds: {
    maxChainAgeMin: { min: 1, max: 15, step: 1 },
    minAdx: { min: 15, max: 35, step: 2 },
    minPcrDelta: { min: 0.01, max: 0.15, step: 0.01 },
    touchAtr: { min: 0, max: 0.5, step: 0.05 },
    touchBars: { min: 1, max: 3, step: 1 },
    stopBufferAtr: { min: 0.1, max: 0.5, step: 0.05 },
    maxStretchAtr: { min: 0.3, max: 1.2, step: 0.1 },
    minStopAtr: { min: 0.5, max: 1.5, step: 0.25 },
    maxStopAtr: { min: 1.5, max: 3.5, step: 0.25 },
    targetRR: { min: 1.5, max: 3.5, step: 0.25 },
    maxTargetAtr: { min: 1.0, max: 3.0, step: 0.25 },
    minRewardRisk: { min: 1.2, max: 2.5, step: 0.1 },
    minConfidence: { min: 50, max: 90, step: 5 },
  },
  create(params) {
    return tagged('VWAP_OI_TREND_FNO', new VwapOiTrendProfile(
      clampParams(VWAP_OI_TREND_FNO, params) as unknown as VwapOiTrendParams,
    ));
  },
};

// ───────────────────── 3. ORB + ATM Straddle Expansion (15m) ─────────────────────

export interface OrbStraddleParams {
  readonly orbMinutes: number;
  readonly atrPeriod: number;
  readonly maxChainAgeMin: number;
  readonly minStraddleExpansionPct: number;
  readonly minRelativeVolume: number;
  /** Opening range taller than this many 15-min ATRs has already spent the move. */
  readonly maxOrbAtr: number;
  /** An opening-range break is a morning trade: on 15m bars 8 bars = until ~11:15 IST. */
  readonly maxSessionBars: number;
  readonly minStopAtr: number;
  readonly maxStopAtr: number;
  readonly targetRR: number;
  readonly minConfidence: number;
}

export const DEFAULT_ORB_STRADDLE: OrbStraddleParams = {
  orbMinutes: 30,
  atrPeriod: 14,
  maxChainAgeMin: 5,
  minStraddleExpansionPct: 1.0,
  minRelativeVolume: 1.3,
  maxOrbAtr: 2.5,
  maxSessionBars: 8,
  minStopAtr: 0.75,
  maxStopAtr: 2.5,
  targetRR: 2.0,
  minConfidence: 60,
};

/**
 * Index/F&O Opening Range Breakout gated by ATM Straddle Expansion:
 * when the ATM straddle premium is shrinking, option sellers are pinning the
 * market and long options suffer theta crush; when the straddle expands during
 * an ORB breakout, directional volatility is genuinely breaking free.
 */
export class OrbStraddleProfile implements StrategyProfile {
  readonly style: TradingStyle = 'INTRADAY';
  readonly name = 'ORB + Straddle Expansion (F&O 15m)';
  readonly warmupBars: number;
  private readonly p: OrbStraddleParams;

  constructor(params: OrbStraddleParams = DEFAULT_ORB_STRADDLE) {
    this.p = params;
    this.warmupBars = Math.max(params.atrPeriod, 20) + 5;
  }

  evaluate(ctx: StrategyContext): Signal | null {
    const oi = ctx.options;
    if (!oi || !(oi.spot > 0)) return null;
    const frame = intradayFrame(ctx, this.warmupBars);
    if (!frame) return null;
    if (ctx.clock.ms() - oi.at > this.p.maxChainAgeMin * 60_000) return null;

    const { candles, session, last } = frame;
    if (session.length < 3) return null;
    const p = this.p;
    if (session.length > p.maxSessionBars) return null;
    const range = openingRange(candles, p.orbMinutes);
    if (!range || !range.complete) return null;

    const price = last.close;
    const state = orbState(range, price);
    if (state === 'INSIDE') return null;
    const side: Side = state === 'ABOVE' ? 'BUY' : 'SELL';
    const long = side === 'BUY';
    const dir = long ? 1 : -1;

    // First breakout bar only: prior bar must still have closed inside or on the opening range.
    const prev = session[session.length - 2]!;
    if (orbState(range, prev.close) === state) return null;

    // Require ATM straddle expansion (directional volatility expansion, avoiding theta-crush range days).
    if (oi.straddleDeltaPct15m === undefined || oi.straddleDeltaPct15m === null) return null;
    if (oi.straddleDeltaPct15m < p.minStraddleExpansionPct) return null;

    const atrNow = latest(atr(candles, p.atrPeriod));
    if (atrNow === null || atrNow <= 0) return null;
    if (range.high - range.low > p.maxOrbAtr * atrNow) return null;
    const rvol = latest(relativeVolume(candles, 20));
    if (rvol === null || rvol < p.minRelativeVolume) return null;
    const vwNow = sessionVwap(session)[session.length - 1]!;
    if ((price - vwNow) * dir <= 0) return null;
    if ((last.close - last.open) * dir <= 0) return null;

    const level = long ? range.high : range.low;
    const checks: Confluence[] = [
      {
        name: 'straddleExpansion',
        passed: oi.straddleDeltaPct15m >= p.minStraddleExpansionPct * 1.5,
        weight: 3,
        detail: `ATM straddle expanding +${fmt(oi.straddleDeltaPct15m, 1)}% (volatility breakout)`,
      },
      {
        name: 'volumeSurge',
        passed: rvol >= p.minRelativeVolume * 1.2,
        weight: 2,
        detail: `RVOL ${fmt(rvol, 2)}x on ORB break`,
      },
      {
        name: 'closeStrong',
        passed: closeLocation(last, side) >= 0.6,
        weight: 2,
        detail: `Decisive close beyond OR${long ? 'H' : 'L'} ₹${level.toFixed(2)}`,
      },
      {
        name: 'chainBias',
        passed: long ? (oi.biasScore ?? 0) >= 0 : (oi.biasScore ?? 0) <= 0,
        weight: 2,
        detail: `Chain bias (${oi.biasScore ?? 0}) does not fight breakout`,
      },
      {
        name: 'compactOrb',
        passed: range.high - range.low <= 0.6 * p.maxOrbAtr * atrNow,
        weight: 1,
        detail: 'Compact opening range with expansion room',
      },
    ];
    const confidence = scoreConfluence(checks);
    if (confidence < p.minConfidence) return null;

    const stopRef = long ? Math.max(range.low, (range.high + range.low) / 2) : Math.min(range.high, (range.high + range.low) / 2);
    const structural = (price - stopRef) * dir + 0.15 * atrNow;
    const stopDistance = structuralStop(structural, atrNow, p.minStopAtr, p.maxStopAtr);
    if (stopDistance === null) return null;
    const geometry = riskGeometry(side, price, stopDistance, stopDistance * p.targetRR);
    if (!geometry) return null;

    return buildSignal({
      ctx, style: this.style, side, geometry, atr: atrNow, confidence, checks,
      indicators: {
        atr: atrNow, orbHigh: range.high, orbLow: range.low, triggerPrice: level,
        straddleDeltaPct15m: oi.straddleDeltaPct15m, straddle: oi.straddle ?? 0,
        rvol, vwap: vwNow, spot: oi.spot,
      },
    });
  }
}

export const ORB_STRADDLE_OPT_FNO: StrategyDefinition = {
  id: 'ORB_STRADDLE_OPT_FNO',
  name: 'ORB + Straddle Expansion (F&O 15m)',
  style: 'INTRADAY',
  timeframe: '15m',
  description: '15-min Opening Range Breakout (until ~11:15 IST, range <= 2.5x 15-min ATR) on F&O underlyings gated by ATM straddle expansion (>+1%) so long options enter volatility expansion rather than theta crush.',
  fnoOnly: true,
  defaults: DEFAULT_ORB_STRADDLE as unknown as StrategyDefinition['defaults'],
  bounds: {
    orbMinutes: { min: 15, max: 45, step: 15 },
    maxChainAgeMin: { min: 1, max: 15, step: 1 },
    minStraddleExpansionPct: { min: 0.5, max: 5.0, step: 0.5 },
    minRelativeVolume: { min: 1.0, max: 2.5, step: 0.1 },
    maxOrbAtr: { min: 1.5, max: 4.0, step: 0.25 },
    maxSessionBars: { min: 4, max: 12, step: 1 },
    minStopAtr: { min: 0.5, max: 1.5, step: 0.25 },
    maxStopAtr: { min: 1.5, max: 3.5, step: 0.25 },
    targetRR: { min: 1.5, max: 3.5, step: 0.25 },
    minConfidence: { min: 50, max: 90, step: 5 },
  },
  create(params) {
    return tagged('ORB_STRADDLE_OPT_FNO', new OrbStraddleProfile(
      clampParams(ORB_STRADDLE_OPT_FNO, params) as unknown as OrbStraddleParams,
    ));
  },
};
