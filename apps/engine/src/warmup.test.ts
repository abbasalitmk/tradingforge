import { describe, it, expect } from 'vitest';
import { heavyBudgetPct, needsTodayBars, warmQueue, withClosedBar, WARM_RETRY_MS } from './warmup.ts';

describe('candle warm-up queue', () => {
  const now = 10 * WARM_RETRY_MS;

  it('puts NIFTY, F&O and held instruments ahead of the rest of the watchlist', () => {
    const q = warmQueue(['A', 'NIFTY', 'B', 'HELD'], { priority: new Set(['NIFTY', 'HELD']), triedAt: new Map(), now });
    expect(q).toEqual(['NIFTY', 'HELD', 'A', 'B']);
  });

  it('retries a key that stayed empty only once WARM_RETRY_MS has passed', () => {
    const triedAt = new Map([['EMPTY', now - 30_000], ['OLD', now - WARM_RETRY_MS]]);
    expect(warmQueue(['EMPTY', 'OLD', 'NEW'], { priority: new Set(), triedAt, now })).toEqual(['OLD', 'NEW']);
  });

  it('backs off priority keys too, so one bad key cannot burn the budget every sweep', () => {
    const triedAt = new Map([['NIFTY', now - 1_000]]);
    expect(warmQueue(['NIFTY'], { priority: new Set(['NIFTY']), triedAt, now })).toEqual([]);
  });
});

describe('today bars', () => {
  const today = '2026-12-23';
  it('fetches the morning of a stock that has only bars built from live ticks', () => {
    expect(needsTodayBars({ marketStarted: true, bars: 12, fetchedDay: undefined, today })).toBe(true);
    expect(needsTodayBars({ marketStarted: true, bars: 12, fetchedDay: '2026-12-22', today })).toBe(true);
    expect(needsTodayBars({ marketStarted: true, bars: 40, fetchedDay: today, today })).toBe(false);
  });
  it('waits for the open, and refetches a stock that came back empty', () => {
    expect(needsTodayBars({ marketStarted: false, bars: 0, fetchedDay: undefined, today })).toBe(false);
    expect(needsTodayBars({ marketStarted: true, bars: 0, fetchedDay: today, today })).toBe(true);
  });
});

describe('candle/chain budget', () => {
  it('counts only the candle/option-chain bucket, not REST quote polling', () => {
    // 16 Dec: quote polling at 1,190/1,400 kept the old combined figure at 85%+ and blocked the F&O sweep.
    expect(heavyBudgetPct({ candle: { last30Min: 60 } }, 1200)).toBe(5);
    expect(heavyBudgetPct({ candle: { last30Min: 1020 } }, 1200)).toBe(85);
  });
});

describe('withClosedBar', () => {
  const b = (ts: number, open: number, high: number, low: number, close: number, volume: number) => ({ ts, open, high, low, close, volume });
  it('keeps the fuller fetched bar and takes the newer close', () => {
    expect(withClosedBar([b(1, 100, 105, 99, 101, 900)], b(1, 102, 103, 98, 102, 50))).toEqual([b(1, 100, 105, 98, 102, 900)]);
  });
  it('appends a new bar', () => {
    expect(withClosedBar([b(1, 1, 1, 1, 1, 1)], b(2, 2, 2, 2, 2, 2))).toHaveLength(2);
  });
});
