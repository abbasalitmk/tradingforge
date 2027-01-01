import { describe, it, expect } from 'vitest';
import { FixedClock, type Paise, type SignalId } from '@tradeforger/core';
import { STRATEGY_CATALOG, getStrategy } from '@tradeforger/strategy';
import { BACKTEST_RESULTS } from './backtest-ranking.ts';
import { intraday, closeOf } from '../../../packages/strategy/src/fixtures.ts';
import {
  LiveAnalyzer, decide, canLead, needsDoubleCheck, signalAgeMs, guardSetupStop, restateTarget, mergeCandles, segmentsForMode, modeForSegments, repriceToMarket,
  staleInstruments, chaseBlocker, entryLocationBlocker, dayRangePosition, liveEnforcedSkips, rankEligible, claudeDecidesInLive, swingConfirmationBlocker, paperLiveRanking, strategyRankScore, systemQualityNumber, tradePriorityScore, learnedTargetR, filterStudy, claudeStudy, slotStudy, slotOf, evidenceSizeMultiplier, effectiveEvidenceMultiplier, shouldRetestEntry, claudeReviewable, DEFAULT_AUTO, AutoConfigSchema, type AutoConfig, type Target, retestLevel, equityTickPaise, levelsOnTick, claudeRules, claudeStops, compareEntries,
  type ClosedBarCacheEntry,
} from './live.ts';
import { analyzeClosedTrade, ledgerFor, type TradeLogEntry } from './memory.ts';

const upBias = { side: 'BUY' as const, vwapSide: 'BUY' as const, emaSide: 'BUY' as const, close: 101, vwap: 100, ema20: 100.5, ema50: 99, adx: 28, reason: '15-min up' };
const downBias = { ...upBias, side: 'SELL' as const, vwapSide: 'SELL' as const, emaSide: 'SELL' as const, close: 99, reason: '15-min down' };
const setup = (over: Partial<Parameters<typeof decide>[0]> = {}): Parameters<typeof decide>[0] => ({
  instrumentKey: 'NSE_EQ|X', symbol: 'X', style: 'INTRADAY', side: 'BUY',
  entry: 100, stopLoss: 98, target: 104, rewardRisk: 2, quality: 80,
  primaryStrategyId: 'ORB_SUPERTREND', agreeing: [], conflicting: [], votes: [], reasons: [],
  generatedAt: 0, stableSince: 0, stableSeconds: 10, partialBar: true, invalidReason: null, bias: upBias,
  // The market with the trade and the stock leading it, unless a test says otherwise.
  marketSide: over.side ?? 'BUY', relStrengthPct: (over.side ?? 'BUY') === 'BUY' ? 1 : -1,
  ...over,
});
const equity: Target = { instrumentKey: 'NSE_EQ|X', symbol: 'X', fnoUnderlying: false, cashTradeable: true };
const index: Target = { instrumentKey: 'NSE_FO|1', symbol: 'NIFTY', fnoUnderlying: true, cashTradeable: false };
/** Aggressive PAPER off, so PAPER cases see every filter LIVE does. */
// The pre-21-Dec-2026 caps and strict top-N, which most decision tests were written against.
const LEGACY = { offStrategies: [], againstNiftyClaude: false, liveStrongOverride: true, claudeConfirmUnranked: false, paperMaxEntriesPerDay: 100, paperMaxOpenPositions: 40, paperMaxPerStrategy: 3, paperMaxSameSide: 20, paperMaxPerSector: 8 };
const on: AutoConfig = { ...DEFAULT_AUTO, ...LEGACY, enabled: true, paperAggressive: false };
const paper = { mode: 'PAPER' as const, approved: () => false, entriesToday: 0 };
/** LIVE with the approval gate satisfied, for the LIVE-only caps. */
const liveOk = { ...paper, mode: 'LIVE' as const, approved: () => true };

