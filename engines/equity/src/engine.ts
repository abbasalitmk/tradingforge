import {
  type Candle,
  type Clock,
  SystemClock,
  type EngineMode,
  type Tick,
  type Side,
  type Product,
  ledgerFor,
  NSE_SESSION,
  istMinutes,
} from '@tradeforger/core';
import { CandleAggregator } from '@tradeforger/data';
import {
  analyzeHybrid,
  DEFAULT_UNIVERSE,
  STRATEGY_CATALOG,
} from '@tradeforger/strategy';
import {
  type ManagedEngine,
  type EngineSettings,
  type EngineStatus,
  type WatchlistQuoteView,
  type MarketDataHub,
  type LedgerRepository,
  type OrderRateLimiter,
  type LiveBrokerAdapter,
  HardExecutionGate,
  defaultSettingsFor,
} from '@tradeforger/platform';
import { EquityRiskManager } from './risk.ts';

export interface EquityEngineOptions {
  readonly hub: MarketDataHub;
  readonly ledgerRepo: LedgerRepository;
  readonly orderLimiter: OrderRateLimiter;
  readonly liveAdapter?: LiveBrokerAdapter | null;
  readonly clock?: Clock;
  /** Optional resolver from NSE symbol -> Upstox instrumentKey (defaults to DEFAULT_UNIVERSE map). */
  readonly resolveKey?: (symbol: string) => string | undefined;
}

const DEFAULT_KEY_BY_SYMBOL = new Map<string, string>(
  DEFAULT_UNIVERSE.map((u) => [u.symbol.toUpperCase(), u.instrumentKey]),
);

/**
 * Engine 1: Unified NSE Equity Intraday (MIS) & Positional Swing (CNC).
 *
 * Runs concurrently alongside F&O and Commodities with:
 *  - Its own `settings_equity` store (hot-reloadable without restarting or touching other engines)
 *  - Its own `equity_paper` and `equity_live` ledgers
 *  - Independent `PAPER <-> LIVE` switching and `Start/Pause` lifecycle
 *  - Live tick-driven SL/Target/15:05-MIS-square-off management + CNC overnight persistence
 */
export class EquityEngine implements ManagedEngine {
  readonly engineId = 'equity' as const;

  private readonly hub: MarketDataHub;
  private readonly ledgerRepo: LedgerRepository;
  private readonly clock: Clock;
  private readonly risk = new EquityRiskManager();
  private readonly gate: HardExecutionGate;
  private readonly resolveKeyFn: (symbol: string) => string | undefined;

  private settings: EngineSettings = defaultSettingsFor('equity');
  private status: EngineStatus = 'STOPPED';
  private readonly keyToSymbol = new Map<string, string>();
  private readonly symbolToKey = new Map<string, string>();
  private readonly aggregator = new CandleAggregator(5);
  private readonly history5m = new Map<string, Candle[]>();
  private readonly history1d = new Map<string, Candle[]>();
  private readonly latestTicks = new Map<string, Tick>();
  private readonly subscribedKeys = new Set<string>();
  private readonly evaluating = new Set<string>();

  constructor(opts: EquityEngineOptions) {
    this.hub = opts.hub;
    this.ledgerRepo = opts.ledgerRepo;
    this.clock = opts.clock ?? SystemClock;
    this.resolveKeyFn = opts.resolveKey ?? ((s) => DEFAULT_KEY_BY_SYMBOL.get(s.toUpperCase()));
    this.gate = new HardExecutionGate({
      engineId: 'equity',
      getLiveAllowed: () => this.settings.mode === 'LIVE' && this.status === 'RUNNING',
      orderLimiter: opts.orderLimiter,
      ledgerRepo: opts.ledgerRepo,
      liveAdapter: opts.liveAdapter ?? null,
    });
  }

  async init(settings: EngineSettings): Promise<void> {
    this.settings = settings;
    this.status = settings.isRunning ? 'RUNNING' : settings.status;
    this.syncSubscriptions();
  }

  async start(): Promise<void> {
    this.status = 'RUNNING';
    this.settings = { ...this.settings, isRunning: true, status: 'RUNNING' };
    this.syncSubscriptions();
  }

  async pause(): Promise<void> {
    this.status = 'PAUSED';
    this.settings = { ...this.settings, isRunning: false, status: 'PAUSED' };
  }

  async stop(): Promise<void> {
    this.status = 'STOPPED';
    this.settings = { ...this.settings, isRunning: false, status: 'STOPPED' };
    this.hub.releaseEngine('equity');
    this.subscribedKeys.clear();
  }

  async onSettingsUpdated(settings: EngineSettings): Promise<void> {
    this.settings = settings;
    this.syncSubscriptions();
  }

  async onModeSwitched(mode: EngineMode, settings: EngineSettings): Promise<void> {
    this.settings = { ...settings, mode };
    this.syncSubscriptions();
  }

