import { describe, expect, it } from 'vitest';
import { istDateKey } from './clock.ts';

describe('istDateKey', () => {
  it('gives the IST date on both sides of midnight, whatever was asked before', () => {
    const plain = (t: number): string => new Date(t + 330 * 60_000).toISOString().slice(0, 10);
    const midnight = Date.parse('2027-01-01T00:00:00+05:30');
    for (const t of [midnight - 1, midnight, midnight + 86_399_999, midnight + 86_400_000, 0, -1, midnight - 1]) expect(istDateKey(new Date(t))).toBe(plain(t));
    expect(istDateKey(new Date(midnight - 1))).toBe('2026-12-31');
    expect(() => istDateKey(new Date(NaN))).toThrow();
  });
});
