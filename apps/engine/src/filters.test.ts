import { describe, it, expect } from 'vitest';
import { FixedClock, type Paise } from '@tradeforger/core';
import { evaluate, DEFAULT_LIMITS, type RiskSnapshot } from '@tradeforger/safety';
import { pickUniverse, type QuoteLite } from '@tradeforger/strategy';
import { decide, breadthBlocker, lateEntryBlocker, morningRangeAtr, relativeVolume, twoSidedChopReason, computeSectorBreadth, shareAboveVwap, retestWaitMin, AutoConfigSchema, DEFAULT_AUTO, type ClosedBarCacheEntry, type AutoConfig, type DecisionContext, type Target } from './live.ts';

/*
 * Acceptance check of every entry filter against the AutoPilot settings the
 * production engine runs (GET /auto/config, 27 Nov 2026, after the 20-month review). A clean setup
 * must pass; breaking any one rule must block it with that rule's reason.
 */
const PRODUCTION = AutoConfigSchema.parse({
  enabled: true, targetMode: 'ALL_SCANNED', targetSymbol: 'RELIANCE', minPrice: 50, maxPrice: 3000,
  segments: { intraday: true, swing: false, fno: false }, minQuality: 70, minRewardRisk: 1.5, minNetRewardRisk: 1.25,
  confirmSeconds: 2, strategies: [], maxEntriesPerDay: 5, maxEntriesMorning: 5, maxEntriesAfternoon: 3, maxPerSector: 2,
  reentryCooldownMin: 5, closedBarEntries: true, htfBias: true, htfBiasStrict: false, maxVwapStretchAtr: 5, maxSetupAgeMin: 10,
  minStopPct: 0.65, stopClusterGuard: true, marketFilter: true, marketAboveOpen: true, relativeStrength: true, targetR: 2.5, maxTargetDailyAtr: 1.5,
  minRoomDailyAtr: 0.5, maxEntryChaseAtr: 0.5, stagedTrail: true, maxCostPctOfRisk: 20, maxOpenPositions: 5, maxPerStrategy: 2,
  maxSameSide: 3, trailStop: false, pauseLosingStrategies: true, skipFailedStrategies: false, tradeSide: 'BUY', autoUniverse: true,
  autoUniverseSize: 15, maxLeverage: 3, autoUniverseMinTurnoverCr: 25, maxSpreadPct: 0.15, stallExit: false, stallBars: 4, stallMinR: 0.25,
  // Every LIVE filter is checked here; aggressive PAPER's skips are tested on their own below.
  paperAggressive: false,
  // Pre-21-Dec-2026 caps and strict top-N.
  claudeConfirmUnranked: false, againstNiftyClaude: false, paperMaxEntriesPerDay: 100, paperMaxOpenPositions: 40, paperMaxPerStrategy: 3, paperMaxSameSide: 20, paperMaxPerSector: 8,
});

const up = { side: 'BUY' as const, vwapSide: 'BUY' as const, emaSide: 'BUY' as const, close: 101, vwap: 100, ema20: 100.5, ema50: 99, adx: 28, reason: '15-min up' };
type Setup = Parameters<typeof decide>[0];
/** ₹500 entry, 1% stop, 2.5R — inside every production threshold. */
const clean: Setup = {
  instrumentKey: 'NSE_EQ|X', symbol: 'X', style: 'INTRADAY', side: 'BUY', entry: 500, stopLoss: 495, target: 512.5,
  rewardRisk: 2.5, quality: 80, primaryStrategyId: 'GAP_AND_GO', agreeing: [], conflicting: [], votes: [], reasons: [],
  generatedAt: 0, stableSince: 0, stableSeconds: 30, partialBar: false, invalidReason: null, bias: up,
  marketSide: 'BUY', relStrengthPct: 1, vwapStretchAtr: 1, atr: 2, barCloseEntry: 500, signalEntry: 500,
};
const target: Target = { instrumentKey: 'NSE_EQ|X', symbol: 'X', fnoUnderlying: false, cashTradeable: true, sector: 'Banks' };
const ctx: DecisionContext = {
  mode: 'PAPER', approved: () => false, entriesToday: 0, session: 'MORNING', entriesBySession: { MORNING: 0, AFTERNOON: 0 },
  reentryWaitSec: () => 0, open: { total: 0, byStrategy: {}, bySide: { BUY: 0, SELL: 0 }, bySector: {} },
  record: () => null, verdict: () => null,
};
const blockers = (s: Partial<Setup> = {}, c: Partial<DecisionContext> = {}, cfg: Partial<typeof PRODUCTION> = {}) =>
  decide({ ...clean, ...s }, target, { ...PRODUCTION, ...cfg }, { ...ctx, ...c }).blockers;

