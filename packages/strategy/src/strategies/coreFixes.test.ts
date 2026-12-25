import { describe, it, expect } from 'vitest';
import { FixedClock, paiseToRupees, istMinutes, SESSION, type Candle, type Signal } from '@tradeforger/core';
import { closes, ema } from '@tradeforger/indicators';
import { clampParams, type Params, type StrategyDefinition } from '../definition.ts';
import { completeBars15 } from '../bias.ts';
import { intraday, closeOf, type Regime } from '../fixtures.ts';
import { SUPERTREND_MOMENTUM } from './supertrendMomentum.ts';
import { GMMA_TREND } from './gmma.ts';
import { TECHNICAL_COMPOSITE } from './technicalComposite.ts';
import { PDH_PDL_CPR } from './pdhCpr.ts';
import { EMA_CROSS, EMA_CROSS_9_21_15M } from './emaCross.ts';
import { BB_SQUEEZE_BREAKOUT } from './bbSqueeze.ts';
import { VWAP_PULLBACK } from './vwapPullback.ts';
import { GAP_AND_GO } from './gapAndGo.ts';
import { ORB_SUPERTREND_15M } from '../intraday.ts';
import { ORB_SUPERTREND } from '../catalog.ts';

/*
 * Structural-stop and trigger fixes (3 Dec 2026 audit). Two kinds of test:
 * property checks over every signal a strategy fires on the seeded random-walk
 * markets (the stop sits exactly where the structure says, and a tighter
 * max-stop turns exactly the too-wide ones into skips), and hand-built
 * scenarios for the triggers.
 */

interface Hit { readonly candles: readonly Candle[]; readonly at: number; readonly s: Signal }

const regime = (seed: number, dir: 1 | -1, tf: '5m' | '15m'): Regime =>
  ({ seed, start: 1000, drift: dir * (tf === '15m' ? 0.00035 : 0.0004), vol: 0.003, volume: 20_000 });

function evalAt(def: StrategyDefinition, h: Pick<Hit, 'candles' | 'at'>, params?: Params): Signal | null {
  return def.create(params ? clampParams(def, params) : undefined)
    .evaluate({ instrumentKey: 'NSE_EQ|T', symbol: 'T', candles: h.candles, higherTf: [], clock: new FixedClock(new Date(h.at)) });
}

const hitCache = new Map<string, Hit[]>();
/** Every signal the default strategy fires, over a few seeds and both drifts. */
function hits(def: StrategyDefinition, seeds = [1, 2, 3, 4]): Hit[] {
  const key = `${def.id}|${seeds.join(',')}`;
  const cached = hitCache.get(key);
  if (cached) return cached;
  const tf = def.timeframe as '5m' | '15m';
  const out: Hit[] = [];
  for (const seed of seeds) {
    for (const dir of [1, -1] as const) {
      const b5 = intraday('2026-01-05', tf === '15m' ? 35 : 8, regime(seed, dir, tf));
      const series = tf === '15m' ? completeBars15(b5) : b5;
      const prof = def.create();
      for (let i = 0; i < series.length; i++) {
        const candles = series.slice(Math.max(0, i - 299), i + 1);
        const at = closeOf(series[i]!, tf);
        const s = prof.evaluate({ instrumentKey: 'NSE_EQ|T', symbol: 'T', candles, higherTf: [], clock: new FixedClock(new Date(at)) });
        if (s) out.push({ candles, at, s });
      }
    }
  }
  hitCache.set(key, out);
  return out;
}

const dirOf = (s: Signal): 1 | -1 => (s.side === 'BUY' ? 1 : -1);
const entryOf = (s: Signal): number => paiseToRupees(s.entry);
const stopDist = (s: Signal): number => Math.abs(paiseToRupees(s.entry) - paiseToRupees(s.stopLoss));
const ind = (s: Signal, k: string): number => {
  const v = s.indicators[k];
  expect(v, k).toBeTypeOf('number');
  return v as number;
};

/**
 * The stop is max(minAtr × ATR, raw) with raw ≤ maxAtr × ATR, and re-running
 * the same bar with a tighter max skips exactly the signals whose raw
 * structure is beyond it.
 */
