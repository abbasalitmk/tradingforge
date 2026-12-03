import { describe, it, expect } from 'vitest';
import { FixedClock, paiseToRupees, type Candle, type Signal } from '@tradeforger/core';
import { sma, ema, closes } from '@tradeforger/indicators';
import type { StrategyDefinition } from '../definition.ts';
import { daily, closeOf, type Regime } from '../fixtures.ts';
import {
  VCP_BREAKOUT_SWING, POCKET_PIVOT_SWING, EPISODIC_PIVOT_SWING, DARVAS_CHANDELIER_SWING,
  VcpBreakoutProfile, DEFAULT_VCP_BREAKOUT, PocketPivotProfile, DEFAULT_POCKET_PIVOT,
} from './swingAlpha.ts';
import { RSI_MEAN_REVERSION, RsiMeanReversionProfile, DEFAULT_RSI_MEAN_REVERSION } from './rsiMeanReversion.ts';
import { DONCHIAN_BREAKOUT } from './donchianBreakout.ts';
import { ICHIMOKU_CLOUD, IchimokuProfile, DEFAULT_ICHIMOKU } from './ichimoku.ts';
import { CANDLESTICK_PATTERNS, detectPatterns, DEFAULT_CANDLESTICK } from './candlestick.ts';

/*
 * Professional-standard fixes to the daily (CNC, long-only) swing strategies:
 * structural stops that skip rather than tighten, realistic structural
 * targets, hard trend gates, and a meaningful `triggerPrice` on every signal.
 */

type Bar = [number, number, number, number, number];
const DAY = 86_400_000;
const dailySeries = (bars: readonly Bar[]): Candle[] => {
  const base = Date.parse('2025-01-01T00:00:00+05:30');
  return bars.map(([open, high, low, close, volume], i) => ({ ts: base + i * DAY, open, high, low, close, volume }));
};
const ctxOf = (candles: readonly Candle[]) => ({
  instrumentKey: 'K', symbol: 'S', candles, higherTf: [], clock: new FixedClock(new Date(candles.at(-1)!.ts + DAY)),
});
const evalAt = (def: StrategyDefinition, candles: Candle[], params?: Record<string, number>) =>
  def.create(params).evaluate(ctxOf(candles));
const rs = paiseToRupees;
const risk = (s: Signal) => Math.abs(rs(s.entry) - rs(s.stopLoss));
const reward = (s: Signal) => Math.abs(rs(s.target) - rs(s.entry));

// ───────── random-walk property checks (same markets as the catalog contract) ─────────

const up = (seed: number): Regime => ({ seed, start: 1000, drift: 0.002, vol: 0.015, volume: 1e6 });
const down = (seed: number): Regime => ({ ...up(seed), drift: -0.002 });

interface Hit { readonly s: Signal; readonly candles: readonly Candle[] }
const walks = new Map<string, Hit[]>();
/** Every signal over seeds 1–4, up and down, evaluated at each bar close. */
function hits(def: StrategyDefinition): Hit[] {
  const cached = walks.get(def.id);
  if (cached) return cached;
  const out: Hit[] = [];
  for (const seed of [1, 2, 3, 4]) {
    for (const g of [up(seed), down(seed)]) {
      const series = daily('2023-01-02', 400, g);
      const prof = def.create();
      const clock = new FixedClock(new Date(0));
      for (let i = 0; i < series.length; i++) {
        clock.set(new Date(closeOf(series[i]!, def.timeframe)));
        const candles = series.slice(Math.max(0, i - 299), i + 1);
        const s = prof.evaluate({ instrumentKey: 'K', symbol: 'S', candles, higherTf: [], clock });
        if (s) out.push({ s, candles });
      }
    }
  }
  walks.set(def.id, out);
  return out;
}

