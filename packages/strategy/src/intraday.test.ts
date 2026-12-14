import { describe, it, expect } from 'vitest';
import { FixedClock, type Candle, type Paise, paiseToRupees } from '@tradeforger/core';
import { IntradayProfile, DEFAULT_INTRADAY, ORB_SUPERTREND_15M, dailyAtr, trailStop } from './intraday.ts';
import { scoreConfluence } from './profile.ts';

/*
 * Hand-built sessions: two quiet prior days (warmup, and the same-time-of-day
 * volume baseline), then today's 09:15–09:30 opening range 99.50–100.50
 * (midpoint 100), a few inside bars, and a breakout bar closing `firstPast`
 * beyond the range edge on `volumeMultiple`× volume. The first breakout bar
 * is at 10:00 IST with the default six inside bars.
 */
const IST = 330 * 60_000;
const dayOpen = (date: string): number => Date.parse(`${date}T09:15:00Z`) - IST;
const bar = (ts: number, close: number, open: number, high: number, low: number, volume: number): Candle =>
  ({ ts, open, high, low, close, volume });

function quietDay(date: string, slotVolume?: { index: number; volume: number }): Candle[] {
  return Array.from({ length: 75 }, (_, i) => {
    const p = 100 + Math.sin(i * 0.9) * 0.3;
    return bar(dayOpen(date) + i * 300_000, p, p - 0.05, p + 0.25, p - 0.25, slotVolume?.index === i ? slotVolume.volume : 1000);
  });
}

function orbDay(o: {
  direction?: 1 | -1;
  insideBars?: number;
  breakoutBars?: number;
  firstPast?: number;
  step?: number;
  volumeMultiple?: number;
  /** Volume of the prior days' bars in the breakout bar's time slot. */
  priorSlotVolume?: number;
} = {}): Candle[] {
  const { direction: d = 1, insideBars = 6, breakoutBars = 1, firstPast = 0.2, step = 0.25, volumeMultiple = 3 } = o;
  const slot = o.priorSlotVolume ? { index: 3 + insideBars + breakoutBars - 1, volume: o.priorSlotVolume } : undefined;
  const t0 = dayOpen('2026-09-14');
  const today: Candle[] = [
    bar(t0, 100, 99.9, 100.5, 99.6, 1000),
    bar(t0 + 300_000, 100.2, 100, 100.4, 99.5, 1000),
    bar(t0 + 600_000, 99.9, 100.2, 100.3, 99.7, 1000),
  ];
  for (let k = 0; k < insideBars; k++) {
    const p = 100 + Math.sin(k * 1.3) * 0.15;
    today.push(bar(t0 + (3 + k) * 300_000, p, p - d * 0.05, p + 0.2, p - 0.2, 1000));
  }
  const edge = d === 1 ? 100.5 : 99.5;
  for (let k = 0; k < breakoutBars; k++) {
    const c = edge + d * (firstPast + k * step);
    const op = c - d * 0.4;
    today.push(bar(t0 + (3 + insideBars + k) * 300_000, c, op, Math.max(c, op) + 0.05, Math.min(c, op) - 0.05, 1000 * volumeMultiple));
  }
  return [...quietDay('2026-09-10', slot), ...quietDay('2026-09-11', slot), ...today];
}

/** `n` prior daily bars of constant range `range` around 100 → daily ATR ≈ range. */
function dailyBars(range: number, n = 20): Candle[] {
  const end = Date.parse('2026-09-14T00:00:00Z') - IST;
  return Array.from({ length: n }, (_, i) => ({
    ts: end - (n - i) * 86_400_000, open: 100, high: 100 + range / 2, low: 100 - range / 2, close: 100, volume: 1e6,
  }));
}

/** 11:00 IST — inside the entry window. */
const clock = () => new FixedClock(new Date('2026-09-14T05:30:00Z'));

const ctx = (candles: Candle[], c = clock(), higherTf: Candle[] = []) => ({
  instrumentKey: 'NSE_EQ|TEST',
  symbol: 'TEST',
  candles,
  higherTf,
  clock: c,
});

