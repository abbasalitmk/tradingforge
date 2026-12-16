import { describe, it, expect } from 'vitest';
import { heavyBudgetPct, warmQueue, WARM_RETRY_MS } from './warmup.ts';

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

describe('candle/chain budget', () => {
  it('counts only the candle/option-chain bucket, not REST quote polling', () => {
    // 16 Dec: quote polling at 1,190/1,400 kept the old combined figure at 85%+ and blocked the F&O sweep.
    expect(heavyBudgetPct({ candle: { last30Min: 60 } }, 1200)).toBe(5);
    expect(heavyBudgetPct({ candle: { last30Min: 1020 } }, 1200)).toBe(85);
  });
});
