import type { Candle, Signal, TradingStyle, Clock } from '@tradeforger/core';

export interface StrategyContext {
  readonly instrumentKey: string;
  readonly symbol: string;
  /** Primary timeframe candles, oldest first. */
  readonly candles: readonly Candle[];
  /** Higher-timeframe candles for trend confirmation. */
  readonly higherTf: readonly Candle[];
  readonly clock: Clock;
  /** Option-chain positioning, for an F&O underlying whose chain is loaded. */
  readonly options?: OptionWalls | null;
  /** When true (PAPER mode), intraday strategies may signal across 09:15–15:05 IST rather than stopping at 14:45. */
  readonly marketHoursEntry?: boolean;
}

/**
 * Where option writers are positioned, from the underlying's chain. Strikes
 * are in spot terms; a strategy reading futures bars adds the basis.
 */
export interface OptionWalls {
  readonly spot: number;
  /** Strike above spot (or at/above ATM) with the most call OI — resistance. */
  readonly callWall: number;
  /** Strike below spot (or at/below ATM) with the most put OI — support. */
  readonly putWall: number;
  /** OI at the wall strike versus the previous session: positive = writers adding. */
  readonly callWallOiChange: number;
  readonly putWallOiChange: number;
  /** Rolling ~15-min intraday OI change at the call/put wall (negative = short covering / unwinding). */
  readonly callWallDeltaOi15m?: number;
  readonly putWallDeltaOi15m?: number;
  /**
   * Wall strikes of the ~15-min-earlier chain snapshot. The chain always
   * re-picks `callWall` strictly above (and `putWall` strictly below) the
   * CURRENT spot, so once price breaks a wall the strike it broke is only
   * known from the earlier snapshot.
   */
  readonly prevCallWall?: number;
  readonly prevPutWall?: number;
  /** Intraday OI change over the same window at `prevCallWall` / `prevPutWall`. */
  readonly prevCallWallDeltaOi15m?: number;
  readonly prevPutWallDeltaOi15m?: number;
  /**
   * Price of the instrument whose bars the strategy reads minus the
   * underlying's spot, both sampled at the same instant: 0 when the bars are
   * the cash/index underlying itself, the futures basis when they are the
   * near-month future. Absent when it could not be measured.
   */
  readonly basis?: number;
  /** Near-ATM PCR (±5 strikes) and its ~15-min intraday change. */
  readonly nearPcrOi?: number;
  readonly nearPcrDelta15m?: number;
  /** Current ATM straddle premium (CE + PE) and its ~15-min % change (>0 = volatility expansion). */
  readonly straddle?: number | null;
  readonly straddleDeltaPct15m?: number | null;
  readonly callBuildup?: string;
  readonly putBuildup?: string;
  readonly atmIv?: number | null;
  readonly biasScore?: number;
  /** When the chain was fetched, epoch ms. */
  readonly at: number;
}

/**
 * A trading profile.
 *
 * Profiles are pure: same candles in, same signal out. That is what makes the
 * replay harness a genuine regression suite — a strategy change that alters a
 * historical decision shows up as a diff, not as a vague feeling that
 * performance moved.
 */
export interface StrategyProfile {
  readonly style: TradingStyle;
  readonly name: string;
  /** Minimum bars required before the profile will emit anything. */
  readonly warmupBars: number;
  evaluate(ctx: StrategyContext): Signal | null;
}

export interface Confluence {
  readonly name: string;
  readonly passed: boolean;
  readonly weight: number;
  readonly detail: string;
}

/**
 * Score a set of weighted checks into a 0-100 confidence.
 *
 * Confidence is the fraction of achievable weight that actually fired, not a
 * hand-tuned magic number. The threshold at which a signal becomes tradeable
 * lives in the strategy, and is re-derived from backtests rather than guessed.
 */
export function scoreConfluence(checks: readonly Confluence[]): number {
  const total = checks.reduce((a, c) => a + c.weight, 0);
  if (total === 0) return 0;
  const earned = checks.filter((c) => c.passed).reduce((a, c) => a + c.weight, 0);
  return Math.round((earned / total) * 100);
}

export const passedNames = (checks: readonly Confluence[]): string[] =>
  checks.filter((c) => c.passed).map((c) => c.detail);
