import { describe, it, expect } from 'vitest';
import { heavyBudgetPct, needsTodayBars, warmQueue, withClosedBar, WARM_RETRY_MS, WARM_RETRY_OPENING_MS, savedBarsGoodUntil, todayFetchComplete, warmRetryMs } from './warmup.ts';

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

describe('the opening bar', () => {
  const open = Date.parse('2026-12-29T09:15:00+05:30');
  const bar = (ts: number) => ({ ts, open: 1, high: 1, low: 1, close: 1, volume: 1 });
  const done = (minutesIst: number, ...ts: number[]) => todayFetchComplete({ minutesIst, bars: ts.map(bar), sessionOpenMs: open });
  it('does not take a fetch from before 09:20 for complete, even with the forming bar in it', () => {
    expect(done(556, open)).toBe(false);
    expect(done(559, open)).toBe(false);
    expect(done(560, open)).toBe(true);
  });
  it('asks again until 09:30 when Upstox has not published the 09:15 bar yet, then accepts a stock without one', () => {
    expect(done(560)).toBe(false);
    expect(done(569, open + 300_000)).toBe(false);
    expect(done(570, open + 300_000)).toBe(true);
  });
  it('retries every minute from 09:15 to 09:29 only', () => {
    expect([554, 555, 569, 570].map(warmRetryMs)).toEqual([WARM_RETRY_MS, WARM_RETRY_OPENING_MS, WARM_RETRY_OPENING_MS, WARM_RETRY_MS]);
    const triedAt = new Map([['A', open + 4 * 60_000]]);
    expect(warmQueue(['A'], { priority: new Set(), triedAt, now: open + 5 * 60_000, retryMs: warmRetryMs(560) })).toEqual(['A']);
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

describe('savedBarsGoodUntil: today\'s bars across a restart', () => {
  const M = 60_000;
  const open = Date.parse('2026-12-24T09:15:00+05:30');
  const bars = (n: number) => Array.from({ length: n }, (_, i) => ({ ts: open + i * 5 * M, open: 1, high: 1, low: 1, close: 1, volume: 1 }));
  // Down 10:52:00 to 10:52:20; the 10:45 bar is the last closed one.
  const now = Date.parse('2026-12-24T10:52:20+05:30');
  const full = bars(19);

  it('serves until the bar cut by the restart closes, and no longer', () => {
    expect(savedBarsGoodUntil(full, open, now)).toBe(Date.parse('2026-12-24T10:55:00+05:30'));
  });
  it('is refused when a bar is missing at the end, inside or at the start', () => {
    expect(savedBarsGoodUntil(full, open, now + 5 * M)).toBeNull();
    expect(savedBarsGoodUntil(full.filter((_, i) => i !== 7), open, now)).toBeNull();
    expect(savedBarsGoodUntil(full.slice(1), open, now)).toBeNull();
    expect(savedBarsGoodUntil([], open, now)).toBeNull();
  });
});