const rupees = (p: Paise): number => paiseToRupees(p);

describe('warmup', () => {
  it('emits nothing before enough bars exist', () => {
    const p = new IntradayProfile(DEFAULT_INTRADAY);
    expect(p.evaluate(ctx(orbDay().slice(-10)))).toBeNull();
  });
});

describe('session windows are enforced before any computation', () => {
  const candles = orbDay();

  it.each([
    ['09:16 IST — before entry window', '2026-09-14T03:46:00Z'],
    ['14:46 IST — after entry window', '2026-09-14T09:16:00Z'],
    ['20:00 IST — market closed', '2026-09-14T14:30:00Z'],
  ])('refuses at %s', (_label, iso) => {
    const p = new IntradayProfile(DEFAULT_INTRADAY);
    expect(p.evaluate(ctx(candles, new FixedClock(new Date(iso))))).toBeNull();
  });

  it('allows full market session (09:15–15:05 IST) when marketHoursEntry is enabled for PAPER', () => {
    const p = new IntradayProfile(DEFAULT_INTRADAY);
    expect(p.evaluate({ ...ctx(candles, new FixedClock(new Date('2026-09-14T06:20:00Z'))), marketHoursEntry: true })).not.toBeNull(); // 11:50 IST
    expect(p.evaluate({ ...ctx(candles, new FixedClock(new Date('2026-09-14T09:25:00Z'))), marketHoursEntry: true })).not.toBeNull(); // 14:55 IST
    expect(p.evaluate({ ...ctx(candles, new FixedClock(new Date('2026-09-14T03:44:00Z'))), marketHoursEntry: true })).toBeNull();     // 09:14 IST
    expect(p.evaluate({ ...ctx(candles, new FixedClock(new Date('2026-09-14T09:35:00Z'))), marketHoursEntry: true })).toBeNull();     // 15:05 IST
  });

  it('is a morning trade: no breakout bar from 10:45 IST on 5m', () => {
    const p = new IntradayProfile(DEFAULT_INTRADAY);
    // Breakout bar at 10:40 (insideBars: 14 -> fires) vs 10:45 (insideBars: 15 -> too late).
    expect(p.evaluate({ ...ctx(orbDay({ insideBars: 14 }), clock(), dailyBars(4)), marketHoursEntry: true })).not.toBeNull();
    expect(p.evaluate({ ...ctx(orbDay({ insideBars: 15 }), clock(), dailyBars(4)), marketHoursEntry: true })).toBeNull();
    expect(new IntradayProfile({ ...DEFAULT_INTRADAY, lastEntryMinute: 12 * 60 })
      .evaluate({ ...ctx(orbDay({ insideBars: 21 }), clock(), dailyBars(4)), marketHoursEntry: true })).not.toBeNull();
    // The cutoff is a parameter: 10:00 excludes the default 10:00 breakout bar.
    expect(new IntradayProfile({ ...DEFAULT_INTRADAY, lastEntryMinute: 10 * 60 }).evaluate(ctx(orbDay()))).toBeNull();
  });

  it('the 15m variant runs to 11:30 IST with the 30-min range and an opposite-end stop', () => {
    expect(ORB_SUPERTREND_15M.defaults['lastEntryMinute']).toBe(11 * 60 + 30);
    expect(ORB_SUPERTREND_15M.defaults['orbMinutes']).toBe(30);
    expect(DEFAULT_INTRADAY.lastEntryMinute).toBe(10 * 60 + 45);
  });
});

