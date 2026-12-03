import { describe, it, expect } from 'vitest';
import { FixedClock, istMinutes, SESSION, type Candle } from '@tradeforger/core';
import { latest, atr } from '@tradeforger/indicators';
import type { StrategyDefinition } from '../definition.ts';
import { completeBars15 } from '../bias.ts';
import { intraday, closeOf } from '../fixtures.ts';
import type { OptionWalls } from '../profile.ts';
import {
  RS_VWAP_PULLBACK_15M, NR7_INSIDE_DAY_15M, GAP_PULLBACK_15M, AFTERNOON_BOX_15M, VWAP_SD_REVERSION_15M,
} from './intradayAlpha.ts';
import { FAILED_BREAKOUT_TRAP } from './failedBreakout.ts';
import { OI_WALL_REVERSAL } from './oiWall.ts';
import { BB_RSI_REVERSION } from './bbRsiReversion.ts';
import { HOLY_GRAIL_15M, INSIDE_BAR_15M } from './professional.ts';
import { GAMMA_WALL_BREAKOUT_FNO, VWAP_OI_TREND_FNO, ORB_STRADDLE_OPT_FNO } from './fnoStrategies.ts';

/*
 * Behaviour pinned by the intraday-alpha / F&O audit fixes. Where a parameter
 * isolates the new gate, each case is shown both ways: refused by default,
 * accepted once only that gate is relaxed.
 */

/** [open, high, low, close, volume] */
type Bar = [number, number, number, number, number];
type Params = Parameters<StrategyDefinition['create']>[0];

const at5 = (date: string, i: number): number => Date.parse(`${date}T09:15:00+05:30`) + i * 300_000;
const at15 = (date: string, i: number): number => Date.parse(`${date}T09:15:00+05:30`) + i * 900_000;
const day5 = (date: string, bars: readonly Bar[]): Candle[] =>
  bars.map(([open, high, low, close, volume], i) => ({ ts: at5(date, i), open, high, low, close, volume }));
const day15 = (date: string, bars: readonly Bar[]): Candle[] =>
  bars.map(([open, high, low, close, volume], i) => ({ ts: at15(date, i), open, high, low, close, volume }));

const quiet = (n: number, px: number, volume = 1000, step = 0.1): Bar[] =>
  Array.from({ length: n }, (_, i) => {
    const [o, c] = i % 2 ? [px + step / 2, px - step / 2] : [px - step / 2, px + step / 2];
    return [o, Math.max(o, c) + 0.05, Math.min(o, c) - 0.05, c, volume];
  });

/** Evaluate at the close of the last bar (`barMs` long), optionally later. */
function run(
  def: StrategyDefinition, candles: readonly Candle[],
  opts: { barMs?: number; options?: OptionWalls; params?: Params; higherTf?: Candle[]; delayMs?: number; symbol?: string } = {},
) {
  const clock = new FixedClock(new Date(candles[candles.length - 1]!.ts + (opts.barMs ?? 900_000) + (opts.delayMs ?? 0)));
  return def.create(opts.params).evaluate({
    instrumentKey: 'K', symbol: opts.symbol ?? 'S', candles, higherTf: opts.higherTf ?? [], clock,
    ...(opts.options ? { options: opts.options } : {}),
  });
}
const closeOf15 = (candles: readonly Candle[]): number => candles[candles.length - 1]!.ts + 900_000;

// ───────────────────────────── RS_VWAP_PULLBACK_15M ─────────────────────────────