describe('autonomous entry decision', () => {
  it('acts on a stable, high-quality intraday setup in paper', () => {
    expect(decide(setup(), equity, on, paper)).toEqual({ route: 'EQ_INTRADAY', blockers: [] });
  });

  it('never acts when autonomous mode is off', () => {
    expect(decide(setup(), equity, DEFAULT_AUTO, paper).blockers).toContain('autonomous mode off');
  });

  it('applies the user quality and reward:risk floors', () => {
    const d = decide(setup({ quality: 60, rewardRisk: 1.1 }), equity, on, paper);
    expect(d.blockers).toEqual(expect.arrayContaining(['quality 60 < 70', 'R:R 1.10 < 1.7']));
  });

  it('waits for a setup to hold before trusting the forming bar', () => {
    expect(decide(setup({ stableSeconds: 2 }), equity, on, paper).blockers).toContain('stable 2s < 6s');
  });

  it('requires a human-approved strategy version in LIVE, not in PAPER', () => {
    const live = { ...paper, mode: 'LIVE' as const };
    expect(decide(setup(), equity, on, live).blockers.join()).toContain('APPROVED');
    expect(decide(setup(), equity, on, { ...live, approved: () => true }).blockers).toEqual([]);
  });

  it('fills the top N by score when fewer strategies qualify (liveTopFill)', () => {
    const rec = (expectancyR: number, trades: number) => ({ trades, expectancyR, profitFactor: expectancyR > 0 ? 1.5 : 0.7 });
    const records = new Map([['A', rec(0.4, 10)], ['B', rec(-0.1, 12)], ['C', rec(-0.3, 8)], ['D', rec(0, 0)]]);
    const cfg = { liveTopStrategies: 3, liveMinPaperTrades: 30, liveMinPaperExpectancyR: 0.1, liveTopUnconditional: true, liveTopMinTrades: 1 };
    expect(paperLiveRanking(records, cfg).filter((r) => r.live).map((r) => r.strategyId)).toEqual(['A']);
    const filled = paperLiveRanking(records, { ...cfg, liveTopFill: true }).filter((r) => r.live).map((r) => r.strategyId);
    expect(filled).toHaveLength(3);
    expect(filled[0]).toBe('A');
    // A strategy with no trades never fills a slot.
    expect(filled).not.toContain('D');
    // Neither does one that was switched off.
    expect(paperLiveRanking(records, { ...cfg, liveTopFill: true, offStrategies: ['B'] }).filter((r) => r.live).map((r) => r.strategyId)).toEqual(['A', 'C']);
  });

  it('lets a strategy outside the top N through only for Claude to CONFIRM (claudeConfirmUnranked)', () => {
    const cfg = { ...on, claudeConfirmUnranked: true };
    const live = { ...paper, mode: 'LIVE' as const, paperLive: () => false };
    const d = decide(setup(), equity, cfg, live);
    expect(d.blockers).toEqual([]);
    expect(d.needsClaudeConfirm).toBe(true);
    // A top-N strategy needs no Claude.
    expect(decide(setup(), equity, cfg, { ...live, paperLive: () => true }).needsClaudeConfirm).toBeUndefined();
    // The top list only sets priority: a paused (losing) strategy also trades on Claude's CONFIRM.
    const losing = decide(setup(), equity, cfg, { ...live, record: () => ({ trades: 25, expectancyR: -0.2 }) as never });
    expect(losing.needsClaudeConfirm).toBe(true);
    expect(losing.blockers).toEqual([]);
    // The owner's own enabled-strategy list still blocks.
    expect(decide(setup(), equity, { ...cfg, strategies: ['VWAP_PULLBACK'] }, live).blockers.join()).toContain('not enabled');
    // Off: the old strict top-N.
    expect(decide(setup(), equity, on, live).blockers.join()).toContain('APPROVED');
  });

  it('a switched-off strategy never trades: PAPER, LIVE, F&O, top list or Claude (offStrategies)', () => {
    // Owner, 31 Dec 2026: off when the evidence shows a strategy loses.
    expect(DEFAULT_AUTO.offStrategies).toEqual(['VWAP_PULLBACK', 'VWAP_SD_REVERSION_15M', 'GMMA_TREND']);
    const { offStrategies: _off, ...saved } = DEFAULT_AUTO;
    expect(AutoConfigSchema.parse(saved).offStrategies).toEqual(DEFAULT_AUTO.offStrategies);
    expect(DEFAULT_AUTO.offStrategies.every((id) => getStrategy(id))).toBe(true);
    const offStrategies = ['VWAP_PULLBACK'];
    const s = setup({ primaryStrategyId: 'VWAP_PULLBACK' });
    for (const cfg of [{ ...on, offStrategies, claudeConfirmUnranked: true }, { ...on, offStrategies, paperAggressive: true, paperRespectFilters: [] }]) {
      for (const ctx of [paper, liveOk, { ...liveOk, paperMirror: true }, { ...liveOk, approved: () => false, paperLive: () => false }, { ...liveOk, paperLive: () => true }]) {
        const d = decide(s, equity, cfg, ctx);
        expect(d.blockers).toContain('VWAP_PULLBACK is switched off');
        expect(d.needsClaudeConfirm).toBeUndefined();
        expect(d.levelsBlocked).toBeUndefined();
      }
    }
    expect(decide(s, equity, on, liveOk).blockers).toEqual([]);
    expect(decide(setup(), equity, { ...on, offStrategies }, liveOk).blockers).toEqual([]);
  });

  it('lets a strong setup against the NIFTY through only for Claude to CONFIRM (againstNiftyClaude)', () => {
    const cfg = { ...on, marketFilter: true, marketStrongExempt: false, tradeSide: 'BOTH' as const, againstNiftyClaude: true, againstNiftyMinQuality: 75, claudeMode: 'BOTH' as const };
    for (const ctx of [liveOk, { ...liveOk, paperMirror: true }]) {
      expect(decide(setup({ marketSide: 'SELL' }), equity, cfg, ctx)).toMatchObject({ blockers: [], needsClaudeConfirm: true, confirmFor: ['AGAINST_NIFTY'] });
      expect(decide(setup({ side: 'SELL', stopLoss: 102, target: 96, bias: downBias, marketSide: 'BUY' }), equity, cfg, ctx)).toMatchObject({ blockers: [], confirmFor: ['AGAINST_NIFTY'] });
      // Not strong: too low a quality, or a strategy against it.
      expect(decide(setup({ marketSide: 'SELL', quality: 74 }), equity, cfg, ctx).blockers.join()).toContain('NIFTY is falling');
      expect(decide(setup({ marketSide: 'SELL', conflicting: ['VWAP_PULLBACK'] }), equity, cfg, ctx).blockers.join()).toContain('NIFTY is falling');
      // Every other rule still blocks, and unknown NIFTY data is never "against".
      expect(decide(setup({ marketSide: 'SELL', rewardRisk: 1.4 }), equity, cfg, ctx).blockers).toEqual(['R:R 1.40 < 1.7']);
      const noData = decide({ ...setup(), marketSide: undefined } as never, equity, cfg, ctx);
      expect(noData.blockers.join()).toContain('NIFTY data unavailable');
      // With the NIFTY: nothing extra needed. Off: blocked as before.
      expect(decide(setup(), equity, cfg, ctx).needsClaudeConfirm).toBeUndefined();
      expect(decide(setup({ marketSide: 'SELL' }), equity, { ...cfg, againstNiftyClaude: false }, ctx).blockers.join()).toContain('NIFTY is falling');
    }
  });

  it('PAPER trades them without Claude when Claude is off for PAPER, tagged so they stay out of the LIVE ranking (owner, 28 Dec 2026)', () => {
    const cfg = { ...on, marketFilter: true, marketStrongExempt: false, againstNiftyClaude: true, flatNiftyClaude: true, secondEntryClaude: true, claudeConfirmUnranked: true, againstNiftyMinQuality: 75, claudeMode: 'LIVE' as const };
    const mirrored = { ...liveOk, paperMirror: true };
    const second = { tradedToday: () => true, tradesToday: () => 1 };
    const cases = [
      [setup({ marketSide: 'SELL' }), {}, 'AGAINST_NIFTY', ['MARKET']],
      [setup({ marketSide: null }), {}, 'FLAT_NIFTY', ['MARKET']],
      [setup({ quality: 80 }), second, 'SECOND_ENTRY', ['REENTRY']],
      [setup(), { approved: () => false, paperLive: () => false }, 'UNRANKED', []],
    ] as const;
    for (const [s, extra, why, tags] of cases) {
      const d = decide(s, equity, cfg, { ...mirrored, ...extra });
      expect(d).toMatchObject({ blockers: [], confirmFor: [why] });
      expect(d.needsClaudeConfirm).toBeUndefined();
      expect((d.paperSkipped ?? []).filter((t) => t === 'MARKET' || t === 'REENTRY')).toEqual(tags);
      expect(rankEligible(d.paperSkipped, { ...cfg, rankLiveEligibleOnly: true })).toBe(tags.length === 0);
      // LIVE still waits for Claude's CONFIRM, untagged.
      const live = decide(s, equity, cfg, { ...liveOk, ...extra });
      expect(live).toMatchObject({ blockers: [], needsClaudeConfirm: true, confirmFor: [why] });
      expect(live.paperSkipped).toBeUndefined();
    }
    // The rules themselves still bind in PAPER.
    expect(decide(setup({ marketSide: 'SELL', quality: 74 }), equity, cfg, mirrored).blockers.join()).toContain('NIFTY is falling');
    expect(decide(setup({ marketSide: 'SELL', rewardRisk: 1.4 }), equity, cfg, mirrored).blockers).toEqual(['R:R 1.40 < 1.7']);
  });

  it('has both NIFTY exceptions on by default, for strong setups only (owner, 28 Dec 2026)', () => {
    expect(DEFAULT_AUTO).toMatchObject({ marketFilter: true, marketStrongExempt: false, flatNiftyClaude: true, againstNiftyClaude: true, againstNiftyMinQuality: 75 });
    const { flatNiftyClaude: _f, againstNiftyClaude: _a, ...saved } = DEFAULT_AUTO;
    expect(AutoConfigSchema.parse(saved)).toMatchObject({ flatNiftyClaude: true, againstNiftyClaude: true });
  });

  it('lets a strong setup in a flat NIFTY through only for Claude to CONFIRM (flatNiftyClaude)', () => {
    const cfg = { ...on, marketFilter: true, marketStrongExempt: false, flatNiftyClaude: true, claudeMode: 'BOTH' as const };
    for (const ctx of [liveOk, { ...liveOk, paperMirror: true }]) {
      const flat = decide(setup({ marketSide: null }), equity, cfg, ctx);
      expect(flat).toMatchObject({ blockers: [], needsClaudeConfirm: true, confirmFor: ['FLAT_NIFTY'] });
      // Not strong: too low a quality, or a strategy against it.
      expect(decide(setup({ marketSide: null, quality: 74 }), equity, cfg, ctx).blockers.join()).toContain('no clear direction');
      expect(decide(setup({ marketSide: null, conflicting: ['VWAP_PULLBACK'] }), equity, cfg, ctx).blockers.join()).toContain('no clear direction');
      // Every other rule still blocks.
      expect(decide(setup({ marketSide: null, rewardRisk: 1.4 }), equity, cfg, ctx).blockers).toEqual(['R:R 1.40 < 1.7']);
      // Against, or with no NIFTY data at all: blocked, no Claude.
      const against = decide(setup({ marketSide: 'SELL' }), equity, cfg, ctx);
      expect(against.blockers.join()).toContain('NIFTY is falling');
      expect(against.needsClaudeConfirm).toBeUndefined();
      const noData = decide({ ...setup(), marketSide: undefined } as never, equity, cfg, ctx);
      expect(noData.blockers.join()).toContain('NIFTY data unavailable');
      // With the NIFTY: no Claude needed.
      expect(decide(setup(), equity, cfg, ctx).needsClaudeConfirm).toBeUndefined();
      // Off: a flat NIFTY blocks as before.
      expect(decide(setup({ marketSide: null }), equity, { ...cfg, flatNiftyClaude: false }, ctx).blockers.join()).toContain('no clear direction');
    }
    // Outside the top N on a flat NIFTY: one CONFIRM covers both reasons.
    const both = decide(setup({ marketSide: null }), equity, { ...cfg, claudeConfirmUnranked: true }, { ...liveOk, approved: () => false, paperLive: () => false });
    expect(both).toMatchObject({ blockers: [], confirmFor: ['UNRANKED', 'FLAT_NIFTY'] });
  });

  it('marks a setup only its price levels block for Claude to re-plan, and nothing else', () => {
    const cfg = { ...on, marketFilter: true, marketStrongExempt: false, flatNiftyClaude: true, againstNiftyClaude: true };
    // Low R:R, a tight stop, or both; with, without or against the NIFTY.
    expect(decide(setup({ rewardRisk: 0.9 }), equity, cfg, liveOk)).toMatchObject({ levelsBlocked: true });
    expect(decide(setup({ stopLoss: 99.7 }), equity, cfg, liveOk)).toMatchObject({ levelsBlocked: true });
    expect(decide(setup({ marketSide: null, rewardRisk: 1.4 }), equity, cfg, liveOk)).toMatchObject({ levelsBlocked: true, confirmFor: ['FLAT_NIFTY'] });
    expect(decide(setup({ marketSide: 'SELL', rewardRisk: 1.4 }), equity, cfg, liveOk)).toMatchObject({ levelsBlocked: true, confirmFor: ['AGAINST_NIFTY'] });
    // Any other rule as well, or nothing blocking: no plan.
    expect(decide(setup({ rewardRisk: 0.9, quality: 40 }), equity, cfg, liveOk).levelsBlocked).toBeUndefined();
    expect(decide(setup({ rewardRisk: 0.9, invalidReason: 'price already past target' }), equity, cfg, liveOk).levelsBlocked).toBeUndefined();
    expect(decide(setup({ rewardRisk: 0.9, dailyTrend: 'SELL' }), equity, { ...cfg, dailyTrendFilter: true }, liveOk).levelsBlocked).toBeUndefined();
    expect(decide(setup(), equity, cfg, liveOk).levelsBlocked).toBeUndefined();
  });

  it('marks a setup only market-context rules block for a Claude review, and never makes it eligible', () => {
    const cfg = { ...on, marketFilter: true, marketStrongExempt: false };
    const against = decide(setup({ marketSide: 'SELL' }), equity, cfg, liveOk);
    expect(against.blockers).toHaveLength(1);
    expect(against.contextBlocked).toEqual(['MARKET']);
    expect(claudeReviewable({ ...against, eligible: false })).toBe(true);
    // A hard blocker as well (quality): not worth a review.
    const weak = decide(setup({ marketSide: 'SELL', quality: 40 }), equity, cfg, liveOk);
    expect(weak.contextBlocked).toBeUndefined();
    expect(claudeReviewable({ ...weak, eligible: false })).toBe(false);
    // A rule outside the reviewed ones (stop floor) is not reviewed either.
    expect(claudeReviewable({ route: 'EQ_INTRADAY', eligible: false, contextBlocked: ['MARKET', 'STOP_FLOOR'] })).toBe(false);
    // Nothing blocks it: it trades the normal way.
    const ok = decide(setup(), equity, cfg, liveOk);
    expect(ok.blockers).toEqual([]);
    expect(ok.contextBlocked).toBeUndefined();
  });

  it('judges a mirrored PAPER entry by LIVE rules but with PAPER caps', () => {
    const cfg = { ...on, paperMaxEntriesPerDay: 1000, paperMaxOpenPositions: 1000, paperMaxPerStrategy: 1000, paperMaxSameSide: 1000, paperMaxPerSector: 1000 };
    const busy = {
      entriesToday: 50,
      open: { total: 30, byStrategy: { ORB_SUPERTREND: 10 }, bySide: { BUY: 30, SELL: 0 }, bySector: {} },
      entriesBySession: { MORNING: 20, AFTERNOON: 0 },
      session: 'MORNING' as const,
    };
    const mirrored = decide(setup(), equity, cfg, { ...liveOk, ...busy, paperMirror: true });
    expect(mirrored.blockers).toEqual([]);
    // The same entry on the LIVE broker hits LIVE's caps.
    expect(decide(setup(), equity, cfg, { ...liveOk, ...busy }).blockers.join()).toMatch(/daily entry cap|positions open/);
    // LIVE rules still bind the mirrored entry: the strategy list, for one.
    expect(decide(setup(), equity, cfg, { ...liveOk, ...busy, approved: () => false, paperMirror: true }).blockers.join()).toContain('APPROVED');
  });

  it('routes index setups to F&O only when the F&O segment is on', () => {
    expect(decide(setup(), index, on, paper).blockers).toContain('F&O segment off');
    const fno = { ...on, segments: { ...on.segments, fno: true } };
    expect(decide(setup(), index, fno, paper)).toEqual({ route: 'FNO', blockers: [] });
  });

  describe('F&O (29 Dec 2026)', () => {
    const fno = { ...on, segments: { ...on.segments, fno: true } };
    const none = { ...liveOk, approved: () => false, paperLive: () => false };
    const rank = (trades: number, expectancyR: number) => () => ({ trades, expectancyR, profitFactor: 1, score: 0, rankR: 0, live: false });

    it('PAPER tries a strategy outside the F&O list until 5 trades show a loss; LIVE never does', () => {
      expect(decide(setup(), index, fno, { ...none, paperMirror: true }).blockers).toEqual([]);
      expect(decide(setup(), index, fno, { ...none, paperMirror: true }).needsClaudeConfirm).toBeUndefined();
      expect(decide(setup(), index, fno, { ...none, paperMirror: true, strategyRank: rank(4, -0.5) }).blockers).toEqual([]);
      expect(decide(setup(), index, fno, { ...none, paperMirror: true, strategyRank: rank(5, -0.1) }).blockers.join()).toContain('not in the top');
      expect(decide(setup(), index, fno, none).blockers.join()).toContain('not in the top');
      expect(decide(setup(), index, { ...fno, fnoPaperUnranked: false }, { ...none, paperMirror: true }).blockers.join()).toContain('not in the top');
      expect(decide(setup({ primaryStrategyId: 'VWAP_PULLBACK' }), index, { ...fno, offStrategies: ['VWAP_PULLBACK'] }, { ...none, paperMirror: true }).blockers).toContain('VWAP_PULLBACK is switched off');
    });
    it('an approval earned on shares does not put a strategy on the F&O list', () => {
      expect(decide(setup(), index, fno, { ...none, approved: () => true }).blockers.join()).toContain('not in the top');
      expect(decide(setup(), index, fno, { ...none, paperLive: () => true }).blockers).toEqual([]);
      expect(decide(setup(), equity, on, { ...none, approved: () => true }).blockers).toEqual([]);
    });
    it('blocks a stop too small for an option, on the side it would buy, and nothing without a chain', () => {
      const s = setup({ entry: 100, stopLoss: 99.5, target: 101, rewardRisk: 2 });
      const ctx = { ...none, paperLive: () => true };
      const at = (BUY: number | null) => decide(s, { ...index, optionStopPct: { BUY, SELL: 5 } }, fno, ctx).blockers;
      expect(at(0.62)).toEqual(['too small a move for an option: stop 0.50% from entry (this option needs 0.62%)']);
      expect(at(0.4)).toEqual([]);
      expect(at(null)).toEqual([]);
      expect(decide(s, index, fno, ctx).blockers).toEqual([]);
    });
    it('does not let such a stop lead, so it cannot hide a wider setup on the same stock', () => {
      const v = (stop: number) => ({ strategyId: 'ORB_SUPERTREND', name: 'x', style: 'INTRADAY' as const, side: 'BUY' as const, confidence: 90, reasons: [], signal: { entry: 10_000, stopLoss: stop, target: 10_300, side: 'BUY' } as never });
      const target = { ...index, optionStopPct: { BUY: 0.62, SELL: null } };
      const ctx = { ...none, paperMirror: true };
      expect(canLead(v(9_980), target, { ...fno, htfBias: false }, ctx, upBias)).toBe(false);
      expect(canLead(v(9_900), target, { ...fno, htfBias: false }, ctx, upBias)).toBe(true);
    });
  });

  it('routes swing setups to delivery only when swing is enabled, in PAPER too', () => {
    expect(decide(setup({ style: 'SWING' }), equity, on, liveOk).blockers).toContain('swing segment off');
    const swing = { ...on, segments: { ...on.segments, swing: true } };
    expect(decide(setup({ style: 'SWING' }), equity, swing, liveOk).route).toBe('EQ_SWING');
    // An intraday-only strategy mode keeps swing trades out of PAPER, aggressive or not.
    expect(decide(setup({ style: 'SWING' }), equity, { ...on, paperAggressive: true }, paper).blockers).toContain('swing segment off');
  });

  it('honours the strategy allow-list and the daily entry cap', () => {
    const d = decide(setup(), equity, { ...on, strategies: ['VWAP_PULLBACK'] }, { ...liveOk, entriesToday: 5 });
    expect(d.blockers).toEqual(expect.arrayContaining(['ORB_SUPERTREND not enabled', 'daily entry cap 5 reached']));
  });

  it('gives PAPER its own wider caps so strategies build records fast while preventing runaway bursts', () => {
    expect(decide(setup(), equity, on, { ...paper, entriesToday: 5 }).blockers).toEqual([]);
    expect(decide(setup(), equity, on, { ...paper, entriesToday: 100 }).blockers).toContain('daily entry cap 100 reached');
    const busy = { total: 12, byStrategy: { ORB_SUPERTREND: 2 }, bySide: { BUY: 10, SELL: 2 } };
    expect(decide(setup(), equity, on, { ...paper, open: busy }).blockers).toEqual([]);
    expect(decide(setup(), equity, on, { ...paper, open: { ...busy, total: 40 } }).blockers).toContain('40 positions open (max 40)');
    expect(decide(setup(), equity, on, { ...paper, open: { ...busy, byStrategy: { ORB_SUPERTREND: 3 } } }).blockers).toContain('3 open from ORB_SUPERTREND (max 3)');
    expect(decide(setup(), equity, on, { ...paper, open: { ...busy, bySide: { BUY: 20, SELL: 0 } } }).blockers).toContain('20 long positions open (max 20)');
    expect(decide(setup(), { ...equity, sector: 'Banking' }, on, { ...paper, open: { ...busy, bySector: { Banking: 8 } } }).blockers).toContain('8 open in Banking (max 8 per sector)');
    // Session caps are LIVE's; a losing record pauses a strategy only in LIVE.
    expect(decide(setup(), equity, on, { ...paper, session: 'AFTERNOON' as const, entriesBySession: { MORNING: 5, AFTERNOON: 3 } }).blockers).toEqual([]);
    expect(decide(setup(), equity, on, { ...paper, record: () => ({ trades: 25, expectancyR: -0.12 }) }).blockers).toEqual([]);
  });

  it('blocks entries when setup price is outside minPrice and maxPrice filters', () => {
    const priceFiltered = { ...on, minPrice: 200, maxPrice: 500 };
    // setup has entry = 100, which is < minPrice 200
    expect(decide(setup(), equity, priceFiltered, paper).blockers).toContain('price ₹100.00 < min ₹200');
    // setup with entry = 600 > maxPrice 500
    expect(decide(setup({ entry: 600 }), equity, priceFiltered, paper).blockers).toContain('price ₹600.00 > max ₹500');
    // setup with entry = 300 within range
    expect(decide(setup({ entry: 300 }), equity, priceFiltered, paper).blockers).toEqual([]);
  });

  it('maps the dashboard strategy mode onto the segments decide() reads', () => {
    const swingOnly = { ...on, segments: segmentsForMode('SWING', on.segments) };
    expect(decide(setup(), equity, swingOnly, liveOk).blockers).toContain('intraday segment off');
    expect(decide(setup({ style: 'SWING' }), equity, swingOnly, liveOk).route).toBe('EQ_SWING');

    const both = segmentsForMode('BOTH', { intraday: false, swing: false, fno: true });
    expect(both).toEqual({ intraday: true, swing: true, fno: true });
    expect(modeForSegments(segmentsForMode('INTRADAY', both))).toBe('INTRADAY');
    expect(modeForSegments({ intraday: false, swing: false, fno: true })).toBeNull();
  });

  it('trades only the direction the filter allows: buy by default, short or both on request', () => {
    expect(decide(setup({ side: 'SELL', bias: downBias }), equity, on, paper).blockers).toContain('direction filter is buy only');
    expect(decide(setup({ side: 'SELL', bias: downBias }), equity, { ...on, tradeSide: 'BOTH' }, paper).blockers).toEqual([]);
    expect(decide(setup({ side: 'SELL', bias: downBias }), equity, { ...on, tradeSide: 'SELL' }, paper).blockers).toEqual([]);
    expect(decide(setup(), equity, { ...on, tradeSide: 'SELL' }, paper).blockers).toContain('direction filter is short only');
  });

  it('never automates a swing SELL, even with shorting allowed', () => {
    const swing = { ...on, tradeSide: 'BOTH' as const, segments: { ...on.segments, swing: true } };
    expect(decide(setup({ style: 'SWING', side: 'SELL' }), equity, swing, paper).blockers.join()).toContain('delivery holdings');
  });

  it('applies the direction filter to the F&O view', () => {
    const fno = { ...on, segments: { ...on.segments, fno: true } };
    expect(decide(setup({ side: 'SELL', bias: downBias }), index, fno, paper).blockers).toContain('direction filter is buy only');
    expect(decide(setup({ side: 'SELL', bias: downBias }), index, { ...fno, tradeSide: 'BOTH' }, paper).blockers).toEqual([]);
  });

  it('lets only a tradeable vote lead', () => {
    const cfg = on;
    const vote = (strategyId: string, side: 'BUY' | 'SELL') =>
      ({ strategyId, name: strategyId, style: 'INTRADAY' as const, side, confidence: 80, signal: null, reasons: [] });
    expect(canLead(vote('VWAP_PULLBACK', 'BUY'), equity, cfg, paper, upBias)).toBe(true);
    expect(canLead(vote('VWAP_PULLBACK', 'SELL'), equity, cfg, paper, downBias)).toBe(false);
    expect(canLead(vote('VWAP_PULLBACK', 'SELL'), equity, { ...cfg, tradeSide: 'SELL' }, paper, downBias)).toBe(true);
    expect(canLead(vote('VWAP_PULLBACK', 'BUY'), equity, { ...cfg, tradeSide: 'SELL' }, paper, upBias)).toBe(false);
    const live = { ...paper, mode: 'LIVE' as const, approved: (id: string) => id === 'ORB_SUPERTREND' };
    expect(canLead(vote('VWAP_PULLBACK', 'BUY'), equity, cfg, live, upBias)).toBe(false);
    expect(canLead(vote('ORB_SUPERTREND', 'BUY'), equity, cfg, live, upBias)).toBe(true);
    // A vote against the 15-minute trend cannot lead; neither can any without one.
    expect(canLead(vote('VWAP_PULLBACK', 'BUY'), equity, cfg, paper, downBias)).toBe(false);
    expect(canLead(vote('VWAP_PULLBACK', 'BUY'), equity, cfg, paper, null)).toBe(false);
    expect(canLead(vote('VWAP_PULLBACK', 'BUY'), equity, { ...on, offStrategies: ['VWAP_PULLBACK'] }, paper, upBias)).toBe(false);
  });

  it('does not let a vote the minimum stop will block hide a wider-stop one', () => {
    const withStop = (stopPct: number) => ({
      strategyId: 'GAP_AND_GO', name: 'GAP_AND_GO', style: 'INTRADAY' as const, side: 'BUY' as const, confidence: 80, reasons: [],
      signal: { entry: 10_000, stopLoss: Math.round(10_000 * (1 - stopPct / 100)), side: 'BUY' } as never,
    });
    expect(canLead(withStop(0.5), equity, on, paper, upBias)).toBe(false);
    expect(canLead(withStop(1.2), equity, on, paper, upBias)).toBe(true);
    expect(canLead(withStop(0.5), equity, { ...on, minStopPct: 0 }, paper, upBias)).toBe(true);
    // Aggressive PAPER lets a 0.75%–0.84% stop vote lead only when STOP_FLOOR is relaxed, while < 0.75% always blocks.
    const agg = { ...on, minStopPct: 0.85, paperAggressive: true };
    expect(canLead(withStop(0.65), equity, { ...agg, paperRespectFilters: [] }, paper, upBias)).toBe(false);
    expect(canLead(withStop(0.80), equity, { ...agg, paperRespectFilters: [] }, paper, upBias)).toBe(true);
    expect(canLead(withStop(0.80), equity, { ...agg, paperRespectFilters: ['STOP_FLOOR'] }, paper, upBias)).toBe(false);
  });

  it('ranks strategies by paper results and lets only the qualified top N trade LIVE', () => {
    const records = new Map([
      ['A', { trades: 40, expectancyR: 0.30, profitFactor: 1.6, winRatePct: 55 }],
      ['B', { trades: 35, expectancyR: 0.12, profitFactor: 1.2, winRatePct: 45 }],
      ['C', { trades: 10, expectancyR: 0.90, profitFactor: 2.5, winRatePct: 70 }], // too few trades
      ['D', { trades: 60, expectancyR: 0.05, profitFactor: 1.05, winRatePct: 40 }], // below the bar
      ['E', { trades: 31, expectancyR: 0.20, profitFactor: 1.4, winRatePct: 52 }],
    ]);
    const rank = paperLiveRanking(records, { liveTopStrategies: 2, liveMinPaperTrades: 30, liveMinPaperExpectancyR: 0.1 });
    expect(rank.filter((r) => r.live).map((r) => r.strategyId)).toEqual(['A', 'E']);
    expect(rank.find((r) => r.strategyId === 'B')!.qualified).toBe(true);
    expect(rank.find((r) => r.strategyId === 'C')!.live).toBe(false);
    expect(rank.find((r) => r.strategyId === 'A')!.score).toBeGreaterThan(rank.find((r) => r.strategyId === 'E')!.score);
    // Ordered by profit per trade: qualified A, E, B, then the unqualified C, D.
    expect(rank.map((r) => r.strategyId)).toEqual(['A', 'E', 'B', 'C', 'D']);

    // A steadier but less profitable record no longer outranks a more profitable one.
    const byProfit = paperLiveRanking(new Map([
      ['STEADY', { trades: 40, expectancyR: 0.15, profitFactor: 1.3, winRatePct: 70, maxDrawdownR: 1 }],
      ['PROFIT', { trades: 40, expectancyR: 0.40, profitFactor: 1.6, winRatePct: 35, maxDrawdownR: 5 }],
    ]), { liveTopStrategies: 1, liveMinPaperTrades: 30, liveMinPaperExpectancyR: 0.1 });
    expect(byProfit.filter((r) => r.live).map((r) => r.strategyId)).toEqual(['PROFIT']);

    // Warm-up mode (liveTopUnconditional): promotes net-profitable strategies without waiting for 30 trades,
    // while strictly blocking losing strategies (expectancyR <= 0 or PF < 1.0) from LIVE.
    const loose = paperLiveRanking(new Map([
      ['ONE', { trades: 1, expectancyR: 1.1 }],
      ['TWO', { trades: 2, expectancyR: 0.4 }],
      ['LOSER', { trades: 6, expectancyR: -0.6, profitFactor: 0.07 }],
      ['WORST', { trades: 1, expectancyR: -1.3, profitFactor: 0 }],
    ]), { liveTopStrategies: 3, liveMinPaperTrades: 30, liveMinPaperExpectancyR: 0.1, liveTopUnconditional: true });
    expect(loose.filter((r) => r.live).map((r) => r.strategyId)).toEqual(['ONE', 'TWO']);
    expect(loose.find((r) => r.strategyId === 'LOSER')!.qualified).toBe(false);
    expect(loose.find((r) => r.strategyId === 'WORST')!.live).toBe(false);

    // Default top-10 promotion cleanly picks 10 qualified strategies and excludes the 11th.
    expect(DEFAULT_AUTO.liveTopStrategies).toBe(10);
    expect(DEFAULT_AUTO.liveTopUnconditional).toBe(true);
    expect(DEFAULT_AUTO.liveTopMinTrades).toBe(1);
    const eleven = new Map([
      ['S1', { trades: 35, expectancyR: 0.45, profitFactor: 2.0, winRatePct: 60 }],
      ['S2', { trades: 35, expectancyR: 0.35, profitFactor: 1.8, winRatePct: 55 }],
      ['S3', { trades: 35, expectancyR: 0.25, profitFactor: 1.5, winRatePct: 52 }],
      ['S4', { trades: 35, expectancyR: 0.20, profitFactor: 1.4, winRatePct: 50 }],
      ['S5', { trades: 35, expectancyR: 0.18, profitFactor: 1.3, winRatePct: 48 }],
      ['S6', { trades: 35, expectancyR: 0.15, profitFactor: 1.25, winRatePct: 47 }],
      ['S7', { trades: 35, expectancyR: 0.13, profitFactor: 1.2, winRatePct: 46 }],
      ['S8', { trades: 35, expectancyR: 0.12, profitFactor: 1.15, winRatePct: 45 }],
      ['S9', { trades: 35, expectancyR: 0.11, profitFactor: 1.12, winRatePct: 44 }],
      ['S10', { trades: 35, expectancyR: 0.10, profitFactor: 1.10, winRatePct: 43 }],
      ['S11', { trades: 35, expectancyR: 0.08, profitFactor: 1.05, winRatePct: 41 }],
    ]);
    const top10 = paperLiveRanking(eleven, DEFAULT_AUTO);
    expect(top10.filter((r) => r.live).map((r) => r.strategyId)).toEqual(['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9', 'S10']);
    expect(top10.find((r) => r.strategyId === 'S11')!.live).toBe(false);

    // Combined PAPER + LIVE breakdown is preserved for ranking rows.
    const mixed = paperLiveRanking(new Map([
      ['MIXED', { trades: 40, paperTrades: 30, liveTrades: 10, expectancyR: 0.25, profitFactor: 1.5, winRatePct: 55 }],
    ]), DEFAULT_AUTO);
    expect(mixed[0]!.paperTrades).toBe(30);
    expect(mixed[0]!.liveTrades).toBe(10);
  });

  describe('cash intraday ranking on the backtest', () => {
    const cfg = { ...DEFAULT_AUTO, claudeMode: 'LIVE' as const, liveTopStrategies: 2, rankPriorTrades: 50 };
    const tested = {
      GOOD: { trades: 200, avgR: 0.05, r: 0.05 },
      FAIR: { trades: 200, avgR: -0.05, r: -0.05 },
      POOR: { trades: 200, avgR: -0.3, r: -0.3 },
      THIN: { trades: 3, avgR: 0.9, r: 0.2 },
    };
    const none = { trades: 0, expectancyR: 0 };
    const rank = (own: Record<string, object>, over: object = {}) =>
      paperLiveRanking(new Map(Object.entries({ GOOD: none, FAIR: none, POOR: none, THIN: none, ...own })) as never, { ...cfg, ...over }, tested);
    const live = (own: Record<string, object>, over: object = {}) => rank(own, over).filter((r) => r.live).map((r) => r.strategyId);

    it('orders by own trades and backtest together, and gives no place on fewer than 10 trades', () => {
      expect(live({})).toEqual(['GOOD', 'FAIR']);
      const rows = rank({});
      expect(rows.map((r) => r.place)).toEqual([1, 2, 3, 4]);
      expect(rows.find((r) => r.strategyId === 'THIN')).toMatchObject({ live: false, heldBack: 'TOO_FEW_TRADES', backtestTrades: 3, backtestAvgR: 0.9 });
      // 2 lucky trades do not lift POOR; 50 real ones weigh as much as the backtest.
      expect(live({ POOR: { trades: 2, expectancyR: 1.5 } })).toEqual(['GOOD', 'FAIR']);
      const lifted = rank({ POOR: { trades: 50, expectancyR: 0.5, profitFactor: 2 } })[0]!;
      expect(lifted.strategyId).toBe('POOR');
      expect(lifted.rankR).toBeCloseTo(0.1, 5);
    });

    it('holds back a strategy that was switched off or whose last 10 trades collapsed', () => {
      expect(live({}, { offStrategies: ['GOOD'] })).toEqual(['FAIR', 'POOR']);
      expect(rank({}, { offStrategies: ['GOOD'] }).find((r) => r.strategyId === 'GOOD')!.heldBack).toBe('SWITCHED_OFF');
      const faded = { GOOD: { trades: 12, expectancyR: 0.1, profitFactor: 1.2, recentExpectancyR: -0.4 } };
      expect(live(faded)).toEqual(['FAIR', 'POOR']);
      expect(rank(faded).find((r) => r.strategyId === 'GOOD')!.heldBack).toBe('RECENT_FORM');
    });

    it('without Claude in LIVE, only strategies in profit on their own trades keep a place', () => {
      const own = { FAIR: { trades: 12, expectancyR: 0.2, profitFactor: 1.5 }, GOOD: { trades: 12, expectancyR: -0.1, profitFactor: 0.8 } };
      for (const claudeMode of ['OFF', 'PAPER'] as const) expect(live(own, { claudeMode })).toEqual(['FAIR']);
      expect(live(own, { claudeMode: 'BOTH' })).toEqual(['GOOD', 'FAIR']);
    });

    it('the better place gets the money before the higher quality', () => {
      const [first, second] = rank({});
      expect(tradePriorityScore(setup({ quality: 71, rewardRisk: 1.7 }), first!)).toBeGreaterThan(tradePriorityScore(setup({ quality: 99, rewardRisk: 3 }), second!));
      expect(tradePriorityScore(setup({ quality: 90, rewardRisk: 2 }), first!)).toBeGreaterThan(tradePriorityScore(setup({ quality: 80, rewardRisk: 2 }), first!));
    });

    it('knows every cash intraday strategy, and neither swing nor F&O gets a place number', () => {
      const ids = STRATEGY_CATALOG.filter((d) => d.style === 'INTRADAY' && !d.fnoOnly && !d.voteOnly).map((d) => d.id);
      expect(ids.filter((id) => !BACKTEST_RESULTS[id])).toEqual([]);
      const plain = paperLiveRanking(new Map([['A', { trades: 12, expectancyR: 0.2 }]]), DEFAULT_AUTO)[0]!;
      expect(plain.place).toBeUndefined();
      expect(plain.priorR).toBe(0);
    });
  });

  it('learns the target that would have banked the most from paper excursions', () => {
    const costR = 0.2;
    // Most trades peak near 1.5R and fade; few reach 2.5R.
    const fades = Array.from({ length: 16 }, () => ({ rMultiple: -0.3, mfeR: 1.6, costR }));
    const losers = Array.from({ length: 10 }, () => ({ rMultiple: -1.2, mfeR: 0.2, costR }));
    const runners = Array.from({ length: 2 }, () => ({ rMultiple: 2.3, mfeR: 2.5, costR }));
    const samples = [...fades, ...losers, ...runners];
    expect(learnedTargetR(samples, 1.5, 2.5)).toBe(1.6);
    // Never below the operator's minimum R:R, never above the target trades were taken with.
    expect(learnedTargetR(samples, 1.8, 2.5)).toBeGreaterThanOrEqual(1.8);
    expect(learnedTargetR(runners.concat(runners, runners, runners, runners, runners, runners, runners, runners, runners), 1.5, 1.8)).toBe(1.8);
    expect(learnedTargetR(samples.slice(0, 19), 1.5, 2.5)).toBeNull();
  });

  it('studies whether each LIVE filter blocks the worse paper trades', () => {
    const trades = [
      ...Array.from({ length: 20 }, () => ({ rMultiple: -0.5, paperSkipped: ['MARKET'] })),
      ...Array.from({ length: 20 }, () => ({ rMultiple: 0.4, paperSkipped: ['VWAP_STRETCH'] })),
      ...Array.from({ length: 20 }, () => ({ rMultiple: 0.1 })),
    ];
    const study = new Map(filterStudy(trades).map((r) => [r.filter, r]));
    expect(study.get('MARKET')).toMatchObject({ blockedTrades: 20, blockedExpectancyR: -0.5, passedTrades: 40, verdict: 'HELPS' });
    expect(study.get('VWAP_STRETCH')!.verdict).toBe('HURTS');
    expect(study.get('HTF_BIAS')).toMatchObject({ blockedTrades: 0, verdict: null });
  });

  it('between the LIVE entry sessions enforces off-window quality floors and optional midday chop block while tagging MIDDAY_CHOP in PAPER', () => {
    expect(DEFAULT_AUTO.offWindowQuality).toBe(true);
    expect(DEFAULT_AUTO.blockMiddayChop).toBe(false);
    const strictOff = { ...on, blockMiddayChop: true, offWindowMinQuality: 90, offWindowMinAgreeing: 1 };
    const openingGap = { ...liveOk, session: null, minutesIst: 565 }; // 09:25 IST
    const middayChop = { ...liveOk, session: null, minutesIst: 720 }; // 12:00 IST
    const strong = setup({ quality: 95, agreeing: ['GMMA_TREND'] });
    expect(decide(strong, equity, strictOff, openingGap).blockers).toEqual([]);
    expect(decide(strong, equity, strictOff, middayChop).blockers.join()).toMatch(/midday chop window \(11:30–13:30 IST\)/);
    // With default blockMiddayChop=false and offWindowMinQuality=70, LIVE can trade healthy midday setups while slotFilter handles losing half-hours.
    expect(decide(setup({ quality: 75 }), equity, on, middayChop).blockers).toEqual([]);
    // Aggressive PAPER still trades midday and tags MIDDAY_CHOP so LIVE rankings stay clean.
    const aggPaper = { ...strictOff, paperAggressive: true, paperRespectFilters: [] };
    const paperMidday = decide(setup({ quality: 85 }), equity, aggPaper, { ...paper, session: null, minutesIst: 720 });
    expect(paperMidday.blockers).toEqual([]);
    expect(paperMidday.paperSkipped).toContain('MIDDAY_CHOP');
    expect(decide(setup({ quality: 85, agreeing: ['GMMA_TREND'] }), equity, strictOff, openingGap).blockers.join())
      .toMatch(/outside the entry sessions: quality 85 < 90/);
    expect(decide(setup({ quality: 95, agreeing: [] }), equity, strictOff, openingGap).blockers.join())
      .toMatch(/outside the entry sessions: 0 other strategies agree \(needs 1\)/);
    expect(decide(setup({ quality: 95, agreeing: ['GMMA_TREND'], conflicting: ['VWAP_PULLBACK'] }), equity, strictOff, openingGap).blockers.join())
      .toMatch(/1 strategy disagrees/);
    // Inside a session, and in PAPER, the ordinary floors apply.
    expect(decide(setup({ quality: 85 }), equity, strictOff, { ...liveOk, session: 'MORNING' as const, entriesBySession: { MORNING: 0, AFTERNOON: 0 } }).blockers).toEqual([]);
    expect(decide(setup({ quality: 85 }), equity, strictOff, { ...paper, session: null }).blockers).toEqual([]);
    expect(decide(setup({ quality: 85 }), equity, { ...strictOff, offWindowQuality: false }, openingGap).blockers).toEqual([]);
  });

  it('in LIVE, a paper-ranked strategy may lead without approval; others still need it', () => {
    const live = { ...paper, mode: 'LIVE' as const, paperLive: (id: string) => id === 'GAP_AND_GO' };
    expect(decide(setup({ primaryStrategyId: 'GAP_AND_GO' }), equity, on, live).blockers).toEqual([]);
    expect(decide(setup({ primaryStrategyId: 'GMMA_TREND' }), equity, on, live).blockers.join()).toMatch(/not in the top 10 intraday paper strategies/);
    expect(decide(setup({ primaryStrategyId: 'GAP_AND_GO' }), equity, { ...on, liveFromPaper: false }, live).blockers.join())
      .toMatch(/has no APPROVED version \(required in LIVE\)$/);
  });

  it('ranks intraday and swing separately, and lets a strong setup past the ranking', () => {
    // GAP_AND_GO is in the swing top N only: that does not open intraday LIVE to it.
    const swingOnly = { ...paper, mode: 'LIVE' as const, paperLive: (id: string, style: string) => id === 'GAP_AND_GO' && style === 'SWING' };
    expect(decide(setup({ primaryStrategyId: 'GAP_AND_GO' }), equity, on, swingOnly).blockers.join()).toMatch(/top 10 intraday paper strategies/);
    // Outside the top N, a strong setup still goes; a merely good one does not.
    const unranked = { ...paper, mode: 'LIVE' as const, paperLive: () => false };
    const strong = { primaryStrategyId: 'GMMA_TREND', quality: 96, agreeing: ['ORB_SUPERTREND'], conflicting: [] as string[] };
    expect(decide(setup(strong), equity, on, unranked).blockers).toEqual([]);
    expect(decide(setup({ ...strong, agreeing: [] }), equity, on, unranked).blockers.join()).toMatch(/or a strong setup/);
    expect(decide(setup({ ...strong, conflicting: ['VWAP_PULLBACK'] }), equity, on, unranked).blockers.join()).toMatch(/or a strong setup/);
    expect(decide(setup({ ...strong, quality: 85 }), equity, on, unranked).blockers.join()).toMatch(/or a strong setup/);
    expect(decide(setup(strong), equity, { ...on, liveStrongOverride: false }, unranked).blockers.join()).toMatch(/not in the top 10/);
  });

  it('lets a high-chance profitable non-top-5 setup lead and outrank weaker top-5 entries', () => {
    const profitableOutsideTop = {
      ...paper,
      mode: 'LIVE' as const,
      paperLive: (id: string) => id === 'VWAP_PULLBACK',
      strategyRank: (id: string) => (id === 'GAP_AND_GO'
        ? { trades: 12, expectancyR: 0.45, profitFactor: 1.8, score: 76, rankR: 0.28, live: false }
        : id === 'GMMA_TREND'
          ? { trades: 12, expectancyR: -0.1, profitFactor: 0.85, score: 30, rankR: -0.09, live: false }
          : { trades: 12, expectancyR: -0.05, profitFactor: 0.9, score: 38, rankR: -0.05, live: true }),
    };
    // Solo Q96 GAP_AND_GO outside top 5 passes because it has positive profitability & rank score.
    expect(decide(setup({ primaryStrategyId: 'GAP_AND_GO', quality: 96, agreeing: [], conflicting: [] }), equity, on, profitableOutsideTop).blockers).toEqual([]);
    // Negative-profitability non-top-5 solo Q96 still needs consensus.
    expect(decide(setup({ primaryStrategyId: 'GMMA_TREND', quality: 96, agreeing: [], conflicting: [] }), equity, on, profitableOutsideTop).blockers.join()).toMatch(/or a strong setup/);
    // High-confidence outside-top-5 vote can lead alongside a weaker top-5 vote.
    const strongVote = {
      strategyId: 'GAP_AND_GO', name: 'GAP_AND_GO', style: 'INTRADAY' as const, side: 'BUY' as const, confidence: 95, reasons: [],
      signal: { entry: 10_000, stopLoss: 9_850, target: 10_300, side: 'BUY' } as never,
    };
    const top5Vote = {
      strategyId: 'VWAP_PULLBACK', name: 'VWAP_PULLBACK', style: 'INTRADAY' as const, side: 'BUY' as const, confidence: 72, reasons: [],
      signal: { entry: 10_000, stopLoss: 9_850, target: 10_270, side: 'BUY' } as never,
    };
    expect(canLead(strongVote, equity, on, profitableOutsideTop, upBias, null, null, [strongVote, top5Vote])).toBe(true);
    expect(canLead(strongVote, equity, on, profitableOutsideTop, upBias)).toBe(true);
    // Priority ordering puts high-score + profitable setup ahead of mediocre top-5 or losing setup.
    const gapScore = tradePriorityScore(setup({ primaryStrategyId: 'GAP_AND_GO', quality: 96, rewardRisk: 2.0 }), profitableOutsideTop.strategyRank('GAP_AND_GO'));
    const top5Score = tradePriorityScore(setup({ primaryStrategyId: 'VWAP_PULLBACK', quality: 78, rewardRisk: 1.8 }), profitableOutsideTop.strategyRank('VWAP_PULLBACK'));
    const losingQ96Score = tradePriorityScore(setup({ primaryStrategyId: 'GMMA_TREND', quality: 96, rewardRisk: 2.0 }), profitableOutsideTop.strategyRank('GMMA_TREND'));
    expect(gapScore).toBeGreaterThan(top5Score);
    expect(gapScore).toBeGreaterThan(losingQ96Score);
  });

  it('routes PAPER F&O options without equity minStopPct and ranks F&O separately from cash intraday', () => {
    // Aggressive PAPER routes NIFTY/BANKNIFTY index setups to FNO even when LIVE F&O toggle is off,
    // allows bearish put signals, and exempts them from the 0.85% cash-equity minStopPct check.
    const aggPaper = { ...DEFAULT_AUTO, enabled: true, paperAggressive: true, segments: { intraday: true, swing: false, fno: false } };
    const tightIndexStop = { entry: 25_000, stopLoss: 24_950, target: 25_100, rewardRisk: 2, side: 'SELL' as const, bias: downBias };
    const paperDecision = decide(setup(tightIndexStop), index, aggPaper, paper);
    expect(paperDecision.route).toBe('FNO');
    expect(paperDecision.blockers).toEqual([]);
    // Cash equity stops: < 0.75% hard-blocks in both PAPER and LIVE (prevents micro-stop vote hijacking);
    // 0.75%–0.84% passes aggressive PAPER tagged STOP_FLOOR and blocks in LIVE when minStopPct is 0.85%.
    const strictStop = { ...aggPaper, minStopPct: 0.85 };
    const microCash = decide(setup({ entry: 100, stopLoss: 99.7, target: 100.6, rewardRisk: 2 }), equity, { ...strictStop, paperRespectFilters: [] }, paper);
    expect(microCash.blockers.join()).toMatch(/below 0\.75% minimum viable floor/);
    const microVote = {
      strategyId: 'VWAP_PULLBACK', name: 'VWAP', style: 'INTRADAY' as const, side: 'BUY' as const, confidence: 90, reasons: [],
      signal: { entry: 10_000, stopLoss: 9_970, target: 10_060, side: 'BUY' } as never,
    };
    expect(canLead(microVote, equity, { ...strictStop, paperRespectFilters: [] }, paper, upBias)).toBe(false);
    const tightCash = decide(setup({ entry: 100, stopLoss: 99.2, target: 101.6, rewardRisk: 2 }), equity, { ...strictStop, paperRespectFilters: [] }, paper);
    expect(tightCash.blockers).toEqual([]);
    expect(tightCash.paperSkipped).toContain('STOP_FLOOR');
    expect(decide(setup({ entry: 100, stopLoss: 99.2, target: 101.6, rewardRisk: 2 }), equity, strictStop, { ...paper, mode: 'LIVE' as const }).blockers.join()).toMatch(/min 0\.85%/);
    // In LIVE, F&O stays blocked when segments.fno is off and uses the separate FNO ranking when on.
    const liveFnoOnly = {
      ...paper,
      mode: 'LIVE' as const,
      paperLive: (id: string, style: string) => id === 'OI_WALL_REVERSAL' && style === 'FNO',
    };
    const liveWithFnoOn = { ...on, segments: { ...on.segments, fno: true } };
    expect(decide(setup({ primaryStrategyId: 'ORB_SUPERTREND' }), index, liveWithFnoOn, liveFnoOnly).blockers.join()).toMatch(/not in the top 10 f&o/);
    expect(decide(setup({ primaryStrategyId: 'OI_WALL_REVERSAL', entry: 25_000, stopLoss: 24_950, target: 25_100, rewardRisk: 2 }), index, liveWithFnoOn, liveFnoOnly)).toEqual({ route: 'FNO', blockers: [] });
  });

  it('rejects out-of-range user settings', () => {
    expect(AutoConfigSchema.safeParse({ ...DEFAULT_AUTO, minRewardRisk: 0.5 }).success).toBe(false);
    expect(AutoConfigSchema.safeParse({ ...DEFAULT_AUTO, confirmSeconds: 0 }).success).toBe(false);
  });
});

