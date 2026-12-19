import { afterEach, describe, expect, it } from 'vitest';
import { FixedClock, err, ok, type Candle } from '@tradeforger/core';
import { UpstoxError, type UsOrder } from '@tradeforger/upstox';
import type { HybridSetup } from '@tradeforger/strategy';
import {
  DEFAULT_US_CONFIG,
  UsEngine,
  liveStrategySet,
  screenSetup,
  sizeUsTrade,
  type UsAccountApi,
  type UsCandidate,
  type UsScreenContext,
} from './engine.ts';
import { UsLiveBroker, type UsOrderApi } from './broker.ts';
import { MemoryUsStore } from './store.ts';
import type { UsMarketData } from './data.ts';
import { parseYahooChart } from './data.ts';
import { usInstrument } from './universe.ts';

// Friday 18 Dec 2026, 10:00 New York (EST).
const T0 = Date.parse('2026-12-18T15:00:00Z');

function setup(over: Partial<HybridSetup> = {}): HybridSetup {
  return {
    instrumentKey: 'US_EQ|AAPL', symbol: 'AAPL', style: 'INTRADAY', side: 'BUY',
    entry: 100, stopLoss: 99, target: 102, rewardRisk: 2, quality: 75,
    primaryStrategyId: 'ORB_SUPERTREND', agreeing: [], conflicting: [], votes: [], reasons: ['test'], generatedAt: T0,
    ...over,
  };
}

function fakeData(): UsMarketData & { calls: number } {
  return {
    name: 'yahoo',
    lastError: null,
    calls: 0,
    async bars5m() { this.calls++; return new Map<string, Candle[]>(); },
    async daily() { this.calls++; return new Map<string, Candle[]>(); },
    async quotes() { this.calls++; return new Map(); },
  };
}

const engines: UsEngine[] = [];
function makeEngine(opts: { api?: UsAccountApi | null } = {}) {
  const clock = new FixedClock(new Date(T0));
  const store = new MemoryUsStore();
  const data = fakeData();
  const us = new UsEngine({ clock, data, store, api: opts.api ?? null, log: () => {} });
  engines.push(us);
  return { us, clock, store, data };
}
afterEach(() => {
  for (const e of engines.splice(0)) e.stop();
});

const candidate = (s: HybridSetup, tags: string[] = []): UsCandidate => ({
  setup: s, instrument: { ...usInstrument(null, s.symbol), fractionable: true }, blockers: [], tags,
});

const ctx = (over: Partial<UsScreenContext> = {}): UsScreenContext => ({
  broker: 'UPSTOX', cfg: DEFAULT_US_CONFIG, marketSide: 'BUY', dailySide: 'BUY',
  liveWindowBlock: null, sessionBlock: null, liveAllowed: new Set(['ORB_SUPERTREND']), ...over,
});

describe('screenSetup', () => {
  const inst = usInstrument(null, 'AAPL');

  it('passes a clean long in LIVE', () => {
    expect(screenSetup(setup(), inst, ctx())).toEqual({ blockers: [], tags: [] });
  });

  it('LIVE refuses what PAPER takes and tags', () => {
    const x = { marketSide: 'SELL' as const, liveAllowed: new Set<string>(), liveWindowBlock: 'outside entry windows' };
    expect(screenSetup(setup(), inst, ctx(x)).blockers).toHaveLength(3);
    const paper = screenSetup(setup(), inst, ctx({ ...x, broker: 'PAPER' }));
    expect(paper.blockers).toEqual([]);
    expect(paper.tags).toEqual(['MARKET', 'OFF_WINDOW', 'UNRANKED']);
  });

  it('is long-only on both brokers', () => {
    expect(screenSetup(setup({ side: 'SELL' }), inst, ctx({ broker: 'PAPER' })).blockers[0]).toMatch(/long-only/);
  });

  it('applies the looser PAPER floors as hard limits', () => {
    const tight = setup({ stopLoss: 99.9, rewardRisk: 1.3 }); // 0.1% stop
    expect(screenSetup(tight, inst, ctx({ broker: 'PAPER' })).blockers[0]).toMatch(/stop 0.10%/);
    const ok = setup({ stopLoss: 99.7, rewardRisk: 1.3 }); // 0.3% stop: PAPER yes, LIVE no
    expect(screenSetup(ok, inst, ctx({ broker: 'PAPER' })).tags).toEqual(['STOP_FLOOR', 'LOW_RR']);
  });
});

