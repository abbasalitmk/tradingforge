import { describe, it, expect } from 'vitest';
import { FixedClock, ok } from '@tradeforger/core';
import {
  EngineManager,
  InMemorySettingsStore,
  PartitionedLedgerRepository,
  MarketDataHub,
  RestRateLimiter,
  OrderRateLimiter,
} from '@tradeforger/platform';
import { EquityEngine } from '@tradeforger/engine-equity';
import { FnoEngine } from '@tradeforger/engine-fno';
import { CommoditiesEngine, McxContractMaster, McxMarketHours } from '@tradeforger/engine-commodities';
import { EventEmitter } from 'node:events';

function createSetup() {
  const clock = new FixedClock(new Date('2026-12-01T05:30:00Z'));
  const settingsStore = new InMemorySettingsStore();
  const ledgerRepo = new PartitionedLedgerRepository();
  const restLimiter = new RestRateLimiter(clock);
  const orderLimiter = new OrderRateLimiter(clock);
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
        subscribe: (k: readonly string[]) => { accepted: string[]; rejected: string[] };
        unsubscribe: () => void;
        changeMode: () => string[];
      };
      ee.isConnected = true;
      ee.connect = async () => { ee.emit('open'); };
      ee.close = () => { ee.isConnected = false; };
      ee.subscribe = (k) => ({ accepted: [...k], rejected: [] });
      ee.unsubscribe = () => {};
      ee.changeMode = () => [];
      return ee;
    },
  });

  const mcxMaster = new McxContractMaster([
    {
      underlying: 'CRUDEOILM',
      instrumentKey: 'MCX_FO|CRUDEOILM_JAN',
      tradingSymbol: 'CRUDEOILM 19JAN27 FUT',
      instrumentType: 'FUTCOM',
      strike: null,
      expiry: '2027-01-19',
      expiryMs: Date.parse('2027-01-19T18:00:00Z'),
      lotSize: 1,
      qtyMultiplier: 10,
      tickSizeRs: 1,
      freezeQuantity: 100,
      bucket: 'ENERGY',
      isAgri: false,
    },
  ]);

  const equity = new EquityEngine({ hub, ledgerRepo, orderLimiter, clock });
  const fno = new FnoEngine({ hub, ledgerRepo, orderLimiter, clock });
  const commodities = new CommoditiesEngine({
    hub, ledgerRepo, orderLimiter, master: mcxMaster, marketHours: new McxMarketHours(), clock,
  });

  const manager = new EngineManager({ settingsStore, ledgerRepo, clock });
  manager.register(equity);
  manager.register(fno);
  manager.register(commodities);

  return { clock, settingsStore, ledgerRepo, manager, equity, fno, commodities, mcxMaster };
}

describe('Stage 5.2 — Settings, Mode Switch & Lifecycle Isolation', () => {
  it('pausing or hot-reloading settings on one engine never affects the other two engines', async () => {
    const { manager } = createSetup();
    await manager.initAll();

    // Start all 3 engines concurrently
    await manager.startEngine('equity');
    await manager.startEngine('fno');
    await manager.startEngine('commodities');

    // Pause ONLY equity
    await manager.pauseEngine('equity');
    let all = await manager.snapshotAll();
    expect(all.equity.status).toBe('PAUSED');
    expect(all.fno.status).toBe('RUNNING');
    expect(all.commodities.status).toBe('RUNNING');

    // Hot-reload settings strictly on F&O
    const eqBefore = all.equity.settings;
    const mcxBefore = all.commodities.settings;
    await manager.updateSettings('fno', {
      riskPerTradePct: 1.75,
      maxTradesPerDay: 5,
      watchlist: ['NIFTY', 'FINNIFTY'],
    });

    all = await manager.snapshotAll();
    expect(all.fno.settings.riskPerTradePct).toBe(1.75);
    expect(all.fno.settings.maxTradesPerDay).toBe(5);
    expect(all.fno.settings.watchlist).toEqual(['NIFTY', 'FINNIFTY']);
    // Equity & Commodities settings untouched!
    expect(all.equity.settings.riskPerTradePct).toBe(eqBefore.riskPerTradePct);
    expect(all.equity.settings.watchlist).toEqual(eqBefore.watchlist);
    expect(all.commodities.settings.riskPerTradePct).toBe(mcxBefore.riskPerTradePct);
    expect(all.commodities.settings.watchlist).toEqual(mcxBefore.watchlist);
  });

  it('requires two-step confirmation for LIVE switch and preserves previous ledger positions cleanly', async () => {
    const { manager, commodities, mcxMaster, ledgerRepo } = createSetup();
    await manager.initAll();
    await manager.startEngine('equity');
    await manager.startEngine('fno');
    await manager.startEngine('commodities');

    // Open a PAPER position in Commodities
    const opened = await commodities.evaluateEntry({
      strategyId: 'MCX_VWAP_SUPERTREND_PULLBACK',
      strategyStyle: 'TREND',
      contract: mcxMaster.allContracts()[0]!,
      side: 'BUY',
      product: 'I',
      entryRs: 5800,
      stopLossRs: 5760,
      targetRs: 5880,
      atrRs: 25,
      slAtrMult: 1.5,
    });
    expect(opened.ok).toBe(true);
    expect(ledgerRepo.openPositions('mcx_paper')).toHaveLength(1);

    // Switching to LIVE without confirmLive=true MUST be rejected
    await expect(manager.switchMode('commodities', 'LIVE', { confirmLive: false })).rejects.toThrow(/confirmation/i);

    // Switch Commodities PAPER -> LIVE without closing PAPER positions
    const snap = await manager.switchMode('commodities', 'LIVE', { confirmLive: true, closePreviousOpen: false });
    expect(snap.mode).toBe('LIVE');
    expect(snap.activeLedger).toBe('mcx_live');
    expect(snap.otherModeOpenPositionsCount).toBe(1);
    expect(ledgerRepo.openPositions('mcx_paper')).toHaveLength(1);

    // Equity and F&O remained untouched in PAPER + RUNNING
    const all = await manager.snapshotAll();
    expect(all.equity.mode).toBe('PAPER');
    expect(all.equity.status).toBe('RUNNING');
    expect(all.fno.mode).toBe('PAPER');
    expect(all.fno.status).toBe('RUNNING');
  });

  it('isolates an unhandled exception in one engine tick handler from the other two', async () => {
    const { manager, fno } = createSetup();
    await manager.initAll();
    await manager.startEngine('equity');
    await manager.startEngine('fno');
    await manager.startEngine('commodities');

    // Sabotage fno.onTick to throw
    fno.onTick = () => { throw new Error('simulated_fno_crash'); };

    const errors: unknown[] = [];
    manager.on('engineError', (e) => errors.push(e));

    // Must NOT throw out of EngineManager.dispatchTick
    expect(() => {
      manager.dispatchTick({ instrumentKey: 'NSE_EQ|INE002A01018', ltp: 1410, ts: Date.now() });
    }).not.toThrow();

    expect(errors).toHaveLength(1);
    const all = await manager.snapshotAll();
    expect(all.fno.lastError).toBe('simulated_fno_crash');
    expect(all.equity.lastError).toBeNull();
    expect(all.commodities.lastError).toBeNull();
    expect(all.equity.status).toBe('RUNNING');
    expect(all.commodities.status).toBe('RUNNING');
  });
});
