import type { Phase } from '@/lib/home/flow';
import type { Story } from '@/lib/home/view';

export const price = (n: number): string => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: n < 10_000 ? 2 : 0, maximumFractionDigits: 2 })}`;
export const money = (n: number): string => `${n < 0 ? '−' : n > 0 ? '+' : ''}₹${Math.abs(Math.round(n)).toLocaleString('en-IN')}`;
export const rupees = (n: number): string => `₹${Math.abs(Math.round(n)).toLocaleString('en-IN')}`;
export const clock = (ms: number): string => new Date(ms).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
export const tone = (n: number): 'up' | 'down' | 'flat' => (n > 0 ? 'up' : n < 0 ? 'down' : 'flat');

export const isRunning = (s: Story): boolean => s.trade?.open === true || s.order.step === 'WAITING' || s.order.step === 'CHECKING';

/** Changes whenever something new happened to the ticket. */
export const stampOf = (s: Story): string => `${s.order.step}|${s.trade ? (s.trade.open ? 'open' : 'closed') : ''}`;

export const verdictWords = (s: Story): string => {
  if (!s.review) return '';
  if (s.rule?.retry && s.review.verdict !== null) return 'Claude found no better price';
  switch (s.review.verdict) {
    case 'CONFIRM': return s.review.replanned ? 'Claude set a better price' : 'Claude said yes';
    case 'CAUTION': return 'Claude is not sure';
    case 'REJECT': return 'Claude said no';
    default: return 'Claude did not answer';
  }
};

/** Why it ended without a trade, for the list and the last subtitle. */
export const stopWords = (s: Story): string => s.rule?.why ?? s.order.note
  ?? (s.order.step === 'EXPIRED' ? `The price never came to ${price(s.entry)}` : s.review ? verdictWords(s) : 'A rule refused it');

const doneWord = (s: Story): string => (s.side === 'BUY' ? 'Bought' : 'Sold');

/** The subtitle of each step. `told`: the step has given its answer. */
export function captionOf(s: Story, phase: Phase, told: boolean): { title: string; line: string } {
  if (phase === 'found') {
    const view = s.engine === 'fno' ? 'Buying an option' : s.side === 'BUY' ? 'Expecting a rise' : 'Expecting a fall';
    return { title: `Found ${s.symbol}`, line: `${view}. ${s.strategy}.` };
  }
  if (phase === 'rules') {
    if (!s.rule) return { title: 'The rules say yes', line: 'Profit, stop, trend and timing are checked.' };
    return { title: s.rule.why, line: s.rule.retry ? 'Claude gets one chance to find a better price.' : 'A rule refuses it. No order goes out.' };
  }
  if (phase === 'claude') {
    return told ? { title: verdictWords(s), line: s.review?.why ?? '' }
      : { title: s.rule ? 'Claude tries a better price' : 'Claude is checking', line: `Entry ${price(s.entry)}, stop ${price(s.stop)}, target ${price(s.target)}.` };
  }
  if (phase === 'out') return { title: 'No trade', line: `${stopWords(s)}.` };
  if (phase === 'order') {
    const { step, note, quantity, price: at } = s.order;
    if (step === 'BLOCKED') return { title: 'Last safety check', line: 'The price is checked once more before the order.' };
    if (!told) return { title: 'Placing the order', line: `${s.side === 'BUY' ? 'Buy' : 'Sell'} at ${price(s.entry)}.` };
    switch (step) {
      case 'FILLED': return { title: `${doneWord(s)} ${quantity?.toLocaleString('en-IN') ?? ''} at ${price(at ?? s.entry)}`, line: `Stop ${price(s.stop)}. Target ${price(s.target)}.` };
      case 'WAITING': return { title: `Waiting for ${price(s.entry)}`, line: 'The order is placed. It fills only at this price.' };
      case 'EXPIRED': return { title: 'Order cancelled', line: note ? 'The setup was gone before the price came.' : `The price never came to ${price(s.entry)}.` };
      case 'FAILED': return { title: 'Order not accepted', line: note ?? 'The broker refused or cancelled it.' };
      default: return { title: 'Order sent', line: 'What became of it was not recorded.' };
    }
  }
  const t = s.trade!;
  if (t.open) return { title: `${money(t.pnl)} so far`, line: `Price ${price(t.price)}. ${t.movingStop !== undefined ? `Moving stop ${price(t.movingStop)}` : `Stop ${price(s.stop)}`}. Target ${price(s.target)}.` };
  return { title: `${t.pnl >= 0 ? 'Made' : 'Lost'} ${rupees(t.pnl)}`, line: t.reason ? `${t.reason}, at ${price(t.price)}.` : `Closed at ${price(t.price)}.` };
}

/** An option without its expiry: the row has no space for it, the words below have it in full. */
export const shortName = (s: Story): string => s.symbol.replace(/ \d{1,2} [A-Z]{3}( \d{2,4})?$/, '');

/** A few words beside the ticket in its row; nothing where the ticket says it itself. */
export function nowWords(s: Story, phase: Phase, told: boolean): string {
  if (phase === 'found') return s.strategy;
  if (phase === 'rules') return s.rule?.why ?? 'Rules passed';
  const claude = verdictWords(s).replace('Claude found no', 'No');
  if (phase === 'claude') return told ? claude : 'Claude is checking';
  if (phase === 'out') return s.stoppedAt === 'claude' ? claude : s.stoppedAt === 'rules' ? stopWords(s) : '';
  return '';
}

/** The story in a few words, for the list. */
export function resultOf(s: Story): { text: string; tone: 'up' | 'down' | 'flat' | 'wait' } {
  if (s.trade) return { text: money(s.trade.pnl), tone: tone(s.trade.pnl) };
  switch (s.order.step) {
    case 'WAITING': return { text: 'Waiting', tone: 'wait' };
    case 'CHECKING': return { text: 'Checking', tone: 'wait' };
    case 'EXPIRED': return { text: 'Not filled', tone: 'flat' };
    case 'FAILED': return { text: 'Refused', tone: 'down' };
    case 'SENT': return { text: 'Sent', tone: 'flat' };
    default: return { text: 'No trade', tone: 'flat' };
  }
}

/** What the moving stop does, or null when the trade has none. `keeps`: the profit it protects, once it is past the entry. */
export function trailWords(p: { side: 'BUY' | 'SELL'; quantity: number; entry: number; movingStop: number | null; trailStartsAt: number | null }): { text: string; keeps: number | null } | null {
  if (p.movingStop !== null) {
    const keeps = (p.movingStop - p.entry) * (p.side === 'BUY' ? 1 : -1) * p.quantity;
    return { text: 'Moving stop is on.', keeps: keeps >= 1 ? keeps : null };
  }
  return p.trailStartsAt !== null ? { text: `Moving stop starts at ${price(p.trailStartsAt)}.`, keeps: null } : null;
}

/** Where a price sits between the stop (0) and the target (1), whichever side the trade is on. */
export const onTrack = (s: { stop: number; target: number }, p: number): number => {
  const span = s.target - s.stop;
  return span === 0 ? 0 : Math.max(0, Math.min(1, (p - s.stop) / span));
};
