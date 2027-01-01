import { SESSION, istDateKey, type Clock } from '@tradeforger/core';
import type { UpstoxClient } from '@tradeforger/upstox';
import type { EquityInstrument } from '@tradeforger/fno';
import {
  prefilter, screen, getStrategy, turnoverCr, type QuoteLite, type ScanCandidate, type ScanFilters, type ScanResult, type Params,
} from '@tradeforger/strategy';
import { runBacktest, computeMetrics, defaultBacktestFor } from '@tradeforger/backtest';
import { backfill } from '@tradeforger/data';
import type { Candle } from '@tradeforger/core';

/**
 * The lead strategy's record on THIS stock over recent history — "backtest the
 * stock before trading it". Shown with its sample size: a 4-trade record is an
 * anecdote and the dashboard says so.
 */
export interface SymbolEdge {
  readonly strategyId: string;
  readonly days: number;
  readonly trades: number;
  readonly winRate: number;
  readonly expectancyR: number;
  readonly profitFactor: number;
}
import { mergeCandles } from './live.ts';

export interface ScanJob {
  readonly id: string;
  status: 'RUNNING' | 'DONE' | 'FAILED';
  readonly filters: ScanFilters;
  readonly startedAt: number;
  finishedAt: number | null;
  stage: 'QUOTES' | 'CANDLES' | 'ANALYSIS' | 'DONE';
  done: number;
  total: number;
  universe: number;
  prefiltered: number;
  results: Array<ScanResult & { edge: SymbolEdge | null }>;
  error: string | null;
}

const DAY = 86_400_000;

/**
 * Two-stage full-market scan (docs/00-PLAN.md §5.4).
 *
 *  1. Coarse — every NSE EQ-series stock through batch quotes, 500 per call:
 *     price band, volume, turnover, change. Cheap, whole-market.
 *  2. Fine — candles for the survivors (prior sessions + today 5-min, and a
 *     year of dailies), then every catalog strategy through the hybrid
 *     ensemble, ranked by setup quality.
 *
 * Read-only: a scan never places an order. Runs as a background job so the
 * trading loop never waits on it.
 */
export class MarketScanner {
  private readonly client: UpstoxClient;
  private readonly clock: Clock;
  private readonly equities: () => readonly EquityInstrument[];
  private readonly params: () => Readonly<Record<string, Params>>;
  private readonly cachedIntraday: ((key: string) => readonly Candle[] | undefined) | undefined;
  private readonly cachedDaily: ((key: string) => readonly Candle[] | undefined) | undefined;
  current: ScanJob | null = null;
  private seq = 0;

  constructor(opts: {
    client: UpstoxClient; clock: Clock;
    equities: () => readonly EquityInstrument[];
    params: () => Readonly<Record<string, Params>>;
    cachedIntraday?: (key: string) => readonly Candle[] | undefined;
    cachedDaily?: (key: string) => readonly Candle[] | undefined;
  }) {
    this.client = opts.client;
    this.clock = opts.clock;
    this.equities = opts.equities;
    this.params = opts.params;
    this.cachedIntraday = opts.cachedIntraday;
    this.cachedDaily = opts.cachedDaily;
  }

  start(filters: ScanFilters): { ok: true; job: ScanJob } | { ok: false; error: string } {
    if (this.current?.status === 'RUNNING') return { ok: false, error: 'a scan is already running' };
    const universe = this.equities();
    if (universe.length === 0) return { ok: false, error: 'equity master not loaded' };
    this.seq += 1;
    const job: ScanJob = {
      id: `scan-${this.clock.ms()}-${this.seq}`, status: 'RUNNING', filters, startedAt: this.clock.ms(),
      finishedAt: null, stage: 'QUOTES', done: 0, total: Math.ceil(universe.length / 500),
      universe: universe.length, prefiltered: 0, results: [], error: null,
    };
    this.current = job;
    void this.run(job, universe).catch((e) => {
      job.status = 'FAILED';
      job.error = e instanceof Error ? e.message : String(e);
      job.finishedAt = this.clock.ms();
    });
    return { ok: true, job };
  }

