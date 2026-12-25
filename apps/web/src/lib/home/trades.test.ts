import { describe, expect, it } from 'vitest';
import { dayName, heldFor, tradeDays, type ClosedTrade } from './trades.ts';

const t = (id: string, exit: string, over: Partial<ClosedTrade> = {}): ClosedTrade => ({
  positionId: id, strategyId: 'ORB_15', mode: 'PAPER', segment: 'EQ', style: 'INTRADAY', symbol: 'UPL', side: 'BUY', quantity: 1, entryTime: 0, entryPrice: 1, plannedEntry: 1,
  stopLoss: 1, target: 1, exitTime: Date.parse(`${exit}+05:30`), exitPrice: 1, exitReason: 'TARGET', charges: 1, grossPnl: 11, netPnl: 10, rMultiple: 1, quality: 70, ...over,
});

describe('tradeDays', () => {
  const all = [t('a', '2026-12-24T10:00:00'), t('b', '2026-12-24T15:05:00', { netPnl: -4 }), t('c', '2026-12-23T00:10:00'), t('l', '2026-12-24T11:00:00', { mode: 'LIVE' }), t('f', '2026-12-24T11:00:00', { segment: 'FO' })];

  it('groups by Indian day, newest first, with totals after charges', () => {
    const days = tradeDays(all, 'PAPER', 'equity', 100);
    expect(days.map((d) => [d.day, d.net, d.won, d.trades.map((x) => x.positionId).join('')])).toEqual([['2026-12-24', 6, 1, 'ba'], ['2026-12-23', 10, 1, 'c']]);
  });

  it('keeps paper, live, stocks and F&O apart', () => {
    expect(tradeDays(all, 'LIVE', 'ALL', 100)[0]!.trades.map((x) => x.positionId)).toEqual(['l']);
    expect(tradeDays(all, 'ALL', 'fno', 100)[0]!.trades.map((x) => x.positionId)).toEqual(['f']);
    expect(tradeDays(all, 'ALL', 'ALL', 100)[0]!.trades).toHaveLength(4);
  });

  it('leaves out a day that may be cut off', () => {
    expect(tradeDays(all, 'PAPER', 'ALL', all.length).map((d) => d.day)).toEqual(['2026-12-24']);
  });
});

it('names days and durations plainly', () => {
  expect(dayName('2026-12-25', '2026-12-25')).toBe('Today');
  expect(dayName('2026-12-31', '2027-01-01')).toBe('Yesterday');
  expect(dayName('2026-12-22', '2026-12-25')).toBe('Tue 22 Dec');
  expect(heldFor(1, 1 + 95 * 60_000)).toBe('1 h 35 min');
  expect(heldFor(null, 5)).toBe('');
});
