import { describe, it, expect } from 'vitest';
import { FixedClock, ok, ledgerFor } from '@tradeforger/core';
import {
  EngineManager,
  InMemorySettingsStore,
  PartitionedLedgerRepository,
  MarketDataHub,
  RestRateLimiter,
  OrderRateLimiter,
  HardExecutionGate,
  ModeIsolationViolationError,
  type LiveBrokerAdapter,
  type ScopedOrderIntent,
} from '@tradeforger/platform';
import { EquityEngine } from '@tradeforger/engine-equity';
import { FnoEngine } from '@tradeforger/engine-fno';
import { CommoditiesEngine, McxContractMaster, McxMarketHours } from '@tradeforger/engine-commodities';
import { EventEmitter } from 'node:events';

function makeMockHub(clock: FixedClock) {
  const restLimiter = new RestRateLimiter(clock);
  const hub = new MarketDataHub({
    clock,
    restLimiter,
    isMarketActive: () => true,
    client: {
      marketFeedUrl: async () => ok('wss://mock'),
      quotesV3: async () => ok([]),
      ltp: async () => ok({}),
      optionGreeks: async () => ok({}),
    },
    createFeed: () => {
      const ee = new EventEmitter() as EventEmitter & {
        isConnected: boolean;
        connect: () => Promise<void>;
        close: () => void;
        subscribe: (keys: readonly string[]) => { accepted: string[]; rejected: string[] };
        unsubscribe: () => void;
        changeMode: () => string[];
      };
      ee.isConnected = true;
      ee.connect = async () => { ee.emit('open'); };
      ee.close = () => { ee.isConnected = false; };
      ee.subscribe = (keys) => ({ accepted: [...keys], rejected: [] });
      ee.unsubscribe = () => {};
      ee.changeMode = () => [];
      return ee;
    },
  });
  return { hub, restLimiter };
}

