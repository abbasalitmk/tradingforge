import type { Side } from '@tradeforger/core';

/*
 * How far an NSE stock still moves in one direction before the 15:05 square-off,
 * by the time of day and by how far price already is from today's open. A target
 * further than that asks the day for more than it usually gives — by midday the
 * typical remaining move is a fraction of the day's range, whatever the stop.
 */

/** Quantiles (in prior 14-day daily ATRs) of the best move toward the target before 15:05. */
export interface MoveTable {
  /** Signal-close windows, minutes after IST midnight: [from, to). */
  readonly timeBuckets: ReadonlyArray<readonly [number, number]>;
  /** Edges of the distance from today's open, in daily ATRs, along the trade's direction. */
  readonly fromOpenEdges: readonly number[];
  /** Percent of days the move reaches each stored value: 30 → reached on 30% of days. */
  readonly quantiles: readonly number[];
  /** [time bucket][from-open bin][quantile]; null where the sample was too small. */
  readonly table: ReadonlyArray<ReadonlyArray<readonly number[] | null>>;
}

/**
 * Built from 5-minute bars, Dec 2025 – Nov 2026, the 30-stock research universe
 * (both directions, every bar until 15:05). Tables built from either half of
 * the year alone differ by about 0.01–0.03 ATR.
 */
