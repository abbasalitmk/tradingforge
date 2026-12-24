import { describe, it, expect } from 'vitest';
import { FixedClock, err, ok, type Paise, type Result } from '@tradeforger/core';
import { BrokerError, type BracketOrder, type BracketState, type BrokerEvent, type BrokerListener, type BrokerPort, type ExitRequest } from '@tradeforger/broker';
import { PositionMachine } from '@tradeforger/execution';
import { Trader, type TradeIntent } from './trader.ts';
import { entryOrderStatus } from './engine-unit.ts';

const P = (r: number) => Math.round(r * 100) as Paise;
const KEY = 'NSE_EQ|WIPRO';

const intent = (over: Partial<TradeIntent> = {}): TradeIntent => ({
  segment: 'EQ', style: 'INTRADAY', signalId: 'sig', instrumentKey: KEY, symbol: 'WIPRO',
  side: 'SELL', quantity: 40, product: 'I', entry: P(100), stopLoss: P(102), target: P(96),
  trailingGap: null, costPaise: P(4000), timeStopMin: null, ...over,
});

/** A broker whose answers the test scripts: what the cancel says, what became of the bracket, what is held. */
function setup() {
  const clock = new FixedClock(new Date('2026-12-23T11:00:00+05:30'));
  const listeners: BrokerListener[] = [];
  const s = {
    clock, placed: [] as BracketOrder[], exits: [] as ExitRequest[], cancels: 0, refollowed: 0,
    cancelOk: true, bracket: 'LIVE' as BracketState, held: -40 as number | null, exitAllOk: true,
    onCancel: () => {},
  };
  const emit = (e: BrokerEvent) => listeners.forEach((l) => l(e));
  const broker = {
    name: 'UPSTOX', onEvent: (l: BrokerListener) => { listeners.push(l); },
    placeBracketOrder: async (o: BracketOrder) => { s.placed.push(o); return ok({ gttOrderId: 'GTT-1', acceptedAt: clock.ms() }); },
    cancelBracket: async (): Promise<Result<void, BrokerError>> => {
      s.cancels++;
      s.onCancel();
      return s.cancelOk ? ok(undefined) : err(new BrokerError('REJECTED', 'cancel refused'));
    },
    bracketState: async () => s.bracket,
    heldQuantity: async () => s.held,
    refollow: () => { s.refollowed++; },
    exitPosition: async (r: ExitRequest) => { s.exits.push(r); return ok({ orderId: `X${s.exits.length}`, acceptedAt: clock.ms() }); },
    exitAllPositions: async () => (s.exitAllOk ? ok(1) : err(new BrokerError('REJECTED', 'exit-all refused'))),
    sync: async () => {},
  } as unknown as BrokerPort;
  const trader = new Trader({
    clock, broker, machine: new PositionMachine(async () => {}), perTradeLossPaise: () => P(100_000), log: () => {},
  });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const manage = async (ltp: number | null, opts = {}) => { await trader.manage(() => ltp, opts); await settle(); };
  const open = async (over: Partial<TradeIntent> = {}, fill = true) => {
    const r = await trader.open(intent(over));
    if (!r.ok) throw new Error('not opened');
    const p = r.position;
    if (fill) await entryFilled(p.id);
    return p;
  };
  const entryFilled = async (id: string) => {
    emit({ kind: 'ENTRY_FILLED', positionId: id, quantity: 40, avgPrice: P(100), at: clock.ms() } as BrokerEvent);
    await settle();
  };
  const exitFilled = async (id: string, quantity: number, price: number) => {
    emit({ kind: 'EXIT_FILLED', positionId: id, leg: 'MANUAL', quantity, avgPrice: P(price), at: clock.ms() } as BrokerEvent);
    await settle();
  };
  return { s, trader, emit, settle, manage, open, entryFilled, exitFilled };
}

describe('an exit the broker refuses is tried again, not forgotten', () => {
  it('keeps the position managed while its bracket is alive, then exits once', async () => {
    const t = setup();
    const p = await t.open();
    t.s.cancelOk = false;
    await t.trader.exit(p.id, 'MANUAL');
    expect(p.state).toBe('MANAGING');
    expect(t.s.exits).toHaveLength(0);

    await t.manage(100);
    expect(t.s.cancels).toBe(1); // still inside the pause
    t.s.cancelOk = true;
    t.s.clock.advance(6_000);
    await t.manage(100);
    expect(t.s.exits.map((e) => [e.side, e.quantity])).toEqual([['BUY', 40]]);
    await t.manage(100);
    expect(t.s.exits).toHaveLength(1);
  });

  it('sends no second order while a leg is filling', async () => {
    const t = setup();
    const p = await t.open();
    t.s.cancelOk = false;
    t.s.bracket = 'FIRED';
    await t.trader.exit(p.id, 'MANUAL');
    expect(t.s.exits).toHaveLength(0);
    await t.exitFilled(p.id, 40, 102);
    expect(p.state).toBe('CLOSED');
  });

  it('sells at market when the bracket is gone, never more than the account holds', async () => {
    const t = setup();
    const p = await t.open();
    t.s.cancelOk = false;
    t.s.bracket = 'GONE';
    t.s.held = -25;
    await t.trader.exit(p.id, 'MANUAL');
    expect(t.s.exits.map((e) => e.quantity)).toEqual([25]);
    expect(p.state).toBe('EXIT_TRIGGERED');
  });

  it('sends nothing when the account no longer holds it, or cannot be read', async () => {
    for (const held of [0, 40, null]) {
      const t = setup();
      const p = await t.open();
      t.s.cancelOk = false;
      t.s.bracket = 'GONE';
      t.s.held = held;
      await t.trader.exit(p.id, 'MANUAL');
      expect(t.s.exits).toHaveLength(0);
    }
  });
});