describe('candle merge', () => {
  const c = (ts: number, close: number) => ({ ts, open: close, high: close, low: close, close, volume: 1 });
  it('dedupes by timestamp, sorts, and lets the later source win', () => {
    const m = mergeCandles([c(2, 10), c(1, 9)], [c(2, 11), c(3, 12)]);
    expect(m.map((x) => x.close)).toEqual([9, 11, 12]);
  });
});

describe('swing setups re-priced to the live market', () => {
  const swing = {
    instrumentKey: 'NSE_EQ|X', symbol: 'X', style: 'SWING' as const, side: 'BUY' as const,
    entry: 100, stopLoss: 95, target: 110, rewardRisk: 2, quality: 80, primaryStrategyId: 'EMA_TREND_SWING',
    agreeing: [], conflicting: [],
    votes: [{ strategyId: 'EMA_TREND_SWING', name: 'EMA', style: 'SWING' as const, side: 'BUY' as const, confidence: 80, reasons: [],
      signal: { entry: 10_000, stopLoss: 9_500, target: 11_000 } as never }],
    reasons: [], generatedAt: 0,
  };

  it('moves entry to the LTP, keeps the levels, and recomputes R:R', () => {
    const { setup: s, invalid } = repriceToMarket(swing, 102);
    expect(invalid).toBeNull();
    expect(s.entry).toBe(102);
    expect([s.stopLoss, s.target]).toEqual([95, 110]);
    expect(s.rewardRisk).toBeCloseTo(8 / 7, 2);
    expect((s.votes[0]!.signal as { entry: number }).entry).toBe(10_200);
  });

  it('invalidates a setup the market has already played out', () => {
    expect(repriceToMarket(swing, 94).invalid).toContain('through stop');
    expect(repriceToMarket(swing, 111).invalid).toContain('past target');
  });

  it('a gap toward the target is caught by the R:R floor in decide()', () => {
    const { setup: s } = repriceToMarket(swing, 108);
    const d = decide({ ...s, stableSince: 0, stableSeconds: 60, partialBar: false, invalidReason: null, bias: null }, equity,
      { ...on, segments: { ...on.segments, swing: true } }, paper);
    expect(d.blockers.join()).toContain('R:R');
  });
});

