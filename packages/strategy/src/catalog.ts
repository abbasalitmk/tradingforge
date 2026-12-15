import { IntradayProfile, DEFAULT_INTRADAY, ORB_SUPERTREND_15M, type IntradayParams } from './intraday.ts';
import { SwingProfile, DEFAULT_SWING, type SwingParams } from './swing.ts';
import { type StrategyDefinition, type Params, tagged, clampParams } from './definition.ts';
import { VWAP_PULLBACK } from './strategies/vwapPullback.ts';
import { SUPERTREND_MOMENTUM } from './strategies/supertrendMomentum.ts';
import { BB_SQUEEZE_BREAKOUT } from './strategies/bbSqueeze.ts';
import { RSI_MEAN_REVERSION } from './strategies/rsiMeanReversion.ts';
import { DONCHIAN_BREAKOUT } from './strategies/donchianBreakout.ts';
import { GMMA_TREND } from './strategies/gmma.ts';
import { ICHIMOKU_CLOUD } from './strategies/ichimoku.ts';
import { SMC_STRUCTURE, SMC_STRUCTURE_15M } from './strategies/smc.ts';
import { CANDLESTICK_PATTERNS } from './strategies/candlestick.ts';
import { TECHNICAL_COMPOSITE } from './strategies/technicalComposite.ts';
import { GAP_AND_GO } from './strategies/gapAndGo.ts';
import { EMA_CROSS, EMA_CROSS_9_21_15M } from './strategies/emaCross.ts';
import { PDH_PDL_CPR, PDH_PDL_CPR_15M } from './strategies/pdhCpr.ts';
import { BB_RSI_REVERSION } from './strategies/bbRsiReversion.ts';
import { FAILED_BREAKOUT_TRAP } from './strategies/failedBreakout.ts';
import { OI_WALL_REVERSAL } from './strategies/oiWall.ts';
import { GAMMA_WALL_BREAKOUT_FNO, VWAP_OI_TREND_FNO, ORB_STRADDLE_OPT_FNO } from './strategies/fnoStrategies.ts';
import { HOLY_GRAIL_15M, INSIDE_BAR_15M } from './strategies/professional.ts';
import {
  RS_VWAP_PULLBACK_15M, NR7_INSIDE_DAY_15M, GAP_PULLBACK_15M, AFTERNOON_BOX_15M, VWAP_SD_REVERSION_15M,
} from './strategies/intradayAlpha.ts';
import {
  VCP_BREAKOUT_SWING, POCKET_PIVOT_SWING, EPISODIC_PIVOT_SWING, DARVAS_CHANDELIER_SWING,
} from './strategies/swingAlpha.ts';

// The definition contract lives in definition.ts (so strategy files can use it
// without an import cycle); re-exported here so the catalog's API is unchanged.
export { type Params, type ParamBound, type StrategyDefinition, tagged, clampParams } from './definition.ts';
export {
  ORB_SUPERTREND_15M,
  VWAP_PULLBACK, SUPERTREND_MOMENTUM, BB_SQUEEZE_BREAKOUT, RSI_MEAN_REVERSION, DONCHIAN_BREAKOUT, GMMA_TREND,
  ICHIMOKU_CLOUD, SMC_STRUCTURE, SMC_STRUCTURE_15M, CANDLESTICK_PATTERNS, TECHNICAL_COMPOSITE,
  GAP_AND_GO, EMA_CROSS, EMA_CROSS_9_21_15M, PDH_PDL_CPR, PDH_PDL_CPR_15M, BB_RSI_REVERSION, FAILED_BREAKOUT_TRAP, OI_WALL_REVERSAL,
  GAMMA_WALL_BREAKOUT_FNO, VWAP_OI_TREND_FNO, ORB_STRADDLE_OPT_FNO,
  HOLY_GRAIL_15M, INSIDE_BAR_15M,
  RS_VWAP_PULLBACK_15M, NR7_INSIDE_DAY_15M, GAP_PULLBACK_15M, AFTERNOON_BOX_15M, VWAP_SD_REVERSION_15M,
  VCP_BREAKOUT_SWING, POCKET_PIVOT_SWING, EPISODIC_PIVOT_SWING, DARVAS_CHANDELIER_SWING,
};

