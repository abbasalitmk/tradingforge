import { describe, it, expect } from 'vitest';
import { checkClaudePlan, planLimits, replannedSetup } from './claude-plan.ts';
import type { LiveSetup } from './live.ts';

const cfg = { minStopPct: 0.85, minStopDailyAtr: 0.12, minRewardRisk: 1.7, maxTargetDailyAtr: 1.25 };
const day = { high: 1010, low: 990 };
const buy = planLimits('BUY', 1000, 4, 24, day, cfg)!;
const good = { kind: 'PULLBACK' as 'NOW' | 'PULLBACK', entry: 1000, stop: 991, target: 1016, confidence: 80 };
const check = (p: Partial<typeof good>, price = 1000) =>
  checkClaudePlan({ ...good, ...p }, 'BUY', price, 4, buy, 65);
const why = (r: ReturnType<typeof check>) => (r.ok ? 'ok' : r.reason);

describe('planLimits', () => {
  it('takes the stricter stop floor and the reach of the day', () => {
    expect(buy).toEqual({ minStopPct: 0.85, maxStopPct: 2, minRewardRisk: 1.7, furthestTarget: 1020, maxPullback: 10 });
    expect(planLimits('SELL', 1000, 4, 24, day, cfg)!.furthestTarget).toBe(980);
    expect(planLimits('BUY', 1000, 4, 100, day, cfg)!.minStopPct).toBeCloseTo(1.2);
  });
  it('makes no plan without the day range or ATR', () => {
    expect(planLimits('BUY', 1000, null, 24, day, cfg)).toBeNull();
    expect(planLimits('BUY', 1000, 4, null, day, cfg)).toBeNull();
    expect(planLimits('BUY', 1000, 4, 24, null, cfg)).toBeNull();
  });
});

describe('checkClaudePlan drops any plan that misses a limit', () => {
  it('never enters at once on Claude\'s word, only on a pullback', () => {
    expect(why(check({ kind: 'NOW' }))).toContain('does not wait');
  });
  it('enters at the live price once the pullback has come', () => {
    expect(check({})).toEqual({ ok: true, plan: { kind: 'NOW', entry: 1000, stop: 991, target: 1016, rewardRisk: 1.78 } });
  });
  it('waits for a pullback at the planned price', () => {
    expect(check({ kind: 'PULLBACK', entry: 995, stop: 986, target: 1012 })).toEqual({ ok: true, plan: { kind: 'PULLBACK', entry: 995, stop: 986, target: 1012, rewardRisk: 1.89 } });
    expect(why(check({ kind: 'PULLBACK', entry: 988, stop: 979, target: 1010 }))).toContain('away (max');
    // The pullback already came: enter at the live price.
    expect(check({ kind: 'PULLBACK', entry: 1000.5 })).toMatchObject({ ok: true, plan: { kind: 'NOW', entry: 1000 } });
  });
  it('refuses bad levels', () => {
    expect(why(check({ stop: 994 }))).toContain('stop 0.60%');
    expect(why(check({ stop: 975, target: 1019 }))).toContain('max 2%');
    expect(why(check({ target: 1014 }))).toContain('R:R 1.56 < 1.7');
    expect(why(check({ target: 1021 }))).toContain("today's range");
    expect(why(check({ stop: 1002 }))).toContain('through the planned stop');
    expect(why(check({ target: 999 }))).toContain('past the planned target');
    expect(why(check({ kind: 'PULLBACK', entry: 990.5 }))).toContain('wrong side');
    expect(why(check({ target: Number.NaN }))).toContain('unusable');
    expect(why(check({ confidence: 60 }))).toContain('confidence');
  });
  it('waits while price is above the entry, and drops the plan once it is out of reach', () => {
    expect(check({}, 1002.5)).toMatchObject({ ok: true, plan: { kind: 'PULLBACK', entry: 1000 } });
    expect(why(check({}, 1011))).toContain('away (max');
    expect(why(check({}, 990.5))).toContain('through the planned stop');
  });
  it('mirrors for a SELL', () => {
    const sell = planLimits('SELL', 1000, 4, 24, day, cfg)!;
    const p = (x: object) => checkClaudePlan({ kind: 'PULLBACK', entry: 1005, stop: 1014, target: 988, confidence: 70, ...x }, 'SELL', 1000, 4, sell, 65);
    expect(p({})).toMatchObject({ ok: true, plan: { kind: 'PULLBACK', entry: 1005, rewardRisk: 1.89 } });
    expect(p({ target: 979 }).ok).toBe(false);
    expect(p({ stop: 999 }).ok).toBe(false);
  });
});

describe('replannedSetup', () => {
  it('moves the setup and its lead signal to the plan and clears the old verdicts', () => {
    const s = {
      symbol: 'X', side: 'BUY', style: 'INTRADAY', primaryStrategyId: 'A', entry: 1003, stopLoss: 1000, target: 1006, rewardRisk: 1, signalEntry: 996,
      levelsBlocked: true, confirmFor: ['FLAT_NIFTY'], needsClaudeConfirm: true, quality: 80,
      votes: [{ strategyId: 'A', signal: { entry: 100300, stopLoss: 100000, target: 100600, atr: 4 } }, { strategyId: 'B', signal: { entry: 1 } }],
    } as unknown as LiveSetup;
    const r = replannedSetup(s, { kind: 'NOW', entry: 1000, stop: 991, target: 1016, rewardRisk: 1.78 });
    expect(r).toMatchObject({ entry: 1000, barCloseEntry: 1000, signalEntry: 1000, stopLoss: 991, target: 1016, rewardRisk: 1.78, quality: 80 });
    expect(r.votes[0]!.signal).toMatchObject({ entry: 100000, stopLoss: 99100, target: 101600, atr: 4 });
    expect(r.votes[1]!.signal).toMatchObject({ entry: 1 });
    expect(r.levelsBlocked).toBeUndefined();
    expect(r.needsClaudeConfirm).toBeUndefined();
  });
});