describe('production AutoPilot filters', () => {
  it('lets a clean setup through', () => {
    expect(blockers()).toEqual([]);
  });

  it('trades a failed strategy in PAPER (skip failed is off) but not in LIVE unless paper-ranked', () => {
    const failed = { verdict: () => ({ status: 'REJECTED' as const, oosExpectancyR: -0.2 }) };
    expect(blockers({}, failed)).toEqual([]);
    expect(blockers({}, { ...failed, mode: 'LIVE' }).join()).toMatch(/not in the top 10 intraday paper strategies/);
    expect(blockers({}, { ...failed, mode: 'LIVE', paperLive: () => true })).toEqual([]);
  });

  it('lets a stock well ahead of a directionless NIFTY through when the exemption is set', () => {
    expect(blockers({ marketSide: null, relStrengthPct: 2 }, {}, { marketFlatRsPct: 1.5 })).toEqual([]);
    expect(blockers({ marketSide: 'SELL', relStrengthPct: 2 }, {}, { marketFlatRsPct: 1.5 }).join()).toMatch(/NIFTY is falling/);
  });

  const cases: Array<[string, () => string[], RegExp]> = [
    ['autopilot off', () => blockers({}, {}, { enabled: false }), /autonomous mode off/],
    ['price below ₹50', () => blockers({ entry: 40, stopLoss: 39.5, target: 41.25 }), /price ₹40\.00 < min ₹50/],
    ['price above ₹3000', () => blockers({ entry: 3500, stopLoss: 3465, target: 3587.5 }), /price ₹3500\.00 > max ₹3000/],
    ['stop under 0.65%', () => blockers({ stopLoss: 497.5, target: 506.25 }), /stop 0\.50% from entry/],
    ['quality under 70', () => blockers({ quality: 65 }), /quality 65 < 70/],
    ['R:R under 1.5', () => blockers({ rewardRisk: 1.2 }), /R:R 1\.20 < 1\.5/],
    ['short while buy-only', () => blockers({ side: 'SELL', stopLoss: 505, target: 487.5, marketSide: 'SELL', relStrengthPct: -1, bias: { ...up, side: 'SELL', vwapSide: 'SELL', emaSide: 'SELL' } }), /direction filter is buy only/],
    ['against the 15-min trend', () => blockers({ bias: { ...up, side: 'SELL', vwapSide: 'SELL', emaSide: 'SELL', reason: 'down' } }), /against a 15-min trend/],
    ['NIFTY falling', () => blockers({ marketSide: 'SELL' }), /NIFTY is falling/],
    ['NIFTY without a clear direction', () => blockers({ marketSide: null }), /NIFTY has no clear direction/],
    ['flat NIFTY, stock not far enough ahead', () => blockers({ marketSide: null, relStrengthPct: 1 }, {}, { marketFlatRsPct: 1.5 }), /no clear direction — no longs \(and not 1\.5% ahead of it\)/],
    ['weaker than NIFTY', () => blockers({ relStrengthPct: -0.4 }), /weaker than required/],
    ['chasing far from VWAP', () => blockers({ vwapStretchAtr: 6 }), /chases a move 6\.0 ATR from VWAP \(max 5\)/],
    ['entry chased past the bar close', () => blockers({ entry: 502, barCloseEntry: 500 }), /entry chased 1\.00 ATR past bar close/],
    ['not held long enough', () => blockers({ stableSeconds: 1 }), /stable 1s < 2s/],
    ['stale signal', () => blockers({ stableSeconds: 11 * 60 }), /stale: signalling for 11 min/],
    ['already invalidated', () => blockers({ invalidReason: 'price ₹494 already through stop ₹495' }), /already through stop/],
    ['LIVE daily entry cap', () => blockers({}, { mode: 'LIVE' as const, paperLive: () => true, entriesToday: 5 }), /daily entry cap 5 reached/],
    ['PAPER daily entry cap', () => blockers({}, { entriesToday: 100 }), /daily entry cap 100 reached/],
    ['LIVE morning entry cap', () => blockers({}, { mode: 'LIVE' as const, paperLive: () => true, entriesBySession: { MORNING: 5, AFTERNOON: 0 } }), /morning entry cap 5 reached/],
    ['LIVE afternoon entry cap', () => blockers({}, { mode: 'LIVE' as const, paperLive: () => true, session: 'AFTERNOON', entriesBySession: { MORNING: 0, AFTERNOON: 3 } }), /afternoon entry cap 3 reached/],
    ['re-entry cooldown', () => blockers({}, { reentryWaitSec: () => 120 }), /re-entry cooldown: X closed recently, 120s left/],
    ['LIVE: 5 positions open', () => blockers({}, { mode: 'LIVE' as const, paperLive: () => true, open: { total: 5, byStrategy: {}, bySide: { BUY: 2, SELL: 3 }, bySector: {} } }), /5 positions open \(max 5\)/],
    ['PAPER: 40 positions open', () => blockers({}, { open: { total: 40, byStrategy: {}, bySide: { BUY: 20, SELL: 20 }, bySector: {} } }), /40 positions open \(max 40\)/],
    ['PAPER: 3 from the same strategy', () => blockers({}, { open: { total: 3, byStrategy: { GAP_AND_GO: 3 }, bySide: { BUY: 3, SELL: 0 }, bySector: {} } }), /3 open from GAP_AND_GO \(max 3\)/],
    ['LIVE: 2 from the same strategy', () => blockers({}, { mode: 'LIVE' as const, paperLive: () => true, open: { total: 2, byStrategy: { GAP_AND_GO: 2 }, bySide: { BUY: 2, SELL: 0 }, bySector: {} } }), /2 open from GAP_AND_GO \(max 2\)/],
    ['strategy outside an enabled list', () => blockers({ primaryStrategyId: 'GMMA_TREND' }, {}, { strategies: ['GAP_AND_GO'] }), /GMMA_TREND not enabled/],
    ['LIVE: 3 longs open', () => blockers({}, { mode: 'LIVE' as const, paperLive: () => true, open: { total: 3, byStrategy: {}, bySide: { BUY: 3, SELL: 0 }, bySector: {} } }), /3 long positions open \(max 3\)/],
    ['LIVE: 2 in the same sector', () => blockers({}, { mode: 'LIVE' as const, paperLive: () => true, open: { total: 2, byStrategy: {}, bySide: { BUY: 2, SELL: 0 }, bySector: { Banks: 2 } } }), /2 open in Banks \(max 2 per sector\)/],
    ['failed validation, when skipping failed (LIVE)', () => blockers({}, { mode: 'LIVE' as const, approved: () => true, verdict: () => ({ status: 'REJECTED', oosExpectancyR: -0.2 }) }, { skipFailedStrategies: true }), /failed validation/],
    ['LIVE: losing record paused', () => blockers({}, { mode: 'LIVE' as const, paperLive: () => true, record: () => ({ trades: 25, expectancyR: -0.1 }) }), /paused: -0\.10R expectancy over its last 25 live trades/],
    ['LIVE needs an approved strategy', () => blockers({}, { mode: 'LIVE' }), /has no APPROVED version \(required in LIVE\)/],
  ];
  for (const [name, run, reason] of cases) {
    it(`blocks: ${name}`, () => {
      const b = run();
      expect(b.some((x) => reason.test(x)), `blockers were: ${JSON.stringify(b)}`).toBe(true);
    });
  }
  it('aggressive PAPER skips the market-context filters and records which, keeping the quality gates', () => {
    // paperRespectFilters [] = the original fully aggressive PAPER (every context filter tag-only).
    const aggressive = (s: Partial<Setup>, c: Partial<DecisionContext> = {}) =>
      decide({ ...clean, ...s }, target, { ...PRODUCTION, paperAggressive: true, paperRespectFilters: [] }, { ...ctx, ...c });
    const against = aggressive({
      entry: 3500, stopLoss: 3465, target: 3587.5, barCloseEntry: 3500, signalEntry: 3500, marketSide: 'SELL', relStrengthPct: -0.4, vwapStretchAtr: 6,
      bias: { ...up, side: 'SELL', vwapSide: 'SELL', emaSide: 'SELL', reason: 'down' },
    });
    expect(against.blockers).toEqual([]);
    expect(against.paperSkipped?.sort()).toEqual(['HTF_BIAS', 'MARKET', 'PRICE_RANGE', 'REL_STRENGTH', 'VWAP_STRETCH']);
    expect(aggressive({}).paperSkipped).toBeUndefined();
    // Setup quality still decides, and LIVE keeps every filter.
    expect(aggressive({ quality: 65, rewardRisk: 1.2 }).blockers).toEqual(expect.arrayContaining(['quality 65 < 70', 'R:R 1.20 < 1.5']));
    // The stop floor (between 0.75% viable floor and minStopPct) is tag-only in aggressive PAPER (STOP_FLOOR) and blocks in LIVE;
    // micro-stops under 0.75% hard-block in both PAPER and LIVE.
    const tight = decide({ ...clean, stopLoss: 496.1, target: 509.75 }, target, { ...PRODUCTION, minStopPct: 0.85, paperAggressive: true, paperRespectFilters: [] }, ctx);
    expect(tight.blockers.join()).not.toMatch(/from entry/);
    expect(tight.paperSkipped).toContain('STOP_FLOOR');
    expect(decide({ ...clean, stopLoss: 496.1, target: 509.75 }, target, { ...PRODUCTION, minStopPct: 0.85, paperAggressive: true, paperRespectFilters: [] }, { ...ctx, mode: 'LIVE', paperLive: () => true }).blockers.join()).toMatch(/stop 0\.78% from entry/);
    expect(aggressive({ stopLoss: 497.5, target: 506.25 }).blockers.join()).toMatch(/minimum viable floor/);
    expect(aggressive({ marketSide: 'SELL' }, { mode: 'LIVE', paperLive: () => true }).blockers.join()).toMatch(/NIFTY is falling/);
  });
});

