import { describe, it, expect } from 'vitest';
import { FixedClock, computeSegmentCharges, ok, err } from '@tradeforger/core';
import { UpstoxError, type UpstoxClient } from '@tradeforger/upstox';
import {
  EngineManager,
  InMemorySettingsStore,
  PartitionedLedgerRepository,
  MarketDataHub,
  RestRateLimiter,
  OrderRateLimiter,
  defaultSettingsFor,
} from '@tradeforger/platform';
import {
  CommoditiesEngine,
  McxContractMaster,
  McxMarketHours,
  MCXRiskManager,
  UpstoxMcxLiveExecutor,
  MCX_STATIC_SPECS,
  MCX_STRATEGIES,
  type McxContractSpec,
} from '@tradeforger/engine-commodities';
import { EventEmitter } from 'node:events';

function makeSpec(underlying: keyof typeof MCX_STATIC_SPECS, expiry: string): McxContractSpec {
  const s = MCX_STATIC_SPECS[underlying]!;
  return {
    underlying,
    instrumentKey: `MCX_FO|${underlying}_${expiry}`,
    tradingSymbol: `${underlying} ${expiry} FUT`,
    instrumentType: 'FUTCOM',
    strike: null,
    expiry,
    expiryMs: Date.parse(`${expiry}T18:00:00Z`),
    lotSize: 1,
    qtyMultiplier: s.qtyMultiplier,
    tickSizeRs: s.tickSizeRs,
    freezeQuantity: 100,
    bucket: s.bucket,
    isAgri: s.isAgri,
  };
}

