import {
  type Candle,
  type Clock,
  SystemClock,
  type EngineMode,
  type Tick,
  type Side,
  type Product,
  ledgerFor,
} from '@tradeforger/core';
import { CandleAggregator } from '@tradeforger/data';
import {
  type ManagedEngine,
  type EngineSettings,
  type EngineStatus,
  type WatchlistQuoteView,
  type MarketDataHub,
  type LedgerRepository,
  type OrderRateLimiter,
  HardExecutionGate,
  defaultSettingsFor,
} from '@tradeforger/platform';
import {
  McxContractMaster,
  MCX_STATIC_SPECS,
  tradingDaysToExpiry,
  type McxContractSpec,
} from './contracts.ts';
import { McxMarketHours } from './market-hours.ts';
import { MCXRiskManager, type McxStrategyStyle } from './risk.ts';
import type { CommodityOrderExecutor, McxApiDisabledBanner } from './executor.ts';
import { MCX_STRATEGIES, evaluateMcxStrategies, resampleMcx15m } from './strategies/index.ts';

export interface CommoditiesEngineOptions {
  readonly hub: MarketDataHub;
  readonly ledgerRepo: LedgerRepository;
  readonly orderLimiter: OrderRateLimiter;
  readonly master?: McxContractMaster;
  readonly marketHours?: McxMarketHours;
  readonly liveExecutor?: CommodityOrderExecutor | null;
  readonly clock?: Clock;
}

/**
 * Engine 3: Concurrent MCX Commodities Engine (Upstox v2 / v3 APIs).
 *
 * Completely independent from Equity and F&O:
 *  - Own `settings_commodities`, `mcx_paper` (₹1,00,000 default), and `mcx_live` ledgers
 *  - Auto-rolling MCX contract master (`T - 5` rollover + exact multipliers: GOLDM 10x,
 *    GOLDPETAL 1x, SILVERM 5x, SILVERMIC 1x, CRUDEOILM 10x, NATGASMINI 250x)
 *  - `MCXRiskManager` enforced identically in Paper & Live
 *  - 6 closed-candle MCX strategies with independent ON/OFF toggles
 *  - Non-blocking `UDAPI1161`/`UDAPI1250` warning banner isolated strictly to Tab 3
 */
export class CommoditiesEngine implements ManagedEngine {
  readonly engineId = 'commodities' as const;
  readonly master: McxContractMaster;
  readonly marketHours: McxMarketHours;
  readonly risk = new MCXRiskManager();

  private readonly hub: MarketDataHub;
  private readonly ledgerRepo: LedgerRepository;
  private readonly clock: Clock;
  private readonly liveExecutor: CommodityOrderExecutor | null;
  private readonly gate: HardExecutionGate;

  private settings: EngineSettings = defaultSettingsFor('commodities');
  private status: EngineStatus = 'STOPPED';
  private readonly aggregator = new CandleAggregator(5);
  private readonly history5m = new Map<string, Candle[]>();
  private readonly history1h = new Map<string, Candle[]>();
  private readonly latestTicks = new Map<string, Tick>();
  private readonly activeContracts = new Map<string, { contract: McxContractSpec; dte: number }>();
  private readonly keyToUnderlying = new Map<string, string>();
  private readonly subscribedKeys = new Set<string>();
  private apiDisabledBanner: McxApiDisabledBanner | null = null;

  constructor(opts: CommoditiesEngineOptions) {
    this.hub = opts.hub;
    this.ledgerRepo = opts.ledgerRepo;
    this.clock = opts.clock ?? SystemClock;
    this.master = opts.master ?? new McxContractMaster();
    this.marketHours = opts.marketHours ?? new McxMarketHours();
    this.liveExecutor = opts.liveExecutor ?? null;

    this.gate = new HardExecutionGate({
      engineId: 'commodities',
      getLiveAllowed: () => this.settings.mode === 'LIVE' && this.status === 'RUNNING',
      orderLimiter: opts.orderLimiter,
      ledgerRepo: opts.ledgerRepo,
      liveAdapter: this.liveExecutor,
    });
  }

