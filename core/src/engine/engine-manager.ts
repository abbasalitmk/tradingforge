import { EventEmitter } from 'node:events';
import {
  ALL_ENGINES,
  type Clock,
  SystemClock,
  type EngineId,
  type EngineMode,
  type Tick,
  ledgerFor,
} from '@tradeforger/core';
import type {
  EngineSettings,
  EngineSettingsPatch,
  EngineStatus,
  SettingsStore,
} from '../db/settings-repo.ts';
import type {
  LedgerRepository,
  LedgerPosition,
  LedgerOrder,
  LedgerRejection,
  LedgerClosedTrade,
  LedgerDailyStats,
} from '../db/ledger-repo.ts';

export interface WatchlistQuoteView {
  readonly symbol: string;
  readonly instrumentKey: string;
  readonly ltp: number;
  readonly changePct: number;
  readonly spreadPct: number | null;
  readonly badge: string;
  readonly subBadge?: string;
}

export interface EngineSnapshot {
  readonly engine: EngineId;
  readonly mode: EngineMode;
  readonly status: EngineStatus;
  readonly isRunning: boolean;
  readonly activeLedger: ReturnType<typeof ledgerFor>;
  readonly lastError: string | null;
  readonly capitalRs: number;
  readonly availableMarginRs: number;
  readonly daily: LedgerDailyStats;
  readonly settings: EngineSettings;
  readonly openPositions: readonly LedgerPosition[];
  readonly otherModeOpenPositionsCount: number;
  readonly recentOrders: readonly LedgerOrder[];
  readonly recentRejections: readonly LedgerRejection[];
  readonly recentTrades: readonly LedgerClosedTrade[];
  readonly watchlistQuotes: readonly WatchlistQuoteView[];
  readonly extra?: Record<string, unknown>;
}

/**
 * Contract implemented independently by EquityEngine, FnoEngine, and CommoditiesEngine.
 * Each engine owns its own tick loop, risk manager, strategies, and watchlist.
 */
export interface ManagedEngine {
  readonly engineId: EngineId;
  init(settings: EngineSettings): Promise<void>;
  start(): Promise<void>;
  pause(): Promise<void>;
  stop(): Promise<void>;
  onSettingsUpdated(settings: EngineSettings): Promise<void>;
  onModeSwitched(mode: EngineMode, settings: EngineSettings): Promise<void>;
  onTick(tick: Tick): void;
  exitPosition(positionId: string, reason?: string): Promise<{ ok: boolean; error?: string }>;
  modifyStopLoss(positionId: string, stopLossRs: number): Promise<{ ok: boolean; error?: string }>;
  /** Exit all open positions strictly in the requested mode ledger (never touches the other mode). */
  exitAllInMode(mode: EngineMode, reason?: string): Promise<{ closedCount: number; errors: string[] }>;
  getStatus(): EngineStatus;
  getWatchlistQuotes(): WatchlistQuoteView[];
  getExtraState?(): Record<string, unknown>;
}

export interface SwitchModeOptions {
  /** Must be true when switching into LIVE mode (enforces 2-step UI confirmation). */
  readonly confirmLive?: boolean;
  /** Optional explicit close of open positions in the previous mode before switching. */
  readonly closePreviousOpen?: boolean;
  readonly actor?: string;
}

/**
 * Concurrent 3-Engine Lifecycle Orchestrator.
 *
 * Runs `equity`, `fno`, and `commodities` simultaneously in parallel — even in mixed modes
 * (e.g., Equity LIVE + F&O PAPER + Commodities PAPER) — with strict per-engine error containment,
 * isolated settings hot-reloads, tab-scoped Exit All, and global Kill All Live (untouched Paper).
 */
export class EngineManager extends EventEmitter {
  private readonly engines = new Map<EngineId, ManagedEngine>();
  private readonly settingsStore: SettingsStore;
  private readonly ledgerRepo: LedgerRepository;
  private readonly clock: Clock;
  private readonly lastErrorByEngine: Record<EngineId, string | null> = {
    equity: null,
    fno: null,
    commodities: null,
  };
  private readonly settingsCache = new Map<EngineId, EngineSettings>();

  constructor(opts: {
    readonly settingsStore: SettingsStore;
    readonly ledgerRepo: LedgerRepository;
    readonly clock?: Clock;
  }) {
    super();
    this.settingsStore = opts.settingsStore;
    this.ledgerRepo = opts.ledgerRepo;
    this.clock = opts.clock ?? SystemClock;
  }

  register(engine: ManagedEngine): void {
    this.engines.set(engine.engineId, engine);
  }

  async initAll(): Promise<void> {
    for (const id of ALL_ENGINES) {
      const settings = await this.settingsStore.get(id);
      this.settingsCache.set(id, settings);
      const eng = this.engines.get(id);
      if (eng) {
        await this.safely(id, () => eng.init(settings));
      }
    }
  }

