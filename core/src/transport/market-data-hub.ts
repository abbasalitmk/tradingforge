import { EventEmitter } from 'node:events';
import {
  type Clock, SystemClock, type Tick, type EngineId, isAnyIndianMarketOpen,
} from '@tradeforger/core';
import { MarketFeed, type FeedMode } from '@tradeforger/feed';
import type { FullQuote, LtpQuote, OptionGreekQuote, OhlcQuote, UpstoxError } from '@tradeforger/upstox';
import type { Result } from '@tradeforger/core';
import type { RestRateLimiter } from './rest-rate-limiter.ts';

export type TransportMode = 'WS_CONNECTING' | 'WS_LIVE' | 'HTTP_POLLING';
export type UpstoxPlanTier = 'STANDARD' | 'UPSTOX_PLUS';
export type SubscriptionPriority = 'ACTIVE' | 'WATCHLIST';

export interface PlanCaps {
  readonly ltpc: number;
  readonly option_greeks: number;
  readonly full: number;
  readonly mixedPerCategory: number;
}

export const PLAN_CAPS: Record<UpstoxPlanTier, PlanCaps> = {
  STANDARD: {
    ltpc: 4_500,
    option_greeks: 2_500,
    full: 1_800,
    mixedPerCategory: 1_500,
  },
  UPSTOX_PLUS: {
    ltpc: 5_000,
    option_greeks: 3_000,
    full: 2_000,
    mixedPerCategory: 2_000,
  },
};

export interface MarketQuoteClient {
  marketFeedUrl(): Promise<Result<string, UpstoxError>>;
  quotesV3(keys: readonly string[]): Promise<Result<FullQuote[], UpstoxError>>;
  ltp(keys: readonly string[]): Promise<Result<Record<string, LtpQuote>, UpstoxError>>;
  ohlc?(keys: readonly string[], interval?: '1d' | 'I1' | 'I30'): Promise<Result<Record<string, OhlcQuote>, UpstoxError>>;
  optionGreeks(keys: readonly string[]): Promise<Result<Record<string, OptionGreekQuote>, UpstoxError>>;
}

export interface WsFeedLike extends EventEmitter {
  readonly isConnected: boolean;
  connect(): Promise<void>;
  close(): void;
  subscribe(keys: readonly string[], mode?: FeedMode): { accepted: string[]; rejected: string[] };
  unsubscribe(keys: readonly string[]): void;
  changeMode(keys: readonly string[], mode: FeedMode): string[];
}

export interface MarketDataHubOptions {
  readonly client: MarketQuoteClient;
  readonly restLimiter: RestRateLimiter;
  readonly clock?: Clock;
  readonly plan?: UpstoxPlanTier;
  readonly capsOverride?: Partial<PlanCaps>;
  /** Custom WS feed factory for deterministic unit/failover testing. */
  readonly createFeed?: (getUrl: () => Promise<string>, clock: Clock) => WsFeedLike;
  /** Override active market hours detection (useful for tests & MCX DST). */
  readonly isMarketActive?: () => boolean;
  /** Returns true when at least one engine is RUNNING (drives 2.5s vs 10s poll cadence). */
  readonly hasRunningEngine?: () => boolean;
  readonly activePollMs?: number;
  readonly idlePollMs?: number;
  readonly staleTickThresholdMs?: number;
  readonly wsDropsToFailover?: number;
  readonly recoveryBackoffMs?: readonly number[];
  readonly recoveryHealthyWindowMs?: number;
  readonly watchdogCheckMs?: number;
}

export interface TransportDiagnostics {
  readonly mode: TransportMode;
  readonly wsConnected: boolean;
  readonly forcedHttp: boolean;
  readonly consecutiveWsDrops: number;
  readonly wsSubscribedKeys: number;
  readonly httpOverflowKeys: number;
  readonly totalUniqueKeys: number;
  readonly pollIntervalMs: number;
  readonly lastTickMs: number | null;
  readonly lastTickAgeMs: number | null;
  readonly httpPollCount: number;
  readonly http429Count: number;
  readonly failoverCount: number;
  readonly recoveryCount: number;
  readonly failoverReason: string | null;
  readonly wsByMode: Record<'ltpc' | 'full' | 'option_greeks', number>;
}

