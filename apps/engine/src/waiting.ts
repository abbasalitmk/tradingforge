import { entrySession, type Clock, type Side } from '@tradeforger/core';
import { STRATEGY_CATALOG } from '@tradeforger/strategy';
import { LiveAnalyzer, type AutoConfig, type CandleSource, type ClosedBarCacheEntry, type Target } from './live.ts';
import type { ManagedPosition } from './trader.ts';

const BAR_MS = 5 * 60_000;
/** A setup must have held this long after its bar closed (`confirmSeconds` counts from there), so the check waits for it. */
const SETTLE_MS = 6_000;

/** An engine order resting for its price that the engine may judge again; not one Claude planned, which has its own terms. */
export const isWaitingRetest = (p: Pick<ManagedPosition, 'state' | 'style' | 'segment' | 'filledQuantity' | 'entryExpiresAt' | 'cancelRequested' | 'strategyId' | 'aiMeta'>): boolean =>
  p.state === 'ENTRY_ACKED' && p.segment === 'EQ' && p.style === 'INTRADAY' && p.filledQuantity === 0 && Boolean(p.entryExpiresAt)
  && !p.cancelRequested && Boolean(p.strategyId) && !p.aiMeta?.claude?.replanned;

/**
 * Judges an order that is waiting for its price again at every closed 5-minute bar: does the strategy that found it
 * still see the setup, and does that setup still pass every rule? Until 1 Jan 2027 an order was only ever cancelled by
 * the clock, so a price falling through a dead setup filled it.
 *
 * It asks the strategy alone on closed bars, as the backtest does; what the account holds has no say here.
 */
export class WaitingOrders {
  private readonly clock: Clock;
  private readonly src: CandleSource;
  private readonly cache: Map<string, ClosedBarCacheEntry>;
  private readonly judged = new Map<string, number>();

  constructor(clock: Clock, src: CandleSource, cache: Map<string, ClosedBarCacheEntry>) {
    this.clock = clock;
    this.src = { ...src, partial: () => null, ltp: (key) => this.closed(key).at(-1)?.close ?? null };
    this.cache = cache;
  }

  private closed(key: string) {
    const now = this.clock.ms();
    return this.src.intraday(key).filter((b) => b.ts + BAR_MS <= now);
  }

  /** Why the order should go, or null: it may stay, or no bar has closed since it was placed or last judged. */
  why(p: Pick<ManagedPosition, 'id' | 'instrumentKey' | 'side' | 'strategyId' | 'openedAt'>, target: Target, cfg: AutoConfig, params: Parameters<LiveAnalyzer['analyze']>[1] = {}): string | null {
    const now = this.clock.ms();
    const barEnd = Math.floor(now / BAR_MS) * BAR_MS;
    if (barEnd <= p.openedAt || now - barEnd < SETTLE_MS || this.judged.get(p.id) === barEnd) return null;
    const last = this.closed(p.instrumentKey).at(-1);
    // The bar that just closed is not in yet: judge when it is. Missing data never cancels an order.
    if (!last || last.ts + BAR_MS !== barEnd) return null;
    if (this.judged.size > 200) this.judged.clear();
    this.judged.set(p.id, barEnd);
    const alone: AutoConfig = { ...cfg, enabled: true, strategies: [], offStrategies: STRATEGY_CATALOG.map((d) => d.id).filter((id) => id !== p.strategyId) };
    const [a] = new LiveAnalyzer(this.clock, this.src, this.cache).analyze([target], params, undefined, alone, {
      mode: 'LIVE', approved: () => true, entriesToday: 0, session: entrySession(this.clock.now()),
    });
    const setup = a?.setups.find((s) => s.style === 'INTRADAY' && s.primaryStrategyId === p.strategyId);
    if (!setup) return 'the strategy no longer sees the setup';
    if (setup.side !== (p.side as Side)) return 'the strategy now points the other way';
    return setup.blockers.length > 0 ? setup.blockers.join('; ') : null;
  }
}
