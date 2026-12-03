import { describe, it, expect } from 'vitest';
import { FixedClock, type Candle } from '@tradeforger/core';
import {
  RS_VWAP_PULLBACK_15M, NR7_INSIDE_DAY_15M, GAP_PULLBACK_15M, AFTERNOON_BOX_15M, VWAP_SD_REVERSION_15M,
} from './intradayAlpha.ts';
import {
  VCP_BREAKOUT_SWING, POCKET_PIVOT_SWING, EPISODIC_PIVOT_SWING, DARVAS_CHANDELIER_SWING,
} from './swingAlpha.ts';

type Bar = [number, number, number, number, number];
const at15 = (date: string, i: number): number => Date.parse(`${date}T09:15:00+05:30`) + i * 900_000;
const day15 = (date: string, bars: readonly Bar[]): Candle[] =>
  bars.map(([open, high, low, close, volume], i) => ({ ts: at15(date, i), open, high, low, close, volume }));

const dailySeries = (bars: readonly Bar[]): Candle[] => {
  const base = Date.parse('2025-01-01T00:00:00+05:30');
  return bars.map(([open, high, low, close, volume], i) => ({
    ts: base + i * 86_400_000, open, high, low, close, volume,
  }));
};

describe('Phase 3 Intraday 15m Institutional Strategies', () => {
  it('RS_VWAP_PULLBACK_15M enters on the first contracting pullback to rising VWAP and reclaim', () => {
    const mkUpDay = (d: string, base: number) => day15(d, Array.from({ length: 25 }, (_, i): Bar => {
      const px = base + i * 0.25 + Math.sin(i * 0.9) * 1.4;
      return [px - 0.3, px + 0.9, px - 0.9, px + 0.2, 1000];
    }));
    const today: Bar[] = [
      [113.0, 114.6, 112.8, 114.3, 1500],
      [114.9, 115.6, 114.8, 115.2, 1400],  // holds well above VWAP: no earlier test
      [115.2, 115.3, 114.0, 114.4, 800],   // first, contracting pullback (lower high) into VWAP
      [114.4, 116.2, 114.3, 116.0, 2400],  // strong reclaim above prior high on 2.4x RVOL
    ];
    const candles = [...mkUpDay('2026-01-05', 100), ...mkUpDay('2026-01-06', 106), ...day15('2026-01-07', today)];
    const clock = new FixedClock(new Date(candles.at(-1)!.ts + 900_000));
    const s = RS_VWAP_PULLBACK_15M.create().evaluate({ instrumentKey: 'K', symbol: 'S', candles, higherTf: [], clock });
    expect(s?.side).toBe('BUY');
    expect(s?.strategyId).toBe('RS_VWAP_PULLBACK_15M');
    expect(s!.indicators['triggerPrice']).toBe(115.3);
  });

  it('NR7_INSIDE_DAY_15M fires on first 15m breakout of PDH after daily NR7/Inside Day', () => {
    const higherTf = dailySeries([
      ...Array.from({ length: 10 }, (): Bar => [100, 106, 98, 102, 100_000]),
      [101, 103, 100.5, 102, 80_000], // NR7 + Inside Day (range 2.5 vs 8.0)
    ]);
    const hist = [
      ...day15('2026-01-05', Array.from({ length: 25 }, (): Bar => [101, 102, 100, 101.2, 1000])),
      ...day15('2026-01-06', Array.from({ length: 25 }, (): Bar => [101.5, 102.5, 100.8, 102, 1000])),
    ];
    const today: Bar[] = [
      [102.0, 102.8, 101.6, 102.6, 1100],
      [102.6, 104.2, 102.5, 104.0, 2600], // breaks PDH 103.0
    ];
    const candles = [...hist, ...day15('2026-01-07', today)];
    const clock = new FixedClock(new Date(candles.at(-1)!.ts + 900_000));
    const s = NR7_INSIDE_DAY_15M.create().evaluate({ instrumentKey: 'K', symbol: 'S', candles, higherTf, clock });
    expect(s?.side).toBe('BUY');
    expect(s?.strategyId).toBe('NR7_INSIDE_DAY_15M');
    expect(s!.indicators['pdh']).toBe(103);
  });

  it('GAP_PULLBACK_15M buys first orderly pullback after 2.5% catalyst gap', () => {
    const hist = [
      ...day15('2026-01-05', Array.from({ length: 25 }, (): Bar => [99.8, 100.4, 99.5, 100.0, 1000])),
      ...day15('2026-01-06', Array.from({ length: 25 }, (): Bar => [99.9, 100.5, 99.6, 100.0, 1000])),
    ];
    const today: Bar[] = [
      [102.5, 103.8, 102.2, 103.5, 3000],
      [103.5, 103.6, 102.6, 102.9, 1200], // pullback to opening midpoint/VWAP
      [102.9, 104.3, 102.8, 104.1, 2600], // reclaim above prior high 103.6
    ];
    const candles = [...hist, ...day15('2026-01-07', today)];
    const clock = new FixedClock(new Date(candles.at(-1)!.ts + 900_000));
    const s = GAP_PULLBACK_15M.create().evaluate({ instrumentKey: 'K', symbol: 'S', candles, higherTf: [], clock });
    expect(s?.side).toBe('BUY');
    expect(s?.strategyId).toBe('GAP_PULLBACK_15M');
  });

  it('AFTERNOON_BOX_15M fires on tight lunch box break with the day during 13:15–14:15 IST', () => {
    const hist = [
      ...day15('2026-01-05', Array.from({ length: 25 }, (): Bar => [100, 101.2, 99.2, 100.2, 1000])),
      ...day15('2026-01-06', Array.from({ length: 25 }, (): Bar => [100, 101.2, 99.2, 100.2, 1000])),
    ];
    // 12 morning bars + a 6-bar lunch box (≈ 0.7 ATR tall) + the breakout bar,
    // which closes at 14:00 IST.
    const morning: Bar[] = Array.from({ length: 12 }, (_, i): Bar => [100 + i * 0.2, 101 + i * 0.2, 99.6 + i * 0.2, 100.5 + i * 0.2, 1100]);
    const box: Bar[] = [
      [103.0, 103.4, 102.8, 103.2, 800],
      [103.2, 103.5, 102.9, 103.1, 750],
      [103.1, 103.5, 102.9, 103.3, 700],
      [103.3, 103.4, 102.95, 103.2, 750],
      [103.2, 103.45, 102.9, 103.25, 720],
      [103.25, 103.5, 103.0, 103.2, 700],
    ];
    const breakout: Bar = [103.2, 104.8, 103.1, 104.6, 2600];
    const candles = [...hist, ...day15('2026-01-07', [...morning, ...box, breakout])];
    const clock = new FixedClock(new Date(candles.at(-1)!.ts + 900_000));
    const s = AFTERNOON_BOX_15M.create().evaluate({ instrumentKey: 'K', symbol: 'S', candles, higherTf: [], clock });
    expect(s?.side).toBe('BUY');
    expect(s?.strategyId).toBe('AFTERNOON_BOX_15M');
  });

  it('VWAP_SD_REVERSION_15M fades extreme VWAP -2SD drop targeting session VWAP', () => {
    const flat = (d: string) => day15(d, Array.from({ length: 25 }, (_, i): Bar => {
      const p = i % 2 ? 100.1 : 99.9;
      return [p, p + 0.2, p - 0.2, i % 2 ? 99.9 : 100.1, 1000];
    }));
    // A balanced, swinging morning (σ ≈ 0.45), then a washout through −2σ.
    const morning: Bar[] = Array.from({ length: 16 }, (_, i): Bar => {
      const px = 100 + 0.6 * Math.sin(i * 0.6);
      return [px - 0.05, px + 0.15, px - 0.15, px + 0.05, 5000];
    });
    const today: Bar[] = [
      ...morning,
      [99.9, 99.92, 99.55, 99.6, 1500],
      [99.6, 99.62, 99.25, 99.3, 1800],
      [99.3, 99.32, 98.9, 98.95, 2400],   // pierces −2σ with RSI(3) < 15
      [98.95, 99.3, 98.92, 99.27, 2600],  // closes back inside the band; VWAP ≈ 100.06 is ~1.75R away
    ];
    const candles = [...flat('2026-01-05'), ...flat('2026-01-06'), ...day15('2026-01-07', today)];
    const clock = new FixedClock(new Date(candles.at(-1)!.ts + 900_000));
    const s = VWAP_SD_REVERSION_15M.create().evaluate({ instrumentKey: 'K', symbol: 'S', candles, higherTf: [], clock });
    expect(s?.side).toBe('BUY');
    expect(s?.strategyId).toBe('VWAP_SD_REVERSION_15M');
    expect(s!.target).toBeGreaterThan(s!.entry);
  });
});

