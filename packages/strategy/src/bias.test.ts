import { describe, it, expect } from 'vitest';
import type { Candle } from '@tradeforger/core';
import { trendBias15, marketDirection, marketAllows, dayChangePct, intradayChangePct, dailyTrendSide } from './bias.ts';
import { sectorOf } from './sectors.ts';

/** `n` session days of 5-min bars (09:15–15:25 IST) stepping `drift` per bar. */
function trending(days: number, drift: number, start = 100): Candle[] {
  const out: Candle[] = [];
  let px = start;
  for (let d = 0; d < days; d++) {
    const open = new Date(`2026-11-${String(10 + d).padStart(2, '0')}T09:15:00+05:30`).getTime();
    for (let i = 0; i < 75; i++) {
      const o = px;
      px += drift;
      out.push({ ts: open + i * 300_000, open: o, close: px, high: Math.max(o, px) + 0.05, low: Math.min(o, px) - 0.05, volume: 1000 });
    }
  }
  return out;
}

describe('15-minute trend bias', () => {
  it('is long in a steady uptrend and short in a downtrend', () => {
    expect(trendBias15(trending(3, 0.1)).side).toBe('BUY');
    expect(trendBias15(trending(3, -0.1, 200)).side).toBe('SELL');
  });

  it('reads an index, which has no volume, off the EMAs and ADX', () => {
    const index = trending(3, 0.1).map((c) => ({ ...c, volume: 0 }));
    const b = trendBias15(index);
    expect(b.vwap).toBeNull();
    expect(b.side).toBe('BUY');
  });

  it('refuses to call a bias without EMA50 history', () => {
    const b = trendBias15(trending(1, 0.1));
    expect(b.side).toBeNull();
    expect(b.reason).toContain('not enough');
  });

  it('ignores the 15-minute bar still forming', () => {
    const done = trending(3, 0.1);
    // Two 5-min bars of the next 15-min slot collapse; that slot is not complete.
    const t0 = done[done.length - 1]!.ts + 300_000;
    const crash = (i: number): Candle => ({ ts: t0 + i * 300_000, open: 60, close: 60, high: 60, low: 60, volume: 1 });
    const b = trendBias15([...done, crash(0), crash(1)]);
    expect(b.close).toBe(trendBias15(done).close);
    expect(trendBias15([...done, crash(0), crash(1), crash(2)]).close).toBe(60);
  });
});

describe('sector map', () => {
  it('knows Nifty 500 stocks and nothing else', () => {
    expect(sectorOf('HDFCBANK')).toBe('Financial Services');
    expect(sectorOf('infy')).toBe('Information Technology');
    expect(sectorOf('NIFTY')).toBeNull();
  });
});