describe('every swing strategy emits a meaningful triggerPrice', () => {
  const defs = [RSI_MEAN_REVERSION, DONCHIAN_BREAKOUT, ICHIMOKU_CLOUD, CANDLESTICK_PATTERNS, POCKET_PIVOT_SWING, DARVAS_CHANDELIER_SWING];
  it.each(defs.map((d) => [d.id, d] as const))('%s', (_id, def) => {
    const all = hits(def);
    expect(all.length).toBeGreaterThan(0);
    for (const { s, candles } of all) {
      const t = s.indicators['triggerPrice'];
      expect(t).toBeDefined();
      expect(Number.isFinite(t)).toBe(true);
      const last = candles.at(-1)!;
      if (def.id === 'RSI_MEAN_REVERSION') expect(t).toBeCloseTo(last.close, 6);
      else if (def.id === 'DONCHIAN_BREAKOUT' || def.id === 'DARVAS_CHANDELIER_SWING') expect(t!).toBeLessThan(rs(s.entry)); // the pivot
      else expect(t).toBeCloseTo(last.high + 0.05, 2); // signal-bar high + a tick
    }
  });
});

describe('RSI_MEAN_REVERSION — target the prior 10-bar high, skip below 1.5R', () => {
  it('every signal targets the prior swing high, pays ≥ 1.5R and carries the wide ATR stop', () => {
    const all = hits(RSI_MEAN_REVERSION);
    expect(all.length).toBeGreaterThan(0);
    for (const { s, candles } of all) {
      const swingHigh = Math.max(...candles.slice(-11, -1).map((k) => k.high));
      expect(rs(s.target)).toBeCloseTo(swingHigh, 1);
      expect(reward(s) / risk(s)).toBeGreaterThanOrEqual(1.49);
      expect(risk(s) / s.atr).toBeCloseTo(2, 1);
    }
  });

  it('skips a shallow dip whose prior high cannot pay 1.5R instead of capping the target', () => {
    // A stretched RSI(2) washout inside a long uptrend, but the 10-day high is barely above.
    const bars: Bar[] = Array.from({ length: 230 }, (_, i): Bar => {
      const p = 100 + i * 0.3;
      return [p - 0.2, p + 1, p - 1, p, 100_000];
    });
    const top = bars.at(-1)![3];
    bars.push([top, top + 0.2, top - 1.6, top - 1.5, 100_000]);
    bars.push([top - 1.5, top - 1.3, top - 3.2, top - 3, 100_000]);
    const candles = dailySeries(bars);
    // Room to the 10-day high is about 1R of the 2-ATR stop — not a trade.
    expect(evalAt(RSI_MEAN_REVERSION, candles, { minConfidence: 40 })).toBeNull();
    // The same dip is a valid RSI(2) setup: with the R floor lowered it signals, targeting that high.
    const relaxed = new RsiMeanReversionProfile({ ...DEFAULT_RSI_MEAN_REVERSION, minConfidence: 40, minSwingRR: 0.5 }).evaluate(ctxOf(candles));
    expect(relaxed?.side).toBe('BUY');
    expect(reward(relaxed!) / risk(relaxed!)).toBeLessThan(1.5);
    expect(rs(relaxed!.target)).toBeCloseTo(Math.max(...candles.slice(-11, -1).map((k) => k.high)), 1);
  });
});