  async init(settings: EngineSettings): Promise<void> {
    this.settings = settings;
    this.status = settings.isRunning ? 'RUNNING' : settings.status;
    this.resolveAndSubscribe();
  }

  async start(): Promise<void> {
    this.status = 'RUNNING';
    this.settings = { ...this.settings, isRunning: true, status: 'RUNNING' };
    this.resolveAndSubscribe();
  }

  async pause(): Promise<void> {
    this.status = 'PAUSED';
    this.settings = { ...this.settings, isRunning: false, status: 'PAUSED' };
  }

  async stop(): Promise<void> {
    this.status = 'STOPPED';
    this.settings = { ...this.settings, isRunning: false, status: 'STOPPED' };
    this.hub.releaseEngine('commodities');
    this.subscribedKeys.clear();
  }

  async onSettingsUpdated(settings: EngineSettings): Promise<void> {
    this.settings = settings;
    this.resolveAndSubscribe();
  }

  async onModeSwitched(mode: EngineMode, settings: EngineSettings): Promise<void> {
    this.settings = { ...settings, mode };
    this.resolveAndSubscribe();
  }

  getStatus(): EngineStatus {
    return this.status;
  }

  getApiDisabledBanner(): McxApiDisabledBanner | null {
    return this.liveExecutor?.getApiDisabledBanner() ?? this.apiDisabledBanner;
  }

  seedCandles(instrumentKey: string, timeframe: '5m' | '1h', candles: readonly Candle[]): void {
    const map = timeframe === '1h' ? this.history1h : this.history5m;
    map.set(instrumentKey, [...candles].slice(-400));
  }

  getCandles(underlyingOrKey: string, timeframe: '5m' | '1h' = '5m'): Candle[] {
    const resolved = this.activeContracts.get(underlyingOrKey.toUpperCase())?.contract.instrumentKey ?? underlyingOrKey;
    const base = (timeframe === '1h' ? this.history1h : this.history5m).get(resolved) ?? [];
    if (timeframe === '1h') return [...base];
    const forming = this.aggregator.peek(resolved);
    return forming ? [...base, forming] : [...base];
  }

