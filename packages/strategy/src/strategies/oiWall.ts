import type { Signal, Side, TradingStyle } from '@tradeforger/core';
import { latest, atr, adx } from '@tradeforger/indicators';
import {
  type StrategyProfile, type StrategyContext, type Confluence, scoreConfluence,
} from '../profile.ts';
import { type StrategyDefinition, tagged, clampParams } from '../definition.ts';
import { intradayFrame, structuralStop, riskGeometry, buildSignal, rejectionWick, closeLocation, fmt } from './common.ts';

export interface OiWallParams {
  readonly atrPeriod: number;
  /** A probe within this many ATRs of the wall counts as testing it. */
  readonly touchAtr: number;
  /** Bars back the test may have happened. */
  readonly touchBars: number;
  /** A chain older than this says nothing about the wall now. */
  readonly maxChainAgeMin: number;
  readonly stopBufferAtr: number;
  readonly minStopAtr: number;
  readonly maxStopAtr: number;
  readonly targetRR: number;
  /** The opposite wall must leave at least this much room, in R, or there is no trade between the walls. */
  readonly minRoomR: number;
  readonly minConfidence: number;
}

export const DEFAULT_OI_WALL: OiWallParams = {
  atrPeriod: 14,
  touchAtr: 0.3,
  touchBars: 3,
  maxChainAgeMin: 5,
  stopBufferAtr: 0.2,
  minStopAtr: 0.5,
  maxStopAtr: 2.5,
  targetRR: 2,
  minRoomR: 1.5,
  minConfidence: 70,
};

/**
 * Option-chain OI wall reversal, for F&O underlyings. The strike with the
 * most put OI below the money is where writers will defend; the most call OI
 * above is where they cap. A test of the wall that closes back off it, while
 * writers are still ADDING OI at that strike, is a bounce (or rejection) the
 * positioning supports. Stop beyond the wall. Needs a live chain, so it never
 * fires in a backtest or on a stock without one.
 */
export class OiWallProfile implements StrategyProfile {
  readonly style: TradingStyle = 'INTRADAY';
  readonly name = 'Option Chain OI Wall Reversal';
  readonly warmupBars: number;
  private readonly p: OiWallParams;

  constructor(params: OiWallParams = DEFAULT_OI_WALL) {
    this.p = params;
    this.warmupBars = params.atrPeriod + params.touchBars + 2;
  }

