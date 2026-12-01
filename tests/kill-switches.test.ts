import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { FixedClock, ok } from '@tradeforger/core';
import {
  EngineManager,
  InMemorySettingsStore,
  PartitionedLedgerRepository,
  MarketDataHub,
  RestRateLimiter,
  OrderRateLimiter,
  type LiveBrokerAdapter,
} from '@tradeforger/platform';
import { EquityEngine } from '@tradeforger/engine-equity';
import { FnoEngine } from '@tradeforger/engine-fno';
import { CommoditiesEngine, McxContractMaster, McxMarketHours } from '@tradeforger/engine-commodities';

describe('Stage 5.5 — Scoped Kill Switches (Tab Exit All vs Global Kill All Live)', () => {
  async function buildWorld() {
    const clock = new FixedClock(new Date('2026-12-01T05:30:00Z')); // 11:00 IST Tue
    const settingsStore = new InMemorySettingsStore();
    const ledgerRepo = new PartitionedLedgerRepository();
    const restLimiter = new RestRateLimiter(clock);
    const orderLimiter = new OrderRateLimiter(clock);

    const okLiveAdapter: LiveBrokerAdapter = {
      submitEntry: async (intent) => ({ ok: true, brokerOrderId: `L_${intent.symbol}`, fillPriceRs: intent.ltpRs }),
      submitExit: async (pos, meta) => ({ ok: true, brokerOrderId: `LX_${pos.symbol}`, fillPriceRs: meta.exitPriceRs }),
      exitAllSegment: async () => ({ ok: true, closedCount: 1 }),
    };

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
          isConnected: boolean; connect: () => Promise<void>; close: () => void;
          subscribe: () => { accepted: string[]; rejected: string[] }; unsubscribe: () => void; changeMode: () => string[];
        };
        ee.isConnected = true;
        ee.connect = async () => { ee.emit('open'); };
        ee.close = () => {};
        ee.subscribe = () => ({ accepted: [], rejected: [] });
        ee.unsubscribe = () => {};
        ee.changeMode = () => [];
        return ee;
      },
    });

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

    const equity = new EquityEngine({ hub, ledgerRepo, orderLimiter, liveAdapter: okLiveAdapter, clock });
    const fno = new FnoEngine({ hub, ledgerRepo, orderLimiter, liveAdapter: okLiveAdapter, clock });
    const commodities = new CommoditiesEngine({
      hub, ledgerRepo, orderLimiter, master: mcxMaster, marketHours: new McxMarketHours(),
      liveExecutor: {
        ...okLiveAdapter,
        getApiDisabledBanner: () => null,
        clearApiDisabledBanner: () => {},
        fetchAvailableCommodityMarginRs: async () => 100_000,
      },
      clock,
    });

    const manager = new EngineManager({ settingsStore, ledgerRepo, clock });
    manager.register(equity);
    manager.register(fno);
    manager.register(commodities);
    await manager.initAll();

    return { manager, ledgerRepo, equity, fno, commodities, mcxMaster };
  }

  it('tab-level Exit All closes ONLY (segment, activeMode) and leaves other engines + inactive mode untouched', async () => {
    const { manager, ledgerRepo, equity, fno, commodities, mcxMaster } = await buildWorld();

    await manager.switchMode('equity', 'LIVE', { confirmLive: true });
    await manager.startEngine('equity');
    await manager.startEngine('fno');
    await manager.startEngine('commodities');

    await equity.evaluateSignalEntry({
      strategyId: 'ORB', symbol: 'RELIANCE', instrumentKey: 'NSE_EQ|REL', side: 'BUY', product: 'I',
      entryRs: 1400, stopLossRs: 1380, targetRs: 1440,
    });
    await fno.evaluateContractEntry({
      strategyId: 'OI_WALL',
      contract: {
        underlying: 'NIFTY', instrumentKey: 'NSE_FO|N24500CE', tradingSymbol: 'NIFTY 24500 CE',
        kind: 'CE', isIndex: true, lotSize: 75, freezeQuantity: 1800, tickSizeRs: 0.05,
        expiryDate: '2026-12-10', daysToExpiry: 7,
      },
      side: 'BUY', entryRs: 120, stopLossRs: 95, targetRs: 170, oi: 50_000,
    });
    await commodities.evaluateEntry({
      strategyId: 'MCX_TREND', strategyStyle: 'TREND', contract: mcxMaster.allContracts()[0]!,
      side: 'BUY', product: 'I', entryRs: 75000, stopLossRs: 74940, targetRs: 75120, atrRs: 40, slAtrMult: 1.5,
    });

    // Click "Exit All F&O" (F&O is in PAPER)
    const exited = await manager.exitAllForEngine('fno');
    expect(exited.closedCount).toBe(1);
    expect(ledgerRepo.openPositions('fno_paper')).toHaveLength(0);
    // Equity LIVE & Commodities PAPER remain 100% open!
    expect(ledgerRepo.openPositions('equity_live')).toHaveLength(1);
    expect(ledgerRepo.openPositions('mcx_paper')).toHaveLength(1);
  });

  it('Kill All Live halts & closes ALL LIVE positions across all 3 engines without touching PAPER ledgers or PAPER engines', async () => {
    const { manager, ledgerRepo, equity, fno, commodities, mcxMaster } = await buildWorld();

    // Equity in LIVE, F&O in LIVE, Commodities in PAPER — all 3 RUNNING!
    await manager.switchMode('equity', 'LIVE', { confirmLive: true });
    await manager.switchMode('fno', 'LIVE', { confirmLive: true });
    await manager.startEngine('equity');
    await manager.startEngine('fno');
    await manager.startEngine('commodities');

    // Open positions in equity_live, fno_live, and mcx_paper
    await equity.evaluateSignalEntry({
      strategyId: 'ORB', symbol: 'TCS', instrumentKey: 'NSE_EQ|TCS', side: 'BUY', product: 'I',
      entryRs: 4000, stopLossRs: 3960, targetRs: 4080,
    });
    const fnoOpened = await fno.evaluateContractEntry({
      strategyId: 'OI_WALL',
      contract: {
        underlying: 'BANKNIFTY', instrumentKey: 'NSE_FO|BN51000CE', tradingSymbol: 'BANKNIFTY 51000 CE',
        kind: 'CE', isIndex: true, lotSize: 30, freezeQuantity: 900, tickSizeRs: 0.05,
        expiryDate: '2026-12-29', daysToExpiry: 20,
      },
      side: 'BUY', entryRs: 300, stopLossRs: 280, targetRs: 360, oi: 50_000,
    });
    expect(fnoOpened.ok).toBe(true);
    await commodities.evaluateEntry({
      strategyId: 'MCX_TREND', strategyStyle: 'TREND', contract: mcxMaster.allContracts()[0]!,
      side: 'BUY', product: 'I', entryRs: 75000, stopLossRs: 74940, targetRs: 75120, atrRs: 40, slAtrMult: 1.5,
    });

    // Fire Global Kill All Live!
    const res = await manager.killAllLive();
    expect(res.closedByEngine.equity).toBe(1);
    expect(res.closedByEngine.fno).toBe(1);
    expect(res.closedByEngine.commodities).toBe(0);
    expect(res.haltedEngines.sort()).toEqual(['equity', 'fno']);

    // All LIVE ledgers are now empty & halted
    expect(ledgerRepo.openPositions('equity_live')).toHaveLength(0);
    expect(ledgerRepo.openPositions('fno_live')).toHaveLength(0);
    expect(ledgerRepo.dailyStats('equity_live').halted).toBe(true);
    expect(ledgerRepo.dailyStats('fno_live').halted).toBe(true);

    // PAPER ledger & PAPER Commodities engine are 100% UNTOUCHED and STILL RUNNING!
    expect(ledgerRepo.openPositions('mcx_paper')).toHaveLength(1);
    expect(ledgerRepo.dailyStats('mcx_paper').halted).toBe(false);
    const all = await manager.snapshotAll();
    expect(all.commodities.mode).toBe('PAPER');
    expect(all.commodities.isRunning).toBe(true);
    expect(all.equity.isRunning).toBe(false);
    expect(all.fno.isRunning).toBe(false);
  });
});
