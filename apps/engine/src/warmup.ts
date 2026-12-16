/**
 * Candle warm-up pacing. Three restarts on 15 Dec each re-fetched ~300 stocks'
 * candles (~1,000 REST calls apiece); the 30-minute REST budget peaked at 167%
 * and the F&O option-chain sweep (which waits below 85%) was deferred ~90 min.
 * Warm-up now leaves that headroom and stops hammering keys that stay empty.
 */

/** Warm-up stops at this share of the 30-minute REST budget; later sweeps finish the rest. */
export const WARM_BUDGET_PCT = 70;
/** A key whose candles came back empty is retried at most this often. */
export const WARM_RETRY_MS = 5 * 60_000;

/**
 * Which missing keys to warm now, in order: `priority` keys (NIFTY, F&O
 * underlyings, open positions) first, then the rest; a key tried within
 * WARM_RETRY_MS is skipped until it is due again.
 */
export function warmQueue(
  missing: readonly string[],
  o: { readonly priority: ReadonlySet<string>; readonly triedAt: ReadonlyMap<string, number>; readonly now: number },
): string[] {
  const due = missing.filter((k) => {
    const at = o.triedAt.get(k);
    return at === undefined || o.now - at >= WARM_RETRY_MS;
  });
  return [...due.filter((k) => o.priority.has(k)), ...due.filter((k) => !o.priority.has(k))];
}