describe('production stock-picking filters', () => {
  const q = (symbol: string, ltp: number, over: Partial<QuoteLite> = {}): QuoteLite => ({
    instrumentKey: `NSE_EQ|${symbol}`, symbol, name: symbol, ltp, open: ltp / 1.015, high: ltp * 1.002, low: ltp / 1.02,
    prevClose: ltp / 1.02, volume: Math.ceil(60e7 / ltp), bid: ltp * 0.9998, ask: ltp * 1.0002, ...over,
  });
  const pick = (quotes: QuoteLite[]) => pickUniverse(quotes, {
    size: PRODUCTION.autoUniverseSize, minTurnoverCr: PRODUCTION.autoUniverseMinTurnoverCr, minPrice: PRODUCTION.minPrice,
    maxPrice: PRODUCTION.maxPrice, side: PRODUCTION.tradeSide, maxSpreadPct: PRODUCTION.maxSpreadPct,
  }).map((x) => x.symbol);


  it('LIVE lets a strong setup trade against the NIFTY at reduced size, and only a strong one', () => {
    const live = { ...ctx, mode: 'LIVE' as const, paperLive: () => true };
    const strong = { marketSide: 'SELL' as const, quality: 97, agreeing: [] as string[], conflicting: [] as string[] };
    const d = decide({ ...clean, ...strong }, target, PRODUCTION, live);
    expect(d.blockers.join()).not.toMatch(/NIFTY is falling/);
    expect(d.marketExempt).toBe(true);
    // Not strong enough, a dissenting strategy, or the exemption off: the NIFTY rule blocks.
    expect(decide({ ...clean, ...strong, quality: 89 }, target, PRODUCTION, live).blockers.join()).toMatch(/NIFTY is falling/);
    expect(decide({ ...clean, ...strong, quality: 90 }, target, PRODUCTION, live).marketExempt).toBe(true); // no agreement needed
    expect(decide({ ...clean, ...strong }, target, { ...PRODUCTION, marketExemptMinAgreeing: 1 }, live).blockers.join()).toMatch(/NIFTY is falling/);
    expect(decide({ ...clean, ...strong, conflicting: ['Y'] }, target, PRODUCTION, live).blockers.join()).toMatch(/NIFTY is falling/);
    expect(decide({ ...clean, ...strong }, target, { ...PRODUCTION, marketStrongExempt: false }, live).blockers.join()).toMatch(/NIFTY is falling/);
    // With the market, nothing to exempt.
    expect(decide({ ...clean, ...strong, marketSide: 'BUY' }, target, PRODUCTION, live).marketExempt).toBeUndefined();
  });

  it('PAPER can be told to respect the NIFTY and entry-location filters LIVE applies (paperRespectFilters)', () => {
    const cfg = { ...PRODUCTION, paperAggressive: true, entryLocationFilter: true, paperRespectFilters: ['MARKET', 'ENTRY_LOCATION'] as AutoConfig['paperRespectFilters'] };
    const d = (s: Partial<Setup>, c: Partial<typeof cfg> = {}) => decide({ ...clean, ...s }, target, { ...cfg, ...c }, ctx);
    // Against a falling NIFTY: refused in PAPER as in LIVE.
    expect(d({ marketSide: 'SELL' }).blockers.join()).toMatch(/NIFTY is falling/);
    // A long below VWAP: refused too.
    expect(d({ vwapStretchAtr: -0.5 }).blockers.join()).toMatch(/long below the session VWAP/);
    // The other context filters stay tag-only.
    const weaker = d({ relStrengthPct: -0.4 });
    expect(weaker.blockers).toEqual([]);
    expect(weaker.paperSkipped).toContain('REL_STRENGTH');
    // With the filter off for LIVE, PAPER only tags it again.
    const off = d({ marketSide: 'SELL' }, { marketFilter: false });
    expect(off.blockers).toEqual([]);
    expect(off.paperSkipped).toContain('MARKET');
  });
  it('keeps a liquid mover in the band and drops each one that breaks a rule', () => {
    expect(pick([
      q('GOOD', 500),
      q('CHEAP', 40),
      q('PRICEY', 3500),
      q('THIN', 500, { volume: 100_000 }),
      q('WIDE', 500, { bid: 499, ask: 501 }),
      q('BAND5', 500, { upperCircuit: (500 / 1.02) * 1.05, lowerCircuit: (500 / 1.02) * 0.95 }),
      q('FALLING', 500, { prevClose: 510, open: 505 }),
    ])).toEqual(['GOOD']);
  });

  it('with fillLiquid and wider move caps, also takes flat liquid stocks and big movers', () => {
    const wide = (quotes: QuoteLite[]) => pickUniverse(quotes, {
      size: 10, minTurnoverCr: PRODUCTION.autoUniverseMinTurnoverCr, side: 'BOTH', multiBucket: true,
      maxChangePct: 20, maxRangePct: 20, fillLiquid: true,
    }).map((x) => x.symbol).sort();
    expect(wide([
      q('GOOD', 500),
      q('FLAT', 500, { prevClose: 500, open: 500, high: 503, low: 494 }), // no move to hold: only the fill takes it
      q('SPIKE', 435, { prevClose: 437.75, open: 439.3, high: 444.7, low: 408.6 }), // CUPID, 15 Dec: 8.3% range
      q('THIN', 500, { volume: 100_000, prevClose: 500, open: 500 }),
    ])).toEqual(['FLAT', 'GOOD', 'SPIKE']);
  });
});

