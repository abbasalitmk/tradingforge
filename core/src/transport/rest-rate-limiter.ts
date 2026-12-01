import { type Clock, SystemClock } from '@tradeforger/core';
import { RateLimiter, type BucketSpec } from '@tradeforger/upstox';

/**
 * Safe internal REST ceilings strictly under Upstox's Standard API limits
 * (50 req/sec, 500 req/min, 2,000 req/30 min) so sustained 3-engine polling
 * + historical backfills never trigger HTTP 429 (UDAPI10005).
 */
export const SAFE_REST_LIMITS: BucketSpec = {
  perSecond: 25,
  perMinute: 300,
  per30Min: 1_400,
};

export interface RestBudgetSnapshot {
  readonly used1s: number;
  readonly limit1s: number;
  readonly used1m: number;
  readonly limit1m: number;
  readonly used30m: number;
  readonly limit30m: number;
  readonly remaining30m: number;
  readonly utilizationPct30m: number;
  readonly inCooldown: boolean;
  readonly cooldownUntilMs: number | null;
  readonly total429s: number;
}

/**
 * Shared REST Rate-Limiter across Equity, F&O, Commodities, and the HTTP fallback poller.
 * Wraps `@tradeforger/upstox`'s FIFO sliding-window `RateLimiter` with 30-min budget telemetry
 * and HTTP 429 (`UDAPI10005`) backoff tracking.
 */
export class RestRateLimiter {
  readonly inner: RateLimiter;
  private readonly spec: BucketSpec;
  private readonly clock: Clock;
  private cooldownUntilMs = 0;
  private total429s = 0;

  constructor(clock: Clock = SystemClock, spec: BucketSpec = SAFE_REST_LIMITS) {
    this.clock = clock;
    this.spec = spec;
    this.inner = new RateLimiter(spec, clock, 'rest-shared');
  }

  async acquire(): Promise<void> {
    await this.inner.acquire();
  }

  delayMs(): number {
    return this.inner.delayMs();
  }

  record(): void {
    this.inner.record();
  }

  /** Trigger shared backoff on HTTP 429 (UDAPI10005). */
  onRateLimited(backoffMs: number): void {
    this.total429s += 1;
    const until = this.clock.ms() + Math.max(500, backoffMs);
    if (until > this.cooldownUntilMs) this.cooldownUntilMs = until;
    this.inner.cooldown(backoffMs);
  }

  /** True when the 30-min budget still has enough headroom for non-critical polling. */
  hasPollingHeadroom(reserve = 100): boolean {
    const s = this.inner.stats();
    return s.last30Min + reserve < this.spec.per30Min && this.clock.ms() >= this.cooldownUntilMs;
  }

  snapshot(): RestBudgetSnapshot {
    const s = this.inner.stats();
    const now = this.clock.ms();
    const remaining30m = Math.max(0, this.spec.per30Min - s.last30Min);
    return {
      used1s: s.lastSecond,
      limit1s: this.spec.perSecond,
      used1m: s.lastMinute,
      limit1m: this.spec.perMinute,
      used30m: s.last30Min,
      limit30m: this.spec.per30Min,
      remaining30m,
      utilizationPct30m: Math.round((s.last30Min / this.spec.per30Min) * 1000) / 10,
      inCooldown: now < this.cooldownUntilMs,
      cooldownUntilMs: now < this.cooldownUntilMs ? this.cooldownUntilMs : null,
      total429s: this.total429s,
    };
  }
}
