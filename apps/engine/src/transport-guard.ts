import type { Clock } from '@tradeforger/core';
import type { MarketFeed, PortfolioFeed } from '@tradeforger/feed';

export type TransportMode = 'WS_LIVE' | 'WS_CONNECTING' | 'HTTP_POLLING';

export interface LimiterSnapshot {
  readonly order: { readonly lastSecond: number; readonly lastMinute: number; readonly last30Min: number };
  readonly standard: { readonly lastSecond: number; readonly lastMinute: number; readonly last30Min: number };
  readonly candle: { readonly lastSecond: number; readonly lastMinute: number; readonly last30Min: number };
}

export interface TransportDiagnostics {
  readonly mode: TransportMode;
  readonly wsConnected: boolean;
  readonly portfolioWsConnected: boolean;
  readonly forcedHttp: boolean;
  readonly consecutiveWsDrops: number;
  readonly wsSubscribedKeys: number;
  readonly wsByMode: Record<'ltpc' | 'full' | 'option_greeks', number>;
  readonly pollIntervalMs: number;
  readonly lastTickMs: number | null;
  readonly lastTickAgeMs: number | null;
  readonly httpPollCount: number;
  readonly http429Count: number;
  readonly failoverCount: number;
  readonly recoveryCount: number;
  readonly failoverReason: string | null;
  readonly restBudget: {
    readonly used1s: number;
    readonly limit1s: number;
    readonly used1m: number;
    readonly limit1m: number;
    readonly used30m: number;
    readonly limit30m: number;
    readonly utilizationPct30m: number;
    readonly inCooldown: boolean;
  };
  readonly orderRate: {
    readonly opsCurrent: number;
    readonly opsThrottle: number;
    readonly opsRegulatoryLimit: number;
    readonly perMinute: number;
    readonly limitPerMinute: number;
    readonly per30Min: number;
    readonly limitPer30Min: number;
  };
}

/**
 * Shared Market/Portfolio WebSocket Guard + Automatic Batched HTTP Fallback Tracker.
 *
 * Wraps the single Upstox MarketFeed WS and PortfolioFeed WS shared across
 * Equity and F&O engines:
 *  - Tracks consecutive WS drops & switches cleanly into HTTP_POLLING after 3 drops
 *    or stale ticks during market hours, or manual `Force HTTP`.
 *  - Exponentially backs off REST quote polling on HTTP 429 (UDAPI10005) and
 *    auto-probes WS recovery (60s -> 120s -> 300s).
 *  - Surfaces live SEBI OPS (<10 req/s) & 30-min REST budget (1,400 safe / 2,000 hard)
 *    telemetry for the Global Top Bar.
 */
export class TransportGuard {
  private readonly clock: Clock;
  private forcedHttp = false;
  private consecutiveWsDrops = 0;
  private httpPollCount = 0;
  private http429Count = 0;
  private failoverCount = 0;
  private recoveryCount = 0;
  private failoverReason: string | null = null;
  private pollIntervalMs = 5_000;
  private cooldownUntilMs = 0;
  private lastPollAtMs = 0;
  private recoveryAttempt = 0;
  private nextRecoveryAtMs = 0;
  private inFallback = false;

  private readonly RECOVERY_BACKOFF = [60_000, 120_000, 300_000] as const;

  constructor(clock: Clock) {
    this.clock = clock;
  }

  get isForcedHttp(): boolean {
    return this.forcedHttp;
  }

  get isHttpFallback(): boolean {
    return this.forcedHttp || this.inFallback;
  }

  onWsOpen(): void {
    const wasFallback = this.inFallback;
    this.consecutiveWsDrops = 0;
    this.inFallback = false;
    this.failoverReason = null;
    this.recoveryAttempt = 0;
    this.nextRecoveryAtMs = 0;
    this.pollIntervalMs = 5_000;
    if (wasFallback) this.recoveryCount += 1;
  }

  onWsCloseOrError(reason: string): void {
    this.consecutiveWsDrops += 1;
    if (this.consecutiveWsDrops >= 3 && !this.inFallback) {
      this.enterFallback(`WS disconnected ${this.consecutiveWsDrops}× (${reason})`);
    }
  }

  onStaleMarketFeed(stalenessMs: number): void {
    if (!this.inFallback) {
      this.enterFallback(`Stale WS ticks (${Math.round(stalenessMs / 1000)}s) — switched to HTTP polling`);
    }
  }

  enterFallback(reason: string): void {
    if (!this.inFallback) this.failoverCount += 1;
    this.inFallback = true;
    this.failoverReason = reason;
    if (!this.forcedHttp) {
      const wait = this.RECOVERY_BACKOFF[Math.min(this.recoveryAttempt, this.RECOVERY_BACKOFF.length - 1)]!;
      this.nextRecoveryAtMs = this.clock.ms() + wait;
    }
  }

