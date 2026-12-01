import {
  type Candle,
  type Clock,
  SystemClock,
  type EngineMode,
  type Tick,
  type Side,
  ledgerFor,
  NSE_SESSION,
  istMinutes,
} from '@tradeforger/core';
import { CandleAggregator } from '@tradeforger/data';
import { STRATEGY_CATALOG, analyzeHybrid } from '@tradeforger/strategy';
import type { FnoDesk } from '@tradeforger/fno';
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
import { FnoRiskManager, type FnoContractSpec } from './risk.ts';

export interface FnoEngineOptions {
  readonly hub: MarketDataHub;
  readonly ledgerRepo: LedgerRepository;
  readonly orderLimiter: OrderRateLimiter;
  readonly liveAdapter?: LiveBrokerAdapter | null;
  readonly desk?: FnoDesk | null;
  readonly clock?: Clock;
  readonly resolveUnderlyingKey?: (symbol: string) => string | undefined;
}

const INDEX_UNDERLYING_KEYS: Record<string, string> = {
  NIFTY: 'NSE_INDEX|Nifty 50',
  BANKNIFTY: 'NSE_INDEX|Nifty Bank',
  FINNIFTY: 'NSE_INDEX|Nifty Fin Service',
  MIDCPNIFTY: 'NSE_INDEX|NIFTY MID SELECT',
};

const DEFAULT_FREEZE_INFO: Record<string, { lot: number; freeze: number; isIndex: boolean }> = {
  NIFTY: { lot: 75, freeze: 1800, isIndex: true },
  BANKNIFTY: { lot: 30, freeze: 900, isIndex: true },
  FINNIFTY: { lot: 65, freeze: 1800, isIndex: true },
  MIDCPNIFTY: { lot: 120, freeze: 4200, isIndex: true },
};

/**
 * Engine 2: Standalone Concurrent NSE Futures & Options (NFO) Engine.
 *
 * Completely isolated from Equity and Commodities:
 *  - Independent `settings_fno` store, `fno_paper` / `fno_live` ledgers
 *  - Dynamic `NSE_FO` freeze quantity, lot size, expiry rollover & physical-settlement blocks
 *  - Automatic `slice: true` on derivatives exits & live orders
 *  - Runs on live `MarketDataHub` ticks (WS or HTTP fallback) with exact NFO statutory charges
 */
export class FnoEngine implements ManagedEngine {
  readonly engineId = 'fno' as const;

  private readonly hub: MarketDataHub;
  private readonly ledgerRepo: LedgerRepository;
  private readonly clock: Clock;
  private readonly desk: FnoDesk | null;
  private readonly risk = new FnoRiskManager();
  private readonly gate: HardExecutionGate;
  private readonly resolveKeyFn: (symbol: string) => string | undefined;

  private settings: EngineSettings = defaultSettingsFor('fno');
  private status: EngineStatus = 'STOPPED';
  private readonly keyToSymbol = new Map<string, string>();
  private readonly symbolToKey = new Map<string, string>();
  private readonly aggregator = new CandleAggregator(5);
  private readonly history5m = new Map<string, Candle[]>();
  private readonly latestTicks = new Map<string, Tick>();
  private readonly subscribedKeys = new Set<string>();
  private readonly evaluating = new Set<string>();