describe('a pending entry that fills while it is being cancelled', () => {
  it('is sold at once: its stop went with the bracket', async () => {
    const t = setup();
    const p = await t.open({}, false);
    t.s.onCancel = () => void t.entryFilled(p.id);
    await t.trader.exit(p.id, 'ENTRY_EXPIRED');
    await t.settle();
    expect(p.state).toBe('MANAGING');
    await t.manage(100);
    expect(t.s.exits).toHaveLength(1);
  });

  it('counts a cancellation the engine asked for as no broker reject', async () => {
    const t = setup();
    const p = await t.open({}, false);
    await t.trader.exit(p.id, 'ENTRY_EXPIRED');
    t.emit({ kind: 'ENTRY_FAILED', positionId: p.id, reason: 'cancelled', at: t.s.clock.ms() } as BrokerEvent);
    await t.settle();
    expect(p.state).toBe('CANCELLED');
    expect(t.trader.rejectsLast5Min).toBe(0);
  });
});

describe('an exit that fills only in part', () => {
  it('stays open, sells the rest and books both fills together', async () => {
    const t = setup();
    const p = await t.open();
    await t.trader.exit(p.id, 'MANUAL');
    t.s.held = -30;
    await t.exitFilled(p.id, 10, 98);
    expect(p.state).toBe('MANAGING');
    expect(t.s.refollowed).toBe(1);
    await t.manage(98);
    expect(t.s.exits.map((e) => e.quantity)).toEqual([40, 30]);
    await t.exitFilled(p.id, 30, 96);
    expect(p.state).toBe('CLOSED');
    expect(t.trader.realisedPnl).toBe(P(2) * 10 + P(4) * 30);
  });
});

describe('kill switch, breakers and a lost bracket', () => {
  it('a refused exit-all is reported, and each position is then sold by itself', async () => {
    const t = setup();
    const p = await t.open();
    t.s.exitAllOk = false;
    await expect(t.trader.flattenAll()).rejects.toThrow('exit-all refused');
    expect(p.state).toBe('MANAGING');
    await t.manage(100);
    expect(t.s.exits).toHaveLength(1);
    expect(p.exitReason).toBe('KILL_SWITCH');
  });

  it('holds back only the broker whose exits are halted', async () => {
    const t = setup();
    await t.open({ timeStopMin: 1 });
    t.s.clock.advance(5 * 60_000);
    await t.manage(100, { eodOnly: () => true });
    expect(t.s.exits).toHaveLength(0);
    await t.manage(100, { eodOnly: (b: string) => b === 'UPSTOX' });
    expect(t.s.exits).toHaveLength(1); // the default broker here is PAPER
  });

  it('keeps the stop itself once the broker lost the bracket', async () => {
    const t = setup();
    const p = await t.open();
    p.bracketLost = true;
    await t.manage(101.5);
    expect(t.s.exits).toHaveLength(0);
    await t.manage(102.1);
    expect(t.s.exits).toHaveLength(1);
    expect(p.exitReason).toBe('STOPLOSS');
  });
});

describe('the entry order: price step, and what became of it', () => {
  it("hands the stock's price step to the broker", async () => {
    const t = setup();
    await t.open({ tickSizePaise: 10 });
    expect(t.s.placed[0]!.tickSizePaise).toBe(10);
  });

  it('an accepted order is waiting, not a trade; a refused one says why', async () => {
    const t = setup();
    const p = await t.open({}, false);
    expect(entryOrderStatus(p).status).toBe('WAITING');
    t.emit({ kind: 'ENTRY_FAILED', positionId: p.id, reason: 'invalid order price', at: t.s.clock.ms() } as BrokerEvent);
    await t.settle();
    expect(entryOrderStatus(p)).toEqual({ status: 'FAILED', reason: 'invalid order price' });
  });

  it('tells an expired wait from a refusal, and stays FILLED after the exit', async () => {
    const t = setup();
    const p = await t.open({ entryTrigger: 'ABOVE', entryExpiresAt: t.s.clock.ms() + 1_000 }, false);
    t.s.clock.advance(2_000);
    await t.manage(100);
    t.emit({ kind: 'ENTRY_FAILED', positionId: p.id, reason: 'entry CANCELLED', at: t.s.clock.ms() } as BrokerEvent);
    await t.settle();
    expect(entryOrderStatus(p).status).toBe('EXPIRED');
    expect(p.exitReason).toMatch(/^expired/);

    const t2 = setup();
    const q = await t2.open();
    await t2.trader.exit(q.id, 'MANUAL');
    await t2.exitFilled(q.id, 40, 99);
    expect(entryOrderStatus(q).status).toBe('FILLED');
  });
});
