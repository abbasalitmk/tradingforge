import { describe, expect, it, vi } from 'vitest';
import {
  FixedClock,
  istDateKey,
  rupeesToPaise,
  type Paise,
  type PositionState,
} from '@tradeforger/core';
import { PositionMachine } from '@tradeforger/execution';
import { DEFAULT_OPTION_PLAN, FnoDesk, FnoUniverse, pickFnoAutoUnderlyings, type DerivativeContract } from '@tradeforger/fno';
import { MarketFeed, PortfolioFeed } from '@tradeforger/feed';
import type { UpstoxClient } from '@tradeforger/upstox';
import { loadConfig } from './config.ts';
import { EngineUnit, type EntryOrder, type SharedRiskInputs } from './engine-unit.ts';
import { TransportGuard } from './transport-guard.ts';

function makeCfg() {
  return loadConfig({
    DATABASE_URL: 'postgres://test:test@localhost:5432/test',
    UPSTOX_API_KEY: 'test-api-key-123456',
    UPSTOX_API_SECRET: 'test-secret-1234',
    TF_ENGINE_TOKEN: '0123456789abcdef0123456789abcdef01234567',
    TF_MODE: 'PAPER',
    TF_AUTO_ENABLED: 'true',
    TF_FNO_ENABLED: 'true',
    TF_FNO_UNDERLYINGS: 'NIFTY,BANKNIFTY,FINNIFTY',
    TF_MAX_SPEND_PER_TRADE: '10000',
    TF_MAX_DEPLOYED_CAPITAL: '50000',
    TF_DAILY_LOSS_LIMIT_PCT: '2',
  });
}

function makeFakeClient() {
  const placeGtt = vi.fn(async () => ({ ok: true as const, value: { data: { gtt_order_ids: ['gtt_live_1'] } } }));
  const cancelGtt = vi.fn(async () => ({ ok: true as const, value: { data: { gtt_order_ids: ['gtt_live_1'] } } }));
  const getGtt = vi.fn(async () => ({ ok: true as const, value: [] }));
  const orderBook = vi.fn(async () => ({ ok: true as const, value: [] }));
  const placeOrder = vi.fn(async () => ({ ok: true as const, value: { data: { order_ids: ['ord_live_1'] } } }));
  const exitAllPositions = vi.fn(async () => ({ ok: true as const, value: { data: { order_ids: ['exit_1'] } } }));
  const client = {
    placeGtt,
    cancelGtt,
    getGtt,
    orderBook,
    placeOrder,
    exitAllPositions,
  } as unknown as UpstoxClient;
  return { client, placeGtt, cancelGtt, placeOrder, exitAllPositions };
}

function makeMachine() {
  const transitions: Array<{ id: string; from: PositionState; to: PositionState }> = [];
  const machine = new PositionMachine(async (p, from, to) => {
    transitions.push({ id: p.id, from, to });
  });
  return { machine, transitions };
}

