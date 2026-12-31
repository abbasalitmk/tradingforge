/**
 * Written by `npm run backtest -- rank save`: do not edit by hand. How each cash intraday strategy did on the
 * most traded NSE stocks, every rule of `decide` applied, charges paid, without Claude. See docs/BACKTEST-2026.md.
 *
 * `trades` and `avgR`: the trades that passed every rule. `r`: that average, pulled toward how all the
 * strategy's signals did when it had few trades. This is what the ranking uses.
 */
export interface BacktestResult { readonly trades: number; readonly avgR: number | null; readonly r: number }
export const BACKTEST = { from: '2026-01-22', to: '2026-12-31', days: 232, trades: 2622, avgR: -0.138 } as const;
export const BACKTEST_RESULTS: Readonly<Record<string, BacktestResult>> = {
  NR7_INSIDE_DAY_15M: { trades: 69, avgR: 0.059, r: 0.014 },
  AFTERNOON_BOX_15M: { trades: 0, avgR: null, r: -0.002 },
  HOLY_GRAIL_15M: { trades: 13, avgR: 0.184, r: -0.008 },
  INSIDE_BAR_15M: { trades: 279, avgR: -0.013, r: -0.011 },
  GAP_AND_GO: { trades: 0, avgR: null, r: -0.012 },
  RS_VWAP_PULLBACK_15M: { trades: 4, avgR: -0.246, r: -0.064 },
  GAP_PULLBACK_15M: { trades: 68, avgR: -0.164, r: -0.072 },
  EMA_CROSS_9_21_15M: { trades: 11, avgR: -0.209, r: -0.103 },
  SMC_STRUCTURE_15M: { trades: 318, avgR: -0.130, r: -0.109 },
  GMMA_TREND: { trades: 72, avgR: -0.037, r: -0.117 },
  ORB_SUPERTREND_15M: { trades: 18, avgR: -0.421, r: -0.133 },
  ORB_SUPERTREND: { trades: 923, avgR: -0.149, r: -0.142 },
  BB_SQUEEZE_BREAKOUT: { trades: 51, avgR: -0.147, r: -0.149 },
  SUPERTREND_MOMENTUM: { trades: 361, avgR: -0.179, r: -0.159 },
  VWAP_PULLBACK: { trades: 178, avgR: -0.157, r: -0.172 },
  EMA_CROSS_9_21: { trades: 9, avgR: -0.395, r: -0.187 },
  PDH_PDL_CPR_15M: { trades: 39, avgR: -0.117, r: -0.206 },
  SMC_STRUCTURE: { trades: 184, avgR: -0.265, r: -0.219 },
  PDH_PDL_CPR: { trades: 4, avgR: 0.144, r: -0.308 },
  VWAP_SD_REVERSION_15M: { trades: 19, avgR: -0.366, r: -0.346 },
  FAILED_BREAKOUT_TRAP: { trades: 2, avgR: 1.230, r: -0.394 },
  BB_RSI_REVERSION: { trades: 0, avgR: null, r: -0.473 },
};