  onTick(tick: Tick): void {
    const openMatching = this.findOpenPositionsForKey(tick.instrumentKey);
    if (!this.keyToUnderlying.has(tick.instrumentKey) && openMatching.length === 0) return;

    this.latestTicks.set(tick.instrumentKey, tick);
    this.manageOpenPositionsOnTick(tick);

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
   * Direct MCX entry pipeline enforcing `MCXRiskManager` + `HardExecutionGate` +
   * graceful `UDAPI1161`/`UDAPI1250` fallback isolation.
   */
  async evaluateEntry(params: {
    readonly strategyId: string;
    readonly strategyStyle: McxStrategyStyle;
    readonly contract: McxContractSpec;
    readonly side: Side;
    readonly product: Product;
    readonly entryRs: number;
    readonly stopLossRs: number;
    readonly targetRs: number;
    readonly atrRs: number;
    readonly slAtrMult: number;
    readonly daysToExpiry?: number | undefined;
    readonly availableMarginRs?: number | undefined;
  }): Promise<{ ok: boolean; reasonCode?: string; positionId?: string; lots?: number }> {
    if (this.status !== 'RUNNING') {
      return { ok: false, reasonCode: 'ENGINE_NOT_RUNNING' };
    }

    const mode = this.settings.mode;
    const ledger = ledgerFor('commodities', mode);
    const now = this.clock.now();
    const tick = this.latestTicks.get(params.contract.instrumentKey);
    const daily = this.ledgerRepo.dailyStats(ledger, now.getTime());
    const openPositions = this.ledgerRepo.openPositions(ledger);
    const dte = params.daysToExpiry ?? tradingDaysToExpiry(now, params.contract.expiry);

    const check = this.risk.evaluate({
      contract: params.contract,
      daysToExpiry: dte,
      product: params.product,
      strategyStyle: params.strategyStyle,
      entryRs: params.entryRs,
      atrRs: params.atrRs,
      slAtrMult: params.slAtrMult,
      bidRs: tick?.bid,
      askRs: tick?.ask,
      availableMarginRs: params.availableMarginRs,
      now,
      settings: this.settings,
      daily,
      openPositions,
      marketHours: this.marketHours,
    });

    if (!check.ok) {
      if (check.code === 'DAILY_LOSS_HALT') {
        this.ledgerRepo.setHalted(ledger, true, check.reason);
        this.status = 'HALTED_DRAWDOWN';
      }
      this.ledgerRepo.recordRejection({
        ledger,
        engine: 'commodities',
        strategyId: params.strategyId,
        symbol: params.contract.tradingSymbol,
        reasonCode: check.code,
        detail: check.reason,
        createdAt: now.getTime(),
      });
      return { ok: false, reasonCode: check.code };
    }

    const isOption = params.strategyStyle === 'OPTIONS' || params.contract.instrumentType === 'CE' || params.contract.instrumentType === 'PE' || params.contract.instrumentType === 'OPTFUT';

    const res = await this.gate.executeEntry({
      engineId: 'commodities',
      mode,
      ledger,
      strategyId: params.strategyId,
      segment: 'MCX',
      chargeSegment: isOption ? 'MCX_OPTIONS' : 'MCX_FUTURES',
      instrumentKey: params.contract.instrumentKey,
      symbol: params.contract.tradingSymbol,
      side: params.side,
      product: params.product,
      quantity: check.lots,
      qtyMultiplier: params.contract.qtyMultiplier,
      tickSizeRs: params.contract.tickSizeRs,
      ltpRs: tick?.ltp ?? params.entryRs,
      bidRs: tick?.bid,
      askRs: tick?.ask,
      stopLossRs: params.stopLossRs,
      targetRs: params.targetRs,
      orderType: this.settings.orderType,
      limitTickBuffer: Math.max(2, this.settings.limitTickBuffer), // 2-3 ticks marketable limit
      bucket: params.contract.bucket,
      isAgri: params.contract.isAgri,
      meta: {
        underlying: params.contract.underlying,
        expiry: params.contract.expiry,
        daysToExpiry: dte,
        asianScaled: check.asianScaled,
      },
    }, now.getTime());

    if (!res.ok || !res.position) {
      const code = res.errorCode ?? 'EXECUTION_FAILED';
      if (code === 'UDAPI1161' || code === 'UDAPI1250') {
        this.apiDisabledBanner = {
          code,
          message: res.errorMessage ?? 'MCX orders via Upstox API are temporarily disabled. Live data & Paper Mode continue unaffected.',
          detectedAt: now.getTime(),
        };
      }
      this.ledgerRepo.recordRejection({
        ledger,
        engine: 'commodities',
        strategyId: params.strategyId,
        symbol: params.contract.tradingSymbol,
        reasonCode: code,
        detail: res.errorMessage ?? 'MCX order execution failed',
        createdAt: now.getTime(),
      });
      return { ok: false, reasonCode: code };
    }

    this.hub.subscribe('commodities', [params.contract.instrumentKey], 'full', 'ACTIVE');
    return { ok: true, positionId: res.position.id, lots: check.lots };
  }

  async exitPosition(positionId: string, reason = 'MANUAL_CLOSE'): Promise<{ ok: boolean; error?: string }> {
    for (const mode of ['PAPER', 'LIVE'] as const) {
      const ledger = ledgerFor('commodities', mode);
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
      if (r.ok && r.trade) {
        const stats = this.ledgerRepo.dailyStats(ledger, this.clock.ms());
        const consecCap = Number(this.settings.segmentConfig['consecutiveLossCooldownCount'] ?? 3);
        if (stats.consecutiveLosses >= consecCap) {
          this.ledgerRepo.setCooldown(ledger, this.clock.ms() + this.settings.cooldownAfterLossMin * 60_000);
        }
      }
      return r.ok ? { ok: true } : { ok: false, error: r.errorMessage ?? 'MCX exit failed' };
    }
    return { ok: false, error: `Position ${positionId} not found in MCX ledgers` };
  }

  async modifyStopLoss(positionId: string, stopLossRs: number): Promise<{ ok: boolean; error?: string }> {
    for (const mode of ['PAPER', 'LIVE'] as const) {
      const ledger = ledgerFor('commodities', mode);
      if (this.ledgerRepo.modifyStopLoss(ledger, positionId, stopLossRs)) return { ok: true };
    }
    return { ok: false, error: `Position ${positionId} not found` };
  }

  async exitAllInMode(mode: EngineMode, reason = 'EXIT_ALL_MCX'): Promise<{ closedCount: number; errors: string[] }> {
    const ledger = ledgerFor('commodities', mode);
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
    for (const sym of this.settings.watchlist) {
      const upper = sym.toUpperCase();
      const active = this.activeContracts.get(upper);
      const key = active?.contract.instrumentKey ?? `MCX_FO|${upper}`;
      const tick = this.latestTicks.get(key);
      const ltp = tick?.ltp ?? 0;
      const prevClose = tick?.close ?? ltp;
      const changePct = prevClose > 0 && ltp > 0 ? Math.round(((ltp - prevClose) / prevClose) * 10000) / 100 : 0;
      const spreadPct = tick?.bid && tick?.ask && ltp > 0
        ? Math.round(((tick.ask - tick.bid) / ltp) * 10000) / 100
        : null;
      const mult = active?.contract.qtyMultiplier ?? MCX_STATIC_SPECS[upper]?.qtyMultiplier ?? 1;
      const dte = active?.dte;
      const badge = dte !== undefined ? `${mult}× · T-${dte}d` : `${mult}×`;
      out.push({
        symbol: active?.contract.tradingSymbol ?? upper,
        instrumentKey: key,
        ltp,
        changePct,
        spreadPct,
        badge,
      });
    }
    return out;
  }

  getExtraState(): Record<string, unknown> {
    const sessCfg = this.settings.sessionConfig;
    const session = this.marketHours.status(
      this.clock.now(),
      sessCfg['enableNewsBlackouts'] !== false,
      Number(sessCfg['newsBlackoutPreMin'] ?? 20),
      Number(sessCfg['newsBlackoutPostMin'] ?? 10),
    );
    return {
      session,
      apiDisabledBanner: this.getApiDisabledBanner(),
      strategies: MCX_STRATEGIES.map((s) => ({
        ...s,
        enabled: this.settings.strategies[s.id]?.enabled ?? true,
      })),
    };
  }

  private async evaluateClosedBar(instrumentKey: string): Promise<void> {
    const underlying = this.keyToUnderlying.get(instrumentKey);
    if (!underlying) return;
    const active = this.activeContracts.get(underlying);
    if (!active) return;

    const candles5m = this.history5m.get(instrumentKey) ?? [];
    if (candles5m.length < 25) return;
    const candles15m = resampleMcx15m(candles5m);
    const candles1h = this.history1h.get(instrumentKey);

    const enabled = new Set(
      Object.entries(this.settings.strategies)
        .filter(([, cfg]) => cfg.enabled)
        .map(([id]) => id),
    );
    if (enabled.size === 0) return;

    const sig = evaluateMcxStrategies({
      candles5m,
      candles15m,
      ...(candles1h ? { candlesHigher: candles1h } : {}),
      now: this.clock.now(),
      enabledStrategies: enabled,
    });
    if (!sig) return;

    await this.evaluateEntry({
      strategyId: sig.strategyId,
      strategyStyle: sig.style,
      contract: active.contract,
      side: sig.side,
      product: sig.product,
      entryRs: sig.entryRs,
      stopLossRs: sig.stopLossRs,
      targetRs: sig.targetRs,
      atrRs: sig.atrRs,
      slAtrMult: sig.slAtrMult,
      daysToExpiry: active.dte,
    });
  }

  private manageOpenPositionsOnTick(tick: Tick): void {
    const now = this.clock.now();
    const rolloverDays = Number(this.settings.segmentConfig['rolloverDaysToExpiry'] ?? 5);

    for (const pos of this.findOpenPositionsForKey(tick.instrumentKey)) {
      const dir = pos.side === 'BUY' ? 1 : -1;
      const unrealised = Math.round((tick.ltp - pos.entryPrice) * dir * pos.quantity * pos.qtyMultiplier * 100) / 100;
      const updated = { ...pos, currentPrice: tick.ltp, unrealisedPnlRs: unrealised, updatedAt: now.getTime() };
      this.ledgerRepo.upsertPosition(updated);

      const expiry = typeof pos.meta?.['expiry'] === 'string' ? pos.meta['expiry'] : null;
      const dte = expiry ? tradingDaysToExpiry(now, expiry) : Number(pos.meta?.['daysToExpiry'] ?? 99);
      const hitSl = pos.side === 'BUY' ? tick.ltp <= pos.stopLoss : tick.ltp >= pos.stopLoss;
      const hitTp = pos.side === 'BUY' ? tick.ltp >= pos.target : tick.ltp <= pos.target;
      const autoReason = this.risk.shouldAutoExit(now, updated, this.marketHours, dte, rolloverDays);

      if (hitSl || hitTp || autoReason) {
        const reason = autoReason ?? (hitSl ? 'STOPLOSS' : 'TARGET');
        void this.exitPosition(pos.id, reason);
      }
    }
  }

  private findOpenPositionsForKey(instrumentKey: string) {
    return [
      ...this.ledgerRepo.openPositions(ledgerFor('commodities', 'PAPER')),
      ...this.ledgerRepo.openPositions(ledgerFor('commodities', 'LIVE')),
    ].filter((p) => p.instrumentKey === instrumentKey);
  }

  private resolveAndSubscribe(): void {
    const rolloverDays = Number(this.settings.segmentConfig['rolloverDaysToExpiry'] ?? 5);
    const now = this.clock.now();
    const desired = new Set<string>();
    this.activeContracts.clear();
    this.keyToUnderlying.clear();

    for (const sym of this.settings.watchlist) {
      const upper = sym.toUpperCase();
      const picked = this.master.selectActiveFuture(upper, now, rolloverDays);
      if (picked) {
        this.activeContracts.set(upper, { contract: picked.contract, dte: picked.daysToExpiry });
        this.keyToUnderlying.set(picked.contract.instrumentKey, upper);
        desired.add(picked.contract.instrumentKey);
      }
    }

    const activeKeys: string[] = [];
    for (const mode of ['PAPER', 'LIVE'] as const) {
      for (const p of this.ledgerRepo.openPositions(ledgerFor('commodities', mode))) {
        desired.add(p.instrumentKey);
        activeKeys.push(p.instrumentKey);
      }
    }

    const toRemove = [...this.subscribedKeys].filter((k) => !desired.has(k));
    if (toRemove.length > 0) {
      this.hub.unsubscribe('commodities', toRemove);
      for (const k of toRemove) this.subscribedKeys.delete(k);
    }

    const passiveKeys = [...desired].filter((k) => !activeKeys.includes(k));
    if (passiveKeys.length > 0) {
      this.hub.subscribe('commodities', passiveKeys, this.status === 'RUNNING' ? 'full' : 'ltpc', 'WATCHLIST');
      for (const k of passiveKeys) this.subscribedKeys.add(k);
    }
    if (activeKeys.length > 0) {
      this.hub.subscribe('commodities', activeKeys, 'full', 'ACTIVE');
      for (const k of activeKeys) this.subscribedKeys.add(k);
    }
  }
}