describe('DONCHIAN_BREAKOUT — trend is a hard gate', () => {
  it('every long is above a rising EMA50 and above the SMA200 when it exists', () => {
    const all = hits(DONCHIAN_BREAKOUT);
    expect(all.length).toBeGreaterThan(0);
    for (const { s, candles } of all) {
      const c = closes(candles);
      const e = ema(c, 50);
      const n = c.length;
      expect(s.side).toBe('BUY');
      expect(c[n - 1]!).toBeGreaterThan(e[n - 1]!);
      expect(e[n - 1]!).toBeGreaterThan(e[n - 6]!);
      if (n >= 200) expect(c[n - 1]!).toBeGreaterThan(sma(c, 200).at(-1)!);
    }
  });

  /** A 120-day trend at `slope` per day, a 20-day range, then a first close above it on 3x volume. */
  const channelBreak = (slope: number): Candle[] => {
    const bars: Bar[] = [];
    for (let i = 0; i < 120; i++) { const p = 150 + i * slope; bars.push([p - 0.3 * Math.sign(slope), p + 1.2, p - 1.2, p, 100_000]); }
    const base = 150 + 119 * slope;
    for (let i = 0; i < 20; i++) { const p = base + (i % 2 ? 1.5 : -1.5); bars.push([p, p + 1, p - 1, p, 100_000]); }
    bars.push([base + 1.5, base + 5.5, base + 1.2, base + 5.2, 300_000]);
    return dailySeries(bars);
  };

  it('buys the breakout out of a range in an uptrend', () => {
    expect(evalAt(DONCHIAN_BREAKOUT, channelBreak(0.4), { minConfidence: 40, minAdx: 10 })?.side).toBe('BUY');
  });

  it('refuses the same breakout under a falling EMA50 at any confidence', () => {
    const candles = channelBreak(-0.4);
    const e = ema(closes(candles), 50);
    expect(e.at(-1)!).toBeLessThan(e.at(-6)!);
    expect(evalAt(DONCHIAN_BREAKOUT, candles, { minConfidence: 40, minAdx: 10 })).toBeNull();
  });
});

describe('ICHIMOKU_CLOUD — Chikou gate, structural Kijun stop', () => {
  it('every long has a free Chikou and a Kijun stop between 1.25 and 2.5 ATR', () => {
    const all = hits(ICHIMOKU_CLOUD);
    expect(all.length).toBeGreaterThan(0);
    for (const { s, candles } of all) {
      const n = candles.length;
      const close = candles[n - 1]!.close;
      expect(close).toBeGreaterThan(candles[n - 27]!.close);
      expect(risk(s) / s.atr).toBeGreaterThanOrEqual(1.24);
      expect(risk(s) / s.atr).toBeLessThanOrEqual(2.51);
      // Structural: 0.25 ATR beyond the Kijun unless floored.
      const kijun = s.indicators['kijun']!;
      const raw = rs(s.entry) - kijun + 0.25 * s.atr;
      if (raw >= 1.25 * s.atr) expect(risk(s)).toBeCloseTo(raw, 1);
    }
  });

  it('skips (rather than tightens) a Kijun stop wider than stopAtrMultiple', () => {
    expect(ICHIMOKU_CLOUD.defaults['minStopAtr']).toBe(1.25);
    const { s, candles } = hits(ICHIMOKU_CLOUD)[0]!;
    const rawAtr = (rs(s.entry) - s.indicators['kijun']! + 0.25 * s.atr) / s.atr;
    const params = { ...DEFAULT_ICHIMOKU, minStopAtr: 0.1 };
    const ctx = ctxOf(candles);
    expect(new IchimokuProfile({ ...params, stopAtrMultiple: rawAtr + 0.05 }).evaluate(ctx)?.side).toBe('BUY');
    expect(new IchimokuProfile({ ...params, stopAtrMultiple: rawAtr - 0.05 }).evaluate(ctx)).toBeNull();
  });
});

