import { EventEmitter } from 'node:events';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import protobuf from 'protobufjs';
import WebSocket from 'ws';
import type { Tick, Clock } from '@tradeforger/core';
import { closeSocket, isRefusal, refusalBackoffMs } from './socket.ts';

export type FeedMode = 'ltpc' | 'full' | 'option_greeks' | 'full_d30';

/**
 * Standard-tier subscription ceilings. Exceeding them silently degrades the
 * feed rather than erroring, so the manager enforces them client-side.
 */
export const INSTRUMENT_LIMITS: Record<FeedMode, number> = {
  ltpc: 5000,
  option_greeks: 3000,
  full: 2000,
  full_d30: 0, // Upstox Plus only
};

/**
 * Standard tier allows 2 WebSocket connections per user TOTAL. The engine needs
 * one for market data and one for the portfolio feed — that is both of them.
 * Nothing else in the system may open one.
 */
export const MAX_CONNECTIONS = 2;

interface DecodedQuote {
  readonly bidQ?: string | number;
  readonly bidP?: number;
  readonly askQ?: string | number;
  readonly askP?: number;
}

interface DecodedGreeks {
  readonly delta?: number;
  readonly theta?: number;
  readonly gamma?: number;
  readonly vega?: number;
}

interface Decoded {
  type?: string;
  feeds?: Record<string, {
    ltpc?: { ltp?: number; ltt?: string | number; ltq?: string | number; cp?: number };
    firstLevelWithGreeks?: {
      ltpc?: { ltp?: number; ltt?: string | number; ltq?: string | number; cp?: number };
      firstDepth?: DecodedQuote;
      optionGreeks?: DecodedGreeks;
      vtt?: string | number;
      oi?: number;
      iv?: number;
    };
    fullFeed?: {
      marketFF?: {
        ltpc?: { ltp?: number; ltq?: string | number; cp?: number };
        marketLevel?: { bidAskQuote?: DecodedQuote[] };
        optionGreeks?: DecodedGreeks;
        vtt?: string | number;
        oi?: number;
        iv?: number;
        atp?: number;
      };
      indexFF?: { ltpc?: { ltp?: number; ltq?: string | number; cp?: number } };
    };
  }>;
  currentTs?: string | number;
}

export interface MarketFeedEvents {
  tick: (t: Tick) => void;
  status: (s: string) => void;
  open: () => void;
  close: (code: number, reason: string) => void;
  error: (e: Error) => void;
}

/**
 * Upstox V3 market data feed (Protobuf + binary subscription frames).
 */
export class MarketFeed extends EventEmitter {
  private ws: WebSocket | null = null;
  private root: protobuf.Root | null = null;
  private responseType: protobuf.Type | null = null;
  private readonly subscriptions = new Map<string, FeedMode>();
  private reconnects = 0;
  private reconnecting = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private closing = false;
  private epoch = 0;
  private connecting: Promise<void> | null = null;
  private readonly clock: Clock;
  private readonly getUrl: () => Promise<string>;
  private readonly autoReconnect: boolean;
  private lastTickMs: number | null = null;
  private lastCloseAbnormal = false;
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

  /** Milliseconds since the last tick — the feed-staleness breaker reads this. */
  staleness(): number | null {
    return this.lastTickMs === null ? null : this.clock.ms() - this.lastTickMs;
  }

  /** Update the last-tick timestamp (used when ticks are ingested via fallback or poller). */
  recordTick(ms: number = this.clock.ms()): void {
    this.lastTickMs = ms;
  }

  get isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnecting = false;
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