describe('Phase 3 Daily Swing Institutional Strategies (CNC Long-Only)', () => {
  it('VCP_BREAKOUT_SWING detects Stage-2 volatility contraction breakout', () => {
    const bars: Bar[] = [];
    // 200-day Stage-2 uptrend (SMA50 > SMA150 > SMA200, SMA200 rising)
    for (let i = 0; i < 200; i++) {
      const p = 100 + i * 0.5;
      bars.push([p - 0.5, p + 2.0, p - 2.0, p, 100_000]);
    }
    // Base: three 10-day swings contracting ~12% → ~6% → ~2% deep
    const swing = (hi: number, lo: number) => Array.from({ length: 10 }, (_, i): Bar => {
      const f = i < 5 ? i / 4 : (9 - i) / 4.5;
      const p = hi - 1.5 - (hi - lo - 3) * f;
      return [p, p + 1.5, p - 1.5, p, 100_000];
    });
    bars.push(...swing(205.5, 180.5), ...swing(199.5, 188));
    // Final tight contraction (198 / 194.5) with volume dry-up
    for (let i = 0; i < 10; i++) {
      bars.push(i % 2 ? [197, 197.8, 194.5, 195.1, 60_000] : [195, 198, 194.6, 197, 60_000]);
    }
    // Pivot breakout bar above 198 on ~3x volume
    bars.push([197.5, 200.4, 197.2, 200.2, 250_000]);
    const candles = dailySeries(bars);
    const clock = new FixedClock(new Date(candles.at(-1)!.ts + 86_400_000));
    const s = VCP_BREAKOUT_SWING.create().evaluate({ instrumentKey: 'K', symbol: 'S', candles, higherTf: [], clock });
    expect(s?.side).toBe('BUY');
    expect(s?.strategyId).toBe('VCP_BREAKOUT_SWING');
  });

  it('POCKET_PIVOT_SWING fires when up-day volume exceeds highest 10d down-day volume off EMA20', () => {
    const bars: Bar[] = [];
    for (let i = 0; i < 65; i++) {
      const p = 100 + i * 0.5 + Math.sin(i * 0.6) * 2.0;
      bars.push([p - 0.5, p + 1.4, p - 1.4, p, 100_000]);
    }
    // Mild pullback into EMA10/20 support
    bars.push([131.5, 132.0, 128.5, 129.0, 110_000]);
    bars.push([129.0, 129.5, 126.5, 127.0, 120_000]);
    // Pocket pivot up day rebounding off EMA20 on volume > 120k
    bars.push([127.2, 131.0, 126.8, 130.6, 220_000]);
    const candles = dailySeries(bars);
    const clock = new FixedClock(new Date(candles.at(-1)!.ts + 86_400_000));
    const s = POCKET_PIVOT_SWING.create().evaluate({ instrumentKey: 'K', symbol: 'S', candles, higherTf: [], clock });
    expect(s?.side).toBe('BUY');
    expect(s?.strategyId).toBe('POCKET_PIVOT_SWING');
  });

  it('EPISODIC_PIVOT_SWING captures catalyst gap >= 8% on >= 2.5x volume', () => {
    // 70 quiet days (no > 30% run off the 60-day low)
    const bars: Bar[] = Array.from({ length: 70 }, (_, i): Bar => {
      const p = 100 + i * 0.17 + (i % 3 === 0 ? -0.5 : 0.3);
      return [p - 0.5, p + 1.0, p - 1.0, p, 100_000];
    });
    // Catalyst ~9% gap up on 4x volume closing near high
    bars.push([121.5, 126.5, 120.8, 125.8, 420_000]);
    const candles = dailySeries(bars);
    const clock = new FixedClock(new Date(candles.at(-1)!.ts + 86_400_000));
    const s = EPISODIC_PIVOT_SWING.create().evaluate({ instrumentKey: 'K', symbol: 'S', candles, higherTf: [], clock });
    expect(s?.side).toBe('BUY');
    expect(s?.strategyId).toBe('EPISODIC_PIVOT_SWING');
  });

  it('DARVAS_CHANDELIER_SWING buys first close above 55-day high on volume', () => {
    const bars: Bar[] = [];
    for (let i = 0; i < 65; i++) {
      const p = 100 + i * 0.4 + Math.sin(i * 0.5) * 2;
      bars.push([p - 0.6, Math.min(128, p + 1.5), p - 1.5, Math.min(127.5, p), 100_000]);
    }
    bars.push([126.5, 130.2, 126.2, 129.8, 180_000]);
    const candles = dailySeries(bars);
    const clock = new FixedClock(new Date(candles.at(-1)!.ts + 86_400_000));
    const s = DARVAS_CHANDELIER_SWING.create().evaluate({ instrumentKey: 'K', symbol: 'S', candles, higherTf: [], clock });
    expect(s?.side).toBe('BUY');
    expect(s?.strategyId).toBe('DARVAS_CHANDELIER_SWING');
  });
});
