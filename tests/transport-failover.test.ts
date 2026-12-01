import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { FixedClock, ok, err, type Tick } from '@tradeforger/core';
import { UpstoxError } from '@tradeforger/upstox';
import {
  MarketDataHub,
  RestRateLimiter,
  OrderRateLimiter,
  type WsFeedLike,
  type MarketQuoteClient,
} from '@tradeforger/platform';

class FakeWsFeed extends EventEmitter implements WsFeedLike {
  isConnected = false;
  readonly subLog: Array<{ op: string; mode?: string; keys: string[] }> = [];
  failOnConnect = false;

  async connect(): Promise<void> {
    if (this.failOnConnect) {
      throw new Error('simulated WS handshake failed');
    }
    this.isConnected = true;
    this.emit('open');
  }

  close(): void {
    this.isConnected = false;
  }

  subscribe(keys: readonly string[], mode = 'full'): { accepted: string[]; rejected: string[] } {
    this.subLog.push({ op: 'sub', mode, keys: [...keys] });
    return { accepted: [...keys], rejected: [] };
  }

  unsubscribe(keys: readonly string[]): void {
    this.subLog.push({ op: 'unsub', keys: [...keys] });
  }

  changeMode(keys: readonly string[], mode: string): string[] {
    this.subLog.push({ op: 'change_mode', mode, keys: [...keys] });
    return [...keys];
  }
}