describe('CANDLESTICK_PATTERNS — structural stop, swing-high target', () => {
  it('every signal: stop 1–2 ATR beyond the pattern; target the 20-bar high when ≥ 1.5R, else 2R', () => {
    const all = hits(CANDLESTICK_PATTERNS);
    expect(all.length).toBeGreaterThan(0);
    let swingTargets = 0;
    for (const { s, candles } of all) {
      expect(risk(s) / s.atr).toBeGreaterThanOrEqual(0.99);
      expect(risk(s) / s.atr).toBeLessThanOrEqual(2.01);
      const swingHigh = Math.max(...candles.slice(-21, -1).map((k) => k.high));
      if (s.indicators['targetFromSwing'] === 1) {
        swingTargets++;
        expect(rs(s.target)).toBeCloseTo(swingHigh, 1);
        expect(reward(s) / risk(s)).toBeGreaterThanOrEqual(1.49);
      } else {
        expect(reward(s) / risk(s)).toBeCloseTo(2, 1);
        expect(swingHigh - rs(s.entry)).toBeLessThan(1.5 * risk(s) + 0.02);
      }
    }
    expect(swingTargets).toBeGreaterThan(0);
  });

  it('three white soldiers need a decline before the first soldier', () => {
    const bar = (o: number, h: number, l: number, c: number): Candle => ({ ts: 0, open: o, high: h, low: l, close: c, volume: 1000 });
    const soldiers = [bar(100, 102.2, 99.8, 102), bar(101, 104.2, 100.8, 104), bar(103, 106.2, 102.8, 106)];
    const fell = [bar(110, 110.5, 107.5, 108), bar(108, 108.5, 105.5, 106), bar(106, 106.5, 103.5, 104), bar(104, 104.5, 101.5, 102), bar(102, 102.5, 99.5, 100)];
    const rose = [bar(90, 92.5, 89.5, 92), bar(92, 94.5, 91.5, 94), bar(94, 96.5, 93.5, 96), bar(96, 98.5, 95.5, 98), bar(98, 100.5, 97.5, 100)];
    expect(detectPatterns([...fell, ...soldiers], DEFAULT_CANDLESTICK, false, false).bullish).toContain('Three white soldiers');
    expect(detectPatterns([...rose, ...soldiers], DEFAULT_CANDLESTICK, false, false).bullish).not.toContain('Three white soldiers');
    expect(detectPatterns(soldiers, DEFAULT_CANDLESTICK, false, false).bullish).not.toContain('Three white soldiers');
  });
});

// ───────────────────────────── VCP ─────────────────────────────

/** A 10-bar swing from `hi` down to `lo` and back, in ordinary 3-point bars. */
function vWindow(hi: number, lo: number): Bar[] {
  const top = hi - 1.5, bottom = lo + 1.5;
  return Array.from({ length: 10 }, (_, i): Bar => {
    const f = i < 5 ? i / 4 : (9 - i) / 4.5; // 0 → 1 → ~0
    const c = top - (top - bottom) * f;
    return [c, c + 1.5, c - 1.5, c, 100_000];
  });
}

/**
 * 200-day Stage-2 advance, then a 30-bar base of three 10-bar contractions
 * (~12% → ~6% → ~2% deep) on drying volume, then a breakout on ~3x volume.
 */
function vcpBars(opts: { w2?: [number, number]; w3?: [number, number]; w3Volume?: number; trendBars?: number } = {}): Bar[] {
  const { w2 = [199.5, 188], w3 = [198, 194.5], w3Volume = 60_000, trendBars = 200 } = opts;
  const bars: Bar[] = [];
  for (let i = 0; i < trendBars; i++) {
    const p = 100 + i * (100 / trendBars);
    bars.push([p - 0.5, p + 2, p - 2, p, 100_000]);
  }
  bars.push(...vWindow(205.5, 180.5), ...vWindow(...w2));
  const [h3, l3] = w3;
  for (let i = 0; i < 10; i++) bars.push(i % 2 ? [h3 - 1, h3 - 0.2, l3, l3 + 0.6, w3Volume] : [l3 + 0.5, h3, l3 + 0.1, h3 - 1, w3Volume]);
  bars.push([197.5, h3 + 2.4, 197.2, h3 + 2.2, 250_000]);
  return bars;
}

