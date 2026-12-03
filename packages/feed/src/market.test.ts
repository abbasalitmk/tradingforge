import { EventEmitter } from 'node:events';
import { describe, it, expect, vi } from 'vitest';
import { FixedClock } from '@tradeforger/core';

const created: MockWs[] = [];

class MockWs extends EventEmitter {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  /** Like the real ws: CONNECTING until the handshake completes ('open'). */
  readyState = MockWs.CONNECTING;
  closedGracefully = false;
  /** Hold the close handshake open (the server has not answered yet). */
  holdClose = false;
  binaryType = 'nodebuffer';
  terminated = false;
  sent: Buffer[] = [];
  url: string;
  constructor(url: string) {
    super();
    this.url = url;
    created.push(this);
  }
  send(data: Buffer): void {
    this.sent.push(data);
  }
  terminate(): void {
    this.terminated = true;
    // As the real ws does: terminating a socket that never opened emits
    // 'error' on the next tick.
    if (!this.opened) process.nextTick(() => this.emit('error', new Error('WebSocket was closed before the connection was established')));
    this.readyState = MockWs.CLOSED;
  }
  opened = false;
  override emit(event: string | symbol, ...args: unknown[]): boolean {
    if (event === 'open') {
      this.opened = true;
      this.readyState = MockWs.OPEN;
    }
    return super.emit(event, ...args);
  }
  /** A close frame: the server answers and 'close' follows, unless held. */
  close(): void {
    this.closedGracefully = true;
    this.readyState = MockWs.CLOSING;
    if (!this.holdClose) this.finishClose();
  }
  finishClose(): void {
    process.nextTick(() => {
      this.readyState = MockWs.CLOSED;
      this.emit('close', 1000, Buffer.from(''));
    });
  }
}

vi.mock('ws', () => ({ default: MockWs }));

describe('MarketFeed connection lifecycle', () => {
  it('tears down superseded WebSockets cleanly without zombie leaks', async () => {
    const { MarketFeed } = await import('./market.ts');
    created.length = 0;

    let seq = 0;
    let resolveFirst!: (u: string) => void;
    const getUrl = () => {
      seq++;
      if (seq === 1) return new Promise<string>((r) => { resolveFirst = r; });
      return Promise.resolve(`wss://mock/${seq}`);
    };

    const clock = new FixedClock(new Date('2026-11-25T05:00:00Z'));
    let opens = 0;
    let closes = 0;
    const feed = new MarketFeed(getUrl, clock);
    feed.on('open', () => { opens++; });
    feed.on('close', () => { closes++; });

    // Start a connect, then supersede it via reconnect() before it asks for a URL:
    // the superseded attempt stops without spending an authorize call.
    const p1 = feed.connect();
    const p2 = feed.reconnect();
    await new Promise((r) => setTimeout(r, 0));
    resolveFirst('wss://mock/1');
    await Promise.all([p1, p2]);

    // Only the newer attempt asked for a URL and built a socket
    expect(seq).toBe(1);
    expect(created).toHaveLength(1);
    const activeWs = created[0]!;
    expect(activeWs.url).toBe('wss://mock/1');

    activeWs.emit('open');
    expect(feed.isConnected).toBe(true);
    expect(opens).toBe(1);

    // Reconnecting closes the open socket with a close frame (freeing Upstox's slot) before opening the next
    await feed.reconnect();
    expect(activeWs.closedGracefully).toBe(true);
    expect(activeWs.terminated).toBe(false);
    expect(created).toHaveLength(2);
    expect(closes).toBe(0);

    created[1]!.emit('open');
    expect(opens).toBe(2);

    await feed.closeGracefully();
    expect(created[1]!.closedGracefully).toBe(true);
    expect(feed.isConnected).toBe(false);
  });

  it('survives a reconnect while the previous socket is still connecting', async () => {
    const { MarketFeed } = await import('./market.ts');
    created.length = 0;
    const feed = new MarketFeed(() => Promise.resolve('wss://mock/x'), new FixedClock(new Date('2026-11-26T05:00:00Z')));
    await feed.connect();
    const connecting = created[0]!;
    // Arming LIVE during a handshake: reconnect() terminates the CONNECTING socket.
    await feed.reconnect();
    await new Promise((r) => setTimeout(r, 0));
    expect(connecting.terminated).toBe(true);
    expect(connecting.listenerCount('error')).toBeGreaterThan(0);
    feed.close();
  });
});