describe('RS_VWAP_PULLBACK_15M: a real, first pullback', () => {
  const mkUpDay = (d: string, base: number) => day15(d, Array.from({ length: 25 }, (_, i): Bar => {
    const px = base + i * 0.25 + Math.sin(i * 0.9) * 1.4;
    return [px - 0.3, px + 0.9, px - 0.9, px + 0.2, 1000];
  }));
  const hist = [...mkUpDay('2026-01-05', 100), ...mkUpDay('2026-01-06', 106)];
  const open: Bar = [113.0, 114.6, 112.8, 114.3, 1500];
  const hold: Bar = [114.9, 115.6, 114.8, 115.2, 1400];
  const pull: Bar = [115.2, 115.3, 114.0, 114.4, 800];
  const trigger: Bar = [114.4, 116.2, 114.3, 116.0, 2400];
  const bars = (b1: Bar, p: Bar): Candle[] => [...hist, ...day15('2026-01-07', [open, b1, p, trigger])];

  it('fires on the first lower-high pullback into VWAP, stop 0.2 ATR under the pullback low', () => {
    const s = run(RS_VWAP_PULLBACK_15M, bars(hold, pull));
    expect(s?.side).toBe('BUY');
    const atrNow = s!.indicators['atr']!;
    expect(s!.stopLoss).toBe(Math.round((114.0 - 0.2 * atrNow) * 100));
  });

  it('refuses a "pullback" that stays above VWAP and EMA20 (the old max(VWAP, EMA9) + 0.5 ATR zone accepted it)', () => {
    expect(run(RS_VWAP_PULLBACK_15M, bars(hold, [115.2, 115.3, 114.9, 115.0, 800]))).toBeNull();
  });

  it('refuses a pullback bar that is not a lower high', () => {
    expect(run(RS_VWAP_PULLBACK_15M, bars(hold, [115.2, 115.7, 114.0, 114.4, 800]))).toBeNull();
  });

  it('refuses the second test of VWAP (an earlier bar already came back to it)', () => {
    expect(run(RS_VWAP_PULLBACK_15M, bars([114.3, 115.6, 114.1, 115.2, 1400], pull))).toBeNull();
  });

  it('caps the stretch from VWAP (0.8 ATR by default)', () => {
    expect(run(RS_VWAP_PULLBACK_15M, bars(hold, pull), { params: { maxStretchAtr: 0.5 } })).toBeNull();
  });
});

// ───────────────────────────── NR7_INSIDE_DAY_15M ─────────────────────────────

describe('NR7_INSIDE_DAY_15M: morning only', () => {
  const dailySeries = (bars: readonly Bar[]): Candle[] => {
    const base = Date.parse('2025-01-01T00:00:00+05:30');
    return bars.map(([open, high, low, close, volume], i) => ({ ts: base + i * 86_400_000, open, high, low, close, volume }));
  };
  const higherTf = dailySeries([
    ...Array.from({ length: 10 }, (): Bar => [100, 106, 98, 102, 100_000]),
    [101, 103, 100.5, 102, 80_000],
  ]);
  const hist = [
    ...day15('2026-01-05', Array.from({ length: 25 }, (): Bar => [101, 102, 100, 101.2, 1000])),
    ...day15('2026-01-06', Array.from({ length: 25 }, (): Bar => [101.5, 102.5, 100.8, 102, 1000])),
  ];
  const coil: Bar[] = Array.from({ length: 8 }, (): Bar => [102.0, 102.8, 101.6, 102.6, 1100]);
  const brk: Bar = [102.6, 104.2, 102.5, 104.0, 2600];

  it('refuses a PDH break after ~11:15 IST (9th 15-min bar), fires when the window is widened', () => {
    const candles = [...hist, ...day15('2026-01-07', [...coil, brk])];
    expect(run(NR7_INSIDE_DAY_15M, candles, { higherTf })).toBeNull();
    expect(run(NR7_INSIDE_DAY_15M, candles, { higherTf, params: { maxSessionBars: 10 } })?.side).toBe('BUY');
  });
});

// ───────────────────────────── GAP_PULLBACK_15M ─────────────────────────────

describe('GAP_PULLBACK_15M: opening RVOL is a hard gate', () => {
  const hist = [
    ...day15('2026-01-05', Array.from({ length: 25 }, (): Bar => [99.8, 100.4, 99.5, 100.0, 1000])),
    ...day15('2026-01-06', Array.from({ length: 25 }, (): Bar => [99.9, 100.5, 99.6, 100.0, 1000])),
  ];
  const rest: Bar[] = [[103.5, 103.6, 102.6, 102.9, 1200], [102.9, 104.3, 102.8, 104.1, 2600]];

  it('fires on a 3x opening and refuses a 1.3x one', () => {
    const loud = run(GAP_PULLBACK_15M, [...hist, ...day15('2026-01-07', [[102.5, 103.8, 102.2, 103.5, 3000], ...rest])]);
    expect(loud?.side).toBe('BUY');
    expect(loud!.indicators['openingRvol']).toBe(3);
    const quietOpen = [...hist, ...day15('2026-01-07', [[102.5, 103.8, 102.2, 103.5, 1300], ...rest])];
    expect(run(GAP_PULLBACK_15M, quietOpen)).toBeNull();
    expect(run(GAP_PULLBACK_15M, quietOpen, { params: { minOpeningRvol: 1.2 } })?.side).toBe('BUY');
  });
});

