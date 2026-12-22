import { describe, expect, it } from 'vitest';
import type { Candle, Signal } from '@tradeforger/core';
import type { StrategyVote } from '@tradeforger/strategy';
import { backtestBreakoutRule, backtestSwingRule, breakoutLevels, candidatesFromVotes, nextSessionIntraday, nextSessionSwing, rankCandidates, scoreCandidate, withSessionBar } from './plan.ts';

const sig = (side: 'BUY' | 'SELL', entry: number, stop: number, target: number): Signal => ({
  id: 'sig_x' as Signal['id'], instrumentKey: 'NSE_EQ|X', symbol: 'X', style: 'INTRADAY', side,
  entry: entry * 100 as Signal['entry'], stopLoss: stop * 100 as Signal['stopLoss'], target: target * 100 as Signal['target'],
  atr: 1, confidence: 70, reasons: ['test'], indicators: {}, generatedAt: 0,
});
const vote = (strategyId: string, style: 'INTRADAY' | 'SWING', s: Signal | null): StrategyVote => ({
  strategyId, name: strategyId, style, side: s?.side ?? null, confidence: s ? 70 : 0, signal: s, reasons: [],
});

describe('candidatesFromVotes', () => {
  it('prices each firing strategy at the live price and drops played-out ones', () => {
    const votes = [
      vote('ORB_SUPERTREND', 'INTRADAY', sig('BUY', 100, 98, 104)),
      vote('VWAP_PULLBACK', 'INTRADAY', sig('BUY', 99, 97, 101)), // LTP 101.5 is past its target
      vote('PDH_PDL_CPR', 'INTRADAY', sig('SELL', 100, 102, 96)),
      vote('EMA_TREND_SWING', 'SWING', sig('BUY', 100, 95, 110)),
    ];
    const c = candidatesFromVotes(votes, 'INTRADAY', 101.5);
    expect(c.map((x) => x.strategyId)).toEqual(['ORB_SUPERTREND', 'PDH_PDL_CPR']);
    expect(c[0]).toMatchObject({ entry: 101.5, stop: 98, target: 104, rewardRisk: 0.71, conflicting: 1, kind: 'NOW' });
  });
});

describe('scoreCandidate / rankCandidates', () => {
  const base = { style: 'INTRADAY' as const, kind: 'NOW' as const, side: 'BUY' as const, strategyName: 'x', entry: 100, stop: 99, target: 102, rewardRisk: 2, riskPct: 1, trigger: null, confidence: 70, agreeing: 0, conflicting: 0, reasons: [] };
  it('lets a real backtest record outweigh confidence', () => {
    const good = { trades: 20, winRatePct: 55, expectancyR: 0.4, profitFactor: 1.6, source: 'STRATEGY' as const, days: 45 };
    const bad = { ...good, expectancyR: -0.4, profitFactor: 0.6 };
    const ranked = rankCandidates([{ ...base, strategyId: 'A', confidence: 95 }, { ...base, strategyId: 'B', confidence: 60 }], (c) => (c.strategyId === 'A' ? bad : good));
    expect(ranked.map((r) => r.strategyId)).toEqual(['B', 'A']);
  });
  it('penalises R:R under 1.5 and intraday stops under 0.5%', () => {
    expect(scoreCandidate({ ...base, strategyId: 'A', rewardRisk: 1.2 }, null).score).toBeLessThan(scoreCandidate({ ...base, strategyId: 'A' }, null).score - 15);
    expect(scoreCandidate({ ...base, strategyId: 'A', riskPct: 0.3 }, null).parts.join()).toMatch(/under 0.5%/);
  });
});

describe('breakout rule', () => {
  const DAY = 86_400_000;
  const istMidnight = (i: number) => Date.parse('2026-09-01T00:00:00+05:30') + i * DAY;
  // 80 rising daily bars: a clean daily uptrend.
  const daily: Candle[] = Array.from({ length: 80 }, (_, i) => ({ ts: istMidnight(i), open: 100 + i, high: 101 + i, low: 99 + i, close: 100.5 + i, volume: 1 }));
  const session = (dayIdx: number, path: number[]): Candle[] =>
    path.map((p, k) => ({ ts: istMidnight(dayIdx) + (9 * 60 + 15 + k * 5) * 60_000, open: p, high: p + 0.2, low: p - 0.2, close: p, volume: 1 }));

  it('sets levels through the prior extreme with a 0.85% / 0.35x ATR stop and a 2R target', () => {
    expect(breakoutLevels('BUY', 200, 190, 2)).toEqual({ entry: 200.1, stop: 198.4, target: 203.5 });
    expect(breakoutLevels('SELL', 200, 190, 10)).toEqual({ entry: 189.91, stop: 193.41, target: 182.91 });
  });

  it('replays the rule on the stock: a breakout day that runs to the 2R target, net of ~0.1% costs', () => {
    // Day 78: high ~181.2. Day 79: breaks above at 09:25 and runs; day 80 has no daily bar yet (trend from day 79).
    const d78 = session(78, Array.from({ length: 60 }, () => 180));
    const d79 = session(79, [180, 180.5, 181.5, 182.5, 183.5, 184.5, 185.5, 186.5, ...Array.from({ length: 52 }, () => 186.5)]);
    const bt = backtestBreakoutRule([...d78, ...d79], daily);
    expect(bt.source).toBe('RULE');
    expect(bt.trades).toBe(1);
    expect(bt.expectancyR!).toBeGreaterThan(1.8);
    expect(bt.expectancyR!).toBeLessThan(2);
  });

  it('plans a next-session breakout in the daily-trend direction, none when the trend is mixed', () => {
    const five = session(79, Array.from({ length: 60 }, () => 181));
    const plan = nextSessionIntraday(five, daily, 181);
    expect(plan).toMatchObject({ kind: 'NEXT_SESSION', side: 'BUY', strategyId: 'SESSION_BREAKOUT' });
    expect(plan!.trigger).toMatch(/Buy above/);
    const flat = daily.map((c) => ({ ...c, open: 150, high: 151, low: 149, close: 150 }));
    expect(nextSessionIntraday(five, flat, 181)).toBeNull();
    // A trigger more than a daily ATR from the price is not a plan.
    expect(nextSessionIntraday(five, daily, 150)).toBeNull();
  });

  it("adds today's session as a daily bar so a crash day flips the trend", () => {
    const crash = session(80, [179, 170, 160, 150, 140, 130]);
    const withToday = withSessionBar(daily, crash, 130);
    expect(withToday).toHaveLength(81);
    expect(withToday.at(-1)).toMatchObject({ open: 179, close: 130 });
    // Already present: unchanged.
    expect(withSessionBar(withToday, crash, 130)).toHaveLength(81);
  });

  it('plans and backtests a swing breakout on daily bars', () => {
    const s = nextSessionSwing(daily, 180);
    expect(s).toMatchObject({ style: 'SWING', kind: 'NEXT_SESSION', side: 'BUY', strategyId: 'DAILY_BREAKOUT', rewardRisk: 2 });
    const bt = backtestSwingRule(daily);
    expect(bt.source).toBe('RULE');
    // A steady uptrend breaks out every day and reaches the 2R target.
    expect(bt.trades).toBeGreaterThan(0);
    expect(bt.expectancyR!).toBeGreaterThan(0);
  });
});