function checkStructuralStop(
  def: StrategyDefinition, raw: (s: Signal) => number, minAtr: number, maxAtr: number,
  tighter: Params, tighterMax: number, atrBasis: (s: Signal) => number = (s) => s.atr,
): void {
  const all = hits(def);
  expect(all.length, `${def.id} fires on the fixtures`).toBeGreaterThan(0);
  let skipped = 0;
  for (const h of all) {
    const basis = atrBasis(h.s);
    const r = raw(h.s);
    expect(r).toBeLessThanOrEqual(maxAtr * basis + 1e-9);
    expect(Math.abs(stopDist(h.s) - Math.max(minAtr * basis, r))).toBeLessThanOrEqual(0.011);
    const again = evalAt(def, h, { ...def.defaults, ...tighter });
    if (r > tighterMax * basis + 0.005) {
      expect(again, `${def.id} skips structure beyond ${tighterMax} ATR`).toBeNull();
      skipped++;
    } else if (r < tighterMax * basis - 0.005) {
      expect(again).not.toBeNull();
    }
  }
  // Keeps the property meaningful: at least one signal was too wide for the tighter max.
  expect(skipped, `${def.id}: some structure beyond the tighter max`).toBeGreaterThan(0);
}

describe('SUPERTREND_MOMENTUM — stop beyond the Supertrend line', () => {
  it('puts the stop 0.1 ATR beyond the line and skips lines further than the max', () => {
    checkStructuralStop(
      SUPERTREND_MOMENTUM,
      (s) => (entryOf(s) - ind(s, 'supertrend')) * dirOf(s) + 0.1 * s.atr,
      0.5, 3.5, { stopAtrMultiple: 1.5 }, 1.5,
    );
  });
});

describe('SUPERTREND_MOMENTUM / EMA_CROSS — no moving line passes for a breakout level', () => {
  it('names no trigger, so the chase check measures from the signal close', () => {
    for (const def of [SUPERTREND_MOMENTUM, EMA_CROSS, EMA_CROSS_9_21_15M]) {
      expect(hits(def).length).toBeGreaterThan(0);
      for (const h of hits(def)) expect(h.s.indicators['triggerPrice']).toBeUndefined();
    }
  });
});

describe('TECHNICAL_COMPOSITE — vote-only with a swing stop', () => {
  it('is vote-only: it may agree or disagree in the ensemble but never lead', () => {
    expect(TECHNICAL_COMPOSITE.voteOnly).toBe(true);
  });

  it('puts the stop 0.1 ATR beyond the 6-bar swing and skips swings beyond 2.5 ATR', () => {
    checkStructuralStop(
      TECHNICAL_COMPOSITE,
      (s) => (entryOf(s) - ind(s, 'swing')) * dirOf(s) + 0.1 * s.atr,
      1, 2.5, { stopAtrMultiple: 1.5 }, 1.5,
    );
  });
});