describe('sizeUsTrade', () => {
  const base = { entry: 100, stop: 99, fractionable: true, cfg: DEFAULT_US_CONFIG, broker: 'UPSTOX' as const, capitalUsd: 1_000, roomUsd: 10_000 };

  it('risks riskPct of capital, capped by the position limit', () => {
    // 0.5% of $1000 = $5 risk / $1 per share = 5 shares = $500 = maxPositionUsd.
    expect(sizeUsTrade(base)).toEqual({ quantity: 5, notional: 500, riskUsd: 5 });
    expect(sizeUsTrade({ ...base, capitalUsd: 10_000 })).toMatchObject({ quantity: 5 }); // $500 cap
  });

  it('buys fractions of a fractionable stock and whole shares otherwise', () => {
    expect(sizeUsTrade({ ...base, entry: 300, stop: 297, roomUsd: 200 })).toMatchObject({ quantity: 0.666 });
    expect(sizeUsTrade({ ...base, entry: 300, stop: 297, roomUsd: 200, fractionable: false })).toMatchObject({ reason: expect.stringMatching(/one share/) });
  });

  it('respects the settled-cash room', () => {
    expect(sizeUsTrade({ ...base, roomUsd: 150 })).toMatchObject({ quantity: 1.5 });
    expect(sizeUsTrade({ ...base, roomUsd: 0 })).toHaveProperty('reason');
  });
});

describe('liveStrategySet', () => {
  it('takes the best positive strategies with enough trades', () => {
    const s = (id: string, trades: number, r: number) => ({ strategyId: id, trades, expectancyR: r, winRate: 0.5, netPnl: 0 });
    expect(liveStrategySet([s('A', 10, 0.1), s('B', 2, 0.9), s('C', 5, 0.4), s('D', 9, -0.2)], 10, 3)).toEqual(['C', 'A']);
    expect(liveStrategySet([s('A', 10, 0.1), s('C', 5, 0.4)], 1, 3)).toEqual(['C']);
  });
});

describe('UsEngine PAPER', () => {
  it('enters, stops out at −1R and records the trade', async () => {
    const { us, clock, store } = makeEngine();
    us.setPrice('AAPL', 100);
    const p = await us.enter(candidate(setup()), 'PAPER');
    expect(p?.state).toBe('OPEN');
    expect(p!.quantity).toBeGreaterThan(0);

    clock.advance(60_000);
    us.setPrice('AAPL', 98.9);
    await us.tick();
    await new Promise((r) => setTimeout(r, 0));
    expect(us.openPositions()).toHaveLength(0);
    const t = store.trades[0]!;
    expect(t.mode).toBe('PAPER');
    expect(t.p.exitReason).toBe('STOP');
    expect(t.p.rMultiple!).toBeLessThan(-1);
    expect(t.p.rMultiple!).toBeGreaterThan(-1.3);
  });

  it('trails the stop after +1R and exits on it', async () => {
    const { us, clock, store } = makeEngine();
    us.setPrice('AAPL', 100);
    const p = (await us.enter(candidate(setup({ target: 105, rewardRisk: 5 })), 'PAPER'))!;
    us.setPrice('AAPL', 101.5);
    await us.tick();
    expect(p.stop).toBeGreaterThan(100.5);
    clock.advance(5_000);
    us.setPrice('AAPL', 100.8);
    await us.tick();
    await new Promise((r) => setTimeout(r, 0));
    expect(store.trades[0]!.p.exitReason).toBe('TRAIL');
    expect(store.trades[0]!.p.netPnl).toBeGreaterThan(0);
  });

  it('squares off at 15:45 New York', async () => {
    const { us, clock, store } = makeEngine();
    us.setPrice('AAPL', 100);
    await us.enter(candidate(setup()), 'PAPER');
    clock.set(new Date('2026-12-18T20:45:00Z'));
    us.setPrice('AAPL', 100.5);
    await us.tick();
    await new Promise((r) => setTimeout(r, 0));
    expect(store.trades[0]!.p.exitReason).toBe('EOD');
  });

  it('makes no data calls while powered OFF', async () => {
    const { us, data } = makeEngine();
    expect(us.power).toBe('OFF');
    await us.cycle();
    expect(data.calls).toBe(0);
    expect(us.running).toBe(false);
  });

  it('drains open positions after power OFF, then stops', async () => {
    const { us, store } = makeEngine();
    us.power = 'ON';
    us.setPrice('AAPL', 100);
    await us.enter(candidate(setup()), 'PAPER');
    us.start();
    await us.setPower(false);
    expect(us.status()).toBe('DRAINING');
    expect(us.running).toBe(true);
    us.setPrice('AAPL', 98);
    await us.tick();
    await new Promise((r) => setTimeout(r, 0));
    expect(us.status()).toBe('OFF');
    expect(us.running).toBe(false);
    expect((store.settings as { power: string }).power).toBe('OFF');
  });
});