describe('portfolio limits and strategy gating', () => {
  const open = (total: number, byStrategy: Record<string, number> = {}, bySide = { BUY: 0, SELL: 0 }) => ({ total, byStrategy, bySide });

  it('caps open positions in total, per lead strategy and per side', () => {
    const d = decide(setup(), equity, on, { ...liveOk, open: open(5, { ORB_SUPERTREND: 2 }, { BUY: 3, SELL: 0 }) });
    expect(d.blockers).toEqual(expect.arrayContaining([
      '5 positions open (max 5)', '2 open from ORB_SUPERTREND (max 2)', '3 long positions open (max 3)',
    ]));
    // A short is a different bet from the open longs.
    expect(decide(setup({ side: 'SELL', bias: downBias }), equity, { ...on, tradeSide: 'BOTH' }, { ...liveOk, open: open(3, {}, { BUY: 3, SELL: 0 }) }).blockers).toEqual([]);
  });

  it('pauses a strategy only once its own record is meaningful and losing', () => {
    const losing = { ...liveOk, record: () => ({ trades: 25, expectancyR: -0.12 }) };
    expect(decide(setup(), equity, on, losing).blockers.join()).toContain('ORB_SUPERTREND paused');
    expect(decide(setup(), equity, on, { ...liveOk, record: () => ({ trades: 8, expectancyR: -0.9 }) }).blockers).toEqual([]);
    expect(decide(setup(), equity, { ...on, pauseLosingStrategies: false }, losing).blockers).toEqual([]);
  });

  it('gives configs saved before these limits existed the safe defaults', () => {
    const {
      maxOpenPositions: _a, maxPerStrategy: _b, maxSameSide: _c, trailStop: _d, pauseLosingStrategies: _e,
      minNetRewardRisk: _f, skipFailedStrategies: _g, ...old
    } = DEFAULT_AUTO;
    const parsed = AutoConfigSchema.parse(old);
    expect([parsed.maxOpenPositions, parsed.maxPerStrategy, parsed.maxSameSide, parsed.trailStop, parsed.pauseLosingStrategies, parsed.minNetRewardRisk, parsed.skipFailedStrategies])
      .toEqual([5, 2, 3, false, true, 1.15, true]);
    // A config saved before the direction filter existed trades buy only after the upgrade.
    const { tradeSide: _h, autoUniverse: _i, autoUniverseSize: _j, autoUniverseMinTurnoverCr: _k, ...older } = DEFAULT_AUTO;
    expect(AutoConfigSchema.parse(older)).toMatchObject({ tradeSide: 'BUY', autoUniverse: true, autoUniverseSize: 350 });
  });

  it('includes every strategy in PAPER even if validation REJECTED, while LIVE enforces skipFailedStrategies', () => {
    const failedPaper = { ...paper, verdict: () => ({ status: 'REJECTED' as const, oosExpectancyR: -0.37 }) };
    expect(decide(setup(), equity, on, failedPaper).blockers).toEqual([]);

    const failedLive = { ...liveOk, verdict: () => ({ status: 'REJECTED' as const, oosExpectancyR: -0.37 }) };
    expect(decide(setup(), equity, on, failedLive).blockers.join()).toContain('ORB_SUPERTREND failed validation (-0.37R out-of-sample)');
    expect(decide(setup(), equity, { ...on, skipFailedStrategies: false }, failedLive).blockers).toEqual([]);
    // Forward Top-10 promotion overrides a stale Strategy Lab REJECTED verdict so proven live winners (e.g. INSIDE_BAR_15M) trade LIVE.
    const promotedLive = { ...failedLive, paperLive: () => true };
    expect(decide(setup({ primaryStrategyId: 'INSIDE_BAR_15M' }), equity, on, promotedLive).blockers).toEqual([]);
  });

  it('guards small LIVE accounts under evidence sizing and blocks 09:15–09:24 opening whip', () => {
    // Large account (₹2,000 full risk): keeps full 0.25× / 0.50× ramp.
    expect(effectiveEvidenceMultiplier(2, 2000)).toBe(0.25);
    expect(effectiveEvidenceMultiplier(15, 2000)).toBe(0.5);
    expect(effectiveEvidenceMultiplier(35, 2000)).toBe(1);
    // Small account (₹120 full risk on ₹6,000 capital): floors at ₹100 risk (0.83×) instead of ₹30 so min ticket & cost checks pass.
    expect(effectiveEvidenceMultiplier(2, 120)).toBe(0.83);
    expect(effectiveEvidenceMultiplier(2, 80)).toBe(1);
    // Cash equity intraday entries before 09:25 IST are blocked in both PAPER and LIVE; 09:25+ is allowed.
    expect(decide(setup(), equity, on, { ...paper, minutesIst: 560 }).blockers.join()).toMatch(/opening whip window \(09:15–09:24 IST\)/);
    expect(decide(setup(), equity, on, { ...paper, minutesIst: 565 }).blockers).toEqual([]);
  });

  it('takes a strong setup with the NIFTY from 09:20, only on Claude CONFIRM (earlyStrongEntries)', () => {
    const cfg = { ...on, claudeMode: 'LIVE' as const, flatNiftyClaude: true, againstNiftyClaude: true };
    const at = (minutesIst: number) => ({ ...liveOk, session: null, minutesIst });
    expect(DEFAULT_AUTO.earlyStrongEntries).toBe(true);
    expect(decide(setup(), equity, cfg, at(560))).toMatchObject({ blockers: [], needsClaudeConfirm: true, confirmFor: ['EARLY'] });
    // No candle of the day has closed before 09:20; from 09:25 nothing extra is needed.
    expect(decide(setup(), equity, cfg, at(559)).blockers.join()).toMatch(/opening whip window/);
    expect(decide(setup(), equity, cfg, at(565))).toEqual({ route: 'EQ_INTRADAY', blockers: [] });
    // Not strong, or without the NIFTY, also where Claude may otherwise decide.
    for (const s of [{ quality: 74 }, { conflicting: ['GMMA_TREND'] }, { marketSide: null }, { marketSide: 'SELL' as const }]) {
      expect(decide(setup(s), equity, cfg, at(560)).blockers.join()).toMatch(/before 09:25 only a strong setup with the NIFTY/);
    }
    // Every other rule still binds, and the switch turns it off.
    expect(decide(setup({ rewardRisk: 1.4 }), equity, cfg, at(560)).blockers).toEqual(['R:R 1.40 < 1.7']);
    expect(decide(setup(), equity, { ...cfg, earlyStrongEntries: false }, at(560)).blockers.join()).toMatch(/opening whip window/);
    // PAPER without Claude takes it on the rules, tagged, so it cannot earn a LIVE place.
    const p = decide(setup(), equity, cfg, { ...at(560), paperMirror: true });
    expect(p).toMatchObject({ blockers: [], confirmFor: ['EARLY'], paperSkipped: ['EARLY_ENTRY'] });
    expect(p.needsClaudeConfirm).toBeUndefined();
    expect(rankEligible(p.paperSkipped, { ...cfg, rankLiveEligibleOnly: true })).toBe(false);
  });

  it('has Claude check twice where the strategy is outside the top list, or before 09:25 (claudeDoubleCheck)', () => {
    expect(DEFAULT_AUTO.claudeDoubleCheck).toBe(true);
    expect((['UNRANKED', 'EARLY', 'FLAT_NIFTY', 'AGAINST_NIFTY', 'SECOND_ENTRY'] as const).map((c) => needsDoubleCheck({ confirmFor: [c] }, DEFAULT_AUTO))).toEqual([true, true, false, false, false]);
    expect(needsDoubleCheck({}, DEFAULT_AUTO)).toBe(false);
    expect(needsDoubleCheck({ confirmFor: ['UNRANKED'] }, { claudeDoubleCheck: false })).toBe(false);
  });

  it('keeps the aggressive PAPER defaults and retests breakouts only', () => {
    // Default aggressive PAPER respects HTF_BIAS, DAILY_TREND, ENTRY_LOCATION, LATE_ENTRY and STOP_FLOOR while staying aggressive across all 36 strategies.
    expect(DEFAULT_AUTO.paperRespectFilters).toEqual(['HTF_BIAS', 'DAILY_TREND', 'ENTRY_LOCATION', 'LATE_ENTRY', 'STOP_FLOOR']);
    // Breakout-only retest entry: breakout strategies rest for a retest, pullback strategies fill immediately.
    expect(shouldRetestEntry('ORB_SUPERTREND', DEFAULT_AUTO)).toBe(true);
    expect(shouldRetestEntry('BB_SQUEEZE_BREAKOUT', DEFAULT_AUTO)).toBe(true);
    expect(shouldRetestEntry('INSIDE_BAR_15M', DEFAULT_AUTO)).toBe(true);
    expect(shouldRetestEntry('VWAP_PULLBACK', DEFAULT_AUTO)).toBe(false);
    expect(shouldRetestEntry('GAP_PULLBACK_15M', DEFAULT_AUTO)).toBe(false);
    expect(shouldRetestEntry('VWAP_PULLBACK', { retestEntry: true, retestBreakoutsOnly: false })).toBe(true);
    expect(shouldRetestEntry('ORB_SUPERTREND', { retestEntry: false, retestBreakoutsOnly: true })).toBe(false);
    // 15-minute strategies never go stale mid-bar even when maxSetupAgeMin is set to 10.
    expect(decide(setup({ primaryStrategyId: 'INSIDE_BAR_15M', stableSeconds: 12 * 60 }), equity, { ...on, maxSetupAgeMin: 10 }, paper).blockers).toEqual([]);
    expect(decide(setup({ primaryStrategyId: 'INSIDE_BAR_15M', stableSeconds: 19 * 60 }), equity, { ...on, maxSetupAgeMin: 10 }, paper).blockers.join()).toContain('stale');
  });
});