  private async run(job: ScanJob, universe: readonly EquityInstrument[]): Promise<void> {
    const byKey = new Map(universe.map((e) => [e.instrumentKey, e]));
    const quotes: QuoteLite[] = [];
    for (let i = 0; i < universe.length; i += 500) {
      const keys = universe.slice(i, i + 500).map((e) => e.instrumentKey);
      const r = await this.client.quotes(keys);
      if (!r.ok) throw new Error(`quotes: ${r.error.message}`);
      for (const q of r.value) {
        const eq = byKey.get(q.instrument_token);
        if (!eq || !(q.last_price > 0)) continue;
        quotes.push({
          instrumentKey: q.instrument_token, symbol: eq.symbol, name: eq.name, ltp: q.last_price,
          open: q.ohlc?.open ?? q.last_price, high: q.ohlc?.high ?? q.last_price, low: q.ohlc?.low ?? q.last_price,
          // The quote's ohlc.close is the LTP intraday; net_change is vs the previous close.
          prevClose: q.last_price - (q.net_change ?? 0),
          volume: q.volume ?? 0,
          bid: q.depth?.buy?.[0]?.price ?? 0,
          ask: q.depth?.sell?.[0]?.price ?? 0,
          ...(q.upper_circuit_limit ? { upperCircuit: q.upper_circuit_limit } : {}),
          ...(q.lower_circuit_limit ? { lowerCircuit: q.lower_circuit_limit } : {}),
        });
      }
      job.done += 1;
    }

    const limit = job.filters.limit ?? 25;
    const shortlist = prefilter(quotes, job.filters, Math.min(80, Math.max(20, limit * 3)));
    job.prefiltered = shortlist.length;
    job.stage = 'CANDLES';
    job.done = 0;
    job.total = shortlist.length;

    const today = istDateKey(this.clock.now());
    const weekAgo = istDateKey(new Date(this.clock.ms() - 8 * DAY));
    const yesterday = istDateKey(new Date(this.clock.ms() - DAY));
    const yearAgo = istDateKey(new Date(this.clock.ms() - 400 * DAY));
    const wantIntraday = job.filters.style !== 'SWING';
    const wantDaily = job.filters.style !== 'INTRADAY';

    const candidates: ScanCandidate[] = [];
    for (const q of shortlist) {
      const warm5m = wantIntraday ? this.cachedIntraday?.(q.instrumentKey) : undefined;
      const warm1d = wantDaily ? this.cachedDaily?.(q.instrumentKey) : undefined;
      const useWarm5m = warm5m !== undefined && warm5m.length >= 60;
      const useWarm1d = warm1d !== undefined && warm1d.length >= 60;
      const [hist, intra, daily] = await Promise.all([
        wantIntraday && !useWarm5m ? this.client.historicalCandles(q.instrumentKey, 'minutes', 5, yesterday, weekAgo) : null,
        wantIntraday && !useWarm5m ? this.client.intradayCandles(q.instrumentKey, 'minutes', 5) : null,
        wantDaily && !useWarm1d ? this.client.historicalCandles(q.instrumentKey, 'days', 1, today, yearAgo) : null,
      ]);
      candidates.push({
        ...q,
        intraday: useWarm5m ? warm5m : mergeCandles(hist?.ok ? hist.value : [], intra?.ok ? intra.value : []),
        daily: useWarm1d ? warm1d : (daily?.ok ? daily.value : []),
      });
      job.done += 1;
    }

    job.stage = 'ANALYSIS';
    const screened = screen(candidates, job.filters, this.clock, { params: this.params(), ...(job.filters.strategies?.length ? { strategies: job.filters.strategies } : {}) });

    // Per-stock edge for the survivors: 30 sessions of 5-min bars for intraday
    // leads (one extra request each), the year of dailies already in hand for swing.
    const monthAgo = istDateKey(new Date(this.clock.ms() - 45 * DAY));
    const params = this.params();
    job.results = [];
    for (const r of screened) {
      const def = getStrategy(r.setup.primaryStrategyId);
      let edge: SymbolEdge | null = null;
      if (def) {
        let bars: readonly Candle[] = candidates.find((c) => c.instrumentKey === r.setup.instrumentKey)?.daily ?? [];
        if (def.timeframe !== '1d') {
          // Upstox caps 5-min history at 30 days per request; backfill chunks it.
          const h = await backfill(this.client, r.setup.instrumentKey, 'minutes', 5, monthAgo, yesterday);
          bars = h.ok ? h.value : [];
        }
        if (bars.length > 0) {
          const trades = runBacktest(def, params[def.id], { symbol: r.setup.symbol, instrumentKey: r.setup.instrumentKey, candles: bars });
          const m = computeMetrics(trades, defaultBacktestFor(def).capital);
          edge = {
            strategyId: def.id,
            days: Math.round((bars[bars.length - 1]!.ts - bars[0]!.ts) / DAY),
            trades: m.trades, winRate: m.winRate, expectancyR: m.expectancyR, profitFactor: m.profitFactor,
          };
        }
      }
      job.results.push({ ...r, edge });
    }
    job.stage = 'DONE';
    job.status = 'DONE';
    job.finishedAt = this.clock.ms();
  }
}

/** The first look at the market: 09:00, when the exchange's pre-open session starts. */
export const FINDER_FROM = SESSION.OPEN - 15;
/** Most stocks taken before 09:15: their candles must be in without using up the budget the open needs. */
export const PREOPEN_PICKS = 220;
/** Turnover a stock needs in the pre-open session to be worth loading early, ₹ crore. */
export const PREOPEN_MIN_TURNOVER_CR = 0.25;