describe('EMA_CROSS_9_21 / _15M — pullback stop and extension cap', () => {
  for (const def of [EMA_CROSS, EMA_CROSS_9_21_15M]) {
    it(`${def.id}: stop beyond the pullback since EMA9 crossed EMA21, never more than 1 ATR extended`, () => {
      const minAtr = def.defaults['minStopAtr']!;
      for (const h of hits(def)) {
        const d = dirOf(h.s);
        expect((entryOf(h.s) - ind(h.s, 'emaSlow')) * d).toBeLessThanOrEqual(1.0 * h.s.atr + 0.01);
        const raw = (entryOf(h.s) - ind(h.s, 'swing')) * d + 0.1 * h.s.atr;
        expect(raw).toBeLessThanOrEqual(2.5 * h.s.atr + 1e-9);
        expect(Math.abs(stopDist(h.s) - Math.max(minAtr * h.s.atr, raw))).toBeLessThanOrEqual(0.011);
      }
    });
  }

  it('the swing is the extreme of every bar since EMA9 crossed to the other side (up to 12 bars)', () => {
    const all = [...hits(EMA_CROSS), ...hits(EMA_CROSS_9_21_15M)];
    expect(all.length).toBeGreaterThan(0);
    for (const h of all) {
      const d = dirOf(h.s);
      const c = closes(h.candles);
      const fast = ema(c, 9), slow = ema(c, 21);
      const n = h.candles.length;
      let from = n - 2;
      while (from - 1 >= n - 12 && (fast[from - 1]! - slow[from - 1]!) * d <= 0) from--;
      // Same session only: the earliest bar the stop may use.
      const day = new Date(h.candles[n - 1]!.ts + 330 * 60_000).toISOString().slice(0, 10);
      while (new Date(h.candles[from]!.ts + 330 * 60_000).toISOString().slice(0, 10) !== day) from++;
      const window = h.candles.slice(from);
      const expected = d === 1 ? Math.min(...window.map((b) => b.low)) : Math.max(...window.map((b) => b.high));
      expect(ind(h.s, 'swing')).toBeCloseTo(expected, 6);
    }
  });

  it('skips a cross bar more than maxExtensionAtr from EMA21', () => {
    let skipped = 0;
    for (const h of [...hits(EMA_CROSS), ...hits(EMA_CROSS_9_21_15M)]) {
      const ext = (entryOf(h.s) - ind(h.s, 'emaSlow')) * dirOf(h.s);
      const def = h.s.strategyId === EMA_CROSS.id ? EMA_CROSS : EMA_CROSS_9_21_15M;
      const again = evalAt(def, h, { ...def.defaults, maxExtensionAtr: 0.5 });
      if (ext > 0.5 * h.s.atr + 0.01) { expect(again).toBeNull(); skipped++; }
    }
    expect(skipped).toBeGreaterThan(0);
  });
});

describe('BB_SQUEEZE_BREAKOUT — stop beyond the squeeze box', () => {
  it('puts the stop 0.1 ATR beyond the consolidation extreme, skipping boxes beyond 2× the stop ATR basis', () => {
    // The stop basis is max(ATR14, ATR50); recover it from the stop when the box is inside the floor.
    const all = hits(BB_SQUEEZE_BREAKOUT);
    expect(all.length).toBeGreaterThan(0);
    for (const h of all) {
      const raw = (entryOf(h.s) - ind(h.s, 'squeezeBoxExtreme')) * dirOf(h.s) + 0.1 * h.s.atr;
      // The stop is the box (or the 0.5-ATR-basis floor), never less than the box.
      expect(stopDist(h.s)).toBeGreaterThanOrEqual(raw - 0.011);
      if (stopDist(h.s) > raw + 0.011) expect(stopDist(h.s)).toBeGreaterThanOrEqual(0.5 * h.s.atr - 0.011);
      // Box wider than 1.25× basis ⇒ a 1.25 max skips it (basis ≥ ATR14).
      const again = evalAt(BB_SQUEEZE_BREAKOUT, h, { ...BB_SQUEEZE_BREAKOUT.defaults, stopAtrMultiple: 1.25 });
      if (raw > 2 * 1.25 * h.s.atr) expect(again).toBeNull();
      if (again) expect(stopDist(again)).toBeCloseTo(stopDist(h.s), 2);
    }
  });
});

describe('VWAP_PULLBACK — structural stop', () => {
  it('puts the stop beyond both the pullback extreme and VWAP, skipping structure beyond the max', () => {
    checkStructuralStop(
      VWAP_PULLBACK,
      (s) => Math.max((entryOf(s) - ind(s, 'pullbackExtreme')) * dirOf(s), (entryOf(s) - ind(s, 'vwap')) * dirOf(s))
        + VWAP_PULLBACK.defaults['stopBufferAtr']! * s.atr,
      VWAP_PULLBACK.defaults['minStopAtr']!, VWAP_PULLBACK.defaults['maxStopAtr']!,
      { maxStopAtr: 1.5 }, 1.5,
    );
  });
});

describe('GMMA_TREND — pullback entry', () => {
  it('fires only after the trader ribbon pulled back to the investor ribbon, with a structural stop', () => {
    const all = hits(GMMA_TREND, [1, 2, 3, 4, 5, 6]);
    expect(all.length).toBeGreaterThan(0);
    for (const h of all) {
      const d = dirOf(h.s);
      expect(ind(h.s, 'barsSincePullback')).toBeGreaterThanOrEqual(1);
      // Trigger: closed beyond the previous bar's extreme.
      const prev = h.candles[h.candles.length - 2]!;
      expect((entryOf(h.s) - (d === 1 ? prev.high : prev.low)) * d).toBeGreaterThan(0);
      const raw = (entryOf(h.s) - ind(h.s, 'stopAnchor')) * d + 0.25 * h.s.atr;
      expect(raw).toBeLessThanOrEqual(2.5 * h.s.atr + 1e-9);
      expect(Math.abs(stopDist(h.s) - Math.max(0.75 * h.s.atr, raw))).toBeLessThanOrEqual(0.011);
    }
  });
});