describe('session discipline', () => {
  it('takes intraday entries only with the 15-minute trend', () => {
    expect(decide(setup({ side: 'SELL', stopLoss: 102, target: 96 }), equity, { ...on, tradeSide: 'BOTH' }, paper).blockers.join())
      .toContain('against a 15-min trend');
    expect(decide(setup({ bias: { ...upBias, side: null, reason: '15-min ADX 12 < 20 — no trend' } }), equity, { ...on, htfBiasStrict: true }, paper).blockers.join())
      .toContain('no trend');
    expect(decide(setup({ bias: null }), equity, on, paper).blockers).toContain('15-min bias unavailable');
    expect(decide(setup({ bias: null }), equity, { ...on, htfBias: false }, paper).blockers).toEqual([]);
  });

  it('lets a counter-trend strategy fade a flat 15-minute tape, never a trend against it', () => {
    const fade = setup({ primaryStrategyId: 'BB_RSI_REVERSION' });
    const flat = { ...upBias, side: null, reason: '15-min ADX 12 < 20 — no trend' };
    expect(decide({ ...fade, bias: flat }, equity, on, paper).blockers).toEqual([]);
    expect(decide({ ...fade, bias: null }, equity, on, paper).blockers).toEqual([]);
    expect(decide({ ...fade, bias: downBias }, equity, on, paper).blockers.join()).toContain('fade against a 15-min trend');
    // A trend strategy still needs the trend with it.
    expect(decide(setup({ bias: flat }), equity, { ...on, htfBiasStrict: true }, paper).blockers.join()).toContain('no trend');
  });

  it('by default needs price on the right side of 15-min VWAP and no full trend against (23 Nov trades)', () => {
    // PNB: bought into a full 15-min downtrend — blocked.
    expect(decide(setup({ bias: downBias }), equity, on, paper).blockers.join()).toContain('against a 15-min trend');
    // KARURVYSYA: above VWAP, EMAs not yet crossed up — traded (+1.86R).
    const early = { ...upBias, side: null, emaSide: 'SELL' as const, reason: '15-min mixed' };
    expect(decide(setup({ bias: early }), equity, on, paper).blockers).toEqual([]);
    // ...but strict mode wants the EMAs and ADX too.
    expect(decide(setup({ bias: early }), equity, { ...on, htfBiasStrict: true }, paper).blockers.join()).toContain('against 15-min bias');
    // Below VWAP with EMAs still up: a long has nothing under it.
    const under = { ...upBias, side: null, vwapSide: 'SELL' as const, reason: '15-min mixed' };
    expect(decide(setup({ bias: under }), equity, on, paper).blockers.join()).toContain('wrong side of 15-min VWAP');
    // An index has no VWAP; the EMAs decide.
    expect(decide(setup({ bias: { ...upBias, side: null, vwapSide: null, vwap: null } }), equity, on, paper).blockers).toEqual([]);
  });

  it('refuses to chase a move already far from VWAP (PFOCUS, 23 Nov), not one still near it', () => {
    const short = (stretch: number) => setup({ side: 'SELL', bias: downBias, vwapStretchAtr: stretch });
    const both = { ...on, tradeSide: 'BOTH' as const };
    // PFOCUS: shorted 7.7 ATR under VWAP — stopped out.
    expect(decide(short(-7.7), equity, both, paper).blockers.join()).toContain('chases a move 7.7 ATR from VWAP');
    // RATNAVEER: bought 4.2 ATR over VWAP — inside the limit, hit its target.
    expect(decide(setup({ vwapStretchAtr: 4.2 }), equity, on, paper).blockers).toEqual([]);
    // Stretched the other way is not a chase (the entry-location filter judges that side); a fade strategy is exempt; 0 turns it off.
    expect(decide(setup({ vwapStretchAtr: -7 }), equity, { ...on, entryLocationFilter: false }, paper).blockers).toEqual([]);
    expect(decide(setup({ vwapStretchAtr: 9, primaryStrategyId: 'BB_RSI_REVERSION' }), equity, on, paper).blockers).toEqual([]);
    expect(decide(short(-7.7), equity, { ...both, maxVwapStretchAtr: 0 }, paper).blockers).toEqual([]);
  });

  it('counts the time since the signal bar closed when a setup is first seen mid-bar', () => {
    const def = getStrategy('ORB_SUPERTREND')!;
    const bars = intraday('2026-01-05', 8, { seed: 1, start: 1000, drift: 0.0006, vol: 0.003, volume: 20_000 });
    const fires = (i: number) => def.create().evaluate({
      instrumentKey: 'K', symbol: 'S', candles: bars.slice(0, i + 1), higherTf: [], clock: new FixedClock(new Date(closeOf(bars[i]!, '5m'))),
    });
    // A bar that fired when the one before it did not: a brand-new signal.
    const i = bars.findIndex((_, k) => k > 1 && fires(k)?.side === 'BUY' && fires(k - 1)?.side !== 'BUY');
    expect(i).toBeGreaterThan(0);
    const closedAt = closeOf(bars[i]!, '5m');
    const ctx = { instrumentKey: 'K', symbol: 'S' };
    expect(signalAgeMs('ORB_SUPERTREND', 'BUY', bars.slice(0, i + 1), [], undefined, 3, ctx, closedAt)).toBe(0);
    // First seen 4 minutes after that bar closed (a restart, a new pick): 4 minutes old, not new.
    expect(signalAgeMs('ORB_SUPERTREND', 'BUY', bars.slice(0, i + 1), [], undefined, 3, ctx, closedAt + 4 * 60_000)).toBe(4 * 60_000);
  });

  it('skips a setup that went stale waiting for a slot, and enters a fresh one', () => {
    // 23 Nov: every close was followed by an entry within seconds — setups that
    // had stood behind the position cap for an hour.
    expect(decide(setup({ stableSeconds: 3600 }), equity, on, paper).blockers.join()).toContain('stale: signalling for 60 min');
    expect(decide(setup({ stableSeconds: 300 }), equity, on, paper).blockers).toEqual([]);
    expect(decide(setup({ stableSeconds: 3600 }), equity, { ...on, maxSetupAgeMin: 0 }, paper).blockers).toEqual([]);
  });

  it('measures how long a signal has stood from earlier closed bars, on first sight', () => {
    const def = getStrategy('ORB_SUPERTREND')!;
    // Deterministic 2-bar decisive ORB breakout (quiet prior days + 09:15–09:30 range + 2 strong breakout bars).
    const dayOpen = (date: string) => Date.parse(`${date}T09:15:00+05:30`);
    const mk = (ts: number, close: number, open: number, high: number, low: number, volume: number) =>
      ({ ts, open, high, low, close, volume });
    const quiet = (date: string, basePrice: number) => Array.from({ length: 75 }, (_, k) => {
      const p = basePrice + (k / 75) * 1.0 + Math.sin(k * 0.9) * 0.15;
      return mk(dayOpen(date) + k * 300_000, p, p - 0.05, p + 0.25, p - 0.25, 1000);
    });
    const t0 = dayOpen('2026-09-14');
    const today = [
      mk(t0, 100, 99.9, 100.5, 99.6, 1000),
      mk(t0 + 300_000, 100.2, 100, 100.4, 99.5, 1000),
      mk(t0 + 600_000, 99.9, 100.2, 100.3, 99.7, 1000),
      ...Array.from({ length: 6 }, (_, k) => {
        const p = 100 + Math.sin(k * 1.3) * 0.15;
        return mk(t0 + (3 + k) * 300_000, p, p - 0.05, p + 0.2, p - 0.2, 1000);
      }),
      mk(t0 + 9 * 300_000, 100.62, 100.3, 100.66, 100.25, 3000),
      mk(t0 + 10 * 300_000, 100.66, 100.5, 100.70, 100.45, 3000),
    ];
    const bars = [...quiet('2026-09-10', 98), ...quiet('2026-09-11', 99), ...today];
    const fires = (i: number) => def.create().evaluate({
      instrumentKey: 'K', symbol: 'S', candles: bars.slice(0, i + 1), higherTf: [], clock: new FixedClock(new Date(closeOf(bars[i]!, '5m'))),
    });
    const lastIdx = bars.length - 1;
    expect(fires(lastIdx - 1)?.side).toBe('BUY');
    expect(fires(lastIdx)?.side).toBe('BUY');
    const age = signalAgeMs('ORB_SUPERTREND', 'BUY', bars, [], undefined, 5, { instrumentKey: 'K', symbol: 'S' });
    expect(age).toBeGreaterThanOrEqual(5 * 60_000);
    expect(signalAgeMs('ORB_SUPERTREND', 'SELL', bars, [], undefined, 5, { instrumentKey: 'K', symbol: 'S' })).toBe(0);
  });

  it('needs an intraday stop wide enough that charges do not eat the edge', () => {
    expect(decide(setup({ entry: 264.25, stopLoss: 265.1, side: 'SELL', target: 262.55, bias: downBias }), equity, { ...on, tradeSide: 'BOTH' }, paper).blockers.join())
      .toContain('stop 0.32% from entry');
    expect(decide(setup(), equity, on, paper).blockers).toEqual([]); // 2%
    expect(decide(setup({ stopLoss: 99.8 }), equity, { ...on, minStopPct: 0 }, paper).blockers).toEqual([]);
  });

  it('moves the lead stop off a stop cluster and restates reward:risk from it', () => {
    const at = (i: number) => Date.parse('2026-01-06T09:15:00+05:30') + i * 300_000;
    const bars = [100.9, 100.6, 100.52, 100.9, 100.7, 100.5, 100.95, 101.2, 101.5, 101.9, 102, 102.1, 102.2, 102.1, 102.3, 102.4]
      .map((low, i) => ({ ts: at(i), open: low + 0.3, high: low + 0.6, low, close: low + 0.4, volume: 1000 }));
    const signal = { id: 'sig' as SignalId, instrumentKey: 'K', symbol: 'S', style: 'INTRADAY' as const, side: 'BUY' as const,
      entry: 10_280 as Paise, stopLoss: 10_052 as Paise, target: 10_736 as Paise, atr: 0.6, confidence: 80, reasons: ['r'], indicators: {}, generatedAt: 0 };
    const s = setup({ entry: 102.8, stopLoss: 100.52, target: 107.36, rewardRisk: 2,
      votes: [{ strategyId: 'ORB_SUPERTREND', name: 'ORB', style: 'INTRADAY', side: 'BUY', confidence: 80, signal, reasons: [] }] });
    const g = guardSetupStop(s, bars);
    expect(g.stopLoss).toBeLessThan(100.5);
    expect(g.rewardRisk).toBeLessThan(2);
    expect(g.votes[0]!.signal!.stopLoss).toBe(Math.round(g.stopLoss * 100));
  });

  it('defaults marketFilter on (no strong exemption) and relativeStrength off, and enforces them when enabled', () => {
    expect(DEFAULT_AUTO.marketFilter).toBe(true);
    expect(DEFAULT_AUTO.marketStrongExempt).toBe(false);
    expect(DEFAULT_AUTO.relativeStrength).toBe(false);
    // Default: LIVE refuses a long while NIFTY is falling or has no direction, even on a quality-100 setup.
    expect(decide(setup({ marketSide: 'SELL', quality: 100 }), equity, on, paper).blockers.join()).toContain('NIFTY is falling — no longs');
    expect(decide(setup({ marketSide: null, quality: 100 }), equity, on, paper).blockers.join()).toContain('no clear direction');
    // With marketFilter off, a stock moving up is allowed even while NIFTY is falling.
    expect(decide(setup({ marketSide: 'SELL', relStrengthPct: -0.4 }), equity, { ...on, marketFilter: false }, paper).blockers).toEqual([]);
    const withMarket = { ...on, marketFilter: true, relativeStrength: true };
    expect(decide(setup({ marketSide: 'SELL' }), equity, withMarket, paper).blockers.join()).toContain('NIFTY is falling — no longs');
    expect(decide(setup({ marketSide: null }), equity, withMarket, paper).blockers.join()).toContain('no clear direction');
    expect(decide(setup({ relStrengthPct: -0.4 }), equity, withMarket, paper).blockers.join()).toContain('-0.40% vs NIFTY — weaker than required');
    // Leader margin (minRelStrengthPct = 0.50% default): +0.30% vs NIFTY is too weak, +0.60% passes.
    expect(decide(setup({ relStrengthPct: 0.30 }), equity, withMarket, paper).blockers.join()).toContain('+0.30% vs NIFTY — weaker than required');
    expect(decide(setup({ relStrengthPct: 0.60 }), equity, withMarket, paper).blockers).toEqual([]);
    // Without market data at all, nothing trades blind when marketFilter is enabled.
    const { marketSide: _m, ...blind } = setup();
    expect(decide(blind, equity, withMarket, paper).blockers.join()).toContain('NIFTY data unavailable');
    // Fades are exempt; an index has no relative strength; both can be switched off.
    expect(decide(setup({ marketSide: 'SELL', relStrengthPct: -1, primaryStrategyId: 'BB_RSI_REVERSION' }), equity, withMarket, paper).blockers).toEqual([]);
    expect(decide(setup({ relStrengthPct: null }), index, { ...withMarket, segments: { ...on.segments, fno: true } }, paper).blockers).toEqual([]);
    expect(decide(setup({ marketSide: 'SELL', relStrengthPct: -1 }), equity, { ...on, marketFilter: false, relativeStrength: false }, paper).blockers).toEqual([]);
  });

  it('restates a trend target at the configured multiple of risk, never a fade\'s', () => {
    const signal = { id: 'sig' as SignalId, instrumentKey: 'K', symbol: 'S', style: 'INTRADAY' as const, side: 'BUY' as const,
      entry: 10_000 as Paise, stopLoss: 9_900 as Paise, target: 10_200 as Paise, atr: 1, confidence: 80, reasons: [], indicators: {}, generatedAt: 0 };
    const vote = (strategyId: string) => ({ strategyId, name: strategyId, style: 'INTRADAY' as const, side: 'BUY' as const, confidence: 80, signal, reasons: [] });
    const t = restateTarget(setup({ votes: [vote('ORB_SUPERTREND')] }), 3);
    expect(t.target).toBe(103);
    expect(t.rewardRisk).toBe(3);
    expect(t.votes[0]!.signal!.target).toBe(10_300);
    const fade = setup({ primaryStrategyId: 'BB_RSI_REVERSION', votes: [vote('BB_RSI_REVERSION')] });
    expect(restateTarget(fade, 3)).toBe(fade);
  });

  it('skips a setup when the day has less than half a daily ATR of its normal range left', () => {
    const sig = (entry: number) => ({ id: 'sig' as SignalId, instrumentKey: 'K', symbol: 'S', style: 'INTRADAY' as const, side: 'BUY' as const,
      entry: entry as Paise, stopLoss: (entry - 100) as Paise, target: (entry + 200) as Paise, atr: 1, confidence: 80, reasons: [], indicators: {}, generatedAt: 0 });
    const at = (entry: number) => {
      const signal = sig(entry);
      const vote = { strategyId: 'ORB_SUPERTREND', name: 'ORB', style: 'INTRADAY' as const, side: 'BUY' as const, confidence: 80, signal, reasons: [] };
      // Opened at 98, daily ATR 2: the day's 1.5× range reaches 101.
      return restateTarget(setup({ entry: entry / 100, votes: [vote] }), 3, { dailyAtr: 2, dayOpen: 98, maxDailyAtrMultiple: 1.5, minRoomDailyAtr: 0.5 });
    };
    expect(at(10_000).invalidReason ?? null).toBeNull();               // 1.00 left of 2.00 ATR → 0.5 ATR: enough
    expect(at(10_050).invalidReason).toContain('0.25× daily ATR');       // half of that left
  });

  it('caps entries per session inside the daily cap', () => {
    const ctx = { ...liveOk, entriesToday: 5, session: 'AFTERNOON' as const, entriesBySession: { MORNING: 5, AFTERNOON: 3 } };
    const d = decide(setup(), equity, { ...on, maxEntriesPerDay: 8 }, ctx);
    expect(d.blockers).toEqual(['afternoon entry cap 3 reached']);
    expect(decide(setup(), equity, { ...on, maxEntriesPerDay: 8 }, { ...ctx, entriesBySession: { MORNING: 5, AFTERNOON: 2 } }).blockers).toEqual([]);
  });

  it('waits out the re-entry cooldown after a position in the symbol closes', () => {
    const d = decide(setup(), equity, on, { ...paper, reentryWaitSec: (sym) => (sym === 'X' ? 120 : 0) });
    expect(d.blockers.join()).toContain('re-entry cooldown');
  });

  it('caps open positions per sector', () => {
    const banked: Target = { ...equity, sector: 'Financial Services' };
    const open = { total: 2, byStrategy: {}, bySide: { BUY: 2, SELL: 0 }, bySector: { 'Financial Services': 2 } };
    expect(decide(setup(), banked, on, { ...liveOk, open }).blockers.join()).toContain('per sector');
    expect(decide(setup(), { ...banked, sector: 'Power' }, on, { ...liveOk, open }).blockers).toEqual([]);
    expect(decide(setup(), equity, on, { ...liveOk, open }).blockers).toEqual([]);
  });

  it('blocks entries when live LTP has chased > maxEntryChaseAtr beyond bar close or trigger', () => {
    const chasedBar = setup({ entry: 102, barCloseEntry: 100.5, atr: 2 }); // 0.75 ATR > 0.5 ATR
    expect(decide(chasedBar, equity, on, paper).blockers.join()).toContain('chased 0.75 ATR past bar close');

    const chasedTrig = setup({ entry: 103, barCloseEntry: 102.5, signalEntry: 101, atr: 2 }); // 1.0 ATR > 0.75 ATR
    expect(decide(chasedTrig, equity, on, paper).blockers.join()).toContain('chased 1.00 ATR past breakout trigger');

    const okEntry = setup({ entry: 101, barCloseEntry: 100.5, signalEntry: 100, atr: 2 }); // 0.25 bar / 0.50 trig
    expect(decide(okEntry, equity, on, paper).blockers).toEqual([]);

    // Wide breakout bar that closed > 0.75 ATR beyond trigger, now pulling back below barCloseEntry: not chasing.
    const pullback = setup({ entry: 102.8, barCloseEntry: 103.0, signalEntry: 101, atr: 2 });
    expect(decide(pullback, equity, on, paper).blockers).toEqual([]);
  });

  it('caps trend target inside maxDailyAtrMultiple and flags exhausted daily room', () => {
    const signal = { id: 'sig' as SignalId, instrumentKey: 'K', symbol: 'S', style: 'INTRADAY' as const, side: 'BUY' as const,
      entry: 11_000 as Paise, stopLoss: 10_800 as Paise, target: 11_400 as Paise, atr: 1, confidence: 80, reasons: [], indicators: {}, generatedAt: 0 };
    const vote = { strategyId: 'ORB_SUPERTREND', name: 'ORB_SUPERTREND', style: 'INTRADAY' as const, side: 'BUY' as const, confidence: 80, signal, reasons: [] };
    const capped = restateTarget(setup({ entry: 110, stopLoss: 108, target: 114, votes: [vote] }), 3, {
      dayOpen: 100, dailyAtr: 10, maxDailyAtrMultiple: 1.5, // max 115 instead of 116 (3R)
    });
    expect(capped.target).toBe(115);
    expect(capped.rewardRisk).toBe(2.5);

    const exhausted = restateTarget(setup({ entry: 110, stopLoss: 108, target: 114, votes: [vote] }), 3, {
      dayOpen: 100, dailyAtr: 5, maxDailyAtrMultiple: 1.5, // max 107.5 <= entry 110!
    });
    expect(exhausted.invalidReason).toContain('no room left for the target');
  });

  it('identifies stale watched or auto-picked instruments independently of global feed health', () => {
    const ticks = new Map([['A', 99_500], ['B', 90_000]]);
    expect(staleInstruments(['A', 'B', 'C'], ticks, 100_000, 3000)).toEqual(['B', 'C']);
  });

  it('defaults paperCapital to 2 lakh (200,000) and achievable targetR / top-5 ranking even for older persisted configs', () => {
    const { paperCapital: _omit, ...legacy } = DEFAULT_AUTO;
    expect(DEFAULT_AUTO.paperCapital).toBe(200_000);
    expect(DEFAULT_AUTO.targetR).toBe(1.9);
    expect(DEFAULT_AUTO.minRewardRisk).toBe(1.7);
    expect(DEFAULT_AUTO.liveTopStrategies).toBe(10);
    expect(AutoConfigSchema.parse(legacy).paperCapital).toBe(200_000);
    expect(AutoConfigSchema.parse({ ...legacy, paperCapital: 500_000 }).paperCapital).toBe(500_000);
  });

  it('deeply analyses closed trades for target reach, profit giveback, and cost drag', () => {
    const sample = (over: Partial<TradeLogEntry> = {}): TradeLogEntry => ({
      positionId: 'pos1', strategyId: 'VWAP_PULLBACK', strategyVersion: null, mode: 'PAPER', segment: 'EQ',
      style: 'INTRADAY', symbol: 'ACMESOLAR', side: 'BUY', quantity: 23, entryTime: 0, entryPrice: 428.26,
      plannedEntry: 428.05, stopLoss: 425.15, target: 435.30, exitTime: 3600_000, exitPrice: 428.79,
      exitReason: 'TRAILING_STOP', slippage: 0.21, charges: 17.45, grossPnl: 12.19, netPnl: -5.26,
      rMultiple: -0.079, maeR: 0, mfeR: 1.393, quality: 88, ...over,
    });
    const gaveBack = analyzeClosedTrade(sample());
    expect(gaveBack.successful).toBe(false);
    expect(gaveBack.verdict).toBe('SCRATCH');
    expect(gaveBack.findings).toEqual(expect.arrayContaining(['PROFIT_GAVE_BACK', 'GROSS_WIN_NET_LOSS', 'HIGH_COST_DRAG']));

    const tgtHit = analyzeClosedTrade(sample({ exitReason: 'TARGET', grossPnl: 120, netPnl: 103, rMultiple: 1.55, mfeR: 1.6 }));
    expect(tgtHit.successful).toBe(true);
    expect(tgtHit.verdict).toBe('WIN');
    expect(tgtHit.findings).toContain('CLEAN_TARGET_HIT');

    expect(strategyRankScore({ trades: 40, expectancyR: 0.4, profitFactor: 2.0, winRatePct: 58, avgCaptureRatio: 0.8 })).toBeGreaterThan(60);
  });

  it('scales afternoon ADR target cap down by remaining session time', () => {
    const signal = { id: 'sig' as SignalId, instrumentKey: 'K', symbol: 'S', style: 'INTRADAY' as const, side: 'BUY' as const,
      entry: 10_500 as Paise, stopLoss: 10_300 as Paise, target: 11_500 as Paise, atr: 1, confidence: 80, reasons: [], indicators: {}, generatedAt: 0 };
    const vote = { strategyId: 'ORB_SUPERTREND', name: 'ORB_SUPERTREND', style: 'INTRADAY' as const, side: 'BUY' as const, confidence: 80, signal, reasons: [] };
    // Afternoon sessionMinutesLeft=90 -> timeScale=0.5 -> effective cap 100 + 0.5*2*10 = 110 (capped from 111)
    const late = restateTarget(setup({ entry: 105, stopLoss: 103, target: 115, votes: [vote] }), 3, {
      dayOpen: 100, dailyAtr: 10, maxDailyAtrMultiple: 2.0, sessionMinutesLeft: 90,
    });
    expect(late.target).toBe(110);
    expect(late.rewardRisk).toBe(2.5);
  });

  it('snaps trend targets inside close overhead PDH (<1.1R) and exhausted afternoon moves so decide() skips <1.7R setups', () => {
    const mkBar = (date: string, i: number, o: number, h: number, l: number, c: number) => ({
      ts: Date.parse(`${date}T09:15:00+05:30`) + i * 300_000, open: o, high: h, low: l, close: c, volume: 1000,
    });
    const closed = [
      mkBar('2026-01-05', 0, 100, 101.8, 99, 101), // PDH at 101.8 (only +0.9R above entry 100 with stop 98!)
      mkBar('2026-01-05', 1, 101, 101.5, 100, 101.2),
      ...Array.from({ length: 15 }, (_, i) => mkBar('2026-01-06', i, 99.5, 100.2, 99.2, 100.0)),
    ];
    const sig = {
      id: 'sig' as SignalId, instrumentKey: 'K', symbol: 'S', style: 'INTRADAY' as const, side: 'BUY' as const,
      entry: 10_000 as Paise, stopLoss: 9_800 as Paise, target: 10_380 as Paise, atr: 1, confidence: 80, reasons: [], indicators: {}, generatedAt: 0,
    };
    const vote = { strategyId: 'ORB_SUPERTREND', name: 'ORB', style: 'INTRADAY' as const, side: 'BUY' as const, confidence: 80, signal: sig, reasons: [] };
    const snapped = restateTarget(setup({ entry: 100, stopLoss: 98, target: 103.8, votes: [vote] }), 1.9, {
      closed, useStructureTarget: true,
    });
    expect(snapped.target).toBeCloseTo(101.6, 2); // 101.8 - 0.1 * 2 = 101.6 (0.8R)
    expect(snapped.rewardRisk).toBe(0.8);
    expect(decide({ ...setup(), target: snapped.target, rewardRisk: snapped.rewardRisk }, equity, on, paper).blockers).toContain('R:R 0.80 < 1.7');

    // Late-afternoon entry cutoff (14:30 IST = 870 min) blocks cash equity intraday but leaves F&O and swing open.
    expect(decide(setup(), equity, on, { ...paper, minutesIst: 870 }).blockers.join()).toContain('past 14:30 IST intraday entry cutoff');
    expect(decide(setup(), equity, on, { ...paper, minutesIst: 869 }).blockers).toEqual([]);
    expect(decide(setup(), index, { ...on, segments: { ...on.segments, fno: true } }, { ...paper, minutesIst: 880 }).blockers).toEqual([]);
  });
});

