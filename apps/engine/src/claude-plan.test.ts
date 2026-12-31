import { describe, it, expect } from 'vitest';
import {
  checkClaudePlan, liveReplansUsed, planAskDue, planAsked, planEntryBlocker, planLimits, planMarketBlocker, planRefusals, setupKey, replannedSetup,
  PLAN_ASKS_PER_SETUP, PLAN_NO_ANSWER_RETRIES, PLAN_NO_ANSWER_RETRY_MS, PLAN_RETRY_MS, type PlanAsk,
} from './claude-plan.ts';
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
    const r = replannedSetup(s, { kind: 'NOW', entry: 1000, stop: 991, target: 1016, rewardRisk: 1.78 }, 1003);
    expect(r).toMatchObject({ entry: 1000, barCloseEntry: 1000, signalEntry: 1000, stopLoss: 991, target: 1016, rewardRisk: 1.78, quality: 80 });
    expect(r.votes[0]!.signal).toMatchObject({ entry: 100000, stopLoss: 99100, target: 101600, atr: 4, indicators: { livePrice: 1003 } });
    expect(r.votes[1]!.signal).toMatchObject({ entry: 1 });
    expect(r.levelsBlocked).toBeUndefined();
    expect(r.needsClaudeConfirm).toBeUndefined();
  });
});

describe('liveReplansUsed: which orders use up LIVE\'s re-planned entries a day', () => {
  type P = Parameters<typeof liveReplansUsed>[0] extends Iterable<infer T> ? T : never;
  const DAY = 1_000_000;
  const pos = (id: string, over: Partial<P> = {}): P => ({
    id: id as P['id'], broker: 'UPSTOX', openedAt: DAY + 1, state: 'CLOSED', filledQuantity: 10, exitReason: null, exitWanted: null,
    aiMeta: { claude: { replanned: 'PULLBACK' } } as unknown as NonNullable<P['aiMeta']>, ...over,
  });
  const expired = pos('INFY', { state: 'CANCELLED', filledQuantity: 0, exitWanted: 'ENTRY_EXPIRED' });

  it('24 Dec 2026: the filled VIKRAMSOLR counts, the expired INFY gives its place back', () => {
    expect(liveReplansUsed([pos('VIKRAMSOLR'), expired], [], DAY)).toBe(1);
  });
  it('counts an order still waiting, not one the broker refused', () => {
    expect(liveReplansUsed([], [pos('A', { state: 'ENTRY_PENDING', filledQuantity: 0 })], DAY)).toBe(1);
    expect(liveReplansUsed([pos('A', { state: 'CANCELLED', filledQuantity: 0, exitReason: 'invalid price' })], [], DAY)).toBe(0);
  });
  it('counts a part fill whose rest was cancelled', () => {
    expect(liveReplansUsed([{ ...expired, filledQuantity: 3 }], [], DAY)).toBe(1);
  });
  it('counts a position once, as it is now', () => {
    expect(liveReplansUsed([pos('INFY', { state: 'ENTRY_PENDING', filledQuantity: 0 })], [expired], DAY)).toBe(0);
    expect(liveReplansUsed([pos('A')], [pos('A')], DAY)).toBe(1);
  });
  it('leaves out PAPER, yesterday and entries on the engine\'s own levels', () => {
    expect(liveReplansUsed([pos('A', { broker: 'PAPER' }), pos('B', { openedAt: DAY - 1 }), pos('C', { aiMeta: {} as unknown as NonNullable<P['aiMeta']> })], [], DAY)).toBe(0);
  });
});

describe('asking Claude for a plan again', () => {
  it('waits the full time after an answer', () => {
    const a = planAsked(undefined, 0, true);
    expect(planAskDue(undefined, 0)).toBe(true);
    expect(planAskDue(a, PLAN_RETRY_MS - 1)).toBe(false);
    expect(planAskDue(a, PLAN_RETRY_MS)).toBe(true);
  });
  it('asks again soon after no answer, without using up an ask', () => {
    const a = planAsked(undefined, 0, false);
    expect(a.count).toBe(0);
    expect(planAskDue(a, PLAN_NO_ANSWER_RETRY_MS - 1)).toBe(false);
    expect(planAskDue(a, PLAN_NO_ANSWER_RETRY_MS)).toBe(true);
  });
  it('an outage cannot loop: the day\'s calls per setup are bounded', () => {
    let ask: PlanAsk | undefined;
    let calls = 0;
    for (let now = 0; now < 6 * 3_600_000; now += 5_000) {
      if (!planAskDue(ask, now)) continue;
      calls++;
      ask = planAsked(ask, now, false);
    }
    expect(calls).toBe(PLAN_ASKS_PER_SETUP * (PLAN_NO_ANSWER_RETRIES + 1));
  });
});

