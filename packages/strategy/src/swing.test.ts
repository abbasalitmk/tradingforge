import { describe, it, expect } from 'vitest';
import { FixedClock, type Candle, paiseToRupees } from '@tradeforger/core';
import { sma, ema } from '@tradeforger/indicators';
import { SwingProfile, DEFAULT_SWING } from './swing.ts';

/**
 * A steady daily uptrend (slow enough that the EMA50 stays within ~2 ATR of
 * price) ending in a light-volume pullback of `pullbackBars` bars and one
 * up close that turns the MACD histogram back up. `spikeHigh` lifts the high
 * of the bar 10 sessions back — a prior swing high to aim for.
 */
function synthesizeDailyCandles(opts: {
  bars: number;
  trend?: 'bull' | 'bear' | 'flat';
  slope?: number;
  pullbackBars?: number;
  pullbackStep?: number;
  pullbackVolume?: number;
  spikeHigh?: number;
}): Candle[] {
  const { bars, trend = 'bull', slope = 0.2, pullbackBars = 4, pullbackStep = 0.5, pullbackVolume = 1000, spikeHigh = 0 } = opts;
  const base = new Date('2025-01-01T00:00:00Z').getTime();
  const dayMs = 24 * 60 * 60 * 1000;
  const out: Candle[] = [];
  let price = 160;

  for (let i = 0; i < bars; i++) {
    const fromEnd = bars - 1 - i;
    const inPullback = fromEnd >= 1 && fromEnd <= pullbackBars;
    if (trend === 'bull') {
      if (fromEnd === 0) price += 1;
      else if (inPullback) price -= pullbackStep;
      else price += slope;
    } else if (trend === 'bear') {
      price -= slope;
    } else {
      price += (i % 2 === 0 ? 0.4 : -0.4);
    }

    const quiet = trend === 'bull' && (inPullback || fromEnd === 0);
    out.push({
      ts: base + i * dayMs,
      open: price - 0.5,
      high: price + 1.5 + (fromEnd === 10 ? spikeHigh : 0),
      low: price - 1.5,
      close: price,
      volume: quiet ? pullbackVolume : 1500,
    });
  }
  return out;
}

const clock = () => new FixedClock(new Date('2026-06-01T10:00:00Z'));

const makeCtx = (candles: Candle[]) => ({
  instrumentKey: 'NSE_EQ|INFY',
  symbol: 'INFY',
  candles,
  higherTf: [],
  clock: clock(),
});

const rs = paiseToRupees;