describe('trade study rules (20 Nov – 3 Dec 2026)', () => {
  it('blocks trend entries against the stock\'s own day, mirrored for shorts; fades are exempt', () => {
    const block = (over: Partial<Parameters<typeof decide>[0]>) => decide(setup(over), equity, on, paper).blockers.join();
    expect(block({ vwapStretchAtr: -0.4 })).toContain('long below the session VWAP');
    expect(block({ vwapStretchAtr: 0.4, dayRangePos: 0.3 })).toContain('long in the lower half of today');
    expect(block({ vwapStretchAtr: 0.4, dayRangePos: 0.8 })).not.toContain('today\'s range');
    const both = { ...on, tradeSide: 'BOTH' as const };
    const short = decide(setup({ side: 'SELL', bias: downBias, vwapStretchAtr: 0.3 }), equity, both, paper).blockers.join();
    expect(short).toContain('short above the session VWAP');
    expect(entryLocationBlocker({ style: 'INTRADAY', side: 'BUY', primaryStrategyId: 'BB_RSI_REVERSION', vwapStretchAtr: -2, dayRangePos: 0.1 }, on)).toBeNull();
    expect(entryLocationBlocker({ style: 'SWING', side: 'BUY', primaryStrategyId: 'EMA_TREND_SWING', vwapStretchAtr: -2, dayRangePos: 0.1 }, on)).toBeNull();
    expect(decide(setup({ vwapStretchAtr: -0.4 }), equity, { ...on, entryLocationFilter: false }, paper).blockers).toEqual([]);
  });

  it('aggressive PAPER trades every setup but tags each LIVE filter as if it were on, so the study measures them', () => {
    const aggressive = { ...on, paperAggressive: true, marketFilter: false, relativeStrength: false, entryLocationFilter: false };
    const d = decide(setup({ marketSide: 'SELL', relStrengthPct: -0.5, vwapStretchAtr: -0.3 }), equity, aggressive, paper);
    expect(d.blockers).toEqual([]);
    expect(d.paperSkipped).toEqual(expect.arrayContaining(['MARKET', 'REL_STRENGTH', 'ENTRY_LOCATION']));
    // With the filters off, LIVE does not block on them.
    const live = { ...paper, mode: 'LIVE' as const, approved: () => true };
    expect(decide(setup({ marketSide: 'SELL', relStrengthPct: -0.5, vwapStretchAtr: -0.3 }), equity, { ...aggressive }, live).blockers.join())
      .not.toMatch(/NIFTY|VWAP|vs NIFTY/);
  });

  it('refuses intraday stops inside the day\'s noise (< minStopDailyAtr × daily ATR)', () => {
    // entry 100, stop 98: 2 rupees. Daily ATR 20 → 0.10×, ATR 8 → 0.25×.
    expect(decide(setup({ dailyAtr: 20 }), equity, on, paper).blockers.join()).toContain('0.10× daily ATR');
    expect(decide(setup({ dailyAtr: 8 }), equity, on, paper).blockers).toEqual([]);
    expect(decide(setup({ dailyAtr: 20 }), equity, { ...on, minStopDailyAtr: 0 }, paper).blockers).toEqual([]);
    expect(decide(setup({ dailyAtr: null }), equity, on, paper).blockers).toEqual([]);
  });

  it('places a price in today\'s range and lists ENTRY_LOCATION in the filter study', () => {
    const day = '2026-12-02';
    const ts = (m: number) => Date.parse(`${day}T03:45:00Z`) + m * 60_000;
    const bars = [
      { ts: ts(0), open: 100, high: 104, low: 99, close: 103, volume: 1 },
      { ts: ts(5), open: 103, high: 110, low: 102, close: 108, volume: 1 },
    ];
    expect(dayRangePosition(bars, day, 106)).toBeCloseTo((106 - 99) / (110 - 99));
    expect(dayRangePosition(bars, '2026-12-03', 106)).toBeNull();
    expect(filterStudy([]).map((r) => r.filter)).toContain('ENTRY_LOCATION');
  });

  it('ranks strategies for LIVE only on trades LIVE\'s own filters would have taken', () => {
    const cfg = { ...DEFAULT_AUTO, marketFilter: false, relativeStrength: true, htfBias: true, entryLocationFilter: true, blockMiddayChop: true };
    expect([...liveEnforcedSkips(cfg)].sort()).toEqual(['AI_REJECT', 'BREADTH_AGAINST', 'DAILY_TREND', 'EARLY_ENTRY', 'ENTRY_LOCATION', 'HTF_BIAS', 'JUMPY_DAY', 'LATE_ENTRY', 'LOW_RR', 'MIDDAY_CHOP', 'MOVE_GONE', 'OPTION_BIAS', 'OPTION_COST', 'REENTRY', 'REL_STRENGTH', 'STOP_FLOOR', 'VWAP_STRETCH', 'WEAK_SLOT']);
    expect(liveEnforcedSkips({ ...cfg, claudeMode: 'BOTH' }).has('CLAUDE_REJECT')).toBe(true);
    expect(liveEnforcedSkips({ ...cfg, claudeMode: 'PAPER' }).has('CLAUDE_REJECT')).toBe(false);
    expect(rankEligible(['MIDDAY_CHOP'], cfg)).toBe(false);
    expect(rankEligible(['MIDDAY_CHOP'], { ...cfg, blockMiddayChop: false })).toBe(true);
    // Aggressive PAPER tags LOW_RR (1.25 <= R:R < 1.5) and LATE_ENTRY (past the cutoff) instead of blocking, while LIVE blocks both and excludes them from LIVE ranking.
    const aggPaper = { ...on, paperAggressive: true, paperRespectFilters: [] };
    const lowRrLate = decide(setup({ rewardRisk: 1.45 }), equity, aggPaper, { ...paper, minutesIst: 880 });
    expect(lowRrLate.blockers).toEqual([]);
    expect(lowRrLate.paperSkipped).toEqual(expect.arrayContaining(['LOW_RR', 'LATE_ENTRY']));
    expect(rankEligible(['LOW_RR'], cfg)).toBe(false);
    expect(rankEligible(['LATE_ENTRY'], cfg)).toBe(false);
    expect(rankEligible(['LATE_ENTRY'], { ...cfg, lastIntradayEntryMin: 0 })).toBe(true);
    // A trade under the stop floor that PAPER took never ranks a strategy for LIVE.
    expect(rankEligible(['STOP_FLOOR'], cfg)).toBe(false);
    expect(rankEligible(['STOP_FLOOR'], { ...cfg, minStopPct: 0, minStopDailyAtr: 0 })).toBe(true);
    // An F&O paper trade that overrode the option planner's veto never ranks a strategy for LIVE.
    expect(rankEligible(['OPTION_BIAS'], cfg)).toBe(false);
    // An AI_REJECT paper trade never ranks a strategy for LIVE when aiReview is enabled.
    expect(rankEligible(['AI_REJECT'], cfg)).toBe(false);
    expect(rankEligible(['AI_REJECT'], { ...cfg, aiReview: false })).toBe(true);
    expect(filterStudy([]).map((r) => r.filter)).toContain('AI_REJECT');
    // MARKET is off in LIVE, so a trade tagged only MARKET still counts; one LIVE would have refused does not.
    expect(rankEligible(['MARKET'], cfg)).toBe(true);
    expect(rankEligible(['HTF_BIAS'], cfg)).toBe(false);
    expect(rankEligible(['ENTRY_LOCATION', 'MARKET'], cfg)).toBe(false);
    expect(rankEligible(undefined, cfg)).toBe(true);
    expect(rankEligible(['HTF_BIAS'], { ...cfg, rankLiveEligibleOnly: false })).toBe(true);
  });

  it('blocks F&O-only option-chain strategies from leading cash equity trades', () => {
    const oiVote = { strategyId: 'OI_WALL_REVERSAL', name: 'OI Wall', style: 'INTRADAY' as const, side: 'BUY' as const, confidence: 80, signal: null, reasons: [] };
    const straddleVote = { strategyId: 'ORB_STRADDLE_OPT_FNO', name: 'ORB Straddle', style: 'INTRADAY' as const, side: 'BUY' as const, confidence: 80, signal: null, reasons: [] };
    const fnoOn = { ...on, segments: { ...on.segments, fno: true } };
    expect(canLead(oiVote, equity, on, paper, upBias)).toBe(false);
    expect(canLead(straddleVote, equity, on, paper, upBias)).toBe(false);
    expect(canLead(oiVote, index, fnoOn, paper, upBias)).toBe(true);
    expect(canLead(straddleVote, index, fnoOn, paper, upBias)).toBe(true);
    expect(decide(setup({ primaryStrategyId: 'OI_WALL_REVERSAL' }), equity, on, paper).blockers.join()).toContain('F&O-only');
    expect(decide(setup({ primaryStrategyId: 'ORB_STRADDLE_OPT_FNO' }), equity, on, paper).blockers.join()).toContain('F&O-only');
    expect(decide(setup({ primaryStrategyId: 'OI_WALL_REVERSAL' }), index, fnoOn, paper).blockers).toEqual([]);
  });

  it('invalidates ORB breakouts when live LTP falls back inside the opening range and trend setups that cross VWAP', () => {
    const orbSig = {
      id: 'sig1' as SignalId, instrumentKey: 'NSE_EQ|X', symbol: 'X', style: 'INTRADAY' as const, side: 'BUY' as const,
      entry: 10_200 as Paise, stopLoss: 10_000 as Paise, target: 10_600 as Paise, atr: 1, confidence: 80, reasons: [],
      indicators: { orbHigh: 101.5, orbLow: 99.5, vwap: 101.0 }, generatedAt: 0,
    };
    const orbSetup = setup({
      primaryStrategyId: 'ORB_SUPERTREND', entry: 102, barCloseEntry: 102, stopLoss: 100, target: 106,
      votes: [{ strategyId: 'ORB_SUPERTREND', name: 'ORB', style: 'INTRADAY', side: 'BUY', confidence: 80, signal: orbSig, reasons: [] }],
    });
    expect(repriceToMarket(orbSetup, 102.2).invalid).toBeNull();
    expect(repriceToMarket(orbSetup, 101.4).invalid).toContain('inside opening range');

    const stSig = { ...orbSig, indicators: { vwap: 101.0 } };
    const stSetup = setup({
      primaryStrategyId: 'SUPERTREND_MOMENTUM', entry: 102, barCloseEntry: 102, stopLoss: 100, target: 106,
      votes: [{ strategyId: 'SUPERTREND_MOMENTUM', name: 'ST', style: 'INTRADAY', side: 'BUY', confidence: 80, signal: stSig, reasons: [] }],
    });
    expect(repriceToMarket(stSetup, 101.2).invalid).toBeNull();
    expect(repriceToMarket(stSetup, 100.8).invalid).toContain('session VWAP');
  });

  it('warm-up LIVE promotion still needs liveTopMinTrades closed trades', () => {
    const rec = (trades: number) => ({ trades, expectancyR: 0.5, winRatePct: 60, profitFactor: 2 });
    const records = new Map([['THIN', rec(3)], ['PROVEN', rec(12)]]);
    const cfg = { liveTopStrategies: 8, liveMinPaperTrades: 30, liveMinPaperExpectancyR: 0.1, liveTopUnconditional: true, rankPriorTrades: 0 };
    const live = (minTrades: number) => paperLiveRanking(records, { ...cfg, liveTopMinTrades: minTrades }).filter((r) => r.live).map((r) => r.strategyId);
    expect(live(10)).toEqual(['PROVEN']);
    expect(live(0).sort()).toEqual(['PROVEN', 'THIN']);
  });

  it('ranks on the professional composite: consistency, recent form and tail risk all count', () => {
    const cfg = { liveTopStrategies: 8, liveMinPaperTrades: 30, liveMinPaperExpectancyR: 0.1, liveTopUnconditional: true, liveTopMinTrades: 5, rankPriorTrades: 0 };
    const base = { trades: 30, expectancyR: 0.3, profitFactor: 1.6, winRatePct: 50, maxDrawdownR: 3 };
    const order = (recs: Record<string, object>) => paperLiveRanking(new Map(Object.entries(recs)) as never, cfg).map((r) => r.strategyId);
    // Same average: the steadier one (higher SQN) ranks first.
    expect(order({ WILD: { ...base, stdR: 2.0 }, STEADY: { ...base, stdR: 0.8 } })).toEqual(['STEADY', 'WILD']);
    // Same record: the one still performing lately ranks above the one fading.
    expect(order({ FADING: { ...base, recentExpectancyR: -0.4 }, HOT: { ...base, recentExpectancyR: 0.6 } })).toEqual(['HOT', 'FADING']);
    // Same record: a −2.5R slipped stop counts against it.
    expect(order({ GAPPED: { ...base, worstR: -2.5 }, CLEAN: { ...base, worstR: -1.05 } })).toEqual(['CLEAN', 'GAPPED']);
    // A deep record beats the same average on a handful of trades.
    expect(order({ FEW: { ...base, trades: 6 }, MANY: { ...base, trades: 40 } })).toEqual(['MANY', 'FEW']);
    expect(systemQualityNumber({ trades: 25, expectancyR: 0.3, stdR: 1.5 })).toBeCloseTo(1, 5);
    expect(systemQualityNumber({ trades: 1, expectancyR: 0.3, stdR: 1.5 })).toBeNull();
  });

  it('performance-first LIVE promotion picks top 10 profitable strategies from 1+ trade and blocks recent-form collapses', () => {
    expect(DEFAULT_AUTO.liveTopMinTrades).toBe(1);
    expect(DEFAULT_AUTO.liveTopUnconditional).toBe(true);
    const rec = (trades: number, recentExpectancyR?: number) => ({
      trades, expectancyR: 0.4, winRatePct: 55, profitFactor: 1.8,
      ...(recentExpectancyR !== undefined ? { recentExpectancyR } : {}),
    });
    const ranked = paperLiveRanking(new Map([
      ['ONE', rec(1)],
      ['FIVE', rec(5)],
      ['COLLAPSED', rec(15, -0.4)],
      ['LOSER', { trades: 12, expectancyR: -0.1, winRatePct: 40, profitFactor: 0.8 }],
    ]), { ...DEFAULT_AUTO, liveTopFill: false });
    expect(ranked.filter((r) => r.live).map((r) => r.strategyId)).toEqual(['FIVE', 'ONE']);
    expect(ranked.find((r) => r.strategyId === 'COLLAPSED')!.live).toBe(false);
    expect(ranked.find((r) => r.strategyId === 'LOSER')!.live).toBe(false);
  });

  it('blocks LIVE intraday trend entries against the stock daily trend while tagging DAILY_TREND in aggressive PAPER', () => {
    const aggPaper = { ...on, paperAggressive: true, paperRespectFilters: [] };
    // Long against a daily downtrend: blocked in LIVE, tagged DAILY_TREND in aggressive PAPER, neutral passes both.
    const liveAgainst = decide(setup({ side: 'BUY', dailyTrend: 'SELL' }), equity, on, liveOk);
    expect(liveAgainst.blockers.join()).toMatch(/against daily downtrend/);
    const paperAgainst = decide(setup({ side: 'BUY', dailyTrend: 'SELL' }), equity, aggPaper, paper);
    expect(paperAgainst.blockers).toEqual([]);
    expect(paperAgainst.paperSkipped).toContain('DAILY_TREND');
    expect(decide(setup({ side: 'BUY', dailyTrend: null }), equity, on, liveOk).blockers).toEqual([]);
    expect(decide(setup({ side: 'BUY', dailyTrend: 'BUY' }), equity, on, liveOk).blockers).toEqual([]);
    // Counter-trend strategies are exempt from dailyTrendFilter.
    expect(decide(setup({ side: 'BUY', dailyTrend: 'SELL', primaryStrategyId: 'BB_RSI_REVERSION' }), equity, on, liveOk).blockers).toEqual([]);
    expect(rankEligible(['DAILY_TREND'], DEFAULT_AUTO)).toBe(false);
    expect(rankEligible(['DAILY_TREND'], { ...DEFAULT_AUTO, dailyTrendFilter: false })).toBe(true);
    expect(filterStudy([]).map((r) => r.filter)).toContain('DAILY_TREND');
  });

  it('defaults intraday exits to the calibrated R trail (1.0R / 0.4R), stall exit off, breakout retest, relativeStrength off, and 0.85% LIVE stop floor', () => {
    expect(DEFAULT_AUTO).toMatchObject({ exitMode: 'TRAIL_R', trailStartR: 1.0, trailGapR: 0.4, runnerTargetR: 0, minStopDailyAtr: 0.12, minStopPct: 0.85, relativeStrength: false, slotFilter: true, onePerSymbolDay: true, liveEvidenceSizing: false, entryLocationFilter: true, dailyTrendFilter: true, minRelStrengthPct: 0.5, offWindowQuality: true, blockMiddayChop: false, stallExit: false, stallBars: 6, stallMinR: 0.3, retestEntry: true, retestAtr: 0.2, retestBreakoutsOnly: true });
    expect(AutoConfigSchema.parse({ ...DEFAULT_AUTO, exitMode: undefined }).exitMode).toBe('TRAIL_R');
  });

  it('learns losing half-hours: LIVE pauses there, aggressive PAPER keeps trading them tagged WEAK_SLOT', () => {
    const rows = slotStudy([
      ...Array.from({ length: 24 }, (_, i) => ({ rMultiple: i % 3 === 0 ? 1 : -1, minutesIst: 640 })), // 10:40: −0.33R, PF 0.5
      ...Array.from({ length: 24 }, (_, i) => ({ rMultiple: i % 2 === 0 ? 1.2 : -1, minutesIst: 575 })), // 09:35: +0.10R
      ...Array.from({ length: 5 }, () => ({ rMultiple: -1, minutesIst: 720 })), // too few trades to judge
    ]);
    expect(rows.map((r) => r.label)).toEqual(['09:30–10:00', '10:30–11:00', '12:00–12:30']);
    expect(rows.filter((r) => r.weak).map((r) => r.slot)).toEqual([630]);
    const weakSlot = (m: number) => rows.find((r) => r.weak && r.slot === slotOf(m)) ?? null;
    const live = (minutesIst: number) => ({ ...liveOk, session: 'MORNING' as const, entriesBySession: { MORNING: 0, AFTERNOON: 0 }, minutesIst, weakSlot });
    expect(decide(setup({ quality: 85 }), equity, on, live(645)).blockers.join()).toMatch(/10:30–11:00 IST entries lost -0\.33R/);
    expect(decide(setup({ quality: 85 }), equity, on, live(585)).blockers).toEqual([]);
    expect(decide(setup({ quality: 85 }), equity, { ...on, slotFilter: false }, live(645)).blockers).toEqual([]);
    const aggPaper = { ...on, paperAggressive: true, paperRespectFilters: [] };
    const tagged = decide(setup({ quality: 85 }), equity, aggPaper, { ...paper, minutesIst: 645, weakSlot });
    expect(tagged.blockers).toEqual([]);
    expect(tagged.paperSkipped).toContain('WEAK_SLOT');
    expect(rankEligible(['WEAK_SLOT'], DEFAULT_AUTO)).toBe(false);
  });

  it('takes one LIVE entry per stock a day; aggressive PAPER re-enters tagged REENTRY', () => {
    const tradedToday = (symbol: string) => symbol === 'X';
    const live = { ...liveOk, session: 'MORNING' as const, entriesBySession: { MORNING: 0, AFTERNOON: 0 }, tradedToday };
    expect(decide(setup({ quality: 85 }), equity, { ...on, secondEntryClaude: false }, live).blockers.join()).toMatch(/X already traded today/);
    expect(decide(setup({ quality: 85 }), { ...equity, symbol: 'Y' }, on, live).blockers).toEqual([]);
    expect(decide(setup({ quality: 85 }), equity, { ...on, onePerSymbolDay: false }, live).blockers).toEqual([]);
    const tagged = decide(setup({ quality: 85 }), equity, { ...on, paperAggressive: true, paperRespectFilters: [] }, { ...paper, tradedToday });
    expect(tagged.blockers).toEqual([]);
    expect(tagged.paperSkipped).toContain('REENTRY');
  });

  it('lets a strong setup trade a stock a second time today, only on Claude CONFIRM, and never a third (secondEntryClaude)', () => {
    expect(DEFAULT_AUTO.secondEntryClaude).toBe(true);
    const cfg = { ...on, secondEntryClaude: true, againstNiftyMinQuality: 75 };
    const live = (n: number) => ({ ...liveOk, tradedToday: () => n > 0, tradesToday: () => n });
    expect(decide(setup({ quality: 80 }), equity, cfg, live(0))).not.toHaveProperty('confirmFor');
    expect(decide(setup({ quality: 80 }), equity, cfg, live(1))).toMatchObject({ blockers: [], needsClaudeConfirm: true, confirmFor: ['SECOND_ENTRY'] });
    expect(decide(setup({ quality: 74 }), equity, cfg, live(1)).blockers.join()).toMatch(/X already traded today — a second entry needs quality 75/);
    expect(decide(setup({ quality: 80, conflicting: ['ORB'] }), equity, cfg, live(1)).blockers.join()).toMatch(/already traded today/);
    expect(decide(setup({ quality: 80 }), equity, cfg, live(2)).blockers.join()).toMatch(/already traded today — at most two entries/);
    expect(decide(setup({ quality: 80 }), equity, { ...cfg, secondEntryClaude: false }, live(1)).blockers.join()).toMatch(/one LIVE entry per stock per day/);
    // The wait after a losing trade still holds.
    expect(decide(setup({ quality: 80 }), equity, cfg, { ...live(1), reentryWaitSec: () => 600 }).blockers.join()).toMatch(/re-entry cooldown/);
  });

  it('sizes LIVE by evidence: a quarter under 10 ranked trades, half under 30, full from 30', () => {
    expect([1, 9, 10, 29, 30, 120].map(evidenceSizeMultiplier)).toEqual([0.25, 0.25, 0.5, 0.5, 1, 1]);
  });

  it('a 2-trade perfect record does not outrank deep profitable ones on win rate and drawdown it has not been tested on', () => {
    // Real LIVE-eligible records on 10 Dec 2026. Before, EMA_CROSS_9_21 ranked #1 on 2 wins: PF 3, 100% win rate, no drawdown.
    const ranked = paperLiveRanking(new Map([
      ['EMA_CROSS_9_21', { trades: 2, expectancyR: 0.72, profitFactor: 2.44, winRatePct: 100, maxDrawdownR: 0, worstR: 0.47, stdR: 0.348, recentExpectancyR: 0.72 }],
      ['SUPERTREND_MOMENTUM', { trades: 12, expectancyR: 0.238, profitFactor: 1.5, winRatePct: 58.3, maxDrawdownR: 2.23, worstR: -1.25, stdR: 1.183, recentExpectancyR: 0.022, targetHitRatePct: 25 }],
      ['INSIDE_BAR_15M', { trades: 19, expectancyR: 0.121, profitFactor: 1.3, winRatePct: 68.4, maxDrawdownR: 2.28, worstR: -1.31, stdR: 0.938, recentExpectancyR: 0.061, targetHitRatePct: 10.5 }],
    ]), { ...DEFAULT_AUTO, claudeMode: 'LIVE' }, BACKTEST_RESULTS);
    expect(ranked.map((r) => r.strategyId)).toEqual(['SUPERTREND_MOMENTUM', 'INSIDE_BAR_15M', 'EMA_CROSS_9_21']);
    // Backtest and own trades together are enough for each to keep a place.
    expect(ranked.filter((r) => r.live)).toHaveLength(3);
  });
});