  getStatus(): EngineStatus {
    return this.status;
  }

  /** Seed historical bars (5m or 1d) during engine warmup or tests. */
  seedCandles(instrumentKey: string, timeframe: '5m' | '1d', candles: readonly Candle[]): void {
    const map = timeframe === '1d' ? this.history1d : this.history5m;
    map.set(instrumentKey, [...candles].slice(-400));
  }

  /** Return candles for Zone 2 chart rendering. */
  getCandles(symbolOrKey: string, timeframe: '5m' | '1d' = '5m'): Candle[] {
    const key = this.symbolToKey.get(symbolOrKey.toUpperCase()) ?? symbolOrKey;
    const base = (timeframe === '1d' ? this.history1d : this.history5m).get(key) ?? [];
    if (timeframe === '1d') return [...base];
    const forming = this.aggregator.peek(key);
    return forming ? [...base, forming] : [...base];
  }

  onTick(tick: Tick): void {
    if (!this.keyToSymbol.has(tick.instrumentKey)) {
      // Still update if an open position in either ledger matches this key
      const hasOpen = this.findOpenPositionsForKey(tick.instrumentKey).length > 0;
      if (!hasOpen) return;
    }

    this.latestTicks.set(tick.instrumentKey, tick);
    this.manageOpenPositionsOnTick(tick);

    // Closed-candle aggregation
    const closed = this.aggregator.push(tick);
    if (closed) {
      const arr = this.history5m.get(tick.instrumentKey) ?? [];
      arr.push(closed);
      if (arr.length > 400) arr.shift();
      this.history5m.set(tick.instrumentKey, arr);

      if (this.status === 'RUNNING') {
        void this.evaluateClosedBar(tick.instrumentKey);
      }
    }
  }

  /**
   * Direct signal entry path (used by closed-bar evaluator and deterministic tests).
   * Enforces EquityRiskManager + HardExecutionGate in the active mode ledger.
   */
  async evaluateSignalEntry(params: {
    readonly strategyId: string;
    readonly symbol: string;
    readonly instrumentKey: string;
    readonly side: Side;
    readonly product: Product;
    readonly entryRs: number;
    readonly stopLossRs: number;
    readonly targetRs: number;
  }): Promise<{ ok: boolean; reasonCode?: string; positionId?: string }> {
    if (this.status !== 'RUNNING') {
      return { ok: false, reasonCode: 'ENGINE_NOT_RUNNING' };
    }
    const mode = this.settings.mode;
    const ledger = ledgerFor('equity', mode);
    const now = this.clock.now();
    const tick = this.latestTicks.get(params.instrumentKey);
    const daily = this.ledgerRepo.dailyStats(ledger, now.getTime());
    const openPositions = this.ledgerRepo.openPositions(ledger);

    const check = this.risk.evaluate({
      symbol: params.symbol,
      instrumentKey: params.instrumentKey,
      side: params.side,
      product: params.product,
      entryRs: params.entryRs,
      stopLossRs: params.stopLossRs,
      bidRs: tick?.bid,
      askRs: tick?.ask,
      now,
      settings: this.settings,
      daily,
      openPositions,
    });

    if (!check.ok) {
      if (check.code === 'DAILY_LOSS_HALT') {
        this.ledgerRepo.setHalted(ledger, true, check.reason);
        this.status = 'HALTED_DRAWDOWN';
      }
      this.ledgerRepo.recordRejection({
        ledger,
        engine: 'equity',
        strategyId: params.strategyId,
        symbol: params.symbol,
        reasonCode: check.code,
        detail: check.reason,
        createdAt: now.getTime(),
      });
      return { ok: false, reasonCode: check.code };
    }

    const res = await this.gate.executeEntry({
      engineId: 'equity',
      mode,
      ledger,
      strategyId: params.strategyId,
      segment: 'EQ',
      chargeSegment: params.product === 'D' ? 'EQ_DELIVERY' : 'EQ_INTRADAY',
      instrumentKey: params.instrumentKey,
      symbol: params.symbol,
      side: params.side,
      product: params.product,
      quantity: check.quantity,
      qtyMultiplier: 1,
      tickSizeRs: params.entryRs < 100 ? 0.01 : 0.05,
      ltpRs: tick?.ltp ?? params.entryRs,
      bidRs: tick?.bid,
      askRs: tick?.ask,
      stopLossRs: params.stopLossRs,
      targetRs: params.targetRs,
      orderType: this.settings.orderType,
      limitTickBuffer: this.settings.limitTickBuffer,
    }, now.getTime());

    if (!res.ok || !res.position) {
      this.ledgerRepo.recordRejection({
        ledger,
        engine: 'equity',
        strategyId: params.strategyId,
        symbol: params.symbol,
        reasonCode: res.errorCode ?? 'EXECUTION_FAILED',
        detail: res.errorMessage ?? 'Order execution failed',
        createdAt: now.getTime(),
      });
      return { ok: false, reasonCode: res.errorCode ?? 'EXECUTION_FAILED' };
    }

    // Upgrade subscription priority to ACTIVE while position is open
    this.hub.subscribe('equity', [params.instrumentKey], 'full', 'ACTIVE');
    return { ok: true, positionId: res.position.id };
  }