// ─────────────────────────────── live broker ───────────────────────────────

function fakeApi(o: { placeFails?: UpstoxError; fillQty?: (wanted: number) => number; bookHas?: boolean } = {}) {
  const orders = new Map<string, UsOrder>();
  const calls: string[] = [];
  let seq = 0;
  const api: UsOrderApi & Pick<UsAccountApi, 'funds' | 'holdings' | 'timings'> = {
    async placeOrder(req) {
      calls.push(`place ${req.side} ${req.orderType} ${req.quantity}`);
      const id = `o${++seq}`;
      const filled = o.fillQty ? o.fillQty(req.quantity) : req.quantity;
      orders.set(id, {
        order_id: id, instrument_key: req.instrumentKey, trading_symbol: 'AAPL', order_type: req.orderType,
        transaction_type: req.side, price: req.price ?? null, average_price: filled > 0 ? (req.price ?? 100) : null,
        quantity: req.quantity, filled_quantity: filled, pending_quantity: req.quantity - filled,
        status: filled >= req.quantity ? 'complete' : 'open', status_message: null, order_timestamp: null, is_amo: false, tag: req.tag,
      });
      if (o.placeFails) return err(o.placeFails);
      return ok({ orderId: id });
    },
    async cancelOrder(id) {
      calls.push(`cancel ${id}`);
      const x = orders.get(id);
      if (x) orders.set(id, { ...x, status: x.filled_quantity ? 'cancelled_partially' : 'cancelled' });
      return ok(undefined);
    },
    async order(id) {
      const x = orders.get(id);
      return x ? ok(x) : err(new UpstoxError('BAD_REQUEST', 'not found', 404, 'UDAPI100010'));
    },
    async orders(tag) {
      return ok(o.bookHas === false ? [] : [...orders.values()].filter((x) => !tag || x.tag === tag));
    },
    async estimate() {
      return ok({ trade_value: 0, brokerage: 0, gst: 0, regulatory_fee: 0, taf_fee: 0, cat_fee: 0, total_charges: 0.12, estimated_total: 0 });
    },
    async funds() {
      return ok({ available_to_trade: 2_000, available_to_withdraw: 2_000, cash: 2_000, unsettled_cash: 0, exchange_rate: 85 });
    },
    async holdings() { return ok([]); },
    async timings() { return ok([{ exchange: 'US_EQ', start_time: Date.parse('2026-12-18T14:30:00Z'), end_time: Date.parse('2026-12-18T21:00:00Z') }]); },
  };
  return { api, calls, orders };
}

const noSleep = { sleep: async () => {}, pollMs: 0 };