describe('swing entry confirmation (professional swing practice)', () => {
  const cfg = { swingConfirmation: true };
  const swing = (over: Partial<Parameters<typeof swingConfirmationBlocker>[0]>) => swingConfirmationBlocker({
    style: 'SWING', side: 'BUY', entry: 101, barCloseEntry: 100, signalEntry: 100.5, atr: 2, primaryStrategyId: 'EMA_TREND_SWING', ...over,
  }, cfg);

  it('a pullback/pattern setup must trade through the signal bar and not run more than 0.5 ATR past it', () => {
    expect(swing({ entry: 100.4 })).toMatch(/not confirmed/);
    expect(swing({ entry: 101 })).toBeNull();
    expect(swing({ entry: 102 })).toMatch(/0\.75 ATR past the signal bar/);
  });

  it('a breakout must hold its pivot and not be more than 1 ATR past it', () => {
    const b = (entry: number) => swing({ primaryStrategyId: 'DONCHIAN_BREAKOUT', signalEntry: 100, entry });
    expect(b(99)).toMatch(/back below the breakout pivot/);
    expect(b(100)).toBeNull();
    expect(b(101.9)).toBeNull();
    expect(b(102.5)).toMatch(/past the breakout pivot/);
  });

  it('a mean-reversion buy is not chased once the dip has bounced', () => {
    expect(swing({ primaryStrategyId: 'RSI_MEAN_REVERSION', entry: 100.4 })).toBeNull();
    expect(swing({ primaryStrategyId: 'RSI_MEAN_REVERSION', entry: 101 })).toMatch(/dip has bounced/);
  });

  it('intraday setups and the switch off are untouched', () => {
    expect(swing({ style: 'INTRADAY', entry: 90 })).toBeNull();
    expect(swingConfirmationBlocker({ style: 'SWING', side: 'BUY', entry: 90, barCloseEntry: 100, signalEntry: 100.5, atr: 2, primaryStrategyId: 'EMA_TREND_SWING' }, { swingConfirmation: false })).toBeNull();
    expect(DEFAULT_AUTO).toMatchObject({ swingConfirmation: true, swingTrailAtr: 3 });
  });
});