  async exitPosition(positionId: string, reason = 'MANUAL_CLOSE'): Promise<{ ok: boolean; error?: string }> {
    for (const mode of ['PAPER', 'LIVE'] as const) {
      const ledger = ledgerFor('equity', mode);
      const pos = this.ledgerRepo.openPositions(ledger).find((p) => p.id === positionId);
      if (!pos) continue;
      const tick = this.latestTicks.get(pos.instrumentKey);
      const price = tick?.ltp ?? pos.currentPrice;
      const r = await this.gate.executeExit(
        pos,
        price,
        reason,
        this.clock.ms(),
        tick ? { ...(tick.bid ? { bid: tick.bid } : {}), ...(tick.ask ? { ask: tick.ask } : {}) } : undefined,
      );
      if (r.ok && r.trade && r.trade.netPnlRs < 0 && this.settings.cooldownAfterLossMin > 0) {
        this.ledgerRepo.setCooldown(ledger, this.clock.ms() + this.settings.cooldownAfterLossMin * 60_000);
      }
      return r.ok ? { ok: true } : { ok: false, error: r.errorMessage ?? 'exit failed' };
    }
    return { ok: false, error: `Position ${positionId} not found in Equity ledgers` };
  }

  async modifyStopLoss(positionId: string, stopLossRs: number): Promise<{ ok: boolean; error?: string }> {
    for (const mode of ['PAPER', 'LIVE'] as const) {
      const ledger = ledgerFor('equity', mode);
      const updated = this.ledgerRepo.modifyStopLoss(ledger, positionId, stopLossRs);
      if (updated) return { ok: true };
    }
    return { ok: false, error: `Position ${positionId} not found` };
  }

  async exitAllInMode(mode: EngineMode, reason = 'EXIT_ALL_EQUITY'): Promise<{ closedCount: number; errors: string[] }> {
    const ledger = ledgerFor('equity', mode);
    const open = this.ledgerRepo.openPositions(ledger);
    let closedCount = 0;
    const errors: string[] = [];

    for (const pos of open) {
      const tick = this.latestTicks.get(pos.instrumentKey);
      const price = tick?.ltp ?? pos.currentPrice;
      const r = await this.gate.executeExit(pos, price, reason, this.clock.ms());
      if (r.ok) closedCount += 1;
      else if (r.errorMessage) errors.push(`${pos.symbol}: ${r.errorMessage}`);
    }
    return { closedCount, errors };
  }

  getWatchlistQuotes(): WatchlistQuoteView[] {
    const out: WatchlistQuoteView[] = [];
    const misOn = this.settings.segmentConfig['enableIntradayMis'] !== false;
    const cncOn = this.settings.segmentConfig['enableSwingCnc'] !== false;
    const badge = misOn && cncOn ? 'MIS / CNC' : misOn ? 'MIS' : 'CNC';

    for (const symbol of this.settings.watchlist) {
      const key = this.symbolToKey.get(symbol.toUpperCase()) ?? this.resolveKeyFn(symbol) ?? `NSE_EQ|${symbol}`;
      const tick = this.latestTicks.get(key);
      const ltp = tick?.ltp ?? 0;
      const prevClose = tick?.close ?? ltp;
      const changePct = prevClose > 0 && ltp > 0 ? Math.round(((ltp - prevClose) / prevClose) * 10000) / 100 : 0;
      const spreadPct = tick?.bid && tick?.ask && ltp > 0
        ? Math.round(((tick.ask - tick.bid) / ltp) * 10000) / 100
        : null;
      out.push({ symbol, instrumentKey: key, ltp, changePct, spreadPct, badge });
    }
    return out;
  }

  getExtraState(): Record<string, unknown> {
    const m = istMinutes(this.clock.now());
    const nseOpen = m >= NSE_SESSION.open && m <= NSE_SESSION.close;
    const cashStrategies = STRATEGY_CATALOG
      .filter((s) => !s.id.endsWith('_FNO') && s.id !== 'OI_WALL_REVERSAL')
      .map((s) => ({
        id: s.id,
        name: s.name,
        style: s.style,
        timeframe: s.timeframe,
        enabled: this.settings.strategies[s.id]?.enabled ?? false,
      }));
    return {
      nseSessionOpen: nseOpen,
      squareOffIst: '15:05 IST',
      strategies: cashStrategies,
    };
  }