export const ORB_SUPERTREND: StrategyDefinition = {
  id: 'ORB_SUPERTREND',
  name: 'ORB + Supertrend + VWAP',
  style: 'INTRADAY',
  timeframe: '5m',
  description: '15-min opening range breakout before 11:15, range 0.15–1.0x daily ATR, same-time-of-day RVOL, Supertrend/VWAP agreement; stop at the range midpoint (skipped beyond 0.6x daily ATR), no chase past 0.5 ATR.',
  defaults: DEFAULT_INTRADAY as unknown as Params,
  bounds: {
    orbMinutes: { min: 10, max: 30, step: 5 },
    stopAtrMultiple: { min: 1, max: 3, step: 0.25 },
    targetRR: { min: 1.2, max: 3.5, step: 0.25 },
    minRelativeVolume: { min: 1, max: 3, step: 0.25 },
    minAdx: { min: 12, max: 35, step: 1 },
    rsiUpper: { min: 62, max: 85, step: 2 },
    rsiLower: { min: 15, max: 38, step: 2 },
    freshBars: { min: 1, max: 12, step: 1 },
    minConfidence: { min: 50, max: 90, step: 5 },
  },
  create(params) {
    return tagged(this.id, new IntradayProfile(clampParams(this, params) as unknown as IntradayParams, {
      minStopPct: 0.85,
      maxStopPct: 1.15,
      minCloseLoc: 0.55,
      requireSupertrend: true,
    }));
  },
};

export const EMA_TREND_SWING: StrategyDefinition = {
  id: 'EMA_TREND_SWING',
  name: 'EMA Trend + MACD + RSI Pullback',
  style: 'SWING',
  timeframe: '1d',
  description: 'Daily EMA20/50 uptrend above a rising SMA200: pullback on drying volume with MACD turning up; stop under the 5-day low or EMA50 (skipped beyond 2 ATR), target the 20-day swing high.',
  defaults: DEFAULT_SWING as unknown as Params,
  bounds: {
    emaFastPeriod: { min: 10, max: 30, step: 2 },
    emaSlowPeriod: { min: 40, max: 100, step: 5 },
    stopAtrMultiple: { min: 1.5, max: 4, step: 0.25 },
    targetRR: { min: 1.5, max: 4, step: 0.25 },
    minAdx: { min: 12, max: 35, step: 1 },
    minConfidence: { min: 50, max: 90, step: 5 },
  },
  create(params) {
    return tagged(this.id, new SwingProfile(clampParams(this, params) as unknown as SwingParams));
  },
};

/** Every strategy the system knows. Add new ones here — nowhere else. */
export const STRATEGY_CATALOG: StrategyDefinition[] = [
  ORB_SUPERTREND,
  EMA_TREND_SWING,
  VWAP_PULLBACK,
  SUPERTREND_MOMENTUM,
  BB_SQUEEZE_BREAKOUT,
  RSI_MEAN_REVERSION,
  DONCHIAN_BREAKOUT,
  GMMA_TREND,
  // From the Vibe-Trading skills: ichimoku, smc, candlestick, technical-basic.
  ICHIMOKU_CLOUD,
  SMC_STRUCTURE,
  CANDLESTICK_PATTERNS,
  TECHNICAL_COMPOSITE,
  // Intraday playbook: gap, EMA cross, PDH/PDL + CPR, mean reversion, traps, OI walls.
  GAP_AND_GO,
  EMA_CROSS,
  PDH_PDL_CPR,
  BB_RSI_REVERSION,
  FAILED_BREAKOUT_TRAP,
  OI_WALL_REVERSAL,
  // 15-minute intraday tier: wider ATR geometry reduces transaction-cost drag.
  PDH_PDL_CPR_15M,
  ORB_SUPERTREND_15M,
  EMA_CROSS_9_21_15M,
  SMC_STRUCTURE_15M,
  // From the audit checklist: Raschke's Holy Grail and inside-bar breakouts at key levels.
  HOLY_GRAIL_15M,
  INSIDE_BAR_15M,
  // Institutional F&O / Options-native strategies (live option-chain + intraday 15m delta telemetry).
  GAMMA_WALL_BREAKOUT_FNO,
  VWAP_OI_TREND_FNO,
  ORB_STRADDLE_OPT_FNO,
  // Phase 3 Institutional 15m Intraday Alpha Strategies.
  RS_VWAP_PULLBACK_15M,
  NR7_INSIDE_DAY_15M,
  GAP_PULLBACK_15M,
  AFTERNOON_BOX_15M,
  VWAP_SD_REVERSION_15M,
  // Phase 3 Institutional Daily Swing Delivery Strategies (CNC Long-Only).
  VCP_BREAKOUT_SWING,
  POCKET_PIVOT_SWING,
  EPISODIC_PIVOT_SWING,
  DARVAS_CHANDELIER_SWING,
];

export const getStrategy = (id: string): StrategyDefinition | undefined =>
  STRATEGY_CATALOG.find((d) => d.id === id);
