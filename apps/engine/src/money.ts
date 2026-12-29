import type { Paise } from '@tradeforger/core';
import type { ManagedPosition } from './trader.ts';

/** Smallest order worth its charges (`MIN_TICKET_PAISE` in packages/risk). */
const MIN_ORDER_PAISE = 200_000;

/**
 * The waiting LIVE order whose money a new confirmed trade may take, or null.
 * On 29 Dec 2026 an order for 360ONE waited from 10:00 to 10:45, never filled, and held a third of the money while
 * GODREJPROP, confirmed by Claude, was refused at 10:20 for want of it. An order is given up only when less than half
 * of one equal share is free, it has waited `afterMin` minutes, nothing of it has filled, and its money is enough:
 * the one that has waited longest. With money free, every order keeps its full wait.
 */
export function orderToGiveUp<T extends Pick<ManagedPosition, 'state' | 'filledQuantity' | 'openedAt' | 'costPaise' | 'entryExpiresAt' | 'cancelRequested' | 'product'>>(
  open: readonly T[],
  o: { readonly now: number; readonly afterMin: number; readonly roomPaise: number; readonly sharePaise: number | null },
): T | null {
  if (!(o.afterMin > 0) || o.sharePaise === null || o.roomPaise >= o.sharePaise / 2) return null;
  const waiting = open.filter((p) => p.state === 'ENTRY_ACKED' && p.filledQuantity === 0 && p.product === 'I' && !p.cancelRequested
    && Boolean(p.entryExpiresAt) && o.now - p.openedAt >= o.afterMin * 60_000 && o.roomPaise + p.costPaise >= o.sharePaise! / 2);
  return waiting.reduce<T | null>((a, p) => (a === null || p.openedAt < a.openedAt ? p : a), null);
}

const rs = (paise: number): string => `₹${Math.round(paise / 100).toLocaleString('en-IN')}`;

/** Why an order found no money, in plain words, or null when money was not the reason. */
export function noMoneyReason(o: { readonly roomPaise: Paise; readonly entryPaise: Paise; readonly positions: number }): string | null {
  if (o.positions === 0 || o.roomPaise >= Math.max(o.entryPaise, MIN_ORDER_PAISE)) return null;
  const need = o.entryPaise > MIN_ORDER_PAISE ? `one share costs ${rs(o.entryPaise)}` : `an order needs at least ${rs(MIN_ORDER_PAISE)}`;
  const by = o.positions === 1 ? '1 open trade or waiting order uses it' : `${o.positions} open trades and waiting orders use it`;
  return `no money left: ${by}, ${rs(o.roomPaise)} is free and ${need}`;
}