describe('Stage 5.1 — Simultaneous Mixed-Mode Concurrency & Zero Paper-to-Live Leakage', () => {
  it('runs Equity (LIVE), F&O (PAPER), and Commodities (PAPER) simultaneously with zero leakage', async () => {
    // 2026-12-01 11:00 IST (05:30 UTC) — inside both NSE and MCX active sessions
    const clock = new FixedClock(new Date('2026-12-01T05:30:00Z'));
    const settingsStore = new InMemorySettingsStore();
    const ledgerRepo = new PartitionedLedgerRepository();
    const orderLimiter = new OrderRateLimiter(clock);
    const { hub } = makeMockHub(clock);

    const liveSubmitted: Array<{ engine: string; ledger: string; symbol: string; tag: string }> = [];
    const spyLiveBroker: LiveBrokerAdapter = {
      submitEntry: async (intent: ScopedOrderIntent, meta) => {
        liveSubmitted.push({ engine: intent.engineId, ledger: intent.ledger, symbol: intent.symbol, tag: meta.tag });
        return { ok: true, brokerOrderId: `BRK_${liveSubmitted.length}`, fillPriceRs: intent.ltpRs };
      },
      submitExit: async () => ({ ok: true, brokerOrderId: 'BRK_EXIT', fillPriceRs: 100 }),
      exitAllSegment: async () => ({ ok: true, closedCount: 0 }),
    };

    const mcxMaster = new McxContractMaster([
      {
        underlying: 'GOLDM',
        instrumentKey: 'MCX_FO|GOLDM_JAN',
        tradingSymbol: 'GOLDM 05JAN27 FUT',
        instrumentType: 'FUTCOM',
        strike: null,
        expiry: '2027-01-05',
        expiryMs: Date.parse('2027-01-05T18:00:00Z'),
        lotSize: 1,
        qtyMultiplier: 10,
        tickSizeRs: 1,
        freezeQuantity: 100,
        bucket: 'BULLION',
        isAgri: false,
      },
    ]);

    const equity = new EquityEngine({ hub, ledgerRepo, orderLimiter, liveAdapter: spyLiveBroker, clock });
    const fno = new FnoEngine({ hub, ledgerRepo, orderLimiter, liveAdapter: spyLiveBroker, clock });
    const commodities = new CommoditiesEngine({
      hub,
      ledgerRepo,
      orderLimiter,
      master: mcxMaster,
      marketHours: new McxMarketHours(),
      clock,
    });

    const manager = new EngineManager({ settingsStore, ledgerRepo, clock });
    manager.register(equity);
    manager.register(fno);
    manager.register(commodities);
    await manager.initAll();

    // User scenario:
    // 1. Start F&O in PAPER
    await manager.startEngine('fno');
    // 2. Switch Equity to LIVE (2-step confirm) and Start
    await manager.switchMode('equity', 'LIVE', { confirmLive: true });
    await manager.startEngine('equity');
    // 3. Start Commodities in PAPER
    await manager.startEngine('commodities');

    const snaps = await manager.snapshotAll();
    expect(snaps.equity.mode).toBe('LIVE');
    expect(snaps.equity.isRunning).toBe(true);
    expect(snaps.fno.mode).toBe('PAPER');
    expect(snaps.fno.isRunning).toBe(true);
    expect(snaps.commodities.mode).toBe('PAPER');
    expect(snaps.commodities.isRunning).toBe(true);

    // Fire entries concurrently across all 3 engines
    const [eqRes, fnoRes, mcxRes] = await Promise.all([
      equity.evaluateSignalEntry({
        strategyId: 'ORB_SUPERTREND_15M',
        symbol: 'RELIANCE',
        instrumentKey: 'NSE_EQ|INE002A01018',
        side: 'BUY',
        product: 'I',
        entryRs: 1400,
        stopLossRs: 1380,
        targetRs: 1440,
      }),
      fno.evaluateContractEntry({
        strategyId: 'GAMMA_WALL_BREAKOUT_FNO',
        contract: {
          underlying: 'NIFTY',
          instrumentKey: 'NSE_FO|NIFTY_24500CE',
          tradingSymbol: 'NIFTY 24500 CE',
          kind: 'CE',
          isIndex: true,
          lotSize: 75,
          freezeQuantity: 1800,
          tickSizeRs: 0.05,
          expiryDate: '2026-12-10',
          daysToExpiry: 7,
        },
        side: 'BUY',
        entryRs: 120,
        stopLossRs: 95,
        targetRs: 170,
        oi: 100_000,
      }),
      commodities.evaluateEntry({
        strategyId: 'MCX_VWAP_SUPERTREND_PULLBACK',
        strategyStyle: 'TREND',
        contract: mcxMaster.allContracts()[0]!,
        side: 'BUY',
        product: 'I',
        entryRs: 75000,
        stopLossRs: 74940,
        targetRs: 75120,
        atrRs: 40,
        slAtrMult: 1.5,
      }),
    ]);

    expect(eqRes.ok).toBe(true);
    expect(fnoRes.ok).toBe(true);
    expect(mcxRes.ok).toBe(true);

    // STRICT ZERO PAPER-TO-LIVE LEAKAGE PROOF:
    // Only Equity LIVE touched spyLiveBroker; F&O PAPER and MCX PAPER NEVER touched live broker!
    expect(liveSubmitted).toHaveLength(1);
    expect(liveSubmitted[0]!.engine).toBe('equity');
    expect(liveSubmitted[0]!.ledger).toBe('equity_live');
    expect(liveSubmitted[0]!.symbol).toBe('RELIANCE');

    // Verify 6-partition ledger separation
    expect(ledgerRepo.openPositions('equity_live')).toHaveLength(1);
    expect(ledgerRepo.openPositions('equity_paper')).toHaveLength(0);
    expect(ledgerRepo.openPositions('fno_paper')).toHaveLength(1);
    expect(ledgerRepo.openPositions('fno_live')).toHaveLength(0);
    expect(ledgerRepo.openPositions('mcx_paper')).toHaveLength(1);
    expect(ledgerRepo.openPositions('mcx_live')).toHaveLength(0);
  });

  it('hard-rejects any cross-mode or non-LIVE payload at the HardExecutionGate boundary', async () => {
    const clock = new FixedClock(new Date('2026-12-01T05:30:00Z'));
    const ledgerRepo = new PartitionedLedgerRepository();
    const orderLimiter = new OrderRateLimiter(clock);
    let brokerCalls = 0;

    const gate = new HardExecutionGate({
      engineId: 'equity',
      getLiveAllowed: () => false, // Disarmed!
      orderLimiter,
      ledgerRepo,
      liveAdapter: {
        submitEntry: async () => { brokerCalls++; return { ok: true }; },
        submitExit: async () => ({ ok: true }),
        exitAllSegment: async () => ({ ok: true, closedCount: 0 }),
      },
    });

    // Attempting to send LIVE when engine gate is disarmed MUST throw ModeIsolationViolationError
    await expect(
      gate.executeEntry({
        engineId: 'equity',
        mode: 'LIVE',
        ledger: ledgerFor('equity', 'LIVE'),
        strategyId: 'TEST',
        segment: 'EQ',
        chargeSegment: 'EQ_INTRADAY',
        instrumentKey: 'NSE_EQ|TEST',
        symbol: 'TEST',
        side: 'BUY',
        product: 'I',
        quantity: 1,
        qtyMultiplier: 1,
        tickSizeRs: 0.05,
        ltpRs: 100,
        stopLossRs: 95,
        targetRs: 110,
        orderType: 'MARKETABLE_LIMIT',
        limitTickBuffer: 2,
      }),
    ).rejects.toThrow(ModeIsolationViolationError);

    // Attempting cross-ledger mismatch (PAPER mode targeting equity_live ledger) MUST throw
    await expect(
      gate.executeEntry({
        engineId: 'equity',
        mode: 'PAPER',
        ledger: 'equity_live',
        strategyId: 'TEST',
        segment: 'EQ',
        chargeSegment: 'EQ_INTRADAY',
        instrumentKey: 'NSE_EQ|TEST',
        symbol: 'TEST',
        side: 'BUY',
        product: 'I',
        quantity: 1,
        qtyMultiplier: 1,
        tickSizeRs: 0.05,
        ltpRs: 100,
        stopLossRs: 95,
        targetRs: 110,
        orderType: 'MARKETABLE_LIMIT',
        limitTickBuffer: 2,
      }),
    ).rejects.toThrow(ModeIsolationViolationError);

    expect(brokerCalls).toBe(0);
  });

  it('allows holding the exact same instrument simultaneously in equity_paper and equity_live', () => {
    const ledgerRepo = new PartitionedLedgerRepository();
    const base = {
      engine: 'equity' as const,
      strategyId: 'ORB',
      instrumentKey: 'NSE_EQ|INE002A01018',
      symbol: 'RELIANCE',
      segment: 'EQ' as const,
      side: 'BUY' as const,
      product: 'I' as const,
      quantity: 10,
      qtyMultiplier: 1,
      entryPrice: 1400,
      currentPrice: 1400,
      stopLoss: 1380,
      target: 1440,
      openedAt: Date.now(),
      updatedAt: Date.now(),
      state: 'OPEN' as const,
      unrealisedPnlRs: 0,
    };

    ledgerRepo.upsertPosition({ ...base, id: 'p_paper', ledger: 'equity_paper', mode: 'PAPER' });
    ledgerRepo.upsertPosition({ ...base, id: 'p_live', ledger: 'equity_live', mode: 'LIVE' });

    expect(ledgerRepo.openPositions('equity_paper')).toHaveLength(1);
    expect(ledgerRepo.openPositions('equity_live')).toHaveLength(1);
  });
});