describe('Two-Engine Concurrency & Isolation (Equity + F&O)', () => {
  it('runs Equity LIVE and F&O PAPER simultaneously with zero broker cross-leakage', async () => {
    // 10:15 IST on a Tuesday — inside NSE morning entry window
    const clock = new FixedClock(new Date('2026-12-01T10:15:00+05:30'));
    const cfg = makeCfg();
    const fake = makeFakeClient();
    const { machine } = makeMachine();

    const equity = new EngineUnit({
      id: 'equity',
      clock,
      cfg,
      client: fake.client,
      machine,
      accountCapitalPaise: () => rupeesToPaise(200_000),
      onDryRun: () => undefined,
      onPositionClosed: () => undefined,
    });
    const fno = new EngineUnit({
      id: 'fno',
      clock,
      cfg,
      client: fake.client,
      machine,
      accountCapitalPaise: () => rupeesToPaise(200_000),
      onDryRun: () => undefined,
      onPositionClosed: () => undefined,
    });

    // Arm ONLY Equity for LIVE; F&O must remain strictly PAPER.
    equity.armLive('test-user');
    expect(equity.currentMode()).toBe('LIVE');
    expect(equity.trader.activeBroker).toBe('UPSTOX');
    expect(fno.currentMode()).toBe('PAPER');
    expect(fno.trader.activeBroker).toBe('PAPER');

    // Feed a tick to F&O paper broker and open an F&O paper trade
    const optKey = 'NSE_FO|49001';
    fno.paperBroker.onTick({ instrumentKey: optKey, ltp: 180, ts: clock.ms() });
    const fnoRes = await fno.trader.open({
      segment: 'FO',
      style: 'INTRADAY',
      signalId: 'sig_fno_1',
      instrumentKey: optKey,
      symbol: 'NIFTY26DEC24500CE',
      side: 'BUY',
      quantity: 75,
      product: 'I',
      entry: rupeesToPaise(180),
      stopLoss: rupeesToPaise(140),
      target: rupeesToPaise(260),
      trailingGap: null,
      costPaise: rupeesToPaise(13_500),
      timeStopMin: 30,
      underlyingSymbol: 'NIFTY',
      strategyId: 'ORB_15M',
      quality: 82,
    });
    expect(fnoRes.ok).toBe(true);
    // ZERO Upstox API calls made for F&O PAPER order
    expect(fake.placeGtt).not.toHaveBeenCalled();
    expect(fno.trader.live('PAPER')).toHaveLength(1);
    expect(fno.trader.live('UPSTOX')).toHaveLength(0);

    // Now open an Equity LIVE trade simultaneously — must route to Upstox GTT
    const eqKey = 'NSE_EQ|INE002A01018';
    const eqRes = await equity.trader.open({
      segment: 'EQ',
      style: 'INTRADAY',
      signalId: 'sig_eq_1',
      instrumentKey: eqKey,
      symbol: 'RELIANCE',
      side: 'BUY',
      quantity: 5,
      product: 'I',
      entry: rupeesToPaise(1300),
      stopLoss: rupeesToPaise(1285),
      target: rupeesToPaise(1335),
      trailingGap: null,
      costPaise: rupeesToPaise(6_500),
      timeStopMin: null,
      strategyId: 'ORB_15M',
      quality: 88,
    });
    expect(eqRes.ok).toBe(true);
    expect(fake.placeGtt).toHaveBeenCalledTimes(1);
    expect(equity.trader.live('UPSTOX')).toHaveLength(1);
    expect(equity.trader.live('PAPER')).toHaveLength(0);

    // Reverse: disarm Equity to PAPER, arm F&O to LIVE — completely independent
    equity.disarmToPaper();
    fno.armLive('test-user');
    expect(equity.currentMode()).toBe('PAPER');
    expect(fno.currentMode()).toBe('LIVE');
    // Equity's open LIVE position remains managed on UPSTOX even after disarming!
    expect(equity.trader.live('UPSTOX')).toHaveLength(1);
  });

  it('supports Shadow PAPER while LIVE on the exact same symbol and flattens UPSTOX without touching PAPER', async () => {
    const clock = new FixedClock(new Date('2026-12-01T10:20:00+05:30'));
    const cfg = makeCfg();
    const fake = makeFakeClient();
    const { machine } = makeMachine();

    const equity = new EngineUnit({
      id: 'equity',
      clock,
      cfg,
      client: fake.client,
      machine,
      accountCapitalPaise: () => rupeesToPaise(200_000),
      onDryRun: () => undefined,
      onPositionClosed: () => undefined,
    });
    equity.armLive('test-user');

    const key = 'NSE_EQ|INE009A01021';
    equity.paperBroker.onTick({ instrumentKey: key, ltp: 1850, ts: clock.ms() });

    const baseIntent = {
      segment: 'EQ' as const,
      style: 'INTRADAY' as const,
      signalId: 'sig_infy_1',
      instrumentKey: key,
      symbol: 'INFY',
      side: 'BUY' as const,
      quantity: 4,
      product: 'I' as const,
      entry: rupeesToPaise(1850),
      stopLoss: rupeesToPaise(1830),
      target: rupeesToPaise(1890),
      trailingGap: null,
      costPaise: rupeesToPaise(7_400),
      timeStopMin: null,
      strategyId: 'VWAP_PULLBACK',
      quality: 84,
    };

    // Open LIVE order on UPSTOX
    const liveOrder = await equity.trader.open(baseIntent);
    expect(liveOrder.ok).toBe(true);
    expect(fake.placeGtt).toHaveBeenCalledTimes(1);

    // Open Shadow PAPER order on the EXACT same instrument simultaneously
    const shadowOrder = await equity.trader.open(
      { ...baseIntent, signalId: 'sig_infy_shadow', aiMeta: { verdict: 'CONFIRM', grade: 'A', confidence: 86, enforced: false } },
      { broker: 'PAPER' },
    );
    expect(shadowOrder.ok).toBe(true);
    expect(fake.placeGtt).toHaveBeenCalledTimes(1); // still 1 — shadow never touched Upstox
    expect(equity.trader.live('UPSTOX')).toHaveLength(1);
    expect(equity.trader.live('PAPER')).toHaveLength(1);
    expect(equity.trader.ordersTodayFor('UPSTOX')).toBe(1);
    expect(equity.trader.ordersTodayFor('PAPER')).toBe(1);

    // Flatten ONLY UPSTOX (as in Global Kill LIVE_ONLY) — Shadow PAPER stays alive!
    const flattened = await equity.trader.flattenBroker('UPSTOX');
    expect(flattened).toBe(1);
    expect(equity.trader.live('PAPER')).toHaveLength(1);
    // Verify Upstox exitAllPositions was segment-scoped to NSE_EQ
    expect(fake.exitAllPositions).toHaveBeenCalledWith({ segment: 'NSE_EQ' });
  });

  it('isolates circuit breakers, manual halts, sizing, limits, and persisted settings per engine', () => {
    const clock = new FixedClock(new Date('2026-12-01T10:30:00+05:30'));
    const cfg = makeCfg();
    const fake = makeFakeClient();
    const { machine } = makeMachine();

    const equity = new EngineUnit({
      id: 'equity',
      clock,
      cfg,
      client: fake.client,
      machine,
      accountCapitalPaise: () => rupeesToPaise(200_000),
      onDryRun: () => undefined,
      onPositionClosed: () => undefined,
    });
    const fno = new EngineUnit({
      id: 'fno',
      clock,
      cfg,
      client: fake.client,
      machine,
      accountCapitalPaise: () => rupeesToPaise(200_000),
      onDryRun: () => undefined,
      onPositionClosed: () => undefined,
    });

    // F&O limits that follow the capital: spend = 5 × the risk per trade, deployed = 25% of capital.
    fno.sizing = { ...fno.sizing, riskPct: 1 };
    fno.limits = { ...fno.limits, autoFromCapital: true, autoSpendRiskMultiple: 5, autoDeployedPct: 25 };
    expect(fno.effectiveLimits(rupeesToPaise(200_000))).toEqual({ maxSpendPerTrade: 10_000, maxDeployed: 50_000, auto: true });
    expect(fno.effectiveLimits(rupeesToPaise(400_000))).toMatchObject({ maxSpendPerTrade: 20_000, maxDeployed: 100_000 });
    expect(fno.limitsNow('UPSTOX', rupeesToPaise(400_000)).maxSpendPerTradePaise).toBe(rupeesToPaise(20_000));
    // Without a known capital, or switched off, the fixed rupee limits apply.
    expect(fno.effectiveLimits(null).auto).toBe(false);
    fno.limits = { ...fno.limits, autoFromCapital: false };
    expect(fno.effectiveLimits(rupeesToPaise(400_000)).maxSpendPerTrade).toBe(fno.limits.maxSpendPerTrade);

    // The LIVE per-trade breaker allows the risk a trade was sized with, never less than the 1% default.
    equity.sizing = { ...equity.sizing, riskPct: 2 };
    expect(equity.limitsNow('UPSTOX').perTradeLossPct).toBe(2);
    equity.sizing = { ...equity.sizing, riskPct: 0.5 };
    expect(equity.limitsNow('UPSTOX').perTradeLossPct).toBe(1);

    const healthyInputs = (divergence: boolean): SharedRiskInputs => ({
      ltpOf: () => 100,
      lastTickMs: clock.ms(),
      brokerDivergence: divergence,
      accountCapitalPaise: rupeesToPaise(200_000),
      accountUsedPaise: 0 as Paise,
      accountAvailablePaise: rupeesToPaise(200_000),
    });

    // Halt Equity — F&O must remain clear to trade
    equity.manualHalt = true;
    expect(equity.verdict(healthyInputs(false)).allowEntries).toBe(false);
    expect(fno.verdict(healthyInputs(false)).allowEntries).toBe(true);

    // Edit F&O settings independently & round-trip persistence
    fno.fnoConfig = { ...fno.fnoConfig, symbols: ['NIFTY', 'FINNIFTY'], instrument: 'FUTURES', maxLots: 5, timeStopMin: 45 };
    fno.limits = { maxSpendPerTrade: 25_000, maxDeployed: 120_000, dailyLossLimitPct: 3, autoFromCapital: false, autoSpendRiskMultiple: 5, autoDeployedPct: 25 };
    const persisted = fno.toPersisted();

    const fnoReloaded = new EngineUnit({
      id: 'fno',
      clock,
      cfg,
      client: fake.client,
      machine,
      accountCapitalPaise: () => rupeesToPaise(200_000),
      onDryRun: () => undefined,
      onPositionClosed: () => undefined,
    });
    fnoReloaded.hydratePersisted(persisted);
    expect(fnoReloaded.fnoConfig.symbols).toEqual(['NIFTY', 'FINNIFTY']);
    expect(fnoReloaded.fnoConfig.instrument).toBe('FUTURES');
    expect(fnoReloaded.fnoConfig.maxLots).toBe(5);
    expect(fnoReloaded.fnoConfig.timeStopMin).toBe(45);
    expect(fnoReloaded.limits.maxDeployed).toBe(120_000);
    // Equity's limits are untouched
    expect(equity.limits.maxDeployed).toBe(50_000);

    // Post-loss re-entry cooldown (30m default) vs post-win cooldown (5m default)
    equity.recordExitTime('PAPER', 'TCS', clock.ms() - 10 * 60_000, true);
    expect(equity.reentryWaitSec('TCS', 'PAPER')).toBe(20 * 60);
    equity.recordExitTime('PAPER', 'INFY', clock.ms() - 10 * 60_000, false);
    expect(equity.reentryWaitSec('INFY', 'PAPER')).toBe(0);
    // Closed trades count per broker, once per position, and only today's (second entry a day)
    const closed = (at: number) => ({ at, side: 'BUY' as const, entry: 100, exit: 101, resultR: 1 });
    equity.recordClosedTrade('PAPER', 'INFY', 'old', closed(clock.ms() - 86_400_000));
    equity.recordClosedTrade('PAPER', 'INFY', 'p1', closed(clock.ms() - 10 * 60_000));
    equity.recordClosedTrade('PAPER', 'INFY', 'p1', closed(clock.ms() - 10 * 60_000));
    expect(equity.tradesToday('INFY', 'PAPER')).toHaveLength(1);
    equity.recordClosedTrade('PAPER', 'INFY', 'p2', closed(clock.ms() - 5 * 60_000));
    expect(equity.tradesToday('INFY', 'PAPER').map((t) => t.at)).toEqual([clock.ms() - 10 * 60_000, clock.ms() - 5 * 60_000]);
    expect(equity.tradesToday('INFY', 'UPSTOX')).toEqual([]);
    // F&O option trail defaults persist and survive reload
    expect(fnoReloaded.fnoConfig.optionTrailStartR).toBe(1.2);
    expect(fnoReloaded.fnoConfig.optionTrailGapR).toBe(0.8);
    expect(fnoReloaded.fnoConfig.paperMaxLots).toBe(10);
  });

  it('scopes UpstoxBroker flatten to NSE_FO on F&O engine and enables freeze slicing', async () => {
    const clock = new FixedClock(new Date('2026-12-01T10:35:00+05:30'));
    const cfg = makeCfg();
    const fake = makeFakeClient();
    const { machine } = makeMachine();

    const fno = new EngineUnit({
      id: 'fno',
      clock,
      cfg,
      client: fake.client,
      machine,
      accountCapitalPaise: () => rupeesToPaise(300_000),
      onDryRun: () => undefined,
      onPositionClosed: () => undefined,
    });
    fno.armLive('test-user');

    const broker = fno.ensureUpstoxBroker();
    await broker.exitAllPositions();
    expect(fake.exitAllPositions).toHaveBeenCalledWith({ segment: 'NSE_FO' });

    // Also verify NSE_FO freeze slicing defaults to true on exits
    broker.adopt({
      positionId: 'pos_fo_1' as never,
      gttOrderId: 'gtt_fo_1',
      instrumentKey: 'NSE_FO|49001',
      side: 'BUY',
      product: 'I',
      entryDone: true,
    });
    const exitRes = await broker.exitPosition({
      positionId: 'pos_fo_1' as never,
      instrumentKey: 'NSE_FO|49001',
      side: 'SELL',
      quantity: 3000,
      product: 'I',
    });
    expect(exitRes.ok).toBe(true);
    expect(fake.placeOrder).toHaveBeenCalledWith(expect.objectContaining({ slice: true, instrument_token: 'NSE_FO|49001' }));
  });

  it('hot-reloads FnoDesk settings via updateSettings() without restart', () => {
    const clock = new FixedClock(new Date('2026-12-01T10:00:00+05:30'));
    const fake = makeFakeClient();
    const desk = new FnoDesk({
      client: fake.client,
      clock,
      ltpOf: () => null,
      settings: {
        symbols: ['NIFTY', 'BANKNIFTY'],
        instrument: 'OPTIONS',
        minDte: 1,
        refreshMs: 60_000,
        plan: DEFAULT_OPTION_PLAN,
      },
    });

    const updated = desk.updateSettings({
      symbols: ['NIFTY', 'FINNIFTY', 'MIDCPNIFTY'],
      instrument: 'FUTURES',
      minDte: 2,
      refreshMs: 30_000,
      plan: { maxIv: 45, trail: true, strike: { targetDelta: 0.6, maxSpreadPct: 2 } },
    });

    expect(updated.symbols).toEqual(['NIFTY', 'FINNIFTY', 'MIDCPNIFTY']);
    expect(updated.instrument).toBe('FUTURES');
    expect(updated.minDte).toBe(2);
    expect(updated.refreshMs).toBe(30_000);
    expect(updated.plan.maxIv).toBe(45);
    expect(updated.plan.trail).toBe(true);
    expect(updated.plan.strike.targetDelta).toBe(0.6);
    expect(updated.plan.strike.maxSpreadPct).toBe(2);
  });

  it('tracks WS failover, 429 cooldown, recovery probes, Force HTTP, and SEBI OPS / REST telemetry in TransportGuard', () => {
    let nowMs = new Date('2026-12-01T10:15:00+05:30').getTime();
    const clock = { now: () => new Date(nowMs), ms: () => nowMs };
    const guard = new TransportGuard(clock);
    const feed = new MarketFeed(async () => 'wss://example.test/market', clock, { autoReconnect: false });
    const pFeed = new PortfolioFeed(async () => 'wss://example.test/portfolio', clock);

    const limiterStats = {
      order: { lastSecond: 3, lastMinute: 18, last30Min: 95 },
      standard: { lastSecond: 2, lastMinute: 45, last30Min: 420 },
      candle: { lastSecond: 1, lastMinute: 12, last30Min: 140 },
    };

    // 3 consecutive WS drops trip automatic HTTP fallback
    guard.onWsCloseOrError('e1');
    guard.onWsCloseOrError('e2');
    expect(guard.isHttpFallback).toBe(false);
    guard.onWsCloseOrError('e3');
    expect(guard.isHttpFallback).toBe(true);

    // 429 cooldown blocks immediate polling
    guard.onRateLimit(10_000);
    expect(guard.canPollNow()).toBe(false);
    nowMs += 11_000;
    expect(guard.canPollNow()).toBe(true);

    // Recovery probe fires after 60s
    expect(guard.shouldProbeWsRecovery()).toBe(false);
    nowMs += 55_000;
    expect(guard.shouldProbeWsRecovery()).toBe(true);

    // WS opens -> recovers cleanly
    guard.onWsOpen();
    expect(guard.isHttpFallback).toBe(false);

    // Diagnostics report accurate SEBI OPS + 30m REST utilization
    const diag = guard.diagnostics(feed, pFeed, limiterStats, nowMs - 1_500);
    expect(diag.recoveryCount).toBe(1);
    expect(diag.http429Count).toBe(1);
    expect(diag.orderRate.opsCurrent).toBe(3);
    expect(diag.orderRate.opsRegulatoryLimit).toBe(10);
    expect(diag.restBudget.used30m).toBe(560);
    expect(diag.restBudget.utilizationPct30m).toBe(40);

    // Adaptive HTTP polling slows under high REST budget and tightens when LIVE positions are open
    expect(guard.effectivePollIntervalMs({ hasLivePositions: false, budgetPct30m: 30 })).toBe(5_000);
    expect(guard.effectivePollIntervalMs({ hasLivePositions: true, budgetPct30m: 30 })).toBe(3_500);
    expect(guard.effectivePollIntervalMs({ hasLivePositions: true, budgetPct30m: 70 })).toBe(8_000);
    expect(guard.effectivePollIntervalMs({ hasLivePositions: true, budgetPct30m: 90 })).toBe(12_000);

    // Manual Force HTTP disables WS probes until released
    guard.setForceHttp(true);
    expect(guard.isForcedHttp).toBe(true);
    expect(guard.shouldProbeWsRecovery()).toBe(false);
    guard.setForceHttp(false);
    expect(guard.isForcedHttp).toBe(false);
  });

  it('isolates orderTimestamps per broker in snapshot() and tracks holdsAny() across PAPER + UPSTOX', async () => {
    const clock = new FixedClock(new Date('2026-12-01T10:25:00+05:30'));
    const cfg = makeCfg();
    const fake = makeFakeClient();
    const { machine } = makeMachine();

    const equity = new EngineUnit({
      id: 'equity',
      clock,
      cfg,
      client: fake.client,
      machine,
      accountCapitalPaise: () => rupeesToPaise(200_000),
      onDryRun: () => undefined,
      onPositionClosed: () => undefined,
    });
    equity.armLive('test-user');

    const key = 'NSE_EQ|INE040A01034';
    equity.paperBroker.onTick({ instrumentKey: key, ltp: 1700, ts: clock.ms() });

    // Open ONLY on Shadow PAPER while activeBroker is UPSTOX
    const shadow = await equity.trader.open({
      segment: 'EQ',
      style: 'INTRADAY',
      signalId: 'sig_shadow_only',
      instrumentKey: key,
      symbol: 'HDFCBANK',
      side: 'BUY',
      quantity: 3,
      product: 'I',
      entry: rupeesToPaise(1700),
      stopLoss: rupeesToPaise(1680),
      target: rupeesToPaise(1740),
      trailingGap: null,
      costPaise: rupeesToPaise(5_100),
      timeStopMin: null,
    }, { broker: 'PAPER' });
    expect(shadow.ok).toBe(true);

    const inputs: SharedRiskInputs = {
      ltpOf: () => 1700,
      lastTickMs: clock.ms(),
      brokerDivergence: false,
      accountCapitalPaise: rupeesToPaise(200_000),
      accountUsedPaise: 0 as Paise,
      accountAvailablePaise: rupeesToPaise(200_000),
    };

    // Snapshot for PAPER sees 1 order timestamp; snapshot for UPSTOX sees 0 (no cross-bleed!)
    expect(equity.snapshot(inputs, 'PAPER').orderTimestamps).toHaveLength(1);
    expect(equity.snapshot(inputs, 'UPSTOX').orderTimestamps).toHaveLength(0);

    // holds() defaults to activeBroker (UPSTOX -> false), while holdsAny() catches Shadow PAPER -> true!
    expect(equity.trader.holds(key, 'UPSTOX')).toBe(false);
    expect(equity.trader.holds(key, 'PAPER')).toBe(true);
    expect(equity.trader.holdsAny(key)).toBe(true);
  });

  it('auto-disarms activeBroker back to PAPER when session-end LIVE arm expires', () => {
    let nowMs = new Date('2026-12-01T15:25:00+05:30').getTime();
    const clock = { now: () => new Date(nowMs), ms: () => nowMs };
    const cfg = makeCfg();
    const fake = makeFakeClient();
    const { machine } = makeMachine();

    const fno = new EngineUnit({
      id: 'fno',
      clock,
      cfg,
      client: fake.client,
      machine,
      accountCapitalPaise: () => rupeesToPaise(200_000),
      onDryRun: () => undefined,
      onPositionClosed: () => undefined,
    });

    fno.armLive('test-user');
    expect(fno.currentMode()).toBe('LIVE');
    expect(fno.trader.activeBroker).toBe('UPSTOX');
    expect(fno.reconcileArmExpiry()).toBe(false);

    // Advance past 15:30 IST session end
    nowMs = new Date('2026-12-01T15:31:00+05:30').getTime();
    expect(fno.reconcileArmExpiry()).toBe(true);
    expect(fno.currentMode()).toBe('PAPER');
    expect(fno.trader.activeBroker).toBe('PAPER');
    expect(fno.arm.mode).toBe('PAPER');
  });

  it('caps exposureRoomPaise at maxDeployed even with intraday leverage > 1 and guards zero account capital', () => {
    const clock = new FixedClock(new Date('2026-12-01T10:30:00+05:30'));
    const cfg = makeCfg();
    const fake = makeFakeClient();
    const { machine } = makeMachine();

    const equity = new EngineUnit({
      id: 'equity',
      clock,
      cfg,
      client: fake.client,
      machine,
      accountCapitalPaise: () => rupeesToPaise(200_000),
      onDryRun: () => undefined,
      onPositionClosed: () => undefined,
    });
    equity.limits = { ...equity.limits, maxDeployed: 50_000 };
    equity.auto = { ...equity.auto, maxLeverage: 3 };
    equity.armLive('test-user');

    // Zero or null broker capital safely falls back to configured maxDeployed ceiling
    expect(equity.liveCapitalPaise(0 as Paise)).toBe(rupeesToPaise(50_000));
    expect(equity.liveCapitalPaise(null)).toBe(rupeesToPaise(50_000));

    // Even with 3x intraday leverage on ₹40k capital (₹120k levered), room never exceeds maxDeployed (₹50k)
    expect(equity.exposureRoomPaise('I', rupeesToPaise(40_000), 'UPSTOX')).toBe(rupeesToPaise(50_000));
    // With ₹10k capital and 3x leverage, levered cap (₹30k) is tighter than maxDeployed (₹50k)
    expect(equity.exposureRoomPaise('I', rupeesToPaise(10_000), 'UPSTOX')).toBe(rupeesToPaise(30_000));
    // Delivery (product 'D') never applies intraday leverage
    expect(equity.exposureRoomPaise('D', rupeesToPaise(10_000), 'UPSTOX')).toBe(rupeesToPaise(10_000));

    // One intraday trade: a third of the same buying power, PAPER from its own capital; delivery is not split.
    expect(equity.auto.equalShares).toBe(3);
    expect(equity.equalSharePaise('I', rupeesToPaise(10_000), 'UPSTOX')).toBe(rupeesToPaise(10_000));
    expect(equity.equalSharePaise('I', rupeesToPaise(40_000), 'UPSTOX')).toBe(Math.floor(rupeesToPaise(50_000) / 3));
    expect(equity.equalSharePaise('I', rupeesToPaise(10_000), 'PAPER')).toBe(rupeesToPaise(equity.auto.paperCapital));
    expect(equity.equalSharePaise('D', rupeesToPaise(10_000), 'UPSTOX')).toBeNull();
    equity.auto = { ...equity.auto, equalShares: 0 };
    expect(equity.equalSharePaise('I', rupeesToPaise(10_000), 'UPSTOX')).toBeNull();
  });

  it('30 Dec 2026: an order that never filled gives its place in the daily limit back', () => {
    const clock = new FixedClock(new Date('2026-12-01T10:30:00+05:30'));
    const cfg = makeCfg();
    const fake = makeFakeClient();
    const { machine } = makeMachine();

    const equity = new EngineUnit({
      id: 'equity',
      clock,
      cfg,
      client: fake.client,
      machine,
      accountCapitalPaise: () => rupeesToPaise(200_000),
      onDryRun: () => undefined,
      onPositionClosed: () => undefined,
    });
    const at = (hhmm: string) => new Date(`${istDateKey(clock.now())}T${hhmm}:00+05:30`).getTime();
    const note = (id: string, hhmm: string, over: Partial<EntryOrder> = {}) =>
      equity.noteEntry({ id, broker: 'UPSTOX', openedAt: at(hhmm), state: 'CLOSED', filledQuantity: 10, exitReason: 'TARGET', ...over });
    const expired = { state: 'CANCELLED', filledQuantity: 0, exitReason: 'expired: the price did not reach the order in time' } as const;
    for (const [id, hhmm] of [['PGEL', '09:35'], ['CUB', '09:45'], ['BHARATFORG', '10:26'], ['DALBHARAT', '12:00']] as const) note(id, hhmm);
    for (const id of ['MFSL', 'UPL', 'TDPOWERSYS', 'NYKAA', 'MARINE', 'IIFL']) note(id, '10:00', expired);
    expect(equity.entryTally('UPSTOX')).toEqual({ count: 4, bySession: { MORNING: 3, AFTERNOON: 0 } });
    // Waiting orders, part fills and PAPER's own entries.
    note('WAITS', '13:40', { state: 'ENTRY_ACKED', filledQuantity: 0, exitReason: null });
    note('PART', '13:45', { state: 'CANCELLED', filledQuantity: 3 });
    note('REFUSED', '13:50', { state: 'REJECTED', filledQuantity: 0, exitReason: 'invalid price' });
    note('PAPER', '10:00', { broker: 'PAPER' });
    expect(equity.entryTally('UPSTOX')).toEqual({ count: 6, bySession: { MORNING: 3, AFTERNOON: 2 } });
    expect(equity.entryTally('PAPER').count).toBe(1);
    // The position as it is now counts, not as it was when the order went out.
    equity.trader.restore({ ...equity.trader.positions.get('WAITS' as never), id: 'WAITS', broker: 'UPSTOX', openedAt: at('13:40'), ...expired } as never);
    expect(equity.entryTally('UPSTOX').count).toBe(5);
    equity.resetEntries();
    expect(equity.entryTally('UPSTOX').count).toBe(0);
  });

  it('31 Dec 2026: LIVE equity counts what open trades can still lose in the daily loss limit, PAPER does not', () => {
    const clock = new FixedClock(new Date('2026-12-31T10:07:00+05:30'));
    const { machine } = makeMachine();
    const capital = rupeesToPaise(51_320);
    const equity = new EngineUnit({
      id: 'equity', clock, cfg: makeCfg(), client: makeFakeClient().client, machine,
      accountCapitalPaise: () => capital, onDryRun: () => undefined, onPositionClosed: () => undefined,
    });
    equity.limits = { ...equity.limits, dailyLossLimitPct: 3, maxDeployed: 500_000 };
    const prices: Record<string, number> = {};
    const add = (id: string, broker: 'UPSTOX' | 'PAPER', over: object) => equity.trader.restore({
      id, instrumentKey: id, symbol: id, segment: 'EQ', style: 'INTRADAY', product: 'I', broker, side: 'BUY', state: 'MANAGING',
      quantity: 100, filledQuantity: 100, entry: rupeesToPaise(400), avgEntry: rupeesToPaise(400), stopLoss: rupeesToPaise(396), target: rupeesToPaise(408),
      costPaise: rupeesToPaise(40_000), openedAt: clock.ms(), ...over,
    } as never);
    const inputs = (over: object = {}) => ({
      accountCapitalPaise: capital, accountUsedPaise: null, lastTickMs: clock.ms(), brokerDivergence: false,
      ltpOf: (k: string) => prices[k] ?? null, ...over,
    }) as never;
    const risk = () => (equity.snapshot(inputs(), 'UPSTOX').openRiskPaise ?? 0) / 100;
    const trips = (b: 'UPSTOX' | 'PAPER') => equity.verdict(inputs(), b).trips.map((t) => t.id);

    // ₹400 to the stop plus charges; the price nearer the stop moves the loss from "can" to "is".
    add('HELD', 'UPSTOX', {});
    expect(risk()).toBeGreaterThan(400);
    expect(risk()).toBeLessThan(480);
    const full = risk();
    prices['HELD'] = 397;
    expect(risk()).toBeCloseTo(full - 300, 0);
    // The stop moved up to ₹402 with the price at ₹405: only the ₹300 above it is at risk.
    prices['HELD'] = 405;
    add('HELD', 'UPSTOX', { virtualStopPaise: rupeesToPaise(402) });
    expect(risk()).toBeCloseTo(full - 100, 0);
    // A waiting sell order counts as if it fills; a delivery trade and PAPER's trades do not count.
    prices['HELD'] = 400;
    add('HELD', 'UPSTOX', {});
    add('WAITS', 'UPSTOX', { side: 'SELL', state: 'ENTRY_ACKED', filledQuantity: 0, avgEntry: null, stopLoss: rupeesToPaise(404) });
    expect(risk()).toBeCloseTo(2 * full, -1);
    add('SWING', 'UPSTOX', { product: 'D', style: 'SWING' });
    add('PAPER', 'PAPER', {});
    expect(risk()).toBeCloseTo(2 * full, -1);
    expect(trips('UPSTOX')).not.toContain('OPEN_RISK');

    // 3% of ₹51,320 is ₹1,540: two more trades of ₹400 risk reach it, before anything is lost.
    add('THIRD', 'UPSTOX', {});
    expect(trips('UPSTOX')).not.toContain('OPEN_RISK');
    add('FOURTH', 'UPSTOX', {});
    expect(trips('UPSTOX')).toContain('OPEN_RISK');
    expect(trips('UPSTOX')).not.toContain('DAILY_LOSS');
    expect(equity.verdict(inputs(), 'UPSTOX').allowExits).toBe(true);
    for (const id of ['P2', 'P3', 'P4', 'P5', 'P6']) add(id, 'PAPER', {});
    expect(trips('PAPER')).not.toContain('OPEN_RISK');
    // One is sold: its place is free again.
    add('FOURTH', 'UPSTOX', { state: 'CLOSED' });
    expect(trips('UPSTOX')).not.toContain('OPEN_RISK');
  });

  it('returns nullable contract and premium on pre-contract rejected FnoDesk plans', () => {
    const clock = new FixedClock(new Date('2026-12-01T10:40:00+05:30'));
    const fake = makeFakeClient();
    const desk = new FnoDesk({
      client: fake.client,
      clock,
      ltpOf: () => null,
      settings: {
        symbols: ['NIFTY'],
        instrument: 'OPTIONS',
        minDte: 1,
        refreshMs: 60_000,
        plan: DEFAULT_OPTION_PLAN,
      },
    });

    const view = desk.view(
      'NIFTY',
      {
        id: 'sig_rej_1' as never,
        instrumentKey: 'NSE_INDEX|Nifty 50',
        symbol: 'NIFTY',
        style: 'INTRADAY',
        side: 'BUY',
        entry: rupeesToPaise(24500),
        stopLoss: rupeesToPaise(24420),
        target: rupeesToPaise(24660),
        atr: rupeesToPaise(80),
        confidence: 78,
        reasons: ['ORB breakout'],
        indicators: {},
        generatedAt: clock.ms(),
      },
      null,
      'REJECTED',
      'no option chain yet',
    );
    expect(view.contract).toBeNull();
    expect(view.premium).toBeNull();
    expect(view.status).toBe('REJECTED');
    expect(view.rejectReason).toBe('no option chain yet');
  });

  it('lists all NSE F&O underlyings with indices first and scores trending liquid F&O auto-picks cleanly', () => {
    const expMs = Date.parse('2026-12-29T10:00:00Z');
    const makePair = (symbol: string, key: string, type: 'INDEX' | 'EQUITY', lotSize: number): DerivativeContract[] => [
      {
        instrumentKey: `NSE_FO|FUT_${symbol}`,
        tradingSymbol: `${symbol} FUT 29 DEC 26`,
        underlyingSymbol: symbol,
        underlyingKey: key,
        underlyingType: type,
        instrumentType: 'FUT',
        strike: null,
        expiry: '2026-12-29',
        expiryMs: expMs,
        lotSize,
        tickSize: 0.05,
        freezeQuantity: lotSize * 50,
        weekly: false,
      },
      {
        instrumentKey: `NSE_FO|CE_${symbol}`,
        tradingSymbol: `${symbol} 1000 CE 29 DEC 26`,
        underlyingSymbol: symbol,
        underlyingKey: key,
        underlyingType: type,
        instrumentType: 'CE',
        strike: 1000,
        expiry: '2026-12-29',
        expiryMs: expMs,
        lotSize,
        tickSize: 0.05,
        freezeQuantity: lotSize * 50,
        weekly: false,
      },
    ];

    const u = new FnoUniverse([
      ...makePair('TCS', 'NSE_EQ|TCS', 'EQUITY', 175),
      ...makePair('BANKNIFTY', 'NSE_INDEX|Nifty Bank', 'INDEX', 30),
      ...makePair('HAL', 'NSE_EQ|HAL', 'EQUITY', 150),
      ...makePair('BAJFINANCE', 'NSE_EQ|BAJFINANCE', 'EQUITY', 125),
      ...makePair('ILLIQUID', 'NSE_EQ|ILLIQUID', 'EQUITY', 500),
      ...makePair('KAYNES', 'NSE_EQ|KAYNES', 'EQUITY', 100),
      ...makePair('NIFTY', 'NSE_INDEX|Nifty 50', 'INDEX', 65),
    ]);

    const list = u.underlyings('2026-12-02');
    expect(list.map((x) => x.symbol)).toEqual(['NIFTY', 'BANKNIFTY', 'BAJFINANCE', 'HAL', 'ILLIQUID', 'KAYNES', 'TCS']);

    const quotes = new Map([
      // Most money traded, down 2.3%: first, because F&O trades CE and PE
      ['NSE_EQ|HAL', { ltp: 4200, prevClose: 4300, volume: 300_000, bid: 4199, ask: 4201 }],
      // Traded far more, but 8.9% down: no room left for a setup (30 Dec 2026)
      ['NSE_EQ|KAYNES', { ltp: 2300, prevClose: 2525, volume: 9_000_000, bid: 2299.5, ask: 2300.5 }],
      // Less money, up 2.1%
      ['NSE_EQ|BAJFINANCE', { ltp: 7200, prevClose: 7050, volume: 120_000, bid: 7198, ask: 7202 }],
      // Already pinned -> excluded
      ['NSE_EQ|TCS', { ltp: 3900, prevClose: 3750, volume: 400_000, bid: 3899, ask: 3901 }],
      // Wide bid-ask spread (2%) -> filtered out
      ['NSE_EQ|ILLIQUID', { ltp: 500, prevClose: 480, volume: 600_000, bid: 495, ask: 505 }],
    ]);

    const picks = pickFnoAutoUnderlyings(list, quotes, {
      exclude: new Set(['TCS']),
      limit: 5,
      minTurnoverCr: 10,
      maxSpreadPct: 0.35,
    });
    expect(picks.map((p) => p.symbol)).toEqual(['HAL', 'BAJFINANCE']);
    expect(picks[0]!.changePct).toBeLessThan(0);
    expect(picks[1]!.changePct).toBeGreaterThan(0);
  });

  it('persists and hydrates F&O autoUniverse and autoUniverseSize settings cleanly', () => {
    const clock = new FixedClock(new Date('2026-12-02T10:30:00+05:30'));
    const cfg = makeCfg();
    const fake = makeFakeClient();
    const { machine } = makeMachine();

    const fno = new EngineUnit({
      id: 'fno',
      clock,
      cfg,
      client: fake.client,
      machine,
      accountCapitalPaise: () => rupeesToPaise(200_000),
      onDryRun: () => undefined,
      onPositionClosed: () => undefined,
    });
    fno.fnoConfig = { ...fno.fnoConfig, autoUniverse: true, autoUniverseSize: 10 };
    const saved = fno.toPersisted();

    const restored = new EngineUnit({
      id: 'fno',
      clock,
      cfg,
      client: fake.client,
      machine,
      accountCapitalPaise: () => rupeesToPaise(200_000),
      onDryRun: () => undefined,
      onPositionClosed: () => undefined,
    });
    restored.hydratePersisted(saved);
    expect(restored.fnoConfig.autoUniverse).toBe(true);
    expect(restored.fnoConfig.autoUniverseSize).toBe(10);
  });

  it('persists engine power and reports DRAINING only while positions are open', () => {
    const clock = new FixedClock(new Date('2026-12-01T10:15:00+05:30'));
    const deps = {
      clock, cfg: makeCfg(), client: makeFakeClient().client, machine: makeMachine().machine,
      accountCapitalPaise: () => rupeesToPaise(200_000), onDryRun: () => undefined, onPositionClosed: () => undefined,
    };
    const eq = new EngineUnit({ id: 'equity', ...deps });
    expect(eq.power).toBe('ON');
    eq.power = 'OFF';
    expect(eq.powerStatus()).toBe('OFF');
    const restored = new EngineUnit({ id: 'equity', ...deps });
    restored.hydratePersisted(eq.toPersisted());
    expect(restored.power).toBe('OFF');
    // Settings saved before the power switch existed keep the engine ON.
    const { power: _p, ...legacy } = eq.toPersisted();
    const old = new EngineUnit({ id: 'equity', ...deps });
    old.hydratePersisted(legacy);
    expect(old.power).toBe('ON');
  });
});
