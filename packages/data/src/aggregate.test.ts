import { describe, expect, it } from 'vitest';
import { CandleAggregator, isSessionTick } from './aggregate.ts';

const at = (s: string): number => Date.parse(`${s}+05:30`);

describe('isSessionTick', () => {
  it('keeps pre-open quotes out of session candles', () => {
    // 23 Dec 2026: the 08:55 NIFTY quote (yesterday's close) became the day's first bar.
    expect(isSessionTick(at('2026-12-23T08:55:31'), at('2026-12-23T08:55:31'))).toBe(false);
    expect(isSessionTick(at('2026-12-23T09:14:59'), at('2026-12-23T09:14:59'))).toBe(false);
    expect(isSessionTick(at('2026-12-23T09:15:00'), at('2026-12-23T09:15:00'))).toBe(true);
    expect(isSessionTick(at('2026-12-23T15:29:59'), at('2026-12-23T15:29:59'))).toBe(true);
    expect(isSessionTick(at('2026-12-23T15:30:00'), at('2026-12-23T15:30:00'))).toBe(false);
  });

  it("ignores a quote stamped with yesterday's last trade", () => {
    expect(isSessionTick(at('2026-12-22T15:29:58'), at('2026-12-23T09:10:00'))).toBe(false);
  });
});

describe('volume after a gap in the ticks', () => {
  it('is not counted into the bar the ticks resume in', () => {
    const a = new CandleAggregator(5);
    const tick = (hhmm: string, volume: number) => ({ instrumentKey: 'K', ltp: 100, ltq: 7, volume, ts: at(`2026-12-23T${hhmm}:00`) });
    a.push(tick('10:00', 1_000));
    a.push(tick('10:01', 1_500));
    expect(a.push(tick('11:00', 90_000))?.volume).toBe(507);
    expect(a.push(tick('11:05', 90_400))?.volume).toBe(7); // not 88,500
    expect(a.push(tick('11:10', 90_900))?.volume).toBe(400);
  });
});