  constructor(opts: FnoEngineOptions) {
    this.hub = opts.hub;
    this.ledgerRepo = opts.ledgerRepo;
    this.clock = opts.clock ?? SystemClock;
    this.desk = opts.desk ?? null;
    this.resolveKeyFn = opts.resolveUnderlyingKey ?? ((s) => INDEX_UNDERLYING_KEYS[s.toUpperCase()]);
    this.gate = new HardExecutionGate({
      engineId: 'fno',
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
    this.hub.releaseEngine('fno');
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

  seedCandles(instrumentKey: string, candles: readonly Candle[]): void {
    this.history5m.set(instrumentKey, [...candles].slice(-400));
  }

  getCandles(symbolOrKey: string): Candle[] {
    const key = this.symbolToKey.get(symbolOrKey.toUpperCase()) ?? symbolOrKey;
    const base = this.history5m.get(key) ?? [];
    const forming = this.aggregator.peek(key);
    return forming ? [...base, forming] : [...base];
  }

  onTick(tick: Tick): void {
    const openMatching = this.findOpenPositionsForKey(tick.instrumentKey);
    if (!this.keyToSymbol.has(tick.instrumentKey) && openMatching.length === 0) return;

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

  /** Execute an F&O contract entry through FnoRiskManager + HardExecutionGate. */
  async evaluateContractEntry(params: {
    readonly strategyId: string;
    readonly contract: FnoContractSpec;
    readonly side: Side;
    readonly entryRs: number;
    readonly stopLossRs: number;
    readonly targetRs: number;
    readonly oi?: number | undefined;
  }): Promise<{ ok: boolean; reasonCode?: string; positionId?: string }> {
    if (this.status !== 'RUNNING') {
      return { ok: false, reasonCode: 'ENGINE_NOT_RUNNING' };
    }
    const mode = this.settings.mode;
    const ledger = ledgerFor('fno', mode);
    const now = this.clock.now();
    const tick = this.latestTicks.get(params.contract.instrumentKey);
    const daily = this.ledgerRepo.dailyStats(ledger, now.getTime());
    const openPositions = this.ledgerRepo.openPositions(ledger);

    const check = this.risk.evaluate({
      contract: params.contract,
      entryRs: params.entryRs,
      stopLossRs: params.stopLossRs,
      bidRs: tick?.bid,
      askRs: tick?.ask,
      oi: params.oi ?? tick?.oi,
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
        engine: 'fno',
        strategyId: params.strategyId,
        symbol: params.contract.tradingSymbol,
        reasonCode: check.code,
        detail: check.reason,
        createdAt: now.getTime(),
      });
      return { ok: false, reasonCode: check.code };
    }

    const res = await this.gate.executeEntry({
      engineId: 'fno',
      mode,
      ledger,
      strategyId: params.strategyId,
      segment: 'FO',
      chargeSegment: params.contract.kind === 'FUT' ? 'NFO_FUTURES' : 'NFO_OPTIONS',
      instrumentKey: params.contract.instrumentKey,
      symbol: params.contract.tradingSymbol,
      side: params.contract.kind === 'FUT' ? params.side : 'BUY', // Long-only options policy
      product: 'I',
      quantity: check.quantity,
      qtyMultiplier: 1,
      tickSizeRs: params.contract.tickSizeRs,
      ltpRs: tick?.ltp ?? params.entryRs,
      bidRs: tick?.bid,
      askRs: tick?.ask,
      stopLossRs: params.stopLossRs,
      targetRs: params.targetRs,
      orderType: this.settings.orderType,
      limitTickBuffer: this.settings.limitTickBuffer,
      meta: {
        underlying: params.contract.underlying,
        kind: params.contract.kind,
        lotSize: params.contract.lotSize,
        lots: check.lots,
        daysToExpiry: params.contract.daysToExpiry,
        expiryDate: params.contract.expiryDate,
        needsSlice: check.needsSlice,
      },
    }, now.getTime());

    if (!res.ok || !res.position) {
      this.ledgerRepo.recordRejection({
        ledger,
        engine: 'fno',
        strategyId: params.strategyId,
        symbol: params.contract.tradingSymbol,
        reasonCode: res.errorCode ?? 'EXECUTION_FAILED',
        detail: res.errorMessage ?? 'F&O execution failed',
        createdAt: now.getTime(),
      });
      return { ok: false, reasonCode: res.errorCode ?? 'EXECUTION_FAILED' };
    }

    this.hub.subscribe('fno', [params.contract.instrumentKey], 'option_greeks', 'ACTIVE');
    return { ok: true, positionId: res.position.id };
  }

  async exitPosition(positionId: string, reason = 'MANUAL_CLOSE'): Promise<{ ok: boolean; error?: string }> {
    for (const mode of ['PAPER', 'LIVE'] as const) {
      const ledger = ledgerFor('fno', mode);
      const pos = this.ledgerRepo.openPositions(ledger).find((p) => p.id === positionId);
      if (!pos) continue;
      const tick = this.latestTicks.get(pos.instrumentKey);
      const price = tick?.ltp ?? pos.currentPrice;
      const r = await this.gate.executeExit(pos, price, reason, this.clock.ms());
      if (r.ok && r.trade && r.trade.netPnlRs < 0 && this.settings.cooldownAfterLossMin > 0) {
        this.ledgerRepo.setCooldown(ledger, this.clock.ms() + this.settings.cooldownAfterLossMin * 60_000);
      }
      return r.ok ? { ok: true } : { ok: false, error: r.errorMessage ?? 'exit failed' };
    }
    return { ok: false, error: `Position ${positionId} not found in F&O ledgers` };
  }

  async modifyStopLoss(positionId: string, stopLossRs: number): Promise<{ ok: boolean; error?: string }> {
    for (const mode of ['PAPER', 'LIVE'] as const) {
      const ledger = ledgerFor('fno', mode);
      if (this.ledgerRepo.modifyStopLoss(ledger, positionId, stopLossRs)) return { ok: true };
    }
    return { ok: false, error: `Position ${positionId} not found` };
  }

  async exitAllInMode(mode: EngineMode, reason = 'EXIT_ALL_FNO'): Promise<{ closedCount: number; errors: string[] }> {
    const ledger = ledgerFor('fno', mode);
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
      const key = this.symbolToKey.get(upper) ?? this.resolveKeyFn(upper) ?? `NSE_FO|${upper}`;
      const tick = this.latestTicks.get(key);
      const ltp = tick?.ltp ?? 0;
      const prevClose = tick?.close ?? ltp;
      const changePct = prevClose > 0 && ltp > 0 ? Math.round(((ltp - prevClose) / prevClose) * 10000) / 100 : 0;
      const spreadPct = tick?.bid && tick?.ask && ltp > 0
        ? Math.round(((tick.ask - tick.bid) / ltp) * 10000) / 100
        : null;
      const deskState = this.desk?.states.get(upper);
      const info = DEFAULT_FREEZE_INFO[upper];
      const badge = deskState?.expiry
        ? `${deskState.expiry.slice(5)} · Lot ${info?.lot ?? 'Dyn'}`
        : `Lot ${info?.lot ?? 'Dyn'} · Frz ${info?.freeze ?? 'Auto'}`;
      out.push({ symbol: upper, instrumentKey: key, ltp, changePct, spreadPct, badge });
    }
    return out;
  }

  getExtraState(): Record<string, unknown> {
    const m = istMinutes(this.clock.now());
    const fnoStrategies = STRATEGY_CATALOG
      .filter((s) => s.id.endsWith('_FNO') || s.id === 'OI_WALL_REVERSAL')
      .map((s) => ({
        id: s.id,
        name: s.name,
        style: s.style,
        timeframe: s.timeframe,
        enabled: this.settings.strategies[s.id]?.enabled ?? true,
      }));
    return {
      nfoSessionOpen: m >= NSE_SESSION.open && m <= NSE_SESSION.close,
      expiryCutoffIst: '14:30 IST',
      squareOffIst: '15:05 IST',
      strategies: fnoStrategies,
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

      const optionWalls = this.desk?.optionWalls(symbol) ?? null;
      const res = analyzeHybrid(
        {
          instrumentKey,
          symbol,
          intraday: candles5m,
          daily: [],
          clock: this.clock,
          ltp: this.latestTicks.get(instrumentKey)?.ltp ?? null,
          options: optionWalls,
        },
        { strategies: enabledIds },
      );

      const best = res.best.INTRADAY;
      if (!best || best.invalidReason) return;

      const primarySignal = best.votes.find((v) => v.strategyId === best.primaryStrategyId)?.signal
        ?? best.votes.find((v) => v.signal)?.signal;
      if (!primarySignal || !this.desk) return;

      const planned = await this.desk.plan(symbol, primarySignal);
      if (!planned.ok) return;
      const p = planned.plan;

      await this.evaluateContractEntry({
        strategyId: best.primaryStrategyId,
        contract: {
          underlying: symbol,
          instrumentKey: p.contract.instrumentKey,
          tradingSymbol: p.contract.tradingSymbol,
          kind: p.contract.instrumentType,
          isIndex: Boolean(DEFAULT_FREEZE_INFO[symbol]?.isIndex),
          lotSize: p.contract.lotSize,
          freezeQuantity: p.contract.freezeQuantity,
          tickSizeRs: p.contract.tickSize,
          expiryDate: p.contract.expiry,
          daysToExpiry: Math.max(0, Math.round((new Date(p.contract.expiry).getTime() - this.clock.ms()) / 86_400_000)),
        },
        side: best.side,
        entryRs: p.entry,
        stopLossRs: p.stopLoss,
        targetRs: p.target,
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
      const updated = { ...pos, currentPrice: tick.ltp, unrealisedPnlRs: unrealised, updatedAt: now.getTime() };
      this.ledgerRepo.upsertPosition(updated);

      const hitSl = pos.side === 'BUY' ? tick.ltp <= pos.stopLoss : tick.ltp >= pos.stopLoss;
      const hitTp = pos.side === 'BUY' ? tick.ltp >= pos.target : tick.ltp <= pos.target;
      const autoExitReason = this.risk.shouldAutoExit(now, updated, this.settings);

      if (hitSl || hitTp || autoExitReason) {
        const reason = autoExitReason ?? (hitSl ? 'STOPLOSS' : 'TARGET');
        void this.exitPosition(pos.id, reason);
      }
    }
  }

  private findOpenPositionsForKey(instrumentKey: string) {
    return [
      ...this.ledgerRepo.openPositions(ledgerFor('fno', 'PAPER')),
      ...this.ledgerRepo.openPositions(ledgerFor('fno', 'LIVE')),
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

    const activeKeys: string[] = [];
    for (const mode of ['PAPER', 'LIVE'] as const) {
      for (const p of this.ledgerRepo.openPositions(ledgerFor('fno', mode))) {
        desired.add(p.instrumentKey);
        this.keyToSymbol.set(p.instrumentKey, p.symbol);
        this.symbolToKey.set(p.symbol, p.instrumentKey);
        activeKeys.push(p.instrumentKey);
      }
    }

    const toRemove = [...this.subscribedKeys].filter((k) => !desired.has(k));
    if (toRemove.length > 0) {
      this.hub.unsubscribe('fno', toRemove);
      for (const k of toRemove) this.subscribedKeys.delete(k);
    }

    const passiveKeys = [...desired].filter((k) => !activeKeys.includes(k));
    if (passiveKeys.length > 0) {
      this.hub.subscribe('fno', passiveKeys, this.status === 'RUNNING' ? 'full' : 'ltpc', 'WATCHLIST');
      for (const k of passiveKeys) this.subscribedKeys.add(k);
    }
    if (activeKeys.length > 0) {
      this.hub.subscribe('fno', activeKeys, 'option_greeks', 'ACTIVE');
      for (const k of activeKeys) this.subscribedKeys.add(k);
    }
  }
}