  /** Fan out normalized ticks concurrently to all 3 engines with per-engine error isolation. */
  dispatchTick(tick: Tick): void {
    for (const [id, eng] of this.engines) {
      try {
        eng.onTick(tick);
      } catch (e) {
        this.lastErrorByEngine[id] = e instanceof Error ? e.message : String(e);
        this.emit('engineError', { engine: id, error: this.lastErrorByEngine[id], at: this.clock.ms() });
      }
    }
  }

  hasRunningEngine(): boolean {
    for (const eng of this.engines.values()) {
      if (eng.getStatus() === 'RUNNING') return true;
    }
    return false;
  }

  hasOpenLivePositions(): boolean {
    for (const id of ALL_ENGINES) {
      if (this.ledgerRepo.openPositions(ledgerFor(id, 'LIVE')).length > 0) return true;
    }
    return false;
  }

  async startEngine(engineId: EngineId): Promise<EngineSnapshot> {
    const eng = this.requireEngine(engineId);
    const updated = await this.settingsStore.update(engineId, { isRunning: true, status: 'RUNNING' });
    this.settingsCache.set(engineId, updated);
    this.lastErrorByEngine[engineId] = null;
    await this.safely(engineId, () => eng.start());
    this.emit('engineState', { engine: engineId, status: 'RUNNING', mode: updated.mode });
    return this.snapshot(engineId);
  }

  async pauseEngine(engineId: EngineId): Promise<EngineSnapshot> {
    const eng = this.requireEngine(engineId);
    const updated = await this.settingsStore.update(engineId, { isRunning: false, status: 'PAUSED' });
    this.settingsCache.set(engineId, updated);
    await this.safely(engineId, () => eng.pause());
    this.emit('engineState', { engine: engineId, status: 'PAUSED', mode: updated.mode });
    return this.snapshot(engineId);
  }

  async stopEngine(engineId: EngineId): Promise<EngineSnapshot> {
    const eng = this.requireEngine(engineId);
    const updated = await this.settingsStore.update(engineId, { isRunning: false, status: 'STOPPED' });
    this.settingsCache.set(engineId, updated);
    await this.safely(engineId, () => eng.stop());
    this.emit('engineState', { engine: engineId, status: 'STOPPED', mode: updated.mode });
    return this.snapshot(engineId);
  }

  /**
   * Hot-reload isolated settings for ONE engine without touching the other two engines.
   */
  async updateSettings(engineId: EngineId, patch: EngineSettingsPatch): Promise<EngineSnapshot> {
    const eng = this.requireEngine(engineId);
    // Mode changes must go through switchMode() so 2-step LIVE confirmation is enforced
    const { mode: _ignoredMode, ...safePatch } = patch;
    const updated = await this.settingsStore.update(engineId, safePatch);
    this.settingsCache.set(engineId, updated);
    await this.safely(engineId, () => eng.onSettingsUpdated(updated));
    this.emit('settingsUpdated', { engine: engineId });
    return this.snapshot(engineId);
  }

  /**
   * Switch PAPER <-> LIVE strictly for ONE engine.
   * Requires confirmLive=true when entering LIVE. Open positions in the previous mode
   * remain safely tracked in their original ledger (or are closed if closePreviousOpen=true).
   * NEVER interrupts or alters state on the other two engines.
   */
  async switchMode(
    engineId: EngineId,
    targetMode: EngineMode,
    opts: SwitchModeOptions = {},
  ): Promise<EngineSnapshot> {
    const eng = this.requireEngine(engineId);
    const current = await this.settingsStore.get(engineId);
    if (current.mode === targetMode) return this.snapshot(engineId);

    if (targetMode === 'LIVE' && !opts.confirmLive) {
      throw new Error(`Two-step confirmation required to switch ${engineId} to LIVE mode`);
    }

    if (opts.closePreviousOpen) {
      await this.safely(engineId, () => eng.exitAllInMode(current.mode, `MODE_SWITCH_${current.mode}_TO_${targetMode}`));
    }

    const updated = await this.settingsStore.update(engineId, {
      mode: targetMode,
      armedBy: targetMode === 'LIVE' ? (opts.actor ?? 'user') : null,
      armedUntilMs: targetMode === 'LIVE' ? this.clock.ms() + 14 * 60 * 60_000 : null,
    });
    this.settingsCache.set(engineId, updated);
    await this.safely(engineId, () => eng.onModeSwitched(targetMode, updated));
    this.emit('modeSwitched', { engine: engineId, prev: current.mode, next: targetMode });
    return this.snapshot(engineId);
  }

  /** Tab-scoped Exit All: closes ONLY positions in `(engineId, activeMode)`. */
  async exitAllForEngine(engineId: EngineId, reason = 'MANUAL_EXIT_ALL'): Promise<{
    readonly engine: EngineId;
    readonly mode: EngineMode;
    readonly closedCount: number;
    readonly errors: string[];
  }> {
    const eng = this.requireEngine(engineId);
    const settings = await this.settingsStore.get(engineId);
    const res = await eng.exitAllInMode(settings.mode, reason);
    return { engine: engineId, mode: settings.mode, ...res };
  }