describe('planRefusals: Claude\'s no to a setup stands for the day', () => {
  type Row = Parameters<typeof planRefusals>[0] extends Iterable<infer T> ? T : never;
  const row = (over: Partial<Row>): Row => ({ at: 100, symbol: 'MEESHO', side: 'BUY', strategyId: 'SUPERTREND_MOMENTUM', verdict: 'REJECT', why: 'no honest target', plan: { kind: 'NOW', waitMin: 0, problems: [], was: { entry: 1, stop: 1, target: 1, rewardRisk: 1 } }, ...over });
  const key = setupKey({ symbol: 'MEESHO', side: 'BUY', strategyId: 'SUPERTREND_MOMENTUM' });

  it('keeps the first refusal, newest rows first as in the log', () => {
    expect(planRefusals([row({ at: 300, why: 'later' }), row({})], 50).get(key)).toEqual({ at: 100, why: 'no honest target' });
  });
  it('another strategy or side on the same stock is a different setup', () => {
    const no = planRefusals([row({})], 50);
    expect(no.has(setupKey({ symbol: 'MEESHO', side: 'SELL', strategyId: 'SUPERTREND_MOMENTUM' }))).toBe(false);
    expect(no.has(setupKey({ symbol: 'MEESHO', side: 'BUY', strategyId: 'ORB_SUPERTREND' }))).toBe(false);
  });
  it('a plan, no answer, an entry check or yesterday\'s refusal is not a no', () => {
    const { plan: _p, ...check } = row({});
    expect(planRefusals([row({ verdict: 'CONFIRM' }), row({ verdict: null }), check, row({ at: 10 })], 50).size).toBe(0);
  });
});

describe('planRefusals: the second check', () => {
  const second = (verdict: 'CONFIRM' | 'CAUTION' | 'REJECT' | null) => ({ at: 120, verdict, why: 'handed back', codes: [], confidence: 60, latencyMs: 1, input: '' });
  const row = (verdict: Parameters<typeof second>[0]) => ({ at: 100, symbol: 'LODHA', side: 'SELL' as const, strategyId: 'GMMA_TREND', verdict: 'CONFIRM' as const, why: 'clean', second: second(verdict) });
  it('that does not confirm stands for the day; a second CONFIRM or no answer does not', () => {
    for (const v of ['CAUTION', 'REJECT'] as const) expect(planRefusals([row(v)], 50).get(setupKey(row(v)))).toEqual({ at: 120, why: 'handed back' });
    expect(planRefusals([row('CONFIRM'), row(null)], 50).size).toBe(0);
  });
});

describe('a plan must be alive at its own entry price', () => {
  const setup = (over: object, indicators: object) => ({
    symbol: 'X', side: 'SELL', style: 'INTRADAY', primaryStrategyId: 'ORB_SUPERTREND', entry: 1690, barCloseEntry: 1690, signalEntry: 1690,
    stopLoss: 1706, target: 1670, rewardRisk: 1.25, agreeing: [], conflicting: [], reasons: [],
    votes: [{ strategyId: 'ORB_SUPERTREND', signal: { entry: 169000, stopLoss: 170600, target: 167000, indicators } }], ...over,
  } as unknown as LiveSetup);
  const plan = (entry: number) => ({ kind: 'PULLBACK' as const, entry, stop: 1713, target: 1670, rewardRisk: 1.97 });

  it('31 Dec 2026, OBEROIRLTY: a sell planned back inside the opening range is dropped', () => {
    const s = setup({}, { orbHigh: 1720, orbLow: 1698.1 });
    expect(planEntryBlocker(s, plan(1698.5))).toMatch(/already failed: breakdown failed/);
    expect(planEntryBlocker(s, plan(1697))).toBeNull();
    // Also when the plan keeps the setup's own entry.
    expect(planEntryBlocker(setup({ entry: 1698.5 }, { orbHigh: 1720, orbLow: 1698.1 }), plan(1698.5))).toMatch(/breakdown failed/);
  });
  it('drops a pullback to the wrong side of the VWAP, measured from the setup\'s own bar close', () => {
    const s = setup({ primaryStrategyId: 'GMMA_TREND', votes: [{ strategyId: 'GMMA_TREND', signal: { entry: 169000, stopLoss: 170600, target: 167000, indicators: { vwap: 1695 } } }] }, {});
    expect(planEntryBlocker(s, plan(1696))).toMatch(/climbed above session VWAP/);
    expect(planEntryBlocker(s, plan(1694))).toBeNull();
  });
});

describe('a re-planned entry goes only with the NIFTY', () => {
  it('31 Dec 2026, URBANCO: no re-planned sell while the NIFTY is rising, fades too', () => {
    expect(planMarketBlocker('SELL', 'BUY', { marketFilter: true })).toMatch(/NIFTY is rising/);
    expect(planMarketBlocker('SELL', null, { marketFilter: true })).toMatch(/no clear direction/);
    expect(planMarketBlocker('BUY', undefined, { marketFilter: true })).toMatch(/unknown/);
  });
  it('passes with the NIFTY, or with the rule off', () => {
    expect(planMarketBlocker('SELL', 'SELL', { marketFilter: true })).toBeNull();
    expect(planMarketBlocker('SELL', 'BUY', { marketFilter: false })).toBeNull();
  });
});
