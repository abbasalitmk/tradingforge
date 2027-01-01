/**
 * Written by `npm run backtest -- rank save`: do not edit by hand. How each cash intraday strategy did on the 300 most
 * traded NSE stocks of each month, every rule of `decide` applied, orders filled as the engine places them, charges and
 * slippage paid, without Claude. See docs/BACKTEST.md.
 *
 * `trades` and `avgR`: the trades that passed every rule. `r`: that average, pulled toward the average of all
 * strategies while it has few trades. This is what the ranking uses.
 */
export interface BacktestResult { readonly trades: number; readonly avgR: number | null; readonly r: number }
export const BACKTEST = { from: '2024-01-01', to: '2026-12-31', days: 740, trades: 5487, avgR: -0.144 } as const;
export const BACKTEST_RESULTS: Readonly<Record<string, BacktestResult>> = {
  BB_SQUEEZE_BREAKOUT: { trades: 131, avgR: -0.018, r: -0.053 },
  PDH_PDL_CPR: { trades: 12, avgR: 0.300, r: -0.058 },
  FAILED_BREAKOUT_TRAP: { trades: 5, avgR: 0.428, r: -0.092 },
  BB_RSI_REVERSION: { trades: 3, avgR: 0.767, r: -0.092 },
  SUPERTREND_MOMENTUM: { trades: 521, avgR: -0.092, r: -0.096 },
  INSIDE_BAR_15M: { trades: 519, avgR: -0.129, r: -0.131 },
  SMC_STRUCTURE_15M: { trades: 816, avgR: -0.132, r: -0.133 },
  ORB_SUPERTREND: { trades: 1342, avgR: -0.133, r: -0.133 },
  GAP_AND_GO: { trades: 0, avgR: null, r: -0.144 },
  VWAP_PULLBACK: { trades: 722, avgR: -0.145, r: -0.145 },
  GMMA_TREND: { trades: 202, avgR: -0.158, r: -0.156 },
  SMC_STRUCTURE: { trades: 572, avgR: -0.162, r: -0.161 },
  NR7_INSIDE_DAY_15M: { trades: 117, avgR: -0.180, r: -0.169 },
  AFTERNOON_BOX_15M: { trades: 3, avgR: -0.633, r: -0.171 },
  HOLY_GRAIL_15M: { trades: 32, avgR: -0.264, r: -0.191 },
  EMA_CROSS_9_21_15M: { trades: 50, avgR: -0.262, r: -0.203 },
  PDH_PDL_CPR_15M: { trades: 69, avgR: -0.248, r: -0.204 },
  EMA_CROSS_9_21: { trades: 23, avgR: -0.363, r: -0.213 },
  GAP_PULLBACK_15M: { trades: 145, avgR: -0.239, r: -0.215 },
  VWAP_SD_REVERSION_15M: { trades: 155, avgR: -0.243, r: -0.218 },
  RS_VWAP_PULLBACK_15M: { trades: 13, avgR: -0.638, r: -0.246 },
  ORB_SUPERTREND_15M: { trades: 35, avgR: -0.405, r: -0.251 },
};