// ───────────────────────────── AFTERNOON_BOX_15M ─────────────────────────────

describe('AFTERNOON_BOX_15M: with the day, 13:15–14:15', () => {
  const hist = [
    ...day15('2026-01-05', Array.from({ length: 25 }, (): Bar => [100, 101.2, 99.2, 100.2, 1000])),
    ...day15('2026-01-06', Array.from({ length: 25 }, (): Bar => [100, 101.2, 99.2, 100.2, 1000])),
  ];
  const morning: Bar[] = Array.from({ length: 12 }, (_, i): Bar => [100 + i * 0.2, 101 + i * 0.2, 99.6 + i * 0.2, 100.5 + i * 0.2, 1100]);
  const box: Bar[] = [
    [103.0, 103.4, 102.8, 103.2, 800], [103.2, 103.5, 102.9, 103.1, 750], [103.1, 103.5, 102.9, 103.3, 700],
    [103.3, 103.4, 102.95, 103.2, 750], [103.2, 103.45, 102.9, 103.25, 720], [103.25, 103.5, 103.0, 103.2, 700],
  ];
  const breakout: Bar = [103.2, 104.8, 103.1, 104.6, 2600];

  it('refuses the same breakout once the clock is past 14:15 IST', () => {
    const candles = [...hist, ...day15('2026-01-07', [...morning, ...box, breakout])];
    expect(run(AFTERNOON_BOX_15M, candles)?.side).toBe('BUY'); // 14:00
    expect(run(AFTERNOON_BOX_15M, candles, { delayMs: 30 * 60_000 })).toBeNull(); // 14:30
  });

  it('refuses a long breakout from the lower part of the day range', () => {
    // A 09:45 spike to 108.4 puts the 104.6 breakout at ~57% of the day range.
    const spiked = morning.map((b, i): Bar => (i === 2 ? [b[0], 108.4, b[2], b[3], b[4]] : b));
    expect(run(AFTERNOON_BOX_15M, [...hist, ...day15('2026-01-07', [...spiked, ...box, breakout])])).toBeNull();
  });

  it('refuses a box taller than 1 ATR', () => {
    const tall: Bar[] = box.map((b, i): Bar => (i === 0 ? [b[0], 103.4, 101.6, b[3], b[4]] : b));
    expect(run(AFTERNOON_BOX_15M, [...hist, ...day15('2026-01-07', [...morning, ...tall, breakout])])).toBeNull();
  });
});

// ───────────────────────────── VWAP_SD_REVERSION_15M ─────────────────────────────

describe('VWAP_SD_REVERSION_15M: the reclaim must close back inside the band', () => {
  const flat = (d: string) => day15(d, Array.from({ length: 25 }, (_, i): Bar => {
    const p = i % 2 ? 100.1 : 99.9;
    return [p, p + 0.2, p - 0.2, i % 2 ? 99.9 : 100.1, 1000];
  }));
  const morning: Bar[] = Array.from({ length: 16 }, (_, i): Bar => {
    const px = 100 + 0.6 * Math.sin(i * 0.6);
    return [px - 0.05, px + 0.15, px - 0.15, px + 0.05, 5000];
  });
  const drop: Bar[] = [[99.9, 99.92, 99.55, 99.6, 1500], [99.6, 99.62, 99.25, 99.3, 1800], [99.3, 99.32, 98.9, 98.95, 2400]];
  const mk = (last: Bar) => [...flat('2026-01-05'), ...flat('2026-01-06'), ...day15('2026-01-07', [...morning, ...drop, last])];

  it('fires on a close back inside −2σ and refuses an up-close still below it', () => {
    const s = run(VWAP_SD_REVERSION_15M, mk([98.95, 99.3, 98.92, 99.27, 2600]));
    expect(s?.side).toBe('BUY');
    expect((s!.target - s!.entry) / (s!.entry - s!.stopLoss)).toBeGreaterThanOrEqual(1.5);
    expect(run(VWAP_SD_REVERSION_15M, mk([98.95, 99.1, 98.92, 99.05, 2600]))).toBeNull();
  });

  it('requires 1.5R to VWAP by default', () => {
    expect(VWAP_SD_REVERSION_15M.defaults['minRewardRisk']).toBe(1.5);
  });
});