describe('opening range gating', () => {
  it('emits a long on a clean upside breakout with volume', () => {
    const s = new IntradayProfile(DEFAULT_INTRADAY).evaluate(ctx(orbDay()));
    expect(s).not.toBeNull();
    expect(s!.side).toBe('BUY');
  });

  it('emits a short on a downside breakout', () => {
    const s = new IntradayProfile(DEFAULT_INTRADAY).evaluate(ctx(orbDay({ direction: -1 })));
    expect(s).not.toBeNull();
    expect(s!.side).toBe('SELL');
  });

  it('emits nothing while price stays inside the range', () => {
    expect(new IntradayProfile(DEFAULT_INTRADAY).evaluate(ctx(orbDay({ breakoutBars: 0 })))).toBeNull();
  });

  it('does not chase: a close more than 0.5 ATR past the range is skipped', () => {
    const far = orbDay({ firstPast: 0.45 });
    expect(new IntradayProfile(DEFAULT_INTRADAY).evaluate(ctx(far))).toBeNull();
    expect(new IntradayProfile({ ...DEFAULT_INTRADAY, maxChaseAtr: 1.5 }).evaluate(ctx(far, clock(), dailyBars(4)))).not.toBeNull();
  });

  it('hard-gates the range width in daily ATR (0.15–1.0×), skipping the gate without daily bars', () => {
    const p = new IntradayProfile(DEFAULT_INTRADAY);
    const candles = orbDay(); // range width 1.0
    expect(p.evaluate(ctx(candles, clock(), dailyBars(4)))).not.toBeNull();   // 0.25× daily ATR
    expect(p.evaluate(ctx(candles, clock(), dailyBars(0.9)))).toBeNull();     // 1.11× — too wide
    expect(p.evaluate(ctx(candles, clock(), dailyBars(8)))).toBeNull();       // 0.125× — noise
    expect(p.evaluate(ctx(candles, clock(), []))).not.toBeNull();
  });

  it('reads daily ATR from prior daily bars only', () => {
    const today = { ts: Date.parse('2026-09-14T00:00:00Z') - IST, open: 100, high: 150, low: 50, close: 100, volume: 1 };
    expect(dailyAtr([...dailyBars(4), today], '2026-09-14')).toBeCloseTo(4, 6);
    expect(dailyAtr(dailyBars(4, 10), '2026-09-14')).toBeNull();
  });
});

