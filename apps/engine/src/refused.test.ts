import { describe, expect, it } from 'vitest';
import type { Candle } from '@tradeforger/core';
import { gradeRefused, isReview, refusedReason, refusedStudy, uniqueRefusals } from './refused.ts';

const T0 = Date.parse('2026-12-22T04:30:00Z'); // 10:00 IST
const SQ = Date.parse('2026-12-22T09:35:00Z'); // 15:05 IST
const bar = (i: number, o: number, h: number, l: number, c: number): Candle => ({ ts: T0 + i * 300_000, open: o, high: h, low: l, close: c, volume: 1 });

describe('refusedReason', () => {
  it('classifies the gate from the decision log', () => {
    expect(refusedReason('REJECTED', 'post-AI R:R 1.64 < 1.7')).toBe('RR');
    expect(refusedReason('REJECTED', 'post-Claude R:R 1.61 < 1.7')).toBe('RR');
    expect(refusedReason('AI_BLOCKED', 'ORB_SUPERTREND is outside the LIVE top 10: needs Claude CONFIRM, got CAUTION')).toBe('CLAUDE');
    expect(refusedReason('AI_BLOCKED', 'consensus REJECT: 3/5 models')).toBe('AI');
    expect(refusedReason('REJECTED', 'insufficient funds')).toBe('OTHER');
  });
});

describe('review-only verdicts', () => {
  it('are counted apart from real refusals', () => {
    const rows = refusedStudy([
      { reason: 'CLAUDE', outcomeR: -1 }, { reason: 'REVIEW_CONFIRM', outcomeR: 1.5 }, { reason: 'REVIEW_OTHER', outcomeR: null },
    ]);
    expect(rows.find((r) => r.reason === 'CLAUDE')).toMatchObject({ refused: 1, wouldHaveR: -1 });
    expect(rows.find((r) => r.reason === 'REVIEW_CONFIRM')).toMatchObject({ refused: 1, graded: 1, wouldHaveR: 1.5 });
    expect(isReview({ reason: 'REVIEW_OTHER' })).toBe(true);
    expect(isReview({ reason: 'CLAUDE' })).toBe(false);
  });
});

describe('gradeRefused', () => {
  const sell = { at: T0, side: 'SELL' as const, entry: 100, stop: 101, target: 98 };

  it('ends at the target or the stop, whichever the bars reach first', () => {
    expect(gradeRefused(sell, [bar(0, 100, 100.5, 99.5, 99.8), bar(1, 99.8, 99.9, 97.9, 98.2)], SQ, T0 + 3_600_000))
      .toEqual({ outcomeR: 2, outcome: 'TARGET' });
    expect(gradeRefused(sell, [bar(0, 100, 101.2, 99.8, 101)], SQ, T0 + 3_600_000)).toEqual({ outcomeR: -1, outcome: 'STOP' });
  });

  it('counts the stop first when one bar spans both', () => {
    expect(gradeRefused(sell, [bar(0, 100, 101.5, 97.5, 99)], SQ, T0 + 3_600_000)).toEqual({ outcomeR: -1, outcome: 'STOP' });
  });

  it('waits for the square-off before closing an undecided one at the last close', () => {
    const bars = [bar(0, 100, 100.4, 99.6, 99.5)];
    expect(gradeRefused(sell, bars, SQ, T0 + 3_600_000)).toBeNull();
    expect(gradeRefused(sell, bars, SQ, SQ + 60_000)).toEqual({ outcomeR: 0.5, outcome: 'EOD' });
  });

  it('ignores bars that closed before the refusal', () => {
    expect(gradeRefused({ ...sell, at: T0 + 600_000 }, [bar(0, 100, 101.5, 99, 100), bar(2, 100, 100.2, 97.9, 98)], SQ, SQ))
      .toEqual({ outcomeR: 2, outcome: 'TARGET' });
  });
});

describe('refusedStudy', () => {
  it('averages what each gate refused, over graded rows only', () => {
    const rows = new Map(refusedStudy([
      { reason: 'CLAUDE', outcomeR: -1 }, { reason: 'CLAUDE', outcomeR: 0.5 }, { reason: 'CLAUDE', outcomeR: null },
      { reason: 'RR', outcomeR: 0.9 },
    ]).map((r) => [r.reason, r]));
    expect(rows.get('CLAUDE')).toEqual({ reason: 'CLAUDE', refused: 3, graded: 2, wouldHaveR: -0.25, winners: 1 });
    expect(rows.get('RR')).toMatchObject({ refused: 1, wouldHaveR: 0.9, winners: 1 });
    expect(rows.get('AI')).toMatchObject({ refused: 0, wouldHaveR: null });
  });
});

describe('uniqueRefusals', () => {
  const row = { at: T0, engine: 'equity' as const, symbol: 'NATIONALUM', side: 'SELL' as const, strategyId: 'SUPERTREND_MOMENTUM', reason: 'CLAUDE' as const, outcomeR: null };

  it('counts a trade refused in LIVE and PAPER once, keeping the graded row', () => {
    const graded = { ...row, at: T0 + 48_000, outcomeR: -1 };
    expect(uniqueRefusals([row, graded])).toEqual([graded]);
  });

  it('keeps another day, another side and a reviewed setup apart', () => {
    expect(uniqueRefusals([row, { ...row, at: T0 + 86_400_000 }, { ...row, side: 'BUY' as const }, { ...row, reason: 'REVIEW_OTHER' as const }])).toHaveLength(4);
  });
});

describe('a refused Claude pullback plan', () => {
  const plan = { at: T0, side: 'SELL' as const, entry: 101, stop: 102, target: 98, detail: 'Claude plan REJECT: x' };

  it('is no trade while the price never comes back to its entry', () => {
    expect(gradeRefused(plan, [bar(0, 100, 100.5, 99.5, 100), bar(1, 100, 100.2, 97, 97.5)], SQ, SQ)).toEqual({ outcomeR: 0, outcome: 'EOD' });
  });

  it('is graded from the bar that fills it', () => {
    expect(gradeRefused(plan, [bar(0, 100, 101.2, 97, 100), bar(1, 100, 100.2, 97.9, 98)], SQ, SQ)).toEqual({ outcomeR: 3, outcome: 'TARGET' });
  });
});
