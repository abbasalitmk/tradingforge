import { type Clock, SystemClock, type EngineId } from '@tradeforger/core';
import { RateLimiter, type BucketSpec } from '@tradeforger/upstox';

/**
 * Shared SEBI & Upstox Order API ceilings across all 3 LIVE engines combined
 * (Place, Modify, Cancel, Multi-Order, GTT, Exit).
 *
 * Upstox ceiling: 10 req/sec, 500/min, 2,000/30 min (SEBI retail algo limit: 10 OPS).
 * Safe internal throttle: 7 req/sec, 400/min, 1,600/30 min.
 */
export const SAFE_ORDER_LIMITS: BucketSpec = {
  perSecond: 7,
  perMinute: 400,
  per30Min: 1_600,
};

export interface OrderTagMeta {
  readonly tag: string;
  readonly algoName: string;
}

export interface OrderRateSnapshot {
  readonly opsCurrent: number;
  readonly opsThrottle: number;
  readonly opsRegulatoryLimit: number;
  readonly perMinute: number;
  readonly limitPerMinute: number;
  readonly per30Min: number;
  readonly limitPer30Min: number;
  readonly ordersSent: number;
  readonly tradesExecuted: number;
  readonly otr: number;
  readonly perEngineSent: Record<EngineId, number>;
}

/**
 * Single centralized LIVE order token-bucket & SEBI compliance tracker.
 * All LIVE order writes from Equity, F&O, and Commodities flow through this
 * single instance so aggregate throughput NEVER exceeds 7 req/s (< 10 OPS SEBI cap).
 */
export class OrderRateLimiter {
  readonly inner: RateLimiter;
  private readonly spec: BucketSpec;
  private ordersSent = 0;
  private tradesExecuted = 0;
  private readonly perEngineSent: Record<EngineId, number> = {
    equity: 0,
    fno: 0,
    commodities: 0,
  };

  constructor(clock: Clock = SystemClock, spec: BucketSpec = SAFE_ORDER_LIMITS) {
    this.spec = spec;
    this.inner = new RateLimiter(spec, clock, 'order-sebi-shared');
  }

  /** Format compliant strategy tag (<=20 chars) and X-Algo-Name header. */
  static buildTag(engineId: EngineId, strategyId: string): OrderTagMeta {
    const prefix = engineId === 'commodities' ? 'MCX' : engineId === 'fno' ? 'FNO' : 'EQ';
    const cleanStrat = strategyId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 15) || 'MANUAL';
    const tag = `${prefix}_${cleanStrat}`.slice(0, 20);
    const algoName = `TF_${prefix}_${cleanStrat}`.slice(0, 32);
    return { tag, algoName };
  }

  /** Acquire a LIVE order slot in strict FIFO order. */
  async acquire(engineId: EngineId): Promise<void> {
    await this.inner.acquire();
    this.ordersSent += 1;
    this.perEngineSent[engineId] += 1;
  }

  /** Record a completed fill to track live Order-to-Trade Ratio (OTR). */
  recordTradeFill(): void {
    this.tradesExecuted += 1;
  }

  onRateLimited(backoffMs: number): void {
    this.inner.cooldown(backoffMs);
  }

  delayMs(): number {
    return this.inner.delayMs();
  }

  snapshot(): OrderRateSnapshot {
    const s = this.inner.stats();
    const otr = this.tradesExecuted > 0
      ? Math.round((this.ordersSent / this.tradesExecuted) * 100) / 100
      : this.ordersSent;
    return {
      opsCurrent: s.lastSecond,
      opsThrottle: this.spec.perSecond,
      opsRegulatoryLimit: 10,
      perMinute: s.lastMinute,
      limitPerMinute: this.spec.perMinute,
      per30Min: s.last30Min,
      limitPer30Min: this.spec.per30Min,
      ordersSent: this.ordersSent,
      tradesExecuted: this.tradesExecuted,
      otr,
      perEngineSent: { ...this.perEngineSent },
    };
  }
}