describe('jumpy-day guard', () => {
  const jumpy: Target = { ...target, dayMovePct: -0.5, dayRangePct: 8.3 };
  it('LIVE refuses a stock already past a 7.5% range or a ±5% move', () => {
    const live = { ...ctx, mode: 'LIVE' as const, paperLive: () => true };
    expect(decide(clean, jumpy, PRODUCTION, live).blockers.join()).toMatch(/jumpy day: 8.3% day range/);
    expect(decide(clean, { ...target, dayMovePct: 6, dayRangePct: 6 }, PRODUCTION, live).blockers.join()).toMatch(/jumpy day: \+6.0% today/);
    expect(decide(clean, { ...target, dayMovePct: 4, dayRangePct: 7 }, PRODUCTION, live).blockers.join()).not.toMatch(/jumpy/);
  });
  it('aggressive PAPER trades it and tags JUMPY_DAY for the filter study', () => {
    const d = decide(clean, jumpy, { ...PRODUCTION, paperAggressive: true }, ctx);
    expect(d.blockers.join()).not.toMatch(/jumpy/);
    expect(d.paperSkipped).toContain('JUMPY_DAY');
  });
});

describe('production loss limits', () => {
  // ₹50,000 risk capital, 2% daily loss limit (TF_DAILY_LOSS_LIMIT_PCT) — mid-session.
  const clock = new FixedClock(new Date('2026-11-27T05:00:00Z'));
  const limits = { ...DEFAULT_LIMITS, dailyLossPct: 2 };
  const snap = (over: Partial<RiskSnapshot> = {}): RiskSnapshot => ({
    startingCapitalPaise: 5_000_000 as Paise, realisedPnlPaise: 0 as Paise, unrealisedPnlPaise: 0 as Paise, openPositions: 0,
    ordersToday: 0, consecutiveLosses: 0, rejectsLast5Min: 0, orderTimestamps: [], lastTickMs: clock.ms(),
    marginUtilisationPct: 0, divergenceDetected: false, manualHalt: false, worstOpenLossPaise: 0 as Paise, ...over,
  });
  const trips = (s: Partial<RiskSnapshot>) => evaluate(snap(s), limits, clock).trips.map((t) => t.id);

  it('allows entries on a clean day', () => {
    expect(evaluate(snap(), limits, clock).allowEntries).toBe(true);
  });
  it('stops new entries at a ₹1,000 (2%) daily loss, realised plus open', () => {
    expect(trips({ realisedPnlPaise: -60_000 as Paise, unrealisedPnlPaise: -40_000 as Paise })).toContain('DAILY_LOSS');
    expect(trips({ realisedPnlPaise: -99_900 as Paise })).not.toContain('DAILY_LOSS');
  });
  it('stops new entries after the losing streak and on a stale feed', () => {
    expect(trips({ consecutiveLosses: limits.maxConsecutiveLosses })).toContain('CONSECUTIVE_LOSSES');
    expect(trips({ lastTickMs: clock.ms() - 15_000 })).toContain('FEED_STALE');
  });
});

