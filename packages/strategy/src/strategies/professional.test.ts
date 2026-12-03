import { describe, it, expect } from 'vitest';
import { FixedClock, type Candle } from '@tradeforger/core';
import type { StrategyDefinition } from '../definition.ts';
import { HOLY_GRAIL_15M, INSIDE_BAR_15M } from './professional.ts';

/** [open, high, low, close, volume] */
type Bar = [number, number, number, number, number];

const at15 = (date: string, i: number): number => Date.parse(`${date}T09:15:00+05:30`) + i * 900_000;
const day = (date: string, bars: readonly Bar[]): Candle[] =>
  bars.map(([open, high, low, close, volume], i) => ({ ts: at15(date, i), open, high, low, close, volume }));
const quiet = (n: number, px: number, volume = 1000): Bar[] =>
  Array.from({ length: n }, (_, i) => {
    const [o, c] = i % 2 ? [px + 0.05, px - 0.05] : [px - 0.05, px + 0.05];
    return [o, Math.max(o, c) + 0.05, Math.min(o, c) - 0.05, c, volume];
  });

/** Same, with a wider bar-to-bar swing (15-min ATR ≈ 0.6). */
const swinging = (n: number, px: number, step = 0.5, volume = 1000): Bar[] =>
  Array.from({ length: n }, (_, i) => {
    const [o, c] = i % 2 ? [px + step / 2, px - step / 2] : [px - step / 2, px + step / 2];
    return [o, Math.max(o, c) + 0.05, Math.min(o, c) - 0.05, c, volume];
  });

/** Evaluate at the close of the last 15-minute bar. */
function run(def: StrategyDefinition, candles: readonly Candle[], params?: Parameters<StrategyDefinition['create']>[0]) {
  const clock = new FixedClock(new Date(candles[candles.length - 1]!.ts + 900_000));
  return def.create(params).evaluate({ instrumentKey: 'K', symbol: 'S', candles, higherTf: [], clock });
}

describe('Inside bar at a key level', () => {
  // The session coils around VWAP ≈ 100.9. History swings ~0.6 a bar so the
  // 0.7-point mother bar is a normal bar, not a 2.4-ATR outlier whose far end
  // would be beyond the 2.5-ATR structural stop cap.
  const history = [...day('2026-01-05', swinging(25, 100.9)), ...day('2026-01-06', swinging(25, 100.9))];
  const mother: Bar = [100.6, 101.2, 100.5, 101.0, 1000];
  const inside: Bar = [100.9, 101.1, 100.7, 101.0, 800];
  const breakout: Bar = [101.0, 101.8, 100.95, 101.7, 3000];

  it('buys a close beyond the mother bar on volume, stop toward its other end', () => {
    const s = run(INSIDE_BAR_15M, [...history, ...day('2026-01-07', [...swinging(3, 100.9), mother, inside, breakout])]);
    expect(s?.side).toBe('BUY');
    expect(s!.stopLoss).toBeLessThan(s!.entry);
    expect(s!.indicators?.['triggerPrice']).toBe(101.2);
  });

  it('skips a thin breakout and a bar that is not inside', () => {
    const thin: Bar = [101.0, 101.8, 100.95, 101.7, 900];
    expect(run(INSIDE_BAR_15M, [...history, ...day('2026-01-07', [...swinging(3, 100.9), mother, inside, thin])])).toBeNull();
    const outside: Bar = [100.9, 101.3, 100.7, 101.0, 800];
    expect(run(INSIDE_BAR_15M, [...history, ...day('2026-01-07', [...swinging(3, 100.9), mother, outside, breakout])])).toBeNull();
  });

  it('scores confidence as the plain confluence score: half the weight no longer clears 60', () => {
    // A loose inside bar (0.71 of the mother), 1.3x volume, ADX < 20: only
    // EMA bias + close location pass = 4/8 = 50. The old 50 + score/2 made it 75.
    const loose: Bar = [100.75, 101.15, 100.65, 100.8, 800];
    const brk: Bar = [100.8, 101.3, 100.75, 101.28, 1300];
    const bars = [...history, ...day('2026-01-07', [...swinging(3, 100.9), mother, loose, brk])];
    expect(run(INSIDE_BAR_15M, bars)).toBeNull();
    const s = run(INSIDE_BAR_15M, bars, { minConfidence: 50 });
    expect(s?.side).toBe('BUY');
    expect(s!.confidence).toBe(50);
  });

  it('skips when the mother bar\'s far end is beyond the 2.5-ATR structural stop cap', () => {
    // Against an ultra-quiet history (ATR ≈ 0.29) the same mother bar is 2.4 ATR tall.
    const still = [...day('2026-01-05', quiet(25, 100.9)), ...day('2026-01-06', quiet(25, 100.9))];
    expect(run(INSIDE_BAR_15M, [...still, ...day('2026-01-07', [...quiet(3, 100.9), mother, inside, breakout])])).toBeNull();
  });
});

