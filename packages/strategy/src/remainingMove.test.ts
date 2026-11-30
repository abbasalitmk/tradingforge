import { describe, expect, it } from 'vitest';
import { remainingMoveAtr, DEFAULT_MOVE_TABLE } from './remainingMove.ts';

describe('remaining intraday move', () => {
  it('shrinks through the day and reads the side and distance from the open', () => {
    const at = (minutes: number) => remainingMoveAtr('BUY', 100, 100, 4, minutes, 50)!;
    expect(at(600)).toBeGreaterThan(at(720));
    expect(at(720)).toBeGreaterThan(at(870));
    // A long 1.2 ATR above the open and a short 1.2 ATR below it sit in the same bin.
    expect(remainingMoveAtr('BUY', 104.8, 100, 4, 600, 50)).toBe(remainingMoveAtr('SELL', 95.2, 100, 4, 600, 50));
    // Reached on fewer days means further.
    expect(remainingMoveAtr('BUY', 100, 100, 4, 600, 30)!).toBeGreaterThan(remainingMoveAtr('BUY', 100, 100, 4, 600, 60)!);
  });

  it('is null outside the table hours, for an unknown quantile, or without an ATR', () => {
    expect(remainingMoveAtr('BUY', 100, 100, 4, 540, 50)).toBeNull();
    expect(remainingMoveAtr('BUY', 100, 100, 4, 600, 55)).toBeNull();
    expect(remainingMoveAtr('BUY', 100, 100, 0, 600, 50)).toBeNull();
    expect(DEFAULT_MOVE_TABLE.table.every((row) => row.every((c) => c !== null))).toBe(true);
  });
});