describe('relative volume', () => {
  const day = (d: number, bars: number, volume: number) => Array.from({ length: bars }, (_, i) => ({
    ts: Date.UTC(2026, 11, d, 3, 45 + 5 * i), open: 100, high: 101, low: 99, close: 100, volume,
  }));
  const prior = [...day(14, 75, 100), ...day(15, 75, 200), ...day(16, 75, 300)];

  it('compares today with the usual volume by the same time, not the whole day', () => {
    expect(relativeVolume([...prior, ...day(17, 6, 500)], '2026-12-17')).toBeCloseTo(2.5);
    expect(relativeVolume([...prior, ...day(17, 6, 100)], '2026-12-17')).toBeCloseTo(0.5);
  });
  it('says nothing without a bar today or with fewer than three prior sessions', () => {
    expect(relativeVolume(prior, '2026-12-17')).toBeNull();
    expect(relativeVolume([...prior.slice(75), ...day(17, 6, 500)], '2026-12-17')).toBeNull();
  });
});

describe('quiet first hour (NARROW_MORNING)', () => {
  // 16 Dec 2026, 09:15 IST = 03:45 UTC; twelve 5-min bars span 09:15–10:15.
  const bar = (i: number, hi: number, lo: number) => ({
    ts: Date.UTC(2026, 11, 16, 3, 45 + 5 * i), open: lo, high: hi, low: lo, close: hi, volume: 1000,
  });
  const hour = (span: number) => Array.from({ length: 12 }, (_, i) => bar(i, 100 + (i === 5 ? span : 0.1), 100));

  it('measures the 09:15–10:15 range against the daily ATR once the hour has closed', () => {
    expect(morningRangeAtr(hour(2), '2026-12-16', 4)).toBeCloseTo(0.5);
    expect(morningRangeAtr(hour(2).slice(0, 11), '2026-12-16', 4)).toBeNull(); // 10:10 bar not closed yet
    expect(morningRangeAtr(hour(2), '2026-12-16', null)).toBeNull();
  });

  const quiet = { ...clean, morningRangeAtr: 0.45 };
  const live = { ...ctx, mode: 'LIVE' as const, paperLive: () => true };
  it('is off for LIVE by default', () => {
    expect(PRODUCTION.narrowMorningFilter).toBe(false);
    expect(decide(quiet, target, PRODUCTION, live).blockers.join()).not.toMatch(/quiet first hour/);
  });
  it('LIVE refuses an entry after a first hour under 0.6× daily ATR when switched on', () => {
    const on = { ...PRODUCTION, narrowMorningFilter: true };
    expect(decide(quiet, target, on, live).blockers.join()).toMatch(/quiet first hour: 09:15–10:15 range 0.45× daily ATR/);
    expect(decide({ ...clean, morningRangeAtr: 0.8 }, target, on, live).blockers.join()).not.toMatch(/quiet first hour/);
    expect(decide({ ...clean, morningRangeAtr: null }, target, on, live).blockers.join()).not.toMatch(/quiet first hour/);
  });
  it('aggressive PAPER trades it and tags NARROW_MORNING for the filter study', () => {
    const d = decide(quiet, target, { ...PRODUCTION, paperAggressive: true }, ctx);
    expect(d.blockers.join()).not.toMatch(/quiet first hour/);
    expect(d.paperSkipped).toContain('NARROW_MORNING');
  });
});