describe('Holy Grail pullback', () => {
  // A choppy uptrend (ADX ≈ 30), then today's thrust lifts ADX and makes the
  // session high; a two-bar pullback tags the 20-EMA, then the trigger.
  const choppy = (n: number, from: number): Bar[] =>
    Array.from({ length: n }, (_, i) => {
      const px = from + i * 0.12 + Math.sin(i * 1.3) * 0.6;
      return [px - 0.2, px + 0.45, px - 0.45, px + 0.2, 1000];
    });
  const thrust = (n: number, from: number, shift = 0): Bar[] =>
    Array.from({ length: n }, (_, i) => {
      const o = from + i * 0.5 + shift;
      return [o, o + 0.6, o - 0.1, o + 0.5, 1400];
    });
  const history = [...day('2026-01-05', choppy(25, 110)), ...day('2026-01-06', choppy(25, 113))];
  const base = history[history.length - 1]!.close;
  const top = base + 8 * 0.5;
  const pullback: Bar[] = [[top, top + 0.05, top - 0.9, top - 0.8, 900], [top - 0.8, top - 0.7, top - 3.24, top - 2.99, 900]];
  const trigger: Bar = [top - 2.99, top - 0.55, top - 3.09, top - 0.65, 1600];

  it('buys the first bar to break the pullback bar after a thrust, with ADX rising', () => {
    const s = run(HOLY_GRAIL_15M, [...history, ...day('2026-01-07', [...thrust(8, base), ...pullback, trigger])]);
    expect(s?.side).toBe('BUY');
    expect(s!.stopLoss).toBeLessThan(s!.entry);
    expect(s!.indicators?.['adx']).toBeGreaterThanOrEqual(30);
    // Plain confluence score (7/9), not 50 + score/2 (= 89).
    expect(s!.confidence).toBe(78);
  });

  it('skips when the pullback never reached the EMA', () => {
    const shallow: Bar[] = [[top, top + 0.05, top - 0.6, top - 0.4, 900], [top - 0.4, top - 0.2, top - 0.9, top - 0.6, 900]];
    const brk: Bar = [top - 0.6, top + 0.4, top - 0.7, top + 0.3, 1600];
    expect(run(HOLY_GRAIL_15M, [...history, ...day('2026-01-07', [...thrust(8, base), ...shallow, brk])])).toBeNull();
  });

  it('needs a thrust: the session high must be printed within 8 bars of the touch', () => {
    // Same pullback, but the session high is an opening spike 10 bars before the touch.
    const spike: Bar = [base, top + 1.5, base - 0.1, base + 0.1, 1400];
    const bars = [...history, ...day('2026-01-07', [spike, ...thrust(8, base + 0.1, -0.1), ...pullback, trigger])];
    expect(run(HOLY_GRAIL_15M, bars)).toBeNull();
    expect(run(HOLY_GRAIL_15M, bars, { thrustBars: 12 })?.side).toBe('BUY');
  });

  it('needs ADX rising into the pullback: a saturated staircase trend is refused', () => {
    // A perfect staircase pins ADX at 100, so adx[n-2] can never exceed adx[n-6].
    const stairs = (n: number, from: number): Bar[] =>
      Array.from({ length: n }, (_, i) => {
        const o = from + i * 0.4;
        return [o, o + 0.5, o - 0.1, o + 0.4, 1000];
      });
    const t = 120 + 8 * 0.4;
    const pb: Bar[] = [[t, t + 0.1, t - 2.2, t - 2.0, 800], [t - 2.0, t - 1.8, t - 4.4, t - 3.6, 800]];
    const trig: Bar = [t - 3.6, t - 1.0, t - 3.7, t - 1.2, 1500];
    const bars = [...day('2026-01-05', stairs(25, 100)), ...day('2026-01-06', stairs(25, 110)), ...day('2026-01-07', [...stairs(8, 120), ...pb, trig])];
    expect(run(HOLY_GRAIL_15M, bars, { maxStopAtr: 4 })).toBeNull();
  });
});