// ───────────────────────────── FAILED_BREAKOUT_TRAP ─────────────────────────────

describe('FAILED_BREAKOUT_TRAP: engulfing reclaim, VWAP target, time-of-day RVOL, market-aware', () => {
  const history = (volume = 1000): Candle[] => [...day5('2026-01-05', quiet(75, 100.2, volume)), ...day5('2026-01-06', quiet(75, 100.2, volume))];
  const opening: Bar[] = [[99.5, 100.6, 99.0, 99.2, 3000], [99.2, 99.5, 98.9, 99.3, 3000], [99.3, 99.6, 99.1, 99.4, 3000]];
  const drift: Bar[] = Array.from({ length: 8 }, (_, i): Bar => {
    const px = 99.55 + i * 0.12;
    return [px - 0.05, px + 0.1, px - 0.1, px + 0.05, 1000];
  });
  const breakout: Bar = [100.45, 100.75, 100.4, 100.68, 900];
  const reclaim: Bar = [100.68, 100.72, 100.38, 100.4, 1000];
  const mk = (brk: Bar, rec: Bar, hist = history()) => [...hist, ...day5('2026-01-07', [...opening, ...drift, brk, rec])];
  const go = (candles: Candle[], params?: Params) => run(FAILED_BREAKOUT_TRAP, candles, { barMs: 300_000, ...(params ? { params } : {}) });

  it('is market-aware: the engine applies the NIFTY-direction filter to its fades', () => {
    expect(FAILED_BREAKOUT_TRAP.counterTrend).toBe(true);
    expect(FAILED_BREAKOUT_TRAP.marketAware).toBe(true);
  });

  it('refuses a reclaim less than 0.25 ATR back inside the level', () => {
    // The breakout opened just under the level, so a 100.56 close engulfs it yet sits only 0.04 inside.
    const candles = mk([100.58, 100.75, 100.55, 100.68, 900], [100.68, 100.72, 100.54, 100.56, 1000]);
    expect(go(candles)).toBeNull();
    expect(go(candles, { reclaimAtr: 0 })?.side).toBe('SELL');
  });

  it('refuses a reclaim that does not get back beyond the breakout bar\'s open', () => {
    expect(go(mk(breakout, [100.68, 100.72, 100.46, 100.5, 1000]))).toBeNull();
  });

  it('targets the nearer of 2R and VWAP and skips below the minimum reward-to-risk', () => {
    const s = go(mk(breakout, reclaim));
    expect(s?.side).toBe('SELL');
    const rr = (s!.entry - s!.target) / (s!.stopLoss - s!.entry);
    expect(rr).toBeGreaterThanOrEqual(1.5);
    expect(rr).toBeLessThan(2);
    expect(go(mk(breakout, reclaim), { minRewardRisk: 1.8 })).toBeNull();
  });

  it('judges the breakout volume against the same time slot of earlier sessions', () => {
    // 900 shares is thin against a 20-bar average (≈ 1500) but 1.8x a normal bar at that time here.
    expect(go(mk(breakout, reclaim, history(500)))).toBeNull();
  });

  it('ignores bars after the clock', () => {
    const past = mk(breakout, reclaim);
    const clock = new FixedClock(new Date(past[past.length - 1]!.ts + 300_000));
    const future = day5('2026-01-07', quiet(20, 100.4)).slice(13).map((b) => ({ ...b }));
    const ctx = { instrumentKey: 'K', symbol: 'S', higherTf: [], clock };
    const a = FAILED_BREAKOUT_TRAP.create().evaluate({ ...ctx, candles: past });
    const b = FAILED_BREAKOUT_TRAP.create().evaluate({ ...ctx, candles: [...past, ...future] });
    expect(a?.side).toBe('SELL');
    expect(b).toMatchObject({ side: a!.side, entry: a!.entry, stopLoss: a!.stopLoss, target: a!.target });
  });
});

// ───────────────────────────── OI_WALL_REVERSAL ─────────────────────────────