describe('confluence requirements', () => {
  it('blocks stale breakouts, exhausted RSI and low-RVOL pokes as hard gates', () => {
    const p = new IntradayProfile(DEFAULT_INTRADAY);
    // Stale: 5 closes outside the range > freshBars 3.
    const stale = orbDay({ breakoutBars: 5, firstPast: 0.15, step: 0.02 });
    expect(p.evaluate(ctx(stale))).toBeNull();
    expect(new IntradayProfile({ ...DEFAULT_INTRADAY, freshBars: 6 }).evaluate(ctx(stale, clock(), dailyBars(4)))).not.toBeNull();
    // Low RVOL: breakout volume equal to the same slot of earlier sessions.
    expect(p.evaluate(ctx(orbDay({ volumeMultiple: 1 })))).toBeNull();
    // Extreme exhaustion: a vertical climb pushes RSI above 80 (chase/freshness relaxed to isolate RSI).
    const loose = { ...DEFAULT_INTRADAY, freshBars: 10, maxChaseAtr: 99 };
    const vertical = orbDay({ breakoutBars: 6, step: 0.5 });
    expect(new IntradayProfile({ ...loose, stopAtrMultiple: 99 } as typeof DEFAULT_INTRADAY).evaluate(ctx(vertical))).toBeNull();
    expect(new IntradayProfile({ ...loose, stopAtrMultiple: 99, rsiUpper: 101 } as typeof DEFAULT_INTRADAY).evaluate(ctx(vertical))).not.toBeNull();
  });

  it('caps RSI at 74 / 26 to avoid chasing exhausted spikes (aligned with AI consensus)', () => {
    expect(DEFAULT_INTRADAY.rsiUpper).toBe(74);
    expect(DEFAULT_INTRADAY.rsiLower).toBe(26);
    expect(ORB_SUPERTREND_15M.defaults['rsiUpper']).toBe(74);
    expect(ORB_SUPERTREND_15M.defaults['rsiLower']).toBe(26);
    // The gate is live: this breakout's RSI (~63) fails a 60 ceiling.
    expect(new IntradayProfile({ ...DEFAULT_INTRADAY, rsiUpper: 60 }).evaluate(ctx(orbDay()))).toBeNull();
  });

  it('measures RVOL against the same time of day in earlier sessions, not the trailing bars', () => {
    const p = new IntradayProfile(DEFAULT_INTRADAY);
    // 3000 shares vs 1000 in the 10:00 slot before: 3x.
    expect(p.evaluate(ctx(orbDay()))!.indicators['rvol']).toBeCloseTo(3, 6);
    // The same 3000 shares when 10:00 is usually a 5000-share slot: 0.6x → refused,
    // although it is 3x the trailing-20 average.
    expect(p.evaluate(ctx(orbDay({ priorSlotVolume: 5000 })))).toBeNull();
  });

  it('scores a higher-confidence breakout when indicators line up', () => {
    const base = new IntradayProfile({ ...DEFAULT_INTRADAY, minRelativeVolume: 0, minConfidence: 10 });
    const withRvol = new IntradayProfile({ ...DEFAULT_INTRADAY, minRelativeVolume: 1.5, minConfidence: 10 });
    expect(base.evaluate(ctx(orbDay({ volumeMultiple: 1 })))).not.toBeNull();
    expect(withRvol.evaluate(ctx(orbDay({ volumeMultiple: 1 })))).toBeNull();
    const strong = withRvol.evaluate(ctx(orbDay({ volumeMultiple: 4 })))!;
    expect(strong.reasons.some((r) => r.startsWith('RVOL'))).toBe(true);
  });

  it('a higher confidence threshold produces fewer signals', () => {
    const candles = orbDay();
    expect(new IntradayProfile({ ...DEFAULT_INTRADAY, minConfidence: 10 }).evaluate(ctx(candles))).not.toBeNull();
    expect(new IntradayProfile({ ...DEFAULT_INTRADAY, minConfidence: 99 }).evaluate(ctx(candles))).toBeNull();
  });

  it('requires hard Supertrend, VWAP, ADX and close-location gates when hardGates is enabled', () => {
    const candles = orbDay(); // ADX ~8: a sideways tape
    expect(new IntradayProfile({ ...DEFAULT_INTRADAY, minConfidence: 10 }).evaluate(ctx(candles))).not.toBeNull();
    const p = new IntradayProfile({ ...DEFAULT_INTRADAY, minAdx: 25, minConfidence: 10 }, { hardGates: true, minStopPct: 0.75 });
    expect(p.evaluate(ctx(candles))).toBeNull();
  });

  it('records which checks fired, so a trade can be explained later', () => {
    const s = new IntradayProfile(DEFAULT_INTRADAY).evaluate(ctx(orbDay()))!;
    expect(s.reasons.length).toBeGreaterThan(0);
    expect(s.reasons.some((r) => r.startsWith('ORB'))).toBe(true);
  });
});