describe('GMMA_TREND — hand-built pullback scenario', () => {
  const IST = 330 * 60_000;
  const t = (date: string, i: number): number => Date.parse(`${date}T09:15:00Z`) - IST + i * 300_000;
  const bar = (ts: number, o: number, c: number, v: number, w = 0.05): Candle =>
    ({ ts, open: o, close: c, high: Math.max(o, c) + w, low: Math.min(o, c) - w, volume: v });

  /**
   * Two flat days, then a 30-bar rally (heavy volume while the ribbons split),
   * a `pullback`-bar drift back of 0.1/bar, and a trigger bar +0.3 on 3x volume.
   */
  function scenario(pullback: number): Candle[] {
    const out: Candle[] = [];
    for (const d of ['2026-09-10', '2026-09-11']) {
      for (let i = 0; i < 75; i++) { const p = 100 + Math.sin(i * 0.9) * 0.3; out.push(bar(t(d, i), p - 0.05, p, 1000, 0.2)); }
    }
    let p = 100, i = 0;
    for (let k = 0; k < 30; k++, i++) { const o = p; p += 0.08; out.push(bar(t('2026-09-14', i), o, p, k < 12 ? 2500 : 1000)); }
    for (let k = 0; k < pullback; k++, i++) { const o = p; p -= 0.1; out.push(bar(t('2026-09-14', i), o, p, 800)); }
    out.push(bar(t('2026-09-14', i), p, p + 0.3, 3000));
    return out;
  }
  const signalsToday = (all: Candle[]): Array<{ i: number; s: Signal }> => {
    const out: Array<{ i: number; s: Signal }> = [];
    const prof = GMMA_TREND.create();
    for (let j = 150; j < all.length; j++) {
      const s = prof.evaluate({
        instrumentKey: 'NSE_EQ|T', symbol: 'T', candles: all.slice(0, j + 1), higherTf: [],
        clock: new FixedClock(new Date(all[j]!.ts + 300_000)), marketHoursEntry: true,
      });
      if (s) out.push({ i: j - 150, s });
    }
    return out;
  };

  it('does not buy the fresh separation; buys the first higher close after the pullback to the investor ribbon', () => {
    const fired = signalsToday(scenario(8));
    // Only the trigger bar (today's bar 38), never during the rally that split the ribbons.
    expect(fired.map((f) => f.i)).toEqual([38]);
    expect(fired[0]!.s.side).toBe('BUY');
  });

  it('needs the pullback to reach within 0.5 ATR of the investor ribbon', () => {
    // Pullback stops ~0.9 ATR short of the long ribbon: no trigger.
    expect(signalsToday(scenario(7))).toEqual([]);
  });

  it('a pullback that crosses into the investor ribbon is a reversal, not an entry', () => {
    expect(signalsToday(scenario(10))).toEqual([]);
  });
});

/** [open, high, low, close, volume] */
type Bar = [number, number, number, number, number];
const at5 = (date: string, i: number): number => Date.parse(`${date}T09:15:00+05:30`) + i * 300_000;
const day = (date: string, bars: readonly Bar[]): Candle[] =>
  bars.map(([open, high, low, close, volume], i) => ({ ts: at5(date, i), open, high, low, close, volume }));
const quiet = (n: number, px: number, volume = 1000, step = 0.1): Bar[] =>
  Array.from({ length: n }, (_, i) => {
    const [o, c] = i % 2 ? [px + step / 2, px - step / 2] : [px - step / 2, px + step / 2];
    return [o, Math.max(o, c) + 0.05, Math.min(o, c) - 0.05, c, volume];
  });
