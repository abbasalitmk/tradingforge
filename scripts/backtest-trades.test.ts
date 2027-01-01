import { describe, expect, it } from 'vitest';
import type { Candle } from '@tradeforger/core';
import { DEFAULT_AUTO } from '../apps/engine/src/live.ts';
import type { Setup } from './backtest-replay.ts';
import { filled, trade, type Fill } from './backtest-trades.ts';

const DAY = Date.parse('2025-03-03T00:00:00+05:30');
/** Bars of 5 minutes from 10:00: [open, high, low, close]. */
const bars = (...v: [number, number, number, number][]): Candle[] => v.map(([open, high, low, close], i) => ({ ts: DAY + (600 + i * 5) * 60_000, open, high, low, close, volume: 1000 }));
const setup = (o: Partial<Setup> = {}): Setup => ({
  d: '2025-03-03', s: 'X', m: 600, side: 'BUY', id: 'SUPERTREND_MOMENTUM', q: 80, ok: true, e: 1000, sl: 990, tg: 1020, atr: 4, tr: null, da: 20,
  cf: [], ag: 1, ag0: 0, vs: 1, pos: 0.9, mk: 'BUY', br: 60, ...o,
});
const fill = (x: Setup, b: Candle[], o = {}): Fill => { const r = trade(x, b, DEFAULT_AUTO, o); if (!filled(r)) throw new Error(r.miss); return r; };

describe('backtest trade', () => {
  it('enters at the next bar\'s open with slippage, and pays charges', () => {
    const r = fill(setup(), bars([1001, 1002, 1000, 1001], [1001, 1025, 1001, 1024]));
    expect(r.entry).toBeCloseTo(1001.3, 1);
    expect(r.why).toBe('TARGET');
    expect(r.exit).toBe(1020);
    expect(r.r).toBeLessThan(r.gross - 0.1);
  });
  it('counts the stop first when one bar holds both', () => {
    expect(fill(setup(), bars([1000, 1030, 985, 1000])).why).toBe('STOP');
  });
  it('fills a gap through the stop at the open, not at the stop', () => {
    expect(fill(setup(), bars([1000, 1001, 999, 1000], [980, 982, 975, 976])).exit).toBeLessThan(980);
  });
  it('trails 0.4R behind from +1R', () => {
    const r = fill(setup(), bars([1000, 1015, 1000, 1014], [1014, 1014, 1000, 1001]));
    expect(r.why).toBe('TRAIL');
    expect(r.exit).toBeCloseTo(1011 * 0.9995, 0);
  });
  it('a breakout order waits below and fills only when the price trades through it', () => {
    const x = setup({ id: 'ORB_SUPERTREND', sl: 980, tg: 1040 });
    const level = 1000 - 0.2 * 4;
    expect(trade(x, bars([1001, 1003, level, 1002], [1002, 1004, 1001, 1003], [1003, 1005, 1002, 1004], [1000, 1001, 990, 995]), DEFAULT_AUTO)).toMatchObject({ miss: 'EXPIRED' });
    const r = fill(x, bars([1001, 1003, level - 0.5, 1002], [1002, 1045, 1001, 1003]));
    expect(r.entry).toBeCloseTo(level, 1);
    expect(r.why).toBe('TARGET');
  });
  it('the target does not count in the bar the order fills in', () => {
    const x = setup({ id: 'ORB_SUPERTREND', sl: 980, tg: 1040 });
    expect(fill(x, bars([1001, 1045, 998, 1002], [1002, 1003, 975, 976])).why).toBe('STOP');
  });
  it('a waiting order can be cancelled by a check at a closed bar', () => {
    const x = setup({ id: 'ORB_SUPERTREND', sl: 980, tg: 1040 });
    const b = bars([1001, 1003, 1000.5, 1002], [1002, 1004, 990, 995]);
    expect(filled(trade(x, b, DEFAULT_AUTO))).toBe(true);
    expect(trade(x, b, DEFAULT_AUTO, { cancel: (s: readonly Candle[]) => s.length === 1 })).toMatchObject({ miss: 'CANCELLED' });
  });
  it('with `confirm` it does not buy into a fall, only after a bar closes back above the order', () => {
    const x = setup({ id: 'ORB_SUPERTREND', sl: 980, tg: 1040 });
    const falling = bars([1001, 1003, 995, 996], [996, 997, 985, 986], [986, 988, 975, 976], [976, 980, 970, 975]);
    expect(fill(x, falling).why).toBe('STOP');
    expect(trade(x, falling, DEFAULT_AUTO, { confirm: 'close', waitMin: 15 })).toMatchObject({ miss: 'CANCELLED' });
    const r = fill(x, bars([1001, 1003, 995, 1002], [1002, 1045, 1001, 1003]), { confirm: 'green' });
    expect([r.at, r.why]).toEqual([605, 'TARGET']);
    expect(r.entry).toBeGreaterThan(1002);
  });
  it('a sell is the mirror of a buy', () => {
    const r = fill(setup({ side: 'SELL', sl: 1010, tg: 980 }), bars([999, 1000, 998, 999], [999, 999, 975, 976]));
    expect(r.why).toBe('TARGET');
    expect(r.gross).toBeGreaterThan(1.7);
  });
  it('closes at 15:05', () => {
    const late = setup({ m: 865 });
    const b: Candle[] = Array.from({ length: 12 }, (_, i) => ({ ts: DAY + (865 + i * 5) * 60_000, open: 1000, high: 1001, low: 999, close: 1000, volume: 1 }));
    expect(fill(late, b)).toMatchObject({ why: 'EOD', out: 905 });
  });
});