describe('risk geometry', () => {
  it('anchors the 5m stop at the opening-range midpoint − 0.1 ATR, target at the configured R:R', () => {
    const s = new IntradayProfile({ ...DEFAULT_INTRADAY, targetRR: 2 }).evaluate(ctx(orbDay(), clock(), dailyBars(4)))!;
    expect(Math.abs(rupees(s.stopLoss) - (100 - 0.1 * s.atr))).toBeLessThanOrEqual(0.011);
    const risk = Math.abs(rupees(s.entry) - rupees(s.stopLoss));
    const reward = Math.abs(rupees(s.target) - rupees(s.entry));
    expect(reward / risk).toBeCloseTo(2, 1);
  });

  it('mirrors the midpoint stop for a short', () => {
    const s = new IntradayProfile(DEFAULT_INTRADAY).evaluate(ctx(orbDay({ direction: -1 })))!;
    expect(Math.abs(rupees(s.stopLoss) - (100 + 0.1 * s.atr))).toBeLessThanOrEqual(0.011);
  });

  it('anchors the stop at the opposite end of the range for the 30-min (15m) variant', () => {
    const p = new IntradayProfile(DEFAULT_INTRADAY, { rangeStop: 'opposite' });
    const s = p.evaluate(ctx(orbDay(), clock(), dailyBars(4)))!;
    expect(Math.abs(rupees(s.stopLoss) - (99.5 - 0.1 * s.atr))).toBeLessThanOrEqual(0.011);
  });

  it('skips the trade when the range-anchored stop is more than 0.6 daily ATR away', () => {
    const p = new IntradayProfile(DEFAULT_INTRADAY);
    // Stop distance ≈ 0.75: 0.58× of a 1.3 daily ATR (taken), 0.63× of 1.2 (skipped).
    expect(p.evaluate(ctx(orbDay(), clock(), dailyBars(1.3)))).not.toBeNull();
    expect(p.evaluate(ctx(orbDay(), clock(), dailyBars(1.2)))).toBeNull();
    // Without daily bars the bound is stopAtrMultiple × ATR (1.5 × ~0.52 ≈ 0.78).
    expect(p.evaluate(ctx(orbDay()))).not.toBeNull();
    expect(new IntradayProfile({ ...DEFAULT_INTRADAY, stopAtrMultiple: 1.25 }).evaluate(ctx(orbDay()))).toBeNull();
  });

  it('orders stop below and target above for a long', () => {
    const s = new IntradayProfile(DEFAULT_INTRADAY).evaluate(ctx(orbDay({ direction: 1 })))!;
    expect(s.stopLoss).toBeLessThan(s.entry);
    expect(s.target).toBeGreaterThan(s.entry);
  });

  it('inverts the geometry for a short', () => {
    const s = new IntradayProfile(DEFAULT_INTRADAY).evaluate(ctx(orbDay({ direction: -1 })))!;
    expect(s.stopLoss).toBeGreaterThan(s.entry);
    expect(s.target).toBeLessThan(s.entry);
  });
});

describe('determinism', () => {
  it('identical input produces an identical decision', () => {
    const candles = orbDay();
    const p = new IntradayProfile(DEFAULT_INTRADAY);
    const a = p.evaluate(ctx(candles))!;
    const b = p.evaluate(ctx(candles))!;
    // Ignore the ULID, which is time-seeded by design.
    const strip = (s: typeof a) => ({ ...s, id: '', generatedAt: 0 });
    expect(strip(a)).toEqual(strip(b));
  });

  it('skips weak upper-wick breakout candles when minCloseLoc is set', () => {
    const candles = orbDay();
    const strongProfile = new IntradayProfile(DEFAULT_INTRADAY, { minCloseLoc: 0.65 });
    expect(strongProfile.evaluate(ctx(candles))).not.toBeNull();
    // Replace the breakout bar with a shooting-star wick closing in the bottom 30% of its range.
    const last = candles[candles.length - 1]!;
    const weakWick: Candle = { ...last, open: last.close - 0.05, high: last.close + 0.9, low: last.close - 0.1 };
    const tweaked = [...candles.slice(0, -1), weakWick];
    expect(strongProfile.evaluate(ctx(tweaked))).toBeNull();
  });
});

describe('trailing stop only tightens', () => {
  const P = (r: number) => Math.round(r * 100) as Paise;

  it('raises a long stop as price advances', () => {
    expect(trailStop('BUY', P(95), P(110), 2, 1.5)).toBe(P(107));
  });

  it('never lowers a long stop when price falls back', () => {
    expect(trailStop('BUY', P(107), P(100), 2, 1.5)).toBe(P(107));
  });

  it('lowers a short stop as price falls', () => {
    expect(trailStop('SELL', P(105), P(90), 2, 1.5)).toBe(P(93));
  });

  it('never raises a short stop when price rebounds', () => {
    expect(trailStop('SELL', P(93), P(100), 2, 1.5)).toBe(P(93));
  });
});

describe('confluence scoring', () => {
  it('is the fraction of achievable weight that fired', () => {
    expect(scoreConfluence([
      { name: 'a', passed: true, weight: 3, detail: '' },
      { name: 'b', passed: false, weight: 1, detail: '' },
    ])).toBe(75);
  });
  it('handles the empty case without dividing by zero', () => {
    expect(scoreConfluence([])).toBe(0);
  });
});
