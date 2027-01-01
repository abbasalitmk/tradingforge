import { afterEach, describe, expect, it, vi } from 'vitest';
import { FixedClock, type Candle } from '@tradeforger/core';
import { DEFAULT_AUTO, LiveAnalyzer, type CandleSource, type Target } from './live.ts';
import { WaitingOrders, isWaitingRetest } from './waiting.ts';
import { entryOrderStatus } from './engine-unit.ts';

const T = (hhmmss: string): number => Date.parse(`2027-01-04T${hhmmss}+05:30`);
const bars = (...at: string[]): Candle[] => at.map((t) => ({ ts: T(`${t}:00`), open: 100, high: 101, low: 99, close: 100, volume: 1000 }));
const target: Target = { instrumentKey: 'NSE_EQ|X', symbol: 'X', fnoUnderlying: false, cashTradeable: true };
const order = { id: 'p1', instrumentKey: 'NSE_EQ|X', side: 'BUY', strategyId: 'ORB_SUPERTREND', openedAt: T('10:00:08') } as never;
const setup = (o: object = {}) => ({ style: 'INTRADAY', side: 'BUY', primaryStrategyId: 'ORB_SUPERTREND', blockers: [], ...o });

const world = (setups: object[], have: Candle[]) => {
  const clock = new FixedClock(new Date(T('10:00:08')));
  const src = { intraday: () => have, partial: () => null, daily: () => [], ltp: () => 42 } as unknown as CandleSource;
  const spy = vi.spyOn(LiveAnalyzer.prototype, 'analyze').mockImplementation(() => [{ setups } as never]);
  return { clock, spy, w: new WaitingOrders(clock, src, new Map()), why(at: string) { clock.set(new Date(T(at))); return this.w.why(order, target, DEFAULT_AUTO); } };
};
afterEach(() => vi.restoreAllMocks());

describe('a waiting order is judged again at each closed bar', () => {
  it('stays while the setup still passes, and is asked once a bar', () => {
    const s = world([setup()], bars('09:55', '10:00'));
    expect(s.why('10:03:00')).toBeNull();
    expect(s.why('10:05:02')).toBeNull();
    expect(s.spy).not.toHaveBeenCalled();
    expect(s.why('10:05:07')).toBeNull();
    expect(s.why('10:05:30')).toBeNull();
    expect(s.spy).toHaveBeenCalledTimes(1);
    const [, , , cfg, ctx] = s.spy.mock.calls[0]!;
    expect(cfg.offStrategies).not.toContain('ORB_SUPERTREND');
    expect(cfg.offStrategies.length).toBeGreaterThan(20);
    expect(ctx).toMatchObject({ mode: 'LIVE', entriesToday: 0, session: 'MORNING' });
    expect(ctx.open).toBeUndefined();
  });

  it('goes when the strategy is silent, turned, or a rule is broken', () => {
    expect(world([], bars('10:00')).why('10:05:07')).toMatch(/no longer sees/);
    expect(world([setup({ side: 'SELL' })], bars('10:00')).why('10:05:07')).toMatch(/other way/);
    expect(world([setup({ blockers: ['most stocks are falling'] })], bars('10:00')).why('10:05:07')).toBe('most stocks are falling');
  });

  it('is never cancelled for data that has not come in', () => {
    const s = world([], bars('09:50', '09:55'));
    expect(s.why('10:05:07')).toBeNull();
    expect(s.spy).not.toHaveBeenCalled();
  });

  it('leaves alone what is filled, already being cancelled, planned by Claude, or F&O', () => {
    const p = { state: 'ENTRY_ACKED', segment: 'EQ', style: 'INTRADAY', filledQuantity: 0, entryExpiresAt: 1, strategyId: 'ORB_SUPERTREND' } as Parameters<typeof isWaitingRetest>[0];
    expect(isWaitingRetest(p)).toBe(true);
    for (const o of [{ state: 'MANAGING' }, { filledQuantity: 5 }, { cancelRequested: true }, { entryExpiresAt: null }, { segment: 'FO' }, { aiMeta: { claude: { replanned: 'PULLBACK' } } }]) {
      expect(isWaitingRetest({ ...p, ...o } as typeof p)).toBe(false);
    }
  });

  it('is told apart from an order the price never came to', () => {
    const p = { state: 'CANCELLED', filledQuantity: 0, exitReason: null };
    expect(entryOrderStatus({ ...p, exitWanted: 'SETUP_GONE', cancelNote: 'the strategy no longer sees the setup' })).toEqual({ status: 'EXPIRED', reason: 'cancelled before it filled: the strategy no longer sees the setup' });
    expect(entryOrderStatus({ ...p, exitWanted: 'ENTRY_EXPIRED' })).toEqual({ status: 'EXPIRED', reason: null });
  });
});
