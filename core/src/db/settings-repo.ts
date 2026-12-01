import type { Sql } from '@tradeforger/db';
import type { EngineId, EngineMode } from '@tradeforger/core';

export type EngineStatus = 'STOPPED' | 'RUNNING' | 'PAUSED' | 'HALTED_DRAWDOWN';
export type OrderExecutionType = 'MARKETABLE_LIMIT' | 'MARKET';

export interface StrategyToggleConfig {
  readonly enabled: boolean;
  readonly timeframe?: string;
  readonly params?: Record<string, number | string | boolean>;
}

export interface EngineSettings {
  readonly engine: EngineId;
  readonly mode: EngineMode;
  readonly isRunning: boolean;
  readonly status: EngineStatus;
  readonly armedUntilMs: number | null;
  readonly armedBy: string | null;
  readonly paperCapitalPaise: number;
  readonly liveCapitalLimitPaise: number;
  readonly riskPerTradePct: number;
  readonly dailyLossLimitPct: number;
  readonly maxTradesPerDay: number;
  readonly maxConcurrentPositions: number;
  readonly cooldownAfterLossMin: number;
  readonly maxSpreadPct: number;
  readonly maxSlippagePct: number;
  readonly orderType: OrderExecutionType;
  readonly limitTickBuffer: number;
  readonly sessionConfig: Record<string, unknown>;
  readonly watchlist: readonly string[];
  readonly strategies: Readonly<Record<string, StrategyToggleConfig>>;
  readonly segmentConfig: Record<string, unknown>;
  readonly updatedAt: string;
}

export type EngineSettingsPatch = Partial<Omit<EngineSettings, 'engine' | 'updatedAt'>>;