describe('OI_WALL_REVERSAL: never targets through the opposite wall', () => {
  const bars: Bar[] = [
    ...quiet(30, 21900, 1000, 10).map(([o, h, l, c, v]): Bar => [o, h + 10, l - 10, c, v]),
    [21900, 21905, 21870, 21875, 1000], [21875, 21880, 21852, 21860, 1000], [21860, 21902, 21855, 21900, 1000],
  ];
  const candles = [...day5('2026-01-05', quiet(75, 21900)), ...day5('2026-01-06', quiet(75, 21900)), ...day5('2026-01-07', bars)];
  const t = candles[candles.length - 1]!.ts + 300_000;
  const walls: OptionWalls = { spot: 21850, callWall: 22200, putWall: 21800, callWallOiChange: 0, putWallOiChange: 50_000, at: t - 30_000 };
  const go = (w: OptionWalls) => run(OI_WALL_REVERSAL, candles, { barMs: 300_000, options: w });

  it('refuses when the call wall leaves under 1.5R; otherwise stops 10% short of it', () => {
    const far = go(walls);
    expect(far?.side).toBe('BUY');
    const risk = (far!.entry - far!.stopLoss) / 100;
    const entry = far!.entry / 100;
    const basis = entry - walls.spot;
    // Room 1.2R: the old code targeted the full 2R straight through the wall.
    expect(go({ ...walls, callWall: entry + 1.2 * risk - basis })).toBeNull();
    // Room 2R: target = 0.9 × room = 1.8R, inside the wall.
    const near = go({ ...walls, callWall: entry + 2 * risk - basis });
    expect(near?.side).toBe('BUY');
    expect((near!.target - near!.entry) / 100).toBeCloseTo(1.8 * risk, 1);
  });
});

// ───────────────────────────── BB_RSI_REVERSION ─────────────────────────────

describe('BB_RSI_REVERSION: not in the first half hour', () => {
  const hist = [...day5('2026-01-05', quiet(75, 100, 3000, 0.05)), ...day5('2026-01-06', quiet(75, 100, 3000, 0.05))];
  // A heavy first bar anchors VWAP at 100, then a stretch and a reclaim: 5 session bars.
  const session: Bar[] = [
    [100, 100.03, 99.97, 100, 60_000],
    [100, 100.02, 99.6, 99.65, 1500], [99.65, 99.67, 99.3, 99.32, 1500], [99.32, 99.34, 99.0, 99.02, 1500],
    [99.02, 99.36, 99.0, 99.33, 1500],
  ];
  const candles = [...hist, ...day5('2026-01-07', session)];

  it('needs 6 session bars before it evaluates, and 1.5R to VWAP', () => {
    expect(run(BB_RSI_REVERSION, candles, { barMs: 300_000 })).toBeNull();
    expect(run(BB_RSI_REVERSION, candles, { barMs: 300_000, params: { minSessionBars: 5 } })?.side).toBe('BUY');
    expect(BB_RSI_REVERSION.defaults['minRewardRisk']).toBe(1.5);
  });
});

// ───────────────────────────── GAMMA_WALL_BREAKOUT_FNO ─────────────────────────────

describe('GAMMA_WALL_BREAKOUT_FNO: a real break of a wall that sits above spot', () => {
  const baseDay = (d: string) => day5(d, Array.from({ length: 30 }, (_, i): Bar => {
    const px = 25040 + Math.sin(i * 0.7) * 35;
    return [px - 8, px + 18, px - 18, px + 6, 1000];
  }));
  const todayBars: Bar[] = [
    ...Array.from({ length: 18 }, (_, i): Bar => {
      const px = 25050 + Math.sin(i * 0.8) * 30;
      return [px - 6, px + 16, px - 16, px + 4, 1000];
    }),
    [25075, 25098, 25070, 25092, 1300],
    [25092, 25128, 25088, 25124, 3000], // closes through 25100
  ];
  const candles = [...baseDay('2026-01-05'), ...baseDay('2026-01-06'), ...day5('2026-01-07', todayBars)];
  const t = candles[candles.length - 1]!.ts + 300_000;
  const flow = {
    putWall: 24800, callWallOiChange: -250_000, putWallOiChange: 300_000,
    nearPcrDelta15m: 0.08, straddleDeltaPct15m: 3.5, callBuildup: 'SHORT_COVERING', at: t - 20_000,
  } as const;
  const go = (w: OptionWalls) => run(GAMMA_WALL_BREAKOUT_FNO, candles, { barMs: 300_000, options: w });

  it('fires off the previous snapshot\'s wall once the chain has re-picked the next strike above spot', () => {
    const after: OptionWalls = {
      ...flow, spot: 25124, callWall: 25200, callWallDeltaOi15m: 40_000,
      prevCallWall: 25100, prevCallWallDeltaOi15m: -80_000, basis: 0,
    };
    const s = go(after);
    expect(s?.side).toBe('BUY');
    expect(s!.indicators['wallStrike']).toBe(25100);
    // The broken strike's own flow decides: writers adding there is no short covering.
    expect(go({ ...after, prevCallWallDeltaOi15m: 30_000 })).toBeNull();
    // Unknown flow at the broken strike is no confirmation.
    const { prevCallWallDeltaOi15m: _drop, ...noFlow } = after;
    expect(go(noFlow)).toBeNull();
  });

  it('maps a spot-terms strike onto futures bars with the same-instant basis', () => {
    // Bars are the future, 50 over spot: the 25050 strike is 25100 on this chart.
    const fut: OptionWalls = { ...flow, spot: 25045, callWall: 25050, callWallDeltaOi15m: -120_000, basis: 50 };
    const s = go(fut);
    expect(s?.side).toBe('BUY');
    expect(s!.indicators['triggerPrice']).toBe(25100);
    expect(s!.indicators['wallStrike']).toBe(25050);
    // Without a measured basis the mapping is unknown: no trade.
    const { basis: _b, ...noBasis } = fut;
    expect(go(noBasis)).toBeNull();
  });
});