describe('VCP_BREAKOUT_SWING — real contractions, full Stage-2 template', () => {
  it('buys the breakout of a three-contraction base with a structural stop under the final contraction', () => {
    const s = evalAt(VCP_BREAKOUT_SWING, dailySeries(vcpBars()));
    expect(s?.side).toBe('BUY');
    expect(s!.indicators['triggerPrice']).toBe(198);
    expect(s!.indicators['depth3']!).toBeLessThanOrEqual(0.1);
    const raw = rs(s!.entry) - 194.5 + 0.2 * s!.atr;
    expect(risk(s!)).toBeCloseTo(raw, 1);
    expect(reward(s!) / risk(s!)).toBeCloseTo(DEFAULT_VCP_BREAKOUT.targetRR, 1);
  });

  it('needs at least two successive contractions', () => {
    // Middle window as deep as the first: only one contraction.
    expect(evalAt(VCP_BREAKOUT_SWING, dailySeries(vcpBars({ w2: [205, 181] })), { minConfidence: 50 })).toBeNull();
  });

  it('needs the final contraction ≤ 10% deep and ≤ maxContractionRatio of the base', () => {
    const loose = { ...DEFAULT_VCP_BREAKOUT, contractionStep: 1, maxContractionRatio: 1, maxStopPct: 100, maxStopAtr: 100, minConfidence: 0 };
    const candles = dailySeries(vcpBars({ w2: [205, 181], w3: [198, 176] }));
    const ctx = { instrumentKey: 'K', symbol: 'S', candles, higherTf: [], clock: new FixedClock(new Date(candles.at(-1)!.ts + DAY)) };
    expect(new VcpBreakoutProfile(loose).evaluate(ctx)).toBeNull();
    // An 11%-deep "pivot" passes only once the depth cap is lifted past it.
    expect(new VcpBreakoutProfile({ ...loose, maxFinalDepthPct: 12 }).evaluate(ctx)?.side).toBe('BUY');
    // ...and the default 0.5 base ratio refuses it as well.
    expect(new VcpBreakoutProfile({ ...loose, maxFinalDepthPct: 12, maxContractionRatio: 0.5 }).evaluate(ctx)).toBeNull();
  });

  it('makes volume dry-up a hard gate', () => {
    expect(evalAt(VCP_BREAKOUT_SWING, dailySeries(vcpBars({ w3Volume: 120_000 })), { minConfidence: 50 })).toBeNull();
  });

  it('requires the SMA200 history (a rising SMA200 needs 221 bars)', () => {
    expect(new VcpBreakoutProfile().warmupBars).toBe(221);
    expect(evalAt(VCP_BREAKOUT_SWING, dailySeries(vcpBars({ trendBars: 150 })))).toBeNull();
  });

  it('skips a base whose low is more than maxStopAtr ATRs away', () => {
    const tight = new VcpBreakoutProfile({ ...DEFAULT_VCP_BREAKOUT, maxStopAtr: 1 });
    const candles = dailySeries(vcpBars());
    expect(tight.evaluate({ instrumentKey: 'K', symbol: 'S', candles, higherTf: [], clock: new FixedClock(new Date(candles.at(-1)!.ts + DAY)) })).toBeNull();
  });
});

// ───────────────────────────── Episodic pivot ─────────────────────────────

/**
 * 70 quiet days drifting up ~12% (or, with `runUp`, a ~49% run off a 75 low),
 * then a catalyst gap opening at `gapOpen` on 4.2x volume, closing near its high.
 */
function epBars(opts: { gapOpen?: number; runUp?: boolean } = {}): Bar[] {
  const { gapOpen = 121.5, runUp = false } = opts;
  const bars: Bar[] = Array.from({ length: 70 }, (_, i): Bar => {
    const p = runUp
      ? 75 + Math.max(0, i - 10) * 0.6
      : 100 + i * 0.17 + (i % 3 === 0 ? -0.5 : 0.3);
    return [p - 0.5, p + 1.0, p - 1.0, p, 100_000];
  });
  const shift = gapOpen - 121.5;
  bars.push([gapOpen, 126.5 + shift, 120.8 + shift, 125.8 + shift, 420_000]);
  return bars;
}

