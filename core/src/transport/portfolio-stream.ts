import { EventEmitter } from 'node:events';
import { type Clock, SystemClock, type Result } from '@tradeforger/core';
import {
  PortfolioFeed,
  type OrderUpdate,
  type GttUpdate,
  type PositionUpdate,
} from '@tradeforger/feed';
import type { OrderBookEntry, PositionEntry, UpstoxError } from '@tradeforger/upstox';
import type { RestRateLimiter } from './rest-rate-limiter.ts';

export interface PortfolioClientLike {
  portfolioFeedUrl(): Promise<Result<string, UpstoxError>>;
  orderBook(): Promise<Result<OrderBookEntry[], UpstoxError>>;
  positions(): Promise<Result<PositionEntry[], UpstoxError>>;
}

export interface PortfolioStreamOptions {
  readonly client: PortfolioClientLike;
  readonly restLimiter: RestRateLimiter;
  readonly clock?: Clock;
  readonly hasPendingLiveOrders?: () => boolean;
  readonly activePollMs?: number;
  readonly idlePollMs?: number;
  readonly createFeed?: (getUrl: () => Promise<string>, clock: Clock) => PortfolioFeed;
}

export interface PortfolioTransportStatus {
  readonly mode: 'WS_LIVE' | 'HTTP_POLLING' | 'IDLE';
  readonly wsConnected: boolean;
  readonly lastEventMs: number | null;
  readonly httpPolls: number;
}

/**
 * Shared Portfolio Stream Manager (1 WS connection + Automatic HTTP Fallback).
 *
 * Uses 1 Portfolio Stream WS (`GET /v2/feed/portfolio-stream-feed/authorize`) for instant
 * LIVE order fills/rejections. Whenever WS is unavailable or disconnected, automatically
 * falls back to polling `/v2/order/retrieve-all` and `/v2/portfolio/short-term-positions`
 * every 3–5s while LIVE orders are open/pending, relaxing to 15s when idle.
 */
export class PortfolioStreamManager extends EventEmitter {
  private readonly client: PortfolioClientLike;
  private readonly restLimiter: RestRateLimiter;
  private readonly clock: Clock;
  private readonly hasPendingLiveOrders: () => boolean;
  private readonly activePollMs: number;
  private readonly idlePollMs: number;
  private readonly createFeed: (getUrl: () => Promise<string>, clock: Clock) => PortfolioFeed;

  private feed: PortfolioFeed | null = null;
  private started = false;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private lastEventMs: number | null = null;
  private httpPolls = 0;
  private readonly seenOrderStates = new Map<string, string>();

  constructor(opts: PortfolioStreamOptions) {
    super();
    this.client = opts.client;
    this.restLimiter = opts.restLimiter;
    this.clock = opts.clock ?? SystemClock;
    this.hasPendingLiveOrders = opts.hasPendingLiveOrders ?? (() => false);
    this.activePollMs = opts.activePollMs ?? 4_000;
    this.idlePollMs = opts.idlePollMs ?? 15_000;
    this.createFeed = opts.createFeed ?? ((getUrl, clock) => new PortfolioFeed(getUrl, clock));
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    await this.connectWs();
  }

  /** Cleanly reconnects after Upstox OAuth/webhook token refresh (fixes stuck portfolioFeedStarted bug). */
  async reconnect(): Promise<void> {
    this.started = true;
    this.stopPoll();
    this.teardownWs();
    await this.connectWs();
  }

  stop(): void {
    this.started = false;
    this.stopPoll();
    this.teardownWs();
  }

  status(): PortfolioTransportStatus {
    return {
      mode: !this.started ? 'IDLE' : this.feed?.isConnected ? 'WS_LIVE' : 'HTTP_POLLING',
      wsConnected: this.feed?.isConnected ?? false,
      lastEventMs: this.lastEventMs,
      httpPolls: this.httpPolls,
    };
  }

  async pollHttpOnce(): Promise<void> {
    if (!this.restLimiter.hasPollingHeadroom(10)) return;
    this.httpPolls += 1;

    await this.restLimiter.acquire();
    const ob = await this.client.orderBook();
    if (ob.ok) {
      this.lastEventMs = this.clock.ms();
      for (const o of ob.value) {
        const key = `${o.order_id}:${o.status}:${o.filled_quantity ?? 0}`;
        if (this.seenOrderStates.get(o.order_id) === key) continue;
        this.seenOrderStates.set(o.order_id, key);
        const update: OrderUpdate = {
          update_type: 'order',
          order_id: o.order_id,
          status: o.status,
          ...(o.instrument_token ? { instrument_token: o.instrument_token } : {}),
          ...(o.tag ? { tag: o.tag } : {}),
          ...(o.filled_quantity != null ? { filled_quantity: o.filled_quantity } : {}),
          ...(o.quantity != null ? { quantity: o.quantity } : {}),
          ...(o.average_price != null ? { average_price: o.average_price } : {}),
          ...(o.transaction_type ? { transaction_type: o.transaction_type } : {}),
        };
        this.emit('order', update);
      }
    }

    await this.restLimiter.acquire();
    const pos = await this.client.positions();
    if (pos.ok) {
      this.lastEventMs = this.clock.ms();
      this.emit('positionsSnapshot', pos.value);
    }
  }

  private async connectWs(): Promise<void> {
    this.teardownWs();
    const feed = this.createFeed(async () => {
      const r = await this.client.portfolioFeedUrl();
      if (!r.ok) throw new Error(r.error.message);
      return r.value;
    }, this.clock);
    this.feed = feed;

    feed.on('open', () => {
      if (this.feed !== feed) return;
      this.lastEventMs = this.clock.ms();
      this.stopPoll();
      this.emit('transport', { mode: 'WS_LIVE', at: this.lastEventMs });
    });

    feed.on('order', (o: OrderUpdate) => {
      this.lastEventMs = this.clock.ms();
      this.emit('order', o);
    });
    feed.on('gtt', (g: GttUpdate) => {
      this.lastEventMs = this.clock.ms();
      this.emit('gtt', g);
    });
    feed.on('position', (p: PositionUpdate) => {
      this.lastEventMs = this.clock.ms();
      this.emit('position', p);
    });
    feed.on('close', () => {
      if (this.feed !== feed) return;
      this.startFallbackPoll();
    });
    feed.on('error', () => {
      if (this.feed !== feed) return;
      this.startFallbackPoll();
    });

    try {
      await feed.connect();
    } catch {
      this.startFallbackPoll();
    }
  }

  private startFallbackPoll(): void {
    if (!this.started || this.pollTimer !== null) return;
    this.emit('transport', { mode: 'HTTP_POLLING', at: this.clock.ms() });
    const run = async () => {
      this.pollTimer = null;
      if (!this.started || this.feed?.isConnected) return;
      await this.pollHttpOnce();
      if (this.started && !this.feed?.isConnected) {
        const nextMs = this.hasPendingLiveOrders() ? this.activePollMs : this.idlePollMs;
        this.pollTimer = setTimeout(() => { void run(); }, nextMs);
      }
    };
    this.pollTimer = setTimeout(() => { void run(); }, 0);
  }

  private stopPoll(): void {
    if (this.pollTimer !== null) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private teardownWs(): void {
    if (!this.feed) return;
    const f = this.feed;
    this.feed = null;
    f.removeAllListeners();
    f.close();
  }
}