// ───────────────────────────── VWAP_OI_TREND_FNO ─────────────────────────────

describe('VWAP_OI_TREND_FNO: first trigger after a pullback to VWAP/EMA9', () => {
  const mkTrendDay = (d: string, base: number) => day15(d, Array.from({ length: 25 }, (_, i): Bar => {
    const px = base + i * 5 + (i % 3 === 0 ? -12 : 6);
    return [px - 6, px + 14, px - 14, px + 4, 1500];
  }));
  const hist = [...mkTrendDay('2026-01-05', 24850), ...mkTrendDay('2026-01-06', 24970)];
  const mk = (bars: readonly Bar[]) => [...hist, ...day15('2026-01-07', bars)];
  const walls = (candles: Candle[]): OptionWalls => ({
    spot: 25130, callWall: 25400, putWall: 25000, callWallOiChange: 10_000, putWallOiChange: 400_000,
    nearPcrOi: 1.25, nearPcrDelta15m: 0.06, putBuildup: 'SHORT_BUILDUP', biasScore: 30, at: closeOf15(candles) - 30_000,
  });
  const go = (candles: Candle[]) => run(VWAP_OI_TREND_FNO, candles, { options: walls(candles), symbol: 'NIFTY' });
  const first: Bar = [25100, 25120, 25085, 25115, 1600];
  const pull: Bar = [25115, 25122, 25105, 25110, 1300];
  const trig: Bar = [25110, 25132, 25108, 25128, 2200];

  it('fires on the first close over the pullback bar', () => {
    expect(go(mk([first, pull, trig]))?.side).toBe('BUY');
  });

  it('refuses a trend bar with no pullback to VWAP or EMA9 in the prior 3 bars', () => {
    const away: Bar = [25118, 25140, 25128, 25136, 1300];
    expect(go(mk([first, away, [25136, 25160, 25134, 25156, 2200]]))).toBeNull();
  });

  it('refuses the second trigger after the touch', () => {
    const again: Bar = [25128, 25140, 25124, 25138, 2300];
    expect(go(mk([first, pull, trig, again]))).toBeNull();
  });
});

// ───────────────────────────── ORB_STRADDLE_OPT_FNO ─────────────────────────────

