import { describe, it, expect } from 'vitest';
import { buildLabel } from './build.ts';

describe('buildLabel', () => {
  it('shows the number and the deploy time in India', () => {
    expect(buildLabel({ number: '208', at: '2026-12-28T16:45:00Z' })).toBe('Build 208 · 28 Dec, 22:15');
    expect(buildLabel({ number: '209', at: '2026-12-28T19:00:00Z' })).toBe('Build 209 · 29 Dec, 00:30');
  });
  it('leaves out what is missing', () => {
    expect(buildLabel({ number: '208', at: 'x' })).toBe('Build 208');
    for (const b of [null, {}, { number: null, at: null }, { number: 'abc' }, { number: '0' }]) expect(buildLabel(b)).toBeNull();
  });
});