describe('two-sided chop (TWO_SIDED_CHOP) & sector peer breadth (SECTOR_AGAINST)', () => {
  const bar = (i: number, o: number, h: number, l: number, c: number) => ({
    ts: Date.UTC(2026, 11, 16, 3, 45 + 5 * i), open: o, high: h, low: l, close: c, volume: 1000,
  });

  it('detects repeated VWAP whipsaws and dual 15m ORB failures', () => {
    // 6 alternating closes crossing VWAP repeatedly (>= 4 crosses)
    const whip = [101, 99, 101, 99, 101, 99].map((c, i) => bar(i, 100, Math.max(c, 100.2), Math.min(c, 99.8), c));
    expect(twoSidedChopReason(whip, '2026-12-16')).toMatch(/VWAP crosses/);

    // Clean uptrend above VWAP and ORH — no chop
    const trend = Array.from({ length: 8 }, (_, i) => bar(i, 100 + i * 0.5, 100.6 + i * 0.5, 99.9 + i * 0.5, 100.5 + i * 0.5));
    expect(twoSidedChopReason(trend, '2026-12-16')).toBeNull();

    // Dual ORB failure: 15m OR = 99..101, then closes above 101 AND below 99
    const dualOrb = [
      bar(0, 100, 101, 99, 100),
      bar(1, 100, 100.8, 99.2, 100.2),
      bar(2, 100.2, 100.9, 99.1, 100.1),
      bar(3, 100.5, 102, 100.4, 101.6), // broke ORH
      bar(4, 101.4, 101.5, 99.5, 99.8),
      bar(5, 99.7, 99.8, 98.2, 98.4), // broke ORL too
    ];
    expect(twoSidedChopReason(dualOrb, '2026-12-16')).toMatch(/broke both 15m ORH and ORL/);
  });

  it('computes live sector breadth from batch quotes and enforces / tags cleanly', () => {
    const quotes = [
      { symbol: 'A', ltp: 102, prevClose: 100, volume: 1_000_000 }, // ₹10.2 Cr green
      { symbol: 'B', ltp: 98, prevClose: 100, volume: 1_000_000 },  // ₹9.8 Cr red
      { symbol: 'C', ltp: 97, prevClose: 100, volume: 1_000_000 },  // ₹9.7 Cr red
      { symbol: 'D', ltp: 96, prevClose: 100, volume: 1_000_000 },  // ₹9.6 Cr red
    ];
    const map = computeSectorBreadth(quotes, () => 'Banking', 5, 3);
    expect(map.get('Banking')).toEqual({ greenPct: 25, count: 4 });

    const live = { ...ctx, mode: 'LIVE' as const, paperLive: () => true };
    const chopped = { ...clean, twoSidedChopReason: '4 VWAP crosses in last 6 bars', sectorGreenPct: 25 };

    // Both default OFF for LIVE
    expect(PRODUCTION.chopFilter).toBe(false);
    expect(PRODUCTION.sectorBreadthFilter).toBe(false);
    expect(decide(chopped, target, PRODUCTION, live).blockers).toEqual([]);

    // Enforced in LIVE when toggled ON
    const onBoth = { ...PRODUCTION, chopFilter: true, sectorBreadthFilter: true };
    const blk = decide(chopped, target, onBoth, live).blockers.join(' | ');
    expect(blk).toMatch(/two-sided chop/);
    expect(blk).toMatch(/sector weak: only 25%/);

    // Aggressive PAPER trades both and tags TWO_SIDED_CHOP & SECTOR_AGAINST for filterStudy
    const p = decide(chopped, target, { ...PRODUCTION, paperAggressive: true }, ctx);
    expect(p.blockers).toEqual([]);
    expect(p.paperSkipped).toEqual(expect.arrayContaining(['TWO_SIDED_CHOP', 'SECTOR_AGAINST']));
  });
});