describe('ORB_STRADDLE_OPT_FNO: compact range, morning only', () => {
  const histFor = (step: number) => [
    ...day15('2026-01-05', quiet(25, 25000, 1000, step)),
    ...day15('2026-01-06', quiet(25, 25000, 1000, step)),
  ];
  const opening: Bar[] = [[25000, 25040, 24980, 25020, 1500], [25020, 25050, 24990, 25030, 1400]];
  const brk: Bar = [25030, 25110, 25025, 25105, 3200];
  const walls = (candles: Candle[]): OptionWalls => ({
    spot: 25105, callWall: 25300, putWall: 24900, callWallOiChange: -10_000, putWallOiChange: 200_000,
    straddle: 280, straddleDeltaPct15m: 2.8, biasScore: 25, at: closeOf15(candles) - 30_000,
  });
  const go = (candles: Candle[], params?: Params) =>
    run(ORB_STRADDLE_OPT_FNO, candles, { options: walls(candles), symbol: 'NIFTY', ...(params ? { params } : {}) });

  it('refuses an opening range taller than 2.5 × the 15-min ATR', () => {
    // Quieter history: the 70-point range is ~3 × the 15-min ATR. The break
    // closes just over the range so its stop stays inside the 2.5-ATR cap.
    const candles = [...histFor(16), ...day15('2026-01-07', [...opening, [25030, 25065, 25025, 25060, 3200]])];
    expect(go(candles)).toBeNull();
    expect(go(candles, { maxOrbAtr: 4 })?.side).toBe('BUY');
  });

  it('refuses a first break after ~11:15 IST', () => {
    const inside: Bar[] = Array.from({ length: 6 }, (_, i): Bar => [25020, 25045, 24995, i % 2 ? 25015 : 25030, 1200]);
    const candles = [...histFor(40), ...day15('2026-01-07', [...opening, ...inside, brk])];
    expect(go(candles)).toBeNull();
    expect(go(candles, { maxSessionBars: 10 })?.side).toBe('BUY');
  });
});


// ─────────────── random-walk sweep: HOLY_GRAIL_15M / INSIDE_BAR_15M ───────────────

describe.each([HOLY_GRAIL_15M, INSIDE_BAR_15M].map((d) => [d.id, d] as const))('%s over random walks', (_id, def) => {
  // Plain-score confidence and skip-not-clamp stops make these selective; the
  // catalog's single-seed walk is too short to judge them, so sweep 8 seeds.
  const signals = (() => {
    const out: Array<{ s: NonNullable<ReturnType<ReturnType<StrategyDefinition['create']>['evaluate']>>; candles: Candle[]; at: number }> = [];
    for (let seed = 1; seed <= 8; seed++) {
      for (const drift of [0.00035, -0.00035]) {
        const series = completeBars15(intraday('2026-01-05', 35, { seed, start: 1000, drift, vol: 0.003, volume: 20_000 }));
        const prof = def.create();
        const clock = new FixedClock(new Date(0));
        for (let i = 0; i < series.length; i++) {
          const at = closeOf(series[i]!, '15m');
          clock.set(new Date(at));
          const candles = series.slice(Math.max(0, i - 299), i + 1);
          const s = prof.evaluate({ instrumentKey: 'K', symbol: 'T', candles, higherTf: [], clock });
          if (s) out.push({ s, candles, at });
        }
      }
    }
    return out;
  })();

  it('fires, with sane geometry, plain-score confidence and a stop inside the structural cap', () => {
    expect(signals.length).toBeGreaterThan(0);
    const maxStopAtr = def.defaults['maxStopAtr']!;
    for (const { s, candles, at } of signals) {
      const long = s.side === 'BUY';
      expect(long ? s.stopLoss < s.entry && s.target > s.entry : s.stopLoss > s.entry && s.target < s.entry).toBe(true);
      expect(s.confidence).toBeGreaterThanOrEqual(def.defaults['minConfidence']!);
      expect(s.confidence).toBeLessThanOrEqual(100);
      const a = latest(atr(candles, 14))!;
      expect(Math.abs(s.entry - s.stopLoss) / 100).toBeLessThanOrEqual(maxStopAtr * a + 0.02);
      const m = istMinutes(new Date(at));
      expect(m).toBeGreaterThanOrEqual(SESSION.ENTRY_START);
      expect(m).toBeLessThan(SESSION.ENTRY_END);
    }
  });

  it('is deterministic and ignores bars after the clock', () => {
    const { s, candles, at } = signals[0]!;
    const clock = new FixedClock(new Date(at));
    const again = def.create().evaluate({ instrumentKey: 'K', symbol: 'T', candles, higherTf: [], clock });
    expect(again).toMatchObject({ side: s.side, entry: s.entry, stopLoss: s.stopLoss, target: s.target, confidence: s.confidence });
    const later = { ...candles[candles.length - 1]!, ts: candles[candles.length - 1]!.ts + 900_000 };
    const withFuture = def.create().evaluate({ instrumentKey: 'K', symbol: 'T', candles: [...candles, later], higherTf: [], clock });
    expect(withFuture).toMatchObject({ side: s.side, entry: s.entry, stopLoss: s.stopLoss, target: s.target });
  });
});