/** `n` daily bars before `date` with a constant range → daily ATR ≈ `range`. */
const dailies = (date: string, range: number, n = 20): Candle[] => {
  const end = Date.parse(`${date}T00:00:00+05:30`);
  return Array.from({ length: n }, (_, i) => ({ ts: end - (n - i) * 86_400_000, open: 100, high: 100 + range / 2, low: 100 - range / 2, close: 100, volume: 1e6 }));
};
function run(def: StrategyDefinition, candles: readonly Candle[], params?: Params, higherTf: Candle[] = []): Signal | null {
  const clock = new FixedClock(new Date(candles[candles.length - 1]!.ts + 300_000));
  return def.create(params ? clampParams(def, { ...def.defaults, ...params }) : undefined)
    .evaluate({ instrumentKey: 'NSE_EQ|T', symbol: 'T', candles, higherTf, clock });
}

describe('PDH_PDL_CPR — time-of-day volume, clean break, structural stop', () => {
  // Yesterday: high 101, low 99, close 100 — a zero-width CPR.
  const yesterday: Bar[] = [[100, 101, 99.9, 100.5, 1000], [100.5, 100.6, 99, 99.5, 1000], ...quiet(73, 100)];
  const loudSlot = (bars: Bar[]): Bar[] => bars.map((b, i): Bar => (i === 20 ? [b[0], b[1], b[2], b[3], 3000] : b));
  const series = (breakBar: Bar, opts: { loud?: boolean } = {}): Candle[] => [
    ...day('2026-01-05', opts.loud ? loudSlot(quiet(75, 100)) : quiet(75, 100)),
    ...day('2026-01-06', opts.loud ? loudSlot(yesterday) : yesterday),
    ...day('2026-01-07', [...quiet(20, 100.4), breakBar]),
  ];
  const clean: Bar = [100.5, 101.4, 100.4, 101.2, 2500];

  it('fires on a clean break on heavy same-slot volume', () => {
    expect(run(PDH_PDL_CPR, series(clean))?.side).toBe('BUY');
  });

  it('compares breakout volume with the same time of day, not the trailing bars', () => {
    // 2500 is 2.5x the trailing quiet bars but under the usual 3000 at 10:55.
    expect(run(PDH_PDL_CPR, series(clean, { loud: true }))).toBeNull();
  });

  it('hard-gates the break at 1 ATR past the level', () => {
    const far: Bar = [100.5, 101.4, 100.4, 101.3, 2500]; // 0.3 past PDH, ATR ≈ 0.26
    expect(run(PDH_PDL_CPR, series(far))).toBeNull();
    expect(run(PDH_PDL_CPR, series(far), { maxBreakAtr: 1.5 })?.side).toBe('BUY');
  });

  it('skips the trade when the structural stop is beyond maxStopAtr', () => {
    // 0.2 past the level + 1.0 ATR buffer ≈ 1.75 ATR.
    expect(run(PDH_PDL_CPR, series(clean), { stopBufferAtr: 1, maxStopAtr: 1.5 })).toBeNull();
    expect(run(PDH_PDL_CPR, series(clean), { stopBufferAtr: 1, maxStopAtr: 2 })).not.toBeNull();
  });
});

