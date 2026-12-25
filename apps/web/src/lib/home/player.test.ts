import { describe, expect, it } from 'vitest';
import { launchIn, newPlayer, step, wakeIn, type Player } from './player.ts';
import type { Story } from './view.ts';

const refused = (id: string, at: number): Story => ({
  id, at, engine: 'equity', ledger: 'PAPER', symbol: id, side: 'BUY', strategy: 'S', entry: 10, stop: 9, target: 12,
  review: { verdict: 'REJECT', why: '', confidence: 1, replanned: false, seconds: 1 },
  order: { step: 'BLOCKED', note: 'x', quantity: null, price: null }, trade: null, rule: null, stoppedAt: 'claude', filledAt: null, closedAt: null,
});
/** Runs the line by its own clock until nothing moves; returns the most tickets seen together. */
function run(p: Player, stories: Story[]): { p: Player; together: number; ms: number; order: string[] } {
  const by = new Map(stories.map((s) => [s.id, s]));
  let now = 1_000; let together = 0; const order: string[] = [];
  for (let i = 0; i < 500; i += 1) {
    const l = launchIn(p, stories, now); const w = wakeIn(p, by, now);
    if (l === null && w === null) break;
    if (l !== null && (w === null || l <= w)) { now += l; order.push(stories[p.launched]!.id); p = step(p, { do: 'launch', story: stories[p.launched]!, now }); } else { now += w!; p = step(p, { do: 'tick', now, by }); }
    together = Math.max(together, p.flights.length);
    expect(new Set(p.flights.map((f) => f.id)).size).toBe(p.flights.length);
  }
  return { p, together, ms: now - 1_000, order };
}

describe('several stocks at once', () => {
  it('sends stocks found together along the line together, four at most, and forgets none', () => {
    const stories = ['a', 'b', 'c', 'd', 'e'].map((id, i) => refused(id, 1_000 + i * 2_000));
    const r = run(newPlayer(0), stories);
    expect(r.together).toBe(4);
    expect(r.order).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(r.p).toMatchObject({ launched: 5, flights: [] });
  });

  it('lets stocks found apart go one after the other', () => {
    expect(run(newPlayer(0), [refused('a', 0), refused('b', 600_000)]).together).toBe(1);
  });

  it('shows several fills at once, and a tapped stock alone until the user moves on', () => {
    const stories = [refused('a', 0), refused('b', 1), refused('c', 2)];
    const p = step(newPlayer(3), { do: 'again', stories, now: 5 });
    expect(p.flights).toHaveLength(3);
    const tapped = run(step(p, { do: 'tap', id: 'b', now: 10 }), stories);
    expect(tapped.p.flights).toMatchObject([{ id: 'b', kind: 'tapped', phase: 3 }]);
    expect(launchIn(tapped.p, [...stories, refused('d', 3)], 0)).toBeNull();
    expect(step(tapped.p, { do: 'live', total: 3 }).flights).toEqual([]);
  });

  it('keeps a stock where the user drags it, and Play goes back to the line', () => {
    const stories = [refused('a', 0), refused('b', 1)];
    const by = new Map(stories.map((s) => [s.id, s]));
    const held = step(newPlayer(2), { do: 'hold', id: 'a', phase: 1, now: 0 });
    expect(wakeIn(held, by, 99_999)).toBeNull();
    expect(step(held, { do: 'tick', now: 99_999, by }).flights).toMatchObject([{ id: 'a', phase: 1 }]);
    expect(step(held, { do: 'play', on: true, total: 2, now: 1 })).toMatchObject({ launched: 2, flights: [], playing: true, fast: false });
  });

  it('drops a ticket whose stock is gone from the list instead of stopping the line', () => {
    const p = step(newPlayer(1), { do: 'again', stories: [refused('x', 0)], now: 0 });
    expect(step(p, { do: 'tick', now: 1, by: new Map() }).flights).toEqual([]);
  });
});
