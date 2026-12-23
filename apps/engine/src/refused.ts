import { istDateKey, type Candle } from '@tradeforger/core';
import type { Sql } from '@tradeforger/db';

/**
 * Entries that passed every rule and were then refused — by Claude, by the
 * consensus AI, by the post-AI R:R re-check at the live price, or by sizing /
 * funds. Each is graded later on real bars: would it have hit its stop or its
 * target? That answers "were the refusals right?" every day, PAPER and LIVE
 * alike, instead of by hand (21–22 Dec 2026 reviews).
 */

export type RefusedReason = 'CLAUDE' | 'AI' | 'RR' | 'OTHER'
  /** Review only: a rule blocked it before Claude; what Claude said about it anyway (`claudeReviewBlocked`). */
  | 'REVIEW_CONFIRM' | 'REVIEW_OTHER';

export const isReview = (r: Pick<RefusedEntry, 'reason'>): boolean => r.reason === 'REVIEW_CONFIRM' || r.reason === 'REVIEW_OTHER';

export interface RefusedEntry {
  readonly id?: number;
  readonly at: number;
  readonly engine: 'equity' | 'fno';
  readonly broker: 'PAPER' | 'UPSTOX';
  readonly symbol: string;
  readonly instrumentKey: string;
  readonly side: 'BUY' | 'SELL';
  readonly strategyId: string;
  /** Levels of the setup (the underlying's prices for F&O). */
  readonly entry: number;
  readonly stop: number;
  readonly target: number;
  readonly reason: RefusedReason;
  readonly detail: string;
  /** Filled once graded: R the entry would have made (gross), and how it ended. */
  outcomeR: number | null;
  outcome: 'TARGET' | 'STOP' | 'EOD' | null;
}

/** Which gate refused the entry, from the decision log's detail text. */
export function refusedReason(outcome: 'REJECTED' | 'AI_BLOCKED', detail: string): RefusedReason {
  if (/R:R [\d.]+ </.test(detail) && /^post-(AI|Claude)/.test(detail)) return 'RR';
  if (/Claude/.test(detail)) return 'CLAUDE';
  if (outcome === 'AI_BLOCKED') return 'AI';
  return 'OTHER';
}

/**
 * Walk the bars after the refusal: the first bar through the stop (stop first
 * when one bar spans both, conservatively) or the target ends it; otherwise
 * the last bar at or before `squareOffMs` closes it. Null while still undecided.
 */