  evaluate(ctx: StrategyContext): Signal | null {
    const oi = ctx.options;
    if (!oi || !(oi.spot > 0)) return null;
    const frame = intradayFrame(ctx, this.warmupBars);
    if (!frame) return null;
    if (ctx.clock.ms() - oi.at > this.p.maxChainAgeMin * 60_000) return null;
    const { candles, last } = frame;
    const p = this.p;
    const atrNow = latest(atr(candles, p.atrPeriod));
    if (atrNow === null || atrNow <= 0) return null;

    // The bars may be the future's, the strikes are in spot terms. Prefer the
    // basis the desk measured at one instant; `last.close - oi.spot` mixes a
    // live price with a minutes-old spot.
    const basis = oi.basis ?? last.close - oi.spot;
    const support = oi.putWall + basis;
    const resistance = oi.callWall + basis;
    const recent = candles.slice(-p.touchBars);
    const low = Math.min(...recent.map((b) => b.low));
    const high = Math.max(...recent.map((b) => b.high));
    const price = last.close;

    let side: Side;
    let wall: number;
    let oiChange: number;
    let delta15m: number | undefined;
    // Allow true liquidity sweeps up to 0.6 ATR through the wall that close back on the defended side.
    if (low <= support + p.touchAtr * atrNow && low >= support - 0.6 * atrNow && price > support && last.close > last.open) {
      side = 'BUY'; wall = support; oiChange = oi.putWallOiChange; delta15m = oi.putWallDeltaOi15m;
    } else if (high >= resistance - p.touchAtr * atrNow && high <= resistance + 0.6 * atrNow && price < resistance && last.close < last.open) {
      side = 'SELL'; wall = resistance; oiChange = oi.callWallOiChange; delta15m = oi.callWallDeltaOi15m;
    } else return null;
    if (oiChange <= 0) return null;
    // If live 15-min intraday chain delta shows writers are UNWINDING at this wall, do not fade into a breakout!
    if (delta15m !== undefined && delta15m < 0) return null;
    const long = side === 'BUY';
    const dir = long ? 1 : -1;
    // Refuse fading an OI wall on strong directional trend days (ADX >= 28) or when chain bias leans against the fade.
    const adxNow = latest(adx(candles, 14).adx);
    if (adxNow !== null && adxNow >= 28) return null;
    if (oi.biasScore !== undefined && (long ? -oi.biasScore : oi.biasScore) >= 20) return null;
    const writerBuildup = long
      ? oi.putBuildup === undefined || oi.putBuildup === 'SHORT_BUILDUP'
      : oi.callBuildup === undefined || oi.callBuildup === 'SHORT_BUILDUP';
    if (!writerBuildup) return null;
    // Require concrete price-action rejection at the wall (wick or strong directional close).
    const hasWick = recent.some((b) => rejectionWick(b, side) >= 0.25);
    const hasStrongClose = closeLocation(last, side) >= 0.6;
    if (!hasWick && !hasStrongClose) return null;

    const extreme = long ? Math.min(low, wall) : Math.max(high, wall);
    const structural = (price - extreme) * dir + p.stopBufferAtr * atrNow;
    const stopDistance = structuralStop(structural, atrNow, p.minStopAtr, p.maxStopAtr);
    if (stopDistance === null) return null;
    const otherWall = long ? resistance : support;
    const room = (otherWall - price) * dir;
    // Never target through the opposite wall: writers defend it too. Too little
    // room between the walls is no trade; otherwise stop 10% short of the wall.
    if (room < stopDistance * p.minRoomR) return null;
    const targetDistance = Math.min(stopDistance * p.targetRR, room * 0.9);
    // Downstream refuses < 1.5R anyway; don't emit a signal that cannot pass.
    if (targetDistance < stopDistance * 1.5) return null;

    const checks: Confluence[] = [
      { name: 'intradayWriters', passed: delta15m === undefined ? oiChange > 0 : delta15m > 0, weight: 2, detail: `${long ? 'Put' : 'Call'} writers adding at wall ${long ? oi.putWall : oi.callWall} (+${fmt(delta15m ?? oiChange, 0)} OI)` },
      { name: 'writerBuildup', passed: writerBuildup, weight: 2, detail: `Option buildup confirms writer defence` },
      { name: 'rejectionWick', passed: hasWick, weight: 2, detail: 'Rejection wick at the wall' },
      { name: 'closeStrong', passed: hasStrongClose, weight: 2, detail: 'Closed near its extreme' },
      { name: 'room', passed: room * 0.9 >= stopDistance * p.targetRR, weight: 2, detail: `${long ? 'Call' : 'Put'} wall ${long ? oi.callWall : oi.putWall} beyond the target` },
    ];
    const confidence = scoreConfluence(checks);
    if (confidence < p.minConfidence) return null;

    const geometry = riskGeometry(side, price, stopDistance, targetDistance);
    if (!geometry) return null;

    return buildSignal({
      ctx, style: this.style, side, geometry, atr: atrNow, confidence, checks,
      indicators: {
        atr: atrNow, putWall: oi.putWall, callWall: oi.callWall, basis, oiChange,
        ...(delta15m !== undefined ? { deltaOi15m: delta15m } : {}),
        spot: oi.spot, triggerPrice: wall,
      },
    });
  }
}

export const OI_WALL_REVERSAL: StrategyDefinition = {
  id: 'OI_WALL_REVERSAL',
  name: 'Option Chain OI Wall Reversal (F&O)',
  style: 'INTRADAY',
  timeframe: '5m',
  description: 'Bounce off the peak put-OI strike (or rejection at the peak call-OI strike) while writers are still adding OI there, confirmed by a rejection wick or strong close; stop beyond the wall. Needs a live option chain.',
  counterTrend: true,
  fnoOnly: true,
  defaults: DEFAULT_OI_WALL as unknown as StrategyDefinition['defaults'],
  bounds: {
    touchAtr: { min: 0.1, max: 1, step: 0.1 },
    touchBars: { min: 1, max: 6, step: 1 },
    maxChainAgeMin: { min: 1, max: 15, step: 1 },
    stopBufferAtr: { min: 0, max: 1, step: 0.1 },
    minStopAtr: { min: 0.25, max: 1.5, step: 0.25 },
    maxStopAtr: { min: 1.5, max: 4, step: 0.25 },
    targetRR: { min: 1.5, max: 4, step: 0.25 },
    minRoomR: { min: 1.2, max: 3, step: 0.1 },
    minConfidence: { min: 40, max: 90, step: 5 },
  },
  create(params) {
    return tagged('OI_WALL_REVERSAL', new OiWallProfile(clampParams(OI_WALL_REVERSAL, params) as unknown as OiWallParams));
  },
};