describe('GAP_AND_GO — gap in daily ATR, structural stop', () => {
  const history = [...day('2026-01-05', quiet(75, 100)), ...day('2026-01-06', quiet(75, 100))]; // prev close 100.05
  const shift = (bars: Bar[], d: number): Bar[] => bars.map(([o, h, l, c, v]): Bar => [o + d, h + d, l + d, c + d, v]);
  const opening: Bar[] = [[102.65, 103.2, 102.6, 103.0, 3000], [103.0, 103.5, 102.7, 103.2, 3000], [103.2, 103.4, 102.8, 103.1, 3000]];
  const breakBar: Bar = [103.1, 103.9, 103.0, 103.8, 4000];
  const gapDay = (d = 0): Candle[] => [...history, ...day('2026-01-07', shift([...opening, breakBar], d))];

  it('measures the gap in daily ATR (0.5–2.0x) when daily bars are available', () => {
    // 2.6 rupee gap.
    expect(run(GAP_AND_GO, gapDay(), undefined, dailies('2026-01-07', 2))?.side).toBe('BUY');   // 1.3x
    expect(run(GAP_AND_GO, gapDay(), undefined, dailies('2026-01-07', 1))).toBeNull();           // 2.6x — exhausted
    expect(run(GAP_AND_GO, gapDay(), undefined, dailies('2026-01-07', 8))).toBeNull();           // 0.33x — noise
  });

  it('falls back to the % bounds without daily bars', () => {
    // A 0.75% gap; the smaller gap bar leaves a lower 5m ATR, so the stop cap is
    // widened here to isolate the gap-size gate.
    const small = gapDay(-1.85);
    const wideStop = { maxStopAtr: 4 };
    expect(run(GAP_AND_GO, small, wideStop)).toBeNull();
    // The same gap is 0.63 daily ATR on a stock that moves 1.2 a day: a real gap.
    expect(run(GAP_AND_GO, small, wideStop, dailies('2026-01-07', 1.2))?.side).toBe('BUY');
  });

  it('skips the trade when the first candle puts the stop beyond maxStopAtr', () => {
    const wide = [...history, ...day('2026-01-07', [[102.5, 103.2, 102.1, 103.0, 3000], opening[1]!, opening[2]!, breakBar])];
    expect(run(GAP_AND_GO, wide)).toBeNull();
    expect(run(GAP_AND_GO, wide, { maxStopAtr: 4 })?.side).toBe('BUY');
  });
});

describe('selective strategies — generic checks over several seeds (catalog.test.ts SCENARIO_ONLY)', () => {
  const SELECTIVE = [SUPERTREND_MOMENTUM, GMMA_TREND, EMA_CROSS, EMA_CROSS_9_21_15M, BB_SQUEEZE_BREAKOUT, ORB_SUPERTREND, ORB_SUPERTREND_15M];
  const GUARDED = new Set(['SUPERTREND_MOMENTUM', 'GMMA_TREND', 'EMA_CROSS_9_21', 'EMA_CROSS_9_21_15M', 'BB_SQUEEZE_BREAKOUT']);

  describe.each(SELECTIVE.map((d) => [d.id, d] as const))('%s', (_id, def) => {
    const all = (): Hit[] => hits(def, def.id === 'GMMA_TREND' ? [1, 2, 3, 4, 5, 6] : [1, 2, 3, 4]);

    it('produces signals with sane geometry inside the entry window, tagged with its id', () => {
      const list = all();
      expect(list.length).toBeGreaterThan(0);
      const minConf = def.defaults['minConfidence'] ?? 0;
      for (const { s, at } of list) {
        expect(s.strategyId).toBe(def.id);
        if (s.side === 'BUY') { expect(s.stopLoss).toBeLessThan(s.entry); expect(s.target).toBeGreaterThan(s.entry); }
        else { expect(s.stopLoss).toBeGreaterThan(s.entry); expect(s.target).toBeLessThan(s.entry); }
        expect(s.confidence).toBeGreaterThanOrEqual(minConf);
        expect(Object.values(s.indicators).every(Number.isFinite)).toBe(true);
        const m = istMinutes(new Date(at));
        expect(m).toBeGreaterThanOrEqual(SESSION.ENTRY_START);
        expect(m).toBeLessThan(SESSION.ENTRY_END);
      }
    });

    it('is deterministic: same candles and clock give the same signal', () => {
      const h = all()[0]!;
      expect(evalAt(def, h)).toMatchObject({ side: h.s.side, entry: h.s.entry, stopLoss: h.s.stopLoss, target: h.s.target, confidence: h.s.confidence });
    });

    if (GUARDED.has(def.id)) {
      it('ignores bars after the clock', () => {
        const h = all()[0]!;
        const future: Candle[] = [];
        const last = h.candles[h.candles.length - 1]!;
        const step = def.timeframe === '15m' ? 900_000 : 300_000;
        for (let k = 1; k <= 20; k++) future.push({ ...last, ts: last.ts + k * step, close: last.close * (1 + 0.01 * k), high: last.high * (1 + 0.01 * k) });
        const b = def.create().evaluate({ instrumentKey: 'NSE_EQ|T', symbol: 'T', candles: [...h.candles, ...future], higherTf: [], clock: new FixedClock(new Date(h.at)) });
        expect(b).toMatchObject({ side: h.s.side, entry: h.s.entry, stopLoss: h.s.stopLoss });
      });
    }
  });
});
