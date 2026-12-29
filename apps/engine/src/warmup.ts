import { SESSION, type Candle } from '@tradeforger/core';
/**
 * Candle warm-up pacing. Three restarts on 15 Dec each re-fetched ~300 stocks'
 * candles (~1,000 REST calls apiece); the 30-minute REST budget peaked at 167%
 * and the F&O option-chain sweep (which waits below 85%) was deferred ~90 min.
 * Warm-up now leaves that headroom and stops hammering keys that stay empty.
 */

/**
 * Share of the candle/option-chain bucket used in the last 30 minutes — the only
 * bucket warm-up and the F&O chain sweep spend. Quotes have their own bucket: on
 * 16 Dec the market WebSocket was refused all day, REST quote polling held the
 * old combined figure at 85–93%, and the F&O sweep was deferred all morning
 * while the chain bucket sat nearly empty.
 */
export function heavyBudgetPct(stats: { readonly candle: { readonly last30Min: number } }, per30Min: number): number {
  return Math.round((stats.candle.last30Min / per30Min) * 1000) / 10;
}

/** Warm-up stops at this share of the 30-minute candle/chain budget; later sweeps finish the rest. */
export const WARM_BUDGET_PCT = 70;
/** A key whose candles came back empty is retried at most this often. */
export const WARM_RETRY_MS = 5 * 60_000;

/**
 * Whether a stock's today bars still have to be fetched. Bars built from live
 * ticks do not count: on 23 Dec 2026, after an 11:45 restart, 43 of 275 stocks got
 * their first tick bars before their fetch, passed for loaded, and ran all day
 * without the morning (no opening range, wrong VWAP and day range).
 */
export function needsTodayBars(o: { readonly marketStarted: boolean; readonly bars: number; readonly fetchedDay: string | undefined; readonly today: string }): boolean {
  return o.marketStarted && (o.bars === 0 || o.fetchedDay !== o.today);
}

/** Between fetch attempts in the first 15 minutes, so every stock's opening bar is in before the first entries at 09:25. */
export const WARM_RETRY_OPENING_MS = 60_000;
const inOpening = (minutesIst: number): boolean => minutesIst >= SESSION.OPEN && minutesIst < SESSION.OPEN + 15;
export const warmRetryMs = (minutesIst: number): number => (inOpening(minutesIst) ? WARM_RETRY_OPENING_MS : WARM_RETRY_MS);

/**
 * Whether a fetch of today's bars makes the stock complete. Not before the 09:15 bar has closed: a stock picked at
 * 09:16 would keep a first bar that starts at its first tick (wrong open, gap, opening range and volume) all day.
 * Until 09:30 the 09:15 bar must be in the answer, as Upstox can publish it late; after that a stock may simply not
 * have traded in it.
 */
export function todayFetchComplete(o: { readonly minutesIst: number; readonly bars: readonly Candle[]; readonly sessionOpenMs: number }): boolean {
  if (o.minutesIst < SESSION.OPEN + 5) return false;
  return !inOpening(o.minutesIst) || o.bars.some((b) => b.ts === o.sessionOpenMs);
}

/**
 * Today's bars with a bar the ticks just closed. After a restart or a new
 * subscription the ticks saw only the end of that bar: where a fetched one
 * exists, its fuller range and volume are kept and only the close is newer.
 */
export function withClosedBar(bars: readonly Candle[], closed: Candle): Candle[] {
  const i = bars.findIndex((b) => b.ts === closed.ts);
  if (i < 0) return [...bars, closed];
  const had = bars[i]!;
  const out = [...bars];
  out[i] = {
    ts: had.ts, open: had.open, high: Math.max(had.high, closed.high), low: Math.min(had.low, closed.low),
    close: closed.close, volume: Math.max(had.volume, closed.volume),
  };
  return out;
}

/**
 * Which missing keys to warm now, in order: `priority` keys (NIFTY, F&O
 * underlyings, open positions) first, then the rest; a key tried within
 * `retryMs` (default WARM_RETRY_MS) is skipped until it is due again.
 */
export function warmQueue(
  missing: readonly string[],
  o: { readonly priority: ReadonlySet<string>; readonly triedAt: ReadonlyMap<string, number>; readonly now: number; readonly retryMs?: number },
): string[] {
  const due = missing.filter((k) => {
    const at = o.triedAt.get(k);
    return at === undefined || o.now - at >= (o.retryMs ?? WARM_RETRY_MS);
  });
  return [...due.filter((k) => o.priority.has(k)), ...due.filter((k) => !o.priority.has(k))];
}

const BAR_MS = 5 * 60_000;

/**
 * Until when today's bars saved before a restart may stand in for a fetch, or null
 * when they may not. They must run from 09:15 without a gap up to the last closed
 * bar. The bar forming during the restart lost part of its range and volume, so
 * they serve only until it closes; the fetch goes on meanwhile and replaces them.
 */
export function savedBarsGoodUntil(bars: readonly Candle[], sessionOpenMs: number, now: number): number | null {
  const forming = Math.floor(now / BAR_MS) * BAR_MS;
  if (bars.length === 0 || bars[0]!.ts !== sessionOpenMs) return null;
  for (let i = 1; i < bars.length; i++) if (bars[i]!.ts - bars[i - 1]!.ts !== BAR_MS) return null;
  return bars[bars.length - 1]!.ts === forming - BAR_MS ? forming + BAR_MS : null;
}
