import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { z } from 'zod';
import type { Clock } from '@tradeforger/core';
import { closeSocket, isRefusal, refusalBackoffMs } from './socket.ts';

export const orderUpdate = z.object({
  update_type: z.literal('order').optional(),
  order_id: z.string(),
  status: z.string(),
  instrument_token: z.string().optional(),
  instrument_key: z.string().optional(),
  tag: z.string().optional(),
  filled_quantity: z.coerce.number().optional(),
  quantity: z.coerce.number().optional(),
  average_price: z.coerce.number().optional(),
  transaction_type: z.string().optional(),
  order_type: z.string().optional(),
  status_message: z.string().optional(),
}).passthrough();

export const gttUpdate = z.object({
  update_type: z.literal('gtt_order'),
  gtt_order_id: z.string(),
  status: z.string().optional(),
  instrument_token: z.string().optional(),
}).passthrough();

export const positionUpdate = z.object({
  update_type: z.literal('position'),
  instrument_token: z.string().optional(),
  instrument_key: z.string().optional(),
  exchange: z.string().optional(),
  product: z.string().optional(),
  quantity: z.coerce.number().optional(),
  average_price: z.coerce.number().optional(),
  last_price: z.coerce.number().optional(),
}).passthrough();

export const holdingUpdate = z.object({
  update_type: z.literal('holding'),
  instrument_token: z.string().optional(),
  isin: z.string().optional(),
  quantity: z.coerce.number().optional(),
}).passthrough();

export type OrderUpdate = z.infer<typeof orderUpdate>;
export type GttUpdate = z.infer<typeof gttUpdate>;
export type PositionUpdate = z.infer<typeof positionUpdate>;
export type HoldingUpdate = z.infer<typeof holdingUpdate>;

export const TERMINAL_STATUSES = new Set(['complete', 'rejected', 'cancelled']);

/**
 * Upstox portfolio stream — order, GTT, position and holding updates as JSON.
 * Hardened with epoch guards, CONNECTING error swallow, cancellable timers,
 * staleness tracking, and clean reconnect() on token refresh.
 */
export class PortfolioFeed extends EventEmitter {
  private ws: WebSocket | null = null;
  private closing = false;
  private reconnects = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private epoch = 0;
  private connecting: Promise<void> | null = null;
  private lastMessageMs: number | null = null;
  private readonly getUrl: () => Promise<string>;
  private readonly clock: Clock;
  private readonly autoReconnect: boolean;
  /** Consecutive refusals by Upstox (401/403/429); reset when a socket opens. */
  private refusals = 0;
  private refusedUntilMs: number | null = null;
  /** The previous socket's close handshake; a new socket never opens before it settles. */
  private pendingClose: Promise<void> = Promise.resolve();

  constructor(getUrl: () => Promise<string>, clock: Clock, opts: { autoReconnect?: boolean } = {}) {
    super();
    this.getUrl = getUrl;
    this.clock = clock;
    this.autoReconnect = opts.autoReconnect ?? true;
  }

  get isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  staleness(): number | null {
    return this.lastMessageMs === null ? null : this.clock.ms() - this.lastMessageMs;
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  /** Milliseconds left before Upstox may be asked again after a refusal; 0 when not backing off. */
  refusalWaitMs(): number {
    return this.refusedUntilMs === null ? 0 : Math.max(0, this.refusedUntilMs - this.clock.ms());
  }

  private noteRefusal(): void {
    this.refusals += 1;
    this.refusedUntilMs = this.clock.ms() + refusalBackoffMs(this.refusals);
  }

  /** Close `ws` gracefully in the background; the next connect waits for it. */
  private retire(ws: WebSocket | null): void {
    if (ws) this.pendingClose = closeSocket(ws);
  }

  async connect(): Promise<void> {
    if (this.connecting) return this.connecting;
    const myEpoch = ++this.epoch;
    this.closing = false;
    this.clearReconnectTimer();

    const run = (async () => {
      const old = this.ws;
      this.ws = null;
      this.retire(old);
      // One socket at a time: Upstox counts a connection until its close completes.
      await this.pendingClose;
      if (this.closing || myEpoch !== this.epoch) return;

      const url = await this.getUrl();
      if (this.closing || myEpoch !== this.epoch) return;

      const ws = new WebSocket(url, { followRedirects: true });
      this.ws = ws;

      ws.on('open', () => {
        if (this.ws !== ws || myEpoch !== this.epoch) return;
        this.reconnects = 0;
        this.refusals = 0;
        this.refusedUntilMs = null;
        this.lastMessageMs = this.clock.ms();
        this.emit('open');
      });

      ws.on('message', (data: Buffer) => {
        if (this.ws !== ws || myEpoch !== this.epoch) return;
        this.lastMessageMs = this.clock.ms();
        let parsed: unknown;
        try {
          parsed = JSON.parse(data.toString());
        } catch {
          return;
        }
        this.route(parsed);
      });

      ws.on('close', (code: number, reason: Buffer) => {
        if (this.ws !== ws || myEpoch !== this.epoch) return;
        this.ws = null;
        this.emit('close', code, reason.toString());
        if (!this.closing && this.autoReconnect) void this.scheduleReconnect();
      });

      ws.on('error', (e: Error) => {
        if (this.ws !== ws || myEpoch !== this.epoch) return;
        if (isRefusal(e)) this.noteRefusal();
        this.emit('error', e);
      });
    })().finally(() => {
      if (this.connecting === run) this.connecting = null;
    });

    this.connecting = run;
    return run;
  }

  private route(raw: unknown): void {
    const gtt = gttUpdate.safeParse(raw);
    if (gtt.success) {
      this.emit('gtt', gtt.data);
      return;
    }
    const pos = positionUpdate.safeParse(raw);
    if (pos.success) {
      this.emit('position', pos.data);
      return;
    }
    const hold = holdingUpdate.safeParse(raw);
    if (hold.success) {
      this.emit('holding', hold.data);
      return;
    }
    const order = orderUpdate.safeParse(raw);
    if (order.success) {
      this.emit('order', order.data);
      if (TERMINAL_STATUSES.has(order.data.status.toLowerCase())) {
        this.emit('terminal', order.data);
      }
      return;
    }
    this.emit('unknown', raw);
  }

  private async scheduleReconnect(): Promise<void> {
    if (this.closing || this.reconnectTimer !== null) return;
    const myEpoch = this.epoch;
    this.reconnects += 1;
    const delay = Math.max(Math.min(1000 * 2 ** this.reconnects, 30_000), this.refusalWaitMs());
    await new Promise<void>((r) => {
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        r();
      }, delay);
    });
    if (this.closing || myEpoch !== this.epoch) return;
    try {
      await this.connect();
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      if (isRefusal(err)) this.noteRefusal();
      this.emit('error', err);
      void this.scheduleReconnect();
    }
  }

  close(): void {
    this.closing = true;
    this.epoch++;
    this.clearReconnectTimer();
    const old = this.ws;
    this.ws = null;
    this.retire(old);
  }

  /** Close and wait for the close handshake (bounded), e.g. before the process exits. */
  async closeGracefully(): Promise<void> {
    this.close();
    await this.pendingClose;
  }

  /** As `MarketFeed.reconnect`: unforced calls wait out a refusal backoff. */
  async reconnect(opts: { readonly force?: boolean } = {}): Promise<void> {
    if (!opts.force && this.refusalWaitMs() > 0) return;
    if (opts.force) this.refusedUntilMs = null;
    this.reconnects = 0;
    this.close();
    this.connecting = null;
    await this.connect();
  }
}
