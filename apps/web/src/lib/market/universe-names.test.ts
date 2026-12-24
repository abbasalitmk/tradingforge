import { describe, it, expect } from 'vitest';
import { DEFAULT_UNIVERSE } from '@tradeforger/strategy';
import { STOCKS } from './indices-snapshot.ts';

describe('DEFAULT_UNIVERSE', () => {
  // Axis Bank ran under KOTAKBANK's name until 24 Dec 2026.
  it('names every stock as NSE does', () => {
    for (const u of DEFAULT_UNIVERSE) expect(`NSE_EQ|${STOCKS[u.symbol]?.[2]}`, u.symbol).toBe(u.instrumentKey);
  });
});