describe('MarketFeed against Upstox refusals and connection slots', () => {
  const refuse = (ws: MockWs, status = 403): void => {
    ws.emit('error', new Error(`Unexpected server response: ${status}`));
    ws.readyState = MockWs.CLOSED;
    ws.emit('close', 1006, Buffer.from(''));
  };

  it('never opens a second socket before the first one\'s close completes', async () => {
    const { MarketFeed } = await import('./market.ts');
    created.length = 0;
    const feed = new MarketFeed(() => Promise.resolve('wss://mock/s'), new FixedClock(new Date('2026-12-03T05:00:00Z')));
    await feed.connect();
    created[0]!.emit('open');
    created[0]!.holdClose = true;
    const pending = feed.reconnect();
    await new Promise((r) => setTimeout(r, 5));
    expect(created).toHaveLength(1); // still waiting for the server to confirm the close
    created[0]!.finishClose();
    await pending;
    expect(created).toHaveLength(2);
    await feed.closeGracefully();
  });

  it('backs off 5 → 10 minutes after 403s, ignores unforced retries meanwhile, and lets a forced retry through', async () => {
    const { MarketFeed } = await import('./market.ts');
    created.length = 0;
    const clock = new FixedClock(new Date('2026-12-03T05:00:00Z'));
    const feed = new MarketFeed(() => Promise.resolve('wss://mock/r'), clock);
    feed.on('error', () => {});
    await feed.connect();
    refuse(created[0]!);
    expect(feed.refusalWaitMs()).toBe(5 * 60_000);

    // The recovery probe, a dashboard refresh…: no new socket while backing off.
    await feed.reconnect();
    expect(created).toHaveLength(1);

    // An operator retry (or a new token) goes through; a second refusal doubles the wait.
    await feed.reconnect({ force: true });
    expect(created).toHaveLength(2);
    refuse(created[1]!);
    expect(feed.refusalWaitMs()).toBe(10 * 60_000);

    // Once a socket opens, the backoff is forgotten.
    await feed.reconnect({ force: true });
    created[2]!.emit('open');
    expect(feed.refusalWaitMs()).toBe(0);
    await feed.closeGracefully();
  });

  it('treats a network drop as a blip, not a refusal', async () => {
    const { MarketFeed } = await import('./market.ts');
    created.length = 0;
    const feed = new MarketFeed(() => Promise.resolve('wss://mock/n'), new FixedClock(new Date('2026-12-03T05:00:00Z')));
    feed.on('error', () => {});
    await feed.connect();
    created[0]!.emit('open');
    created[0]!.emit('error', new Error('read ECONNRESET'));
    expect(feed.refusalWaitMs()).toBe(0);
    await feed.closeGracefully();
  });
});

describe('socket helpers', () => {
  it('recognises refusals and escalates the backoff to 15 minutes', async () => {
    const { isRefusal, refusalBackoffMs } = await import('./socket.ts');
    expect(isRefusal(new Error('Unexpected server response: 403'))).toBe(true);
    expect(isRefusal(new Error('Unexpected server response: 429'))).toBe(true);
    expect(isRefusal(new Error('TOKEN_INVALID: Invalid token used to access API'))).toBe(true);
    expect(isRefusal(new Error('Unexpected server response: 503'))).toBe(false);
    expect(isRefusal(new Error('read ECONNRESET'))).toBe(false);
    expect([1, 2, 3, 9].map(refusalBackoffMs)).toEqual([300_000, 600_000, 900_000, 900_000]);
  });
});
