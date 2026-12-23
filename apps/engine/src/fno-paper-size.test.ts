import { describe, expect, it } from 'vitest';
import { size } from '@tradeforger/risk';
import { rupeesToPaise, type Paise } from '@tradeforger/core';
import { DEFAULT_LIMITS } from '@tradeforger/safety';

const UNBOUNDED = Number.MAX_SAFE_INTEGER as Paise;

/** PAPER F&O sizing as `sizeFno` calls it: 1% risk of the virtual capital, up to `paperMaxLots` (10). */
function paperLots(capitalRs: number, entry: number, stop: number, lotSize: number): number {
  const r = size({
    mode: 'RISK_BASED',
    entry: rupeesToPaise(entry), stopLoss: rupeesToPaise(stop),
    fixedQty: 10 * lotSize, budget: rupeesToPaise(10_000), riskPct: 1,
    capital: rupeesToPaise(capitalRs), availableMargin: UNBOUNDED, lotSize,
    avgDailyVolume: Number.MAX_SAFE_INTEGER, deployedCapital: 0 as Paise,
    costPerUnit: rupeesToPaise(entry), maxQuantity: 10 * lotSize,
  }, { ...DEFAULT_LIMITS, maxSpendPerTradePaise: rupeesToPaise(capitalRs * 3), maxDeployedCapitalPaise: UNBOUNDED });
  return r.ok ? r.result.quantity / lotSize : 0;
}

// Real F&O PAPER trades, 18–22 Dec 2026: [name, entry, stop, lot size].
const TRADES: Array<[string, number, number, number]> = [
  ['RELIANCE 1230 PE', 13.11, 11, 500],
  ['DATAPATTNS 5300 CE', 145.67, 131, 125],
  ['DRREDDY 1340 PE', 25.31, 20.4, 625],
  ['UNIONBANK 202.5 CE', 5.18, 4.31, 4425],
];

describe('F&O PAPER sizing', () => {
  it('₹2L of virtual capital never buys more than one lot of a real recent trade', () => {
    for (const [, e, s, lot] of TRADES) expect(paperLots(200_000, e, s, lot)).toBeLessThanOrEqual(1);
  });

  it('₹10L buys several lots, so an AI CAUTION (half size) still leaves a trade', () => {
    const lots = TRADES.map(([, e, s, lot]) => paperLots(1_000_000, e, s, lot));
    expect(lots).toEqual([9, 5, 3, 2]);
    for (const n of lots) expect(Math.floor(n * 0.5)).toBeGreaterThanOrEqual(1);
  });
});