describe('EPISODIC_PIVOT_SWING — big gap, no prior run, skip a wide stop', () => {
  it('buys an ≥ 8% catalyst gap on heavy volume from a quiet base', () => {
    const s = evalAt(EPISODIC_PIVOT_SWING, dailySeries(epBars()));
    expect(s?.side).toBe('BUY');
    expect(s!.indicators['gapPct']!).toBeGreaterThanOrEqual(8);
    expect(s!.indicators['triggerPrice']).toBeCloseTo(126.55, 2);
  });

  it('ignores a gap under 8%', () => {
    expect(evalAt(EPISODIC_PIVOT_SWING, dailySeries(epBars({ gapOpen: 118 })))).toBeNull();
  });

  it('ignores a gap after a > 30% run in the prior 60 bars', () => {
    const bars = epBars({ runUp: true });
    const s = evalAt(EPISODIC_PIVOT_SWING, dailySeries(bars), { maxPriorRunPct: 50 });
    expect(evalAt(EPISODIC_PIVOT_SWING, dailySeries(bars))).toBeNull();
    // Same tape is tradeable when the run limit is relaxed — the run is what rejected it.
    expect(s?.side).toBe('BUY');
  });

  it('skips the trade when the gap-day low is beyond maxStopAtr', () => {
    expect(evalAt(EPISODIC_PIVOT_SWING, dailySeries(epBars()), { maxStopAtr: 2 })?.side).toBe('BUY');
    const wide = dailySeries(epBars());
    const last = wide.at(-1)!;
    wide[wide.length - 1] = { ...last, low: last.low - 4 };
    expect(evalAt(EPISODIC_PIVOT_SWING, wide, { maxStopAtr: 2 })).toBeNull();
  });
});

// ───────────────────────── Pocket pivot, Darvas ─────────────────────────

function pocketBars(): Bar[] {
  const bars: Bar[] = [];
  for (let i = 0; i < 65; i++) {
    const p = 100 + i * 0.5 + Math.sin(i * 0.6) * 2.0;
    bars.push([p - 0.5, p + 1.4, p - 1.4, p, 100_000]);
  }
  bars.push([131.5, 132.0, 128.5, 129.0, 110_000]);
  bars.push([129.0, 129.5, 126.5, 127.0, 120_000]);
  bars.push([127.2, 131.0, 126.8, 130.6, 220_000]);
  return bars;
}

describe('POCKET_PIVOT_SWING', () => {
  it('confirms through the pivot-day high and skips a stop beyond maxStopAtr', () => {
    const candles = dailySeries(pocketBars());
    const s = evalAt(POCKET_PIVOT_SWING, candles);
    expect(s?.side).toBe('BUY');
    expect(s!.indicators['triggerPrice']).toBe(131.05);
    const tight = new PocketPivotProfile({ ...DEFAULT_POCKET_PIVOT, maxStopAtr: 0.5, minStopAtr: 0.25 });
    expect(tight.evaluate({ instrumentKey: 'K', symbol: 'S', candles, higherTf: [], clock: new FixedClock(new Date(candles.at(-1)!.ts + DAY)) })).toBeNull();
  });
});

describe('DARVAS_CHANDELIER_SWING', () => {
  it('keeps the 2.8-ATR initial stop with a realistic 3R target (trail is engine-side)', () => {
    const all = hits(DARVAS_CHANDELIER_SWING);
    expect(all.length).toBeGreaterThan(0);
    for (const { s } of all) {
      expect(risk(s) / s.atr).toBeCloseTo(2.8, 1);
      expect(reward(s) / risk(s)).toBeCloseTo(3, 1);
    }
    expect(DARVAS_CHANDELIER_SWING.description).toMatch(/engine/i);
  });
});

// ───────────────────────────── long-only ─────────────────────────────

describe('swing strategies are long-only: allowShort is not tunable', () => {
  it.each([RSI_MEAN_REVERSION, DONCHIAN_BREAKOUT, ICHIMOKU_CLOUD, CANDLESTICK_PATTERNS].map((d) => [d.id, d] as const))('%s', (_id, def) => {
    expect(def.bounds['allowShort']).toBeUndefined();
    expect(def.defaults['allowShort']).toBe(0);
    // An optimizer passing allowShort: 1 cannot turn shorts on.
    const series = daily('2023-01-02', 400, down(2));
    const prof = def.create({ allowShort: 1 });
    const clock = new FixedClock(new Date(0));
    for (let i = 0; i < series.length; i++) {
      clock.set(new Date(closeOf(series[i]!, def.timeframe)));
      const s = prof.evaluate({ instrumentKey: 'K', symbol: 'S', candles: series.slice(Math.max(0, i - 299), i + 1), higherTf: [], clock });
      if (s) expect(s.side).toBe('BUY');
    }
  });
});