describe('Stage 5.3 — WebSocket Limit Guard, Ref-Counting, HTTP Failover, 429 Backoff & SEBI Order Cap', () => {
  it('(a) serves all 3 engines over 1 shared WS with ref-counted dedup, change_mode, and overflow routing', async () => {
    const clock = new FixedClock(new Date('2026-12-01T05:30:00Z'));
    const restLimiter = new RestRateLimiter(clock);
    const createdFeeds: FakeWsFeed[] = [];

    const hub = new MarketDataHub({
      clock,
      restLimiter,
      capsOverride: { ltpc: 3, full: 3, option_greeks: 3, mixedPerCategory: 2 },
      isMarketActive: () => true,
      client: {
        marketFeedUrl: async () => ok('wss://mock'),
        quotesV3: async () => ok([]),
        ltp: async () => ok({}),
        optionGreeks: async () => ok({}),
      },
      createFeed: () => {
        const f = new FakeWsFeed();
        createdFeeds.push(f);
        return f;
      },
    });

    await hub.start();
    // Strictly 1 shared WS connection created!
    expect(createdFeeds).toHaveLength(1);

    // Equity subscribes RELIANCE (ltpc), F&O also subscribes RELIANCE (full, ACTIVE) -> upgraded via change_mode, deduplicated!
    hub.subscribe('equity', ['NSE_EQ|RELIANCE'], 'ltpc', 'WATCHLIST');
    hub.subscribe('fno', ['NSE_EQ|RELIANCE'], 'full', 'ACTIVE');
    expect(hub.diagnostics().totalUniqueKeys).toBe(1);
    expect(hub.diagnostics().wsSubscribedKeys).toBe(1);
    expect(createdFeeds[0]!.subLog.some((e) => e.op === 'change_mode' && e.mode === 'full')).toBe(true);

    // Unsubscribing Equity keeps RELIANCE subscribed because F&O still holds a ref!
    hub.unsubscribe('equity', ['NSE_EQ|RELIANCE']);
    expect(hub.diagnostics().wsSubscribedKeys).toBe(1);

    // Unsubscribing F&O drops ref-count to 0 -> unsubscribes from WS!
    hub.unsubscribe('fno', ['NSE_EQ|RELIANCE']);
    expect(hub.diagnostics().wsSubscribedKeys).toBe(0);
    expect(createdFeeds[0]!.subLog.some((e) => e.op === 'unsub')).toBe(true);

    // Overflow routing: single-mode cap = 3 (K1..K3 on WS, K4 overflow); adding an ltpc key triggers stricter mixedPerCategory = 2!
    hub.subscribe('equity', ['K1', 'K2'], 'full', 'ACTIVE');
    hub.subscribe('commodities', ['K3', 'K4'], 'full', 'WATCHLIST');
    expect(hub.diagnostics().wsSubscribedKeys).toBe(3);
    expect(hub.diagnostics().httpOverflowKeys).toBe(1);

    // Mixing modes activates stricter mixedPerCategory (2 per mode): ACTIVE K1,K2 stay on WS, K3,K4 overflow to HTTP!
    hub.subscribe('fno', ['K_LTPC'], 'ltpc', 'WATCHLIST');
    const diag = hub.diagnostics();
    expect(diag.wsByMode.full).toBe(2);
    expect(diag.wsByMode.ltpc).toBe(1);
    expect(diag.httpOverflowKeys).toBe(2);

    hub.stop();
  });

  it('(b)+(c)+(d) fails over on 10s stale ticks to batched HTTP (<=500 keys/call), handles 429 backoff, and recovers back to WS', async () => {
    const clock = new FixedClock(new Date('2026-12-01T05:30:00Z'));
    const restLimiter = new RestRateLimiter(clock);
    const createdFeeds: FakeWsFeed[] = [];
    const batchSizes: number[] = [];
    let simulate429 = false;

    const client: MarketQuoteClient = {
      marketFeedUrl: async () => ok('wss://mock'),
      quotesV3: async (keys) => {
        batchSizes.push(keys.length);
        if (simulate429) {
          return err(new UpstoxError('RATE_LIMITED', 'Too many requests', 429, 'UDAPI10005'));
        }
        return ok(
          keys.map((k) => ({
            instrument_token: k,
            last_price: 250.5,
            volume: 12000,
            ohlc: { open: 248, high: 252, low: 247, close: 249 },
          })),
        );
      },
      ltp: async () => ok({}),
      optionGreeks: async () => ok({}),
    };

    const hub = new MarketDataHub({
      clock,
      restLimiter,
      client,
      isMarketActive: () => true,
      staleTickThresholdMs: 10_000,
      recoveryBackoffMs: [50, 100, 200],
      recoveryHealthyWindowMs: 10_000,
      activePollMs: 2_500,
      watchdogCheckMs: 60_000, // driven deterministically via checkStaleWatchdog()
      createFeed: () => {
        const f = new FakeWsFeed();
        createdFeeds.push(f);
        return f;
      },
    });

    const receivedTicks: Tick[] = [];
    const warnings: unknown[] = [];
    hub.on('tick', (t: Tick) => receivedTicks.push(t));
    hub.on('warning', (w) => warnings.push(w));

    await hub.start();
    expect(hub.diagnostics().mode).toBe('WS_LIVE');

    // Subscribe 650 keys across engines (must batch <= 500 keys per HTTP call -> 500 + 150)
    const keys650 = Array.from({ length: 650 }, (_, i) => `NSE_EQ|K${i}`);
    hub.subscribe('equity', keys650, 'full', 'ACTIVE');

    // Advance clock > 10s with zero WS ticks -> stale-tick watchdog trips automatic failover to HTTP_POLLING!
    clock.advance(11_000);
    const tripped = hub.checkStaleWatchdog();
    expect(tripped).toBe(true);
    expect(hub.diagnostics().mode).toBe('HTTP_POLLING');

    // Execute one batched HTTP poll cycle
    batchSizes.length = 0;
    receivedTicks.length = 0;
    const emitted = await hub.pollHttpOnce();
    expect(emitted).toBe(650);
    expect(batchSizes).toEqual([500, 150]); // Strictly <= 500 keys/call!
    expect(receivedTicks[0]!.source).toBe('HTTP_POLLING');
    expect(receivedTicks[0]!.ltp).toBe(250.5);

    // (c) Simulate HTTP 429 (UDAPI10005) -> doubles poll interval with jitter, logs warning, never crashes!
    const beforePollMs = hub.diagnostics().pollIntervalMs;
    simulate429 = true;
    await hub.pollHttpOnce();
    expect(hub.diagnostics().http429Count).toBeGreaterThanOrEqual(1);
    expect(hub.diagnostics().pollIntervalMs).toBeGreaterThanOrEqual(beforePollMs * 2);
    expect(warnings.some((w) => (w as { kind?: string }).kind === 'HTTP_429_BACKOFF')).toBe(true);
    simulate429 = false;

    // (d) Simulate WS restoration: wait for recovery probe to open a new WS feed, then feed 10s of clean WS ticks
    await new Promise((r) => setTimeout(r, 80));
    const recoveryFeed = createdFeeds[createdFeeds.length - 1]!;
    expect(recoveryFeed.isConnected).toBe(true);

    recoveryFeed.emit('tick', { instrumentKey: 'NSE_EQ|K0', ltp: 251, ts: clock.ms() });
    expect(hub.diagnostics().mode).toBe('HTTP_POLLING'); // Still shadow-verifying (< 10s)
    clock.advance(10_500);
    recoveryFeed.emit('tick', { instrumentKey: 'NSE_EQ|K0', ltp: 252, ts: clock.ms() });

    expect(hub.diagnostics().mode).toBe('WS_LIVE');
    expect(hub.diagnostics().recoveryCount).toBe(1);
    hub.stop();
  });

  it('(e) enforces combined LIVE orders strictly under 10 req/sec SEBI cap across all 3 engines', async () => {
    const clock = new FixedClock(new Date('2026-12-01T05:30:00Z'));
    const orderLimiter = new OrderRateLimiter(clock);

    // Fill all 7 safe slots across all 3 engines combined in the current second
    await orderLimiter.acquire('equity');
    await orderLimiter.acquire('equity');
    await orderLimiter.acquire('fno');
    await orderLimiter.acquire('fno');
    await orderLimiter.acquire('commodities');
    await orderLimiter.acquire('commodities');
    await orderLimiter.acquire('equity');

    const snap = orderLimiter.snapshot();
    expect(snap.opsCurrent).toBe(7);
    expect(snap.opsCurrent).toBeLessThan(10);
    expect(snap.opsRegulatoryLimit).toBe(10);
    // 8th order in the same second MUST wait (delayMs > 0), guaranteeing < 10 req/sec SEBI compliance!
    expect(orderLimiter.delayMs()).toBeGreaterThan(0);

    const tag = OrderRateLimiter.buildTag('commodities', 'MCX_US_SESSION_ORB');
    expect(tag.tag.length).toBeLessThanOrEqual(20);
    expect(tag.algoName.startsWith('TF_MCX_')).toBe(true);
  });
});
