import { describe, expect, it } from 'vitest';
import { istDateKey, istMinutes, SESSION } from '@tradeforger/core';
import {
  defaultSession,
  entryBlock,
  nyParts,
  nyWallToMs,
  squareOffMs,
  toVirtualDaily,
  toVirtualMs,
  UsSessionCalendar,
} from './session.ts';
import { FixedClock } from '@tradeforger/core';

const cfg = { entryWindows: [{ from: '09:45', to: '11:30' }, { from: '13:30', to: '15:00' }], squareOffEt: '15:45' };

describe('New York time', () => {
  it('reads EST in winter and EDT in summer', () => {
    expect(nyParts(Date.parse('2026-12-18T14:30:00Z'))).toMatchObject({ dateKey: '2026-12-18', minutes: 9 * 60 + 30, dow: 5 });
    expect(nyParts(Date.parse('2026-07-15T13:30:00Z'))).toMatchObject({ dateKey: '2026-07-15', minutes: 9 * 60 + 30 });
  });

  it('converts a New York wall time to epoch across DST', () => {
    expect(new Date(nyWallToMs('2026-12-18', 570)).toISOString()).toBe('2026-12-18T14:30:00.000Z');
    expect(new Date(nyWallToMs('2026-07-15', 570)).toISOString()).toBe('2026-07-15T13:30:00.000Z');
    // The Monday after the March switch (8 Mar 2026).
    expect(new Date(nyWallToMs('2026-03-09', 570)).toISOString()).toBe('2026-03-09T13:30:00.000Z');
    expect(new Date(nyWallToMs('2026-03-06', 570)).toISOString()).toBe('2026-03-06T14:30:00.000Z');
  });

  it('maps 09:30 New York onto the 09:15 IST virtual open on the same date', () => {
    for (const iso of ['2026-12-18T14:30:00Z', '2026-07-15T13:30:00Z']) {
      const v = new Date(toVirtualMs(Date.parse(iso)));
      expect(istMinutes(v)).toBe(SESSION.OPEN);
      expect(istDateKey(v)).toBe(iso.slice(0, 10));
    }
    // 15:00 New York is the strategies' 14:45 cut-off.
    expect(istMinutes(new Date(toVirtualMs(Date.parse('2026-12-18T20:00:00Z'))))).toBe(SESSION.ENTRY_END);
  });

  it('keeps daily bars on their own date whatever they are stamped with', () => {
    const midnightNy = { ts: Date.parse('2026-12-17T05:00:00Z'), open: 1, high: 1, low: 1, close: 1, volume: 1 };
    expect(istDateKey(new Date(toVirtualDaily(midnightNy).ts))).toBe('2026-12-17');
  });
});

describe('session windows', () => {
  const s = defaultSession('2026-12-18');

  it('has no session on a weekend', () => {
    expect(defaultSession('2026-12-19').openMs).toBeNull();
  });

  it('allows LIVE entries only inside the windows', () => {
    expect(entryBlock(Date.parse('2026-12-18T14:32:00Z'), s, cfg)).toMatch(/opening/);
    expect(entryBlock(Date.parse('2026-12-18T14:40:00Z'), s, cfg)).toMatch(/outside entry windows/);
    expect(entryBlock(Date.parse('2026-12-18T15:00:00Z'), s, cfg)).toBeNull();
    expect(entryBlock(Date.parse('2026-12-18T17:00:00Z'), s, cfg)).toMatch(/outside/);
    expect(entryBlock(Date.parse('2026-12-18T17:00:00Z'), s, cfg, true)).toBeNull();
    expect(entryBlock(Date.parse('2026-12-18T20:40:00Z'), s, cfg, true)).toMatch(/close/);
  });

  it('squares off earlier on an early close', () => {
    expect(new Date(squareOffMs(s, cfg)!).toISOString()).toBe('2026-12-18T20:45:00.000Z');
    const early = { ...s, closeMs: nyWallToMs('2026-12-18', 13 * 60) };
    expect(new Date(squareOffMs(early, cfg)!).toISOString()).toBe('2026-12-18T17:45:00.000Z');
  });

  it('takes holidays from Upstox timings', async () => {
    const clock = new FixedClock(new Date('2026-12-25T15:00:00Z'));
    const cal = new UsSessionCalendar(clock, async () => null);
    expect(cal.isOpen()).toBe(true); // weekday default before Upstox answers
    await cal.refresh();
    expect(cal.isOpen()).toBe(false);
    expect(cal.today().source).toBe('UPSTOX');
  });
});