describe('1 Jan 2027: start times, followed stocks, waiting orders', () => {
  it('SUPERTREND_MOMENTUM enters only from 10:00, every other strategy as before, PAPER and LIVE alike', () => {
    for (const c of [{}, { mode: 'LIVE' as const, paperLive: () => true }, { mode: 'LIVE' as const, paperMirror: true, paperLive: () => true }]) {
      const at = (minutesIst: number, primaryStrategyId: string) => blockers({ primaryStrategyId }, { ...c, minutesIst });
      expect(at(599, 'SUPERTREND_MOMENTUM')).toEqual(['SUPERTREND_MOMENTUM trades only from 10:00']);
      expect(at(600, 'SUPERTREND_MOMENTUM')).toEqual([]);
      expect(at(599, 'INSIDE_BAR_15M')).toEqual([]);
    }
    expect(blockers({ primaryStrategyId: 'SUPERTREND_MOMENTUM' }, { minutesIst: 599 }, { strategyFromMin: {} })).toEqual([]);
  });
  it('a followed stock that may not be traded now is blocked with its reason', () => {
    const stockBlock = (_: string, m: number | undefined) => ((m ?? 0) < 600 ? 'followed, not traded now: only ₹1.0 Cr traded so far' : null);
    expect(blockers({}, { minutesIst: 595, stockBlock })).toEqual(['followed, not traded now: only ₹1.0 Cr traded so far']);
    expect(blockers({}, { minutesIst: 600, stockBlock })).toEqual([]);
  });
  it('a retest order waits 15 minutes at most, whatever the timeframe', () => {
    expect([5, 15].map((tf) => retestWaitMin(tf, DEFAULT_AUTO))).toEqual([10, 10]);
    expect(retestWaitMin(5, { retestBars: 2, retestMaxMin: 15 })).toBe(10);
    expect(retestWaitMin(15, { retestBars: 3, retestMaxMin: 0 })).toBe(45);
  });
});

describe('no sells while most stocks rise (BREADTH_AGAINST)', () => {
  const down = { ...up, side: 'SELL' as const, vwapSide: 'SELL' as const, emaSide: 'SELL' as const };
  const sell: Partial<Setup> = { side: 'SELL', stopLoss: 505, target: 487.5, marketSide: 'SELL', relStrengthPct: -1, vwapStretchAtr: -1, bias: down };
  const both = { tradeSide: 'BOTH' as const };

  it('blocks a trend sell only above the limit, PAPER and LIVE alike', () => {
    expect(DEFAULT_AUTO).toMatchObject({ sellBreadthFilter: true, sellBreadthMaxPct: 50 });
    for (const c of [{}, { mode: 'LIVE' as const, paperLive: () => true }, { mode: 'LIVE' as const, paperMirror: true, paperLive: () => true }]) {
      expect(blockers({ ...sell, aboveVwapPct: 57.4 }, c, both).join()).toMatch(/most stocks are rising: 57% .*max 50% for a sell/);
      expect(blockers({ ...sell, aboveVwapPct: 50 }, c, both)).toEqual([]);
      expect(blockers({ ...sell, aboveVwapPct: null }, c, both)).toEqual([]);
    }
  });
  it('leaves buys, fades and a switched-off rule alone', () => {
    expect(blockers({ aboveVwapPct: 90 }, {}, both)).toEqual([]);
    expect(blockers({ aboveVwapPct: 5 }, {}, { ...both, buyBreadthFilter: false })).toEqual([]);
    expect(blockers({ ...sell, aboveVwapPct: 90 }, {}, { ...both, sellBreadthFilter: false })).toEqual([]);
    expect(blockers({ ...sell, aboveVwapPct: 90, primaryStrategyId: 'VWAP_SD_REVERSION_15M' }, {}, both).join()).not.toMatch(/most stocks/);
  });
  it('is a hard block, so Claude is not asked to re-plan such a sell', () => {
    const d = decide({ ...clean, ...sell, rewardRisk: 1.3, aboveVwapPct: 60 }, target, { ...PRODUCTION, ...both }, ctx);
    expect(d.levelsBlocked).toBeUndefined();
    expect(decide({ ...clean, ...sell, rewardRisk: 1.3, aboveVwapPct: 40 }, target, { ...PRODUCTION, ...both }, ctx).levelsBlocked).toBe(true);
  });

  const now = 1_000 * 300_000;
  const entry = (lastClose: number, barsAgo = 1): ClosedBarCacheEntry =>
    ({ lastTs: now - barsAgo * 300_000, vwapVal: 100, lastClose } as unknown as ClosedBarCacheEntry);
  it('counts each stock once and skips old readings', () => {
    const cache = new Map([['A|P', entry(101)], ['A|L', entry(101)], ['B|L', entry(99)], ['C|L', entry(99)], ['D|L', entry(101)], ['OLD|L', entry(101, 4)]]);
    expect(shareAboveVwap(cache, now, 4)).toBe(50);
    expect(shareAboveVwap(cache, now, 5)).toBeNull();
    // The newer of the two readings of one stock counts.
    expect(shareAboveVwap(new Map([['A|P', entry(99, 2)], ['A|L', entry(101)]]), now, 1)).toBe(100);
  });
  it('needs 100 stocks by default and keeps today\'s stocks between two bars', () => {
    const many = (n: number, barsAgo = 1) => new Map(Array.from({ length: n }, (_, i) => [`S${i}|L`, entry(i % 4 ? 101 : 99, barsAgo)] as const));
    expect(shareAboveVwap(many(99), now)).toBeNull();
    expect(shareAboveVwap(many(100), now)).toBe(75);
    expect(shareAboveVwap(many(100, 3), now)).toBe(75);
    expect(shareAboveVwap(many(100, 200), now)).toBeNull();
  });
});