  setForceHttp(force: boolean): void {
    this.forcedHttp = force;
    if (force) {
      this.inFallback = true;
      this.failoverReason = 'Manually pinned to HTTP Fallback Mode';
      this.nextRecoveryAtMs = 0;
    } else {
      this.inFallback = false;
      this.failoverReason = null;
      this.consecutiveWsDrops = 0;
      this.recoveryAttempt = 0;
      this.nextRecoveryAtMs = 0;
    }
  }

  onHttpPoll(): void {
    this.httpPollCount += 1;
    this.lastPollAtMs = this.clock.ms();
    if (this.pollIntervalMs > 5_000 && this.clock.ms() >= this.cooldownUntilMs) {
      this.pollIntervalMs = Math.max(5_000, Math.round(this.pollIntervalMs * 0.75));
    }
  }

  onRateLimit(delayMs: number): void {
    this.http429Count += 1;
    this.cooldownUntilMs = Math.max(this.cooldownUntilMs, this.clock.ms() + Math.max(delayMs, 5_000));
    this.pollIntervalMs = Math.min(30_000, Math.max(6_000, this.pollIntervalMs * 2));
  }

  /**
   * Adaptive HTTP fallback cadence: keeps 30-min REST budget well below 100% even if
   * Upstox WS is unavailable all session, while staying responsive when LIVE positions are open.
   */
  effectivePollIntervalMs(opts?: { readonly hasLivePositions?: boolean; readonly budgetPct30m?: number }): number {
    const pct = opts?.budgetPct30m ?? 0;
    let base = opts?.hasLivePositions ? 3_500 : 5_000;
    if (pct >= 85) base = 12_000;
    else if (pct >= 65) base = 8_000;
    return Math.max(this.pollIntervalMs > 5_000 ? this.pollIntervalMs : 0, base);
  }

  canPollNow(opts?: { readonly hasLivePositions?: boolean; readonly budgetPct30m?: number }): boolean {
    const now = this.clock.ms();
    if (now < this.cooldownUntilMs) return false;
    return now - this.lastPollAtMs >= this.effectivePollIntervalMs(opts);
  }

  shouldProbeWsRecovery(): boolean {
    if (this.forcedHttp || !this.inFallback || this.nextRecoveryAtMs === 0) return false;
    if (this.clock.ms() < this.nextRecoveryAtMs) return false;
    this.recoveryAttempt = Math.min(this.recoveryAttempt + 1, this.RECOVERY_BACKOFF.length - 1);
    const wait = this.RECOVERY_BACKOFF[this.recoveryAttempt]!;
    this.nextRecoveryAtMs = this.clock.ms() + wait;
    return true;
  }

  diagnostics(
    feed: MarketFeed,
    portfolioFeed: PortfolioFeed,
    limiterStats: LimiterSnapshot,
    lastTickMs: number | null,
  ): TransportDiagnostics {
    const now = this.clock.ms();
    const wsConnected = !this.forcedHttp && feed.isConnected;
    const mode: TransportMode = this.forcedHttp || this.inFallback
      ? 'HTTP_POLLING'
      : wsConnected
        ? 'WS_LIVE'
        : 'WS_CONNECTING';

    const used1s = limiterStats.standard.lastSecond + limiterStats.candle.lastSecond;
    const used1m = limiterStats.standard.lastMinute + limiterStats.candle.lastMinute;
    const used30m = limiterStats.standard.last30Min + limiterStats.candle.last30Min;
    const limit30m = 1400; // Safe internal ceiling well under Upstox's 2,000 / 30m limit

    return {
      mode,
      wsConnected,
      portfolioWsConnected: portfolioFeed.isConnected,
      forcedHttp: this.forcedHttp,
      consecutiveWsDrops: this.consecutiveWsDrops,
      wsSubscribedKeys: feed.subscribedCount,
      wsByMode: feed.subscriptionCountsByMode(),
      pollIntervalMs: this.pollIntervalMs,
      lastTickMs,
      lastTickAgeMs: lastTickMs !== null ? Math.max(0, now - lastTickMs) : null,
      httpPollCount: this.httpPollCount,
      http429Count: this.http429Count,
      failoverCount: this.failoverCount,
      recoveryCount: this.recoveryCount,
      failoverReason: this.failoverReason,
      restBudget: {
        used1s,
        limit1s: 25,
        used1m,
        limit1m: 300,
        used30m,
        limit30m,
        utilizationPct30m: Math.min(100, Math.round((used30m / limit30m) * 1000) / 10),
        inCooldown: now < this.cooldownUntilMs,
      },
      orderRate: {
        opsCurrent: limiterStats.order.lastSecond,
        opsThrottle: 8,
        opsRegulatoryLimit: 10,
        perMinute: limiterStats.order.lastMinute,
        limitPerMinute: 400,
        per30Min: limiterStats.order.last30Min,
        limitPer30Min: 1600,
      },
    };
  }
}