describe('Stage 5.4 — MCX Risk Rules, Contract Multipliers, Rollover, Blackouts, Kill Switch & UDAPI1250 Fallback', () => {
  it('enforces exact multiplier ATR sizing and strict ZERO-LOT REJECTION (RISK_EXCEEDS_1_LOT)', () => {
    const risk = new MCXRiskManager();
    const hours = new McxMarketHours();
    const settings = defaultSettingsFor('commodities'); // ₹1,00,000 paper capital, 1% risk = ₹1,000
    const daily = new PartitionedLedgerRepository().dailyStats('mcx_paper');
    const now = new Date('2026-12-01T12:30:00Z'); // 18:00 IST (US Overlap, Tuesday — no EIA)

    // NATGASMINI has 250x multiplier: atr=6, slMult=1.5 -> stop=9 -> 1-lot risk = 9 * 250 = ₹2,250 > ₹1,000 budget!
    const natGasTooBig = risk.evaluate({
      contract: makeSpec('NATGASMINI', '2026-12-28'),
      daysToExpiry: 19,
      product: 'I',
      strategyStyle: 'TREND',
      entryRs: 260,
      atrRs: 6,
      slAtrMult: 1.5,
      now,
      settings,
      daily,
      openPositions: [],
      marketHours: hours,
    });
    expect(natGasTooBig.ok).toBe(false);
    if (!natGasTooBig.ok) expect(natGasTooBig.code).toBe('RISK_EXCEEDS_1_LOT');

    // GOLDM (10x multiplier): atr=40, slMult=1.5 -> stop=60 -> 1-lot risk = ₹600 <= ₹1,000 -> allows 1 lot!
    const goldmOk = risk.evaluate({
      contract: makeSpec('GOLDM', '2027-01-05'),
      daysToExpiry: 24,
      product: 'I',
      strategyStyle: 'TREND',
      entryRs: 75000,
      atrRs: 40,
      slAtrMult: 1.5,
      now,
      settings,
      daily,
      openPositions: [],
      marketHours: hours,
    });
    expect(goldmOk.ok).toBe(true);
    if (goldmOk.ok) expect(goldmOk.lots).toBe(1);
  });

  it('enforces 1.5% correlated Bullion & Energy bucket exposure caps independently', () => {
    const risk = new MCXRiskManager();
    const hours = new McxMarketHours();
    const settings = defaultSettingsFor('commodities'); // ₹1,00,000 -> 1.5% bucket cap = ₹1,500
    const daily = new PartitionedLedgerRepository().dailyStats('mcx_paper');
    const now = new Date('2026-12-01T12:30:00Z'); // 18:00 IST Tue

    // Existing GOLDM open position holding ₹1,200 Bullion risk (1.2% of capital)
    const openGold = {
      id: 'pos_1',
      ledger: 'mcx_paper' as const,
      engine: 'commodities' as const,
      mode: 'PAPER' as const,
      strategyId: 'MCX_US_SESSION_ORB',
      instrumentKey: 'MCX_FO|GOLDM_2027-01-05',
      symbol: 'GOLDM',
      segment: 'MCX' as const,
      side: 'BUY' as const,
      product: 'I' as const,
      quantity: 2,
      qtyMultiplier: 10,
      entryPrice: 75000,
      currentPrice: 75000,
      stopLoss: 74940, // 60 * 2 * 10 = ₹1,200 open Bullion risk
      target: 75120,
      bucket: 'BULLION',
      openedAt: now.getTime(),
      updatedAt: now.getTime(),
      state: 'OPEN' as const,
      unrealisedPnlRs: 0,
    };

    // Adding SILVERM (5x) with ₹500 risk pushes Bullion to ₹1,700 > ₹1,500 (1.5% cap) -> CORR_BUCKET_CAP!
    const silverBlocked = risk.evaluate({
      contract: makeSpec('SILVERM', '2027-01-05'),
      daysToExpiry: 24,
      product: 'I',
      strategyStyle: 'TREND',
      entryRs: 90000,
      atrRs: 66.67,
      slAtrMult: 1.5, // ~₹500/lot risk
      now,
      settings,
      daily,
      openPositions: [openGold],
      marketHours: hours,
    });
    expect(silverBlocked.ok).toBe(false);
    if (!silverBlocked.ok) expect(silverBlocked.code).toBe('CORR_BUCKET_CAP');

    // CRUDEOILM (ENERGY bucket) is uncorrelated with BULLION -> still allowed!
    const crudeAllowed = risk.evaluate({
      contract: makeSpec('CRUDEOILM', '2027-01-19'),
      daysToExpiry: 30,
      product: 'I',
      strategyStyle: 'TREND',
      entryRs: 5800,
      atrRs: 30,
      slAtrMult: 1.5, // ₹450 risk
      now,
      settings,
      daily,
      openPositions: [openGold],
      marketHours: hours,
    });
    expect(crudeAllowed.ok).toBe(true);
  });

  it('enforces T-5 auto-rollover, EIA Wed/Thu blackouts, 1.5% spread guard, and 23:10/23:35 DST square-off', () => {
    const risk = new MCXRiskManager();
    const hours = new McxMarketHours();
    const settings = defaultSettingsFor('commodities');
    const daily = new PartitionedLedgerRepository().dailyStats('mcx_paper');

    // 1. Auto-rollover skips contract with <= 5 trading days to expiry
    const master = new McxContractMaster([
      makeSpec('GOLDM', '2026-12-04'), // 3 trading days from Dec 1 -> MUST roll!
      makeSpec('GOLDM', '2027-01-05'), // 25 trading days -> selected!
    ]);
    const picked = master.selectActiveFuture('GOLDM', new Date('2026-12-01T06:00:00Z'), 5);
    expect(picked?.contract.expiry).toBe('2027-01-05');
    expect(picked?.rolledFrom).toContain('2026-12-04');

    // 2. T-5 pre-expiry blocks fresh entry directly
    const t5Block = risk.evaluate({
      contract: makeSpec('GOLDM', '2026-12-04'),
      daysToExpiry: 3,
      product: 'D',
      strategyStyle: 'SWING',
      entryRs: 75000,
      atrRs: 40,
      slAtrMult: 1.5,
      now: new Date('2026-12-01T12:30:00Z'),
      settings,
      daily,
      openPositions: [],
      marketHours: hours,
    });
    expect(t5Block.ok).toBe(false);
    if (!t5Block.ok) expect(t5Block.code).toBe('T5_PRE_EXPIRY_CUTOFF');

    // 3. Weekly EIA Crude Oil Inventory blackout (Wednesday 2026-07-08 19:50 IST = 14:20 UTC, summer DST release 20:00 IST)
    const eiaWed = new Date('2026-07-08T14:20:00Z');
    const eiaBlock = risk.evaluate({
      contract: makeSpec('CRUDEOILM', '2026-08-19'),
      daysToExpiry: 30,
      product: 'I',
      strategyStyle: 'BREAKOUT',
      entryRs: 6000,
      atrRs: 30,
      slAtrMult: 1.5,
      now: eiaWed,
      settings,
      daily,
      openPositions: [],
      marketHours: hours,
    });
    expect(eiaBlock.ok).toBe(false);
    if (!eiaBlock.ok) expect(eiaBlock.code).toBe('NEWS_BLACKOUT_EIA');

    // 4. Spread > 1.5% guard
    const wideSpread = risk.evaluate({
      contract: makeSpec('CRUDEOILM', '2027-01-19'),
      daysToExpiry: 30,
      product: 'I',
      strategyStyle: 'TREND',
      entryRs: 6000,
      bidRs: 5950,
      askRs: 6060, // 1.83% spread > 1.5%
      atrRs: 30,
      slAtrMult: 1.5,
      now: new Date('2026-12-01T12:30:00Z'),
      settings,
      daily,
      openPositions: [],
      marketHours: hours,
    });
    expect(wideSpread.ok).toBe(false);
    if (!wideSpread.ok) expect(wideSpread.code).toBe('SPREAD_WIDE');

    // 5. Summer DST 23:10 IST kill switch (2026-07-07 23:10 IST = 17:40 UTC)
    const dummyPos = {
      id: 'p1', ledger: 'mcx_paper' as const, engine: 'commodities' as const, mode: 'PAPER' as const,
      strategyId: 'MCX_US_SESSION_ORB', instrumentKey: 'MCX_FO|GOLDM', symbol: 'GOLDM',
      segment: 'MCX' as const, side: 'BUY' as const, product: 'I' as const, quantity: 1, qtyMultiplier: 10,
      entryPrice: 75000, currentPrice: 75050, stopLoss: 74940, target: 75150,
      openedAt: Date.parse('2026-07-07T13:00:00Z'), updatedAt: Date.parse('2026-07-07T17:40:00Z'),
      state: 'OPEN' as const, unrealisedPnlRs: 500,
    };
    const killSummer = risk.shouldAutoExit(new Date('2026-07-07T17:40:00Z'), dummyPos, hours, 20);
    expect(killSummer).toBe('MCX_SQUAREOFF_2310');

    // Winter DST (Dec): at 23:10 IST still open; kills at 23:35 IST (18:05 UTC)
    expect(risk.shouldAutoExit(new Date('2026-12-01T17:40:00Z'), dummyPos, hours, 20)).toBeNull();
    expect(risk.shouldAutoExit(new Date('2026-12-01T18:05:00Z'), dummyPos, hours, 20)).toBe('MCX_SQUAREOFF_2335');

    // 6. MCX CTT statutory charges check (0.01% CTT on non-agri futures sell)
    const chg = computeSegmentCharges({
      segment: 'MCX_FUTURES',
      entryPrice: 75000,
      exitPrice: 75100,
      quantity: 1,
      qtyMultiplier: 10,
      side: 'BUY',
    });
    expect(chg.grossPnl).toBe(1000);
    expect(chg.sttOrCtt).toBe(75.1); // 0.01% of ₹7,51,000 sell value
    expect(chg.netPnl).toBeLessThan(1000);
    expect(MCX_STRATEGIES).toHaveLength(6);
  });

  it('catches Upstox UDAPI1250 cleanly, halts MCX live retries, surfaces Tab 3 banner, and keeps Paper working', async () => {
    const clock = new FixedClock(new Date('2026-12-01T12:30:00Z')); // 18:00 IST Tue
    const settingsStore = new InMemorySettingsStore();
    const ledgerRepo = new PartitionedLedgerRepository();
    const restLimiter = new RestRateLimiter(clock);
    const orderLimiter = new OrderRateLimiter(clock);
    let placeCalls = 0;

    const fakeClient = {
      commodityFunds: async () => ok({ capital: 100_000, available: 100_000, used: 0 }),
      placeOrder: async () => {
        placeCalls += 1;
        return err(new UpstoxError('MCX_API_DISABLED', 'MCX orders via API temporarily disabled', 400, 'UDAPI1250'));
      },
      exitAllPositions: async () => ok({}),
    } as unknown as UpstoxClient;

    const liveExecutor = new UpstoxMcxLiveExecutor(fakeClient);
    const mcxMaster = new McxContractMaster([makeSpec('GOLDM', '2027-01-05')]);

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

    const commodities = new CommoditiesEngine({
      hub,
      ledgerRepo,
      orderLimiter,
      master: mcxMaster,
      marketHours: new McxMarketHours(),
      liveExecutor,
      clock,
    });
    const manager = new EngineManager({ settingsStore, ledgerRepo, clock });
    manager.register(commodities);
    await manager.initAll();

    // Switch to LIVE and attempt 2 entries -> 1st hits UDAPI1250, 2nd short-circuits WITHOUT retrying Upstox!
    await manager.switchMode('commodities', 'LIVE', { confirmLive: true });
    await manager.startEngine('commodities');

    const r1 = await commodities.evaluateEntry({
      strategyId: 'MCX_US_SESSION_ORB',
      strategyStyle: 'BREAKOUT',
      contract: mcxMaster.allContracts()[0]!,
      side: 'BUY',
      product: 'I',
      entryRs: 75000,
      stopLossRs: 74940,
      targetRs: 75100,
      atrRs: 40,
      slAtrMult: 1.5,
    });
    expect(r1.ok).toBe(false);
    expect(r1.reasonCode).toBe('UDAPI1250');

    const r2 = await commodities.evaluateEntry({
      strategyId: 'MCX_US_SESSION_ORB',
      strategyStyle: 'BREAKOUT',
      contract: mcxMaster.allContracts()[0]!,
      side: 'BUY',
      product: 'I',
      entryRs: 75000,
      stopLossRs: 74940,
      targetRs: 75100,
      atrRs: 40,
      slAtrMult: 1.5,
    });
    expect(r2.ok).toBe(false);
    expect(placeCalls).toBe(1); // Stopped retries immediately!

    // Tab 3 banner is populated
    expect(commodities.getApiDisabledBanner()?.code).toBe('UDAPI1250');

    // Switching back to PAPER still executes cleanly without any disruption!
    await manager.switchMode('commodities', 'PAPER');
    const paperRes = await commodities.evaluateEntry({
      strategyId: 'MCX_US_SESSION_ORB',
      strategyStyle: 'BREAKOUT',
      contract: mcxMaster.allContracts()[0]!,
      side: 'BUY',
      product: 'I',
      entryRs: 75000,
      stopLossRs: 74940,
      targetRs: 75100,
      atrRs: 40,
      slAtrMult: 1.5,
    });
    expect(paperRes.ok).toBe(true);
    expect(ledgerRepo.openPositions('mcx_paper')).toHaveLength(1);
  });
});