describe('no buys while most stocks fall, and no entry after the move (2 Jan 2027)', () => {
  const live = { mode: 'LIVE' as const, paperLive: () => true };
  const down = { ...up, side: 'SELL' as const, vwapSide: 'SELL' as const, emaSide: 'SELL' as const };
  const sell: Partial<Setup> = { side: 'SELL', stopLoss: 505, target: 487.5, marketSide: 'SELL', relStrengthPct: -1, vwapStretchAtr: -1, bias: down };

  it('blocks a trend buy under the limit only', () => {
    expect(blockers({ aboveVwapPct: 41 }, live).join()).toMatch(/most stocks are falling: only 41% .*min 50% for a buy/);
    expect(blockers({ aboveVwapPct: 50 }, live)).toEqual([]);
    expect(blockers({ aboveVwapPct: null }, live)).toEqual([]);
    expect(blockers({ aboveVwapPct: 41 }, live, { buyBreadthFilter: false })).toEqual([]);
    expect(blockers({ ...sell, aboveVwapPct: 41 }, live, { tradeSide: 'BOTH' })).toEqual([]);
  });

  it('blocks an entry after a run of 3 ATR its own way in 30 minutes, buys and sells', () => {
    // ATR 2, entry 500.
    expect(blockers({ closeBefore30: 494 }, live).join()).toMatch(/move has already happened: up 3\.0 ATR/);
    expect(blockers({ closeBefore30: 494.2 }, live)).toEqual([]);
    expect(blockers({ closeBefore30: 506 }, live)).toEqual([]);
    expect(blockers({ ...sell, closeBefore30: 507 }, live, { tradeSide: 'BOTH' }).join()).toMatch(/down 3\.5 ATR/);
    expect(blockers({ closeBefore30: null }, live)).toEqual([]);
  });

  it('blocks an entry once the day has used its usual range', () => {
    expect(blockers({ dayHigh: 501, dayLow: 481, dailyAtr: 20 }, live).join()).toMatch(/day has used its range: high to low is already 1\.00×/);
    expect(blockers({ dayHigh: 501, dayLow: 482, dailyAtr: 20 }, live)).toEqual([]);
    expect(blockers({ dayHigh: 501, dayLow: 481, dailyAtr: null }, live)).toEqual([]);
  });

  it('refuses the late entry in an option on a share too, not on an index; breadth stays a rule for shares', () => {
    const late = { style: 'INTRADAY' as const, side: 'BUY' as const, primaryStrategyId: 'INSIDE_BAR_15M', entry: 500, atr: 2, dailyAtr: 20, closeBefore30: 490, dayHigh: 501, dayLow: 489 };
    expect(lateEntryBlocker({ ...late, instrumentKey: 'NSE_EQ|INE1' }, 'FNO', PRODUCTION)).toMatch(/up 5\.0 ATR/);
    expect(lateEntryBlocker({ ...late, instrumentKey: 'NSE_FO|1' }, 'FNO', PRODUCTION)).toBeNull();
    expect(breadthBlocker({ ...late, aboveVwapPct: 20 }, 'FNO', PRODUCTION)).toBeNull();
  });

  it('leaves fades alone', () => {
    const fade = { primaryStrategyId: 'VWAP_SD_REVERSION_15M', aboveVwapPct: 20, closeBefore30: 480, dayHigh: 520, dayLow: 480, dailyAtr: 20 };
    expect(blockers(fade, live).join()).not.toMatch(/already|most stocks/);
  });
});
