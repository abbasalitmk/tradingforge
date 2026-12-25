import { describe, expect, it } from 'vitest';
import { boardAt, doneBy, phaseNear, phasesOf, resultsOf, stoppedAt } from './flow.ts';
import type { Story } from './view.ts';

const story = (over: Partial<Story> = {}): Story => ({
  id: 'a', at: 100, engine: 'equity', ledger: 'PAPER', symbol: 'UPL', side: 'SELL', strategy: 'S', entry: 10, stop: 11, target: 8,
  review: { verdict: 'CONFIRM', why: '', confidence: 60, replanned: false, seconds: 5 },
  order: { step: 'FILLED', note: null, quantity: 1, price: 10 }, trade: { open: false, price: 8, pnl: 2, reason: null },
  rule: null, stoppedAt: null, filledAt: 110, closedAt: 200, ...over,
});
const refused = (id: string, at: number, stop: 'rules' | 'claude' | 'order') =>
  story({ id, at, stoppedAt: stop, trade: null, filledAt: null, closedAt: null, order: { step: 'BLOCKED', note: 'x', quantity: null, price: null } });

describe('the line', () => {
  it('ends each journey where the engine ended it', () => {
    expect(phasesOf(story())).toEqual(['found', 'rules', 'claude', 'order', 'trade']);
    expect(phasesOf(story({ review: null }))).toEqual(['found', 'rules', 'order', 'trade']);
    expect(phasesOf(refused('b', 1, 'rules'))).toEqual(['found', 'rules', 'out']);
    expect(phasesOf(refused('b', 1, 'claude'))).toEqual(['found', 'rules', 'claude', 'out']);
    expect(phasesOf(refused('b', 1, 'order'))).toEqual(['found', 'rules', 'claude', 'order', 'out']);
    expect(phasesOf(story({ trade: null, order: { step: 'WAITING', note: null, quantity: 1, price: null } })).at(-1)).toBe('order');
    expect(phasesOf(story({ trade: null, order: { step: 'CHECKING', note: null, quantity: null, price: null } })).at(-1)).toBe('claude');
  });

  it('says what happened at each stop, and nothing about stops not reached yet', () => {
    const w = { time: '11:45', pnl: '+₹2' };
    const at = (s: Story, i: number, told = true) => { const r = resultsOf(s, i, told, w); return ['found', 'rules', 'claude', 'order', 'trade'].map((x) => r[x as keyof typeof r].word); };
    expect(at(story(), 1)).toEqual(['11:45', 'Passed', 'Next', '', '']);
    expect(at(story(), 2, false)).toEqual(['11:45', 'Passed', 'Checking', 'Next', '']);
    expect(at(story(), 4)).toEqual(['11:45', 'Passed', 'Yes', 'Filled', '+₹2']);
    expect(at(story({ review: null }), 3)).toEqual(['11:45', 'Passed', 'Not needed', 'Filled', '+₹2']);
    const no = { ...refused('c', 1, 'claude'), review: { ...story().review!, verdict: 'REJECT' as const }, rule: { why: 'x', retry: true } };
    expect(at({ ...no, stoppedAt: 'rules', rule: { why: 'x', retry: false } }, 1)[1]).toBe('Refused');
    expect(at(no, 3)).toEqual(['11:45', 'Asks Claude', 'No', '', '']);
  });

  it('counts every ticket once, and shows the board as it stood at an earlier time', () => {
    const items = [refused('r', 50, 'rules'), story(), refused('c', 150, 'claude')];
    const now = boardAt(items, 3, null);
    expect(now.reached).toEqual({ found: 3, rules: 3, claude: 2, order: 1, trade: 1 });
    expect(now.stopped).toMatchObject({ rules: 1, claude: 1, order: 0 });
    expect(now.closed.map((s) => s.id)).toEqual(['a']);
    expect(boardAt(items, 2, 105).waiting.map((s) => s.id)).toEqual(['a']);
    expect(boardAt(items, 2, 150).open.map((s) => s.id)).toEqual(['a']);
    expect(stoppedAt(items, 3, 'claude').map((s) => s.id)).toEqual(['c']);
    expect(doneBy(items, 120)).toBe(2);
  });

  it('lets a dragged stock stop only where it really was', () => {
    expect([0.4, 1.6, 4].map((c) => phaseNear(refused('b', 1, 'claude'), c))).toEqual([0, 2, 2]);
    expect(phaseNear(refused('b', 1, 'order'), 4)).toBe(4);
    // F&O has no Claude check, so nothing stops there.
    expect([1.9, 2.1, 4].map((c) => phaseNear(story({ review: null }), c))).toEqual([1, 2, 3]);
  });
});