describe('UsLiveBroker', () => {
  it('buys with a marketable LIMIT and reports the fill with Upstox charges', async () => {
    const { api, calls } = fakeApi();
    const b = new UsLiveBroker({ api, ...noSleep });
    const r = await b.buy({ tag: 't-E', instrumentKey: 'US_EQ|AAPL', quantity: 2, ltp: 100, maxSlipPct: 0.15, timeoutMs: 1_000 });
    expect(calls[0]).toBe('place BUY LIMIT 2');
    expect(r).toEqual({ ok: true, fill: { orderId: 'o1', quantity: 2, avgPrice: 100.15, charges: 0.12 } });
  });

  it('cancels an unfilled entry at the time-out', async () => {
    const { api, calls } = fakeApi({ fillQty: () => 0 });
    let t = 0;
    const b = new UsLiveBroker({ api, sleep: async () => { t += 1_000; }, now: () => t, pollMs: 0 });
    const r = await b.buy({ tag: 't-E', instrumentKey: 'US_EQ|AAPL', quantity: 2, ltp: 100, maxSlipPct: 0.15, timeoutMs: 3_000 });
    expect(r.ok).toBe(false);
    expect(calls).toContain('cancel o1');
  });

  it('finds an unconfirmed order in the book by its tag instead of re-sending', async () => {
    const { api, calls } = fakeApi({ placeFails: new UpstoxError('SERVER_ERROR', 'not confirmed', 500, 'UDAPI1319') });
    const b = new UsLiveBroker({ api, ...noSleep });
    const r = await b.sell({ tag: 't-X1', instrumentKey: 'US_EQ|AAPL', quantity: 2, ltp: 100, timeoutMs: 1_000 });
    expect(r.ok).toBe(true);
    expect(calls.filter((c) => c.startsWith('place'))).toHaveLength(1);
  });

  it('reports an unknown outcome when the book does not show it', async () => {
    const { api } = fakeApi({ placeFails: new UpstoxError('TIMEOUT', 'timeout'), bookHas: false });
    const b = new UsLiveBroker({ api, ...noSleep });
    const r = await b.sell({ tag: 't-X1', instrumentKey: 'US_EQ|AAPL', quantity: 2, ltp: 100, timeoutMs: 1_000 });
    expect(r).toMatchObject({ ok: false, unknown: true });
  });
});

describe('UsEngine LIVE', () => {
  it('refuses to arm while powered OFF or without US activation', async () => {
    const { api } = fakeApi();
    const { us } = makeEngine({ api: { ...api, funds: async () => err(new UpstoxError('BAD_REQUEST', 'not activated', 403, 'UDAPI1316')) } });
    expect(await us.armLive()).toMatchObject({ ok: false, error: expect.stringMatching(/power/) });
    us.power = 'ON';
    expect(await us.armLive()).toMatchObject({ ok: false, error: expect.stringMatching(/not activated/) });
  });

  it('arms until the US close and sizes from settled cash', async () => {
    const { api } = fakeApi();
    const { us } = makeEngine({ api });
    us.power = 'ON';
    const armed = await us.armLive();
    expect(armed).toMatchObject({ ok: true, until: Date.parse('2026-12-18T21:05:00Z') });
    expect(us.mode()).toBe('LIVE');
    us.setPrice('AAPL', 100);
    const p = await us.enter(candidate(setup()), 'UPSTOX');
    expect(p?.state).toBe('OPEN');
    // capital min($1500 maxDeployed, $2000) → 0.5% = $7.5 risk → 7.5 shares, capped at $500 → 4.99 at the limit price.
    expect(p!.quantity).toBeCloseTo(5, 0);
  });

  it('recovers a LIVE entry that filled while the engine was down', async () => {
    const { api, orders } = fakeApi();
    const { us, store } = makeEngine({ api });
    const pos = { ...(await (async () => {
      us.setPrice('AAPL', 100);
      return (await us.enter(candidate(setup()), 'PAPER'))!;
    })()) };
    // Simulate a LIVE ENTRY_SENT snapshot whose order filled at Upstox.
    const live = { ...pos, id: 'us-live-1', broker: 'UPSTOX' as const, state: 'ENTRY_SENT' as const, quantity: 0, entryPrice: null, filledAt: null };
    store.positions.clear();
    store.positions.set(live.id, live);
    await api.placeOrder({ instrumentKey: live.instrumentKey, side: 'BUY', orderType: 'LIMIT', quantity: 3, price: 100.1, tag: 'us-live-1-E' });
    expect(orders.size).toBe(1);
    const { us: restarted } = makeEngine({ api });
    (restarted as unknown as { store: MemoryUsStore }).store = store;
    await restarted.init();
    const p = restarted.positions.get('us-live-1');
    expect(p?.state).toBe('OPEN');
    expect(p?.quantity).toBe(3);
  });
});

describe('parseYahooChart', () => {
  it('drops empty bars and reads the live price', () => {
    const body = { chart: { result: [{
      meta: { regularMarketPrice: 101.5, regularMarketTime: 1_797_627_600 },
      timestamp: [1, 2],
      indicators: { quote: [{ open: [1, null], high: [2, null], low: [0.5, null], close: [1.5, null], volume: [10, null] }] },
    }] } };
    const r = parseYahooChart(body);
    expect(r.candles).toEqual([{ ts: 1000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 }]);
    expect(r.price).toBe(101.5);
  });
});