  private async evaluateClosedBar(instrumentKey: string): Promise<void> {
    if (this.evaluating.has(instrumentKey)) return;
    this.evaluating.add(instrumentKey);
    try {
      const symbol = this.keyToSymbol.get(instrumentKey);
      if (!symbol) return;
      const candles5m = this.history5m.get(instrumentKey) ?? [];
      if (candles5m.length < 30) return;

      const enabledIds = Object.entries(this.settings.strategies)
        .filter(([, cfg]) => cfg.enabled)
        .map(([id]) => id);
      if (enabledIds.length === 0) return;

      const daily = this.history1d.get(instrumentKey) ?? [];
      const res = analyzeHybrid(
        {
          instrumentKey,
          symbol,
          intraday: candles5m,
          daily,
          clock: this.clock,
          ltp: this.latestTicks.get(instrumentKey)?.ltp ?? null,
        },
        { strategies: enabledIds },
      );

      const best = res.best.INTRADAY ?? res.best.SWING;
      if (!best || best.invalidReason) return;
      const product: Product = best.style === 'SWING' ? 'D' : 'I';

      await this.evaluateSignalEntry({
        strategyId: best.primaryStrategyId,
        symbol,
        instrumentKey,
        side: best.side,
        product,
        entryRs: best.entry,
        stopLossRs: best.stopLoss,
        targetRs: best.target,
      });
    } finally {
      this.evaluating.delete(instrumentKey);
    }
  }

  private manageOpenPositionsOnTick(tick: Tick): void {
    const now = this.clock.now();
    for (const pos of this.findOpenPositionsForKey(tick.instrumentKey)) {
      const dir = pos.side === 'BUY' ? 1 : -1;
      const unrealised = Math.round((tick.ltp - pos.entryPrice) * dir * pos.quantity * pos.qtyMultiplier * 100) / 100;
      this.ledgerRepo.upsertPosition({
        ...pos,
        currentPrice: tick.ltp,
        unrealisedPnlRs: unrealised,
        updatedAt: now.getTime(),
      });

      const hitSl = pos.side === 'BUY' ? tick.ltp <= pos.stopLoss : tick.ltp >= pos.stopLoss;
      const hitTp = pos.side === 'BUY' ? tick.ltp >= pos.target : tick.ltp <= pos.target;
      const hitMisEod = this.risk.shouldSquareOffMis(now, pos);

      if (hitSl || hitTp || hitMisEod) {
        const reason = hitMisEod ? 'MIS_1505_SQUAREOFF' : hitSl ? 'STOPLOSS' : 'TARGET';
        void this.exitPosition(pos.id, reason);
      }
    }
  }

  private findOpenPositionsForKey(instrumentKey: string) {
    return [
      ...this.ledgerRepo.openPositions(ledgerFor('equity', 'PAPER')),
      ...this.ledgerRepo.openPositions(ledgerFor('equity', 'LIVE')),
    ].filter((p) => p.instrumentKey === instrumentKey);
  }

  private syncSubscriptions(): void {
    const desired = new Set<string>();
    this.keyToSymbol.clear();
    this.symbolToKey.clear();

    for (const sym of this.settings.watchlist) {
      const upper = sym.toUpperCase();
      const key = this.resolveKeyFn(upper);
      if (key) {
        desired.add(key);
        this.keyToSymbol.set(key, upper);
        this.symbolToKey.set(upper, key);
      }
    }

    // Keep open position keys subscribed as ACTIVE
    const activeKeys: string[] = [];
    for (const mode of ['PAPER', 'LIVE'] as const) {
      for (const p of this.ledgerRepo.openPositions(ledgerFor('equity', mode))) {
        desired.add(p.instrumentKey);
        this.keyToSymbol.set(p.instrumentKey, p.symbol);
        this.symbolToKey.set(p.symbol, p.instrumentKey);
        activeKeys.push(p.instrumentKey);
      }
    }

    const toRemove = [...this.subscribedKeys].filter((k) => !desired.has(k));
    if (toRemove.length > 0) {
      this.hub.unsubscribe('equity', toRemove);
      for (const k of toRemove) this.subscribedKeys.delete(k);
    }

    const passiveKeys = [...desired].filter((k) => !activeKeys.includes(k));
    if (passiveKeys.length > 0) {
      this.hub.subscribe('equity', passiveKeys, this.status === 'RUNNING' ? 'full' : 'ltpc', 'WATCHLIST');
      for (const k of passiveKeys) this.subscribedKeys.add(k);
    }
    if (activeKeys.length > 0) {
      this.hub.subscribe('equity', activeKeys, 'full', 'ACTIVE');
      for (const k of activeKeys) this.subscribedKeys.add(k);
    }
  }
}