export function defaultSettingsFor(engine: EngineId): EngineSettings {
  const now = new Date().toISOString();
  if (engine === 'equity') {
    return {
      engine: 'equity',
      mode: 'PAPER',
      isRunning: false,
      status: 'STOPPED',
      armedUntilMs: null,
      armedBy: null,
      paperCapitalPaise: 50_000_000, // ₹5,00,000
      liveCapitalLimitPaise: 10_000_000, // ₹1,00,000
      riskPerTradePct: 1.0,
      dailyLossLimitPct: 3.0,
      maxTradesPerDay: 10,
      maxConcurrentPositions: 4,
      cooldownAfterLossMin: 15,
      maxSpreadPct: 0.5,
      maxSlippagePct: 0.3,
      orderType: 'MARKETABLE_LIMIT',
      limitTickBuffer: 2,
      sessionConfig: {
        entryStartIst: '09:20',
        entryEndIst: '14:45',
        squareOffIst: '15:05',
      },
      watchlist: ['RELIANCE', 'HDFCBANK', 'ICICIBANK', 'INFY', 'TCS', 'SBIN', 'TATAMOTORS', 'BAJFINANCE'],
      strategies: {
        ORB_SUPERTREND_15M: { enabled: true, timeframe: '15m' },
        VWAP_PULLBACK: { enabled: true, timeframe: '5m' },
        RS_VWAP_PULLBACK_15M: { enabled: true, timeframe: '15m' },
        PDH_PDL_CPR_15M: { enabled: true, timeframe: '15m' },
        BB_SQUEEZE_BREAKOUT: { enabled: true, timeframe: '5m' },
        EMA_TREND_SWING: { enabled: true, timeframe: '1d' },
        VCP_BREAKOUT_SWING: { enabled: true, timeframe: '1d' },
        POCKET_PIVOT_SWING: { enabled: true, timeframe: '1d' },
        DONCHIAN_BREAKOUT: { enabled: true, timeframe: '1d' },
        HOLY_GRAIL_15M: { enabled: false, timeframe: '15m' },
        INSIDE_BAR_15M: { enabled: false, timeframe: '15m' },
      },
      segmentConfig: {
        enableIntradayMis: true,
        enableSwingCnc: true,
        autoUniverse: true,
        minPriceRs: 50,
        maxPriceRs: 25000,
      },
      updatedAt: now,
    };
  }

  if (engine === 'fno') {
    return {
      engine: 'fno',
      mode: 'PAPER',
      isRunning: false,
      status: 'STOPPED',
      armedUntilMs: null,
      armedBy: null,
      paperCapitalPaise: 50_000_000, // ₹5,00,000
      liveCapitalLimitPaise: 10_000_000, // ₹1,00,000
      riskPerTradePct: 1.0,
      dailyLossLimitPct: 3.0,
      maxTradesPerDay: 8,
      maxConcurrentPositions: 3,
      cooldownAfterLossMin: 15,
      maxSpreadPct: 3.0,
      maxSlippagePct: 0.5,
      orderType: 'MARKETABLE_LIMIT',
      limitTickBuffer: 2,
      sessionConfig: {
        entryStartIst: '09:20',
        entryEndIst: '14:45',
        expiryExitIst: '14:30',
        squareOffIst: '15:05',
      },
      watchlist: ['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'RELIANCE', 'HDFCBANK'],
      strategies: {
        OI_WALL_REVERSAL: { enabled: true, timeframe: '5m' },
        GAMMA_WALL_BREAKOUT_FNO: { enabled: true, timeframe: '5m' },
        VWAP_OI_TREND_FNO: { enabled: true, timeframe: '15m' },
        ORB_STRADDLE_OPT_FNO: { enabled: true, timeframe: '15m' },
      },
      segmentConfig: {
        instrument: 'OPT',
        minDteIndex: 1,
        minDteStock: 5,
        maxLots: 4,
        sliceAboveFreeze: true,
        blockPhysicalSettlementWeek: true,
        timeStopMin: 30,
      },
      updatedAt: now,
    };
  }

  return {
    engine: 'commodities',
    mode: 'PAPER',
    isRunning: false,
    status: 'STOPPED',
    armedUntilMs: null,
    armedBy: null,
    paperCapitalPaise: 10_000_000, // ₹1,00,000 default MCX Paper capital
    liveCapitalLimitPaise: 10_000_000,
    riskPerTradePct: 1.0,
    dailyLossLimitPct: 2.5,
    maxTradesPerDay: 6,
    maxConcurrentPositions: 3,
    cooldownAfterLossMin: 60,
    maxSpreadPct: 1.5,
    maxSlippagePct: 0.3,
    orderType: 'MARKETABLE_LIMIT',
    limitTickBuffer: 2,
    sessionConfig: {
      openBlockUntilIst: '09:15',
      asianEndIst: '16:45',
      usOverlapStartIst: '17:15',
      usOverlapEndIst: '22:45',
      summerSquareOffIst: '23:10',
      winterSquareOffIst: '23:35',
      newsBlackoutPreMin: 20,
      newsBlackoutPostMin: 10,
      enableNewsBlackouts: true,
    },
    watchlist: ['GOLDM', 'GOLDPETAL', 'SILVERM', 'SILVERMIC', 'CRUDEOILM', 'NATGASMINI'],
    strategies: {
      MCX_US_SESSION_ORB: { enabled: true, timeframe: '5m' },
      MCX_VWAP_SUPERTREND_PULLBACK: { enabled: true, timeframe: '5m' },
      MCX_ASIAN_RANGE_MEAN_REVERSION: { enabled: true, timeframe: '5m' },
      MCX_VOLATILITY_SQUEEZE_BREAKOUT: { enabled: true, timeframe: '5m' },
      MCX_SWING_DONCHIAN_ATR: { enabled: true, timeframe: '1h' },
      MCX_OPTIONS_MOMENTUM_SCALPER: { enabled: true, timeframe: '5m' },
    },
    segmentConfig: {
      bullionBucketCapPct: 1.5,
      energyBucketCapPct: 1.5,
      rolloverDaysToExpiry: 5,
      asianBreakoutSizeScale: 0.5,
      consecutiveLossCooldownCount: 3,
    },
    updatedAt: now,
  };
}

export interface SettingsStore {
  get(engine: EngineId): Promise<EngineSettings>;
  update(engine: EngineId, patch: EngineSettingsPatch): Promise<EngineSettings>;
  getAll(): Promise<Record<EngineId, EngineSettings>>;
}

/** In-memory isolated settings store (3 completely independent objects, zero shared refs). */
export class InMemorySettingsStore implements SettingsStore {
  private readonly store: Record<EngineId, EngineSettings> = {
    equity: defaultSettingsFor('equity'),
    fno: defaultSettingsFor('fno'),
    commodities: defaultSettingsFor('commodities'),
  };

  async get(engine: EngineId): Promise<EngineSettings> {
    return structuredClone(this.store[engine]);
  }

  async update(engine: EngineId, patch: EngineSettingsPatch): Promise<EngineSettings> {
    const prev = this.store[engine];
    const next: EngineSettings = {
      ...prev,
      ...patch,
      sessionConfig: patch.sessionConfig ? { ...prev.sessionConfig, ...patch.sessionConfig } : prev.sessionConfig,
      segmentConfig: patch.segmentConfig ? { ...prev.segmentConfig, ...patch.segmentConfig } : prev.segmentConfig,
      strategies: patch.strategies ? { ...prev.strategies, ...patch.strategies } : prev.strategies,
      watchlist: patch.watchlist ? [...patch.watchlist] : prev.watchlist,
      engine,
      updatedAt: new Date().toISOString(),
    };
    this.store[engine] = next;
    return structuredClone(next);
  }

  async getAll(): Promise<Record<EngineId, EngineSettings>> {
    return {
      equity: await this.get('equity'),
      fno: await this.get('fno'),
      commodities: await this.get('commodities'),
    };
  }
}

interface DbSettingsRow {
  mode: EngineMode;
  is_running: boolean;
  status: EngineStatus;
  armed_until_ms: string | number | null;
  armed_by: string | null;
  paper_capital_paise: string | number;
  live_capital_limit_paise: string | number;
  risk_per_trade_pct: number;
  daily_loss_limit_pct: number;
  max_trades_per_day: number;
  max_concurrent_positions: number;
  cooldown_after_loss_min: number;
  max_spread_pct: number;
  max_slippage_pct: number;
  order_type: OrderExecutionType;
  limit_tick_buffer: number;
  session_config: Record<string, unknown>;
  watchlist: string[];
  strategies: Record<string, StrategyToggleConfig>;
  segment_config: Record<string, unknown>;
  updated_at: Date | string;
}

const TABLE_BY_ENGINE: Record<EngineId, 'settings_equity' | 'settings_fno' | 'settings_commodities'> = {
  equity: 'settings_equity',
  fno: 'settings_fno',
  commodities: 'settings_commodities',
};

/**
 * PostgreSQL-backed 3-table Settings Repository (`settings_equity`, `settings_fno`, `settings_commodities`).
 * Each engine reads/writes ONLY its own table — zero cross-engine row contention.
 */
export class PostgresSettingsStore implements SettingsStore {
  private readonly sql: Sql;
  private readonly cache = new Map<EngineId, EngineSettings>();

  constructor(sql: Sql) {
    this.sql = sql;
  }

  async get(engine: EngineId): Promise<EngineSettings> {
    const cached = this.cache.get(engine);
    if (cached) return structuredClone(cached);
    const table = TABLE_BY_ENGINE[engine];
    const rows = await this.sql<DbSettingsRow[]>`SELECT * FROM ${this.sql(table)} WHERE id = 1`;
    const row = rows[0];
    const defaults = defaultSettingsFor(engine);
    if (!row) {
      this.cache.set(engine, defaults);
      return structuredClone(defaults);
    }
    const hydrated: EngineSettings = {
      engine,
      mode: row.mode,
      isRunning: row.is_running,
      status: row.status,
      armedUntilMs: row.armed_until_ms !== null ? Number(row.armed_until_ms) : null,
      armedBy: row.armed_by,
      paperCapitalPaise: Number(row.paper_capital_paise),
      liveCapitalLimitPaise: Number(row.live_capital_limit_paise),
      riskPerTradePct: Number(row.risk_per_trade_pct),
      dailyLossLimitPct: Number(row.daily_loss_limit_pct),
      maxTradesPerDay: Number(row.max_trades_per_day),
      maxConcurrentPositions: Number(row.max_concurrent_positions),
      cooldownAfterLossMin: Number(row.cooldown_after_loss_min),
      maxSpreadPct: Number(row.max_spread_pct),
      maxSlippagePct: Number(row.max_slippage_pct),
      orderType: row.order_type,
      limitTickBuffer: Number(row.limit_tick_buffer),
      sessionConfig: { ...defaults.sessionConfig, ...(row.session_config ?? {}) },
      watchlist: Array.isArray(row.watchlist) && row.watchlist.length > 0 ? row.watchlist : [...defaults.watchlist],
      strategies: Object.keys(row.strategies ?? {}).length > 0
        ? { ...defaults.strategies, ...row.strategies }
        : { ...defaults.strategies },
      segmentConfig: { ...defaults.segmentConfig, ...(row.segment_config ?? {}) },
      updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
    };
    this.cache.set(engine, hydrated);
    return structuredClone(hydrated);
  }

  async update(engine: EngineId, patch: EngineSettingsPatch): Promise<EngineSettings> {
    const prev = await this.get(engine);
    const next: EngineSettings = {
      ...prev,
      ...patch,
      sessionConfig: patch.sessionConfig ? { ...prev.sessionConfig, ...patch.sessionConfig } : prev.sessionConfig,
      segmentConfig: patch.segmentConfig ? { ...prev.segmentConfig, ...patch.segmentConfig } : prev.segmentConfig,
      strategies: patch.strategies ? { ...prev.strategies, ...patch.strategies } : prev.strategies,
      watchlist: patch.watchlist ? [...patch.watchlist] : prev.watchlist,
      engine,
      updatedAt: new Date().toISOString(),
    };
    const table = TABLE_BY_ENGINE[engine];
    await this.sql`
      INSERT INTO ${this.sql(table)} (
        id, mode, is_running, status, armed_until_ms, armed_by,
        paper_capital_paise, live_capital_limit_paise,
        risk_per_trade_pct, daily_loss_limit_pct, max_trades_per_day, max_concurrent_positions,
        cooldown_after_loss_min, max_spread_pct, max_slippage_pct, order_type, limit_tick_buffer,
        session_config, watchlist, strategies, segment_config, updated_at
      ) VALUES (
        1, ${next.mode}, ${next.isRunning}, ${next.status}, ${next.armedUntilMs}, ${next.armedBy},
        ${next.paperCapitalPaise}, ${next.liveCapitalLimitPaise},
        ${next.riskPerTradePct}, ${next.dailyLossLimitPct}, ${next.maxTradesPerDay}, ${next.maxConcurrentPositions},
        ${next.cooldownAfterLossMin}, ${next.maxSpreadPct}, ${next.maxSlippagePct}, ${next.orderType}, ${next.limitTickBuffer},
        ${this.sql.json(next.sessionConfig as never)},
        ${this.sql.json([...next.watchlist] as never)},
        ${this.sql.json(next.strategies as never)},
        ${this.sql.json(next.segmentConfig as never)},
        now()
      )
      ON CONFLICT (id) DO UPDATE SET
        mode = EXCLUDED.mode,
        is_running = EXCLUDED.is_running,
        status = EXCLUDED.status,
        armed_until_ms = EXCLUDED.armed_until_ms,
        armed_by = EXCLUDED.armed_by,
        paper_capital_paise = EXCLUDED.paper_capital_paise,
        live_capital_limit_paise = EXCLUDED.live_capital_limit_paise,
        risk_per_trade_pct = EXCLUDED.risk_per_trade_pct,
        daily_loss_limit_pct = EXCLUDED.daily_loss_limit_pct,
        max_trades_per_day = EXCLUDED.max_trades_per_day,
        max_concurrent_positions = EXCLUDED.max_concurrent_positions,
        cooldown_after_loss_min = EXCLUDED.cooldown_after_loss_min,
        max_spread_pct = EXCLUDED.max_spread_pct,
        max_slippage_pct = EXCLUDED.max_slippage_pct,
        order_type = EXCLUDED.order_type,
        limit_tick_buffer = EXCLUDED.limit_tick_buffer,
        session_config = EXCLUDED.session_config,
        watchlist = EXCLUDED.watchlist,
        strategies = EXCLUDED.strategies,
        segment_config = EXCLUDED.segment_config,
        updated_at = now()
    `;
    this.cache.set(engine, next);
    return structuredClone(next);
  }

  async getAll(): Promise<Record<EngineId, EngineSettings>> {
    return {
      equity: await this.get('equity'),
      fno: await this.get('fno'),
      commodities: await this.get('commodities'),
    };
  }
}
