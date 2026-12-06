import type { Signal } from '@tradeforger/core';
import type { StrategyContext, StrategyProfile } from './profile.ts';

/*
 * The catalog's building blocks live here rather than in catalog.ts so that
 * individual strategy files can import them without creating an import cycle
 * (catalog.ts imports every strategy to list it). catalog.ts re-exports all of
 * this, so its public API is unchanged.
 */

export type Params = Readonly<Record<string, number>>;
export interface ParamBound { readonly min: number; readonly max: number; readonly step: number }

/**
 * A strategy as the research loop sees it: an id, numeric parameters with
 * hard bounds, and a factory. Bounds serve two masters — robustness sweeps
 * perturb inside them, and an AI-proposed change outside them is refused.
 */
export interface StrategyDefinition {
  readonly id: string;
  readonly name: string;
  readonly style: 'INTRADAY' | 'SWING';
  /** Candle interval the strategy reads. */
  readonly timeframe: '5m' | '15m' | '1d';
  readonly description: string;
  /**
   * Fades a move rather than joining one (mean reversion, failed breakouts,
   * OI-wall rejections). The 15-minute trend filter lets it trade when that
   * trend is flat or with it, and blocks it only when the trend runs against.
   */
  readonly counterTrend?: boolean;
  /**
   * A counter-trend strategy that still must not fade the NIFTY's direction:
   * the engine's market filter applies to it like a trend strategy (a SELL
   * fade needs the NIFTY not rising, a BUY fade needs it not falling).
   */
  readonly marketAware?: boolean;
  /**
   * An indicator vote with no price-structure trigger of its own: it may
   * agree or disagree with a setup but never lead one.
   */
  readonly voteOnly?: boolean;
  /**
   * Option-chain / derivatives-native strategy: only valid on the F&O route
   * (`route === 'FNO'`) and must never lead cash equity entries.
   */
  readonly fnoOnly?: boolean;
  readonly defaults: Params;
  readonly bounds: Readonly<Record<string, ParamBound>>;
  create(params?: Params): StrategyProfile;
}

/** Stamp every signal with the catalog id that produced it. */
export function tagged(id: string, profile: StrategyProfile): StrategyProfile {
  return {
    style: profile.style,
    name: profile.name,
    warmupBars: profile.warmupBars,
    evaluate(ctx: StrategyContext): Signal | null {
      const s = profile.evaluate(ctx);
      return s ? { ...s, strategyId: id } : null;
    },
  };
}

/** Merge proposed params over defaults, clamped to bounds. Unknown keys are dropped. */
export function clampParams(def: StrategyDefinition, params: Params = {}): Params {
  const out: Record<string, number> = { ...def.defaults };
  for (const [k, v] of Object.entries(params)) {
    const b = def.bounds[k];
    if (!b || !Number.isFinite(v)) continue;
    out[k] = Math.min(b.max, Math.max(b.min, v));
  }
  return out;
}