describe('market-aware counter-trend fades', () => {
  it('FAILED_BREAKOUT_TRAP no longer fades against the NIFTY when marketFilter is on; other fades stay exempt', () => {
    const cfg = { ...on, marketFilter: true, tradeSide: 'BOTH' as const };
    const fade = (id: string, marketSide: 'BUY' | 'SELL') =>
      decide(setup({ primaryStrategyId: id, side: 'SELL', bias: downBias, marketSide, relStrengthPct: -1 }), equity, cfg, paper).blockers.join();
    // Shorting a failed upside break while the NIFTY rises: refused.
    expect(fade('FAILED_BREAKOUT_TRAP', 'BUY')).toMatch(/NIFTY is rising/);
    expect(fade('FAILED_BREAKOUT_TRAP', 'SELL')).not.toMatch(/NIFTY/);
    // A plain band fade keeps its counter-trend exemption.
    expect(fade('BB_RSI_REVERSION', 'BUY')).not.toMatch(/NIFTY/);
  });
});

describe('LiveAnalyzer closed-bar caching equivalence', () => {
  it('gives the NIFTY direction as it is now, not as it was when the setup was analysed (marketSideNow)', () => {
    const base = intraday('2026-01-05', 3, { seed: 3, start: 1000, drift: 0, vol: 0.0001, volume: 25_000 });
    // The last session rises for 30 bars, then falls hard.
    const from = base.length - 75;
    const bars = base.map((c, i) => {
      const n = i - from;
      if (n < 0) return c;
      const px = n < 30 ? 1000 + n * 2 : 1060 - (n - 30) * 6;
      return { ...c, open: px, high: px + 1, low: px - 1, close: px };
    });
    const clk = new FixedClock(new Date(closeOf(bars[from + 29]!, '5m') + 2_000));
    const analyzer = new LiveAnalyzer(clk, { intraday: () => [], partial: () => null, daily: () => [], ltp: () => null, market: () => bars } as never);
    expect(analyzer.marketSideNow(DEFAULT_AUTO)).toBe('BUY');
    clk.advance(35 * 5 * 60_000);
    expect(analyzer.marketSideNow(DEFAULT_AUTO)).toBe('SELL');
    const blind = new LiveAnalyzer(clk, { intraday: () => [], partial: () => null, daily: () => [], ltp: () => null, market: () => [] } as never);
    expect(blind.marketSideNow(DEFAULT_AUTO)).toBeUndefined();
  });

  it('reuses closed-bar votes between 5-min bar closes while still repricing live LTP and matching uncached output', async () => {
    const bars = intraday('2026-01-05', 4, { seed: 3, start: 1000, drift: 0.001, vol: 0.003, volume: 25_000 });
    const closedSlice = bars.slice(0, 180);
    const barEnd = closeOf(closedSlice.at(-1)!, '5m');
    let currentLtp = closedSlice.at(-1)!.close;
    const clk = new FixedClock(new Date(barEnd + 2_000));
    const src = {
      intraday: () => closedSlice,
      partial: () => null,
      daily: () => [],
      ltp: () => currentLtp,
      market: () => closedSlice,
    };
    const cached = new LiveAnalyzer(clk, src);
    const cfg = { ...on, closedBarEntries: true, tradeSide: 'BOTH' as const };
    const first = cached.analyze([equity], {}, undefined, cfg, paper)[0]!;

    // Advance 4 seconds inside the same 5-minute bar and move live LTP:
    // cached analyzer must still reprice LTP & match a brand-new cold analyzer byte-for-byte on votes/setups.
    clk.advance(4_000);
    currentLtp = Number((currentLtp * 1.003).toFixed(2));
    const second = cached.analyze([equity], {}, undefined, cfg, paper)[0]!;
    const cold = new LiveAnalyzer(clk, src).analyze([equity], {}, undefined, cfg, paper)[0]!;
    const asyncOut = (await cached.analyzeAsync([equity], {}, undefined, cfg, paper, 1))[0]!;

    expect(second.votes).toBe(first.votes); // exact same cached vote array reused!
    expect(second.ltp).toBe(currentLtp);
    expect(second.setups.map((s) => ({ id: s.primaryStrategyId, entry: s.entry, rr: s.rewardRisk, stretch: s.vwapStretchAtr, blockers: s.blockers })))
      .toEqual(cold.setups.map((s) => ({ id: s.primaryStrategyId, entry: s.entry, rr: s.rewardRisk, stretch: s.vwapStretchAtr, blockers: s.blockers })));
    expect(asyncOut.votes).toBe(first.votes);
    expect(asyncOut.ltp).toBe(currentLtp);

    // Another analyser takes these votes over while its data is the same, and works out its own once it has an option chain.
    const votesOf = (source: typeof src) => {
      const own = new Map<string, ClosedBarCacheEntry>();
      const shared = new Map<string, ClosedBarCacheEntry>();
      const lender = new LiveAnalyzer(clk, src, shared).analyze([equity], {}, undefined, cfg, paper)[0]!.votes;
      const got = new LiveAnalyzer(clk, source, own, shared).analyze([equity], {}, undefined, cfg, paper)[0]!.votes;
      return { lender, got, kept: own.size };
    };
    const same = votesOf(src);
    expect(same.got).toBe(same.lender);
    expect(same.kept).toBe(1);
    const withChain = votesOf({ ...src, options: () => ({ spot: 100, callWall: 110, putWall: 90, callWallOiChange: 0, putWallOiChange: 0, at: 1 }) } as typeof src);
    expect(withChain.got).not.toBe(withChain.lender);

    // Evicting drops the cached entry cleanly.
    cached.evict(equity.instrumentKey);
    expect(cached.results.has(equity.instrumentKey)).toBe(false);
    const afterEvict = cached.analyze([equity], {}, undefined, cfg, paper)[0]!;
    expect(afterEvict.votes).not.toBe(first.votes);
  });

  it('derives authoritative engine and ledger tags for LIVE/PAPER equity and F&O trades', () => {
    expect(ledgerFor('EQ', 'LIVE')).toEqual({ engine: 'equity', ledger: 'equity_live' });
    expect(ledgerFor('EQ', 'PAPER')).toEqual({ engine: 'equity', ledger: 'equity_paper' });
    expect(ledgerFor('FO', 'LIVE')).toEqual({ engine: 'fno', ledger: 'fno_live' });
    expect(ledgerFor('FO', 'PAPER')).toEqual({ engine: 'fno', ledger: 'fno_paper' });
  });

  it('excludes historical tight-stop equity intraday trades from LIVE ranking even without a stored STOP_FLOOR tag', () => {
    const cfg = { ...DEFAULT_AUTO, minStopPct: 0.85, rankLiveEligibleOnly: true };
    // Recorded during a lower-minStopPct session with paperSkipped: [] — still excluded when stopPct < 0.85%.
    expect(rankEligible([], cfg, { style: 'INTRADAY', segment: 'EQ', stopPct: 0.63 })).toBe(false);
    expect(rankEligible([], cfg, { style: 'INTRADAY', segment: 'EQ', stopPct: 0.85 })).toBe(true);
    // F&O and swing are exempt from the cash intraday stop-width floor.
    expect(rankEligible([], cfg, { style: 'INTRADAY', segment: 'FO', stopPct: 0.35 })).toBe(true);
    expect(rankEligible([], cfg, { style: 'SWING', segment: 'EQ', stopPct: 0.50 })).toBe(true);
  });
});

describe('claudeStudy', () => {
  it('groups closed trades by Claude verdict and ignores trades Claude never saw', () => {
    const rows = new Map(claudeStudy([
      { rMultiple: 1.3, netPnl: 500, claudeVerdict: 'REJECT' },
      { rMultiple: -1.0, netPnl: -400, claudeVerdict: 'REJECT' },
      { rMultiple: -1.2, netPnl: -2200, claudeVerdict: 'CAUTION' },
      { rMultiple: 0.8, netPnl: 300, claudeVerdict: 'CONFIRM' },
      { rMultiple: 2.0, netPnl: 900, claudeVerdict: null },
      { rMultiple: -1.0, netPnl: -400 },
    ]).map((r) => [r.verdict, r]));
    expect(rows.get('REJECT')).toEqual({ verdict: 'REJECT', trades: 2, expectancyR: 0.15, winRatePct: 50, sumR: 0.3 });
    expect(rows.get('CAUTION')).toMatchObject({ trades: 1, expectancyR: -1.2, winRatePct: 0 });
    expect(rows.get('CONFIRM')).toMatchObject({ trades: 1, expectancyR: 0.8, winRatePct: 100 });
  });

  it('counts as LIVE-decidable only trades LIVE\'s other filters would take, ranking setting aside', () => {
    const cfg: AutoConfig = { ...DEFAULT_AUTO, marketFilter: true, rankLiveEligibleOnly: false, claudeMode: 'BOTH' };
    const meta = { style: 'INTRADAY', segment: 'EQ' as const, stopPct: 1.0 };
    // Bought against a falling NIFTY: LIVE never sees it, whatever Claude said.
    expect(claudeDecidesInLive(['MARKET', 'CLAUDE_REJECT'], cfg, meta)).toBe(false);
    // Claude's own reject is the verdict being judged, not a reason to drop the trade.
    expect(claudeDecidesInLive(['CLAUDE_REJECT'], cfg, meta)).toBe(true);
    // A filter LIVE does not enforce (relativeStrength off) leaves it decidable.
    expect(claudeDecidesInLive(['REL_STRENGTH'], cfg, meta)).toBe(true);
    // A stop under LIVE's floor is not a LIVE trade.
    expect(claudeDecidesInLive([], cfg, { ...meta, stopPct: 0.5 })).toBe(false);
  });

  it('reports empty verdicts with null averages', () => {
    expect(claudeStudy([]).map((r) => [r.verdict, r.trades, r.expectancyR])).toEqual([
      ['CONFIRM', 0, null], ['CAUTION', 0, null], ['REJECT', 0, null],
    ]);
  });
});

describe('order prices sit on the price step of the stock', () => {
  it('ASTRAMICRO, 24 Dec 2026: Upstox refused ₹1,826.45 on a ₹0.10 step', () => {
    expect(levelsOnTick('BUY', { entry: 182644, stopLoss: 180842, target: 186810 }, 10))
      .toEqual({ entry: 182640, stopLoss: 180840, target: 186810 });
    expect(levelsOnTick('BUY', { entry: 183909, stopLoss: 181609, target: 188616 }, 10))
      .toEqual({ entry: 183910, stopLoss: 181600, target: 188610 });
  });
  it('rounds the stop away from the entry and the target toward it, for a SELL too', () => {
    expect(levelsOnTick('SELL', { entry: 110200, stopLoss: 111201, target: 108351 }, 10))
      .toEqual({ entry: 110200, stopLoss: 111210, target: 108360 });
  });
  it("uses the master's step, else the NSE price band", () => {
    expect(equityTickPaise(10, 90_000)).toBe(10);
    expect([14_630, 80_000, 182_644, 600_000].map((p) => equityTickPaise(undefined, p))).toEqual([1, 5, 10, 50]);
  });
});

describe('retestLevel keeps the stop floor', () => {
  it('moves a retest back toward the entry instead of shrinking the stop', () => {
    // Entry 100.00, stop 99.00 (1%): a 99.50 retest would leave 0.50%.
    const buy = retestLevel('BUY', 9950, 10000, 9900, 0.85);
    expect(((buy - 9900) / buy) * 100).toBeGreaterThanOrEqual(0.85);
    expect(buy).toBeLessThanOrEqual(10000);
    const sell = retestLevel('SELL', 10050, 10000, 10100, 0.85);
    expect(((10100 - sell) / sell) * 100).toBeGreaterThanOrEqual(0.85);
    expect(sell).toBeGreaterThanOrEqual(10000);
  });
  it('leaves a level with room alone and never goes past the entry', () => {
    expect(retestLevel('BUY', 9950, 10000, 9800, 0.85)).toBe(9950);
    expect(retestLevel('BUY', 9950, 10000, 9950, 0.85)).toBe(10000);
    expect(retestLevel('SELL', 10050, 10000, 10050, 0.85)).toBe(10000);
  });
});

describe('claudeStops: a CAUTION from Claude is no trade', () => {
  const on = { claudeCautionBlocks: true }, off = { claudeCautionBlocks: false };
  it('is on by default and stops CAUTION and REJECT, never CONFIRM, where the answer binds', () => {
    expect(DEFAULT_AUTO.claudeCautionBlocks).toBe(true);
    expect((['CONFIRM', 'CAUTION', 'REJECT'] as const).map((v) => claudeStops(v, true, false, on))).toEqual([false, true, true]);
  });
  it('switched off, CAUTION trades at half size again unless the setup needs a CONFIRM', () => {
    expect(claudeStops('CAUTION', true, false, off)).toBe(false);
    expect(claudeStops('CAUTION', false, true, off)).toBe(true);
    expect(claudeStops('REJECT', true, false, off)).toBe(true);
  });
  it('only records where Claude is not enforced', () => {
    expect((['CAUTION', 'REJECT'] as const).map((v) => claudeStops(v, false, false, on))).toEqual([false, false]);
  });
});

describe('claudeRules: `claudeMode` decides for each ledger', () => {
  const at = (claudeMode: 'OFF' | 'PAPER' | 'LIVE' | 'BOTH', paperMirrorLive: boolean, claudeEnforcePaper = false) =>
    claudeRules({ claudeMode, paperMirrorLive, claudeEnforcePaper }, 'PAPER');
  it('does not ask for PAPER in mode LIVE, also under LIVE rules (owner, 28 Dec 2026); in BOTH it binds as in LIVE', () => {
    expect(at('LIVE', true)).toEqual({ ask: false, enforced: false });
    expect(at('BOTH', true)).toEqual({ ask: true, enforced: true });
  });
  it('leaves PAPER to its own settings without the mirror, and LIVE as it was', () => {
    expect(at('LIVE', false)).toEqual({ ask: false, enforced: false });
    expect(at('BOTH', false)).toEqual({ ask: true, enforced: false });
    expect(at('OFF', true).ask).toBe(false);
    expect(claudeRules({ claudeMode: 'PAPER', paperMirrorLive: true, claudeEnforcePaper: true }, 'LIVE').ask).toBe(false);
    expect(claudeRules({ claudeMode: 'LIVE', paperMirrorLive: true, claudeEnforcePaper: false }, 'LIVE')).toEqual({ ask: true, enforced: true });
  });
});

describe('compareEntries: the LIVE top list gets the next order first', () => {
  const s = (name: string, quality: number, confirmFor?: ('UNRANKED' | 'FLAT_NIFTY' | 'AGAINST_NIFTY' | 'SECOND_ENTRY')[]) =>
    ({ name, quality, ...(confirmFor ? { confirmFor, needsClaudeConfirm: true } : {}) });
  const order = (list: ReturnType<typeof s>[], score: Record<string, number> = {}) =>
    [...list].sort((x, y) => compareEntries(x, y, score[x.name] ?? 0, score[y.name] ?? 0)).map((x) => x.name);

  it('puts a top-list setup that needs Claude for the NIFTY or as a second trade before a stronger outside strategy', () => {
    for (const why of ['FLAT_NIFTY', 'AGAINST_NIFTY', 'SECOND_ENTRY'] as const) {
      expect(order([s('outside', 95, ['UNRANKED']), s('top', 76, [why])], { outside: 120, top: 80 })).toEqual(['top', 'outside']);
    }
  });

  it('counts a strategy outside the list as outside whatever else needs Claude', () => {
    expect(order([s('both', 95, ['UNRANKED', 'FLAT_NIFTY']), s('top', 76, ['FLAT_NIFTY']), s('plain', 71)])).toEqual(['plain', 'top', 'both']);
  });

  it('then takes the better score, then the better quality', () => {
    expect(order([s('a', 90), s('b', 72)], { a: 80, b: 100 })).toEqual(['b', 'a']);
    expect(order([s('a', 72), s('b', 90)])).toEqual(['b', 'a']);
    expect(order([s('a', 72, ['UNRANKED']), s('b', 90, ['UNRANKED'])], { a: 99, b: 85 })).toEqual(['a', 'b']);
  });
});
