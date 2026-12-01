import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { z } from 'zod';
import type { Clock } from '@tradeforger/core';

/**
 * Order update from the portfolio stream.
 *
 * This is the AUTHORITATIVE fill source. Unlike the webhook path, this arrives
 * over a connection we opened and authenticated with our own bearer token, so
 * it is trustworthy in a way an unauthenticated POST is not.
 */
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

/** Terminal order states — nothing further will arrive for these. */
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

  private detachSocket(ws: WebSocket | null): void {
    if (!ws) return;
    ws.removeAllListeners();
    ws.on('error', () => {});
    try {
      ws.terminate();
    } catch {
      try { ws.close(); } catch { /* ignore */ }
    }
  }

  async connect(): Promise<void> {
    if (this.connecting) return this.connecting;
    const myEpoch = ++this.epoch;
    this.closing = false;
    this.clearReconnectTimer();

    const run = (async () => {
      const old = this.ws;
      this.ws = null;
      this.detachSocket(old);

      const url = await this.getUrl();
      if (this.closing || myEpoch !== this.epoch) return;

      const ws = new WebSocket(url, { followRedirects: true });
      this.ws = ws;

      ws.on('open', () => {
        if (this.ws !== ws || myEpoch !== this.epoch) return;
        this.reconnects = 0;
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
          return; // heartbeat or non-JSON frame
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
    const delay = Math.min(1000 * 2 ** this.reconnects, 30_000);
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
      this.emit('error', e instanceof Error ? e : new Error(String(e)));
      void this.scheduleReconnect();
    }
  }

  close(): void {
    this.closing = true;
    this.epoch++;
    this.clearReconnectTimer();
    const old = this.ws;
    this.ws = null;
    this.detachSocket(old);
  }

  async reconnect(): Promise<void> {
    this.reconnects = 0;
    this.close();
    this.connecting = null;
    await this.connect();
  }
}