export const DEFAULT_MOVE_TABLE: MoveTable = {
  timeBuckets: [[555, 585], [585, 615], [615, 645], [645, 675], [675, 705], [705, 735], [735, 765], [765, 795], [795, 825], [825, 855], [855, 885], [885, 905]],
  fromOpenEdges: [-0.5, -0.25, 0, 0.25, 0.5, 0.75, 1.0],
  quantiles: [30, 40, 50, 60],
  table: [
    [[0.559, 0.443, 0.349, 0.275], [0.476, 0.375, 0.294, 0.223], [0.451, 0.357, 0.279, 0.211], [0.463, 0.368, 0.292, 0.224], [0.502, 0.395, 0.312, 0.238], [0.591, 0.464, 0.359, 0.281], [0.555, 0.427, 0.342, 0.28], [0.729, 0.595, 0.446, 0.347]],
    [[0.476, 0.375, 0.296, 0.226], [0.418, 0.33, 0.259, 0.2], [0.402, 0.319, 0.253, 0.192], [0.409, 0.326, 0.257, 0.198], [0.44, 0.352, 0.279, 0.211], [0.491, 0.394, 0.311, 0.238], [0.542, 0.418, 0.33, 0.251], [0.634, 0.511, 0.393, 0.287]],
    [[0.434, 0.35, 0.274, 0.213], [0.388, 0.306, 0.24, 0.182], [0.364, 0.288, 0.225, 0.173], [0.371, 0.295, 0.234, 0.182], [0.396, 0.317, 0.251, 0.193], [0.442, 0.355, 0.279, 0.212], [0.449, 0.342, 0.273, 0.217], [0.57, 0.443, 0.348, 0.27]],
    [[0.408, 0.325, 0.256, 0.197], [0.355, 0.276, 0.212, 0.161], [0.34, 0.266, 0.208, 0.159], [0.342, 0.269, 0.211, 0.16], [0.352, 0.281, 0.223, 0.172], [0.409, 0.326, 0.252, 0.19], [0.414, 0.33, 0.262, 0.198], [0.51, 0.402, 0.314, 0.236]],
    [[0.363, 0.284, 0.223, 0.168], [0.315, 0.245, 0.189, 0.141], [0.312, 0.246, 0.191, 0.144], [0.307, 0.243, 0.19, 0.146], [0.329, 0.264, 0.206, 0.159], [0.366, 0.292, 0.232, 0.179], [0.395, 0.32, 0.255, 0.189], [0.462, 0.377, 0.291, 0.221]],
    [[0.326, 0.254, 0.198, 0.152], [0.286, 0.227, 0.177, 0.134], [0.282, 0.219, 0.17, 0.128], [0.282, 0.224, 0.177, 0.136], [0.299, 0.237, 0.182, 0.139], [0.34, 0.266, 0.207, 0.162], [0.352, 0.283, 0.225, 0.181], [0.407, 0.331, 0.266, 0.208]],
    [[0.301, 0.239, 0.183, 0.14], [0.255, 0.203, 0.159, 0.124], [0.258, 0.204, 0.158, 0.121], [0.256, 0.202, 0.158, 0.122], [0.267, 0.209, 0.166, 0.126], [0.292, 0.231, 0.186, 0.142], [0.328, 0.256, 0.2, 0.156], [0.356, 0.291, 0.233, 0.185]],
    [[0.268, 0.212, 0.164, 0.127], [0.23, 0.185, 0.147, 0.114], [0.227, 0.179, 0.141, 0.107], [0.23, 0.182, 0.144, 0.111], [0.232, 0.184, 0.144, 0.11], [0.254, 0.203, 0.159, 0.122], [0.299, 0.23, 0.178, 0.135], [0.326, 0.259, 0.204, 0.162]],
    [[0.232, 0.187, 0.151, 0.117], [0.202, 0.161, 0.128, 0.1], [0.199, 0.157, 0.124, 0.096], [0.203, 0.159, 0.125, 0.096], [0.207, 0.163, 0.128, 0.099], [0.216, 0.169, 0.133, 0.099], [0.261, 0.203, 0.158, 0.121], [0.293, 0.229, 0.177, 0.135]],
    [[0.2, 0.157, 0.126, 0.099], [0.177, 0.141, 0.112, 0.087], [0.171, 0.136, 0.106, 0.082], [0.168, 0.132, 0.105, 0.081], [0.176, 0.139, 0.111, 0.086], [0.186, 0.146, 0.114, 0.088], [0.208, 0.167, 0.134, 0.107], [0.252, 0.197, 0.157, 0.123]],
    [[0.158, 0.126, 0.1, 0.077], [0.14, 0.112, 0.089, 0.069], [0.132, 0.104, 0.082, 0.064], [0.132, 0.104, 0.082, 0.063], [0.138, 0.109, 0.085, 0.065], [0.148, 0.118, 0.092, 0.07], [0.167, 0.13, 0.105, 0.083], [0.196, 0.156, 0.12, 0.09]],
    [[0.098, 0.077, 0.06, 0.046], [0.085, 0.068, 0.052, 0.04], [0.083, 0.065, 0.05, 0.038], [0.085, 0.068, 0.053, 0.04], [0.089, 0.069, 0.052, 0.04], [0.095, 0.075, 0.06, 0.046], [0.104, 0.082, 0.063, 0.047], [0.112, 0.089, 0.068, 0.051]],
  ],
};

/**
 * The move (daily ATRs) a trade signalled at `minutesIst` (bar close) still
 * gets before the square-off on `quantile`% of days, given how far price is
 * from today's open. Null outside the table's hours or for an unknown quantile.
 */
export function remainingMoveAtr(
  side: Side, price: number, dayOpen: number, dailyAtr: number, minutesIst: number, quantile: number,
  table: MoveTable = DEFAULT_MOVE_TABLE,
): number | null {
  if (!(dailyAtr > 0) || !(dayOpen > 0)) return null;
  const tb = table.timeBuckets.findIndex(([from, to]) => minutesIst >= from && minutesIst < to);
  const q = table.quantiles.indexOf(quantile);
  if (tb < 0 || q < 0) return null;
  const fromOpen = ((price - dayOpen) * (side === 'BUY' ? 1 : -1)) / dailyAtr;
  let bin = table.fromOpenEdges.findIndex((edge) => fromOpen < edge);
  if (bin < 0) bin = table.fromOpenEdges.length;
  return table.table[tb]?.[bin]?.[q] ?? null;
}