export function gradeRefused(
  r: Pick<RefusedEntry, 'at' | 'side' | 'entry' | 'stop' | 'target'> & { readonly detail?: string },
  bars: readonly Candle[],
  squareOffMs: number,
  now: number,
): { outcomeR: number; outcome: 'TARGET' | 'STOP' | 'EOD' } | null {
  const risk = Math.abs(r.entry - r.stop);
  if (!(risk > 0)) return null;
  const long = r.side === 'BUY';
  // A bar counts once it opened at or after the refusal's own bar.
  const after = bars.filter((b) => b.ts + 5 * 60_000 > r.at && b.ts <= squareOffMs);
  // A Claude pullback order waits for its price: until a bar touches it there is no trade to grade.
  let filled = !r.detail?.startsWith('Claude plan');
  for (const b of after) {
    if (!filled) {
      if (long ? b.low > r.entry : b.high < r.entry) continue;
      filled = true;
      // The bar that fills it may have shown the target before the entry, so only its stop counts.
      if (long ? b.low <= r.stop : b.high >= r.stop) return { outcomeR: -1, outcome: 'STOP' };
      continue;
    }
    if (long ? b.low <= r.stop : b.high >= r.stop) return { outcomeR: -1, outcome: 'STOP' };
    if (long ? b.high >= r.target : b.low <= r.target) return { outcomeR: round2(Math.abs(r.target - r.entry) / risk), outcome: 'TARGET' };
  }
  if (now < squareOffMs || after.length === 0) return null;
  if (!filled) return { outcomeR: 0, outcome: 'EOD' };
  const last = after[after.length - 1]!;
  return { outcomeR: round2(((last.close - r.entry) / risk) * (long ? 1 : -1)), outcome: 'EOD' };
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

export interface RefusedStudyRow {
  readonly reason: RefusedReason;
  readonly refused: number;
  readonly graded: number;
  /** Average R the refused entries would have made: below 0 = the refusals saved money. */
  readonly wouldHaveR: number | null;
  readonly winners: number;
}

/**
 * One row per refused trade: LIVE and PAPER run the same rules, so with LIVE armed
 * each refusal is recorded for both ledgers and would count twice. A graded row is kept over an open one.
 */
export function uniqueRefusals<T extends Pick<RefusedEntry, 'at' | 'engine' | 'symbol' | 'side' | 'strategyId' | 'reason' | 'outcomeR'>>(rows: readonly T[]): T[] {
  const out = new Map<string, T>();
  for (const r of rows) {
    const key = [istDateKey(new Date(r.at)), r.engine, r.symbol, r.side, r.strategyId, isReview(r)].join('|');
    const kept = out.get(key);
    if (!kept || (kept.outcomeR === null && r.outcomeR !== null)) out.set(key, r);
  }
  return [...out.values()];
}

export function refusedStudy(rows: readonly Pick<RefusedEntry, 'reason' | 'outcomeR'>[]): RefusedStudyRow[] {
  const reasons: RefusedReason[] = ['CLAUDE', 'RR', 'AI', 'OTHER', 'REVIEW_CONFIRM', 'REVIEW_OTHER'];
  return reasons.map((reason) => {
    const all = rows.filter((r) => r.reason === reason);
    const graded = all.filter((r) => r.outcomeR !== null);
    const sum = graded.reduce((a, r) => a + r.outcomeR!, 0);
    return {
      reason,
      refused: all.length,
      graded: graded.length,
      wouldHaveR: graded.length ? Math.round((sum / graded.length) * 1000) / 1000 : null,
      winners: graded.filter((r) => r.outcomeR! > 0).length,
    };
  });
}

export class RefusedStore {
  private readonly sql: Sql;
  constructor(sql: Sql) {
    this.sql = sql;
  }

  async add(r: RefusedEntry): Promise<number> {
    const [row] = await this.sql<{ id: number }[]>`
      INSERT INTO refused_entries (at, engine, broker, symbol, instrument_key, side, strategy_id, entry, stop, target, reason, detail)
      VALUES (${new Date(r.at)}, ${r.engine}, ${r.broker}, ${r.symbol}, ${r.instrumentKey}, ${r.side}, ${r.strategyId},
              ${r.entry}, ${r.stop}, ${r.target}, ${r.reason}, ${r.detail.slice(0, 500)})
      RETURNING id`;
    return row!.id;
  }

  async settle(id: number, outcomeR: number, outcome: string): Promise<void> {
    await this.sql`UPDATE refused_entries SET outcome_r = ${outcomeR}, outcome = ${outcome}, settled_at = now() WHERE id = ${id}`;
  }

  /** Refusals since `sinceMs`, oldest first. */
  async since(sinceMs: number): Promise<RefusedEntry[]> {
    const rows = await this.sql<{
      id: number; at: Date; engine: 'equity' | 'fno'; broker: 'PAPER' | 'UPSTOX'; symbol: string; instrument_key: string;
      side: 'BUY' | 'SELL'; strategy_id: string; entry: string; stop: string; target: string; reason: RefusedReason;
      detail: string; outcome_r: string | null; outcome: 'TARGET' | 'STOP' | 'EOD' | null;
    }[]>`SELECT * FROM refused_entries WHERE at >= ${new Date(sinceMs)} ORDER BY at`;
    return rows.map((r) => ({
      id: r.id, at: r.at.getTime(), engine: r.engine, broker: r.broker, symbol: r.symbol, instrumentKey: r.instrument_key,
      side: r.side, strategyId: r.strategy_id, entry: Number(r.entry), stop: Number(r.stop), target: Number(r.target),
      reason: r.reason, detail: r.detail, outcomeR: r.outcome_r === null ? null : Number(r.outcome_r), outcome: r.outcome,
    }));
  }
}