interface OwnerSub {
  mode: 'ltpc' | 'full' | 'option_greeks';
  priority: SubscriptionPriority;
}

interface KeyEntry {
  owners: Map<EngineId, OwnerSub>;
  effectiveMode: 'ltpc' | 'full' | 'option_greeks';
  priority: SubscriptionPriority;
  route: 'WS' | 'HTTP_OVERFLOW';
}

const MODE_RANK: Record<'ltpc' | 'full' | 'option_greeks', number> = {
  ltpc: 1,
  option_greeks: 2,
  full: 3,
};

function chunk<T>(arr: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/**
 * Resilient Hybrid Market Data Hub (Shared Across Equity, F&O, and Commodities).
 *
 * Guarantees:
 *  1. Opens AT MOST 1 shared Upstox Market Data Feed v3 WebSocket across all 3 engines.
 *  2. Deduplicates & reference-counts instruments across engines; upgrades/downgrades via
 *     `change_mode`; enforces Upstox plan caps and routes overflow WATCHLIST keys to HTTP.
 *  3. Automatically fails over WS -> HTTP_POLLING on 3 consecutive drops, HTTP 403 cap hit,
 *     >10s stale ticks during active market hours, or manual override.
 *  4. Batches all 3 engines' keys into single bulk HTTP calls (<=500 quotes/ltp, <=50 greeks)
 *     under the shared RestRateLimiter with 429 (UDAPI10005) doubling backoff.
 *  5. Emits the EXACT same normalized Tick schema from WS and HTTP_POLLING.
 *  6. Auto-recovers HTTP_POLLING -> WS_LIVE via exponential backoff probe (60s -> 120s -> 300s)
 *     after 10 seconds of fresh deduplicated WS ticks.
 */
export class MarketDataHub extends EventEmitter {
  private readonly client: MarketQuoteClient;
  private readonly restLimiter: RestRateLimiter;
  private readonly clock: Clock;
  private readonly caps: PlanCaps;
  private readonly createFeed: (getUrl: () => Promise<string>, clock: Clock) => WsFeedLike;
  private readonly isMarketActive: () => boolean;
  private readonly hasRunningEngine: () => boolean;

  private readonly activePollMs: number;
  private readonly idlePollMs: number;
  private readonly staleTickThresholdMs: number;
  private readonly wsDropsToFailover: number;
  private readonly recoveryBackoffMs: readonly number[];
  private readonly recoveryHealthyWindowMs: number;
  private readonly watchdogCheckMs: number;

  private feed: WsFeedLike | null = null;
  private transportMode: TransportMode = 'WS_CONNECTING';
  private forcedHttp = false;
  private started = false;
  private consecutiveWsDrops = 0;
  private failoverReason: string | null = null;
  private failoverCount = 0;
  private recoveryCount = 0;
  private httpPollCount = 0;
  private http429Count = 0;

  private currentPollMs: number;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private pollInFlight = false;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  private recoveryAttempt = 0;
  private shadowWsHealthySinceMs: number | null = null;

  private lastTickMs: number | null = null;
  private readonly lastTickByKey = new Map<string, Tick>();
  private readonly dedupFingerprints = new Map<string, string>();
  private readonly registry = new Map<string, KeyEntry>();
  private readonly wsSubscribed = new Map<string, 'ltpc' | 'full' | 'option_greeks'>();

  constructor(opts: MarketDataHubOptions) {
    super();
    this.client = opts.client;
    this.restLimiter = opts.restLimiter;
    this.clock = opts.clock ?? SystemClock;
    const baseCaps = PLAN_CAPS[opts.plan ?? 'STANDARD'];
    this.caps = { ...baseCaps, ...(opts.capsOverride ?? {}) };
    this.createFeed = opts.createFeed ?? ((getUrl, clock) => new MarketFeed(getUrl, clock, { autoReconnect: false }));
    this.isMarketActive = opts.isMarketActive ?? (() => isAnyIndianMarketOpen(this.clock.now()));
    this.hasRunningEngine = opts.hasRunningEngine ?? (() => true);

    this.activePollMs = opts.activePollMs ?? 2_500;
    this.idlePollMs = opts.idlePollMs ?? 10_000;
    this.staleTickThresholdMs = opts.staleTickThresholdMs ?? 10_000;
    this.wsDropsToFailover = opts.wsDropsToFailover ?? 3;
    this.recoveryBackoffMs = opts.recoveryBackoffMs ?? [60_000, 120_000, 300_000];
    this.recoveryHealthyWindowMs = opts.recoveryHealthyWindowMs ?? 10_000;
    this.watchdogCheckMs = opts.watchdogCheckMs ?? 2_000;
    this.currentPollMs = this.activePollMs;
  }

  /** Start the hub (opens at most 1 shared WS connection + stale-tick watchdog). */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.startWatchdog();
    if (this.forcedHttp) {
      this.enterHttpFallback('Manual HTTP fallback enabled');
      return;
    }
    await this.connectWebSocket();
  }

  /** Stop WS, pollers, watchdog, and recovery probes cleanly. */
  stop(): void {
    this.started = false;
    this.clearPollTimer();
    this.clearRecoveryTimer();
    if (this.watchdogTimer !== null) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    this.teardownFeed();
    this.wsSubscribed.clear();
  }

  /** Reconnect WebSocket cleanly (e.g. after Upstox token refresh or manual retry). */
  async retryWebSocket(): Promise<void> {
    this.forcedHttp = false;
    this.consecutiveWsDrops = 0;
    this.recoveryAttempt = 0;
    this.shadowWsHealthySinceMs = null;
    this.clearRecoveryTimer();
    await this.connectWebSocket();
  }

  /** Toggle manual HTTP Fallback Mode (Diagnostics / Global Top Bar control). */
  setForceHttpFallback(force: boolean): void {
    this.forcedHttp = force;
    if (force) {
      this.teardownFeed();
      this.clearRecoveryTimer();
      this.enterHttpFallback('Manually pinned to HTTP Fallback Mode');
    } else if (this.started) {
      void this.retryWebSocket();
    }
  }

  /** Reference-counted subscription across all 3 engines with automatic cap/overflow arbitration. */
  subscribe(
    engineId: EngineId,
    keys: readonly string[],
    mode: 'ltpc' | 'full' | 'option_greeks' = 'ltpc',
    priority: SubscriptionPriority = 'WATCHLIST',
  ): { wsKeys: string[]; overflowKeys: string[] } {
    for (const rawKey of keys) {
      const key = rawKey.trim();
      if (!key) continue;
      let entry = this.registry.get(key);
      if (!entry) {
        entry = {
          owners: new Map(),
          effectiveMode: mode,
          priority,
          route: 'WS',
        };
        this.registry.set(key, entry);
      }
      entry.owners.set(engineId, { mode, priority });
      this.recomputeEntry(entry);
    }

    this.rebalanceSubscriptions();
    if (this.started && this.hasHttpWork() && this.pollTimer === null) {
      this.scheduleNextPoll(0);
    }

    const wsKeys: string[] = [];
    const overflowKeys: string[] = [];
    for (const key of keys) {
      const e = this.registry.get(key);
      if (!e) continue;
      if (e.route === 'WS') wsKeys.push(key);
      else overflowKeys.push(key);
    }
    return { wsKeys, overflowKeys };
  }

  /** Decrement ref-count for an engine; unsubscribes from Upstox only when ref-count reaches 0. */
  unsubscribe(engineId: EngineId, keys: readonly string[]): void {
    for (const key of keys) {
      const entry = this.registry.get(key);
      if (!entry) continue;
      entry.owners.delete(engineId);
      if (entry.owners.size === 0) {
        this.registry.delete(key);
      } else {
        this.recomputeEntry(entry);
      }
    }
    this.rebalanceSubscriptions();
  }

  /** Release every subscription owned by a given engine (e.g. engine stopped). */
  releaseEngine(engineId: EngineId): void {
    const owned: string[] = [];
    for (const [key, entry] of this.registry) {
      if (entry.owners.has(engineId)) owned.push(key);
    }
    if (owned.length > 0) this.unsubscribe(engineId, owned);
  }

  /** Latest tick seen for an instrument (from either WS or HTTP fallback). */
  latestTick(instrumentKey: string): Tick | undefined {
    return this.lastTickByKey.get(instrumentKey);
  }

  /** Force one batched HTTP poll cycle immediately (exposed for deterministic failover tests). */
  async pollHttpOnce(): Promise<number> {
    if (this.pollInFlight) return 0;
    const keysToPoll = this.collectHttpPollKeys();
    if (keysToPoll.full.length === 0 && keysToPoll.ltpc.length === 0 && keysToPoll.greeks.length === 0) {
      return 0;
    }

    this.pollInFlight = true;
    let emitted = 0;
    try {
      const now = this.clock.ms();

      // 1. Full depth/volume/OI quotes (<= 500 keys per call)
      for (const batch of chunk(keysToPoll.full, 500)) {
        if (!this.restLimiter.hasPollingHeadroom(20)) break;
        await this.restLimiter.acquire();
        this.httpPollCount += 1;
        const r = await this.client.quotesV3(batch);
        if (!r.ok) {
          this.handleHttpError(r.error);
          break;
        }
        for (const q of r.value) {
          const bidLevel = q.depth?.buy?.[0];
          const askLevel = q.depth?.sell?.[0];
          const bidQty = (bidLevel as { quantity?: number } | undefined)?.quantity;
          const askQty = (askLevel as { quantity?: number } | undefined)?.quantity;
          const tick: Tick = {
            instrumentKey: q.instrument_token,
            ltp: q.last_price,
            ...(q.volume != null ? { volume: q.volume } : {}),
            ...(q.ohlc?.close != null ? { close: q.ohlc.close } : {}),
            ...(bidLevel?.price ? { bid: bidLevel.price } : {}),
            ...(askLevel?.price ? { ask: askLevel.price } : {}),
            ...(bidQty != null ? { bidQty } : {}),
            ...(askQty != null ? { askQty } : {}),
            ...(q.average_price != null ? { atp: q.average_price } : {}),
            ...((q as { oi?: number }).oi != null ? { oi: (q as { oi?: number }).oi } : {}),
            source: 'HTTP_POLLING',
            ts: now,
          };
          if (this.ingestTick(tick)) emitted += 1;
        }
        this.recoverPollCadence();
      }

      // 2. Lightweight LTP + LTQ + volume + prev close (<= 500 keys per call)
      for (const batch of chunk(keysToPoll.ltpc, 500)) {
        if (!this.restLimiter.hasPollingHeadroom(20)) break;
        await this.restLimiter.acquire();
        this.httpPollCount += 1;
        const r = await this.client.ltp(batch);
        if (!r.ok) {
          this.handleHttpError(r.error);
          break;
        }
        for (const q of Object.values(r.value)) {
          const tick: Tick = {
            instrumentKey: q.instrument_token,
            ltp: q.last_price,
            ...(q.ltq != null ? { ltq: q.ltq } : {}),
            ...(q.volume != null ? { volume: q.volume } : {}),
            ...(q.cp != null ? { close: q.cp } : {}),
            source: 'HTTP_POLLING',
            ts: now,
          };
          if (this.ingestTick(tick)) emitted += 1;
        }
        this.recoverPollCadence();
      }

      // 3. Option Greeks (<= 50 keys per call)
      for (const batch of chunk(keysToPoll.greeks, 50)) {
        if (!this.restLimiter.hasPollingHeadroom(20)) break;
        await this.restLimiter.acquire();
        this.httpPollCount += 1;
        const r = await this.client.optionGreeks(batch);
        if (!r.ok) {
          this.handleHttpError(r.error);
          break;
        }
        for (const q of Object.values(r.value)) {
          const tick: Tick = {
            instrumentKey: q.instrument_token,
            ltp: q.last_price,
            ...(q.cp != null ? { close: q.cp } : {}),
            ...(q.volume != null ? { volume: q.volume } : {}),
            ...(q.oi != null ? { oi: q.oi } : {}),
            ...(q.iv != null ? { iv: q.iv } : {}),
            ...(q.delta != null ? { delta: q.delta } : {}),
            ...(q.gamma != null ? { gamma: q.gamma } : {}),
            ...(q.theta != null ? { theta: q.theta } : {}),
            ...(q.vega != null ? { vega: q.vega } : {}),
            source: 'HTTP_POLLING',
            ts: now,
          };
          if (this.ingestTick(tick)) emitted += 1;
        }
        this.recoverPollCadence();
      }
    } finally {
      this.pollInFlight = false;
    }

    return emitted;
  }

  /** Manually run one stale-tick watchdog evaluation (useful in deterministic tests). */
  checkStaleWatchdog(): boolean {
    if (this.transportMode !== 'WS_LIVE') return false;
    if (this.registry.size === 0 || !this.isMarketActive()) return false;
    const now = this.clock.ms();
    if (this.lastTickMs !== null && now - this.lastTickMs > this.staleTickThresholdMs) {
      this.enterHttpFallback(`Stale WS ticks (> ${Math.round(this.staleTickThresholdMs / 1000)}s during active market)`);
      this.scheduleRecoveryProbe();
      return true;
    }
    return false;
  }

  diagnostics(): TransportDiagnostics {
    const wsByMode: Record<'ltpc' | 'full' | 'option_greeks', number> = {
      ltpc: 0,
      full: 0,
      option_greeks: 0,
    };
    let overflowCount = 0;
    for (const entry of this.registry.values()) {
      if (entry.route === 'WS') wsByMode[entry.effectiveMode] += 1;
      else overflowCount += 1;
    }
    const now = this.clock.ms();
    return {
      mode: this.transportMode,
      wsConnected: this.feed?.isConnected ?? false,
      forcedHttp: this.forcedHttp,
      consecutiveWsDrops: this.consecutiveWsDrops,
      wsSubscribedKeys: this.wsSubscribed.size,
      httpOverflowKeys: overflowCount,
      totalUniqueKeys: this.registry.size,
      pollIntervalMs: this.currentPollMs,
      lastTickMs: this.lastTickMs,
      lastTickAgeMs: this.lastTickMs !== null ? Math.max(0, now - this.lastTickMs) : null,
      httpPollCount: this.httpPollCount,
      http429Count: this.http429Count,
      failoverCount: this.failoverCount,
      recoveryCount: this.recoveryCount,
      failoverReason: this.failoverReason,
      wsByMode,
    };
  }

  private recomputeEntry(entry: KeyEntry): void {
    let bestMode: 'ltpc' | 'full' | 'option_greeks' = 'ltpc';
    let bestPriority: SubscriptionPriority = 'WATCHLIST';
    for (const sub of entry.owners.values()) {
      if (MODE_RANK[sub.mode] > MODE_RANK[bestMode]) bestMode = sub.mode;
      if (sub.priority === 'ACTIVE') bestPriority = 'ACTIVE';
    }
    entry.effectiveMode = bestMode;
    entry.priority = bestPriority;
  }

  /**
   * Arbitrate which keys sit on the 1 shared WS connection vs HTTP overflow,
   * respecting per-mode ceilings and stricter mixed-mode limits, while ALWAYS
   * prioritizing ACTIVE positions/strategies on WS.
   */
  private rebalanceSubscriptions(): void {
    const entries = [...this.registry.entries()];
    const distinctModes = new Set(entries.map(([, e]) => e.effectiveMode));
    const mixed = distinctModes.size > 1;
    const capFor = (m: 'ltpc' | 'full' | 'option_greeks'): number =>
      mixed ? Math.min(this.caps[m], this.caps.mixedPerCategory) : this.caps[m];

    // Sort ACTIVE first so open positions & live strategy symbols never get overflowed.
    entries.sort((a, b) => {
      if (a[1].priority === b[1].priority) return 0;
      return a[1].priority === 'ACTIVE' ? -1 : 1;
    });

    const counts: Record<'ltpc' | 'full' | 'option_greeks', number> = {
      ltpc: 0,
      full: 0,
      option_greeks: 0,
    };
    const desiredWs = new Map<string, 'ltpc' | 'full' | 'option_greeks'>();

    for (const [key, entry] of entries) {
      const m = entry.effectiveMode;
      if (counts[m] < capFor(m)) {
        counts[m] += 1;
        entry.route = 'WS';
        desiredWs.set(key, m);
      } else {
        entry.route = 'HTTP_OVERFLOW';
      }
    }

    // Apply minimal diff to the live WS socket using sub / change_mode / unsub.
    const toUnsub: string[] = [];
    for (const key of this.wsSubscribed.keys()) {
      if (!desiredWs.has(key)) {
        toUnsub.push(key);
        this.wsSubscribed.delete(key);
      }
    }
    const toSub = new Map<'ltpc' | 'full' | 'option_greeks', string[]>();
    const toChange = new Map<'ltpc' | 'full' | 'option_greeks', string[]>();

    for (const [key, mode] of desiredWs) {
      const prev = this.wsSubscribed.get(key);
      if (!prev) {
        this.wsSubscribed.set(key, mode);
        const arr = toSub.get(mode) ?? [];
        arr.push(key);
        toSub.set(mode, arr);
      } else if (prev !== mode) {
        this.wsSubscribed.set(key, mode);
        const arr = toChange.get(mode) ?? [];
        arr.push(key);
        toChange.set(mode, arr);
      }
    }

    if (this.feed?.isConnected) {
      if (toUnsub.length > 0) this.feed.unsubscribe(toUnsub);
      for (const [mode, list] of toChange) this.feed.changeMode(list, mode);
      for (const [mode, list] of toSub) this.feed.subscribe(list, mode);
    }
  }

  private async connectWebSocket(): Promise<void> {
    if (this.forcedHttp) return;
    this.teardownFeed();
    if (this.transportMode !== 'HTTP_POLLING') {
      this.setTransportMode('WS_CONNECTING');
    }

    const feed = this.createFeed(async () => {
      const r = await this.client.marketFeedUrl();
      if (!r.ok) {
        const err = new Error(r.error.message);
        if (r.error.status !== undefined) (err as { status?: number }).status = r.error.status;
        throw err;
      }
      return r.value;
    }, this.clock);
    this.feed = feed;

    feed.on('open', () => {
      if (this.feed !== feed) return;
      this.consecutiveWsDrops = 0;
      this.pushAllWsSubscriptions(feed);
      if (this.transportMode === 'HTTP_POLLING') {
        // Shadow verification: wait for clean WS ticks for recoveryHealthyWindowMs before stopping HTTP
        this.shadowWsHealthySinceMs = null;
      } else {
        this.lastTickMs = this.clock.ms();
        this.setTransportMode('WS_LIVE');
      }
    });

    feed.on('tick', (rawTick: Tick) => {
      if (this.feed !== feed) return;
      const tick: Tick = { ...rawTick, source: 'WS' };
      this.ingestTick(tick);

      if (this.transportMode === 'HTTP_POLLING' && !this.forcedHttp) {
        const now = this.clock.ms();
        if (this.shadowWsHealthySinceMs === null) {
          this.shadowWsHealthySinceMs = now;
        }
        if (now - this.shadowWsHealthySinceMs >= this.recoveryHealthyWindowMs) {
          this.completeWsRecovery();
        }
      }
    });

    feed.on('close', (code: number, reason: string) => {
      if (this.feed !== feed) return;
      this.handleWsFailure(`WS closed (${code}${reason ? `: ${reason}` : ''})`, code === 403);
    });

    feed.on('error', (err: Error) => {
      if (this.feed !== feed) return;
      const status = (err as { status?: number }).status;
      const isCap403 = status === 403 || /403|connection limit/i.test(err.message);
      this.handleWsFailure(err.message, isCap403);
    });

    try {
      await feed.connect();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const isCap403 = /403|connection limit/i.test(msg);
      this.handleWsFailure(msg, isCap403);
    }
  }

  private pushAllWsSubscriptions(feed: WsFeedLike): void {
    const byMode = new Map<'ltpc' | 'full' | 'option_greeks', string[]>();
    for (const [key, mode] of this.wsSubscribed) {
      const arr = byMode.get(mode) ?? [];
      arr.push(key);
      byMode.set(mode, arr);
    }
    for (const [mode, keys] of byMode) {
      feed.subscribe(keys, mode);
    }
  }

  private handleWsFailure(reason: string, immediateFailover: boolean): void {
    if (!this.started || this.forcedHttp) return;
    this.shadowWsHealthySinceMs = null;

    if (this.transportMode === 'HTTP_POLLING') {
      // Recovery probe failed — back off and retry later
      this.teardownFeed();
      this.scheduleRecoveryProbe();
      return;
    }

    this.consecutiveWsDrops += 1;
    if (immediateFailover || this.consecutiveWsDrops >= this.wsDropsToFailover) {
      this.teardownFeed();
      this.enterHttpFallback(
        immediateFailover ? `Upstox WS cap/403 (${reason})` : `${this.consecutiveWsDrops} consecutive WS drops (${reason})`,
      );
      this.scheduleRecoveryProbe();
      return;
    }

    // Immediate quick retry up to wsDropsToFailover before failing over
    this.teardownFeed();
    setTimeout(() => {
      if (this.started && !this.forcedHttp && this.transportMode !== 'HTTP_POLLING') {
        void this.connectWebSocket();
      }
    }, 250);
  }

  private enterHttpFallback(reason: string): void {
    const changed = this.transportMode !== 'HTTP_POLLING';
    this.failoverReason = reason;
    if (changed) {
      this.failoverCount += 1;
      this.setTransportMode('HTTP_POLLING');
    }
    this.currentPollMs = this.desiredBasePollMs();
    this.scheduleNextPoll(0);
  }

  private completeWsRecovery(): void {
    this.recoveryCount += 1;
    this.recoveryAttempt = 0;
    this.failoverReason = null;
    this.shadowWsHealthySinceMs = null;
    this.clearRecoveryTimer();
    this.setTransportMode('WS_LIVE');
    // Stop main HTTP polling unless overflow keys still need HTTP polling
    if (!this.hasHttpWork()) {
      this.clearPollTimer();
    }
  }

  private scheduleRecoveryProbe(): void {
    if (!this.started || this.forcedHttp || this.recoveryTimer !== null) return;
    const idx = Math.min(this.recoveryAttempt, this.recoveryBackoffMs.length - 1);
    const delay = this.recoveryBackoffMs[idx] ?? 300_000;
    this.recoveryAttempt += 1;
    this.recoveryTimer = setTimeout(() => {
      this.recoveryTimer = null;
      if (!this.started || this.forcedHttp || this.transportMode !== 'HTTP_POLLING') return;
      void this.connectWebSocket();
    }, delay);
  }

  private clearRecoveryTimer(): void {
    if (this.recoveryTimer !== null) {
      clearTimeout(this.recoveryTimer);
      this.recoveryTimer = null;
    }
  }

  private hasHttpWork(): boolean {
    if (this.transportMode === 'HTTP_POLLING') return this.registry.size > 0;
    for (const entry of this.registry.values()) {
      if (entry.route === 'HTTP_OVERFLOW') return true;
    }
    return false;
  }

  private collectHttpPollKeys(): { full: string[]; ltpc: string[]; greeks: string[] } {
    const full: string[] = [];
    const ltpc: string[] = [];
    const greeks: string[] = [];
    const pollAll = this.transportMode === 'HTTP_POLLING';

    for (const [key, entry] of this.registry) {
      if (!pollAll && entry.route !== 'HTTP_OVERFLOW') continue;
      if (entry.effectiveMode === 'full') full.push(key);
      else if (entry.effectiveMode === 'option_greeks') greeks.push(key);
      else ltpc.push(key);
    }
    return { full, ltpc, greeks };
  }

  private desiredBasePollMs(): number {
    return this.hasRunningEngine() ? this.activePollMs : this.idlePollMs;
  }

  private handleHttpError(error: UpstoxError): void {
    if (error.kind === 'RATE_LIMITED') {
      this.http429Count += 1;
      const jitter = Math.floor(Math.random() * 500);
      this.currentPollMs = Math.min(30_000, this.currentPollMs * 2 + jitter);
      this.restLimiter.onRateLimited(this.currentPollMs);
      this.emit('warning', {
        kind: 'HTTP_429_BACKOFF',
        code: error.code ?? 'UDAPI10005',
        nextPollMs: this.currentPollMs,
        message: error.message,
      });
    } else {
      this.emit('warning', {
        kind: 'HTTP_POLL_ERROR',
        code: error.code ?? error.kind,
        message: error.message,
      });
    }
  }

  private recoverPollCadence(): void {
    const target = this.desiredBasePollMs();
    if (this.currentPollMs > target) {
      this.currentPollMs = Math.max(target, Math.round(this.currentPollMs * 0.75));
    } else {
      this.currentPollMs = target;
    }
  }

  private scheduleNextPoll(delayMs: number): void {
    this.clearPollTimer();
    if (!this.started || !this.hasHttpWork()) return;
    this.pollTimer = setTimeout(async () => {
      this.pollTimer = null;
      if (!this.started || !this.hasHttpWork()) return;
      if (this.isMarketActive()) {
        await this.pollHttpOnce();
      }
      if (this.started && this.hasHttpWork()) {
        this.scheduleNextPoll(this.isMarketActive() ? this.currentPollMs : this.idlePollMs);
      }
    }, Math.max(0, delayMs));
  }

  private clearPollTimer(): void {
    if (this.pollTimer !== null) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private startWatchdog(): void {
    if (this.watchdogTimer !== null) return;
    this.watchdogTimer = setInterval(() => {
      this.checkStaleWatchdog();
    }, this.watchdogCheckMs);
  }

  private teardownFeed(): void {
    if (!this.feed) return;
    const f = this.feed;
    this.feed = null;
    f.removeAllListeners();
    f.close();
  }

  private setTransportMode(next: TransportMode): void {
    if (this.transportMode === next) return;
    const prev = this.transportMode;
    this.transportMode = next;
    this.emit('transport', { prev, next, reason: this.failoverReason, at: this.clock.ms() });
  }

  private ingestTick(tick: Tick): boolean {
    // Deduplicate identical (ltp, volume, ts-bucket) frames during WS shadow recovery
    const fp = `${tick.ltp}|${tick.volume ?? ''}|${Math.floor(tick.ts / 1000)}`;
    if (this.shadowWsHealthySinceMs !== null && this.dedupFingerprints.get(tick.instrumentKey) === fp) {
      return false;
    }
    this.dedupFingerprints.set(tick.instrumentKey, fp);
    this.lastTickByKey.set(tick.instrumentKey, tick);
    this.lastTickMs = this.clock.ms();
    this.emit('tick', tick);
    return true;
  }
}
