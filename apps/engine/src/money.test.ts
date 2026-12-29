import { describe, it, expect } from 'vitest';
import type { Paise } from '@tradeforger/core';
import { noMoneyReason, orderToGiveUp } from './money.ts';

const MIN = 60_000;
const at = (hhmm: string) => Date.parse(`2026-12-29T${hhmm}:00+05:30`);
type P = Parameters<typeof orderToGiveUp>[0][number] & { symbol: string };
const pos = (symbol: string, cost: number, over: Partial<P> = {}): P => ({
  symbol, state: 'MANAGING', filledQuantity: 10, openedAt: at('09:35'), costPaise: cost * 100 as Paise, product: 'I', ...over,
} as P);
const waiting = (symbol: string, from: string, over: Partial<P> = {}): P =>
  pos(symbol, 19_114, { state: 'ENTRY_ACKED', filledQuantity: 0, openedAt: at(from), entryExpiresAt: at(from) + 45 * MIN, ...over });
const held = [pos('BANDHANBNK', 20_230), pos('SONACOMS', 20_181)];
const o = { now: at('10:20'), afterMin: 15, roomPaise: 1_475_00, sharePaise: 20_333_00 };

describe('orderToGiveUp', () => {
  it('29 Dec 2026: 360ONE, unfilled for 20 minutes, makes room for GODREJPROP', () => {
    expect(orderToGiveUp([...held, waiting('360ONE', '10:00')], o)?.symbol).toBe('360ONE');
  });
  it('keeps an order that has waited less than 15 minutes', () => {
    expect(orderToGiveUp([...held, waiting('360ONE', '10:06')], o)).toBeNull();
  });
  it('keeps every order while half a share is free, without equal shares, or switched off', () => {
    const open = [waiting('360ONE', '10:00')];
    expect(orderToGiveUp(open, { ...o, roomPaise: 10_167_00 })).toBeNull();
    expect(orderToGiveUp(open, { ...o, sharePaise: null })).toBeNull();
    expect(orderToGiveUp(open, { ...o, afterMin: 0 })).toBeNull();
  });
  it('never touches a filled, part-filled or already cancelled one, or one too small to help', () => {
    const no = [...held, waiting('A', '10:00', { filledQuantity: 3 }), waiting('B', '10:00', { cancelRequested: true }), waiting('C', '10:00', { costPaise: 3_000_00 as Paise })];
    expect(orderToGiveUp(no, o)).toBeNull();
  });
  it('takes the one that has waited longest', () => {
    expect(orderToGiveUp([waiting('LATER', '10:03'), waiting('FIRST', '09:58')], o)?.symbol).toBe('FIRST');
  });
});

describe('noMoneyReason', () => {
  const f = (room: number, entry: number, positions = 3) => noMoneyReason({ roomPaise: room * 100 as Paise, entryPaise: entry * 100 as Paise, positions });
  it('says what is free and what is needed', () => {
    expect(f(1_475, 1_755)).toBe('no money left: 3 open trades and waiting orders use it, ₹1,475 is free and an order needs at least ₹2,000');
    expect(f(2_100, 2_500, 1)).toBe('no money left: 1 open trade or waiting order uses it, ₹2,100 is free and one share costs ₹2,500');
  });
  it('is quiet when money was not the reason', () => {
    expect(f(20_000, 1_755)).toBeNull();
    expect(f(1_000, 1_755, 0)).toBeNull();
  });
});