/**
 * The scan list after one look at the market. In session: the ranked stocks, those already followed first. A followed stock
 * that no longer ranks stays until 09:30, and after that until it has failed `SCAN_MISSES` looks in a row: on 1 Jan 2027
 * the look at 09:15:17 dropped 88 of 93 stocks because nobody had traded ₹4.5 crore in 17 seconds. Before 09:15 the
 * auction's few trades cannot say who will not trade, so stocks are only added. `misses` is kept between looks.
 */
export function nextPicks<T extends { readonly instrumentKey: string }>(
  ranked: readonly T[], followed: ReadonlySet<string>, size: number, minutesIst: number, misses: Map<string, number> = new Map(),
): { picks: T[]; drop: string[] } {
  const preOpen = minutesIst < SESSION.OPEN;
  const stay = ranked.filter((q) => followed.has(q.instrumentKey)).slice(0, size);
  const ranks = new Set(stay.map((q) => q.instrumentKey));
  const missing = preOpen ? [] : [...followed].filter((k) => !ranks.has(k));
  for (const k of [...misses.keys()]) if (!followed.has(k) || ranks.has(k)) misses.delete(k);
  for (const k of missing) misses.set(k, (misses.get(k) ?? 0) + 1);
  const wait = minutesIst < SCAN_KEEP_UNTIL ? missing : missing.filter((k) => misses.get(k)! < SCAN_MISSES);
  const kept = new Set(wait.slice(0, Math.max(0, size - stay.length)));
  const room = Math.max(0, preOpen ? Math.min(size, PREOPEN_PICKS) - followed.size : size - stay.length - kept.size);
  const picks = [...stay, ...ranked.filter((q) => !followed.has(q.instrumentKey)).slice(0, room)];
  const drop = missing.filter((k) => !kept.has(k));
  for (const k of drop) misses.delete(k);
  return { picks, drop };
}

/** Until 09:30 no followed stock leaves the list; after that only after this many looks in a row without a place. */
export const SCAN_KEEP_UNTIL = SESSION.OPEN + 15;
export const SCAN_MISSES = 3;
/** From 10:00 a stock's usual turnover is enough to trade it; before that it must have traded enough today. */
export const USUAL_TURNOVER_FROM = 600;
/** Days of turnover kept for a stock's usual figure. */
const USUAL_DAYS = 5;

/** Turnover of past days, ₹ crore by instrument key: written once after each session. */
export type TurnoverDays = Readonly<Record<string, Readonly<Record<string, number>>>>;

/** Add one day's turnover and keep the latest days; stocks under ₹5 crore are left out. */
export function addTurnoverDay(days: TurnoverDays, day: string, quotes: readonly QuoteLite[]): TurnoverDays {
  const row = Object.fromEntries(quotes.map((q) => [q.instrumentKey, Math.round(turnoverCr(q) * 10) / 10] as const).filter(([, cr]) => cr >= 5));
  const all = { ...days, [day]: row };
  return Object.fromEntries(Object.keys(all).sort().slice(-USUAL_DAYS).map((d) => [d, all[d]!]));
}

/** Average turnover of each stock over the days kept before `today`; a day it is missing from counts as 0. */
export function usualTurnover(days: TurnoverDays, today: string): Map<string, number> {
  const past = Object.entries(days).filter(([d]) => d < today);
  const sum = new Map<string, number>();
  for (const [, row] of past) for (const [k, cr] of Object.entries(row)) sum.set(k, (sum.get(k) ?? 0) + cr / past.length);
  return sum;
}

/** A full look at the market: every 5 minutes from 09:00, every minute from 09:15 to 09:30, while the day's movers show themselves, then every 5 minutes. */
export const finderEveryMs = (minutesIst: number): number =>
  (minutesIst >= SESSION.OPEN && minutesIst <= SESSION.OPEN + 15 ? 60_000 : 5 * 60_000);

/** After this long without a new list during the session, the owner is told. */
export const FINDER_LATE_MS = 10 * 60_000;

/** Plain words when the stock finder has fallen behind during its hours, or null. */
export function finderTrouble(o: { on: boolean; now: number; refreshedAt: number | null; windowOpenedAt: number; startedAt: number; error: string | null }): string | null {
  if (!o.on) return null;
  const since = Math.max(o.refreshedAt ?? 0, o.windowOpenedAt, o.startedAt);
  const late = o.now - since;
  if (late < FINDER_LATE_MS) return null;
  return `The stock finder has not updated for ${Math.floor(late / 60_000)} minutes${o.error ? ` (${o.error})` : ''}`;
}