describe('market direction and relative strength', () => {
  it('reads the index direction from its 15-min EMAs', () => {
    const up = trending(3, 0.1).map((c) => ({ ...c, volume: 0 }));
    expect(marketDirection(up)).toBe('BUY');
    const down = trending(3, -0.1, 200).map((c) => ({ ...c, volume: 0 }));
    expect(marketDirection(down)).toBe('SELL');
  });

  it('with requireAboveOpen, an uptrend trading under today\'s open has no direction', () => {
    const up = trending(3, 0.1).map((c) => ({ ...c, volume: 0 }));
    const last = up[up.length - 1]!;
    const todayOpen = up[150]!.open;
    // Today's last bar dips below the session open while the EMAs still point up.
    const dipped = [...up.slice(0, -1), { ...last, close: todayOpen - 0.5, low: todayOpen - 0.6 }];
    expect(marketDirection(dipped)).toBe('BUY');
    expect(marketDirection(dipped, { requireAboveOpen: true })).toBeNull();
  });

  it('on the 5-min chart sees a turn the 15-min EMAs still miss', () => {
    const fall = trending(3, -0.1, 200).map((c) => ({ ...c, volume: 0 }));
    const last = fall[fall.length - 1]!;
    const DAY = 86_400_000;
    const open = fall[fall.length - 75]!;
    // The next session climbs steadily from its open.
    const rise = Array.from({ length: 36 }, (_, i) => {
      const c = last.close + 0.1 * (i + 1);
      return { ts: open.ts + DAY + i * 300_000, open: c - 0.1, high: c, low: c - 0.1, close: c, volume: 0 };
    });
    const bars = [...fall, ...rise];
    expect(marketDirection(bars, { requireAboveOpen: true, trend: '15M' })).toBeNull();
    expect(marketDirection(bars, { requireAboveOpen: true, trend: '5M' })).toBe('BUY');
    expect(marketDirection(fall, { trend: '5M' })).toBe('SELL');
  });

  it('measures the day change from the previous session close', () => {
    const bars = trending(2, 0.1);
    const prevClose = bars[74]!.close;
    expect(dayChangePct(bars)).toBeCloseTo(((bars[149]!.close - prevClose) / prevClose) * 100, 9);
    expect(dayChangePct(bars.slice(0, 75))).toBeNull();
  });

  it('measures pure intraday change from today open, stripping overnight gap distortion', () => {
    const day1 = trending(1, 0.1, 100);
    const t2 = new Date('2026-11-11T09:15:00+05:30').getTime();
    // Stock gaps UP +5% to 113, then sells off intraday to 111 (-1.77% intraday, still +3.25% vs prevClose)
    const day2: Candle[] = [
      { ts: t2, open: 113, high: 113.5, low: 112, close: 112.2, volume: 1000 },
      { ts: t2 + 300_000, open: 112.2, high: 112.3, low: 110.8, close: 111, volume: 1000 },
    ];
    const bars = [...day1, ...day2];
    expect(dayChangePct(bars)!).toBeGreaterThan(0);
    expect(intradayChangePct(bars)!).toBeCloseTo(((111 - 113) / 113) * 100, 6);
    expect(intradayChangePct(bars)!).toBeLessThan(0);
  });
});

describe('marketAllows', () => {
  it('passes entries with the market and, when set, strong stocks against a flat or opposite one', () => {
    expect(marketAllows('BUY', 'BUY', -3)).toBe(true);
    expect(marketAllows('BUY', null, 2.4)).toBe(false); // exemption off
    const o = { flatRsPct: 1.5, againstRsPct: 2.5 };
    expect(marketAllows('BUY', null, 1.6, o)).toBe(true);
    expect(marketAllows('BUY', null, 1.4, o)).toBe(false);
    expect(marketAllows('SELL', null, -1.6, o)).toBe(true);
    expect(marketAllows('BUY', 'SELL', 2.0, o)).toBe(false);
    expect(marketAllows('BUY', 'SELL', 2.6, o)).toBe(true);
    expect(marketAllows('BUY', null, null, o)).toBe(false);
  });
});

describe('dailyTrendSide (stock-specific EMA20/50 daily trend)', () => {
  const makeDaily = (n: number, step: number, start = 100): Candle[] => {
    const out: Candle[] = [];
    const baseMs = Date.parse('2026-09-01T09:15:00+05:30');
    let px = start;
    for (let i = 0; i < n; i++) {
      const o = px;
      px += step;
      out.push({ ts: baseMs + i * 86_400_000, open: o, close: px, high: Math.max(o, px) + 1, low: Math.min(o, px) - 1, volume: 100_000 });
    }
    return out;
  };

  it('detects daily uptrend, downtrend, insufficient history, and excludes today bar (zero lookahead)', () => {
    const up = makeDaily(60, 1, 100);
    const down = makeDaily(60, -1, 300);
    expect(dailyTrendSide(up, '2026-12-10')).toBe('BUY');
    expect(dailyTrendSide(down, '2026-12-10')).toBe('SELL');
    expect(dailyTrendSide(up.slice(0, 49), '2026-12-10')).toBeNull();
    // Adding a crashing today bar must not flip the prior completed daily uptrend (zero lookahead).
    const withTodayCrash: Candle[] = [
      ...up,
      { ts: Date.parse('2026-12-10T09:15:00+05:30'), open: 160, high: 160, low: 50, close: 50, volume: 100_000 },
    ];
    expect(dailyTrendSide(withTodayCrash, '2026-12-10')).toBe('BUY');
  });
});