  private loadProto(): protobuf.Type {
    if (this.responseType) return this.responseType;
    const file = join(dirname(fileURLToPath(import.meta.url)), 'MarketDataFeedV3.proto');
    this.root = protobuf.loadSync(file);
    this.responseType = this.root.lookupType(
      'com.upstox.marketdatafeederv3udapi.rpc.proto.FeedResponse',
    );
    return this.responseType;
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

      const type = this.loadProto();
      const url = await this.getUrl();
      if (this.closing || myEpoch !== this.epoch) return;

      const ws = new WebSocket(url, { followRedirects: true });
      ws.binaryType = 'nodebuffer';
      this.ws = ws;

      ws.on('open', () => {
        if (this.ws !== ws || myEpoch !== this.epoch) return;
        this.reconnects = 0;
        this.refusals = 0;
        this.refusedUntilMs = null;
        this.lastCloseAbnormal = false;
        this.emit('open');
        if (this.subscriptions.size > 0) this.resubscribe();
      });

      ws.on('message', (data: Buffer) => {
        if (this.ws !== ws || myEpoch !== this.epoch) return;
        try {
          const decoded = type.decode(data);
          // enums: String ensures FeedResponse.type decodes as 'live_feed'/'initial_feed' instead of 1/0.
          const obj = type.toObject(decoded, { longs: String, enums: String, defaults: true }) as Decoded;
          this.handle(obj);
        } catch (e) {
          this.emit('error', e instanceof Error ? e : new Error(String(e)));
        }
      });

      ws.on('close', (code: number, reason: Buffer) => {
        if (this.ws !== ws || myEpoch !== this.epoch) return;
        this.ws = null;
        if (code === 1006 || code === 1011 || code === 1012 || code === 1013) this.lastCloseAbnormal = true;
        this.emit('close', code, reason.toString());
        if (!this.closing && this.autoReconnect) void this.scheduleReconnect();
      });

      ws.on('error', (e: Error) => {
        if (this.ws !== ws || myEpoch !== this.epoch) return;
        // The handshake error arrives before 'close', so the reconnect it schedules already waits.
        if (isRefusal(e)) this.noteRefusal();
        if (/Unexpected server response: (502|503|504)\b/.test(e.message)) this.lastCloseAbnormal = true;
        this.emit('error', e);
      });
    })().finally(() => {
      if (this.connecting === run) this.connecting = null;
    });
    this.connecting = run;
    return run;
  }

  private handle(msg: Decoded): void {
    if (msg.type && msg.type !== 'live_feed' && msg.type !== 'initial_feed') {
      this.emit('status', msg.type);
    }
    const ts = msg.currentTs ? Number(msg.currentTs) : this.clock.ms();

    for (const [instrumentKey, feed] of Object.entries(msg.feeds ?? {})) {
      const mff = feed.fullFeed?.marketFF;
      const flg = feed.firstLevelWithGreeks;
      const ltpc = feed.ltpc ?? flg?.ltpc ?? mff?.ltpc ?? feed.fullFeed?.indexFF?.ltpc;
      if (!ltpc?.ltp) continue;

      const bestDepth = flg?.firstDepth ?? mff?.marketLevel?.bidAskQuote?.[0];
      const greeks = flg?.optionGreeks ?? mff?.optionGreeks;
      const volRaw = flg?.vtt ?? mff?.vtt;
      const oi = flg?.oi ?? mff?.oi;
      const iv = flg?.iv ?? mff?.iv;

      const tick: Tick = {
        instrumentKey,
        ltp: ltpc.ltp,
        ...(ltpc.ltq !== undefined ? { ltq: Number(ltpc.ltq) } : {}),
        ...(volRaw !== undefined ? { volume: Number(volRaw) } : {}),
        ...(ltpc.cp !== undefined ? { close: ltpc.cp } : {}),
        ...(bestDepth?.bidP ? { bid: bestDepth.bidP } : {}),
        ...(bestDepth?.askP ? { ask: bestDepth.askP } : {}),
        ...(bestDepth?.bidQ !== undefined ? { bidQty: Number(bestDepth.bidQ) } : {}),
        ...(bestDepth?.askQ !== undefined ? { askQty: Number(bestDepth.askQ) } : {}),
        ...(oi !== undefined && oi !== 0 ? { oi } : {}),
        ...(iv !== undefined && iv !== 0 ? { iv } : {}),
        ...(greeks?.delta !== undefined ? { delta: greeks.delta } : {}),
        ...(greeks?.gamma !== undefined ? { gamma: greeks.gamma } : {}),
        ...(greeks?.theta !== undefined ? { theta: greeks.theta } : {}),
        ...(greeks?.vega !== undefined ? { vega: greeks.vega } : {}),
        ...(mff?.atp !== undefined && mff.atp !== 0 ? { atp: mff.atp } : {}),
        source: 'WS',
        ts,
      };
      this.lastTickMs = this.clock.ms();
      this.emit('tick', tick);
    }
  }

  /** Subscription messages MUST be binary; Upstox ignores text frames. Chunks <=500 keys per frame. */
  private send(method: 'sub' | 'unsub' | 'change_mode', mode: FeedMode, keys: string[]): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || keys.length === 0) return;
    const CHUNK = 500;
    for (let i = 0; i < keys.length; i += CHUNK) {
      const slice = keys.slice(i, i + CHUNK);
      const payload = {
        guid: `tf-${this.clock.ms()}-${i}`,
        method,
        data: { mode, instrumentKeys: slice },
      };
      this.ws.send(Buffer.from(JSON.stringify(payload)));
    }
  }

  /** Switch already-subscribed keys to a new FeedMode without unsubscribe/resubscribe churn. */
  changeMode(keys: readonly string[], mode: FeedMode): string[] {
    const changed: string[] = [];
    for (const k of keys) {
      const prev = this.subscriptions.get(k);
      if (prev && prev !== mode) {
        this.subscriptions.set(k, mode);
        changed.push(k);
      }
    }
    if (changed.length > 0) this.send('change_mode', mode, changed);
    return changed;
  }

  subscribe(keys: readonly string[], mode: FeedMode = 'full'): { accepted: string[]; rejected: string[] } {
    const limit = INSTRUMENT_LIMITS[mode];
    const current = [...this.subscriptions.values()].filter((m) => m === mode).length;
    const room = Math.max(0, limit - current);

    const fresh = keys.filter((k) => this.subscriptions.get(k) !== mode);
    const already = keys.filter((k) => this.subscriptions.get(k) === mode);
    const acceptedNew = fresh.slice(0, room);
    const rejected = fresh.slice(room);

    const toUpgrade: string[] = [];
    const toSub: string[] = [];
    for (const k of acceptedNew) {
      const existing = this.subscriptions.get(k);
      this.subscriptions.set(k, mode);
      if (existing && existing !== mode) toUpgrade.push(k);
      else toSub.push(k);
    }
    if (toSub.length > 0) this.send('sub', mode, toSub);
    if (toUpgrade.length > 0) this.send('change_mode', mode, toUpgrade);
    return { accepted: [...already, ...acceptedNew], rejected: [...rejected] };
  }

  unsubscribe(keys: readonly string[]): void {
    const byMode = new Map<FeedMode, string[]>();
    for (const k of keys) {
      const mode = this.subscriptions.get(k);
      if (!mode) continue;
      this.subscriptions.delete(k);
      const list = byMode.get(mode) ?? [];
      list.push(k);
      byMode.set(mode, list);
    }
    for (const [mode, list] of byMode) this.send('unsub', mode, list);
  }

  private resubscribe(): void {
    const byMode = new Map<FeedMode, string[]>();
    for (const [key, mode] of this.subscriptions) {
      const list = byMode.get(mode) ?? [];
      list.push(key);
      byMode.set(mode, list);
    }
    for (const [mode, keys] of byMode) this.send('sub', mode, keys);
  }

  private async scheduleReconnect(): Promise<void> {
    if (this.reconnecting || this.closing) return;
    const myEpoch = this.epoch;
    this.reconnecting = true;
    this.reconnects += 1;
    // After an abnormal drop (1006) or gateway restart (502/503/504), wait at least 10s so Upstox's
    // feeder gateway releases the dropped slot instead of leaking both slots during rolling restarts.
    const floorMs = this.lastCloseAbnormal ? 10_000 : 0;
    const delay = Math.max(floorMs, Math.min(1000 * 2 ** this.reconnects, 30_000), this.refusalWaitMs());
    await new Promise<void>((r) => {
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        r();
      }, delay);
    });
    this.reconnecting = false;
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

  /**
   * Drop the current socket and connect afresh. While Upstox is refusing us
   * (see `refusalWaitMs`) an unforced call does nothing — the scheduled retry
   * comes when the backoff ends. `force` is for an operator's retry or a new
   * token, either of which may have fixed the refusal.
   */
  async reconnect(opts: { readonly force?: boolean } = {}): Promise<void> {
    if (!opts.force && this.refusalWaitMs() > 0) return;
    if (opts.force) this.refusedUntilMs = null;
    this.reconnects = 0;
    this.close();
    this.connecting = null;
    await this.connect();
  }

  /** Every instrument currently subscribed, in any mode. */
  subscribedKeys(): string[] {
    return [...this.subscriptions.keys()];
  }

  get subscribedCount(): number {
    return this.subscriptions.size;
  }

  subscriptionCountsByMode(): Record<'ltpc' | 'full' | 'option_greeks', number> {
    const out = { ltpc: 0, full: 0, option_greeks: 0 };
    for (const mode of this.subscriptions.values()) {
      if (mode === 'ltpc' || mode === 'full' || mode === 'option_greeks') out[mode] += 1;
    }
    return out;
  }
}