  /**
   * Global `Kill All Live` emergency control:
   * Halts every engine currently in LIVE mode and closes all open positions across
   * `equity_live`, `fno_live`, and `mcx_live` — while leaving ALL PAPER engines and
   * `*_paper` ledgers 100% running and untouched.
   */
  async killAllLive(reason = 'GLOBAL_KILL_ALL_LIVE'): Promise<{
    readonly closedByEngine: Record<EngineId, number>;
    readonly haltedEngines: EngineId[];
    readonly errors: string[];
  }> {
    const closedByEngine: Record<EngineId, number> = { equity: 0, fno: 0, commodities: 0 };
    const haltedEngines: EngineId[] = [];
    const errors: string[] = [];

    for (const id of ALL_ENGINES) {
      const eng = this.engines.get(id);
      const settings = await this.settingsStore.get(id);
      const liveLedger = ledgerFor(id, 'LIVE');

      // Halt live ledger immediately
      this.ledgerRepo.setHalted(liveLedger, true, reason);

      if (eng) {
        const res = await eng.exitAllInMode('LIVE', reason);
        closedByEngine[id] = res.closedCount;
        errors.push(...res.errors);
      }

      // Only pause/disarm engines currently running in LIVE mode — NEVER pause PAPER engines!
      if (settings.mode === 'LIVE') {
        haltedEngines.push(id);
        const updated = await this.settingsStore.update(id, {
          isRunning: false,
          status: 'PAUSED',
          mode: 'PAPER',
          armedUntilMs: null,
          armedBy: null,
        });
        this.settingsCache.set(id, updated);
        if (eng) {
          await this.safely(id, () => eng.pause());
          await this.safely(id, () => eng.onModeSwitched('PAPER', updated));
        }
      }
    }

    this.emit('killAllLive', { closedByEngine, haltedEngines, at: this.clock.ms() });
    return { closedByEngine, haltedEngines, errors };
  }

  async exitPosition(engineId: EngineId, positionId: string): Promise<{ ok: boolean; error?: string }> {
    const eng = this.requireEngine(engineId);
    return eng.exitPosition(positionId, 'MANUAL_CLOSE');
  }

  async modifyStopLoss(engineId: EngineId, positionId: string, stopLossRs: number): Promise<{ ok: boolean; error?: string }> {
    const eng = this.requireEngine(engineId);
    return eng.modifyStopLoss(positionId, stopLossRs);
  }

  async snapshot(engineId: EngineId): Promise<EngineSnapshot> {
    const settings = this.settingsCache.get(engineId) ?? await this.settingsStore.get(engineId);
    const eng = this.engines.get(engineId);
    const activeLedger = ledgerFor(engineId, settings.mode);
    const otherLedger = ledgerFor(engineId, settings.mode === 'LIVE' ? 'PAPER' : 'LIVE');
    const daily = this.ledgerRepo.dailyStats(activeLedger, this.clock.ms());
    const openPositions = this.ledgerRepo.openPositions(activeLedger);
    const otherOpen = this.ledgerRepo.openPositions(otherLedger).length;
    const capitalRs = (settings.mode === 'LIVE' ? settings.liveCapitalLimitPaise : settings.paperCapitalPaise) / 100;
    const deployedRs = openPositions.reduce((s, p) => s + p.entryPrice * p.quantity * p.qtyMultiplier, 0);

    return {
      engine: engineId,
      mode: settings.mode,
      status: eng ? eng.getStatus() : settings.status,
      isRunning: (eng ? eng.getStatus() : settings.status) === 'RUNNING',
      activeLedger,
      lastError: this.lastErrorByEngine[engineId],
      capitalRs,
      availableMarginRs: Math.max(0, Math.round((capitalRs + daily.realisedPnlRs - deployedRs * 0.2) * 100) / 100),
      daily,
      settings,
      openPositions,
      otherModeOpenPositionsCount: otherOpen,
      recentOrders: this.ledgerRepo.orders(activeLedger, 100),
      recentRejections: this.ledgerRepo.rejections(activeLedger, 100),
      recentTrades: this.ledgerRepo.trades(activeLedger, 100),
      watchlistQuotes: eng ? eng.getWatchlistQuotes() : [],
      ...(eng?.getExtraState ? { extra: eng.getExtraState() } : {}),
    };
  }

  async snapshotAll(): Promise<Record<EngineId, EngineSnapshot>> {
    return {
      equity: await this.snapshot('equity'),
      fno: await this.snapshot('fno'),
      commodities: await this.snapshot('commodities'),
    };
  }

  private requireEngine(engineId: EngineId): ManagedEngine {
    const eng = this.engines.get(engineId);
    if (!eng) throw new Error(`Engine '${engineId}' is not registered`);
    return eng;
  }

  private async safely(engineId: EngineId, fn: () => Promise<unknown>): Promise<void> {
    try {
      await fn();
    } catch (e) {
      this.lastErrorByEngine[engineId] = e instanceof Error ? e.message : String(e);
      this.emit('engineError', { engine: engineId, error: this.lastErrorByEngine[engineId], at: this.clock.ms() });
    }
  }
}