describe('SwingProfile', () => {
  it('returns null if warmup bars are insufficient', () => {
    const profile = new SwingProfile();
    // 220 bars: one short of SMA200 + its 21-bar slope.
    expect(profile.warmupBars).toBe(221);
    const candles = synthesizeDailyCandles({ bars: 220 });
    expect(profile.evaluate(makeCtx(candles))).toBeNull();
  });

  it('generates a BUY swing signal on a confirmed bullish trend pullback', () => {
    const profile = new SwingProfile();
    const candles = synthesizeDailyCandles({ bars: 240 });
    const signal = profile.evaluate(makeCtx(candles));

    expect(signal).not.toBeNull();
    if (!signal) return;

    expect(signal.style).toBe('SWING');
    expect(signal.side).toBe('BUY');
    expect(signal.symbol).toBe('INFY');
    expect(signal.stopLoss).toBeLessThan(signal.entry);
    expect(signal.target).toBeGreaterThan(signal.entry);
    expect(signal.reasons.some((r) => r.includes('MACD histogram turning up'))).toBe(true);
    expect(signal.reasons.some((r) => r.includes('drying up'))).toBe(true);
    // Trigger: the signal bar's high + a tick.
    expect(signal.indicators['triggerPrice']).toBeCloseTo(candles.at(-1)!.high + 0.05, 2);
  });

  it('puts the stop under the pullback low and the EMA50, with a 0.25 ATR buffer (≥ 1 ATR, ≤ 2 ATR)', () => {
    const candles = synthesizeDailyCandles({ bars: 240 });
    const signal = new SwingProfile().evaluate(makeCtx(candles))!;
    const atr = signal.atr;
    const c = candles.map((k) => k.close);
    const ema50 = ema(c, 50).at(-1)!;
    const low5 = Math.min(...candles.slice(-5).map((k) => k.low));
    const raw = rs(signal.entry) - Math.min(low5, ema50) + 0.25 * atr;
    const risk = rs(signal.entry) - rs(signal.stopLoss);
    expect(raw).toBeGreaterThan(atr); // structural, not the floor
    expect(risk).toBeCloseTo(raw, 1);
    expect(risk / atr).toBeLessThanOrEqual(2.001);
  });

  it('targets 2R when the prior 20-bar high is nearer than 1.5R', () => {
    const candles = synthesizeDailyCandles({ bars: 240 });
    const signal = new SwingProfile().evaluate(makeCtx(candles))!;
    const risk = rs(signal.entry) - rs(signal.stopLoss);
    const reward = rs(signal.target) - rs(signal.entry);
    expect(signal.indicators['targetFromSwing']).toBe(0);
    expect(reward / risk).toBeCloseTo(DEFAULT_SWING.targetRR, 1);
  });

  it('targets the prior 20-bar swing high when it pays at least 1.5R', () => {
    const candles = synthesizeDailyCandles({ bars: 240, spikeHigh: 9 });
    const signal = new SwingProfile().evaluate(makeCtx(candles));
    expect(signal).not.toBeNull();
    const swingHigh = Math.max(...candles.slice(-21, -1).map((k) => k.high));
    const risk = rs(signal!.entry) - rs(signal!.stopLoss);
    expect(signal!.indicators['targetFromSwing']).toBe(1);
    expect(rs(signal!.target)).toBeCloseTo(swingHigh, 1);
    expect((rs(signal!.target) - rs(signal!.entry)) / risk).toBeGreaterThanOrEqual(1.5);
  });

  it('skips the trade when the structural stop is wider than stopAtrMultiple ATRs', () => {
    const candles = synthesizeDailyCandles({ bars: 240 });
    expect(new SwingProfile({ ...DEFAULT_SWING, stopAtrMultiple: 1 }).evaluate(makeCtx(candles))).toBeNull();
  });

  it('does not count heavy pullback volume as participation', () => {
    const quiet = new SwingProfile().evaluate(makeCtx(synthesizeDailyCandles({ bars: 240 })))!;
    const loud = new SwingProfile({ ...DEFAULT_SWING, minConfidence: 0 })
      .evaluate(makeCtx(synthesizeDailyCandles({ bars: 240, pullbackVolume: 3000 })));
    expect(loud).not.toBeNull();
    expect(loud!.confidence).toBeLessThan(quiet.confidence);
  });

  it('requires a close above the SMA200', () => {
    const loose = new SwingProfile({ ...DEFAULT_SWING, minConfidence: 0, minAdx: 0 });
    const candles = synthesizeDailyCandles({ bars: 240 });
    expect(loose.evaluate(makeCtx(candles))).not.toBeNull();
    // Lift bars 130–200 sessions back: the SMA200 now sits above price, while
    // the EMAs (which have all but forgotten those bars) still show the trend.
    const n = candles.length;
    const lifted = candles.map((k, i) => (i >= n - 200 && i < n - 130
      ? { ...k, open: k.open + 80, high: k.high + 80, low: k.low + 80, close: k.close + 80 }
      : k));
    const c = lifted.map((k) => k.close);
    expect(c.at(-1)!).toBeLessThan(sma(c, 200).at(-1)!);
    const e20 = ema(c, 20).at(-1)!, e50 = ema(c, 50).at(-1)!;
    expect((e20 - e50) / e50).toBeGreaterThan(0.01);
    expect(loose.evaluate(makeCtx(lifted))).toBeNull();
  });

  it('rejects flat non-trending markets', () => {
    const profile = new SwingProfile();
    const candles = synthesizeDailyCandles({ bars: 240, trend: 'flat' });
    const signal = profile.evaluate(makeCtx(candles));
    expect(signal).toBeNull();
  });
});
