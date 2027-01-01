import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import {
  SystemClock, istHHMM, istDateKey, istMinutes, SESSION, rupeesToPaise, paiseToRupees, entrySession, type EntrySession,
  type EngineId, type Paise, type Candle, type Tick, type Side, type Signal, type SizingMode, type Mode, type Product, type PositionId, pctOf, computeIndianCharges,
} from '@tradeforger/core';
import { db, audit, closeDb, runMigrations, type JsonObject } from '@tradeforger/db';
import { CANDLE_CHAIN_LIMITS, TokenStore, UpstoxClient, UpstoxUsClient } from '@tradeforger/upstox';
import { type BrokerId } from '@tradeforger/broker';
import {
  fire, type KillLevel,
} from '@tradeforger/safety';
import { MarketFeed, PortfolioFeed } from '@tradeforger/feed';
import { CandleAggregator, isSessionTick } from '@tradeforger/data';
import { size as sizePosition } from '@tradeforger/risk';
import { PositionMachine, reconcile } from '@tradeforger/execution';
import {
  StrategyManager, type AutoTradingStrategyMode, IntradayProfile, SwingProfile, StockScanner, DEFAULT_UNIVERSE,
} from '@tradeforger/strategy';
import { AiReviewer, ClaudeVerifier, claudeEntryPayload, claudePlanPayload, CLAUDE_MODEL, type AiDecision, type ConsensusDecision, type ClaudeEntryInput, type ClaudeUsage } from '@tradeforger/ai';
import {
  DEFAULT_OPTION_PLAN, DEFAULT_STRIKE_PARAMS, fetchMasterRows, parseIntradayKeys, NSE_INTRADAY_URL, parseMaster, parseEquities, FnoDesk, reanchorOptionPlan, minUnderlyingStopPct,
  pickFnoAutoUnderlyings, daysToExpiry, optionTimeStopMinutes,
  type FnoPlan, type FnoPlanView, type DerivativeContract, type EquityInstrument, type FnoAutoPick, type FnoQuoteSample,
} from '@tradeforger/fno';
import { STRATEGY_CATALOG, getStrategy, pickUniverse, sectorOf, pickBlocker, changePct, turnoverCr, type UniversePickOptions, type ScanFilters, type QuoteLite, type OptionWalls } from '@tradeforger/strategy';
import { BACKTEST, BACKTEST_RESULTS } from './backtest-ranking.ts';
import { loadConfig, LIVE_CONFIRMATION, MAX_RISK_PCT, type EngineConfig } from './config.ts';
import { preflight } from './preflight.ts';
import { NseCalendar } from './nse-calendar.ts';
import { WARM_BUDGET_PCT, heavyBudgetPct, needsTodayBars, savedBarsGoodUntil, todayFetchComplete, warmQueue, warmRetryMs, withClosedBar } from './warmup.ts';
import { type PriorBars, loadPriorBars, loadTodayBars, savePriorBars, saveTodayBars } from './bar-cache.ts';
import { isOperatorExit, type ManagedPosition } from './trader.ts';
import { noMoneyReason, orderToGiveUp } from './money.ts';
import { WaitingOrders, isWaitingRetest } from './waiting.ts';
import { PositionStore, EngineStateStore } from './journal.ts';
import { planRecovery, type UpstoxView } from './recovery.ts';
import { StrategyRegistry } from './registry.ts';
import { TradeMemory, analyzeClosedTrade, type TradeLogEntry } from './memory.ts';
import {
  LiveAnalyzer, AutoConfigSchema, rankEligible, mergeCandles, segmentsForMode, modeForSegments, sideAllowed,
  staleInstruments, paperLiveRanking, RANK_NEUTRAL_TRADES, learnedTargetR, filterStudy, claudeStudy, claudeDecidesInLive, slotStudy, slotOf, effectiveEvidenceMultiplier, tradePriorityScore, compareEntries, chaseBlocker, decide, repriceToMarket, retestLevel, equityTickPaise, levelsOnTick, shouldRetestEntry, retestWaitMin, computeSectorBreadth, claudeRules, claudeStops, needsDoubleCheck, NORMAL_ENTRY_MIN,
  type AutoConfig, type ClosedBarCacheEntry, type ExcursionSample, type FilterStudyRow, type ClaudeStudyRow, type SlotStudyRow, type DecisionContext, type RankCategory, type StrategyRecord, type LiveAnalysis, type LiveSetup, type Target, type SectorBreadthReading, claudeReviewable,
} from './live.ts';
import { checkClaudePlan, planEntryBlocker, planLimits, planMarketBlocker, replannedSetup, liveReplansUsed, planAskDue, planAsked, planRefusals, setupKey, PLAN_RETRY_MS, type CheckedPlan, type PlanAsk, type PlanRefusal } from './claude-plan.ts';
import { MarketScanner, addTurnoverDay, finderEveryMs, finderTrouble, nextPicks, usualTurnover, FINDER_FROM, PREOPEN_MIN_TURNOVER_CR, USUAL_TURNOVER_FROM, type TurnoverDays } from './scan.ts';
import { ResearchLab } from './research.ts';
import {
  EngineUnit, EngineLimitsSchema, FnoEngineConfigSchema, entryOrderStatus,
  type AutoLogEntry, type ClaudeLogEntry, type PersistedEngineUnitSettings, type SharedRiskInputs, type SignalWithAi,
  type AiReviewLogEntry,
} from './engine-unit.ts';
import { TransportGuard } from './transport-guard.ts';
import { UsEngine } from './us/engine.ts';
import { nyDateKey } from './us/session.ts';
import { AlpacaUsData, YahooUsData, type UsMarketData } from './us/data.ts';
import { PgUsStore } from './us/store.ts';
import { loadUsMaster } from './us/universe.ts';
import { usRoute } from './us/routes.ts';
import { RefusedStore, gradeRefused, isReview, refusedReason, refusedStudy, uniqueRefusals, type RefusedEntry } from './refused.ts';
import { HistoryLog, type SetupRef, type SetupSeen, type TradeSeen } from './history.ts';
import { historyRoute, PgHistoryStore } from './history-store.ts';

const clock = SystemClock;
let cfg: EngineConfig;
try {
  cfg = loadConfig();
} catch (e) {
  console.error('[Config Error]', e instanceof Error ? e.message : e);
  process.exit(1);
}

const sql = db(cfg.DATABASE_URL);

const tokens = new TokenStore(clock, {
  ...(cfg.UPSTOX_ANALYTICS_TOKEN ? { analyticsToken: cfg.UPSTOX_ANALYTICS_TOKEN } : {}),
});

/** `exp` claim of a JWT in ms, or null when it cannot be read. */
function jwtExpiryMs(token: string): number | null {
  try {
    const exp = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString())?.exp;
    return typeof exp === 'number' ? exp * 1000 : null;
  } catch {
    return null;
  }
}

const PRIOR_BARS_PATH = existsSync('/app/data') ? '/app/data/prior-bars.json.gz' : resolve(process.cwd(), 'data/prior-bars.json.gz');
const TOKEN_FILE_PATH = existsSync('/app/data') ? '/app/data/trading_token.json' : resolve(process.cwd(), 'data/trading_token.json');

function loadPersistedTradingToken(): string | null {
  try {
    if (!existsSync(TOKEN_FILE_PATH)) return null;
    const raw = readFileSync(TOKEN_FILE_PATH, 'utf8');
    const data = JSON.parse(raw) as { token?: string };
    if (data.token) {
      const exp = jwtExpiryMs(data.token);
      if (exp !== null && exp > clock.ms()) return data.token;
    }
  } catch (e) {
    console.warn('[token] failed to read persisted token:', e);
  }
  return null;
}

function persistTradingToken(token: string): void {
  try {
    mkdirSync(dirname(TOKEN_FILE_PATH), { recursive: true });
    writeFileSync(TOKEN_FILE_PATH, JSON.stringify({ token, savedAt: clock.ms() }), { encoding: 'utf8', mode: 0o600 });
  } catch (e) {
    console.warn('[token] failed to persist token:', e);
  }
}

// Check configured token, fallback to persisted token file
if (cfg.UPSTOX_ACCESS_TOKEN) {
  const exp = jwtExpiryMs(cfg.UPSTOX_ACCESS_TOKEN);
  if (exp !== null && exp > clock.ms()) {
    tokens.setTrading(cfg.UPSTOX_ACCESS_TOKEN);
    persistTradingToken(cfg.UPSTOX_ACCESS_TOKEN);
  } else {
    console.warn('UPSTOX_ACCESS_TOKEN is expired or unreadable — checking persisted session...');
  }
}
if (!tokens.trading()) {
  const saved = loadPersistedTradingToken();
  if (saved) {
    tokens.setTrading(saved);
    console.log('✓ Restored active Upstox trading session from storage');
  }
}

const transport = new TransportGuard(clock);

let equity!: EngineUnit;
let fno!: EngineUnit;

const engineFor = (id: EngineId): EngineUnit => (id === 'fno' ? fno : equity);
const engineOfPosition = (p: ManagedPosition): EngineUnit => (p.segment === 'FO' ? fno : equity);
const allEngines = (): EngineUnit[] => (equity && fno ? [equity, fno] : []);
const anyLiveMode = (): Mode => (equity?.isLive() || fno?.isLive() ? 'LIVE' : 'PAPER');

const client = new UpstoxClient(tokens, {
  clock,
  onHalt: (e) => {
    console.error(`[HALT] ${e.kind}: ${e.message}`);
    if (equity) equity.manualHalt = true;
    if (fno) fno.manualHalt = true;
  },
  onRateLimit: (_err, delayMs) => {
    transport.onRateLimit(delayMs);
  },
});

const strategyManager = new StrategyManager({
  clock,
  mode: cfg.TF_AUTO_TRADING_MODE,
  intradayProfile: new IntradayProfile(),
  swingProfile: new SwingProfile(),
});
const stockScanner = new StockScanner();

const aiReviewer = new AiReviewer({
  clock,
  geminiConfig: cfg.GEMINI_API_KEY
    ? { apiKey: cfg.GEMINI_API_KEY, model: cfg.GEMINI_MODEL, baseUrl: cfg.GEMINI_BASE_URL, timeoutMs: 4000 }
    : null,
  grokConfig: cfg.GROK_ENABLED && cfg.XAI_API_KEY
    ? { apiKey: cfg.XAI_API_KEY, model: cfg.GROK_MODEL, baseUrl: cfg.GROK_BASE_URL, timeoutMs: 3000 }
    : null,
  groqConfig: cfg.GROQ_API_KEY
    ? { apiKey: cfg.GROQ_API_KEY, model: cfg.GROQ_MODEL, baseUrl: cfg.GROQ_BASE_URL, timeoutMs: 1500 }
    : null,
});

/** Claude Haiku 5.5 equity entry verification; idle until the equity engine's `claudeMode` enables it. */
const claudeVerifier = new ClaudeVerifier(
  cfg.ANTHROPIC_API_KEY
    ? { apiKey: cfg.ANTHROPIC_API_KEY, effort: cfg.CLAUDE_EFFORT, thinking: cfg.CLAUDE_THINKING, timeoutMs: cfg.CLAUDE_TIMEOUT_MS, maxCallsPerDay: cfg.CLAUDE_MAX_CALLS_PER_DAY }
    : null,
  { clock },
);

const activeAiEngines = [
  '3 Quantitative Models (Geometry, Pattern, ML Expectancy)',
  cfg.GEMINI_API_KEY ? `Google Gemini (${cfg.GEMINI_MODEL})` : null,
  cfg.GROK_ENABLED && cfg.XAI_API_KEY ? `xAI Grok (${cfg.GROK_MODEL})` : null,
  cfg.GROQ_API_KEY ? `Groq Cloud (${cfg.GROQ_MODEL})` : null,
  cfg.ANTHROPIC_API_KEY ? `Claude (${CLAUDE_MODEL}, equity entry verification)` : null,
].filter(Boolean);
console.log(`✓ AI Consensus Engine active: ${activeAiEngines.join(' + ')}`);

// ─────────────────────────────── US stocks engine ───────────────────────────────

/** Separate, self-contained engine for Upstox US stocks (docs/US-ENGINE-PLAN.md). OFF = no timers, no calls. */
const usStore = new PgUsStore(sql);
const usData: UsMarketData = (() => {
  if (cfg.TF_US_DATA === 'alpaca') {
    if (cfg.ALPACA_KEY_ID && cfg.ALPACA_SECRET_KEY) return new AlpacaUsData(cfg.ALPACA_KEY_ID, cfg.ALPACA_SECRET_KEY);
    console.warn('[us] TF_US_DATA=alpaca without ALPACA_KEY_ID / ALPACA_SECRET_KEY — using Yahoo');
  }
  return new YahooUsData();
})();
/** Permanent record of every stock, setup, decision and trade, for study; it only listens (`history.ts`). */
const history = new HistoryLog({
  clock,
  store: new PgHistoryStore(sql),
  dayOf: (engine) => (engine === 'us' ? nyDateKey(clock.ms()) : istDateKey(clock.now())),
});
const usEngine = new UsEngine({
  clock,
  history,
  data: usData,
  store: usStore,
  api: new UpstoxUsClient(client.http, clock),
  loadMaster: () => loadUsMaster(),
  powerOnByDefault: cfg.TF_US_ENABLED,
});

// ─────────────────────────────── shared runtime state ───────────────────────────────

/** Whether this process may arm Upstox LIVE brokers at boot preflight. */
const wantsLiveBroker = cfg.TF_MODE === 'LIVE' || cfg.TF_MODE === 'LIVE_ARMED';

/** Shared infrastructure state (market ticks, equity focus symbol). All trading state lives inside `equity` and `fno` EngineUnits. */
const shared = {
  /** The single stock the Equity tab is analysing in real time. */
  focus: null as { instrumentKey: string; symbol: string } | null,
  /** Resolved instrument for Equity SINGLE_STOCK scope; analysed whatever the focus is. */
  singleTarget: null as { instrumentKey: string; symbol: string } | null,
  startedAt: clock.ms(),
  ticks: 0,
  lastTickMs: null as number | null,
};

// Core universe of liquid NSE equities
export interface WatchlistStock {
  instrumentKey: string;
  symbol: string;
  name: string;
  ltp: number;
  changePct: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  lastUpdated: number;
}


const watchlist = new Map<string, WatchlistStock>();
const addWatch = (s: { instrumentKey: string; symbol: string; name: string }): void => {
  if (watchlist.has(s.instrumentKey)) return;
  watchlist.set(s.instrumentKey, {
    ...s, ltp: 0, changePct: 0, open: 0, high: 0, low: 0, close: 0, volume: 0, lastUpdated: clock.ms(),
  });
};
for (const s of DEFAULT_UNIVERSE) addWatch(s);

/**
 * Stocks added to the live watchlist from scan results, on top of the default
 * universe. Everything on the watchlist is streamed, analysed every cycle and
 * eligible for autonomous entries — "all scanned" means exactly this set.
 */
const watchlistExtra = new Map<string, { instrumentKey: string; symbol: string; name: string }>();
/** Feed and REST budget: each stock costs a stream slot and three candle calls. */
const MAX_WATCHLIST_EXTRA = 40;

/**
 * Stocks the engine picked itself from the whole market (`refreshAutoUniverse`),
 * on top of the default universe and the stocks added by hand. Replaced on
 * every refresh; analysed and traded exactly like the rest of the watchlist.
 */
const autoPicks = new Map<string, { instrumentKey: string; symbol: string; name: string }>();
const autoUniverse = { refreshedAt: null as number | null, attemptedAt: 0, scanned: 0, error: null as string | null, busy: false };
/** A failed search is tried again this soon. */
const AUTO_UNIVERSE_RETRY_MS = 60_000;
/** A stock past this day move that is not on the list has its reason written to the history. */
const BIG_MOVE_PCT = 5;
/** Day move / range a pick may have; NSE circuits (and `executionBlocker`'s circuit room) cap the rest. */
const UNIVERSE_MAX_MOVE_PCT = 20;

/** Last traded price and last tick timestamp per instrument across WS and REST polling. */
const lastLtp = new Map<string, number>();
const lastTickByKey = new Map<string, number>();
const ltpOf = (key: string): number | null => lastLtp.get(key) ?? null;

const aggregator5m = new CandleAggregator(5);
const intradayCandlesCache = new Map<string, Candle[]>();
/** Prior sessions' 5-min bars: indicator warmup for the morning, never traded on. */
const historyCache = new Map<string, Candle[]>();
const dailyCandlesCache = new Map<string, Candle[]>();

const fnoDesk = new FnoDesk({
  client,
  clock,
  ltpOf,
  settings: {
    symbols: cfg.TF_FNO_UNDERLYINGS,
    instrument: cfg.TF_FNO_INSTRUMENT,
    minDte: cfg.TF_FNO_MIN_DTE,
    refreshMs: cfg.TF_FNO_CHAIN_REFRESH_SEC * 1000,
    plan: {
      ...DEFAULT_OPTION_PLAN,
      trail: false, // Avoid noisy tick-0 exchange trailing on options; use staged/time exits instead.
      maxPremiumLossPct: cfg.TF_FNO_MAX_PREMIUM_LOSS_PCT,
      maxIv: cfg.TF_FNO_MAX_IV,
      strike: {
        ...DEFAULT_STRIKE_PARAMS,
        targetDelta: cfg.TF_FNO_TARGET_DELTA,
        maxSpreadPct: cfg.TF_FNO_MAX_SPREAD_PCT,
      },
    },
  },
});

const positionStore = new PositionStore(sql, (p) => {
  const eng = engineOfPosition(p);
  return {
    mode: p.broker === 'UPSTOX' ? 'LIVE' : 'PAPER',
    sizingMode: eng?.sizing.mode ?? (cfg.TF_SIZING_MODE as SizingMode),
  };
});
const settingsStore = new EngineStateStore(sql);

/**
 * States that precede an order. If the journal cannot record one, the order is
 * not sent — an order the engine could not recover after a crash must not exist.
 * Every other transition records a fact (a fill, an exit) or reduces risk; a
 * journal failure there must never stop it, so it is queued and retried.
 */
const JOURNAL_REQUIRED = new Set(['AI_REVIEWED', 'RISK_APPROVED', 'ENTRY_SENT']);
const journalBacklog = new Set<string>();

const positionMachine = new PositionMachine(async (p, from, to) => {
  const mp = p as ManagedPosition;
  try {
    await positionStore.save(mp, to);
    journalBacklog.delete(p.id);
  } catch (e) {
    if (JOURNAL_REQUIRED.has(to)) throw e;
    journalBacklog.add(p.id);
    console.error(`[journal] ${p.symbol} ${from}→${to} not persisted (will retry):`, e instanceof Error ? e.message : e);
  }
  await audit(sql, {
    kind: 'STATE_TRANSITION',
    actor: 'engine',
    mode: mp.broker === 'UPSTOX' ? 'LIVE' : 'PAPER',
    positionId: p.id,
    payload: { engine: mp.segment === 'FO' ? 'fno' : 'equity', symbol: p.symbol, from, to, qty: p.quantity, filled: p.filledQuantity },
  });
  history.trade({ ...historyTrade(mp), state: to });
});

/** A position as the history knows it. For F&O the setup is the underlying's, the levels are the option's. */
function historyTrade(p: ManagedPosition): Omit<TradeSeen, 'state'> {
  return {
    engine: p.segment === 'FO' ? 'fno' : 'equity', ledger: p.broker === 'UPSTOX' ? 'LIVE' : 'PAPER',
    symbol: p.underlyingSymbol ?? p.symbol, instrumentKey: p.instrumentKey, side: p.side, strategyId: p.strategyId ?? 'manual', style: p.style,
    positionId: p.id, signalId: p.signalId, quantity: p.quantity, filled: p.filledQuantity,
    entry: paiseToRupees(p.avgEntry ?? p.entry), stop: paiseToRupees(p.stopLoss), target: paiseToRupees(p.target),
    data: {
      ...(p.contract ? { contract: p.contract.tradingSymbol } : {}),
      ...(p.paperSkipped?.length ? { tags: [...p.paperSkipped] } : {}),
      ...(p.virtualStopPaise ? { stopNow: paiseToRupees(p.virtualStopPaise) } : {}),
      ...(p.exitWanted ? { exitWanted: p.exitWanted } : {}),
      ...(p.cancelNote ? { cancelledWhy: p.cancelNote } : {}),
      ...(p.exitReason ? { exitReason: p.exitReason } : {}),
      ...(p.exitPrice !== null ? { exit: paiseToRupees(p.exitPrice) } : {}),
      ...(p.realisedPnl !== null ? { pnl: paiseToRupees(p.realisedPnl) } : {}),
    },
  };
}

function findPosition(id: string): { engine: EngineUnit; position: ManagedPosition } | null {
  for (const eng of allEngines()) {
    const p = eng.trader.positions.get(id);
    if (p) return { engine: eng, position: p };
  }
  return null;
}

function allLivePositions(): ManagedPosition[] {
  return [...(equity?.trader.live() ?? []), ...(fno?.trader.live() ?? [])];
}

function allTrackedPositions(): ManagedPosition[] {
  return [...(equity?.trader.positions.values() ?? []), ...(fno?.trader.positions.values() ?? [])];
}

async function flushJournal(): Promise<void> {
  for (const id of [...journalBacklog]) {
    const hit = findPosition(id);
    if (!hit) { journalBacklog.delete(id); continue; }
    try {
      await positionStore.save(hit.position, hit.position.state);
      journalBacklog.delete(id);
    } catch {
      return; // database still down; next tick retries
    }
  }
}

/**
 * Best/worst excursion and the staged trail's stop, saved as they change. On
 * 30 Nov PINELABS ran to +1.08R (breakeven armed), two deploys reloaded its
 * entry snapshot with MFE 0, and it went on to a full −1R stop.
 */
const savedExcursion = new Map<PositionId, string>();

async function persistExcursions(): Promise<void> {
  const managing = allLivePositions().filter((p) => p.state === 'MANAGING');
  const ids = new Set(managing.map((p) => p.id));
  for (const id of savedExcursion.keys()) if (!ids.has(id)) savedExcursion.delete(id);
  for (const p of managing) {
    const sig = `${p.mfePaise}|${p.maePaise}|${p.virtualStopPaise ?? ''}`;
    if (savedExcursion.get(p.id) === sig) continue;
    try {
      await positionStore.saveExcursion(p);
      savedExcursion.set(p.id, sig);
    } catch {
      return; // database down; the next pass retries
    }
  }
}

/** Legacy monolithic settings shape (auto-migrated to settings:equity + settings:fno on first boot). */
interface LegacyPersistedSettings {
  auto?: Omit<AutoConfig, 'enabled'>;
  strategyMode?: AutoTradingStrategyMode;
  sizing?: { mode: SizingMode; budget: number; fixedQty: number; riskPct: number };
  watchlistExtra?: Array<{ instrumentKey: string; symbol: string; name: string }>;
  fnoEnabled?: boolean;
}

function persistSettings(engineId?: EngineId): void {
  const targetsToSave: EngineUnit[] = engineId ? [engineFor(engineId)] : allEngines();
  for (const eng of targetsToSave) {
    const payload = eng.id === 'equity'
      ? eng.toPersisted({ watchlistExtra: [...watchlistExtra.values()] })
      : eng.toPersisted();
    void settingsStore
      .set(`settings:${eng.id}`, payload)
      .catch((e) => console.error(`[settings:${eng.id}] not persisted:`, e instanceof Error ? e.message : e));
  }
}

/** The AI review logs behind the dashboard panels, saved so a restart does not blank the day. */
const reviewLogKey = (id: EngineId): string => `reviews:${id}`;
const savedReviewLogs = new Map<EngineId, string>();

/** Bring each placed entry's order status up to date; kept as it was once the position is gone. */
function syncClaudeOrders(eng: EngineUnit): void {
  const placed = eng.claudeLog.filter((e) => e.positionId && (!e.order || e.order.status === 'WAITING'));
  if (placed.length === 0) return;
  for (const e of placed) {
    const p = eng.trader.positions.get(e.positionId!);
    if (p) e.order = entryOrderStatus(p);
  }
}

function persistReviewLogs(): void {
  for (const eng of allEngines()) {
    syncClaudeOrders(eng);
    const value = {
      claudeLog: eng.claudeLog, aiReviewLog: eng.aiReviewLog,
      ...(eng.id === 'equity' ? { claudeUsage: claudeVerifier.usage() } : {}),
    };
    const json = JSON.stringify(value);
    if (json === (savedReviewLogs.get(eng.id) ?? '{"claudeLog":[],"aiReviewLog":[]}')) continue;
    savedReviewLogs.set(eng.id, json);
    void settingsStore.set(reviewLogKey(eng.id), value).catch((e) => {
      savedReviewLogs.delete(eng.id);
      console.warn(`[reviews:${eng.id}] not saved:`, e instanceof Error ? e.message : e);
    });
  }
}

async function restoreReviewLogs(): Promise<void> {
  const today = istDateKey(clock.now());
  for (const eng of allEngines()) {
    try {
      const saved = await settingsStore.get<{ claudeLog?: ClaudeLogEntry[]; aiReviewLog?: AiReviewLogEntry[]; claudeUsage?: ClaudeUsage }>(reviewLogKey(eng.id));
      const todays = <T extends { at: number }>(rows: T[] | undefined): T[] => (rows ?? []).filter((r) => istDateKey(new Date(r.at)) === today);
      eng.claudeLog.push(...todays(saved?.claudeLog).map((e) => (e.outcome === null
        ? { ...e, outcome: 'REJECTED' as const, detail: 'the engine restarted during this check' } : e)));
      eng.aiReviewLog.push(...todays(saved?.aiReviewLog));
      if (eng.id === 'equity') claudeVerifier.restoreUsage(saved?.claudeUsage);
    } catch (e) {
      console.warn(`[reviews:${eng.id}] not loaded:`, e instanceof Error ? e.message : e);
    }
  }
}

// ─────────────────────────────── account capital ───────────────────────────────

/**
 * The Upstox account's real money. Each engine's maxDeployed is its own ceiling,
 * capped by the shared Upstox account balance when LIVE.
 */
const account = {
  capitalPaise: null as Paise | null, availablePaise: null as Paise | null, usedPaise: null as Paise | null,
  at: 0, error: null as string | null,
};

async function refreshAccount(): Promise<void> {
  if (tokens.trading() === null) return;
  const r = await client.fundsSummary();
  if (!r.ok) {
    account.error = r.error.message;
    return;
  }
  account.capitalPaise = rupeesToPaise(r.value.capital);
  account.availablePaise = rupeesToPaise(r.value.available);
  account.usedPaise = rupeesToPaise(r.value.used);
  account.at = clock.ms();
  account.error = null;
}

const UNBOUNDED_PAISE = 1_000_000_000_000 as Paise; // ₹1000 Cr — removes capital/spend ceilings in PAPER

/**
 * Shrink a LIVE order to what the account can margin right now, or refuse it.
 * Upstox cancels an order the funds cannot cover — and a run of those trips
 * the reject-rate breaker — so the check happens here, before placement.
 */
async function fitToFunds(
  broker: BrokerId,
  o: { instrumentKey: string; quantity: number; lotSize: number; side: Side; product: Product; price: number },
): Promise<{ ok: true; quantity: number } | { ok: false; reason: string }> {
  if (broker !== 'UPSTOX') return { ok: true, quantity: o.quantity };
  await refreshAccount();
  if (account.availablePaise === null) return { ok: false, reason: `account funds unavailable${account.error ? `: ${account.error}` : ''}` };
  const m = await client.margin([{
    instrument_key: o.instrumentKey, quantity: o.quantity, product: o.product, transaction_type: o.side, price: o.price,
  }]);
  if (!m.ok || !(m.value.finalMargin > 0)) return { ok: false, reason: `margin check failed${m.ok ? '' : `: ${m.error.message}`}` };
  const available = paiseToRupees(account.availablePaise);
  if (m.value.finalMargin <= available) return { ok: true, quantity: o.quantity };
  // Keep 5% back: margin moves with price between this check and the fill.
  const perUnit = m.value.finalMargin / o.quantity;
  const fits = Math.floor((available * 0.95) / perUnit / o.lotSize) * o.lotSize;
  return fits >= o.lotSize
    ? { ok: true, quantity: fits }
    : { ok: false, reason: `insufficient funds: ₹${m.value.finalMargin.toFixed(2)} margin for ${o.quantity}, ₹${available.toFixed(2)} available` };
}

// ─────────────────────────────── risk & reconciliation ───────────────────────────────

const reconcileDivergence: Record<EngineId, boolean> = { equity: false, fno: false };
/** The broker holds a different quantity than the engine: LIVE exits wait for the session-end square-off. */
const quantityMismatch: Record<EngineId, boolean> = { equity: false, fno: false };
/** What the previous pass found: only a mismatch seen twice counts, since a fill reaches us seconds after the broker. */
const lastDivergence: Record<EngineId, ReadonlySet<string>> = { equity: new Set(), fno: new Set() };
const clearDivergence = (id: EngineId): void => {
  reconcileDivergence[id] = false;
  quantityMismatch[id] = false;
  lastDivergence[id] = new Set();
};

const nse = new NseCalendar(clock, async () => {
  const r = await client.marketHolidays();
  if (!r.ok) console.warn('[calendar] NSE holidays not read:', r.error.message);
  return r.ok ? r.value : null;
});

function sharedRiskInputs(engine: EngineUnit): SharedRiskInputs {
  return {
    ltpOf,
    lastTickMs: shared.lastTickMs,
    brokerDivergence: reconcileDivergence[engine.id],
    accountCapitalPaise: account.capitalPaise,
    accountUsedPaise: account.usedPaise,
    accountAvailablePaise: account.availablePaise,
    marketClosed: nse.closedReason(),
  };
}

/** Periodically reconcile each engine's LIVE positions independently against Upstox positions + live GTT brackets. */
async function reconcileLivePositions(): Promise<void> {
  if (!tokens.trading()) return;
  const eqOpen = equity.trader.live('UPSTOX').filter((p) => p.state === 'MANAGING');
  const fnoOpen = fno.trader.live('UPSTOX').filter((p) => p.state === 'MANAGING');
  if (eqOpen.length === 0 && fnoOpen.length === 0) {
    clearDivergence('equity');
    clearDivergence('fno');
    return;
  }
  const [posRes, gttRes] = await Promise.all([client.positions(), client.getGtt()]);
  if (!posRes.ok || !gttRes.ok) return;
  const allBrokerPositions = posRes.value
    .filter((p) => p.quantity !== 0)
    .map((p) => ({ instrumentKey: p.instrument_token, quantity: p.quantity, averagePrice: p.average_price ?? 0 }));
  const liveGttIds = new Set(
    gttRes.value
      .filter((g) => g.rules?.some((r) => !['COMPLETED', 'CANCELLED', 'FAILED', 'REJECTED'].includes((r.status ?? '').toUpperCase())))
      .map((g) => g.gtt_order_id),
  );

  for (const [engId, openList, prefix] of [
    ['equity', eqOpen, 'NSE_EQ|'] as const,
    ['fno', fnoOpen, 'NSE_FO|'] as const,
  ]) {
    // Closed, or on its way out, while the broker was answering: nothing to compare.
    const open = openList.filter((p) => p.state === 'MANAGING' && !p.exitWanted && !p.bracketCancelled);
    if (open.length === 0) {
      clearDivergence(engId);
      continue;
    }
    const segBrokerPositions = allBrokerPositions.filter((p) => p.instrumentKey.startsWith(prefix));
    const diffs = reconcile(open, segBrokerPositions, liveGttIds);
    // Ignore UNKNOWN_AT_ENGINE when the user manually holds an unrelated position in their Upstox account,
    // unless an engine-tracked position disagrees or lost its bracket.
    const seen = diffs.filter((d) => d.kind !== 'UNKNOWN_AT_ENGINE');
    const critical = seen.filter((d) => lastDivergence[engId].has(`${d.kind}|${d.detail}`));
    lastDivergence[engId] = new Set(seen.map((d) => `${d.kind}|${d.detail}`));
    quantityMismatch[engId] = critical.some((d) => d.kind !== 'ORPHANED_BRACKET');
    for (const d of critical) {
      if (d.kind !== 'ORPHANED_BRACKET') continue;
      const p = open.find((o) => o.gttOrderId === d.gttOrderId);
      if (p) p.bracketLost = true;
    }
    if (critical.length > 0) {
      reconcileDivergence[engId] = true;
      console.error(`[reconcile:${engId}] LIVE divergence detected:`, critical.map((d) => `${d.kind}: ${d.detail}`).join(' | '));
    } else {
      reconcileDivergence[engId] = false;
    }
  }
}

// ─────────────────────────────── market feed ───────────────────────────────

const feed = new MarketFeed(async () => {
  const r = await client.marketFeedUrl();
  // The kind prefix (TOKEN_INVALID, RATE_LIMITED…) lets the feed tell a refusal from a blip.
  if (!r.ok) throw new Error(`${r.error.kind}: ${r.error.message}`);
  return r.value;
}, clock);

function applyTick(t: Tick): void {
  const nowMs = clock.ms();
  shared.ticks++;
  shared.lastTickMs = nowMs;
  feed.recordTick(nowMs);
  lastLtp.set(t.instrumentKey, t.ltp);
  lastTickByKey.set(t.instrumentKey, nowMs);
  // Fan ticks to BOTH engines simultaneously: paper positions keep settling
  // while an engine is in LIVE (or running Shadow PAPER), and every open
  // position records tick-level MFE/MAE excursions independently.
  for (const eng of allEngines()) {
    eng.paperBroker.onTick(t);
    eng.trader.onTick(t.instrumentKey, rupeesToPaise(t.ltp));
  }

  const inSession = isSessionTick(t.ts, nowMs);
  const stock = watchlist.get(t.instrumentKey);
  if (stock) {
    stock.ltp = t.ltp;
    stock.volume = t.volume ?? stock.volume;
    // Not from pre-open quotes: until about 09:08 they show yesterday's close, which would widen today's range.
    if (inSession) {
      if (stock.open === 0) stock.open = t.ltp;
      if (stock.high === 0 || t.ltp > stock.high) stock.high = t.ltp;
      if (stock.low === 0 || t.ltp < stock.low) stock.low = t.ltp;
    }
    if (t.close && t.close > 0) {
      stock.close = t.close;
      stock.changePct = ((t.ltp - t.close) / t.close) * 100;
    } else if (stock.close > 0) {
      stock.changePct = ((t.ltp - stock.close) / stock.close) * 100;
    }
    stock.lastUpdated = clock.ms();
  }

  // Pre-open and post-close quotes still update prices above, but never build session candles.
  const closed = inSession ? aggregator5m.push(t) : null;
  if (closed) {
    const arr = withClosedBar(intradayCandlesCache.get(t.instrumentKey) ?? [], closed);
    if (arr.length > 120) arr.shift();
    intradayCandlesCache.set(t.instrumentKey, arr);
    // Bars missing in between (stock dropped and picked again, feed down): fetch the day again before trading it.
    if (t.ts - closed.ts >= 2 * 5 * 60_000) intradayFetchedDay.delete(t.instrumentKey);

    // Entries are decided by the 2-second concurrent liveCycle, not here.
  }
}

feed.on('tick', applyTick);

/**
 * Market-data WebSocket window (08:55–15:40 IST on trading days). Keeping the market WS
 * closed overnight avoids Upstox's 00:00–05:30 IST feeder-gateway maintenance restarts
 * (1006/502) that leak both account WS slots and trigger all-day HTTP 403 refusals.
 */
function isMarketFeedWindow(now: Date): boolean {
  if (nse.closedReason(now)) return false;
  const mins = istMinutes(now);
  return mins >= SESSION.OPEN - 20 && mins <= SESSION.CLOSE + 10;
}

/** Why the market-data WebSocket is not delivering, for the dashboard. Null while connected. */
let feedIssue: string | null = null;
feed.on('error', (e) => {
  transport.onWsCloseOrError(e.message);
  if (/\b403\b/.test(e.message)) {
    // Upstox answers 403 with an empty body when the account's WebSocket slots
    // are taken; enter HTTP_POLLING immediately instead of staying stuck on WS_CONNECTING.
    const retryMin = Math.max(1, Math.round(feed.refusalWaitMs() / 60_000));
    transport.enterFallback(`Upstox refused WS (HTTP 403) — polling HTTP (retry in ${retryMin}m)`);
    if (!feedIssue?.startsWith('Upstox refused')) {
      console.error('[feed] Upstox refused the market-data WebSocket (HTTP 403, empty body). Upstox allows 2 WebSocket '
        + 'connections per account across every app and device; another session using this account or API key holds '
        + 'them, or Upstox is refusing this key — check other running engines/scripts, then ask Upstox support. '
        + `Prices fall back to REST polling meanwhile; the next WebSocket attempt is in ${retryMin} min (backoff 5 → 10 → 15 min).`);
    }
    feedIssue = `Upstox refused the WebSocket (HTTP 403) — another session on this Upstox account holds both connection slots, or Upstox is refusing this API key. Next attempt in ${retryMin} min.`;
    return;
  }
  feedIssue = e.message;
  console.error('[feed]', e.message);
});
/** Where prices are actually coming from right now. */
const priceSource = (): 'WEBSOCKET' | 'REST_POLL' | 'NONE' =>
  !transport.isForcedHttp && feed.isConnected ? 'WEBSOCKET'
    : shared.lastTickMs !== null && clock.ms() - shared.lastTickMs < 10_000 ? 'REST_POLL' : 'NONE';
feed.on('open', () => {
  feedIssue = null;
  transport.onWsOpen();
  const keys = [...new Set([
    MARKET_KEY, ...watchlist.keys(), ...fnoDesk.feedKeys(), ...allLivePositions().map((p) => p.instrumentKey),
    ...(shared.focus ? [shared.focus.instrumentKey] : []),
    ...(shared.singleTarget ? [shared.singleTarget.instrumentKey] : []),
  ])];
  const { accepted, rejected } = feed.subscribe(keys, 'full');
  console.log(`[feed] connected — subscribed ${accepted.length} instruments, rejected ${rejected.length}`);
});
let lastFeedCloseLog = 0;
feed.on('close', (c, r) => {
  transport.onWsCloseOrError(`close ${c} ${r}`);
  const now = clock.ms();
  if (feedIssue && now - lastFeedCloseLog < 30_000) return;
  lastFeedCloseLog = now;
  console.warn(`[feed] closed ${c} ${r}`);
});

// The second (and last) WebSocket the standard tier allows. Shared across Equity & F&O LIVE brokers.
const portfolioFeed = new PortfolioFeed(async () => {
  const r = await client.portfolioFeedUrl();
  if (!r.ok) throw new Error(`${r.error.kind}: ${r.error.message}`);
  return r.value;
}, clock);
const syncAllUpstoxBrokers = (): void => {
  for (const eng of allEngines()) void eng.upstoxBroker?.sync();
};
portfolioFeed.on('order', syncAllUpstoxBrokers);
portfolioFeed.on('gtt', syncAllUpstoxBrokers);
portfolioFeed.on('position', syncAllUpstoxBrokers);
portfolioFeed.on('error', (e: Error) => console.error('[portfolio feed]', e.message));
let portfolioFeedStarted = false;

async function startPortfolioFeed(): Promise<void> {
  const hasUpstox = allEngines().some((e) => e.upstoxBroker !== null);
  if (portfolioFeedStarted || !hasUpstox || tokens.trading() === null) return;
  portfolioFeedStarted = true;
  try {
    await portfolioFeed.connect();
  } catch (e) {
    portfolioFeedStarted = false;
    console.error('[portfolio feed] connect failed', e instanceof Error ? e.message : e);
  }
}

/** Real quote for an instrument the feed has not ticked yet (a freshly chosen option). */
async function primePrice(instrumentKey: string): Promise<number | null> {
  const r = await client.ltp([instrumentKey]);
  if (!r.ok) return null;
  const q = Object.values(r.value).find((x) => x.instrument_token === instrumentKey) ?? Object.values(r.value)[0];
  if (!q || !(q.last_price > 0)) return null;
  lastLtp.set(instrumentKey, q.last_price);
  const tick: Tick = { instrumentKey, ltp: q.last_price, ts: clock.ms() };
  for (const eng of allEngines()) eng.paperBroker.onTick(tick);
  return q.last_price;
}

/** Give the paper broker an F&O contract's best bid and ask before it fills; null when Upstox sent none. */
async function primeBook(engine: EngineUnit, instrumentKey: string): Promise<{ bid: number; ask: number } | null> {
  const r = await client.quotes([instrumentKey]);
  const q = r.ok ? r.value.find((x) => x.instrument_token === instrumentKey) : undefined;
  const bid = q?.depth?.buy?.[0]?.price ?? 0;
  const ask = q?.depth?.sell?.[0]?.price ?? 0;
  if (!q || !(q.last_price > 0) || !(bid > 0) || ask < bid) return null;
  engine.paperBroker.onTick({ instrumentKey, ltp: q.last_price, bid, ask, ts: clock.ms() });
  return { bid, ask };
}

const noteExit = (engine: EngineUnit, p: ManagedPosition): void => {
  if (p.closedAt !== null) {
    const loss = p.realisedPnl !== null && p.realisedPnl < 0 && !isOperatorExit(p.exitReason);
    engine.recordExitTime(p.broker, p.underlyingSymbol ?? p.symbol, p.closedAt, loss);
    const entry = p.avgEntry ?? p.entry;
    const risk = Math.abs(p.entry - p.stopLoss) * p.filledQuantity;
    engine.recordClosedTrade(p.broker, p.underlyingSymbol ?? p.symbol, p.id, {
      at: p.closedAt, side: p.side, entry: paiseToRupees(entry), exit: p.exitPrice === null ? null : paiseToRupees(p.exitPrice),
      resultR: p.realisedPnl !== null && risk > 0 ? p.realisedPnl / risk : null,
    });
  }
};

function onPositionClosed(engineId: EngineId, p: ManagedPosition): void {
  const eng = engineFor(engineId);
  noteExit(eng, p);
  // The strategy's record must include this trade before its next entry is judged.
  // Filed under the broker that held it, not the dashboard's mode at exit: a
  // paper (or shadow paper) position closed while LIVE is armed is still a paper trade.
  const closedMode = p.broker === 'UPSTOX' ? 'LIVE' : 'PAPER';
  void memory.record(p, closedMode).then((analysis) => {
    if (analysis) {
      history.result(historyTrade(p), `${analysis.verdict}: ${analysis.diagnosis}`, JSON.parse(JSON.stringify(analysis)) as JsonObject);
      console.log(
        `[trade-analysis:${engineId}] ${p.symbol} ${p.strategyId ?? 'manual'} (${closedMode}) ${analysis.verdict} [${analysis.findings.join(',')}] — ${analysis.diagnosis}`,
      );
    }
    return refreshStrategyRecords();
  }).catch(() => undefined);
  void audit(sql, {
    kind: 'POSITION_CLOSED',
    actor: 'engine',
    mode: closedMode,
    positionId: p.id,
    payload: {
      engine: engineId,
      symbol: p.contract?.tradingSymbol ?? p.symbol,
      segment: p.segment,
      reason: p.exitReason,
      exit: p.exitPrice !== null ? paiseToRupees(p.exitPrice) : null,
      pnl: p.realisedPnl !== null ? paiseToRupees(p.realisedPnl) : null,
    },
  });
  // Option contracts are subscribed per trade; release the instrument budget only if NO broker holds it.
  if (p.segment === 'FO' && !fnoDesk.feedKeys().includes(p.instrumentKey) && !fno.trader.holdsAny(p.instrumentKey)) {
    feed.unsubscribe([p.instrumentKey]);
  }
}

// ─────────────────────────────── equity path ───────────────────────────────

async function recordSignal(engine: EngineUnit, signal: Signal, ai: AiDecision, mode: Mode): Promise<void> {
  engine.recordRecentSignal({
    id: signal.id, instrumentKey: signal.instrumentKey, symbol: signal.symbol,
    style: signal.style === 'SWING' ? 'SWING' : 'INTRADAY', side: signal.side,
    entry: signal.entry, stopLoss: signal.stopLoss, target: signal.target,
    confidence: signal.confidence, reasons: signal.reasons, ai, generatedAt: signal.generatedAt,
  });
  await audit(sql, {
    kind: 'SIGNAL_GENERATED',
    actor: 'engine',
    mode,
    signalId: signal.id,
    payload: {
      engine: engine.id,
      symbol: signal.symbol, style: signal.style, side: signal.side,
      entry: paiseToRupees(signal.entry), stopLoss: paiseToRupees(signal.stopLoss),
      target: paiseToRupees(signal.target), aiVerdict: ai.verdict, aiConfidence: ai.confidence,
      riskFlags: [...ai.riskFlags], rationale: ai.rationale,
    },
  });
}

interface EntryMeta {
  readonly strategyId: string;
  readonly strategyVersion?: string | undefined;
  readonly quality: number;
  readonly paperSkipped?: readonly string[] | undefined;
  readonly aiMeta?: ManagedPosition['aiMeta'];
  /** Claude's plan decides how to enter: now, or resting at `signal.entry` until `expiresAt`. */
  readonly plan?: { readonly kind: 'NOW' | 'PULLBACK'; readonly expiresAt: number } | undefined;
}
type EntryResult = { ok: true; detail?: string; positionId?: string } | { ok: false; reason: string };

/** Round-trip slippage the cost-vs-risk check adds to charges, % of entry (market-lab: 0.02% a side). */
const COST_CHECK_SLIPPAGE_PCT = 0.04;

/**
 * Cash-segment entry for a confirmed setup: sizing, the AI size multiplier,
 * a last breaker check, then the Equity EngineUnit's Trader. Intraday uses product I, swing D.
 */
async function enterEquity(
  engine: EngineUnit,
  broker: BrokerId,
  signal: Signal,
  product: Product,
  sizeMultiplier: number,
  meta: EntryMeta,
): Promise<EntryResult> {
  const key = signal.instrumentKey;
  const auto = engine.auto;
  // Last line behind decide(): a delivery SELL would sell demat holdings, and
  // the direction filter is the user's, whatever path reached here.
  if (signal.side === 'SELL' && product === 'D') return { ok: false, reason: 'swing SELL refused — it would sell delivery holdings' };
  if (!sideAllowed(signal.side, auto.tradeSide)) return { ok: false, reason: `direction filter is ${auto.tradeSide} — ${signal.side} refused` };
  if (engine.trader.holds(key, broker)) return { ok: false, reason: 'already holding' };
  if (!engine.verdict(sharedRiskInputs(engine), broker).allowEntries) return { ok: false, reason: 'circuit breaker tripped' };

  // Retest entry: rest breakout orders slightly back toward the trigger instead of buying the spike top,
  // while pullback strategies enter immediately (when retestBreakoutsOnly is on).
  const tfMin = getStrategy(meta.strategyId)?.timeframe === '15m' ? 15 : 5;
  const retest = meta.plan
    ? meta.plan.kind === 'PULLBACK'
    : product === 'I' && signal.style === 'INTRADAY' && shouldRetestEntry(meta.strategyId, auto) && signal.atr > 0;
  if (retest && !meta.plan) {
    const dir = signal.side === 'BUY' ? 1 : -1;
    const pullbackLevel = Math.round(signal.entry - dir * auto.retestAtr * signal.atr * 100);
    const trigRs = signal.indicators?.['triggerPrice'];
    let level = pullbackLevel as Paise;
    if (trigRs !== undefined && trigRs > 0) {
      const trigPaise = Math.round((trigRs + dir * 0.05 * signal.atr) * 100);
      // Use trigger retest when it sits between stop and current entry (better fill than chasing the top).
      if ((signal.entry - trigPaise) * dir > 0 && (trigPaise - signal.stopLoss) * dir > 0) {
        level = (dir === 1 ? Math.max(trigPaise, pullbackLevel) : Math.min(trigPaise, pullbackLevel)) as Paise;
      }
    }
    if ((level - signal.stopLoss) * dir <= 0) return { ok: false, reason: 'retest level is beyond the stop' };
    level = retestLevel(signal.side, level, signal.entry, signal.stopLoss, auto.minStopPct) as Paise;
    const stopPct = (Math.abs(level - signal.stopLoss) / level) * 100;
    const retestMinStop = Math.min(0.4, auto.minStopPct);
    if (retestMinStop > 0 && stopPct < retestMinStop) {
      return { ok: false, reason: `stop ${stopPct.toFixed(2)}% from the retest level (min ${retestMinStop}%)` };
    }
    signal = { ...signal, entry: level };
  }
  // On the stock's price step before anything is sized or checked, so PAPER and LIVE trade prices the exchange accepts.
  const tick = equityTickPaise(equityTicks.get(key), signal.entry);
  signal = { ...signal, ...levelsOnTick(signal.side, signal, tick) as { entry: Paise; stopLoss: Paise; target: Paise } };

  const dailyBars = dailyCandlesCache.get(key) ?? [];
  const adv20 = dailyBars.length > 0
    ? Math.round(dailyBars.slice(-20).reduce((s, c) => s + c.volume, 0) / Math.min(20, dailyBars.length))
    : 0;
  // Cost-inclusive RISK_BASED sizing (Gujral & Vaidya §K): include estimated 6 bps round-trip slippage
  // plus ₹25 fixed round-trip charges so actual stop-outs stay within configured riskPct (2.44% -> 1.91% on ₹6k).
  const estSlipPaise = Math.round(signal.entry * 0.0006) as Paise;
  const estFixedCostPaise = (signal.style === 'INTRADAY' ? 2_500 : 1_500) as Paise;
  const limits = engine.limitsNow(broker);
  // One stock never takes the money of the next: at most one equal share of the buying power.
  const share = engine.equalSharePaise(product, account.capitalPaise, broker);
  const shareBinds = share !== null && share < limits.maxSpendPerTradePaise;
  // Sized as if an old waiting order had already given its money back; it is cancelled only right before this order goes out.
  const openNow = engine.trader.live(broker);
  const room = engine.exposureRoomPaise(product, account.capitalPaise, broker);
  const givesUp = broker === 'UPSTOX' && product === 'I'
    ? orderToGiveUp(openNow, { now: clock.ms(), afterMin: auto.giveUpWaitingMin, roomPaise: room, sharePaise: share })
    : null;
  const availableMargin = (room + (givesUp?.costPaise ?? 0)) as Paise;
  const deployed = (engine.trader.deployed(broker) - (givesUp?.costPaise ?? 0)) as Paise;
  const sized = sizePosition({
    mode: engine.sizing.mode,
    entry: signal.entry,
    stopLoss: signal.stopLoss,
    fixedQty: engine.sizing.fixedQty,
    budget: rupeesToPaise(engine.sizing.budget),
    riskPct: engine.sizing.riskPct,
    capital: engine.capitalPaise(account.capitalPaise, broker),
    availableMargin,
    lotSize: 1,
    avgDailyVolume: adv20 > 0 ? adv20 : Math.max(watchlist.get(key)?.volume ?? 0, 50_000),
    deployedCapital: deployed,
    extraRiskPerUnit: estSlipPaise,
    fixedCostPaise: estFixedCostPaise,
  }, shareBinds ? { ...limits, maxSpendPerTradePaise: share } : limits);
  if (!sized.ok) {
    const noMoney = broker === 'UPSTOX' ? noMoneyReason({ roomPaise: availableMargin, entryPaise: signal.entry, positions: openNow.length }) : null;
    return { ok: false, reason: noMoney ?? `sizing: ${sized.reason} — ${sized.detail}` };
  }
  const shareNote = shareBinds && sized.result.boundBy === 'maxSpendPerTrade'
    ? ` · held to one of ${auto.equalShares} equal shares (₹${Math.round(paiseToRupees(share))})`
    : '';

  // CAUTION shrinks the size; it must never round a rejection up to one share.
  let qty = Math.floor(sized.result.quantity * sizeMultiplier);
  if (qty < 1) return { ok: false, reason: `size ×${sizeMultiplier} (AI caution / evidence sizing) reduced size below one share` };
  const funded = await fitToFunds(broker, {
    instrumentKey: key, quantity: qty, lotSize: 1, side: signal.side, product, price: paiseToRupees(signal.entry),
  });
  if (!funded.ok) return { ok: false, reason: funded.reason };
  qty = funded.quantity;
  if (qty * signal.entry < 200_000) {
    return { ok: false, reason: `adjusted ticket ₹${paiseToRupees((qty * signal.entry) as Paise).toFixed(0)} below ₹2,000 minimum — charges would eat edge` };
  }

  // Edge after costs. The strategy's R:R ignores brokerage, STT, exchange fees,
  // GST and stamp duty; on a tight intraday stop those are a large slice of the
  // risk, and a trade that clears the floor only before costs has no edge.
  const [entryRs, stopRs, targetRs] = [signal.entry, signal.stopLoss, signal.target].map(paiseToRupees) as [number, number, number];
  const long = signal.side === 'BUY';
  const style = signal.style === 'SWING' ? 'SWING' : 'INTRADAY';
  const roundTrip = (exitRs: number): number => computeIndianCharges({
    style, qty, buyPrice: long ? entryRs : exitRs, sellPrice: long ? exitRs : entryRs,
  }).totalCharges;
  const costAtTarget = roundTrip(targetRs);
  const costAtStop = roundTrip(stopRs);
  const riskRupees = Math.abs(entryRs - stopRs) * qty;
  if (auto.maxCostPctOfRisk > 0 && riskRupees > 0) {
    // market-lab's "cost < 0.2R" rule counts slippage with the charges: both come out of every stop-out.
    const slippageRs = entryRs * qty * (COST_CHECK_SLIPPAGE_PCT / 100);
    const costPct = ((costAtStop + slippageRs) / riskRupees) * 100;
    if (costPct > auto.maxCostPctOfRisk) {
      return {
        ok: false,
        reason: `charges ₹${costAtStop.toFixed(2)} + slippage ₹${slippageRs.toFixed(2)} are ${costPct.toFixed(1)}% of 1R risk ₹${riskRupees.toFixed(2)} (max ${auto.maxCostPctOfRisk}%) — stop too tight`,
      };
    }
  }
  const netReward = Math.abs(targetRs - entryRs) * qty - costAtTarget;
  const netRisk = riskRupees + costAtStop;
  const netRR = netRisk > 0 ? netReward / netRisk : 0;
  if (netRR < auto.minNetRewardRisk) {
    return { ok: false, reason: `R:R after ₹${costAtTarget.toFixed(2)} round-trip charges is ${netRR.toFixed(2)} (min ${auto.minNetRewardRisk}) — charges eat the edge at ${qty} shares` };
  }

  if (lastLtp.get(key) === undefined) await primePrice(key);
  const estSlippageRs = entryRs * qty * 0.001; // 5 bps entry + 5 bps exit
  const costR = riskRupees > 0 ? (costAtStop + estSlippageRs) / riskRupees : 0.2;
  // TRAIL_R: the stop trails trailGapR behind the best price from +trailStartR.
  // The order keeps the strategy's realistic target unless runnerTargetR > 0
  // asks for a far ceiling instead (then the planned target is kept for display).
  const riskPaise = Math.abs(signal.entry - signal.stopLoss);
  const trailR = signal.style === 'INTRADAY' && auto.exitMode === 'TRAIL_R' && riskPaise > 0;
  const runner = trailR && auto.runnerTargetR > 0;
  const orderTarget = runner
    ? (signal.entry + (long ? 1 : -1) * Math.floor(Math.max(auto.runnerTargetR * riskPaise, Math.abs(signal.target - signal.entry)) / tick) * tick) as Paise
    : signal.target;
  // Swing chandelier: the stop follows swingTrailAtr daily ATRs below the best price since entry.
  const swingTrail = signal.style === 'SWING' && auto.swingTrailAtr > 0 && signal.atr > 0
    ? { breakevenR: Number.POSITIVE_INFINITY, breakevenLockR: 0, trailFromR: 0, trailGapPaise: rupeesToPaise(signal.atr * auto.swingTrailAtr) }
    : null;
  const stagedTrail = swingTrail ?? (trailR
    ? {
        breakevenR: auto.trailStartR,
        breakevenLockR: Math.round((auto.trailStartR - auto.trailGapR) * 100) / 100,
        trailFromR: auto.trailStartR,
        trailGapPaise: Math.round(auto.trailGapR * riskPaise) as Paise,
      }
    : signal.style === 'INTRADAY' && auto.stagedTrail && signal.atr > 0
    ? {
        breakevenR: 1.25,
        breakevenLockR: Math.round(Math.max(0.35, costR + 0.12) * 100) / 100,
        trailLockAtR: 1.55,
        trailLockMinR: Math.round(Math.max(0.95, costR + 0.65) * 100) / 100,
        trailFromR: 1.55,
        trailGapPaise: rupeesToPaise(signal.atr * 1.15),
      }
    : null);
  let gaveUpNote = '';
  if (givesUp) {
    const waited = Math.round((clock.ms() - givesUp.openedAt) / 60_000);
    const gone = await engine.trader.exit(givesUp.id, 'ENTRY_EXPIRED');
    if (!gone.ok || givesUp.filledQuantity > 0) {
      return { ok: false, reason: `no money left: the waiting ${givesUp.symbol} order could not be cancelled for it (${givesUp.filledQuantity > 0 ? 'it had just filled' : gone.detail})` };
    }
    gaveUpNote = ` · took the money of the ${givesUp.symbol} order, unfilled for ${waited} min`;
    console.log(`[money] ${givesUp.symbol}: order unfilled for ${waited} min cancelled, its money goes to ${signal.symbol}`);
  }
  const r = await engine.trader.open({
    segment: 'EQ',
    style: signal.style,
    signalId: signal.id,
    instrumentKey: key,
    symbol: signal.symbol,
    side: signal.side,
    quantity: qty,
    product,
    entry: signal.entry,
    stopLoss: signal.stopLoss,
    target: orderTarget,
    tickSizePaise: tick,
    ...(runner ? { plannedTarget: signal.target } : {}),
    // Keep native exchange GTT trailing optional; stagedTrail runs the cost-buffered breakeven, profit lock and 0.85 ATR trail in manage().
    trailingGap: auto.trailStop ? (Math.abs(signal.entry - signal.stopLoss) as Paise) : null,
    stagedTrail,
    costPaise: (signal.entry * qty) as Paise,
    timeStopMin: null,
    stall: signal.style === 'INTRADAY' && auto.stallExit
      ? { afterMin: auto.stallBars * tfMin, minMfeR: auto.stallMinR }
      : null,
    ...(retest ? {
      entryTrigger: signal.side === 'BUY' ? 'BELOW' as const : 'ABOVE' as const,
      entryExpiresAt: meta.plan?.expiresAt ?? clock.ms() + retestWaitMin(tfMin, auto) * 60_000,
    } : {}),
    strategyId: meta.strategyId,
    ...(meta.strategyVersion ? { strategyVersion: meta.strategyVersion } : {}),
    quality: meta.quality,
    ...(meta.paperSkipped?.length ? { paperSkipped: meta.paperSkipped } : {}),
    ...(meta.aiMeta ? { aiMeta: meta.aiMeta } : {}),
  }, { broker });
  return r.ok
    ? { ok: true, positionId: r.position.id, detail: `${qty} × ₹${entryRs.toFixed(2)}${meta.plan?.kind === 'PULLBACK' ? ` (Claude's pullback order, ${Math.round((meta.plan.expiresAt - clock.ms()) / 60_000)} min)` : retest ? ` (retest order, waits ${retestWaitMin(tfMin, auto)} min)` : ''}${shareNote}${gaveUpNote} · net R:R ${netRR.toFixed(2)} after ~₹${costAtTarget.toFixed(2)} charges${trailR ? ` · trail ${auto.trailGapR}R from +${auto.trailStartR}R` : stagedTrail ? ' · staged trail' : auto.trailStop ? ' · trailing stop' : ''}` }
    : { ok: false, reason: r.reason };
}

// ─────────────────────────────── F&O path ───────────────────────────────

type FnoSizing = { ok: true; lots: number; qty: number; cost: Paise } | { ok: false; reason: string };

async function sizeFno(
  engine: EngineUnit,
  broker: BrokerId,
  plan: FnoPlan,
  volume: number,
  aiMultiplier: number,
): Promise<FnoSizing> {
  const c = plan.contract;
  const isPaper = broker === 'PAPER';
  // PAPER: risk-based on its own virtual capital up to `paperMaxLots`; LIVE: its budget and `maxLots`.
  const maxLots = isPaper ? engine.fnoConfig.paperMaxLots : engine.fnoConfig.maxLots;
  let costPerUnit = plan.entry;
  if (c.instrumentType === 'FUT') {
    // A futures lot locks up exchange margin, not notional. Without the real
    // number we refuse rather than guess.
    const m = await client.margin([{
      instrument_key: c.instrumentKey, quantity: c.lotSize, product: 'I',
      transaction_type: plan.side, price: paiseToRupees(plan.entry),
    }]);
    if (!m.ok || m.value.finalMargin <= 0) {
      return { ok: false, reason: `futures margin unavailable${m.ok ? '' : `: ${m.error.message}`}` };
    }
    costPerUnit = rupeesToPaise(m.value.finalMargin / c.lotSize);
  }

  const deployed = engine.trader.deployed(broker);
  const cap = engine.capitalPaise(account.capitalPaise, broker);
  const limits = engine.limitsNow(broker, cap);
  const baseInput = {
    mode: isPaper ? 'RISK_BASED' as const : engine.sizing.mode,
    entry: plan.entry,
    stopLoss: plan.stopLoss,
    // FIXED_QTY on F&O means "the maximum lots", never raw units.
    fixedQty: maxLots * c.lotSize,
    budget: rupeesToPaise(engine.sizing.budget),
    riskPct: engine.sizing.riskPct,
    capital: cap,
    availableMargin: broker === 'PAPER' ? UNBOUNDED_PAISE : Math.max(0, limits.maxDeployedCapitalPaise - deployed) as Paise,
    lotSize: c.lotSize,
    avgDailyVolume: volume > 0 ? volume : Number.MAX_SAFE_INTEGER,
    deployedCapital: deployed,
    costPerUnit,
    maxQuantity: Math.min(c.freezeQuantity, maxLots * c.lotSize),
  };
  let sized = sizePosition(baseInput, limits);
  // The amount never stops a PAPER F&O trade (owner, 1 Jan 2027): a lot dearer than the risk allows still trades as one lot.
  if (!sized.ok && sized.reason === 'QTY_BELOW_ONE' && broker === 'PAPER') {
    sized = sizePosition({ ...baseInput, mode: 'FIXED_QTY', fixedQty: c.lotSize }, limits);
  }
  if (!sized.ok) return { ok: false, reason: `${sized.reason}: ${sized.detail}` };

  const lots = Math.floor((sized.result.quantity / c.lotSize) * aiMultiplier);
  if (lots < 1) return { ok: false, reason: 'AI caution reduced size below one lot' };
  return { ok: true, lots, qty: lots * c.lotSize, cost: (costPerUnit * lots * c.lotSize) as Paise };
}

/** Derivatives entry: the underlying's setup becomes an option (or futures) plan on the F&O EngineUnit. */
async function enterFno(
  engine: EngineUnit,
  broker: BrokerId,
  symbol: string,
  signal: Signal,
  sizeMultiplier: number,
  meta: EntryMeta,
): Promise<EntryResult> {
  const isLiveOrder = broker === 'UPSTOX';
  if (isLiveOrder && !engine.fnoConfig.deskEnabled) return { ok: false, reason: 'F&O desk disabled' };
  if (engine.trader.live(broker).some((p) => p.underlyingSymbol === symbol)) return { ok: false, reason: `already positioned in ${symbol}` };

  // Aggressive PAPER records the planner's judgement vetoes (chain bias, IV, theta) and trades anyway;
  // LIVE obeys them. Such paper trades are tagged so the LIVE ranking leaves them out.
  const recordOnly = !isLiveOrder && engine.auto.paperAggressive && !engine.auto.paperMirrorLive;
  const planned = await fnoDesk.plan(symbol, signal, { recordOnly });
  if (!planned.ok) {
    const reason = planned.reasons.join('; ');
    fnoDesk.record(fnoDesk.view(symbol, signal, null, 'REJECTED', reason));
    return { ok: false, reason };
  }
  let { plan } = planned;
  const vetoes = planned.plan.flags;
  const paperSkipped = [
    ...(meta.paperSkipped ?? []),
    ...(vetoes.includes('CHAIN_BIAS_VETO') ? ['OPTION_BIAS'] : []),
    ...(vetoes.includes('IV_ABOVE_CEILING') || vetoes.includes('THETA_ABOVE_CEILING') ? ['OPTION_COST'] : []),
  ];
  // Enforce option plan's own post-flag confidence floor in LIVE mode (so WALL_BEFORE_TARGET / CHAIN_BIAS penalties matter).
  // A rule, not a limit: PAPER under LIVE's rules (`paperMirrorLive`) enforces it too.
  if ((isLiveOrder || engine.auto.paperMirrorLive) && plan.confidence < Math.min(engine.auto.minQuality, 60)) {
    const reason = `option plan confidence ${plan.confidence} too low after flags (${plan.flags.join(', ') || 'none'})`;
    fnoDesk.record(fnoDesk.view(symbol, signal, plan, 'REJECTED', reason));
    return { ok: false, reason };
  }
  // The filter is on the view: a put is a bearish (SELL) view even though the order buys.
  // Aggressive PAPER collects both CE (BUY) and PE (SELL) option trades for the F&O ranking.
  const allowPaperPut = !isLiveOrder && engine.auto.paperAggressive && !engine.auto.paperMirrorLive;
  if (!allowPaperPut && !sideAllowed(signal.side, engine.auto.tradeSide)) {
    const reason = `direction filter is ${engine.auto.tradeSide} — ${signal.side === 'BUY' ? 'bullish' : 'bearish'} setup refused`;
    fnoDesk.record(fnoDesk.view(symbol, signal, plan, 'REJECTED', reason));
    return { ok: false, reason };
  }

  const c = plan.contract;
  feed.subscribe([c.instrumentKey], 'full');
  const primed = await primePrice(c.instrumentKey);
  if (primed === null) {
    if (!isLiveOrder) {
      const chainPx = paiseToRupees(plan.entry);
      lastLtp.set(c.instrumentKey, chainPx);
      engine.paperBroker.onTick({ instrumentKey: c.instrumentKey, ltp: chainPx, ts: clock.ms() });
    } else {
      const reason = `no live quote for ${c.tradingSymbol}`;
      fnoDesk.record(fnoDesk.view(symbol, signal, plan, 'REJECTED', reason));
      return { ok: false, reason };
    }
  } else if (c.instrumentType !== 'FUT') {
    // Re-anchor option entry/stop/target to freshly fetched live LTP instead of stale option-chain snapshot.
    plan = reanchorOptionPlan(plan, primed);
  }
  // PAPER fills at the bid and the ask; the feed may not have sent this contract's yet.
  const book = isLiveOrder ? null : await primeBook(engine, c.instrumentKey);

  const sized = await sizeFno(engine, broker, plan, planned.volume, sizeMultiplier);
  if (!sized.ok) {
    fnoDesk.record(fnoDesk.view(symbol, signal, plan, 'REJECTED', sized.reason));
    return { ok: false, reason: sized.reason };
  }
  const view = fnoDesk.record(fnoDesk.view(symbol, signal, plan, 'PLANNED', null, sized.lots));
  const fail = (reason: string): EntryResult => {
    view.status = 'REJECTED';
    view.rejectReason = reason;
    return { ok: false, reason };
  };
  if (!engine.verdict(sharedRiskInputs(engine), broker).allowEntries) return fail('breaker tripped while planning');

  const funded = await fitToFunds(broker, {
    instrumentKey: c.instrumentKey, quantity: sized.qty, lotSize: c.lotSize, side: plan.side, product: 'I', price: paiseToRupees(plan.entry),
  });
  if (!funded.ok) return fail(funded.reason);
  const lots = funded.quantity / c.lotSize;

  // Enforce round-trip Indian F&O charges & net reward:risk check (prevents tiny-lot brokerage bleed).
  const entryRs = paiseToRupees(plan.entry);
  const stopRs = paiseToRupees(plan.stopLoss);
  const targetRs = paiseToRupees(plan.target);
  const fnoRoundTrip = (exitRs: number): number => {
    const buyVal = (plan.side === 'BUY' ? entryRs : exitRs) * funded.quantity;
    const sellVal = (plan.side === 'BUY' ? exitRs : entryRs) * funded.quantity;
    if (c.instrumentType === 'FUT') {
      return computeIndianCharges({ style: 'INTRADAY', qty: funded.quantity, buyPrice: buyVal / funded.quantity, sellPrice: sellVal / funded.quantity }).totalCharges;
    }
    const brokerage = 40; // ₹20/leg flat on NSE options
    const stt = sellVal * 0.001; // 0.1% STT on option sell value
    const txn = (buyVal + sellVal) * 0.0003503; // NSE option txn charge
    const sebi = (buyVal + sellVal) * 0.000001;
    const stamp = buyVal * 0.00003;
    const gst = (brokerage + txn + sebi) * 0.18;
    return brokerage + stt + txn + sebi + stamp + gst;
  };
  const fnoCostAtStop = fnoRoundTrip(stopRs);
  const fnoCostAtTarget = fnoRoundTrip(targetRs);
  const fnoRiskRs = Math.abs(entryRs - stopRs) * funded.quantity;
  const fnoRewardRs = Math.abs(targetRs - entryRs) * funded.quantity;
  const fnoNetRR = (fnoRewardRs - fnoCostAtTarget) / Math.max(1, fnoRiskRs + fnoCostAtStop);
  if ((isLiveOrder || engine.auto.paperMirrorLive) && fnoNetRR < engine.auto.minNetRewardRisk) {
    return fail(`F&O net R:R after ₹${fnoCostAtTarget.toFixed(2)} charges is ${fnoNetRR.toFixed(2)} (min ${engine.auto.minNetRewardRisk})`);
  }

  const fnoTfMin: 5 | 15 = getStrategy(meta.strategyId)?.timeframe === '15m' ? 15 : 5;
  const fnoDte = c.expiry ? daysToExpiry(c.expiry, istDateKey(clock.now())) : 7;
  const baseTimeStop = engine.fnoConfig.timeStopMin;
  // Scale option time-stop by DTE and bar size: low-theta monthly options (>=10 DTE)
  // get 60–75m runway instead of a 30m guillotine; near-expiry (<5 DTE) keep 30–45m.
  const effectiveTimeStopMin = c.instrumentType !== 'FUT'
    ? optionTimeStopMinutes(baseTimeStop, fnoTfMin, fnoDte)
    : null;
  const optRiskPaise = Math.abs(plan.entry - plan.stopLoss);
  const fnoCostR = fnoRiskRs > 0 ? fnoCostAtStop / fnoRiskRs : 0.15;
  const fnoTrailR = engine.auto.exitMode === 'TRAIL_R' && optRiskPaise > 0;
  const optStartR = c.instrumentType !== 'FUT' ? engine.fnoConfig.optionTrailStartR : engine.auto.trailStartR;
  const optGapR = c.instrumentType !== 'FUT' ? engine.fnoConfig.optionTrailGapR : engine.auto.trailGapR;
  const fnoStagedTrail = fnoTrailR
    ? {
        breakevenR: optStartR,
        breakevenLockR: Math.round(Math.max(0.2, optStartR - optGapR) * 100) / 100,
        trailFromR: optStartR,
        trailGapPaise: Math.round(optGapR * optRiskPaise) as Paise,
      }
    : engine.auto.stagedTrail && optRiskPaise > 0
      ? {
          breakevenR: 1.3,
          breakevenLockR: Math.round(Math.max(0.35, fnoCostR + 0.12) * 100) / 100,
          trailLockAtR: 1.6,
          trailLockMinR: Math.round(Math.max(0.95, fnoCostR + 0.65) * 100) / 100,
          trailFromR: 1.6,
          trailGapPaise: Math.round(optRiskPaise * 0.65) as Paise,
        }
      : null;

  const r = await engine.trader.open({
    segment: 'FO',
    style: 'INTRADAY',
    signalId: signal.id,
    instrumentKey: c.instrumentKey,
    symbol: c.tradingSymbol,
    side: plan.side,
    quantity: funded.quantity,
    product: 'I',
    entry: plan.entry,
    stopLoss: plan.stopLoss,
    target: plan.target,
    trailingGap: plan.trailingGap,
    ...(c.tickSize > 0 ? { tickSizePaise: Math.round(c.tickSize * 100) } : {}),
    stagedTrail: fnoStagedTrail,
    costPaise: Math.round((sized.cost * funded.quantity) / sized.qty) as Paise,
    timeStopMin: effectiveTimeStopMin,
    stall: engine.auto.stallExit
      ? { afterMin: engine.auto.stallBars * fnoTfMin, minMfeR: engine.auto.stallMinR }
      : null,
    contract: {
      tradingSymbol: c.tradingSymbol, instrumentType: c.instrumentType, strike: c.strike,
      expiry: c.expiry, lotSize: c.lotSize, lots,
    },
    underlyingSymbol: symbol,
    strategyId: meta.strategyId,
    ...(meta.strategyVersion ? { strategyVersion: meta.strategyVersion } : {}),
    quality: meta.quality,
    ...(paperSkipped.length ? { paperSkipped } : {}),
    ...(meta.aiMeta ? { aiMeta: meta.aiMeta } : {}),
  }, { broker });
  if (!r.ok) return fail(r.reason);
  view.status = 'PLACED';
  return { ok: true, positionId: r.position.id, detail: `${lots} lot(s) ${c.tradingSymbol} @ ₹${entryRs.toFixed(2)}${book ? ` (bid ₹${book.bid.toFixed(2)}, ask ₹${book.ask.toFixed(2)})` : ''} · net R:R ${fnoNetRR.toFixed(2)}` };
}

/** On-demand setup for the dashboard. Never places an order. */
async function analyzeFno(symbol: string): Promise<{ analytics: unknown; plan: FnoPlanView | null; rejected: string[] }> {
  const s = await fnoDesk.refresh(symbol, 10_000);
  if (!s) return { analytics: null, plan: null, rejected: [`${symbol} is not configured on the F&O desk`] };
  const bars = liveBars([s.signalKey]);
  const candles = bars.get(s.signalKey) ?? [];
  const scored = stockScanner.rankUniverse([{ instrumentKey: s.signalKey, symbol, name: symbol }], bars)[0];
  if (!scored?.tradeSetup) {
    return { analytics: s.analytics, plan: null, rejected: [`not enough candles on ${s.signalKey} (${candles.length})`] };
  }
  const signal = stockScanner.toSignal(scored, 'INTRADAY');
  const planned = await fnoDesk.plan(symbol, signal);
  if (!planned.ok) return { analytics: s.analytics, plan: null, rejected: planned.reasons };
  const sized = await sizeFno(fno, fno.trader.activeBroker, planned.plan, planned.volume, 1);
  const view = fnoDesk.view(symbol, signal, planned.plan, 'ANALYSIS', sized.ok ? null : sized.reason, sized.ok ? sized.lots : 0);
  fnoDesk.record(view);
  return { analytics: s.analytics, plan: view, rejected: sized.ok ? [] : [sized.reason] };
}

// ──────────────────────── live analysis & autonomy ────────────────────────

const registry = new StrategyRegistry(sql);
const memory = new TradeMemory(sql);
let equities: EquityInstrument[] = [];
/** Price step (paise) by instrument key, from the master: the exchange refuses any price off it. */
let equityTicks: ReadonlyMap<string, number> = new Map();
/** IST day the master was loaded: price steps change, so it is loaded again each day. */
let masterDay: string | null = null;
let masterContracts: DerivativeContract[] | null = null;

/** The index autonomous trend entries are judged against: direction and relative strength. */
const MARKET_KEY = 'NSE_INDEX|Nifty 50';

/** Call/put OI walls + intraday 15m deltas from the loaded chain of the F&O underlying `key` signals for. */
function optionWallsFor(key: string): OptionWalls | null {
  if (fno && !fno.fnoConfig.deskEnabled && fno.isLive()) return null;
  for (const d of fnoDesk.states.values()) {
    if (d.signalKey !== key) continue;
    const walls = fnoDesk.optionWalls(d.symbol);
    if (walls) return walls;
  }
  return null;
}

/** Memoised merged intraday series per key so 2s live cycles do not re-sort 600 candles every tick. */
const mergedIntradayCache = new Map<string, {
  histRef: readonly Candle[] | undefined;
  histLen: number;
  intraRef: readonly Candle[] | undefined;
  intraLen: number;
  intraLastTs: number;
  merged: Candle[];
}>();

function mergedIntradayFor(key: string): Candle[] {
  const h = historyCache.get(key);
  const i = intradayCandlesCache.get(key);
  const hLen = h?.length ?? 0;
  const iLen = i?.length ?? 0;
  const iLastTs = iLen > 0 ? i![iLen - 1]!.ts : 0;
  const hit = mergedIntradayCache.get(key);
  if (hit && hit.histRef === h && hit.histLen === hLen && hit.intraRef === i && hit.intraLen === iLen && hit.intraLastTs === iLastTs) {
    return hit.merged;
  }
  const merged = mergeCandles(h ?? [], i ?? []).slice(-600);
  mergedIntradayCache.set(key, { histRef: h, histLen: hLen, intraRef: i, intraLen: iLen, intraLastTs: iLastTs, merged });
  return merged;
}

/** Live NSE sector peer breadth (% green) updated from every `refreshAutoUniverse` batch-quote pass. */
let sectorBreadthMap = new Map<string, SectorBreadthReading>();

const candleSource = {
  intraday: mergedIntradayFor,
  partial: (key: string): Candle | null => aggregator5m.peek(key),
  daily: (key: string): Candle[] => dailyCandlesCache.get(key) ?? [],
  ltp: ltpOf,
  options: optionWallsFor,
  market: (): Candle[] => mergedIntradayFor(MARKET_KEY),
  sectorBreadth: (sector: string): SectorBreadthReading | null => sectorBreadthMap.get(sector) ?? null,
};
// Equity cash analysis must never receive F&O option chains (prevents F&O-native strategies from leaking into cash).
const equityCandleSource = { ...candleSource, options: () => null };
const equityClosedVoteCache = new Map<string, ClosedBarCacheEntry>();
const fnoClosedVoteCache = new Map<string, ClosedBarCacheEntry>();
const equityAnalyzer = new LiveAnalyzer(clock, equityCandleSource, equityClosedVoteCache);
// Without an option chain a stock's votes are the same in both engines: F&O takes the ones the share engine worked out.
const fnoAnalyzer = new LiveAnalyzer(clock, candleSource, fnoClosedVoteCache, equityClosedVoteCache);
const shadowAnalyzers: Record<EngineId, LiveAnalyzer> = {
  equity: new LiveAnalyzer(clock, equityCandleSource, equityClosedVoteCache),
  fno: new LiveAnalyzer(clock, candleSource, fnoClosedVoteCache, equityClosedVoteCache),
};
const waitingOrders = new WaitingOrders(clock, equityCandleSource, equityClosedVoteCache);
const analyzerFor = (id: EngineId): LiveAnalyzer => (id === 'fno' ? fnoAnalyzer : equityAnalyzer);

/**
 * What every view ranks on: prior sessions for warmup, today's closed bars and
 * the forming bar. Today's cache alone is empty until ~10:30 and a bar behind.
 */
function liveBars(keys: Iterable<string>): Map<string, Candle[]> {
  const out = new Map<string, Candle[]>();
  for (const k of keys) {
    const partial = candleSource.partial(k);
    out.set(k, partial ? mergeCandles(candleSource.intraday(k), [partial]) : candleSource.intraday(k));
  }
  return out;
}

const RANKED_STOCKS_TTL_MS = 10_000;
let rankedStocksCache: { at: number; key: string; value: ReturnType<typeof stockScanner.rankUniverse> } | null = null;

/** Cached `/state` stock ranking (10s TTL) so dashboard polls do not re-rank 100+ stocks on every request. */
function cachedRankedStocks(): ReturnType<typeof stockScanner.rankUniverse> {
  const now = clock.ms();
  const key = `${watchlist.size}|${equity.auto.minPrice}|${equity.auto.maxPrice}`;
  if (rankedStocksCache && rankedStocksCache.key === key && now - rankedStocksCache.at < RANKED_STOCKS_TTL_MS) {
    return rankedStocksCache.value;
  }
  const value = stockScanner.rankUniverse([...watchlist.values()], liveBars(watchlist.keys()), {
    minPrice: equity.auto.minPrice,
    maxPrice: equity.auto.maxPrice,
  });
  rankedStocksCache = { at: now, key, value };
  return value;
}

const scanner = new MarketScanner({
  client, clock,
  equities: () => equities,
  params: () => registry.activeParams(),
  cachedIntraday: (key) => {
    const h = historyCache.get(key) ?? [];
    const i = intradayCandlesCache.get(key) ?? [];
    return h.length > 0 || i.length > 0 ? mergeCandles(h, i) : undefined;
  },
  cachedDaily: (key) => dailyCandlesCache.get(key),
});

const RESEARCH_UNIVERSE_SYMBOLS = [
  // Large-cap anchors + PSUs (replaces delisted TATAMOTORS ticker with TMPV)
  'RELIANCE', 'INFY', 'HDFCBANK', 'ICICIBANK', 'SBIN', 'ITC', 'LT', 'TMPV',
  'AXISBANK', 'TATASTEEL', 'BAJFINANCE', 'BHARTIARTL',
  'PNB', 'BANKBARODA', 'FEDERALBNK', 'TATAPOWER', 'BHEL', 'ASHOKLEY',
  // Liquid NSE mid & small caps matching live autoUniverse exposure
  'ANGELONE', 'CAMS', 'ABSLAMC', 'IIFLCAPS', 'ZENSARTECH', 'TRITURBINE',
  'NATIONALUM', 'HINDCOPPER', 'MCX', 'CDSL', 'LAURUSLABS', 'RAIN',
];

const researchAiProviders = [
  ...(cfg.GEMINI_API_KEY ? [{ apiKey: cfg.GEMINI_API_KEY, model: cfg.GEMINI_MODEL, baseUrl: cfg.GEMINI_BASE_URL }] : []),
  ...(cfg.GROQ_API_KEY ? [{ apiKey: cfg.GROQ_API_KEY, model: cfg.GROQ_MODEL, baseUrl: cfg.GROQ_BASE_URL }] : []),
];

const lab = new ResearchLab({
  client, clock, registry,
  ai: researchAiProviders,
  // Mixed large + ₹100–₹1,000 liquid mid-cap NSE universe matching live autoUniverse exposure.
  symbols: () => {
    const picked: Array<{ instrumentKey: string; symbol: string }> = [];
    const seen = new Set<string>();
    for (const sym of RESEARCH_UNIVERSE_SYMBOLS) {
      const hit = equities.find((e) => e.symbol === sym) ?? DEFAULT_UNIVERSE.find((u) => u.symbol === sym);
      if (hit && !seen.has(hit.instrumentKey)) {
        seen.add(hit.instrumentKey);
        picked.push({ instrumentKey: hit.instrumentKey, symbol: hit.symbol });
      }
    }
    return picked.length >= 6
      ? picked
      : DEFAULT_UNIVERSE.map((u) => ({ instrumentKey: u.instrumentKey, symbol: u.symbol }));
  },
});

/** Equity engine targets: cash watchlist, focus stock, and singleTarget (never routed to F&O). */
function equityTargets(): Target[] {
  const map = new Map<string, Target>();
  for (const w of watchlist.values()) {
    map.set(w.instrumentKey, {
      instrumentKey: w.instrumentKey, symbol: w.symbol, cashTradeable: true,
      fnoUnderlying: false, sector: sectorOf(w.symbol),
      ...(w.ltp > 0 && w.close > 0 ? {
        dayMovePct: ((w.ltp - w.close) / w.close) * 100,
        dayRangePct: w.high > w.low && w.low > 0 ? ((w.high - w.low) / w.ltp) * 100 : 0,
      } : {}),
    });
  }
  if (shared.focus && !map.has(shared.focus.instrumentKey)) {
    map.set(shared.focus.instrumentKey, {
      ...shared.focus, cashTradeable: shared.focus.instrumentKey.startsWith('NSE_EQ|'), fnoUnderlying: false, sector: sectorOf(shared.focus.symbol),
    });
  }
  const single = equity.auto.targetMode === 'SINGLE_STOCK' ? shared.singleTarget : null;
  if (single && !map.has(single.instrumentKey)) {
    map.set(single.instrumentKey, {
      ...single, cashTradeable: single.instrumentKey.startsWith('NSE_EQ|'), fnoUnderlying: false, sector: sectorOf(single.symbol),
    });
  }
  return [...map.values()];
}

/** A chain of a followed stock this old says nothing about today's option prices any more. */
const WIDE_CHAIN_MAX_AGE_MS = 30 * 60_000;

/** F&O engine targets: the desk's own underlyings, then the F&O stocks the share scan follows (never routed to cash equity). */
function fnoTargets(): Target[] {
  if (!fno.fnoConfig.deskEnabled && fno.isLive()) return [];
  const { plan } = fnoDesk.getSettings();
  const map = new Map<string, Target>();
  for (const d of [...fnoDesk.states.values(), ...fnoDesk.wide.values()]) {
    if (!d.signalKey || map.has(d.signalKey)) continue;
    const wide = fnoDesk.wide.has(d.symbol);
    // The share scan let go of it: nothing streams its price any more.
    if (wide && !watchlist.has(d.signalKey)) continue;
    const chain = d.chain && (!wide || clock.ms() - d.chain.fetchedAt < WIDE_CHAIN_MAX_AGE_MS) ? d.chain : null;
    map.set(d.signalKey, {
      instrumentKey: d.signalKey, symbol: d.symbol,
      cashTradeable: false, fnoUnderlying: true, sector: sectorOf(d.symbol),
      ...(chain ? { optionStopPct: { BUY: minUnderlyingStopPct(chain, 'BUY', plan), SELL: minUnderlyingStopPct(chain, 'SELL', plan) } } : {}),
    });
  }
  return [...map.values()];
}

/** An NSE equity by symbol: the exchange list first, then the default universe while it is not loaded. */
function resolveEquity(symbol: string): { instrumentKey: string; symbol: string } | null {
  const hit = equities.find((e) => e.symbol === symbol) ?? DEFAULT_UNIVERSE.find((u) => u.symbol === symbol);
  return hit ? { instrumentKey: hit.instrumentKey, symbol: hit.symbol } : null;
}

/**
 * Point SINGLE_STOCK scope at a symbol: resolve it, stream it and load its bars.
 * An unknown symbol is refused — accepting it would leave autonomous mode
 * "locked" to a stock that is never analysed, so it would silently never trade.
 */
async function setSingleTarget(symbol: string): Promise<string | null> {
  const eq = resolveEquity(symbol);
  if (!eq) return `${symbol} not found among NSE equities${equities.length === 0 ? ' (instrument master not loaded)' : ''}`;
  shared.singleTarget = eq;
  shared.focus = eq;
  focusAi.sig = '';
  feed.subscribe([eq.instrumentKey], 'full');
  await loadCandles(eq.instrumentKey);
  return null;
}

function setStrategyMode(engine: EngineUnit, m: AutoTradingStrategyMode): void {
  engine.strategyMode = m;
  if (engine.id === 'equity') {
    strategyManager.setMode(m);
    engine.auto = {
      ...engine.auto,
      segments: {
        intraday: m === 'INTRADAY' || m === 'BOTH',
        swing: m === 'SWING' || m === 'BOTH',
        fno: false,
      },
    };
  }
}

/**
 * Disarm ONLY `engine` back to PAPER. Open UPSTOX positions on this engine stay on its
 * UpstoxBroker, protected by their GTT brackets; the other engine is completely untouched.
 */
async function disarmEngine(engine: EngineUnit, payload: Record<string, unknown>): Promise<{ mode: Mode; detail?: string }> {
  const { mode, openLiveCount } = engine.disarmToPaper();
  await audit(sql, {
    kind: 'DISARM',
    actor: 'user',
    mode,
    payload: { engine: engine.id, ...payload, upstoxPositionsOpen: openLiveCount } as never,
  });
  return openLiveCount > 0
    ? { mode, detail: `${openLiveCount} real ${engine.id.toUpperCase()} position(s) remain on Upstox, protected by their brackets and still managed` }
    : { mode };
}

/** Equity and F&O both powered OFF with nothing open: the NSE feed, polling and account refresh sleep. */
function indianEnginesIdle(): boolean {
  return allEngines().every((e) => e.power === 'OFF') && allLivePositions().length === 0;
}

/** Drop feed subscriptions no powered engine or open position needs; add back the ones it does. */
function syncFeedToPower(): void {
  const wanted = new Set(trackedFeedKeys());
  const extra = feed.subscribedKeys().filter((k) => !wanted.has(k));
  if (extra.length > 0) feed.unsubscribe(extra);
  const have = new Set(feed.subscribedKeys());
  const missing = [...wanted].filter((k) => !have.has(k));
  if (missing.length > 0 && feed.isConnected) feed.subscribe(missing, 'full');
  if (indianEnginesIdle() && feed.isConnected) {
    console.log('[feed] Equity and F&O are both OFF — closing the market WebSocket');
    void feed.closeGracefully();
  }
}

/**
 * Engine power. OFF stops auto-trading, disarms LIVE and skips the engine's
 * analysis, scans, warmup, option chains and subscriptions; open positions
 * stay managed (DRAINING) unless `flatten` exits them now.
 */
async function setEnginePower(eng: EngineUnit, on: boolean, flatten: boolean): Promise<Record<string, unknown>> {
  let flattened = 0;
  if (on) {
    eng.power = 'ON';
  } else {
    eng.power = 'OFF';
    eng.auto = { ...eng.auto, enabled: false };
    if (eng.arm.mode !== 'PAPER') await disarmEngine(eng, { reason: 'power OFF' });
    if (flatten) flattened = await eng.trader.flattenAll();
  }
  await audit(sql, { kind: 'MODE_CHANGE', actor: 'user', mode: eng.currentMode(), payload: { engine: eng.id, power: eng.power, flatten } });
  persistSettings(eng.id);
  syncFeedToPower();
  if (on && isMarketFeedWindow(clock.now()) && !feed.isConnected && !transport.isForcedHttp && feed.refusalWaitMs() === 0) {
    void feed.connect().catch((e) => console.warn('[feed] power-on connect failed:', e instanceof Error ? e.message : e));
  }
  console.log(`[power:${eng.id}] ${eng.powerStatus()}${flattened ? ` — flattened ${flattened}` : ''}`);
  return { engine: eng.id, power: eng.power, status: eng.powerStatus(), open: eng.openCount(), flattened };
}

/** Real-money positions open now on all three engines, uncut: the release script refuses while there is one. */
function openRealPositions(): number {
  const done = new Set<string>(['CLOSED', 'CANCELLED', 'REJECTED']);
  return [equity, fno].flatMap((e) => [...e.trader.positions.values()])
    .filter((p) => p.broker !== 'PAPER' && !done.has(p.state)).length + usEngine.openPositions('UPSTOX').length;
}

/** Compact US engine status for /state, /health and the telemetry stream; full view at /engines/us/state. */
function usSummary(): Record<string, unknown> {
  return {
    power: usEngine.power,
    status: usEngine.status(),
    mode: usEngine.mode(),
    autoTrading: usEngine.autoTrade,
    halt: usEngine.halt,
    marketOpen: usEngine.calendar.isOpen(),
    openPositions: usEngine.openPositions().length,
    pnlTodayUsd: usEngine.todayPnl(),
  };
}

// ───────────────────────────── refused entries ─────────────────────────────

const refusedStore = new RefusedStore(sql);
/** Refusals of the last 30 days, graded in place as their outcome becomes known. */
let refusedRows: RefusedEntry[] = [];
const REFUSED_WINDOW_MS = 30 * 86_400_000;

async function loadRefused(): Promise<void> {
  try {
    refusedRows = await refusedStore.since(clock.ms() - REFUSED_WINDOW_MS);
  } catch (e) {
    console.warn('[refused] not loaded:', e instanceof Error ? e.message : e);
  }
}

/** Keep the first refusal per broker, stock, side and strategy each day: repeats would weight one setup many times. */
function recordRefused(engine: EngineUnit, broker: BrokerId, a: LiveAnalysis, s: LiveSetup, outcome: 'REJECTED' | 'AI_BLOCKED', detail: string, review?: 'REVIEW_CONFIRM' | 'REVIEW_OTHER'): void {
  const today = istDateKey(clock.now());
  const dup = refusedRows.some((r) => r.broker === broker && r.symbol === a.symbol && r.side === s.side
    && r.strategyId === s.primaryStrategyId && isReview(r) === (review !== undefined) && istDateKey(new Date(r.at)) === today);
  if (dup) return;
  const row: RefusedEntry = {
    at: clock.ms(), engine: engine.id, broker, symbol: a.symbol, instrumentKey: a.instrumentKey, side: s.side,
    strategyId: s.primaryStrategyId, entry: s.entry, stop: s.stopLoss, target: s.target,
    reason: review ?? refusedReason(outcome, detail), detail, outcomeR: null, outcome: null,
  };
  refusedRows.push(row);
  void refusedStore.add(row)
    .then((id) => { (row as { id?: number }).id = id; })
    .catch((e) => console.warn('[refused] not saved:', e instanceof Error ? e.message : e));
}

/** Grade today's open refusals on the engine's own 5-min bars (stop first when one bar spans both). */
function gradeRefusals(): void {
  const now = clock.ms();
  const today = istDateKey(clock.now());
  const squareOff = new Date(`${today}T15:05:00+05:30`).getTime();
  refusedRows = refusedRows.filter((r) => r.at >= now - REFUSED_WINDOW_MS);
  for (const r of refusedRows) {
    if (r.outcomeR !== null || r.id === undefined || istDateKey(new Date(r.at)) !== today) continue;
    const bars = mergedIntradayFor(r.instrumentKey).filter((b) => istDateKey(new Date(b.ts)) === today);
    const g = gradeRefused(r, bars, squareOff, now);
    if (!g) continue;
    r.outcomeR = g.outcomeR;
    r.outcome = g.outcome;
    void refusedStore.settle(r.id, g.outcomeR, g.outcome).catch((e) => console.warn('[refused] not graded:', e instanceof Error ? e.message : e));
  }
}

const powerView = () => ({
  equity: equity?.powerStatus() ?? 'ON',
  fno: fno?.powerStatus() ?? 'ON',
  us: usEngine.status(),
});

const FNO_AUTO_REFRESH_MS = 10 * 60_000;
const MAX_EFFECTIVE_FNO_SYMBOLS = 25;
const fnoAutoUniverse = {
  picks: [] as FnoAutoPick[],
  refreshedAt: null as number | null,
  attemptedAt: 0,
  scanned: 0,
  error: null as string | null,
  running: false,
};

const fnoAutoUniverseView = () => ({
  enabled: fno?.fnoConfig.autoUniverse ?? true,
  size: fno?.fnoConfig.autoUniverseSize ?? 6,
  picks: fnoAutoUniverse.picks,
  refreshedAt: fnoAutoUniverse.refreshedAt,
  scanned: fnoAutoUniverse.scanned,
  error: fnoAutoUniverse.error,
  /** F&O stocks of the share scan that PAPER looks at besides the desk's own. */
  followed: fnoDesk.wide.size,
});

const restBudgetPct = (): number => heavyBudgetPct(client.http.limiterStats(), CANDLE_CHAIN_LIMITS.per30Min);

/** Active F&O underlyings = user-pinned + currently held open F&O positions + auto-picked F&O stocks (capped at 25). */
function effectiveFnoSymbols(): string[] {
  const pinned = fno.fnoConfig.symbols;
  const held = fno.trader.live().map((p) => p.underlyingSymbol).filter((s): s is string => Boolean(s));
  const auto = fno.fnoConfig.autoUniverse ? fnoAutoUniverse.picks.map((p) => p.symbol) : [];
  return [...new Set([...pinned, ...held, ...auto])].slice(0, MAX_EFFECTIVE_FNO_SYMBOLS);
}

/**
 * F&O PAPER also looks for setups in every F&O stock the share scan follows (`wideUniverse`): of 1,727 setups that passed
 * the rules in three years, 71 were in the 12 busiest stocks. Their candles and prices are here already; the option chain
 * is fetched when a setup passes. LIVE F&O keeps to the desk's own list.
 */
function syncWideFno(): void {
  const on = fno.fnoConfig.wideUniverse && fno.fnoConfig.deskEnabled && fno.fnoConfig.instrument === 'OPTIONS'
    && !fno.isLive() && fno.power !== 'OFF' && equity.power !== 'OFF';
  const before = fnoDesk.wide.size;
  const symbols = on
    ? fnoDesk.availableUnderlyings().filter((u) => u.underlyingType === 'EQUITY' && watchlist.has(u.underlyingKey)).map((u) => u.symbol)
    : [];
  for (const key of fnoDesk.setWide(symbols)) {
    fnoAnalyzer.evict(key);
    shadowAnalyzers.fno.evict(key);
  }
  if (fnoDesk.wide.size !== before) console.log(`[fno-universe] ${fnoDesk.wide.size} more F&O stocks looked at, from the share scan`);
}

/**
 * Scan all ~180 NSE F&O equity underlyings in a single batched Upstox quote call
 * every 10 minutes and watch those with the most money traded and a day move under 3% alongside pinned symbols.
 */
async function refreshFnoAutoUniverse(): Promise<void> {
  if (fnoAutoUniverse.running) return;
  if (!fno.fnoConfig.deskEnabled || !fno.fnoConfig.autoUniverse || fno.fnoConfig.autoUniverseSize <= 0) {
    const had = fnoAutoUniverse.picks.length > 0;
    fnoAutoUniverse.picks = [];
    if (had) void syncFnoDeskFromConfig();
    return;
  }
  if (fnoDesk.universe === null) return;
  fnoAutoUniverse.running = true;
  fnoAutoUniverse.attemptedAt = clock.ms();
  try {
    const all = fnoDesk.availableUnderlyings();
    const eqUnderlyings = all.filter((u) => u.underlyingType === 'EQUITY');
    const keys = eqUnderlyings.map((u) => u.underlyingKey);
    const quotes = new Map<string, FnoQuoteSample>();
    for (let i = 0; i < keys.length; i += QUOTE_BATCH) {
      const res = await client.quotes(keys.slice(i, i + QUOTE_BATCH));
      if (!res.ok) {
        fnoAutoUniverse.error = res.error.message;
        return;
      }
      for (const q of res.value) {
        const prevClose = q.net_change != null ? q.last_price - q.net_change : q.ohlc?.close;
        quotes.set(q.instrument_token, {
          ltp: q.last_price,
          ...(typeof prevClose === 'number' ? { prevClose } : {}),
          volume: q.volume ?? 0,
          ...(q.depth?.buy?.[0]?.price ? { bid: q.depth.buy[0].price } : {}),
          ...(q.depth?.sell?.[0]?.price ? { ask: q.depth.sell[0].price } : {}),
        });
      }
    }
    const pinnedSet = new Set(fno.fnoConfig.symbols);
    const heldSet = new Set(fno.trader.live().map((p) => p.underlyingSymbol).filter((s): s is string => Boolean(s)));
    const exclude = new Set([...pinnedSet, ...heldSet]);
    const room = Math.max(0, MAX_EFFECTIVE_FNO_SYMBOLS - exclude.size);
    const limit = Math.min(fno.fnoConfig.autoUniverseSize, room);
    const mins = istMinutes(clock.now());
    const minTurnoverCr = mins < SESSION.OPEN + 30 ? 5 : 15;
    const picked = pickFnoAutoUnderlyings(all, quotes, {
      exclude,
      limit,
      minTurnoverCr,
      maxSpreadPct: 0.35,
    });
    const prevSig = fnoAutoUniverse.picks.map((p) => p.symbol).join(',');
    const nextSig = picked.map((p) => p.symbol).join(',');
    fnoAutoUniverse.picks = picked;
    fnoAutoUniverse.scanned = eqUnderlyings.length;
    fnoAutoUniverse.refreshedAt = clock.ms();
    fnoAutoUniverse.error = null;
    if (prevSig !== nextSig) {
      console.log(`[fno-universe] picked ${picked.length} from ${eqUnderlyings.length} F&O stocks: ${picked.map((p) => `${p.symbol}(${p.changePct >= 0 ? '+' : ''}${p.changePct}%)`).join(', ') || 'none'}`);
      await syncFnoDeskFromConfig();
    }
  } catch (e) {
    fnoAutoUniverse.error = e instanceof Error ? e.message : String(e);
  } finally {
    fnoAutoUniverse.running = false;
  }
}

/** Push `fno.fnoConfig` live into FnoDesk, loading master/chains and subscribing new underlyings as needed. */
async function syncFnoDeskFromConfig(): Promise<string | null> {
  const fc = fno.fnoConfig;
  const prevKeys = new Set(fnoDesk.feedKeys());
  fnoDesk.updateSettings({
    symbols: effectiveFnoSymbols(),
    instrument: fc.instrument,
    minDte: fc.minDte,
    refreshMs: fc.chainRefreshSec * 1000,
    plan: {
      ...DEFAULT_OPTION_PLAN,
      trail: fc.trail,
      maxPremiumLossPct: fc.maxPremiumLossPct,
      minPremiumLossPct: fc.minPremiumLossPct,
      maxIv: fc.maxIv,
      maxThetaPctPerDay: fc.maxThetaPctPerDay,
      vetoBiasScore: fc.vetoBiasScore,
      strike: {
        ...DEFAULT_STRIKE_PARAMS,
        targetDelta: fc.targetDelta,
        maxSpreadPct: fc.maxSpreadPct,
      },
    },
  });
  if (fc.deskEnabled && fnoDesk.universe === null) {
    try {
      await fnoDesk.init(masterContracts ?? undefined);
    } catch (e) {
      fno.fnoConfig = { ...fno.fnoConfig, deskEnabled: false };
      return `could not load F&O instrument master: ${e instanceof Error ? e.message : e}`;
    }
  }
  if (fc.deskEnabled) {
    const keys = fnoDesk.feedKeys();
    const nextSet = new Set(keys);
    if (keys.length > 0 && feed.isConnected) feed.subscribe(keys, 'full');
    const dropped = [...prevKeys].filter(
      (k) => !nextSet.has(k) && !watchlist.has(k) && !equity.trader.holdsAny(k) && !fno.trader.holdsAny(k)
        && shared.focus?.instrumentKey !== k && shared.singleTarget?.instrumentKey !== k,
    );
    if (dropped.length > 0 && feed.isConnected) feed.unsubscribe(dropped);
    void fnoDesk.refreshAll({ pauseMs: 120, shouldContinue: () => restBudgetPct() < 85 });
    void warmMissingCandles();
  }
  syncWideFno();
  // Prune stale setups from removed F&O underlyings so they disappear immediately from live analysis.
  const activeFnoKeys = new Set([...fnoDesk.states.values(), ...fnoDesk.wide.values()].map((d) => d.signalKey).filter(Boolean));
  for (const key of [...fnoAnalyzer.results.keys()]) {
    if (!activeFnoKeys.has(key)) fnoAnalyzer.evict(key);
  }
  for (const key of [...shadowAnalyzers.fno.results.keys()]) {
    if (!activeFnoKeys.has(key)) shadowAnalyzers.fno.evict(key);
  }
  return null;
}

/**
 * Load or unload the F&O desk (instrument master, option chains, feed keys).
 */
async function setFnoDesk(on: boolean): Promise<string | null> {
  fno.fnoConfig = { ...fno.fnoConfig, deskEnabled: on };
  const err = await syncFnoDeskFromConfig();
  if (err) return err;
  if (!on) fno.auto = { ...fno.auto, enabled: false };
  return null;
}

/** Put a stock on the live watchlist: streamed, analysed every cycle, eligible for autonomous entries. */
async function addToWatchlist(symbol: string): Promise<string | null> {
  const eq = resolveEquity(symbol);
  if (!eq) return `${symbol} not found among NSE equities${equities.length === 0 ? ' (instrument master not loaded)' : ''}`;
  if (watchlistExtra.has(eq.instrumentKey) || DEFAULT_UNIVERSE.some((u) => u.instrumentKey === eq.instrumentKey)) return null;
  if (watchlistExtra.size >= MAX_WATCHLIST_EXTRA) return `live watchlist is full (${MAX_WATCHLIST_EXTRA} added stocks) — remove one first`;
  const item = { ...eq, name: equities.find((e) => e.instrumentKey === eq.instrumentKey)?.name ?? eq.symbol };
  watchlistExtra.set(eq.instrumentKey, item);
  // An auto pick is already streamed and loaded; adding it by hand only keeps it.
  if (watchlist.has(eq.instrumentKey)) return null;
  addWatch(item);
  feed.subscribe([eq.instrumentKey], 'full');
  await loadCandles(eq.instrumentKey);
  return null;
}

function removeFromWatchlist(symbol: string): string | null {
  const item = [...watchlistExtra.values()].find((w) => w.symbol === symbol);
  if (!item) return DEFAULT_UNIVERSE.some((u) => u.symbol === symbol) ? `${symbol} is in the default universe` : `${symbol} is not on the watchlist`;
  watchlistExtra.delete(item.instrumentKey);
  watchlist.delete(item.instrumentKey);
  intradayFetchedDay.delete(item.instrumentKey);
  equityAnalyzer.evict(item.instrumentKey);
  shadowAnalyzers.equity.evict(item.instrumentKey);
  mergedIntradayCache.delete(item.instrumentKey);
  // Keep streaming what something else still needs a price for (any broker or active F&O underlying).
  const needed = equity.trader.holdsAny(item.instrumentKey) || fno.trader.holdsAny(item.instrumentKey)
    || fnoDesk.feedKeys().includes(item.instrumentKey)
    || shared.focus?.instrumentKey === item.instrumentKey || shared.singleTarget?.instrumentKey === item.instrumentKey;
  if (!needed) feed.unsubscribe([item.instrumentKey]);
  return null;
}

const autoUniverseView = () => ({
  enabled: equity?.auto.autoUniverse ?? true,
  picks: [...autoPicks.values()].map((p) => p.symbol),
  refreshedAt: autoUniverse.refreshedAt,
  scanned: autoUniverse.scanned,
  error: autoUniverse.error,
  trouble: finderTroubleNow(),
});

/** When the finder runs: from 09:00 (owner, 31 Dec 2026), so the stocks and their candles are ready at the open; until 14:45 in LIVE, 15:05 in PAPER. */
const finderWindow = (): readonly [number, number] => [FINDER_FROM, equity.isLive() ? SESSION.ENTRY_END : SESSION.SQUARE_OFF];

function finderTroubleNow(): string | null {
  if (!equity) return null;
  const mins = istMinutes(clock.now());
  const [from, to] = finderWindow();
  return finderTrouble({
    on: equity.auto.autoUniverse && equity.power !== 'OFF' && !nse.closedReason() && mins >= from && mins < to,
    now: clock.ms(), refreshedAt: autoUniverse.refreshedAt, windowOpenedAt: clock.ms() - (mins - from) * 60_000,
    startedAt: shared.startedAt, error: autoUniverse.error,
  });
}

/** Keep the last list, try again in a minute, and write each new cause to the history once. */
function finderFailed(why: string): void {
  if (autoUniverse.error !== why) history.scanFailed('equity', why);
  autoUniverse.error = why;
  autoUniverse.attemptedAt = clock.ms() - finderEveryMs(istMinutes(clock.now())) + AUTO_UNIVERSE_RETRY_MS;
  console.error('[universe]', why);
}

/** Stop analysing an auto pick, unless the default universe or the user also lists it. */
function dropAutoPick(key: string): void {
  autoPicks.delete(key);
  scanMisses.delete(key);
  scanHeld.delete(key);
  if (watchlistExtra.has(key) || DEFAULT_UNIVERSE.some((u) => u.instrumentKey === key)) return;
  intradayFetchedDay.delete(key);
  watchlist.delete(key);
  equityAnalyzer.evict(key);
  shadowAnalyzers.equity.evict(key);
  mergedIntradayCache.delete(key);
  const needed = equity.trader.holdsAny(key) || fno.trader.holdsAny(key)
    || fnoDesk.feedKeys().includes(key)
    || shared.focus?.instrumentKey === key || shared.singleTarget?.instrumentKey === key;
  if (!needed) feed.unsubscribe([key]);
}

/** Looks in a row at which a followed stock had no place on the list (`nextPicks`). */
const scanMisses = new Map<string, number>();
/** Followed stocks the last look would not have picked, and why: watched, not traded. `until`: from then on it may. */
const scanHeld = new Map<string, { readonly why: string; readonly until: number | null }>();
/** Instrument keys Upstox allows for intraday; null until the list has loaded, and then nothing is refused for it. */
let intradayKeys: ReadonlySet<string> | null = null;
const NOT_INTRADAY = 'Upstox does not allow intraday trades in this stock';

const TURNOVER_KEY = 'scan:turnover';
let turnoverDays: TurnoverDays = {};
let turnoverTriedAt = 0;

/** Once after each session: what every stock traded, so tomorrow's scan knows who is usually liquid. */
async function recordTurnover(): Promise<void> {
  const mins = istMinutes(clock.now());
  const today = istDateKey(clock.now());
  if (mins < SESSION.CLOSE + 10 || turnoverDays[today] || nse.closedReason() || clock.ms() - turnoverTriedAt < 10 * 60_000) return;
  turnoverTriedAt = clock.ms();
  if (equities.length === 0 && !(await loadMaster())) return;
  const quotes = await allQuotes(equities.filter(isCompanyShare));
  if (quotes.length < 500) throw new Error(`only ${quotes.length} quotes`);
  turnoverDays = addTurnoverDay(turnoverDays, today, quotes);
  await settingsStore.set(TURNOVER_KEY, turnoverDays);
  console.log(`[universe] turnover of ${today} kept: ${Object.values(turnoverDays[today]!).filter((cr) => cr >= equity.auto.autoUniverseMinTurnoverCr).length} stocks traded ₹${equity.auto.autoUniverseMinTurnoverCr} Cr or more`);
}

/** Why the scan follows this stock but it may not be traded now, or null. */
function stockBlock(symbol: string, minutesIst: number | undefined): string | null {
  for (const [key, held] of scanHeld) {
    const w = watchlist.get(key);
    if (w?.symbol === symbol) return held.until !== null && (minutesIst ?? 0) >= held.until ? null : held.why;
  }
  if (intradayKeys) for (const [key, w] of watchlist) if (w.symbol === symbol) return key.startsWith('NSE_EQ|') && !intradayKeys.has(key) ? NOT_INTRADAY : null;
  return null;
}

let masterAttemptAt = 0;
const MASTER_RETRY_MS = AUTO_UNIVERSE_RETRY_MS;

/**
 * One download serves the scan universe, the focus lookup and the F&O desk.
 * Retried by the universe refresh (at most every minute) until it succeeds.
 */
async function loadMaster(): Promise<boolean> {
  if (clock.ms() - masterAttemptAt < MASTER_RETRY_MS) return false;
  masterAttemptAt = clock.ms();
  try {
    const rows = await fetchMasterRows();
    const parsed = parseEquities(rows);
    if (parsed.length > 0) {
      equities = parsed;
      equityTicks = new Map(parsed.flatMap((e) => (e.tickPaise ? [[e.instrumentKey, e.tickPaise] as const] : [])));
      masterDay = istDateKey(clock.now());
      // The exchange's name for a share wins over ours: Axis Bank ran as KOTAKBANK until 24 Dec 2026.
      for (const e of parsed) {
        const w = watchlist.get(e.instrumentKey);
        if (!w || w.symbol === e.symbol) continue;
        console.warn(`[master] ${e.instrumentKey} is ${e.symbol}, not ${w.symbol} — relabelled`);
        Object.assign(w, { symbol: e.symbol, name: e.name });
      }
    }
    masterContracts = parseMaster(rows);
    await fetchMasterRows(NSE_INTRADAY_URL).then((r) => {
      const keys = parseIntradayKeys(r);
      if (keys.size < 500) throw new Error(`only ${keys.size} stocks`);
      intradayKeys = keys;
      console.log(`[master] ${keys.size} stocks allowed for intraday`);
    }).catch((e) => console.warn(`[master] intraday list not loaded, ${intradayKeys ? 'the last one stays' : 'no stock is refused for it'}:`, e instanceof Error ? e.message : e));
    console.log(`[master] ${equities.length} NSE equities, ${masterContracts.length} F&O contracts`);
    return equities.length > 0;
  } catch (e) {
    console.error('[master] instrument master failed to load — scanner and focus lookup unavailable:', e instanceof Error ? e.message : e);
    return false;
  }
}

/**
 * Company shares only. ETFs (INF… fund-unit ISINs) share the EQ series, but a gold or index ETF tracks something else
 * entirely, is mostly not allowed intraday at Upstox, and its steady turnover crowds the movers list.
 */
const isCompanyShare = (e: EquityInstrument): boolean => (e.isin ?? e.instrumentKey.split('|')[1] ?? '').startsWith('INE');

/** One quote for each of these stocks; a failed call throws. */
async function allQuotes(stocks: readonly EquityInstrument[]): Promise<QuoteLite[]> {
  const quotes: QuoteLite[] = [];
  for (let i = 0; i < stocks.length; i += QUOTE_BATCH) {
    const batch = stocks.slice(i, i + QUOTE_BATCH);
    const byKey = new Map(batch.map((e) => [e.instrumentKey, e]));
    const r = await client.quotes(batch.map((e) => e.instrumentKey));
    if (!r.ok) throw new Error(`quotes: ${r.error.message}`);
    for (const q of r.value) {
      const eq = byKey.get(q.instrument_token);
      if (!eq || !(q.last_price > 0)) continue;
      quotes.push({
        instrumentKey: q.instrument_token, symbol: eq.symbol, name: eq.name, ltp: q.last_price,
        open: q.ohlc?.open ?? q.last_price, high: q.ohlc?.high ?? q.last_price, low: q.ohlc?.low ?? q.last_price,
        // The quote's ohlc.close is the LTP intraday; net_change is vs the previous close.
        prevClose: q.last_price - (q.net_change ?? 0),
        volume: q.volume ?? 0,
        bid: q.depth?.buy?.[0]?.price ?? 0,
        ask: q.depth?.sell?.[0]?.price ?? 0,
        ...(q.upper_circuit_limit ? { upperCircuit: q.upper_circuit_limit } : {}),
        ...(q.lower_circuit_limit ? { lowerCircuit: q.lower_circuit_limit } : {}),
      });
    }
  }
  return quotes;
}

/**
 * Re-pick the day's movers from every NSE EQ-series stock: one batch-quote
 * pass (~5 calls), `pickUniverse`, then candles only for stocks new to the
 * watchlist. Driven by the Equity EngineUnit's config.
 */
async function refreshAutoUniverse(): Promise<void> {
  if (!equity.auto.autoUniverse) {
    for (const key of [...autoPicks.keys()]) dropAutoPick(key);
    return;
  }
  if (autoUniverse.busy) return;
  // A failed boot download must not leave the whole day on the 11 default large caps.
  if (masterDay !== istDateKey(clock.now()) && !(await loadMaster()) && equities.length === 0) {
    finderFailed('the list of NSE stocks could not be downloaded');
    return;
  }
  autoUniverse.busy = true;
  autoUniverse.attemptedAt = clock.ms();
  const stocks = equities.filter(isCompanyShare);
  try {
    const quotes = await allQuotes(stocks);

    const mins = istMinutes(clock.now());
    const preOpen = mins < SESSION.OPEN;
    // Refresh live NSE sector peer breadth for zero extra API calls from the 2,440+ quotes just fetched.
    if (!preOpen) sectorBreadthMap = computeSectorBreadth(quotes, sectorOf);

    // A stock whose one share the per-trade ceiling (or the budget) cannot buy is not a candidate; PAPER has no spend cap.
    const affordable = equity.isLive()
      ? Math.min(equity.limits.maxSpendPerTrade, equity.sizing.mode === 'FIXED_BUDGET' ? equity.sizing.budget : Infinity)
      : Infinity;
    const size = equity.auto.autoUniverseSize;
    const rules: UniversePickOptions = {
      size: size * 2,
      // Before 09:15 a quote holds the pre-open auction (or, before it, yesterday): its few trades show who is active.
      minTurnoverCr: preOpen ? PREOPEN_MIN_TURNOVER_CR : equity.auto.autoUniverseMinTurnoverCr,
      minPrice: equity.auto.minPrice,
      maxPrice: equity.auto.maxPrice > 0 && equity.auto.maxPrice < 500000 ? Math.min(equity.auto.maxPrice, affordable) : affordable,
      side: equity.auto.tradeSide,
      sessionMinutes: mins,
      maxSpreadPct: preOpen ? 0 : equity.auto.maxSpreadPct,
      multiBucket: true,
      // Big movers (CUPID, SWIGGY, SJVN on 15 Dec) come in too: PAPER trades them to
      // learn, LIVE still refuses a jumpy day (JUMPY_DAY). Circuit-hugging stocks stay out.
      maxChangePct: UNIVERSE_MAX_MOVE_PCT,
      maxRangePct: UNIVERSE_MAX_MOVE_PCT,
      fillLiquid: true,
    };
    // Usually liquid stocks are followed from the first look; they are traded on today's turnover until 10:00 (`scanHeld`).
    const usualCr = usualTurnover(turnoverDays, istDateKey(clock.now()));
    const usual = { cr: (key: string) => usualCr.get(key), minCr: equity.auto.autoUniverseMinTurnoverCr };
    const followRules: UniversePickOptions = { ...rules, usual: { ...usual, fromMin: 0 } };
    const tradeRules: UniversePickOptions = { ...rules, usual: { ...usual, fromMin: USUAL_TURNOVER_FROM } };
    const mayTrade = intradayKeys === null ? quotes : quotes.filter((q) => intradayKeys!.has(q.instrumentKey));
    const ranked = pickUniverse(mayTrade, followRules);
    const { picks, drop } = nextPicks(ranked, new Set(autoPicks.keys()), size, mins, scanMisses);
    for (const key of drop) dropAutoPick(key);
    const fresh: string[] = [];
    for (const q of picks) {
      const item = { instrumentKey: q.instrumentKey, symbol: q.symbol, name: q.name };
      autoPicks.set(q.instrumentKey, item);
      const known = watchlist.get(q.instrumentKey);
      if (known) {
        // Watched since before the open, or while ticks were missed: the exchange's own open and range are the right ones.
        if (!preOpen && q.open > 0) known.open = q.open;
        if (!preOpen && q.high > 0) known.high = Math.max(known.high, q.high);
        if (!preOpen && q.low > 0) known.low = known.low > 0 ? Math.min(known.low, q.low) : q.low;
        continue;
      }
      addWatch(item);
      Object.assign(watchlist.get(q.instrumentKey)!, {
        // Before 09:15 the range is not today's: it starts at 0 and the session's ticks build it.
        ltp: q.ltp, ...(preOpen ? { open: 0, high: 0, low: 0 } : { open: q.open, high: q.high, low: q.low }), close: q.prevClose, volume: q.volume,
        changePct: q.prevClose > 0 ? ((q.ltp - q.prevClose) / q.prevClose) * 100 : 0,
        lastUpdated: clock.ms(),
      });
      lastLtp.set(q.instrumentKey, q.ltp);
      lastTickByKey.set(q.instrumentKey, clock.ms());
      fresh.push(q.instrumentKey);
    }
    if (fresh.length > 0 && feed.isConnected) feed.subscribe(fresh, 'full');
    void warmMissingCandles();
    scanHeld.clear();
    if (!preOpen) {
      for (const q of quotes) {
        if (!autoPicks.has(q.instrumentKey) || watchlistExtra.has(q.instrumentKey) || DEFAULT_UNIVERSE.some((u) => u.instrumentKey === q.instrumentKey)) continue;
        const why = pickBlocker(q, tradeRules);
        if (why) scanHeld.set(q.instrumentKey, { why: `followed, not traded now: ${why}`, until: pickBlocker(q, followRules) === null ? USUAL_TURNOVER_FROM : null });
      }
    }

    if (!preOpen) history.leftOut('equity', quotes.filter((q) => (Math.abs(changePct(q)) >= BIG_MOVE_PCT || (usualCr.get(q.instrumentKey) ?? 0) >= 2 * usual.minCr) && !autoPicks.has(q.instrumentKey) && !watchlist.has(q.instrumentKey)).map((q) => ({
      symbol: q.symbol,
      reason: intradayKeys && !intradayKeys.has(q.instrumentKey) ? NOT_INTRADAY : pickBlocker(q, followRules) ?? `the list is full (${size} stocks)`,
      data: { changePct: Math.round(changePct(q) * 100) / 100, price: q.ltp, turnoverCr: Math.round(turnoverCr(q) * 10) / 10, volume: q.volume, bid: q.bid ?? null, ask: q.ask ?? null, upperCircuit: q.upperCircuit ?? null, lowerCircuit: q.lowerCircuit ?? null },
    })));

    Object.assign(autoUniverse, { refreshedAt: clock.ms(), scanned: quotes.length, error: null });
    console.log(`[universe] ${autoPicks.size} followed, ${scanHeld.size} of them not traded now; ${picks.length} picks from ${quotes.length} quotes (+${fresh.length} new): ${picks.map((q) => q.symbol).join(', ')}`);
  } catch (e) {
    finderFailed(e instanceof Error ? e.message : String(e));
  } finally {
    autoUniverse.busy = false;
  }
}

/** Each strategy's recent record split by LIVE vs PAPER so mixed-mode engines evaluate accurately. */
let strategyRecordsLive = new Map<string, StrategyRecord>();
let strategyRecordsPaper = new Map<string, StrategyRecord>();
/**
 * Each strategy's combined PAPER + LIVE record — the ranking and learned targets
 * draw from both modes, split across cash Intraday, cash Swing, and F&O.
 */
let rankingRecords: Record<RankCategory, Map<string, StrategyRecord>> = {
  INTRADAY: new Map(), SWING: new Map(), FNO: new Map(),
};
let recentTradeAnalyses: TradeLogEntry[] = [];
/** Target learned from every intraday PAPER + LIVE trade: LIVE's target for a strategy with too few of its own. */
let pooledTargetR: number | null = null;
/** Whether each LIVE filter's blocked PAPER trades did worse than the rest. */
let filterStudyRows: FilterStudyRow[] = [];
/** Closed equity trades by Claude's verdict at entry. */
let claudeStudyRows: ClaudeStudyRow[] = [];
/** The same, over trades LIVE's other filters would have taken: what Claude would decide in LIVE. */
let claudeStudyLiveRows: ClaudeStudyRow[] = [];
/** How LIVE-eligible cash intraday entries did by half-hour of entry; weak slots pause LIVE (`slotFilter`). */
let slotStudyRows: SlotStudyRow[] = [];
/** Recent LIVE-eligible trades the slot study weighs, so a slot that recovers reopens. */
const SLOT_STUDY_WINDOW = 300;
/** Rolling window per strategy: recent behaviour matters more than last quarter's. */
const RECORD_WINDOW = 50;
/** Trades the pooled target needs, across all strategies. */
const POOLED_TARGET_MIN_TRADES = 30;

const excursionsOf = (entries: readonly TradeLogEntry[]): ExcursionSample[] => entries.flatMap((t) => {
  const riskRs = Math.abs(t.plannedEntry - t.stopLoss) * t.quantity;
  return t.style === 'INTRADAY' && t.mfeR !== null && riskRs > 0
    ? [{ rMultiple: t.rMultiple!, mfeR: t.mfeR, costR: t.charges / riskRs }]
    : [];
});

const learnTarget = (entries: readonly TradeLogEntry[], minTrades?: number): number | null => {
  const minRR = equity?.auto.minRewardRisk ?? 1.7;
  const targetR = equity?.auto.targetR ?? 1.9;
  return learnedTargetR(excursionsOf(entries), minRR, targetR, minTrades);
};

function summarizeStrategyTrades(entries: readonly TradeLogEntry[]): StrategyRecord {
  const n = entries.length;
  const rs = entries.map((t) => t.rMultiple!);
  const expectancyR = Math.round((rs.reduce((a, r) => a + r, 0) / n) * 1000) / 1000;
  // Spread, worst trade and recent form feed the composite rank score (SQN, tail risk, form).
  const mean = rs.reduce((a, r) => a + r, 0) / n;
  const stdR = n > 1 ? Math.round(Math.sqrt(rs.reduce((a, r) => a + (r - mean) ** 2, 0) / (n - 1)) * 1000) / 1000 : null;
  const worstR = Math.round(Math.min(...rs) * 100) / 100;
  const recent = rs.slice(0, 10); // newest first
  const recentExpectancyR = Math.round((recent.reduce((a, r) => a + r, 0) / recent.length) * 1000) / 1000;
  let wins = 0;
  let grossWinR = 0;
  let grossLossR = 0;
  let targetHits = 0;
  const mfes: number[] = [];
  const captures: number[] = [];
  const findingCounts = new Map<string, number>();

  for (const t of entries) {
    const a = t.analysis ?? analyzeClosedTrade(t);
    if (a.successful) wins++;
    const r = t.rMultiple!;
    if (r > 0) grossWinR += r;
    else if (r < 0) grossLossR += Math.abs(r);
    if (t.exitReason === 'TARGET') targetHits++;
    if (t.mfeR !== null) mfes.push(t.mfeR);
    if (a.captureRatio !== null) captures.push(a.captureRatio);
    for (const f of a.findings) {
      if (f === 'CLEAN_WIN' || f === 'CLEAN_TARGET_HIT') continue;
      findingCounts.set(f, (findingCounts.get(f) ?? 0) + 1);
    }
  }

  let equityR = 0;
  let peakR = 0;
  let maxDrawdownR = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    equityR += entries[i]!.rMultiple!;
    if (equityR > peakR) peakR = equityR;
    maxDrawdownR = Math.max(maxDrawdownR, peakR - equityR);
  }

  // Bayesian / Laplace shrinkage (+1R pseudo-win / +1R pseudo-loss) prevents 1-trade zero-loss
  // strategies from getting a synthetic PF=3.00 that outranks 15-trade proven compounders, while
  // preserving PF > 1.0 whenever grossWinR > grossLossR (expectancyR > 0) and converging cleanly as n grows.
  const profitFactor = Math.min(5, Math.round(((grossWinR + 1) / (grossLossR + 1)) * 100) / 100);
  const topFinding = [...findingCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const liveTrades = entries.filter((t) => t.mode === 'LIVE').length;

  return {
    trades: n,
    paperTrades: n - liveTrades,
    liveTrades,
    wins,
    winRatePct: Math.round((wins / n) * 1000) / 10,
    expectancyR,
    profitFactor,
    maxDrawdownR: Math.round(maxDrawdownR * 100) / 100,
    avgMfeR: mfes.length ? Math.round((mfes.reduce((a, x) => a + x, 0) / mfes.length) * 100) / 100 : 0,
    avgCaptureRatio: captures.length ? Math.round((captures.reduce((a, x) => a + x, 0) / captures.length) * 100) / 100 : null,
    targetHitRatePct: Math.round((targetHits / n) * 1000) / 10,
    topFinding,
    learnedTargetR: learnTarget(entries),
    stdR,
    worstR,
    recentExpectancyR,
  };
}

async function refreshStrategyRecords(): Promise<void> {
  const recent = await memory.recent(1000);
  const all = recent.filter((t) => t.strategyId && t.rMultiple !== null && !isOperatorExit(t.exitReason));
  recentTradeAnalyses = recent.slice(0, 25);
  const tradeStopPct = (t: TradeLogEntry): number | null => {
    const entry = t.entryPrice ?? t.plannedEntry;
    return entry > 0 && t.stopLoss > 0 ? (Math.abs(entry - t.stopLoss) / entry) * 100 : null;
  };
  const tradeMeta = (t: TradeLogEntry) => ({ style: t.style, segment: t.segment, stopPct: tradeStopPct(t) });
  const recordsOf = (filter: { liveOnly?: boolean; style?: 'INTRADAY' | 'SWING'; segment?: 'EQ' | 'FO'; rankFor?: AutoConfig }): Map<string, StrategyRecord> => {
    const by = new Map<string, TradeLogEntry[]>();
    for (const t of all) {
      if (filter.liveOnly !== undefined && (t.mode === 'LIVE') !== filter.liveOnly) continue;
      if (filter.style && t.style !== filter.style) continue;
      if (filter.segment && t.segment !== filter.segment) continue;
      if (filter.rankFor && !rankEligible(t.paperSkipped, filter.rankFor, tradeMeta(t))) continue;
      const list = by.get(t.strategyId!) ?? [];
      if (list.length < RECORD_WINDOW) list.push(t); // newest first
      by.set(t.strategyId!, list);
    }
    return new Map([...by].map(([id, list]) => [id, summarizeStrategyTrades(list)]));
  };
  strategyRecordsLive = recordsOf({ liveOnly: true });
  strategyRecordsPaper = recordsOf({ liveOnly: false });
  // The LIVE ranking counts only trades each engine's LIVE filters would have taken.
  rankingRecords = {
    INTRADAY: recordsOf({ style: 'INTRADAY', segment: 'EQ', ...(equity ? { rankFor: equity.auto } : {}) }),
    SWING: recordsOf({ style: 'SWING', segment: 'EQ', ...(equity ? { rankFor: equity.auto } : {}) }),
    FNO: recordsOf({ segment: 'FO', ...(fno ? { rankFor: fno.auto } : {}) }),
  };
  const intradayTrades = all.filter((t) => t.style === 'INTRADAY' && t.segment !== 'FO');
  // Learn LIVE's pooled fallback target strictly from LIVE-eligible trades so aggressive PAPER skips never skew LIVE targets.
  const eligibleIntraday = equity ? intradayTrades.filter((t) => rankEligible(t.paperSkipped, equity.auto, tradeMeta(t))) : intradayTrades;
  pooledTargetR = learnTarget(eligibleIntraday.slice(0, RECORD_WINDOW * 4), POOLED_TARGET_MIN_TRADES);
  const paperIntraday = intradayTrades.filter((t) => t.mode !== 'LIVE');
  const currentMinStop = equity?.auto.minStopPct ?? 0;
  filterStudyRows = filterStudy(paperIntraday.map((t) => {
    const sp = tradeStopPct(t);
    const tags = t.paperSkipped ?? [];
    const effectiveTags = currentMinStop > 0 && sp !== null && sp + 1e-9 < currentMinStop && !tags.includes('STOP_FLOOR')
      ? [...tags, 'STOP_FLOOR']
      : tags;
    return { rMultiple: t.rMultiple!, paperSkipped: effectiveTags };
  }));
  const claudeTrades = all.filter((t) => t.segment === 'EQ' && t.rMultiple !== null && t.claudeVerdict);
  const asClaudeRow = (t: TradeLogEntry) => ({ rMultiple: t.rMultiple!, netPnl: t.netPnl, claudeVerdict: t.claudeVerdict ?? null });
  claudeStudyRows = claudeStudy(claudeTrades.map(asClaudeRow));
  claudeStudyLiveRows = equity
    ? claudeStudy(claudeTrades.filter((t) => claudeDecidesInLive(t.paperSkipped, equity.auto, tradeMeta(t))).map(asClaudeRow))
    : [];
  // The slot study judges each half-hour on trades LIVE's own strategies & filters would have taken
  // (ignoring its own WEAK_SLOT tag so a paused slot can collect evidence to reopen). Excluding
  // unpromoted/losing strategies prevents non-LIVE drags (e.g. ORB_SUPERTREND) from falsely pausing
  // prime morning windows where promoted LIVE pullback strategies are profitable.
  const slotCfg = equity ? { ...equity.auto, slotFilter: false } : null;
  const liveSlotStrategies = equity
    ? new Set([
        ...rankingFor(equity, 'INTRADAY').filter((r) => r.live).map((r) => r.strategyId),
        ...rankableStrategies(equity, 'INTRADAY').filter((id) => Boolean(registry.approved(id))),
      ])
    : null;
  slotStudyRows = slotStudy(intradayTrades
    .filter((t) =>
      t.entryTime !== null
      && (slotCfg === null || rankEligible(t.paperSkipped, slotCfg, tradeMeta(t)))
      && (!liveSlotStrategies || liveSlotStrategies.size === 0 || (t.strategyId !== null && liveSlotStrategies.has(t.strategyId))))
    .slice(0, SLOT_STUDY_WINDOW)
    .map((t) => ({ rMultiple: t.rMultiple!, minutesIst: istMinutes(new Date(t.entryTime!)) })));
}

/**
 * A category's automated ranking across PAPER and LIVE closed trades. Only cash intraday
 * uses the backtest (docs/BACKTEST.md); swing and F&O rank on live + paper performance alone.
 */
function rankingFor(engine: EngineUnit, style: RankCategory) {
  // Every strategy the category can trade appears, untested ones with 0 trades,
  // so a ranking never shows only the few strategies that happen to have traded.
  const records = new Map(rankingRecords[style]);
  for (const id of rankableStrategies(engine, style)) if (!records.has(id)) records.set(id, { trades: 0, expectancyR: 0 });
  return style === 'INTRADAY'
    ? paperLiveRanking(records, engine.auto, BACKTEST_RESULTS)
    : paperLiveRanking(records, { ...engine.auto, rankPriorTrades: RANK_NEUTRAL_TRADES });
}

/**
 * The strategies a ranking category can trade: swing strategies for SWING;
 * intraday strategies for INTRADAY (cash — the option-chain strategies need
 * an F&O underlying) and for FNO (all of them, run on the underlying and
 * traded as options). Vote-only strategies never lead a trade, so they are
 * not ranked, nor are those switched off. An engine's strategy whitelist, when set, narrows the list.
 */
function rankableStrategies(engine: EngineUnit, style: RankCategory): string[] {
  const ids = STRATEGY_CATALOG
    .filter((d) => (style === 'SWING' ? d.style === 'SWING' : d.style === 'INTRADAY'))
    .filter((d) => style === 'FNO' || !d.fnoOnly)
    .filter((d) => !d.voteOnly)
    .map((d) => d.id);
  const on = ids.filter((id) => !engine.auto.offStrategies.includes(id));
  return engine.auto.strategies.length > 0 ? on.filter((id) => engine.auto.strategies.includes(id)) : on;
}

/** Everything `decide()` needs to know about one EngineUnit + Broker right now. */
function decisionContext(engine: EngineUnit, broker: BrokerId = engine.trader.activeBroker): DecisionContext {
  const open = engine.trader.live(broker);
  const byStrategy: Record<string, number> = {};
  for (const p of open) if (p.strategyId) byStrategy[p.strategyId] = (byStrategy[p.strategyId] ?? 0) + 1;
  const bySector: Record<string, number> = {};
  for (const p of open) {
    const sector = sectorOf(p.underlyingSymbol ?? p.symbol);
    if (sector) bySector[sector] = (bySector[sector] ?? 0) + 1;
  }
  const rankMap = {
    INTRADAY: new Map(rankingFor(engine, 'INTRADAY').map((r) => [r.strategyId, r])),
    SWING: new Map(rankingFor(engine, 'SWING').map((r) => [r.strategyId, r])),
    FNO: new Map(rankingFor(engine, 'FNO').map((r) => [r.strategyId, r])),
  };
  const tally = engine.entryTally(broker);
  // A PAPER entry judged by LIVE's rules sees exactly what LIVE sees, records included.
  const mirror = broker === 'PAPER' && engine.auto.paperMirrorLive;
  const records = broker === 'UPSTOX' || mirror ? strategyRecordsLive : strategyRecordsPaper;
  return {
    mode: broker === 'UPSTOX' || mirror ? 'LIVE' : 'PAPER',
    ...(mirror ? { paperMirror: true } : {}),
    approved: (id) => registry.approved(id) !== null,
    paperLive: (id, style) => rankMap[style].get(id)?.live ?? false,
    strategyRank: (id, style) => rankMap[style].get(id) ?? null,
    entriesToday: tally.count,
    session: entrySession(clock.now()),
    entriesBySession: tally.bySession,
    reentryWaitSec: (symbol) => engine.reentryWaitSec(symbol, broker),
    tradedToday: (symbol) => engine.tradedToday(symbol, broker),
    tradesToday: (symbol) => engine.tradesToday(symbol, broker).length,
    stockBlock,
    open: {
      total: open.length,
      byStrategy,
      bySector,
      bySide: {
        BUY: open.filter((p) => (p.contract?.instrumentType === 'PE' ? 'SELL' : p.side) === 'BUY').length,
        SELL: open.filter((p) => (p.contract?.instrumentType === 'PE' ? 'SELL' : p.side) === 'SELL').length,
      },
    },
    record: (id) => records.get(id) ?? null,
    verdict: (id) => registry.activeVerdict(id),
    weakSlot: (minutesIst) => slotStudyRows.find((r) => r.weak && r.slot === slotOf(minutesIst)) ?? null,
    learnedTargetR: (id, style = 'INTRADAY') =>
      rankingRecords[style === 'FNO' ? 'FNO' : 'INTRADAY'].get(id)?.learnedTargetR
      ?? (style === 'FNO' ? null : pooledTargetR),
  };
}

const strategyVersionFor = (strategyId: string): string | undefined =>
  registry.approved(strategyId)?.id ?? registry.list(strategyId)[0]?.id;

/** What Claude verifies an equity entry against: the setup at the live price, today's bars and context. */
/** Short names for Claude: what each other model looks at. */
const voterName = (model: string): string =>
  model.includes('realtime-quant') ? 'geometry' : model.includes('breakout-pattern') ? 'chart pattern' : model.includes('ml-expectancy') ? 'statistics' : model.split('/').at(-1)!;

const consensusText = (c: ConsensusDecision): string => `${c.verdict} ${c.consensusGrade} ${c.agreeCount}/${c.totalModels}`;

function claudeInputFor(engine: EngineUnit, broker: BrokerId, s: LiveSetup, others: ConsensusDecision | null): ClaudeEntryInput {
  const ltp = lastLtp.get(s.instrumentKey);
  const priced = ltp !== undefined && ltp > 0 ? repriceToMarket(s, ltp).setup : s;
  const bars = liveBars([s.instrumentKey]).get(s.instrumentKey) ?? [];
  // Closed bars only: a seconds-old bar reads as a volume collapse. The live price is `entry`, the day range still counts it.
  const closedBars = bars.filter((b) => b.ts + 5 * 60_000 <= clock.ms());
  const today = istDateKey(clock.now());
  const todays = bars.filter((b) => istDateKey(new Date(b.ts)) === today);
  const rank = rankingFor(engine, s.style).find((r) => r.strategyId === s.primaryStrategyId);
  const first = s.confirmFor?.includes('SECOND_ENTRY') ? engine.tradesToday(s.symbol, broker).at(-1) : undefined;
  return {
    symbol: s.symbol,
    side: s.side,
    strategyId: s.primaryStrategyId,
    minutesIst: istMinutes(clock.now()),
    entry: priced.entry,
    stop: priced.stopLoss,
    target: priced.target,
    rewardRisk: priced.rewardRisk,
    quality: s.quality,
    agreeing: s.agreeing.length,
    conflicting: s.conflicting.length,
    atr5m: s.atr ?? null,
    dailyAtr: s.dailyAtr ?? null,
    vwapStretchAtr: s.vwapStretchAtr ?? null,
    dayRangePos: s.dayRangePos ?? null,
    day: todays.length > 0
      ? { open: todays[0]!.open, high: Math.max(...todays.map((b) => b.high)), low: Math.min(...todays.map((b) => b.low)) }
      : null,
    htfSide: s.bias?.side ?? null,
    marketSide: s.marketSide ?? null,
    marketFlat: s.marketSide === null,
    dailyTrend: s.dailyTrend ?? null,
    relStrengthPct: s.relStrengthPct ?? null,
    sectorGreenPct: s.sectorGreenPct ?? null,
    morningRangeAtr: s.morningRangeAtr ?? null,
    chop: s.twoSidedChopReason ?? null,
    // Under LIVE's rules PAPER only notes switched-off filters; Claude must see the same trade in both ledgers.
    tags: engine.auto.paperMirrorLive ? [] : s.paperSkipped ?? [],
    consensus: others ? consensusText(others) : null,
    strategyWhy: s.reasons[0] ?? null,
    votes: others ? others.votes.map((v) => ({ model: voterName(v.model), verdict: v.verdict, why: v.rationale })) : null,
    strongWithoutNifty: s.confirmFor?.some((c) => c === 'FLAT_NIFTY' || c === 'AGAINST_NIFTY') === true,
    record: rank && rank.trades > 0 ? { trades: rank.trades, expectancyR: rank.expectancyR, profitFactor: Number.isFinite(rank.profitFactor) ? rank.profitFactor : null } : null,
    aboveVwapPct: s.aboveVwapPct ?? null,
    prior: first ? { side: first.side, entry: first.entry, exit: first.exit, resultR: first.resultR, minutesAgo: Math.round((clock.ms() - first.at) / 60_000) } : null,
    bars: closedBars,
  };
}

/**
 * The second, deeper check of a setup Claude confirmed (`claudeDoubleCheck`): its strategy is outside the top list, or
 * it is before 09:25. Claude is told so, with the strategy's record and the first answer. Anything but a second CONFIRM
 * is no trade; a refusal stands for this setup for the day, as a refused plan does. `levels`: Claude's re-planned ones.
 */
async function doubleCheck(
  engine: EngineUnit, broker: BrokerId, s: LiveSetup, others: ConsensusDecision | null, first: ClaudeLogEntry, levels?: CheckedPlan,
): Promise<{ ok: true; confidence: number } | { ok: false; why: string }> {
  const rank = rankingFor(engine, s.style).find((r) => r.strategyId === s.primaryStrategyId);
  const outsideTop = s.confirmFor?.includes('UNRANKED') === true;
  const early = s.confirmFor?.includes('EARLY') === true;
  const input: ClaudeEntryInput = {
    ...claudeInputFor(engine, broker, s, others),
    ...(levels ? { entry: levels.entry, stop: levels.stop, target: levels.target, rewardRisk: levels.rewardRisk } : {}),
    doubleCheck: {
      outsideTop, early, place: rank?.place ?? null, top: engine.auto.liveTopStrategies, recentR: rank?.recentExpectancyR ?? null,
      backtest: rank?.backtestTrades ? { trades: rank.backtestTrades, avgR: rank.backtestAvgR ?? null } : null,
      first: first.why, waitingFrom: levels?.kind === 'PULLBACK' ? lastLtp.get(s.instrumentKey) ?? null : null,
    },
  };
  const cd = await claudeVerifier.verify(input);
  const verdict = cd.ok ? cd.verdict : null;
  first.second = { at: clock.ms(), verdict, why: cd.why, codes: cd.codes, confidence: cd.confidence, latencyMs: cd.latencyMs, input: claudeEntryPayload(input) };
  const asked = [...(outsideTop ? [`${s.primaryStrategyId} is outside the LIVE top ${engine.auto.liveTopStrategies}`] : []), ...(early ? ['it is before 09:25'] : [])].join(' and ');
  history.step(historyRef(engine, broker, s), 'CLAUDE_CHECK_2', `${verdict ?? 'No answer'} on the second check (${asked}): ${cd.why}`, JSON.parse(JSON.stringify(first.second)) as JsonObject);
  if (verdict === 'CONFIRM') return { ok: true, confidence: cd.confidence };
  if (verdict) {
    const no = claudeNoToday(engine);
    const id = setupKey({ symbol: s.symbol, side: s.side, strategyId: s.primaryStrategyId });
    if (!no.has(id)) no.set(id, { at: clock.ms(), why: cd.why });
  }
  return { ok: false, why: `${asked}: needs Claude CONFIRM twice, the second check got ${verdict ? `${verdict} — ${cd.why}` : `no answer (${cd.why})`}` };
}

/** A setup carrying Claude's levels into `act`: already confirmed by Claude and by every rule. */
interface ClaudeEntryPlan {
  readonly checked: CheckedPlan;
  readonly entry: ClaudeLogEntry;
  readonly expiresAt: number;
  /** The plan against the price now, or why it no longer holds. */
  readonly recheck: () => string | null;
}

const historyRef = (engine: EngineUnit, broker: BrokerId, s: LiveSetup): SetupRef => ({
  engine: engine.id, ledger: broker === 'UPSTOX' ? 'LIVE' : 'PAPER', symbol: s.symbol, side: s.side, strategyId: s.primaryStrategyId, style: s.style,
});

/** Claude's answer with everything it was shown, so a decision can be judged again later. */
function historyClaude(ref: SetupRef, kind: 'CLAUDE' | 'CLAUDE_PLAN', e: ClaudeLogEntry): void {
  const { at: _at, mode: _mode, symbol: _symbol, strategyId: _strategy, side: _side, outcome: _outcome, detail: _detail, ...rest } = e;
  history.step(ref, kind, `${e.verdict ?? 'No answer'}: ${e.why}`, JSON.parse(JSON.stringify(rest)) as JsonObject);
}

/** Every setup of one pass, with what the market looked like and what blocks it. */
function historySetups(engine: EngineUnit, broker: BrokerId, results: readonly LiveAnalysis[]): void {
  if (!isMarketAnalysisWindow()) return;
  history.setups(results.flatMap((a) => a.setups.map((s): SetupSeen => ({
    ...historyRef(engine, broker, s), instrumentKey: a.instrumentKey, entry: s.entry, stop: s.stopLoss, target: s.target,
    rewardRisk: s.rewardRisk, quality: s.quality, blockers: s.eligible ? [] : s.blockers,
    context: () => ({
      route: s.route, price: a.ltp, marketSide: s.marketSide ?? null, trend15m: s.bias?.side ?? null, dailyTrend: s.dailyTrend ?? null,
      relStrengthPct: s.relStrengthPct ?? null, sectorGreenPct: s.sectorGreenPct ?? null, aboveVwapPct: s.aboveVwapPct ?? null, dayRangePos: s.dayRangePos ?? null,
      relVolume: s.relVolume != null ? Math.round(s.relVolume * 100) / 100 : null,
      morningRangeAtr: s.morningRangeAtr ?? null, vwapStretchAtr: s.vwapStretchAtr ?? null, atr5m: s.atr ?? null, dailyAtr: s.dailyAtr ?? null,
      chop: s.twoSidedChopReason ?? null, agreeing: [...s.agreeing], conflicting: [...s.conflicting], reasons: s.reasons.slice(0, 6),
      ...(s.paperSkipped?.length ? { tags: [...s.paperSkipped] } : {}), ...(s.confirmFor?.length ? { confirmFor: [...s.confirmFor] } : {}),
    }),
  }))));
}

/** The stocks this engine scans, once the day's picks are in: before that the list is only the built-in one. */
function historyStocks(engine: EngineUnit): void {
  if (!isMarketAnalysisWindow()) return;
  if (engine.id === 'equity' && engine.auto.autoUniverse && autoUniverse.refreshedAt === null) return;
  const targets = engine.id === 'fno' ? fnoTargets() : equityTargets();
  history.stocks(engine.id, targets.map((t) => ({
    symbol: t.symbol,
    data: () => {
      const w = watchlist.get(t.instrumentKey);
      return {
        why: autoPicks.has(t.instrumentKey) ? 'picked by the scan' : watchlistExtra.has(t.instrumentKey) ? 'added by you' : engine.id === 'fno' && !fnoDesk.wide.has(t.symbol) ? 'F&O desk' : 'built-in list',
        price: lastLtp.get(t.instrumentKey) ?? null, changePct: w?.changePct ?? null, volume: w?.volume ?? null, sector: t.sector ?? null,
      };
    },
  })));
}

/** Grade what was not traded; after the close, fetch the day's bars of stocks that had left the list. */
let gradingHistory = false;
async function gradeHistory(): Promise<void> {
  if (gradingHistory || nse.closedReason()) return;
  const mins = istMinutes(clock.now());
  if (mins < SESSION.OPEN || mins > 18 * 60) return;
  gradingHistory = true;
  try {
    const today = istDateKey(clock.now());
    const squareOff = new Date(`${today}T15:05:00+05:30`).getTime();
    if (historyBars.day !== today) Object.assign(historyBars, { day: today, bars: new Map(), tried: new Set() });
    const barsOf = (key: string): readonly Candle[] => historyBars.bars.get(key) ?? mergedIntradayFor(key);
    const short = new Set([...history.grade('equity', barsOf, squareOff), ...history.grade('fno', barsOf, squareOff)]);
    if (mins < SESSION.CLOSE + 5) return;
    for (const key of [...short].filter((k) => !historyBars.tried.has(k)).slice(0, 10)) {
      const r = await client.intradayCandles(key, 'minutes', 5);
      if (!r.ok && r.error.kind === 'RATE_LIMITED') return;
      historyBars.tried.add(key);
      if (r.ok && r.value.length > 0) historyBars.bars.set(key, r.value);
    }
  } finally {
    gradingHistory = false;
  }
}
const historyBars = { day: '', bars: new Map<string, Candle[]>(), tried: new Set<string>() };

async function act(engine: EngineUnit, a: LiveAnalysis, s: LiveSetup, broker: BrokerId, plan?: ClaudeEntryPlan): Promise<void> {
  const lead = s.votes.find((v) => v.strategyId === s.primaryStrategyId)?.signal;
  if (!lead) return;
  const isLiveOrder = broker === 'UPSTOX';
  const orderMode: Mode = isLiveOrder ? 'LIVE' : 'PAPER';
  /** PAPER under LIVE's rules: the AI and R:R gates bind as they do in LIVE. */
  const liveRules = isLiveOrder || engine.auto.paperMirrorLive;
  const route = engine.id === 'fno' ? 'FNO' : (s.route ?? '-');
  const ref = historyRef(engine, broker, s);
  history.expect(lead.id, ref);
  /** This entry's Claude verification row; `log` records how the entry ended. */
  let claudeEntry: ClaudeLogEntry | null = plan?.entry ?? null;

  const log = (outcome: AutoLogEntry['outcome'], detail: string): void => {
    if (claudeEntry) {
      claudeEntry.outcome = outcome;
      claudeEntry.detail = detail;
    }
    engine.logAuto({
      at: clock.ms(), symbol: a.symbol, style: s.style, side: s.side, route,
      quality: s.quality, strategyId: s.primaryStrategyId, broker, outcome, detail,
    });
    if (outcome === 'REJECTED' || outcome === 'AI_BLOCKED') recordRefused(engine, broker, a, s, outcome, detail);
    history.step(ref, outcome === 'PLACED' ? 'PLACED' : 'REFUSED', detail, { outcome, price: lastLtp.get(a.instrumentKey) ?? null, entry: s.entry, stop: s.stopLoss, target: s.target });
    // LIVE dispositions must always leave a durable log + audit trail so post-AI drops
    // (brokerage/net-R:R, funds, chase, AI block) are never invisible after a restart.
    if (isLiveOrder) {
      console.log(`[auto:live:${engine.id}] ${a.symbol} ${s.side} ${s.primaryStrategyId} Q${s.quality} → ${outcome}: ${detail}`);
      if (outcome === 'REJECTED' || outcome === 'AI_BLOCKED') {
        void audit(sql, {
          kind: outcome === 'AI_BLOCKED' ? 'RISK_REJECTED' : 'ORDER_REJECT',
          actor: 'engine',
          mode: orderMode,
          signalId: lead.id,
          payload: {
            engine: engine.id,
            symbol: a.symbol,
            side: s.side,
            style: s.style,
            route,
            strategyId: s.primaryStrategyId,
            quality: s.quality,
            outcome,
            detail,
          },
        });
      }
    }
  };

  // A trade that needs Claude's CONFIRM already has its answer when Claude refused this same setup today. One that
  // does not need it goes on: top-list setups with the NIFTY made +0.29R (12) after an earlier level refusal.
  const saidNo = engine.id === 'equity' && s.style === 'INTRADAY' && s.needsClaudeConfirm && !plan ? claudeSaidNo(engine, s) : undefined;
  if (saidNo) return log('REJECTED', `Claude refused this setup at ${istHHMM(new Date(saidNo.at))}: ${saidNo.why}`);

  let ai: AiDecision;
  let effectiveMultiplier = 1;
  let aiMeta: ManagedPosition['aiMeta'];
  let aiSkippedReject = false;
  let others: ConsensusDecision | null = null;

  if (engine.auto.aiReview) {
    // LIVE uses full LLM + quantitative consensus; PAPER defaults to free local models unless aiLlmInPaper is on.
    // PAPER under LIVE's rules asks the same models LIVE does, so the same consensus decides.
    const useRemote = liveRules ? true : engine.auto.aiLlmInPaper;
    // Where Claude decides, no other model stops a trade: Claude is told what they object to. F&O has no Claude check, so there they still can.
    // PAPER under LIVE's rules follows LIVE here too, also when Claude itself is off for PAPER.
    const claudeBinds = (mode: 'PAPER' | 'LIVE'): boolean => claudeRules(engine.auto, mode).ask && claudeRules(engine.auto, mode).enforced;
    const claudeDecides = engine.id === 'equity' && (Boolean(plan) || s.needsClaudeConfirm === true
      || (engine.auto.claudeOnError === 'BLOCK' && (claudeBinds(orderMode) || (liveRules && claudeBinds('LIVE')))));
    const consensus = await aiReviewer.review(lead, { remote: useRemote, order: true, claudeDecides });
    ai = consensus;
    others = consensus;
    const enforced = liveRules || engine.auto.aiEnforcePaper;
    engine.logAiReview({
      at: clock.ms(),
      mode: orderMode,
      symbol: a.symbol,
      strategyId: s.primaryStrategyId,
      side: s.side,
      verdict: consensus.verdict,
      grade: consensus.consensusGrade ?? null,
      sizeMultiplier: consensus.sizeMultiplier,
      enforced,
      remote: useRemote,
      rationale: consensus.rationale,
      latencyMs: consensus.latencyMs,
      ...(consensus.noAnswer ? { noAnswer: consensus.noAnswer } : {}),
    });
    history.step(ref, 'AI', `${consensusText(consensus)}: ${consensus.rationale}`, {
      verdict: consensus.verdict, grade: consensus.consensusGrade, size: consensus.sizeMultiplier, blocked: consensus.blocked, enforced, latencyMs: consensus.latencyMs,
      votes: consensus.votes.map((v) => ({ model: v.model, verdict: v.verdict, confidence: v.confidence, why: v.rationale, flags: [...v.flags] })),
      ...(consensus.noAnswer ? { noAnswer: [...consensus.noAnswer] } : {}),
    });
    if (engine.id === 'fno') void fnoOpinion(engine, broker, s, consensus).catch((e) => console.warn('[claude:fno] opinion failed:', e instanceof Error ? e.message : e));
    await recordSignal(engine, lead, consensus, orderMode);
    aiMeta = {
      verdict: consensus.verdict,
      grade: consensus.consensusGrade ?? null,
      confidence: consensus.confidence,
      enforced,
      // Each model's own vote (local + Gemini/Groq/Grok when remote ran), so the AI study can tell which one predicts losers.
      models: Object.fromEntries(consensus.votes.map((v) => [v.model, v.verdict])),
    };
    if (enforced) {
      if (consensus.blocked) return log('AI_BLOCKED', consensus.rationale);
      effectiveMultiplier = consensus.sizeMultiplier;
    } else if (consensus.blocked) {
      // Tag un-enforced PAPER AI rejects so LIVE rankings exclude them and filterStudy tracks AI accuracy.
      aiSkippedReject = true;
    }
  } else {
    ai = {
      verdict: 'CONFIRM',
      confidence: s.quality,
      sizeMultiplier: 1,
      blocked: false,
      rationale: 'AI review bypassed by engine config',
      riskFlags: [],
      model: 'bypassed',
      fellBack: false,
      latencyMs: 0,
    };
    await recordSignal(engine, lead, ai, orderMode);
  }

  // Post-AI live-LTP re-check: LLM review can take several seconds, during which
  // LTP may have bolted past chase limits, fallen back inside ORB / across VWAP, crossed the stop, or compressed R:R below minRewardRisk.
  // Runs again after Claude, which adds its own seconds.
  let postAiLowRr = false;
  const postAiBlocker = (stage: string): string | null => {
    if (plan) {
      const stale = plan.recheck();
      return stale ? `${stage} ${stale}` : null;
    }
    const liveRupees = lastLtp.get(lead.instrumentKey);
    if (liveRupees === undefined || liveRupees <= 0) return null;
    const postAiReprice = repriceToMarket(s, liveRupees);
    if (postAiReprice.invalid) return `${stage} ${postAiReprice.invalid}`;
    const postAiChase = chaseBlocker({ ...s, entry: liveRupees }, engine.auto);
    if (postAiChase) return `${stage} ${postAiChase}`;
    if (s.route !== 'FNO') {
      const postRr = postAiReprice.setup.rewardRisk;
      if (postRr < Math.min(1.25, engine.auto.minRewardRisk)) {
        return `${stage} R:R ${postRr.toFixed(2)} < ${engine.auto.minRewardRisk}`;
      }
      if (postRr < engine.auto.minRewardRisk) {
        const enforceLowRr = liveRules || !engine.auto.paperAggressive || (engine.auto.paperRespectFilters as readonly string[]).includes('LOW_RR');
        if (enforceLowRr) return `${stage} R:R ${postRr.toFixed(2)} < ${engine.auto.minRewardRisk}`;
        postAiLowRr = true;
      }
    }
    return null;
  };
  const againstNifty = s.confirmFor?.includes('AGAINST_NIFTY') === true;
  const secondEntry = s.confirmFor?.includes('SECOND_ENTRY') === true;
  const early = s.confirmFor?.includes('EARLY') === true;
  const postAi = postAiBlocker('post-AI');
  if (postAi) return log('REJECTED', postAi);

  // Claude Haiku verification (equity only): with the consensus voted and the live
  // price re-checked, Claude checks entry, stop and target against today's bars.
  // REJECT and CAUTION block when enforced (`claudeCautionBlocks` off: CAUTION halves the size); un-enforced PAPER tags CLAUDE_REJECT.
  let claudeSkippedReject = false;
  let claudeTag = '';
  // A strategy outside the LIVE top N, a flat NIFTY, a trade against it, or a second trade on the stock, goes only on Claude's CONFIRM:
  // in LIVE whatever `claudeMode` says, in PAPER only when `claudeMode` includes PAPER (`decide` tags it otherwise).
  const mustConfirm = engine.id === 'equity' && s.needsClaudeConfirm === true;
  if (plan) {
    // Claude wrote these levels and confirmed them: only a strategy outside the top list is checked once more.
    const c = plan.entry;
    const twice = needsDoubleCheck(s, engine.auto) ? await doubleCheck(engine, broker, s, others, c, plan.checked) : null;
    if (twice && !twice.ok) return log('AI_BLOCKED', twice.why);
    const stale = twice ? postAiBlocker('post-Claude') : null;
    if (stale) return log('REJECTED', stale);
    const claude = { verdict: 'CONFIRM' as const, entry: null, stop: null, target: null, codes: c.codes, confidence: c.confidence, enforced: true, replanned: plan.checked.kind, ...(s.confirmFor?.includes('UNRANKED') ? { unranked: true } : {}), ...(s.confirmFor?.includes('FLAT_NIFTY') ? { flatNifty: true } : {}), ...(againstNifty ? { againstNifty: true } : {}), ...(secondEntry ? { secondEntry: true } : {}), ...(twice?.ok ? { doubleChecked: { confidence: twice.confidence } } : {}) };
    aiMeta = aiMeta
      ? { ...aiMeta, models: { ...(aiMeta.models ?? {}), [CLAUDE_MODEL]: 'CONFIRM' }, claude }
      : { verdict: 'CONFIRM', grade: null, confidence: c.confidence, enforced: true, models: { [CLAUDE_MODEL]: 'CONFIRM' }, claude };
    claudeTag = ` · Claude re-planned (${plan.checked.kind === 'PULLBACK' ? 'waits for a pullback' : 'enter now'}${twice ? ', confirmed twice' : ''})`;
  } else if (engine.id === 'equity' && (mustConfirm || claudeRules(engine.auto, orderMode).ask)) {
    const checked = claudeInputFor(engine, broker, s, others);
    const cd = await claudeVerifier.verify(checked);
    const enforced = claudeRules(engine.auto, orderMode).enforced || mustConfirm;
    claudeEntry = {
      at: clock.ms(),
      mode: orderMode,
      symbol: a.symbol,
      strategyId: s.primaryStrategyId,
      side: s.side,
      entry: checked.entry,
      stop: checked.stop,
      target: checked.target,
      rewardRisk: checked.rewardRisk,
      verdict: cd.ok ? cd.verdict : null,
      entryGrade: cd.entry,
      stopGrade: cd.stop,
      targetGrade: cd.target,
      codes: cd.codes,
      why: cd.why,
      confidence: cd.confidence,
      enforced,
      reused: cd.reused,
      latencyMs: cd.latencyMs,
      outcome: null,
      detail: null,
      tagged: false,
      input: claudeEntryPayload(checked),
      ...(cd.contradicted?.length ? { contradicted: cd.contradicted } : {}),
    };
    engine.logClaude(claudeEntry);
    historyClaude(ref, 'CLAUDE', claudeEntry);
    const outside = [
      ...(s.confirmFor?.includes('UNRANKED') ? [`${s.primaryStrategyId} is outside the LIVE top ${engine.auto.liveTopStrategies}`] : []),
      ...(s.confirmFor?.includes('FLAT_NIFTY') ? ['NIFTY has no clear direction'] : []),
      ...(againstNifty ? ['the trade is against the NIFTY'] : []),
      ...(secondEntry ? [`it is the second trade on ${a.symbol} today`] : []),
      ...(early ? ['it is before 09:25'] : []),
    ].join(' and ');
    const stops = cd.ok && claudeStops(cd.verdict, enforced, mustConfirm, engine.auto);
    if (stops) noteClaudeRefused(broker, s, `Claude ${cd.verdict}: ${cd.why}`);
    if (mustConfirm && (!cd.ok || cd.verdict !== 'CONFIRM')) {
      return log('AI_BLOCKED', `${outside}: needs Claude CONFIRM, got ${cd.ok ? `${cd.verdict} — ${cd.why}` : `no answer (${cd.why})`}`);
    }
    const twice = cd.ok && cd.verdict === 'CONFIRM' && needsDoubleCheck(s, engine.auto) ? await doubleCheck(engine, broker, s, others, claudeEntry) : null;
    if (twice && !twice.ok) return log('AI_BLOCKED', twice.why);
    if (!cd.ok) {
      if (enforced && engine.auto.claudeOnError === 'BLOCK') return log('AI_BLOCKED', `${cd.why} — no Claude verification, no trade`);
      claudeTag = ' · Claude n/a';
    } else {
      const levels = `entry ${cd.entry} · SL ${cd.stop} · target ${cd.target}`;
      const claude = { verdict: cd.verdict, entry: cd.entry, stop: cd.stop, target: cd.target, codes: cd.codes, confidence: cd.confidence, enforced, ...(s.confirmFor?.includes('UNRANKED') ? { unranked: true } : {}), ...(s.confirmFor?.includes('FLAT_NIFTY') ? { flatNifty: true } : {}), ...(againstNifty ? { againstNifty: true } : {}), ...(secondEntry ? { secondEntry: true } : {}), ...(early ? { early: true } : {}), ...(twice?.ok ? { doubleChecked: { confidence: twice.confidence } } : {}), ...(cd.contradicted?.length ? { contradicted: cd.contradicted } : {}) };
      aiMeta = aiMeta
        ? { ...aiMeta, models: { ...(aiMeta.models ?? {}), [CLAUDE_MODEL]: cd.verdict }, claude }
        : { verdict: cd.verdict, grade: null, confidence: cd.confidence, enforced, models: { [CLAUDE_MODEL]: cd.verdict }, claude };
      if (enforced) {
        if (stops) return log('AI_BLOCKED', `Claude ${cd.verdict} (${levels}${cd.codes.length ? ` · ${cd.codes.join(', ')}` : ''}): ${cd.why}`);
        effectiveMultiplier = Math.min(effectiveMultiplier, cd.sizeMultiplier);
      } else if (cd.blocked) {
        claudeSkippedReject = true;
        claudeEntry.tagged = true;
      }
      claudeTag = ` · Claude ${cd.verdict}${mustConfirm ? ` (${outside}, traded on ${twice ? 'two CONFIRMs' : 'CONFIRM'})` : ''}`;
    }
    if (twice || (!cd.reused && cd.latencyMs > 0)) {
      const postClaude = postAiBlocker('post-Claude');
      if (postClaude) return log('REJECTED', postClaude);
    }
  } else if (engine.id === 'equity' && !isLiveOrder && claudeRules(engine.auto, 'LIVE').ask) {
    claudeTag = ' · without Claude (off for PAPER)';
  }

  // A strong setup trading against the NIFTY direction goes at reduced size.
  if (s.marketExempt) effectiveMultiplier *= engine.auto.marketExemptSize;
  // A thin LIVE record trades small on large accounts, floored at ₹100 risk so small accounts
  // (e.g. ₹6,000) still clear ₹2,000 min ticket & maxCostPctOfRisk (F&O trades whole lots, so cash only).
  let evidenceTag = '';
  if (isLiveOrder && engine.id !== 'fno' && engine.auto.liveEvidenceSizing) {
    const trades = rankingFor(engine, s.style).find((r) => r.strategyId === s.primaryStrategyId)?.trades ?? 0;
    const liveCapRs = paiseToRupees(engine.capitalPaise(account.capitalPaise, 'UPSTOX'));
    const fullRiskRs = engine.sizing.mode === 'RISK_BASED'
      ? (liveCapRs * engine.sizing.riskPct) / 100
      : Math.max(100, liveCapRs * 0.02);
    const m = effectiveEvidenceMultiplier(trades, fullRiskRs);
    effectiveMultiplier *= m;
    if (m < 1) evidenceTag = ` · ×${m} for ${trades} trade${trades === 1 ? '' : 's'} of evidence`;
  }

  const extraSkips: string[] = [];
  if (aiSkippedReject) extraSkips.push('AI_REJECT');
  if (claudeSkippedReject) extraSkips.push('CLAUDE_REJECT');
  if (postAiLowRr) extraSkips.push('LOW_RR');
  const combinedPaperSkipped = extraSkips.length > 0
    ? [...new Set([...(s.paperSkipped ?? []), ...extraSkips])]
    : s.paperSkipped;
  const meta: EntryMeta = {
    strategyId: s.primaryStrategyId,
    strategyVersion: strategyVersionFor(s.primaryStrategyId),
    quality: s.quality,
    paperSkipped: combinedPaperSkipped,
    ...(aiMeta ? { aiMeta } : {}),
    ...(plan ? { plan: { kind: plan.checked.kind, expiresAt: plan.expiresAt } } : {}),
  };
  const r = engine.id === 'fno'
    ? await enterFno(engine, broker, a.symbol, lead, effectiveMultiplier, meta)
    : await enterEquity(engine, broker, lead, s.route === 'EQ_SWING' ? 'D' : 'I', effectiveMultiplier, meta);
  if (r.ok) {
    const placed = r.positionId ? engine.trader.positions.get(r.positionId as ManagedPosition['id']) : undefined;
    if (placed) engine.noteEntry(placed);
    // Held now: it joins the desk, which streams it and follows its chain whatever the share scan does.
    if (engine.id === 'fno' && fnoDesk.wide.has(a.symbol)) void syncFnoDeskFromConfig().catch((e) => console.error('[fno] desk', e));
    // An order that ran out of time is not simply placed again: waiting longer is what loses.
    if (placed?.entryExpiresAt && !plan) engine.cooldown.set(`${broker}|${a.instrumentKey}|${s.style}`, placed.entryExpiresAt + 5 * 60_000);
    const shadowTag = isLiveOrder ? '' : engine.isLive() ? ' [SHADOW PAPER]' : '';
    const exemptTag = s.marketExempt ? ' · strong entry against NIFTY' : '';
    if (claudeEntry && r.positionId) claudeEntry.positionId = r.positionId;
    log('PLACED', `${ai.verdict}${claudeTag} · size ×${effectiveMultiplier}${exemptTag}${evidenceTag}${shadowTag}${r.detail ? ` · ${r.detail}` : ''}`);
  } else {
    log('REJECTED', r.reason);
  }
}

/**
 * Targets analysed per cycle per engine. On a 1-CPU VPS, a wide equity universe
 * rotates through ANALYZE_PER_CYCLE targets per tick so analysis stays fast.
 */
const ANALYZE_PER_CYCLE = 120;
const analyzeCursor: Record<EngineId, number> = { equity: 0, fno: 0 };

function targetsThisCycle(engineId: EngineId): Target[] {
  const all = engineId === 'fno' ? fnoTargets() : equityTargets();
  if (all.length <= ANALYZE_PER_CYCLE) return all;
  // Always include instruments with an active setup or open position on the active broker FIRST
  // (when LIVE, open PAPER positions must never crowd out LIVE setups in the priority slots).
  const eng = engineId === 'fno' ? fno : equity;
  const analyzer = analyzerFor(engineId);
  const activeBroker = eng.trader.activeBroker;
  const priority: Target[] = [];
  const priorityKeys = new Set<string>();
  for (const t of all) {
    const hasSetup = (analyzer.results.get(t.instrumentKey)?.setups.length ?? 0) > 0;
    if (hasSetup || eng.trader.holds(t.instrumentKey, activeBroker)) {
      priority.push(t);
      priorityKeys.add(t.instrumentKey);
      if (priority.length >= Math.floor(ANALYZE_PER_CYCLE / 2)) break;
    }
  }
  const rest = all.filter((t) => !priorityKeys.has(t.instrumentKey));
  const slots = ANALYZE_PER_CYCLE - priority.length;
  if (rest.length <= slots) return [...priority, ...rest];
  analyzeCursor[engineId] %= rest.length;
  const batch = rest.slice(analyzeCursor[engineId], analyzeCursor[engineId] + slots);
  if (batch.length < slots) batch.push(...rest.slice(0, slots - batch.length));
  analyzeCursor[engineId] += slots;
  return [...priority, ...batch];
}

const incompleteNoted = { day: '', keys: new Set<string>() };
/** A setup that passed every rule but whose prices are still loading: leave a trace, once per setup a day. */
function notePricesIncomplete(engine: EngineUnit, broker: BrokerId, a: LiveAnalysis, s: LiveSetup): void {
  const today = istDateKey(clock.now());
  if (incompleteNoted.day !== today) {
    incompleteNoted.day = today;
    incompleteNoted.keys.clear();
  }
  const key = `${broker}|${a.instrumentKey}|${s.side}|${s.primaryStrategyId}`;
  if (incompleteNoted.keys.has(key)) return;
  incompleteNoted.keys.add(key);
  const detail = 'prices of today still loading: no entry';
  console.log(`[auto] ${broker} ${a.symbol} ${s.side} ${s.primaryStrategyId} Q${s.quality}: ${detail}`);
  void audit(sql, {
    kind: 'RISK_REJECTED', actor: 'engine', mode: broker === 'UPSTOX' ? 'LIVE' : 'PAPER',
    payload: { engine: engine.id, symbol: a.symbol, side: s.side, style: s.style, strategyId: s.primaryStrategyId, quality: s.quality, outcome: 'SKIPPED', detail },
  });
}

async function maybeActOnRanked(
  engine: EngineUnit,
  broker: BrokerId,
  results: readonly LiveAnalysis[],
  ctx: DecisionContext,
): Promise<void> {
  const heldBack = (s: LiveSetup, why: string): void => history.held(historyRef(engine, broker, s), why);
  const holdAll = (why: string): void => { for (const a of results) for (const s of a.setups) if (s.eligible) heldBack(s, why); };
  if (!engine.auto.enabled) return holdAll('Auto trading is off');
  if (engine.isActing(broker)) return;
  const verdict = engine.verdict(sharedRiskInputs(engine), broker);
  if (!verdict.allowEntries) return holdAll(`Entries stopped: ${verdict.trips.map((t) => t.detail).join('; ')}`);

  const isPaper = broker === 'PAPER';
  const priority = (s: LiveSetup) => tradePriorityScore(s, ctx.strategyRank?.(s.primaryStrategyId, engine.id === 'fno' ? 'FNO' : s.style) ?? null);
  // The LIVE top N first; a strategy outside it only when none of theirs is eligible.
  let ranked = results
    .flatMap((a) => a.setups.filter((s) => s.eligible).map((s) => ({ a, s })))
    .sort((x, y) => compareEntries(x.s, y.s, priority(x.s), priority(y.s)));

  if (engine.id === 'equity' && engine.auto.targetMode === 'SINGLE_STOCK' && engine.auto.targetSymbol) {
    const sym = engine.auto.targetSymbol.toUpperCase();
    ranked = ranked.filter(({ a }) => a.symbol.toUpperCase() === sym);
  }

  if (engine.id === 'equity'
    && (engine.auto.minPrice > 0 || (engine.auto.maxPrice > 0 && engine.auto.maxPrice < 500000))
    && !(isPaper && engine.auto.paperAggressive && !engine.auto.paperMirrorLive)) {
    const minP = engine.auto.minPrice ?? 0;
    const maxP = (engine.auto.maxPrice ?? 0) > 0 ? engine.auto.maxPrice : Number.MAX_SAFE_INTEGER;
    ranked = ranked.filter(({ s }) => {
      if (s.entry >= minP && s.entry <= maxP) return true;
      heldBack(s, `Price outside your range ${minP} to ${maxP}`);
      return false;
    });
  }

  if (engine.id === 'equity') {
    if (pricesIncomplete(MARKET_KEY)) return holdAll('NIFTY prices of today still loading');
    ranked = ranked.filter(({ a, s }) => {
      if (!pricesIncomplete(a.instrumentKey)) return true;
      heldBack(s, 'Prices of today still loading');
      notePricesIncomplete(engine, broker, a, s);
      return false;
    });
  } else {
    // A stock that comes from the share scan is traded in F&O as its share would be: from 09:25, prices complete, and the scan would trade it.
    ranked = ranked.filter(({ a, s }) => {
      if (!fnoDesk.wide.has(a.symbol)) return true;
      const why = istMinutes(clock.now()) < NORMAL_ENTRY_MIN ? 'Entries start at 09:25' : pricesIncomplete(a.instrumentKey) ? 'Prices of today still loading' : stockBlock(a.symbol, istMinutes(clock.now()));
      if (why) heldBack(s, why);
      return why === null;
    });
  }

  for (const { a, s } of ranked) {
    const key = `${broker}|${a.instrumentKey}|${s.style}`;
    if ((engine.cooldown.get(key) ?? 0) > clock.ms()) continue;
    if (engine.trader.holds(a.instrumentKey, broker)
      || (engine.id === 'fno' && engine.trader.live(broker).some((p) => p.underlyingSymbol === a.symbol))) {
      heldBack(s, 'Already holding this stock');
      continue;
    }
    // Its trade may have closed since this pass was analysed: the setup does not know of it yet, so the next pass decides.
    const wait = engine.reentryWaitSec(a.symbol, broker);
    if (wait > 0) {
      heldBack(s, `re-entry cooldown: ${a.symbol} closed recently, ${wait}s left`);
      continue;
    }
    engine.cooldown.set(key, clock.ms() + 5 * 60_000);
    engine.setActing(broker, true);
    try {
      await act(engine, a, s, broker);
    } finally {
      engine.setActing(broker, false);
    }
    return;
  }
}

/** Review-only Claude calls per IST day, apart from entries: they must never use up the entries' call budget. */
const CLAUDE_REVIEWS_PER_DAY = 150;
const claudeReviews = { day: '', keys: new Set<string>(), running: false };

/**
 * Ask Claude about the best setup that only a market-context rule blocks
 * (`claudeReviewBlocked`), once per stock, side and strategy a day. It never
 * places, sizes or unblocks an order: the verdict is logged, saved and graded
 * so the blocks themselves can be judged on evidence.
 */
async function reviewBlockedWithClaude(engine: EngineUnit, broker: BrokerId, results: readonly LiveAnalysis[]): Promise<void> {
  if (engine.id !== 'equity' || !engine.auto.enabled || !engine.auto.claudeReviewBlocked) return;
  if (broker === 'PAPER' && !claudeRules(engine.auto, 'PAPER').ask) return;
  if (!claudeVerifier.configured || claudeReviews.running || nse.closedReason()) return;
  const today = istDateKey(clock.now());
  if (claudeReviews.day !== today) {
    claudeReviews.day = today;
    claudeReviews.keys = new Set(refusedRows.filter((r) => isReview(r) && istDateKey(new Date(r.at)) === today)
      .map((r) => `${r.symbol}|${r.side}|${r.strategyId}`));
  }
  if (claudeReviews.keys.size >= CLAUDE_REVIEWS_PER_DAY) return;
  const keyOf = (a: LiveAnalysis, s: LiveSetup): string => `${a.symbol}|${s.side}|${s.primaryStrategyId}`;
  const next = results
    // Setups Claude may re-plan get a plan instead of an opinion.
    .flatMap((a) => a.setups.filter((s) => claudeReviewable(s) && !(engine.auto.claudeReplan && s.levelsBlocked)).map((s) => ({ a, s })))
    .filter(({ a, s }) => !claudeReviews.keys.has(keyOf(a, s)))
    .sort((x, y) => y.s.quality - x.s.quality)[0];
  if (!next) return;
  const { a, s } = next;
  claudeReviews.running = true;
  claudeReviews.keys.add(keyOf(a, s));
  try {
    const checked = claudeInputFor(engine, broker, { ...s, paperSkipped: s.contextBlocked ?? [] }, null);
    const cd = await claudeVerifier.verify(checked, { review: true });
    if (!cd.ok) return;
    const detail = `Review only, not traded. Blocked by: ${s.blockers.join('; ')}`;
    const entry: ClaudeLogEntry = {
      at: clock.ms(), mode: broker === 'UPSTOX' ? 'LIVE' : 'PAPER', symbol: a.symbol, strategyId: s.primaryStrategyId, side: s.side,
      entry: checked.entry, stop: checked.stop, target: checked.target, rewardRisk: checked.rewardRisk,
      verdict: cd.verdict, entryGrade: cd.entry, stopGrade: cd.stop, targetGrade: cd.target,
      codes: cd.codes, why: cd.why, confidence: cd.confidence, enforced: false, reused: cd.reused, latencyMs: cd.latencyMs,
      outcome: 'REVIEW', detail, tagged: false, input: claudeEntryPayload(checked),
      ...(cd.contradicted?.length ? { contradicted: cd.contradicted } : {}),
    };
    engine.logClaude(entry);
    historyClaude(historyRef(engine, broker, s), 'CLAUDE', { ...entry, why: `${cd.why} (opinion only: a rule blocks it)` });
    recordRefused(engine, broker, a, { ...s, entry: checked.entry, stopLoss: checked.stop, target: checked.target }, 'REJECTED',
      `Claude ${cd.verdict}: ${cd.why} — ${detail}`, cd.verdict === 'CONFIRM' ? 'REVIEW_CONFIRM' : 'REVIEW_OTHER');
  } finally {
    claudeReviews.running = false;
  }
}

/** F&O opinions a day, inside the shared daily cap. On 28 and 29 Dec 2026 about 8 setups a day passed the rules. */
const CLAUDE_FNO_OPINIONS_PER_DAY = 60;
const fnoOpinions = { day: '', keys: new Set<string>() };
/**
 * Ask Claude about an F&O setup that passed the rules, once per name, side and strategy a day, and write the answer to
 * the history (`fnoClaudeOpinion`). The trade does not wait for it and never depends on it: after 20 graded setups the
 * record shows whether Claude picks F&O trades as it does shares.
 */
async function fnoOpinion(engine: EngineUnit, broker: BrokerId, s: LiveSetup, others: ConsensusDecision): Promise<void> {
  if (!engine.auto.fnoClaudeOpinion || !claudeVerifier.configured) return;
  const today = istDateKey(clock.now());
  if (fnoOpinions.day !== today) Object.assign(fnoOpinions, { day: today, keys: new Set<string>() });
  const key = `${s.symbol}|${s.side}|${s.primaryStrategyId}`;
  if (fnoOpinions.keys.has(key) || fnoOpinions.keys.size >= CLAUDE_FNO_OPINIONS_PER_DAY) return;
  fnoOpinions.keys.add(key);
  const checked = claudeInputFor(engine, broker, s, others);
  const cd = await claudeVerifier.verify(checked, { review: true });
  history.step(historyRef(engine, broker, s), 'CLAUDE', `${cd.ok ? cd.verdict : 'No answer'}: ${cd.why} (F&O: opinion only)`, {
    opinion: true, verdict: cd.ok ? cd.verdict : null, entryGrade: cd.entry, stopGrade: cd.stop, targetGrade: cd.target, codes: [...cd.codes],
    confidence: cd.confidence, latencyMs: cd.latencyMs, entry: checked.entry, stop: checked.stop, target: checked.target, input: claudeEntryPayload(checked),
  });
}

/** Plan-only Claude calls per IST day, inside the shared daily cap, so entries always have calls left. */
const CLAUDE_PLANS_PER_DAY = 300;
const claudePlans = {
  day: '',
  total: 0,
  asks: new Map<string, PlanAsk>(),
  /** Setups that passed every rule and that Claude itself refused: worth one try with better levels. */
  refused: new Map<string, { at: number; why: string }>(),
  running: new Set<BrokerId>(),
};
const planKey = (broker: BrokerId, s: Pick<LiveSetup, 'symbol' | 'side' | 'primaryStrategyId'>): string => `${broker}|${s.symbol}|${s.side}|${s.primaryStrategyId}`;

/** Claude's "no" to re-planning a setup today, PAPER and LIVE alike; read back from the saved log after a restart. */
const claudeNo = { day: '', setups: new Map<string, PlanRefusal>() };
function claudeNoToday(engine: EngineUnit): Map<string, PlanRefusal> {
  const today = istDateKey(clock.now());
  if (claudeNo.day !== today) {
    claudeNo.day = today;
    claudeNo.setups = planRefusals(engine.claudeLog, istDayStartMs());
  }
  return claudeNo.setups;
}
const claudeSaidNo = (engine: EngineUnit, s: LiveSetup): PlanRefusal | undefined =>
  claudeNoToday(engine).get(setupKey({ symbol: s.symbol, side: s.side, strategyId: s.primaryStrategyId }));

/** Trades without the NIFTY's direction, or a second time today, only as a strong entry that passes every rule by itself: its levels are not re-planned. */
const strongOnly = (s: Pick<LiveSetup, 'confirmFor'>): boolean =>
  s.confirmFor?.some((c) => c !== 'UNRANKED') === true;

function noteClaudeRefused(broker: BrokerId, s: LiveSetup, why: string): void {
  if (s.route === 'EQ_INTRADAY') claudePlans.refused.set(planKey(broker, s), { at: clock.ms(), why });
}

/**
 * Let Claude re-plan the best equity intraday setup that only its price levels
 * block, or that Claude refused: an entry resting on a pullback, a stop and a
 * target (`claudeReplan`). Claude's plan trades only if it passes
 * `checkClaudePlan` and then every rule in `decide`, at the live price, and the
 * normal AI, sizing, cost and funds checks in `act`. PAPER only when Claude is on for it.
 */
async function replanWithClaude(engine: EngineUnit, broker: BrokerId, results: readonly LiveAnalysis[]): Promise<void> {
  const auto = engine.auto;
  if (engine.id !== 'equity' || !auto.enabled || !auto.claudeReplan || !claudeVerifier.configured) return;
  // LIVE's rules only: aggressive PAPER trades these setups anyway, tagged.
  if (broker === 'PAPER' && (!auto.paperMirrorLive || !claudeRules(auto, 'PAPER').ask)) return;
  if (pricesIncomplete(MARKET_KEY)) return;
  if (claudePlans.running.has(broker) || !engine.verdict(sharedRiskInputs(engine), broker).allowEntries) return;
  const now = clock.ms();
  const minutes = istMinutes(clock.now());
  const today = istDateKey(clock.now());
  if (minutes < NORMAL_ENTRY_MIN || (auto.lastIntradayEntryMin > 0 && minutes >= auto.lastIntradayEntryMin)) return;
  if (claudePlans.day !== today) {
    claudePlans.day = today;
    claudePlans.total = 0;
    claudePlans.asks.clear();
    claudePlans.refused.clear();
  }
  if (claudePlans.total >= CLAUDE_PLANS_PER_DAY) return;
  const refusedByClaude = (s: LiveSetup): string | null => {
    const r = claudePlans.refused.get(planKey(broker, s));
    return s.eligible && r && now - r.at < PLAN_RETRY_MS ? r.why : null;
  };
  const niftyNow = analyzerFor(engine.id).marketSideNow(auto);
  const next = results
    .flatMap((a) => a.setups.filter((s) => s.style === 'INTRADAY' && (s.levelsBlocked || refusedByClaude(s) !== null)).map((s) => ({ a, s })))
    .filter(({ a, s }) => {
      if (strongOnly(s) || planMarketBlocker(s.side, niftyNow, auto) !== null) return false;
      if (engine.trader.holds(a.instrumentKey, broker) || pricesIncomplete(a.instrumentKey)) return false;
      const ltp = lastLtp.get(a.instrumentKey);
      if (ltp === undefined || repriceToMarket(s, ltp).invalid) return false;
      return !claudeSaidNo(engine, s) && planAskDue(claudePlans.asks.get(planKey(broker, s)), now);
    })
    .sort((x, y) => compareEntries(x.s, y.s))[0];
  if (!next) return;
  const { a, s } = next;
  const key = planKey(broker, s);
  const askedBefore = claudePlans.asks.get(key);
  const input = claudeInputFor(engine, broker, s, null);
  const limits = planLimits(s.side, input.entry, input.atr5m, input.dailyAtr, input.day, auto);
  if (!limits || !input.atr5m) {
    claudePlans.asks.set(key, planAsked(askedBefore, now, true));
    return;
  }
  const atr5m = input.atr5m;
  const problems = s.eligible ? [refusedByClaude(s)!] : [...s.blockers];

  claudePlans.running.add(broker);
  try {
    if (broker === 'UPSTOX') {
      const since = istDayStartMs();
      const used = liveReplansUsed(await positionStore.loadSince(since), engine.trader.positions.values(), since);
      if (used >= auto.claudeReplanMaxLive) return;
    }
    claudePlans.asks.set(key, planAsked(askedBefore, now, true));
    // The other models vote first, so Claude knows their objections when it plans; without their answer it plans alone.
    const lead = auto.aiReview ? s.votes.find((v) => v.strategyId === s.primaryStrategyId)?.signal : undefined;
    const others = lead ? await aiReviewer.review(lead, { remote: true, order: true, claudeDecides: true }).catch(() => null) : null;
    // Claude is asked for a little more than the rules need, so a small price move does not sink a good plan.
    const planInput = {
      ...claudeInputFor(engine, broker, s, others), problems,
      limits: { ...limits, minStopPct: limits.minStopPct + 0.05, minRewardRisk: Math.round((limits.minRewardRisk + 0.1) * 100) / 100 },
    };
    const cd = await claudeVerifier.plan(planInput);
    if (!cd.ok) claudePlans.asks.set(key, planAsked(askedBefore, clock.ms(), false));
    if (!cd.reused) claudePlans.total++;
    if (cd.ok && cd.verdict === 'REJECT') {
      const no = claudeNoToday(engine);
      const id = setupKey({ symbol: s.symbol, side: s.side, strategyId: s.primaryStrategyId });
      if (!no.has(id)) no.set(id, { at: clock.ms(), why: cd.why });
      // An older CONFIRM no longer stands: the next entry of this setup asks Claude again.
      if (!cd.reused) claudeVerifier.forget({ symbol: s.symbol, side: s.side, strategyId: s.primaryStrategyId });
    }
    // The other ledger already logged this refusal.
    if (cd.reused && cd.verdict === 'REJECT') return;
    const planned = cd.ok && cd.verdict === 'CONFIRM';
    const risk = Math.abs(cd.entry - cd.stop);
    const entry: ClaudeLogEntry = {
      at: clock.ms(), mode: broker === 'UPSTOX' ? 'LIVE' : 'PAPER', symbol: a.symbol, strategyId: s.primaryStrategyId, side: s.side,
      entry: planned ? cd.entry : input.entry, stop: planned ? cd.stop : input.stop, target: planned ? cd.target : input.target,
      rewardRisk: planned ? (risk > 0 ? Math.round((Math.abs(cd.target - cd.entry) / risk) * 100) / 100 : 0) : input.rewardRisk,
      verdict: cd.ok ? cd.verdict : null, entryGrade: null, stopGrade: null, targetGrade: null,
      codes: cd.codes, why: cd.why, confidence: cd.confidence, enforced: true, reused: cd.reused, latencyMs: cd.latencyMs,
      outcome: null, detail: null, tagged: false, input: claudePlanPayload(planInput),
      plan: { kind: cd.kind, waitMin: cd.waitMin, problems, was: { entry: input.entry, stop: input.stop, target: input.target, rewardRisk: input.rewardRisk } },
    };
    engine.logClaude(entry);
    historyClaude(historyRef(engine, broker, s), 'CLAUDE_PLAN', entry);
    const drop = (detail: string, review: 'REVIEW_CONFIRM' | 'REVIEW_OTHER'): void => {
      entry.outcome = planned ? 'REJECTED' : 'REVIEW';
      entry.detail = detail;
      console.log(`[claude:plan] ${broker} ${a.symbol} ${s.side} ${s.primaryStrategyId}: ${detail}`);
      if (planned) history.step(historyRef(engine, broker, s), 'REFUSED', detail, { gate: 'CLAUDE_PLAN' });
      if (cd.ok) recordRefused(engine, broker, a, { ...s, entry: entry.entry, stopLoss: entry.stop, target: entry.target }, 'REJECTED', `Claude plan ${cd.verdict}: ${cd.why} — ${detail}`, review);
    };
    if (!planned) return drop(`No better plan. The engine had refused it: ${problems.join('; ')}`, 'REVIEW_OTHER');

    const check = () => checkClaudePlan(cd, s.side, lastLtp.get(a.instrumentKey) ?? 0, atr5m, limits, auto.claudeReplanMinConfidence);
    const first = check();
    if (!first.ok) return drop(`Plan dropped: ${first.reason}`, 'REVIEW_CONFIRM');
    const target = equityTargets().find((t) => t.instrumentKey === a.instrumentKey);
    if (!target) return drop('Plan dropped: the stock left the scan list', 'REVIEW_CONFIRM');
    // One order at a time per ledger: wait for an entry already under way, then judge the plan on what is open now.
    for (let i = 0; i < 40 && engine.isActing(broker); i++) await new Promise((r) => setTimeout(r, 250));
    if (engine.isActing(broker)) return drop('Plan dropped: another entry was still being placed', 'REVIEW_CONFIRM');
    engine.setActing(broker, true);
    try {
      const again = check();
      if (!again.ok) return drop(`Plan dropped: ${again.reason}`, 'REVIEW_CONFIRM');
      if (!engine.auto.enabled || !engine.auto.claudeReplan || (broker === 'UPSTOX' && !engine.isLive())) return drop('Plan dropped: switched off meanwhile', 'REVIEW_CONFIRM');
      if (engine.trader.holds(a.instrumentKey, broker)) return drop('Plan dropped: already holding the stock', 'REVIEW_CONFIRM');
      const dead = planEntryBlocker(s, again.plan);
      if (dead) return drop(`Plan dropped: ${dead}`, 'REVIEW_CONFIRM');
      // The models and Claude took some seconds: judge the plan on the market as it is now.
      const { marketSide: _then, ...planOnly } = replannedSetup(s, again.plan, lastLtp.get(a.instrumentKey) ?? again.plan.entry);
      const marketSide = analyzerFor(engine.id).marketSideNow(engine.auto);
      const against = planMarketBlocker(s.side, marketSide, engine.auto);
      if (against) return drop(`Plan dropped by the rules: ${against}`, 'REVIEW_CONFIRM');
      const replanned: LiveSetup = { ...planOnly, ...(marketSide !== undefined ? { marketSide } : {}), aboveVwapPct: analyzerFor(engine.id).aboveVwapNow() };
      const at = istMinutes(clock.now());
      const d = decide(replanned, target, engine.auto, { ...decisionContext(engine, broker), minutesIst: at });
      if (strongOnly(d)) return drop('Plan dropped by the rules: the NIFTY turned, or the stock was traded, meanwhile', 'REVIEW_CONFIRM');
      if (d.route !== 'EQ_INTRADAY' || d.blockers.length > 0) return drop(`Plan dropped by the rules: ${d.blockers.join('; ') || 'not an intraday equity trade'}`, 'REVIEW_CONFIRM');
      const cutoff = clock.ms() + (engine.auto.lastIntradayEntryMin > 0 ? (engine.auto.lastIntradayEntryMin - at) * 60_000 : Number.MAX_SAFE_INTEGER);
      engine.cooldown.set(`${broker}|${a.instrumentKey}|${s.style}`, clock.ms() + 5 * 60_000);
      await act(engine, a, { ...replanned, route: d.route, eligible: true, blockers: [], ...(d.confirmFor ? { confirmFor: d.confirmFor } : {}) }, broker, {
        checked: again.plan,
        entry,
        expiresAt: Math.min(clock.ms() + Math.max(10, cd.waitMin) * 60_000, cutoff),
        recheck: () => {
          const c = check();
          if (!c.ok) return c.reason;
          // Sent as a market order: once the price has left the pullback again, it would buy too high.
          return again.plan.kind === 'NOW' && c.plan.kind !== 'NOW' ? 'price left the pullback again' : null;
        },
      });
    } finally {
      engine.setActing(broker, false);
    }
  } finally {
    claudePlans.running.delete(broker);
  }
}

const replanInBackground = (engine: EngineUnit, broker: BrokerId, results: readonly LiveAnalysis[]): void => {
  void replanWithClaude(engine, broker, results).catch((e) => console.warn('[claude] plan failed:', e instanceof Error ? e.message : e));
};

/** A waiting order whose setup has died is cancelled at the next closed bar, PAPER and LIVE alike (`recheckWaiting`). */
function recheckWaitingOrders(engine: EngineUnit, batch: readonly Target[]): void {
  if (!engine.auto.recheckWaiting) return;
  for (const p of engine.trader.live()) {
    if (!isWaitingRetest(p)) continue;
    const target = batch.find((t) => t.instrumentKey === p.instrumentKey);
    const why = target ? waitingOrders.why(p, target, engine.auto, registry.activeParams()) : null;
    if (why === null) continue;
    void engine.trader.exit(p.id, 'SETUP_GONE', why)
      .then((r) => console.log(`[waiting] ${p.symbol} ${p.broker}: ${r.ok ? 'cancelled' : `not cancelled (${r.detail})`}, ${why}`))
      .catch((e) => console.warn(`[waiting] ${p.symbol} not cancelled:`, e instanceof Error ? e.message : e));
  }
}

async function runEngineCycle(engine: EngineUnit): Promise<void> {
  if (engine.reconcileArmExpiry()) {
    console.log(`[mode:${engine.id}] LIVE arm expired at session end — switched back to PAPER`);
  }
  if (engine.power === 'OFF') return;
  engine.rollAutoDay();
  const batch = targetsThisCycle(engine.id);
  const activeBroker = engine.trader.activeBroker;
  const ctx = decisionContext(engine, activeBroker);
  const results = await analyzerFor(engine.id).analyzeAsync(
    batch,
    registry.activeParams(),
    activeBroker === 'PAPER' ? undefined : engine.auto.strategies,
    engine.auto,
    ctx,
  );
  if (engine.id === 'equity') void refreshFocusAi();
  historyStocks(engine);
  historySetups(engine, activeBroker, results);

  if (engine.id === 'equity') recheckWaitingOrders(engine, batch);
  await maybeActOnRanked(engine, activeBroker, results, ctx);
  // Not awaited: a plan or a review must never hold up an entry.
  replanInBackground(engine, activeBroker, results);
  void reviewBlockedWithClaude(engine, activeBroker, results).catch((e) => console.warn('[claude] review failed:', e instanceof Error ? e.message : e));

  // Shadow PAPER while LIVE: runs on its own per-broker acting lock so it can NEVER block or
  // conflict with LIVE Upstox entries, while all 36 strategies keep building ranking evidence.
  if (activeBroker === 'UPSTOX' && engine.isLive() && engine.auto.paperShadowWhenLive && engine.auto.enabled && !engine.isActing('PAPER')) {
    const paperCtx = decisionContext(engine, 'PAPER');
    const paperResults = await shadowAnalyzers[engine.id].analyzeAsync(
      batch,
      registry.activeParams(),
      undefined,
      engine.auto,
      paperCtx,
    );
    historySetups(engine, 'PAPER', paperResults);
    await maybeActOnRanked(engine, 'PAPER', paperResults, paperCtx);
    replanInBackground(engine, 'PAPER', paperResults);
  }
}

let liveCycleRunning = false;
let lastOffHoursCycleMs = 0;

/** True during NSE weekday session window (09:00–15:35 IST on trading days). */
function isMarketAnalysisWindow(): boolean {
  if (nse.closedReason()) return false;
  const mins = istMinutes(clock.now());
  return mins >= FINDER_FROM && mins <= SESSION.CLOSE + 5;
}

/** Run Equity (Intraday & Swing) and F&O engines concurrently, with overlap guard and off-hours throttle. */
async function liveCycle(): Promise<void> {
  if (liveCycleRunning) return;
  const now = clock.ms();
  if (!isMarketAnalysisWindow()) {
    // Off-hours (nights & weekends): keep arm-expiry & day-rollover checked every 60s instead of spinning every 2s.
    if (now - lastOffHoursCycleMs < 60_000) return;
    lastOffHoursCycleMs = now;
  }
  liveCycleRunning = true;
  try {
    const outcomes = await Promise.allSettled([runEngineCycle(equity), runEngineCycle(fno)]);
    for (const [idx, o] of outcomes.entries()) {
      if (o.status === 'rejected') {
        console.error(`[live:${idx === 0 ? 'equity' : 'fno'}]`, o.reason);
      }
    }
  } finally {
    liveCycleRunning = false;
  }
}

/** Realtime AI read on the Equity focus stock, refreshed when its setup changes (≤ every 20 s). */
const focusAi = { sig: '', at: 0, decision: null as AiDecision | null };
async function refreshFocusAi(): Promise<void> {
  if (!shared.focus) return;
  const a = equityAnalyzer.results.get(shared.focus.instrumentKey);
  const best = a?.setups.slice().sort((x, y) => y.quality - x.quality)[0];
  const lead = best?.votes.find((v) => v.strategyId === best.primaryStrategyId)?.signal;
  if (!best || !lead) return;
  const sig = `${best.style}|${best.side}|${best.primaryStrategyId}`;
  if (sig === focusAi.sig && clock.ms() - focusAi.at < 20_000) return;
  focusAi.sig = sig;
  focusAi.at = clock.ms();
  focusAi.decision = await aiReviewer.review(lead, { remote: equity.isLive() || equity.auto.aiLlmInPaper });
}

let warmingCandles = false;
/** When each key was last sent for warm-up, so a key that stays empty is not re-fetched every sweep. */
const warmTriedAt = new Map<string, number>();

/** Warmed first and never held back by the REST budget: NIFTY, F&O underlyings, open positions, the focus stock. */
function warmPriorityKeys(): Set<string> {
  return new Set([
    MARKET_KEY, ...fnoDesk.feedKeys(),
    ...[...fnoDesk.states.values()].map((d) => d.signalKey).filter((k): k is string => Boolean(k)),
    ...allEngines().flatMap((e) => e.trader.live().map((p) => p.instrumentKey)),
    ...(shared.focus ? [shared.focus.instrumentKey] : []),
    ...(shared.singleTarget ? [shared.singleTarget.instrumentKey] : []),
  ]);
}

/** Load prior-session, today's and daily bars for an instrument, optionally skipping already cached series. */
/** Day on which each key's today bars were last fetched in full (tick-built bars alone do not count). */
const intradayFetchedDay = new Map<string, string>();
const todayBarsMissing = (key: string): boolean => needsTodayBars({
  marketStarted: istMinutes(clock.now()) >= SESSION.OPEN + 5,
  bars: intradayCandlesCache.get(key)?.length ?? 0,
  fetchedDay: intradayFetchedDay.get(key),
  today: istDateKey(clock.now()),
});

/** Day each key's prior-session and daily bars were fetched (or restored from disk) for. */
const priorBarsDay = { history: new Map<string, string>(), daily: new Map<string, string>() };
const hasPriorBars = (key: string, today: string): boolean =>
  priorBarsDay.history.get(key) === today && priorBarsDay.daily.get(key) === today;

/** A stock whose morning (or prior sessions) is not loaded yet has a wrong VWAP, day range and opening range: no entries on it. */
const pricesIncomplete = (key: string): boolean =>
  priorBarsDay.history.get(key) !== istDateKey(clock.now())
  || (todayBarsMissing(key) && !((savedBarsUntil.get(key) ?? 0) > clock.ms() && (intradayCandlesCache.get(key)?.length ?? 0) > 0));

/** Until when each stock's bars restored after a restart may stand in for the fetch still queued. */
const savedBarsUntil = new Map<string, number>();
const TODAY_BARS_PATH = resolve(dirname(PRIOR_BARS_PATH), 'today-bars.json.gz');
let todayBarsSaved = '';
let savingTodayBars = false;
/** Save today's closed bars of every fully loaded stock, once per new bar and at shutdown. */
async function persistTodayBars(): Promise<void> {
  if (savingTodayBars) return;
  const now = clock.ms();
  const today = istDateKey(clock.now());
  const bars = new Map<string, Candle[]>();
  for (const [key, all] of intradayCandlesCache) {
    if (intradayFetchedDay.get(key) !== today) continue;
    const closed = all.filter((b) => b.ts + 5 * 60_000 <= now && istDateKey(new Date(b.ts)) === today);
    if (closed.length > 0) bars.set(key, closed);
  }
  const sig = `${today}|${[...bars].map(([key, b]) => `${key}:${b.length}`).join(',')}`;
  if (bars.size === 0 || sig === todayBarsSaved) return;
  savingTodayBars = true;
  try {
    await saveTodayBars(TODAY_BARS_PATH, today, bars);
    todayBarsSaved = sig;
  } catch (e) {
    console.warn('[candles] today bars not saved:', e instanceof Error ? e.message : e);
  } finally {
    savingTodayBars = false;
  }
}

async function restoreTodayBars(): Promise<void> {
  const today = istDateKey(clock.now());
  const open = new Date(`${today}T09:15:00+05:30`).getTime();
  let usable = 0;
  for (const [key, bars] of await loadTodayBars(TODAY_BARS_PATH, today)) {
    const until = savedBarsGoodUntil(bars, open, clock.ms());
    if (until === null) continue;
    intradayCandlesCache.set(key, bars);
    savedBarsUntil.set(key, until);
    usable++;
  }
  if (usable > 0) console.log(`[candles] ${usable} stocks' bars of today restored from disk, until their fetch`);
}

let priorBarsSaved = '';
let savingPriorBars = false;
/** Save the prior bars fetched today, so a restart only has to fetch today's. */
async function persistPriorBars(): Promise<void> {
  if (savingPriorBars || seedingWarmup || warmingCandles) return;
  const today = istDateKey(clock.now());
  const bars = new Map<string, PriorBars>();
  // Every loaded stock, not only today's list: after a restart the list starts at the 12 defaults.
  for (const [key, history] of historyCache) {
    const daily = dailyCandlesCache.get(key);
    if (history.length && daily?.length && hasPriorBars(key, today)) bars.set(key, { history, daily });
  }
  const sig = `${today}|${[...bars.keys()].sort().join(',')}`;
  if (bars.size === 0 || sig === priorBarsSaved) return;
  savingPriorBars = true;
  try {
    await savePriorBars(PRIOR_BARS_PATH, today, bars);
    priorBarsSaved = sig;
  } catch (e) {
    console.warn('[candles] prior bars not saved:', e instanceof Error ? e.message : e);
  } finally {
    savingPriorBars = false;
  }
}

async function restorePriorBars(): Promise<void> {
  const today = istDateKey(clock.now());
  const bars = await loadPriorBars(PRIOR_BARS_PATH, today);
  for (const [key, b] of bars) {
    historyCache.set(key, [...b.history]);
    dailyCandlesCache.set(key, [...b.daily]);
    priorBarsDay.history.set(key, today);
    priorBarsDay.daily.set(key, today);
  }
  if (bars.size > 0) console.log(`[candles] ${bars.size} stocks' prior sessions restored from disk`);
}

async function loadCandles(key: string, opts: { onlyMissing?: boolean } = {}): Promise<{ rateLimited: boolean }> {
  const today = istDateKey(clock.now());
  const yesterday = istDateKey(new Date(clock.ms() - 86_400_000));
  const weekAgo = istDateKey(new Date(clock.ms() - 8 * 86_400_000));
  const yearAgo = istDateKey(new Date(clock.ms() - 400 * 86_400_000));
  // Bars kept from an earlier day do not count: a stock picked again days later would miss the sessions between.
  const needHist = !opts.onlyMissing || (historyCache.get(key)?.length ?? 0) === 0 || priorBarsDay.history.get(key) !== today;
  // Not before 09:20: the first bar is not closed, and the call would only spend the candle budget.
  const needIntra = !opts.onlyMissing || todayBarsMissing(key);
  const needDaily = !opts.onlyMissing || (dailyCandlesCache.get(key)?.length ?? 0) === 0 || priorBarsDay.daily.get(key) !== today;
  if (!needHist && !needIntra && !needDaily) return { rateLimited: false };

  let rateLimited = false;
  if (needHist) {
    const hist = await client.historicalCandles(key, 'minutes', 5, yesterday, weekAgo);
    if (hist.ok) {
      historyCache.set(key, hist.value);
      priorBarsDay.history.set(key, today);
    } else {
      if (hist.error.kind === 'RATE_LIMITED') rateLimited = true;
      console.warn(`[candles] ${key} history failed: ${hist.error.message}`);
    }
  }
  if (needIntra && !rateLimited) {
    const intra = await client.intradayCandles(key, 'minutes', 5);
    if (intra.ok) {
      // Keep a bar the ticks closed while the fetch was under way; fetched bars win where both exist.
      const ticked = (intradayCandlesCache.get(key) ?? []).filter((b) => istDateKey(new Date(b.ts)) === today);
      intradayCandlesCache.set(key, mergeCandles(ticked, intra.value));
      const sessionOpenMs = new Date(`${today}T09:15:00+05:30`).getTime();
      if (todayFetchComplete({ minutesIst: istMinutes(clock.now()), bars: intra.value, sessionOpenMs })) intradayFetchedDay.set(key, today);
      const last = intra.value[intra.value.length - 1];
      if (last && !lastLtp.has(key)) lastLtp.set(key, last.close);
    } else if (intra.error.kind === 'RATE_LIMITED') {
      rateLimited = true;
    }
  }
  if (needDaily && !rateLimited) {
    const daily = await client.historicalCandles(key, 'days', 1, today, yearAgo);
    if (daily.ok && daily.value.length > 0) {
      dailyCandlesCache.set(key, daily.value);
      priorBarsDay.daily.set(key, today);
    } else if (!daily.ok) {
      if (daily.error.kind === 'RATE_LIMITED') rateLimited = true;
      console.warn(`[candles] ${key} daily failed: ${daily.error.message}`);
    }
  }
  return { rateLimited };
}

/**
 * Pace historical/daily/intraday warmup for newly picked stocks without triggering
 * Upstox HTTP 429 bursts, and keep retrying only stocks still missing candles.
 */
async function warmMissingCandles(): Promise<void> {
  if (warmingCandles) return;
  const fnoKeys = (fno?.fnoConfig.deskEnabled || !fno?.isLive())
    ? [...fnoDesk.states.values()].map((d) => d.signalKey).filter(Boolean)
    : [];
  const fnoSet = new Set(fnoKeys);
  const today = istDateKey(clock.now());
  // The NIFTY too: without its morning every stock is judged against a wrong open.
  const candidates = new Set([MARKET_KEY, ...watchlist.keys(), ...fnoKeys]);
  const missing = [...candidates].filter(
    (k) => (historyCache.get(k)?.length ?? 0) === 0
      || (dailyCandlesCache.get(k)?.length ?? 0) === 0
      || !hasPriorBars(k, today)
      || todayBarsMissing(k),
  );
  if (missing.length === 0) return;

  const priority = warmPriorityKeys();
  const queue = warmQueue(missing, { priority, triedAt: warmTriedAt, now: clock.ms(), retryMs: warmRetryMs(istMinutes(clock.now())) });
  if (queue.length === 0) return;

  warmingCandles = true;
  try {
    let loaded = 0;
    let deferred = 0;
    let nonPriorityLoaded = 0;
    // Pace at most 30 non-priority stocks per pass so large universes never spike the 30-min candle budget.
    const MAX_NON_PRIORITY_PER_PASS = 30;
    for (const key of queue) {
      if (key !== MARKET_KEY && !watchlist.has(key) && !fnoSet.has(key)) continue;
      if (!priority.has(key) && (restBudgetPct() >= WARM_BUDGET_PCT || nonPriorityLoaded >= MAX_NON_PRIORITY_PER_PASS)) {
        deferred++;
        continue;
      }
      warmTriedAt.set(key, clock.ms());
      const { rateLimited } = await loadCandles(key, { onlyMissing: true });
      if (!rateLimited) {
        loaded++;
        if (!priority.has(key)) nonPriorityLoaded++;
      }
      await new Promise((r) => setTimeout(r, rateLimited ? 2500 : 160));
    }
    if (loaded > 0 || deferred > 0) {
      console.log(`[candles] warmed ${loaded}/${queue.length} queued stocks${deferred ? ` (${deferred} wait: REST budget ${restBudgetPct()}%)` : ''}`);
    }
  } finally {
    warmingCandles = false;
  }
}

/** Strip candle-heavy signal objects for the dashboard. */
function analysisView(a: LiveAnalysis): unknown {
  const vote = (v: LiveSetup['votes'][number]) => ({
    strategyId: v.strategyId, name: v.name, style: v.style, side: v.side, confidence: v.confidence, reasons: v.reasons,
  });
  return {
    instrumentKey: a.instrumentKey, symbol: a.symbol, ltp: a.ltp, analyzedAt: a.analyzedAt,
    votes: a.votes.map(vote),
    setups: a.setups.map(({ votes, ...rest }) => ({ ...rest, votes: votes.map(vote) })),
  };
}

// ─────────────────────────────── loops ───────────────────────────────

const sseClients = new Set<ServerResponse>();
function broadcastSse(event: string, data: unknown): void {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of sseClients) {
    try { c.write(payload); } catch { sseClients.delete(c); }
  }
}

let pollingInProgress = false;
/** Upstox's full-quote endpoint takes up to 500 instruments per call. */
const QUOTE_BATCH = 500;

function trackedFeedKeys(): string[] {
  // A powered-OFF engine subscribes nothing but the positions it still holds.
  const eqOn = equity?.power !== 'OFF';
  const fnoOn = fno?.power !== 'OFF';
  return [...new Set([
    ...(eqOn || fnoOn ? [MARKET_KEY] : []),
    ...(eqOn ? watchlist.keys() : []),
    ...(fnoOn && (fno?.fnoConfig.deskEnabled || !fno?.isLive()) ? fnoDesk.feedKeys() : []),
    ...(eqOn && shared.focus?.instrumentKey ? [shared.focus.instrumentKey] : []),
    ...(eqOn && shared.singleTarget?.instrumentKey ? [shared.singleTarget.instrumentKey] : []),
    ...allLivePositions().map((p) => p.instrumentKey),
  ])];
}

/**
 * REST fallback while the WebSocket is not ticking (or for any newly auto-picked /
 * held instrument not receiving ticks): full-quote poll of stale or all tracked keys.
 */
async function pollQuotesOnce(onlyKeys?: readonly string[]): Promise<void> {
  if (pollingInProgress) return;
  const keys = onlyKeys && onlyKeys.length > 0 ? [...new Set(onlyKeys)] : trackedFeedKeys();
  if (keys.length === 0) return;

  pollingInProgress = true;
  transport.onHttpPoll();
  try {
    for (let i = 0; i < keys.length; i += QUOTE_BATCH) {
      const res = await client.quotes(keys.slice(i, i + QUOTE_BATCH));
      if (!res.ok) {
        console.warn('[quote-poller] fallback poll error:', res.error.message);
        continue;
      }
      for (const q of res.value) {
        // Intraday, a quote's ohlc.close is the LTP itself; the previous close
        // is LTP minus net_change. Using ohlc.close pinned day change at 0%.
        const prevClose = q.net_change != null ? q.last_price - q.net_change : undefined;
        applyTick({
          instrumentKey: q.instrument_token,
          ltp: q.last_price,
          ts: clock.ms(),
          // Indices report no volume; leave it out rather than feed the candle builder a null.
          ...(q.volume != null ? { volume: q.volume } : {}),
          ...(prevClose !== undefined && prevClose > 0 ? { close: prevClose } : {}),
          source: 'HTTP_POLLING',
        });
        const s = watchlist.get(q.instrument_token);
        if (s && q.ohlc && istMinutes(clock.now()) >= SESSION.OPEN) {
          if (q.ohlc.open && q.ohlc.open > 0) s.open = q.ohlc.open;
          if (q.ohlc.high && q.ohlc.high > 0) s.high = Math.max(s.high, q.ohlc.high);
          if (q.ohlc.low && q.ohlc.low > 0) s.low = s.low === 0 ? q.ohlc.low : Math.min(s.low, q.ohlc.low);
        }
      }
    }
  } catch (err) {
    console.warn('[quote-poller] fallback poll error:', err instanceof Error ? err.message : err);
  } finally {
    pollingInProgress = false;
  }
}

let lastFnoChainRefreshMs = 0;

function startLoops(): void {
  // Strategy records drive the losing-strategy pause; trades also refresh them on close.
  void refreshStrategyRecords().catch((e) => console.error('[records]', e));
  setInterval(() => void refreshStrategyRecords().catch((e) => console.error('[records]', e)), 60_000);

  // Resilient market feed poller + TransportGuard WS failover & auto-recovery probe.
  // When WS_LIVE is healthy, only backfill truly cold or quiet instruments at relaxed cadences
  // so Upstox's 30-min REST budget stays ~20–35% instead of polling every 2s on quiet midcaps/options.
  let lastColdBackfillAt = 0;
  let lastLiveBackfillAt = 0;
  let lastPaperBackfillAt = 0;
  let lastGeneralBackfillAt = 0;
  setInterval(() => {
    const mins = istMinutes(clock.now());
    if (mins < SESSION.OPEN - 15 || mins > SESSION.CLOSE + 15) return;
    // A closed day's quotes would pass for fresh ticks and build flat bars.
    if (indianEnginesIdle() || nse.closedReason()) return;
    const now = clock.ms();
    const staleness = shared.lastTickMs === null ? Infinity : now - shared.lastTickMs;

    if (feed.refusalWaitMs() === 0 && transport.shouldProbeWsRecovery()) {
      console.log('[transport] probing WebSocket recovery...');
      void feed.reconnect().catch((e) => console.warn('[transport] WS recovery probe failed:', e instanceof Error ? e.message : e));
    }

    const limStats = client.http.limiterStats();
    const totalUsed30m = limStats.standard.last30Min + limStats.candle.last30Min;
    const pollOpts = {
      hasLivePositions: allLivePositions().some((p) => p.broker === 'UPSTOX'),
      budgetPct30m: Math.round((totalUsed30m / 1400) * 100),
    };

    if (transport.isForcedHttp || transport.isHttpFallback || !feed.isConnected || staleness >= 2500) {
      if (feed.isConnected && staleness >= 10_000 && mins >= SESSION.OPEN && mins < SESSION.CLOSE) {
        transport.onStaleMarketFeed(staleness);
      }
      if (transport.canPollNow(pollOpts)) {
        void pollQuotesOnce();
      }
      return;
    }

    const tracked = trackedFeedKeys();
    const due: string[] = [];

    // 1. Newly subscribed instruments that have never received a tick yet (checked every 5s)
    if (now - lastColdBackfillAt >= 5_000) {
      const cold = tracked.filter((k) => !lastTickByKey.has(k));
      if (cold.length > 0) {
        due.push(...cold);
        lastColdBackfillAt = now;
      }
    }

    // 2. LIVE (real-money Upstox) positions + NIFTY index: backfill if quiet > 15s (every 15s)
    if (now - lastLiveBackfillAt >= 15_000) {
      const liveKeys = [MARKET_KEY, ...allLivePositions().filter((p) => p.broker === 'UPSTOX').map((p) => p.instrumentKey)];
      const staleLive = staleInstruments(liveKeys, lastTickByKey, now, 15_000);
      if (staleLive.length > 0) {
        due.push(...staleLive);
        lastLiveBackfillAt = now;
      }
    }

    // 3. PAPER open positions: backfill if quiet > 45s (every 30s)
    if (now - lastPaperBackfillAt >= 30_000) {
      const paperKeys = allLivePositions().filter((p) => p.broker !== 'UPSTOX').map((p) => p.instrumentKey);
      const stalePaper = staleInstruments(paperKeys, lastTickByKey, now, 45_000);
      if (stalePaper.length > 0) {
        due.push(...stalePaper);
        lastPaperBackfillAt = now;
      }
    }

    // 4. General watchlist & F&O underlyings: backfill only if silent > 90s (every 45s)
    if (now - lastGeneralBackfillAt >= 45_000) {
      const staleGen = staleInstruments(tracked, lastTickByKey, now, 90_000);
      if (staleGen.length > 0) {
        due.push(...staleGen);
        lastGeneralBackfillAt = now;
      }
    }

    if (due.length > 0 && transport.canPollNow()) {
      void pollQuotesOnce([...new Set(due)]);
    }
  }, 2_000);

  setInterval(() => {
    void liveCycle().catch((e) => console.error('[live]', e));
  }, cfg.TF_ANALYSIS_INTERVAL_MS);

  // The day's movers for Equity.
  const runUniverseSweep = () => {
    if (equity.power === 'OFF' || nse.closedReason()) return;
    const mins = istMinutes(clock.now());
    const due = clock.ms() - autoUniverse.attemptedAt >= finderEveryMs(mins);
    const [from, to] = finderWindow();
    // Before the open the day's own caches must be started first (`seedWarmupCandles`).
    const inWin = mins >= from && mins < to && (mins >= SESSION.OPEN || warmupDay === istDateKey(clock.now()));
    if (!equity.auto.autoUniverse || (due && inWin)) {
      void refreshAutoUniverse();
    } else if (inWin) {
      void warmMissingCandles();
    }
  };
  runUniverseSweep();
  setInterval(runUniverseSweep, 30_000);
  setInterval(() => void recordTurnover().catch((e) => console.warn('[universe] turnover of the day not kept:', e instanceof Error ? e.message : e)), 60_000);

  // Exits: 15:00 pending-entry cancel, 15:05 square-off, time stops, staged trails, per-trade loss.
  // Each engine manages its own positions with its own breaker verdict independently!
  setInterval(() => {
    for (const eng of allEngines()) {
      // A mismatch with the broker holds back LIVE exits only, and only when the quantity itself is in doubt.
      const halted = eng.verdict(sharedRiskInputs(eng)).trips.some((t) => !t.allowExits && t.id !== 'DIVERGENCE');
      const eodOnly = (b: BrokerId): boolean => halted || (b === 'UPSTOX' && quantityMismatch[eng.id]);
      void eng.trader.manage(ltpOf, { eodOnly }).catch((e) => console.error(`[manage:${eng.id}]`, e));
    }
  }, 1_000);

  // The account's real capital: the risk limits size from it in LIVE.
  void refreshAccount();
  setInterval(() => {
    const mins = istMinutes(clock.now());
    if (mins >= SESSION.OPEN - 15 && mins <= SESSION.CLOSE && !indianEnginesIdle() && !nse.closedReason()) void refreshAccount();
  }, 60_000);

  // Live fills are pulled independently per engine; the portfolio stream makes them arrive sooner.
  setInterval(() => {
    for (const eng of allEngines()) {
      if (eng.upstoxBroker && eng.trader.live('UPSTOX').length > 0) void eng.upstoxBroker.sync();
    }
  }, 3_000);

  // Broker-truth reconciliation for open LIVE Upstox positions every 30s (segment-isolated).
  setInterval(() => {
    // Always run: with nothing open it only clears an old mismatch, without asking the broker.
    void reconcileLivePositions().catch((e) => console.error('[reconcile]', e));
  }, 30_000);

  // Transitions the database missed while it was unreachable.
  setInterval(() => {
    if (journalBacklog.size > 0) void flushJournal();
  }, 5_000);
  setInterval(() => void persistExcursions(), 5_000);
  setInterval(persistReviewLogs, 5_000);
  history.start();
  setInterval(() => void gradeHistory().catch((e) => console.warn('[history] grading:', e instanceof Error ? e.message : e)), 60_000);
  setInterval(() => void nse.refresh(), 60_000);
  setInterval(() => void persistPriorBars(), 60_000);
  setInterval(() => void persistTodayBars(), 60_000);
  setInterval(() => {
    const mins = istMinutes(clock.now());
    if (mins >= SESSION.OPEN && mins <= SESSION.CLOSE + 10 && !nse.closedReason()) gradeRefusals();
  }, 60_000);

  // Market-hours WebSocket lifecycle: close cleanly (code 1000) after 15:40 IST so Upstox's
  // 00:00–05:30 IST nightly feeder maintenance never causes 1006/502 slot leaks, and reconnect at 08:55 IST.
  setInterval(() => {
    const inFeedWin = isMarketFeedWindow(clock.now());
    if (inFeedWin && indianEnginesIdle()) {
      if (feed.isConnected) void feed.closeGracefully();
      return;
    }
    if (!inFeedWin) {
      if (feed.isConnected) {
        console.log('[feed] market closed (outside 08:55–15:40 IST) — closing WebSocket cleanly until next session');
        void feed.closeGracefully();
      }
      return;
    }
    if (!feed.isConnected && !transport.isForcedHttp && feed.refusalWaitMs() === 0) {
      console.log('[feed] market window open (08:55–15:40 IST) — connecting WebSocket');
      void feed.connect().catch((e) => console.warn('[feed] market-open connect failed:', e instanceof Error ? e.message : e));
    }
  }, 60_000);

  // Morning re-seed of daily + prior-session warmup candles.
  setInterval(() => {
    const mins = istMinutes(clock.now());
    const today = istDateKey(clock.now());
    const needsNifty = (historyCache.get(MARKET_KEY)?.length ?? 0) === 0 || pricesIncomplete(MARKET_KEY);
    if (mins < FINDER_FROM || mins > SESSION.CLOSE) return;
    if (indianEnginesIdle() || nse.closedReason()) return;
    if (warmupDay !== today && !seedingWarmup) {
      // A new day, a new list: yesterday's picks would use up the candle budget before the open.
      if (mins < SESSION.OPEN) for (const key of [...autoPicks.keys()]) dropAutoPick(key);
      void seedWarmupCandles().catch((e) => console.error('[warmup] daily reseed', e));
    } else if (needsNifty && !seedingWarmup) {
      void loadCandles(MARKET_KEY, { onlyMissing: true }).catch((e) => console.error('[warmup] nifty retry', e));
    }
  }, 60_000);

  // Option chains + F&O Auto-Universe during market hours; respects live-editable fno.fnoConfig.chainRefreshSec & REST budget guard.
  const runFnoAutoSweep = () => {
    if (fno.power === 'OFF') return;
    const mins = istMinutes(clock.now());
    const inWin = mins >= SESSION.OPEN + 2 && mins < SESSION.SQUARE_OFF && !nse.closedReason();
    const due = clock.ms() - fnoAutoUniverse.attemptedAt >= FNO_AUTO_REFRESH_MS;
    if (!fno.fnoConfig.autoUniverse) {
      if (fnoAutoUniverse.picks.length > 0) void refreshFnoAutoUniverse();
      return;
    }
    if (inWin && due && fno.fnoConfig.deskEnabled && restBudgetPct() < 85) {
      void refreshFnoAutoUniverse();
    }
  };
  runFnoAutoSweep();
  setInterval(runFnoAutoSweep, 60_000);
  setInterval(syncWideFno, 60_000);

  setInterval(() => {
    const mins = istMinutes(clock.now());
    if (mins < SESSION.OPEN - 5 || mins > SESSION.CLOSE) return;
    if (fno.power === 'OFF' || nse.closedReason()) return;
    if (!fno.fnoConfig.deskEnabled && fno.isLive()) return;
    const intervalMs = Math.max(15, fno.fnoConfig.chainRefreshSec) * 1000;
    if (clock.ms() - lastFnoChainRefreshMs < intervalMs) return;
    if (restBudgetPct() >= 85) {
      console.warn(`[fno] deferring option-chain sweep — candle/chain 30m budget at ${restBudgetPct()}%`);
      return;
    }
    lastFnoChainRefreshMs = clock.ms();
    void (async () => {
      if (fnoDesk.needsReload()) {
        await fnoDesk.init().catch((e) => console.error('[fno] master reload', e));
        feed.subscribe(fnoDesk.feedKeys(), 'full');
      }
      await fnoDesk.refreshAll({ pauseMs: 120, shouldContinue: () => restBudgetPct() < 85 });
    })().catch((e) => console.error('[fno]', e));
  }, 15_000);

  setInterval(() => {
    if (sseClients.size === 0) return;
    const eqSnap = equity.snapshot(sharedRiskInputs(equity));
    const eqV = equity.verdict(sharedRiskInputs(equity));
    const fnoSnap = fno.snapshot(sharedRiskInputs(fno));
    const fnoV = fno.verdict(sharedRiskInputs(fno));
    broadcastSse('telemetry', {
      mode: equity.currentMode(),
      istTime: istHHMM(clock.now()),
      uptimeMs: clock.ms() - shared.startedAt,
      ticks: shared.ticks,
      feedStaleness: feed.staleness(),
      allowEntries: eqV.allowEntries,
      allowExits: eqV.allowExits,
      trips: eqV.trips.map((t) => t.id),
      realisedPnl: paiseToRupees(eqSnap.realisedPnlPaise),
      unrealisedPnl: paiseToRupees(eqSnap.unrealisedPnlPaise),
      openPositionsCount: eqSnap.openPositions + fnoSnap.openPositions,
      signalsCount: equity.signalsCount + fno.signalsCount,
      strategyMode: equity.strategyMode,
      autoTrading: equity.auto.enabled,
      engines: {
        equity: {
          mode: equity.currentMode(),
          autoTrading: equity.auto.enabled,
          allowEntries: eqV.allowEntries,
          openPositions: eqSnap.openPositions,
          realisedPnl: paiseToRupees(eqSnap.realisedPnlPaise),
          unrealisedPnl: paiseToRupees(eqSnap.unrealisedPnlPaise),
          trips: eqV.trips.map((t) => t.id),
        },
        fno: {
          mode: fno.currentMode(),
          autoTrading: fno.auto.enabled,
          allowEntries: fnoV.allowEntries,
          openPositions: fnoSnap.openPositions,
          realisedPnl: paiseToRupees(fnoSnap.realisedPnlPaise),
          unrealisedPnl: paiseToRupees(fnoSnap.unrealisedPnlPaise),
          trips: fnoV.trips.map((t) => t.id),
        },
        us: usSummary(),
      },
      power: powerView(),
      transport: transport.diagnostics(feed, portfolioFeed, client.http.limiterStats(), shared.lastTickMs),
    });
  }, 1_500);
}

/** IST date the candle caches were last seeded for. */
let warmupDay = '';
/** Prevents overlapping 60s morning re-seed loops from burning the 30-min candle REST budget. */
let seedingWarmup = false;

async function seedWarmupCandles(): Promise<void> {
  if (seedingWarmup) return;
  seedingWarmup = true;
  try {
    console.log('[warmup] fetching prior sessions, today and daily bars from Upstox REST...');
    const priority = warmPriorityKeys();
    const keys = [...new Set([...priority, ...watchlist.keys()])];
    const todayKey = istDateKey(clock.now());
    let deferred = 0;
    for (const key of keys) {
      if (!priority.has(key) && restBudgetPct() >= WARM_BUDGET_PCT) {
        // Yesterday's bars must not pass for today's: drop them and let warmMissingCandles refill.
        // (Prior bars restored from disk today are today's.)
        intradayCandlesCache.delete(key);
        if (!hasPriorBars(key, todayKey)) {
          historyCache.delete(key);
          dailyCandlesCache.delete(key);
        }
        deferred++;
      } else {
        await loadCandles(key, { onlyMissing: hasPriorBars(key, todayKey) });
        if (key === MARKET_KEY && (historyCache.get(MARKET_KEY)?.length ?? 0) > 0) {
          warmupDay = todayKey;
        }
      }
      const stock = watchlist.get(key);
      // The tick handler rebuilds today's range from 0; yesterday's must not leak in.
      if (stock) Object.assign(stock, { open: 0, high: 0, low: 0 });
      const intra = intradayCandlesCache.get(key);
      const daily = dailyCandlesCache.get(key);
      const priorDaily = daily ? [...daily].reverse().find((b) => istDateKey(new Date(b.ts)) < todayKey) : undefined;
      if (stock && priorDaily && priorDaily.close > 0) {
        stock.close = priorDaily.close;
      }
      if (stock && intra && intra.length > 0) {
        const last = intra[intra.length - 1]!;
        stock.ltp = last.close;
        stock.open = intra[0]!.open;
        stock.high = Math.max(...intra.map((b) => b.high));
        stock.low = Math.min(...intra.map((b) => b.low));
        if (stock.close > 0) stock.changePct = ((last.close - stock.close) / stock.close) * 100;
      }
    }
    if ((historyCache.get(MARKET_KEY)?.length ?? 0) > 0) warmupDay = todayKey;
    console.log(`[warmup] ${keys.length} instruments: history ${historyCache.size}, today ${intradayCandlesCache.size}, daily ${dailyCandlesCache.size}${deferred ? ` (${deferred} deferred: REST budget ${restBudgetPct()}%)` : ''}`);
  } finally {
    seedingWarmup = false;
  }
}

// ─────────────────────────────── restart recovery ───────────────────────────────

/** Re-apply each engine's persisted settings independently; auto-migrates legacy single-engine row once. */
async function restoreSettings(): Promise<void> {
  let savedEq: PersistedEngineUnitSettings | null = null;
  let savedFno: PersistedEngineUnitSettings | null = null;
  turnoverDays = await settingsStore.get<TurnoverDays>(TURNOVER_KEY).catch(() => null) ?? {};
  try {
    [savedEq, savedFno] = await Promise.all([
      settingsStore.get<PersistedEngineUnitSettings>('settings:equity'),
      settingsStore.get<PersistedEngineUnitSettings>('settings:fno'),
    ]);
  } catch (e) {
    console.error('[settings] could not load — using env defaults:', e instanceof Error ? e.message : e);
    return;
  }

  // One-time seamless migration from legacy monolith `settings` key if per-engine keys do not exist yet.
  if (!savedEq && !savedFno) {
    try {
      const legacy = await settingsStore.get<LegacyPersistedSettings>('settings');
      if (legacy) {
        console.log('[settings] migrating legacy monolith settings into settings:equity + settings:fno');
        if (legacy.auto) {
          equity.hydratePersisted({
            auto: { ...legacy.auto, segments: { intraday: legacy.auto.segments.intraday, swing: legacy.auto.segments.swing, fno: false } },
            ...(legacy.sizing ? { sizing: legacy.sizing } : {}),
            ...(legacy.strategyMode ? { strategyMode: legacy.strategyMode } : {}),
          });
          fno.hydratePersisted({
            auto: { ...legacy.auto, segments: { intraday: false, swing: false, fno: true } },
            ...(legacy.sizing ? { sizing: legacy.sizing } : {}),
            ...(typeof legacy.fnoEnabled === 'boolean' ? { fnoConfig: { ...fno.fnoConfig, deskEnabled: legacy.fnoEnabled } } : {}),
          });
        }
        for (const w of (legacy.watchlistExtra ?? []).slice(0, MAX_WATCHLIST_EXTRA)) {
          const eq = resolveEquity(w.symbol);
          if (!eq) continue;
          const item = { ...eq, name: w.name || eq.symbol };
          watchlistExtra.set(eq.instrumentKey, item);
          addWatch(item);
        }
        persistSettings();
      }
    } catch (e) {
      console.warn('[settings] legacy migration skipped:', e instanceof Error ? e.message : e);
    }
  } else {
    if (savedEq) {
      equity.hydratePersisted(savedEq);
      equity.auto = {
        ...equity.auto,
        strategies: equity.auto.strategies.filter((id) => STRATEGY_CATALOG.some((d) => d.id === id)),
      };
      const m = modeForSegments(equity.auto.segments);
      if (m) {
        equity.strategyMode = m;
        strategyManager.setMode(m);
      }
      for (const w of (savedEq.watchlistExtra ?? []).slice(0, MAX_WATCHLIST_EXTRA)) {
        const eq = resolveEquity(w.symbol);
        if (!eq) continue;
        const item = { ...eq, name: w.name || eq.symbol };
        watchlistExtra.set(eq.instrumentKey, item);
        addWatch(item);
      }
    }
    if (savedFno) {
      fno.hydratePersisted(savedFno);
      fno.auto = {
        ...fno.auto,
        strategies: fno.auto.strategies.filter((id) => STRATEGY_CATALOG.some((d) => d.id === id)),
      };
    }
  }

  if (equity.auto.targetMode === 'SINGLE_STOCK') {
    const eq = resolveEquity(equity.auto.targetSymbol.toUpperCase());
    if (eq) {
      shared.singleTarget = eq;
      shared.focus = eq;
    } else {
      console.warn(`[settings] SINGLE_STOCK target ${equity.auto.targetSymbol} not found — scope reset to ALL_SCANNED`);
      equity.auto = { ...equity.auto, targetMode: 'ALL_SCANNED' };
    }
  }

  console.log(
    `[settings] restored — equity(${equity.strategyMode}, ${equity.sizing.mode}, +${watchlistExtra.size} watch) · fno(${fno.fnoConfig.instrument}, ${fno.fnoConfig.symbols.join('/')}, maxLots ${fno.fnoConfig.maxLots}, ${fno.sizing.mode})`,
  );
}

const istDayStartMs = (): number => new Date(`${istDateKey(clock.now())}T00:00:00+05:30`).getTime();

/** Restored Upstox positions whose broker facts could not be read yet (no trading token at boot). */
const unverified = new Set<string>();

/**
 * Read what Upstox says about journaled positions: does each bracket still
 * exist, and did a leg fire on an order today's book no longer shows? Null for
 * a position whose GTT could not be read — it stays unverified.
 */
async function upstoxViews(ps: readonly ManagedPosition[]): Promise<Map<string, UpstoxView | null>> {
  const out = new Map<string, UpstoxView | null>();
  if (tokens.trading() === null || ps.length === 0) return out;
  const book = await client.orderBook();
  if (!book.ok) return out;
  const onBook = new Set(book.value.map((o) => o.order_id));
  for (const p of ps) {
    if (!p.gttOrderId) continue;
    const g = await client.getGtt(p.gttOrderId);
    if (!g.ok) { out.set(p.id, null); continue; }
    const gtt = g.value.find((d) => d.gtt_order_id === p.gttOrderId);
    out.set(p.id, {
      gttFound: gtt !== undefined,
      exitOrdersOffBook: (gtt?.rules ?? [])
        .filter((r) => (r.strategy === 'TARGET' || r.strategy === 'STOPLOSS') && r.order_id && !onBook.has(r.order_id))
        .map((r) => r.order_id!),
    });
  }
  return out;
}

/** Walk a filled position forward to MANAGING through the legal transitions. */
async function toManaging(p: ManagedPosition): Promise<void> {
  if (p.state === 'ENTRY_FILLED') await positionMachine.transition(p, 'BRACKET_ARMED');
  if (p.state === 'BRACKET_ARMED') await positionMachine.transition(p, 'MANAGING');
}

const paperBracketOf = (p: ManagedPosition) => ({
  positionId: p.id, instrumentKey: p.instrumentKey, side: p.side, quantity: p.filledQuantity,
  product: p.product, entryTrigger: 'IMMEDIATE' as const, entryPrice: p.avgEntry ?? p.entry,
  targetPrice: p.target, stopLossPrice: p.stopLoss, ...(p.trailingGap ? { trailingGap: p.trailingGap } : {}),
});

/**
 * Replay the journal after a (re)start: partition journaled positions between
 * the Equity and F&O engines by segment so each engine restores its own day
 * risk counters, re-entry cooldowns, paper brackets, and Upstox GTT adoption.
 */
async function recoverPositions(): Promise<void> {
  const open = await positionStore.loadOpen();
  const todays = await positionStore.loadSince(istDayStartMs());

  const eqTodays = todays.filter((p) => p.segment !== 'FO');
  const fnoTodays = todays.filter((p) => p.segment === 'FO');
  equity.trader.restoreDay(eqTodays);
  fno.trader.restoreDay(fnoTodays);

  const today = istDateKey(clock.now());
  for (const eng of allEngines()) {
    eng.resetEntries();
  }
  for (const p of todays) {
    const eng = engineOfPosition(p);
    noteExit(eng, p);
    if (istDateKey(new Date(p.openedAt)) !== today || p.state === 'REJECTED') continue;
    eng.noteEntry(p);
  }
  if (open.length === 0) return;

  const live = open.filter((p) => p.broker === 'UPSTOX');
  for (const p of live) {
    const eng = engineOfPosition(p);
    eng.trader.register('UPSTOX', eng.ensureUpstoxBroker());
  }
  const views = await upstoxViews(live.filter((p) => p.state !== 'ORPHANED'));
  const summary: Record<string, number> = {};

  for (const p of open) {
    const eng = engineOfPosition(p);
    const plan = planRecovery(p, today, views.get(p.id) ?? null);
    summary[plan.kind] = (summary[plan.kind] ?? 0) + 1;
    eng.trader.restore(p);
    try {
      switch (plan.kind) {
        case 'DROP':
          p.exitReason = plan.reason;
          await positionMachine.transition(p, plan.to);
          break;
        case 'ORPHAN':
          p.exitReason = plan.reason;
          await positionMachine.orphan(p, plan.reason);
          break;
        case 'EXIT_NEXT_TICK':
          eng.paperBroker.adopt({ gttOrderId: p.gttOrderId ?? `gtt-restored-${p.id}`, order: paperBracketOf(p), fillPrice: p.avgEntry ?? p.entry, exitPending: true });
          p.gttOrderId ??= `gtt-restored-${p.id}`;
          await toManaging(p);
          if (p.state === 'MANAGING') {
            p.exitReason = plan.reason;
            await positionMachine.transition(p, 'EXIT_TRIGGERED');
          }
          break;
        case 'ADOPT':
          if (p.state === 'ORPHANED') break;
          if (p.broker === 'PAPER') {
            eng.paperBroker.adopt({ gttOrderId: p.gttOrderId ?? `gtt-restored-${p.id}`, order: paperBracketOf(p), fillPrice: p.avgEntry ?? p.entry, exitPending: false });
            p.gttOrderId ??= `gtt-restored-${p.id}`;
          } else {
            eng.ensureUpstoxBroker().adopt({
              positionId: p.id, gttOrderId: p.gttOrderId!, instrumentKey: p.instrumentKey,
              side: p.side, product: p.product, entryDone: p.filledQuantity > 0,
            });
            if (!views.get(p.id)) unverified.add(p.id);
          }
          await toManaging(p);
          break;
      }
    } catch (e) {
      console.error(`[recovery:${eng.id}] ${p.symbol} (${p.id}) — ${plan.kind} failed:`, e instanceof Error ? e.message : e);
    }
    console.log(`[recovery:${eng.id}] ${p.broker} ${p.symbol} ${p.side} x${p.filledQuantity} → ${plan.kind}${'reason' in plan ? ` (${plan.reason})` : ''} → ${p.state}`);
  }
  await audit(sql, { kind: 'RECONCILE', actor: 'engine', mode: anyLiveMode(), payload: { restored: open.length, ...summary, unverified: unverified.size } });
}

/** Once a trading token arrives, verify the live positions that were adopted blind at boot. */
async function reverifyUpstox(): Promise<void> {
  const ps = [...unverified]
    .map((id) => findPosition(id)?.position)
    .filter((p): p is ManagedPosition => p !== undefined && p.state !== 'ORPHANED');
  const views = await upstoxViews(ps);
  const today = istDateKey(clock.now());
  for (const p of ps) {
    const view = views.get(p.id);
    if (!view) continue;
    unverified.delete(p.id);
    const plan = planRecovery(p, today, view);
    if (plan.kind === 'ORPHAN') {
      p.exitReason = plan.reason;
      await positionMachine.orphan(p, plan.reason);
    }
  }
}

// ─────────────────────────────── control API ───────────────────────────────

const expectedAuth = Buffer.from(`Bearer ${cfg.TF_ENGINE_TOKEN}`);
function authorized(req: IncomingMessage): boolean {
  const got = Buffer.from(req.headers.authorization ?? '');
  return got.length === expectedAuth.length && timingSafeEqual(got, expectedAuth);
}

const loginUrl = (): string =>
  `https://api.upstox.com/v2/login/authorization/dialog?response_type=code&client_id=${encodeURIComponent(cfg.UPSTOX_API_KEY)}&redirect_uri=${encodeURIComponent(cfg.UPSTOX_REDIRECT_URI)}`;

function positionView(engine: EngineUnit, p: ManagedPosition): Record<string, unknown> {
  const ltp = ltpOf(p.instrumentKey) ?? 0;
  const pnl = p.realisedPnl ?? engine.trader.unrealised(p, ltp);
  return {
    id: p.id,
    engine: engine.id,
    instrumentKey: p.instrumentKey,
    symbol: p.symbol,
    segment: p.segment,
    product: p.product,
    broker: p.broker,
    side: p.side,
    state: p.state,
    quantity: p.quantity,
    filledQuantity: p.filledQuantity,
    entry: paiseToRupees(p.entry),
    avgEntry: p.avgEntry !== null ? paiseToRupees(p.avgEntry) : null,
    stopLoss: paiseToRupees(p.stopLoss),
    ...(p.virtualStopPaise ? { trailingStop: paiseToRupees(p.virtualStopPaise) } : {}),
    target: paiseToRupees(p.target),
    // TRAIL_R: `target` is only the runner ceiling; show the strategy's target and where the trail starts.
    ...(p.plannedTarget !== undefined ? { plannedTarget: paiseToRupees(p.plannedTarget) } : {}),
    ...(p.stagedTrail ? {
      trailStartsAt: paiseToRupees((p.entry + (p.side === 'BUY' ? 1 : -1) * Math.round(Math.abs(p.entry - p.stopLoss) * p.stagedTrail.breakevenR)) as Paise),
    } : {}),
    ltp,
    pnlRupees: paiseToRupees(pnl),
    gttOrderId: p.gttOrderId,
    openedAt: p.openedAt,
    filledAt: p.filledAt,
    closedAt: p.closedAt,
    exitPrice: p.exitPrice !== null ? paiseToRupees(p.exitPrice) : null,
    exitReason: p.exitReason,
    style: p.style,
    strategyId: p.strategyId ?? null,
    strategyVersion: p.strategyVersion ?? null,
    quality: p.quality ?? null,
    capitalRupees: paiseToRupees(p.costPaise),
    mfeRupees: paiseToRupees(p.mfePaise as Paise),
    maeRupees: paiseToRupees(p.maePaise as Paise),
    ...(p.aiMeta ? { aiMeta: p.aiMeta } : {}),
    ...(p.contract ? { contract: p.contract } : {}),
    ...(p.underlyingSymbol ? { underlyingSymbol: p.underlyingSymbol } : {}),
  };
}

function engineStateView(eng: EngineUnit): Record<string, unknown> {
  if (eng.reconcileArmExpiry()) {
    console.log(`[mode:${eng.id}] LIVE arm expired at session end — switched back to PAPER`);
  }
  const inputs = sharedRiskInputs(eng);
  const snap = eng.snapshot(inputs);
  const v = eng.verdict(inputs);
  const paperOpen = eng.trader.live('PAPER');
  const liveOpen = eng.trader.live('UPSTOX');
  const paperPnl = eng.summaryPnl(ltpOf, 'PAPER');
  const livePnl = eng.summaryPnl(ltpOf, 'UPSTOX');
  const capPaise = eng.capitalPaise(account.capitalPaise);
  return {
    id: eng.id,
    power: eng.power,
    powerStatus: eng.powerStatus(),
    mode: eng.currentMode(),
    baseMode: eng.arm.mode,
    isArmed: eng.isLive(),
    armedUntilMs: eng.arm.armedUntilMs,
    liveCapable: eng.trader.activeBroker === 'UPSTOX',
    autoTrading: eng.auto.enabled,
    manualHalt: eng.manualHalt,
    strategyMode: eng.strategyMode,
    auto: eng.auto,
    sizing: eng.sizing,
    limits: {
      ...eng.limits,
      riskCapital: paiseToRupees(capPaise),
      // What LIVE enforces now: the fixed values, or the ones derived from the capital (autoFromCapital).
      effective: eng.effectiveLimits(eng.capitalPaise(account.capitalPaise, 'UPSTOX')),
    },
    account: {
      riskCapital: paiseToRupees(capPaise),
      fromBroker: eng.isLive() && account.capitalPaise !== null,
      available: account.availablePaise !== null ? paiseToRupees(account.availablePaise) : null,
      marginUtilisationPct: eng.marginUtilisationPct(inputs),
      maxExposure: paiseToRupees((eng.trader.activeBroker === 'PAPER'
        ? capPaise * eng.auto.maxLeverage
        : Math.min(rupeesToPaise(eng.effectiveLimits(capPaise).maxDeployed), capPaise * eng.auto.maxLeverage)) as Paise),
      deployed: paiseToRupees(eng.trader.deployed()),
    },
    pnl: eng.summaryPnl(ltpOf),
    liveLedger: {
      openCount: liveOpen.length,
      entriesToday: eng.entryTally('UPSTOX').count,
      deployed: paiseToRupees(eng.trader.deployed('UPSTOX')),
      pnl: livePnl,
    },
    paperLedger: {
      openCount: paperOpen.length,
      entriesToday: eng.entryTally('PAPER').count,
      deployed: paiseToRupees(eng.trader.deployed('PAPER')),
      pnl: paperPnl,
    },
    shadowPaper: {
      enabled: eng.auto.paperShadowWhenLive,
      active: eng.isLive() && eng.auto.paperShadowWhenLive && eng.auto.enabled,
      openCount: paperOpen.length,
      entriesToday: eng.entryTally('PAPER').count,
      pnl: paperPnl,
    },
    entriesToday: eng.entryTally().count,
    entriesBySession: eng.entryTally().bySession,
    ordersToday: snap.ordersToday,
    signalsCount: eng.signalsCount,
    breakers: {
      allowEntries: v.allowEntries,
      allowExits: v.allowExits,
      trips: v.trips.map((t) => ({ id: t.id, detail: t.detail, allowExits: t.allowExits })),
    },
    positions: [...eng.trader.positions.values()]
      .sort((a, b) => b.openedAt - a.openedAt)
      .slice(0, 50)
      .map((p) => positionView(eng, p)),
    recentSignals: eng.recentSignals,
    autoLog: eng.autoLog,
    aiReviewLog: eng.aiReviewLog,
    ...(eng.id === 'fno' ? { fnoConfig: eng.fnoConfig } : {}),
  };
}

function engineAnalysisView(eng: EngineUnit): Record<string, unknown> {
  const az = analyzerFor(eng.id);
  const results = [...az.results.values()];
  const focus = eng.id === 'equity' && shared.focus ? az.results.get(shared.focus.instrumentKey) ?? null : null;
  const inputs = sharedRiskInputs(eng);
  const capPaise = eng.capitalPaise(account.capitalPaise);
  const ctx = decisionContext(eng);
  const records = eng.isLive() ? strategyRecordsLive : strategyRecordsPaper;

  const setups = (() => {
    const enabledSegment = (s: LiveSetup) => {
      if (eng.id === 'fno') return s.route === 'FNO';
      return s.style === 'SWING' ? eng.auto.segments.swing : eng.auto.segments.intraday;
    };
    const prio = (s: LiveSetup) => tradePriorityScore(s, ctx.strategyRank?.(s.primaryStrategyId, eng.id === 'fno' ? 'FNO' : s.style) ?? null);
    return results
      .flatMap((a) => a.setups.filter(enabledSegment))
      .sort((x, y) => Number(y.eligible) - Number(x.eligible) || compareEntries(x, y, prio(x), prio(y)))
      .map((s) => {
        const parent = az.results.get(s.instrumentKey);
        return parent ? (analysisView({ ...parent, setups: [s] }) as { setups: unknown[] }).setups[0] : s;
      });
  })();

  return {
    engine: eng.id,
    intervalMs: cfg.TF_ANALYSIS_INTERVAL_MS,
    mode: eng.currentMode(),
    auto: eng.auto,
    sizing: eng.sizing,
    limits: eng.limits,
    // What LIVE actually enforces now (auto limits follow the capital).
    effectiveLimits: eng.effectiveLimits(eng.capitalPaise(account.capitalPaise, 'UPSTOX')),
    entriesToday: eng.entryTally().count,
    entriesBySession: eng.entryTally().bySession,
    account: {
      riskCapital: paiseToRupees(capPaise),
      fromBroker: eng.isLive() && account.capitalPaise !== null,
      available: account.availablePaise !== null ? paiseToRupees(account.availablePaise) : null,
      marginUtilisationPct: eng.marginUtilisationPct(inputs),
      maxExposure: paiseToRupees((eng.trader.activeBroker === 'PAPER'
        ? capPaise * eng.auto.maxLeverage
        : Math.min(rupeesToPaise(eng.effectiveLimits(capPaise).maxDeployed), capPaise * eng.auto.maxLeverage)) as Paise),
      deployed: paiseToRupees(eng.trader.deployed()),
    },
    focus: eng.id === 'equity' && shared.focus ? {
      ...shared.focus,
      analysis: focus ? analysisView(focus) : null,
      ai: focusAi.decision ? { ...focusAi.decision, at: focusAi.at } : null,
    } : null,
    setups,
    analyzed: results.length,
    autoUniverse: autoUniverseView(),
    autoLog: eng.autoLog,
    aiReviewLog: eng.aiReviewLog,
    aiHealth: aiReviewer.health(),
    ...(eng.id === 'equity' ? { claude: claudeVerifier.stats(), claudeLog: eng.claudeLog } : {}),
    priceSource: priceSource(),
    feedIssue,
    breakers: eng.verdict(inputs).trips.map((t) => ({ id: t.id, detail: t.detail })),
    fno: {
      deskEnabled: fno.fnoConfig.deskEnabled,
      instrument: fno.fnoConfig.instrument,
      maxLots: fno.fnoConfig.maxLots,
      config: fno.fnoConfig,
      autoUniverse: fnoAutoUniverseView(),
      underlyings: [...fnoDesk.states.values()].map((d) => ({
        symbol: d.symbol, expiry: d.expiry, lotSize: d.lotSize, error: d.error,
        spot: ltpOf(d.underlyingKey) ?? d.chain?.spot ?? null,
        autoPicked: !fno.fnoConfig.symbols.includes(d.symbol) && fnoAutoUniverse.picks.some((p) => p.symbol === d.symbol),
      })),
    },
    strategies: STRATEGY_CATALOG.map((d) => ({
      id: d.id, name: d.name, style: d.style, timeframe: d.timeframe, approved: registry.approved(d.id)?.id ?? null,
      record: records.get(d.id) ?? null,
      verdict: registry.activeVerdict(d.id),
    })),
    backtest: BACKTEST,
    paperRanking: rankingFor(equity, 'INTRADAY'),
    paperRankingSwing: rankingFor(equity, 'SWING'),
    paperRankingFno: rankingFor(fno, 'FNO'),
    pooledTargetR,
    filterStudy: filterStudyRows,
    claudeStudy: claudeStudyRows,
    claudeStudyLive: claudeStudyLiveRows,
    // Entries that passed every rule and were refused, and what they would have made.
    refusedStudy: refusedStudy(uniqueRefusals(refusedRows.filter((r) => r.engine === eng.id))),
    refusedToday: refusedRows.filter((r) => r.engine === eng.id && istDateKey(new Date(r.at)) === istDateKey(clock.now())).slice(-60),
    slotStudy: slotStudyRows,
    recentTradeAnalyses: recentTradeAnalyses.filter((t) => (eng.id === 'fno' ? t.segment === 'FO' : t.segment !== 'FO')),
  };
}

async function killSingleEngine(eng: EngineUnit, level: KillLevel): Promise<{ fired: KillLevel; result: Awaited<ReturnType<typeof fire>> }> {
  const seg = eng.upstoxSegment;
  const result = await fire(level, {
    stopNewEntries: async () => {
      eng.manualHalt = true;
      eng.auto = { ...eng.auto, enabled: false };
    },
    cancelAllOpenOrders: async () => {
      let n = 0;
      for (const p of eng.trader.live()) {
        if (p.state === 'ENTRY_ACKED' && (await eng.trader.exit(p.id, 'KILL_SWITCH')).ok) n++;
      }
      return n;
    },
    cancelAllGtt: async () => 0,
    exitAllPositions: async () => eng.trader.flattenAll(),
    disableSegment: async (requestedSeg) => {
      // Only disable this engine's Upstox segment on engine-scoped NUCLEAR kill.
      if (requestedSeg !== seg) return;
      const r = await client.killSwitch(requestedSeg, 'DISABLE');
      if (!r.ok) throw new Error(r.error.message);
    },
  }, sql, eng.currentMode(), 'user');
  if (eng.arm.mode === 'LIVE') eng.disarmToPaper();
  return { fired: level, result };
}

/** Verify a candidate Upstox access_token against /v2/user/profile before promoting it into live auth. */
async function verifyUpstoxAccessToken(candidate: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const res = await fetch('https://api.upstox.com/v2/user/profile', {
      method: 'GET',
      headers: { authorization: `Bearer ${candidate}`, accept: 'application/json' },
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

const server = createServer((req, res) => {
  // A failed request (a database blip) must never end the process that manages open positions.
  handleRequest(req, res).catch((e) => {
    console.error('[http]', req.method, e instanceof Error ? e.message : e);
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
    res.end(res.headersSent ? undefined : JSON.stringify({ error: 'internal error' }));
  });
});

async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<unknown> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const json = (code: number, body: unknown): void => {
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  // Every route moves money or reveals positions. No CORS: the dashboard calls
  // from its server, and a browser page must never reach this port directly.
  if (!authorized(req)) return json(401, { error: 'unauthorized' });

  if (url.pathname === '/stream') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' });
    res.write(': connected\n\n');
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  if (url.pathname === '/health') {
    const eqV = equity.verdict(sharedRiskInputs(equity));
    const fnoV = fno.verdict(sharedRiskInputs(fno));
    return json(200, {
      ok: true,
      mode: equity.currentMode(),
      istTime: istHHMM(clock.now()),
      ticks: shared.ticks,
      feedStaleness: feed.staleness(),
      subscribed: feed.subscribedCount,
      priceSource: priceSource(),
      feedIssue,
      allowEntries: eqV.allowEntries,
      allowExits: eqV.allowExits,
      trips: eqV.trips.map((t) => t.id),
      stockFinder: finderTroubleNow() ?? 'ok',
      engines: {
        equity: { mode: equity.currentMode(), autoTrading: equity.auto.enabled, allowEntries: eqV.allowEntries, trips: eqV.trips.map((t) => t.id) },
        fno: { mode: fno.currentMode(), autoTrading: fno.auto.enabled, allowEntries: fnoV.allowEntries, trips: fnoV.trips.map((t) => t.id) },
        us: usSummary(),
      },
      power: powerView(),
      transport: transport.diagnostics(feed, portfolioFeed, client.http.limiterStats(), shared.lastTickMs),
    });
  }

  if (url.pathname === '/state') {
    const eqInputs = sharedRiskInputs(equity);
    const eqSnap = equity.snapshot(eqInputs);
    const eqV = equity.verdict(eqInputs);
    const eqCapPaise = equity.capitalPaise(account.capitalPaise);
    const ranked = cachedRankedStocks();
    const combinedPositions = [
      ...[...equity.trader.positions.values()].map((p) => positionView(equity, p)),
      ...[...fno.trader.positions.values()].map((p) => positionView(fno, p)),
    ].sort((a, b) => Number(b['openedAt'] ?? 0) - Number(a['openedAt'] ?? 0)).slice(0, 80);

    const combinedSignals = [...equity.recentSignals, ...fno.recentSignals]
      .sort((a, b) => b.generatedAt - a.generatedAt)
      .slice(0, 50);

    return json(200, {
      // Backward-compatible top-level snapshot (Equity summary + combined positions)
      mode: equity.currentMode(),
      baseMode: equity.arm.mode,
      isArmed: equity.isLive(),
      armedUntilMs: equity.arm.armedUntilMs,
      liveCapable: equity.trader.activeBroker === 'UPSTOX',
      journalBacklog: journalBacklog.size,
      openReal: openRealPositions(),
      autoTrading: equity.auto.enabled,
      autoTargetMode: equity.auto.targetMode ?? 'ALL_SCANNED',
      autoTargetSymbol: equity.auto.targetSymbol ?? 'RELIANCE',
      autoMinPrice: equity.auto.minPrice ?? 0,
      autoMaxPrice: equity.auto.maxPrice ?? 500000,
      autoTradeSide: equity.auto.tradeSide,
      strategyMode: equity.strategyMode,
      sizing: equity.sizing,
      limits: {
        ...equity.limits,
        riskCapital: paiseToRupees(eqCapPaise),
      },
      account: {
        capital: account.capitalPaise !== null ? paiseToRupees(account.capitalPaise) : null,
        available: account.availablePaise !== null ? paiseToRupees(account.availablePaise) : null,
        marginUsed: account.usedPaise !== null ? paiseToRupees(account.usedPaise) : null,
        marginUtilisationPct: equity.marginUtilisationPct(eqInputs),
        maxExposure: paiseToRupees((eqCapPaise * equity.auto.maxLeverage) as Paise),
        at: account.at || null,
        error: account.error,
      },
      pnl: equity.summaryPnl(ltpOf),
      breakers: {
        allowEntries: eqV.allowEntries,
        allowExits: eqV.allowExits,
        trips: eqV.trips.map((t) => ({ id: t.id, detail: t.detail, allowExits: t.allowExits })),
      },
      telemetry: {
        istTime: istHHMM(clock.now()),
        uptimeMs: clock.ms() - shared.startedAt,
        ticks: shared.ticks,
        feedStaleness: feed.staleness(),
        subscribedCount: feed.subscribedCount,
        priceSource: priceSource(),
        feedIssue,
        ordersCount: eqSnap.ordersToday + fno.trader.ordersToday,
        signalsCount: equity.signalsCount + fno.signalsCount,
      },
      watchlist: [...watchlist.values()].map((w) => ({
        ...w, bars: intradayCandlesCache.get(w.instrumentKey)?.length ?? 0, autoPicked: autoPicks.has(w.instrumentKey),
      })),
      stockFinderTrouble: finderTroubleNow(),
      positions: combinedPositions,
      recentSignals: combinedSignals,
      rankedStocks: ranked,
      topStock: ranked[0] ?? null,
      fno: {
        ...(fnoDesk.snapshot(fno.fnoConfig.deskEnabled) as Record<string, unknown>),
        autoUniverse: fnoAutoUniverseView(),
      },
      auth: {
        hasTradingToken: tokens.trading() !== null,
        hasAnalyticsToken: tokens.data() !== null,
        tradingExpiresInMs: tokens.msUntilExpiry(),
        loginUrl: loginUrl(),
      },
      // Isolated 2-Engine runtime views + shared transport & AI telemetry
      engines: {
        equity: engineStateView(equity),
        fno: engineStateView(fno),
        us: usSummary(),
      },
      power: powerView(),
      transport: transport.diagnostics(feed, portfolioFeed, client.http.limiterStats(), shared.lastTickMs),
      ai: {
        localModels: 3,
        remoteModels: aiReviewer.remoteModels(),
        claude: claudeVerifier.stats(),
      },
    });
  }

  if (url.pathname === '/auth/status') {
    return json(200, {
      hasTradingToken: tokens.trading() !== null,
      hasAnalyticsToken: tokens.data() !== null,
      tradingExpiresInMs: tokens.msUntilExpiry(),
      loginUrl: loginUrl(),
    });
  }

  if (url.pathname === '/fno/universe' && req.method === 'GET') {
    if (fnoDesk.universe === null && masterContracts) {
      await fnoDesk.init(masterContracts).catch(() => undefined);
    }
    const underlyings = fnoDesk.availableUnderlyings();
    return json(200, {
      total: underlyings.length,
      pinned: fno.fnoConfig.symbols,
      active: effectiveFnoSymbols(),
      maxActive: MAX_EFFECTIVE_FNO_SYMBOLS,
      underlyings,
      autoUniverse: fnoAutoUniverseView(),
    });
  }

  if (url.pathname === '/fno/chain' && req.method === 'GET') {
    const symbol = (url.searchParams.get('underlying') ?? '').toUpperCase();
    const s = await fnoDesk.refresh(symbol);
    if (!s) return json(404, { error: `${symbol} is not on the F&O desk` });
    const rows = s.chain && s.analytics
      ? s.chain.rows.filter((r) => Math.abs(r.strike - s.analytics!.atmStrike) <= s.analytics!.atmStrike * 0.03)
      : [];
    return json(200, { symbol, expiry: s.expiry, error: s.error, analytics: s.analytics, rows });
  }

  // Engine-scoped GET routes
  const engineGetMatch = /^\/engines\/(equity|fno)(\/.*)$/.exec(url.pathname);
  if (engineGetMatch && req.method === 'GET') {
    const eng = engineFor(engineGetMatch[1] as EngineId);
    const sub = engineGetMatch[2];
    if (sub === '/analysis') return json(200, engineAnalysisView(eng));
    if (sub === '/auto/config') return json(200, eng.auto);
    return json(404, { error: 'not found' });
  }

  if (url.pathname === '/analysis/live' && req.method === 'GET') {
    const reqEng = url.searchParams.get('engine');
    const eng = reqEng === 'fno' ? fno : equity;
    return json(200, engineAnalysisView(eng));
  }

  if (url.pathname === '/auto/config' && req.method === 'GET') return json(200, equity.auto);

  if (url.pathname === '/watchlist' && req.method === 'GET') {
    return json(200, {
      max: MAX_WATCHLIST_EXTRA,
      default: DEFAULT_UNIVERSE.map((u) => u.symbol),
      added: [...watchlistExtra.values()].map((w) => ({ ...w, bars: intradayCandlesCache.get(w.instrumentKey)?.length ?? 0 })),
      autoUniverse: autoUniverseView(),
    });
  }

  if (url.pathname === '/scan/status' && req.method === 'GET') {
    return json(200, scanner.current ?? { status: 'IDLE' });
  }

  if (url.pathname === '/research/strategies' && req.method === 'GET') {
    return json(200, {
      strategies: STRATEGY_CATALOG.map((d) => ({
        id: d.id, name: d.name, style: d.style, timeframe: d.timeframe, description: d.description,
        defaults: d.defaults, bounds: d.bounds,
        versions: registry.list(d.id),
      })),
      jobs: lab.jobs,
      aiAvailable: lab.hasAi,
    });
  }

  if (url.pathname === '/memory/trades' && req.method === 'GET') {
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') ?? 100) || 100));
    const segParam = url.searchParams.get('segment')?.toUpperCase();
    const segment: 'EQ' | 'FO' | undefined = segParam === 'EQ' || segParam === 'FO' ? segParam : undefined;
    const capForSummary = segment === 'FO' ? fno.limits.maxDeployed : equity.limits.maxDeployed;
    const [trades, summary] = await Promise.all([
      memory.recent(limit, segment),
      memory.summary(capForSummary, 1000, segment),
    ]);
    return json(200, { trades, summary });
  }

  if (url.pathname.startsWith('/history/') && req.method === 'GET') {
    const r = await historyRoute(sql, url.pathname, url.searchParams, istDateKey(clock.now()));
    if (r) return json(r[0], r[1]);
  }

  if (url.pathname.startsWith('/engines/us/')) {
    const r = await usRoute(usEngine, usStore, req.method ?? 'GET', url.pathname, async () => {
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        const str = Buffer.concat(chunks).toString('utf8');
        return str ? (JSON.parse(str) as Record<string, unknown>) : {};
      } catch {
        return null;
      }
    });
    if (r) return json(r[0], r[1]);
  }

  if (url.pathname === '/engines/power' && req.method === 'GET') return json(200, powerView());

  if (req.method !== 'POST') return json(404, { error: 'not found' });

  let body: Record<string, unknown> = {};
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const str = Buffer.concat(chunks).toString('utf8');
    if (str) body = JSON.parse(str) as Record<string, unknown>;
  } catch {
    return json(400, { error: 'invalid JSON body' });
  }

  // Transport control routes
  if (url.pathname === '/transport/retry-ws') {
    transport.setForceHttp(false);
    void feed.reconnect({ force: true }).catch((e) => console.error('[transport] retry-ws failed:', e));
    return json(200, { ok: true, transport: transport.diagnostics(feed, portfolioFeed, client.http.limiterStats(), shared.lastTickMs) });
  }

  if (url.pathname === '/transport/force-http') {
    const force = typeof body['enabled'] === 'boolean' ? body['enabled'] : !transport.isForcedHttp;
    transport.setForceHttp(force);
    if (force) {
      feed.close();
    } else {
      void feed.reconnect({ force: true }).catch((e) => console.error('[transport] resume-ws failed:', e));
    }
    return json(200, { ok: true, forcedHttp: force, transport: transport.diagnostics(feed, portfolioFeed, client.http.limiterStats(), shared.lastTickMs) });
  }

  // Dedicated full F&O live settings endpoint
  if (url.pathname === '/engines/fno/settings') {
    const rawSymbols = body['symbols'];
    const normalizedPatch: Record<string, unknown> = { ...body };
    if (typeof rawSymbols === 'string') {
      normalizedPatch['symbols'] = rawSymbols.split(/[\s,]+/).map((s) => s.trim().toUpperCase()).filter(Boolean);
    } else if (Array.isArray(rawSymbols)) {
      normalizedPatch['symbols'] = rawSymbols.map((s) => String(s).trim().toUpperCase()).filter(Boolean);
    }
    const parsed = FnoEngineConfigSchema.safeParse({ ...fno.fnoConfig, ...normalizedPatch });
    if (!parsed.success) {
      return json(400, { error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
    }
    if (parsed.data.minPremiumLossPct >= parsed.data.maxPremiumLossPct) {
      return json(400, { error: `minPremiumLossPct (${parsed.data.minPremiumLossPct}%) must be less than maxPremiumLossPct (${parsed.data.maxPremiumLossPct}%)` });
    }
    fno.fnoConfig = parsed.data;
    const err = await syncFnoDeskFromConfig();
    if (err) return json(502, { error: err });
    if (fno.fnoConfig.deskEnabled && fno.fnoConfig.autoUniverse && fno.fnoConfig.autoUniverseSize > 0) {
      void refreshFnoAutoUniverse();
    } else if (!fno.fnoConfig.autoUniverse || fno.fnoConfig.autoUniverseSize <= 0) {
      fnoAutoUniverse.picks = [];
      await syncFnoDeskFromConfig();
    }
    await audit(sql, { kind: 'MODE_CHANGE', actor: 'user', mode: fno.currentMode(), payload: { engine: 'fno', fnoConfig: fno.fnoConfig as never } });
    persistSettings('fno');
    return json(200, {
      ok: true,
      fnoConfig: fno.fnoConfig,
      fno: { ...(fnoDesk.snapshot(fno.fnoConfig.deskEnabled) as Record<string, unknown>), autoUniverse: fnoAutoUniverseView() },
    });
  }

  // Power: `/engines/equity/power`, `/engines/fno/power`, or `/engines/power` for all three (US included).
  const powerMatch = /^\/engines(?:\/(equity|fno))?\/power$/.exec(url.pathname);
  if (powerMatch) {
    const on = typeof body['power'] === 'string' ? body['power'].toUpperCase() === 'ON' : body['on'] === true;
    const flatten = body['flatten'] === true;
    const targets = powerMatch[1] ? [engineFor(powerMatch[1] as EngineId)] : allEngines();
    const results: Record<string, unknown>[] = [];
    for (const e of targets) results.push(await setEnginePower(e, on, flatten));
    if (!powerMatch[1]) results.push({ engine: 'us', power: on ? 'ON' : 'OFF', ...(await usEngine.setPower(on, { flatten })) });
    return json(200, { engines: results, power: powerView() });
  }

  // Resolve engine-scoped route prefix `/engines/(equity|fno)/*` or fall back to legacy global path.
  const enginePostMatch = /^\/engines\/(equity|fno)(\/.*)$/.exec(url.pathname);
  const scopedEngine: EngineUnit | null = enginePostMatch ? engineFor(enginePostMatch[1] as EngineId) : null;
  const targetEngine: EngineUnit = scopedEngine ?? equity;
  const actionPath = enginePostMatch ? enginePostMatch[2]! : url.pathname;

  switch (actionPath) {
    case '/auth/exchange': {
      const code = String(body['code'] ?? '');
      if (!code) return json(400, { error: 'missing code' });
      const ex = await client.exchangeToken({
        code,
        clientId: cfg.UPSTOX_API_KEY,
        clientSecret: cfg.UPSTOX_API_SECRET,
        redirectUri: String(body['redirectUri'] ?? cfg.UPSTOX_REDIRECT_URI),
      });
      if (!ex.ok) return json(400, { error: ex.error.message });
      tokens.setTrading(ex.value.accessToken);
      persistTradingToken(ex.value.accessToken);
      await audit(sql, { kind: 'TOKEN_REFRESH', actor: 'engine', mode: anyLiveMode(), payload: { success: true } });
      void startPortfolioFeed();
      if (!transport.isForcedHttp) void feed.reconnect({ force: true }).catch((e) => console.error('[feed reconnect failed]', e));
      void reverifyUpstox().catch((e) => console.error('[recovery] re-verify', e));
      return json(200, { ok: true, expiresAt: tokens.msUntilExpiry() });
    }

    case '/scanner/analyze': {
      const symbol = String(body['symbol'] ?? 'RELIANCE').toUpperCase();
      const item = [...watchlist.values()].find((u) => u.symbol === symbol);
      if (!item) return json(404, { error: `${symbol} is not on the live watchlist` });
      const scored = stockScanner.rankUniverse([item], liveBars([item.instrumentKey]))[0];
      if (!scored?.tradeSetup) return json(404, { error: `not enough candles to analyse ${symbol}` });
      const sig = stockScanner.toSignal(scored, equity.strategyMode === 'SWING' ? 'SWING' : 'INTRADAY');
      const consensus = await aiReviewer.review(sig);
      return json(200, { stock: scored, tradeSetup: scored.tradeSetup, signal: sig, consensus, votes: consensus.votes });
    }

    case '/strategy/autotrade': {
      const eng = targetEngine;
      const enabled = typeof body['enabled'] === 'boolean' ? body['enabled'] : !eng.auto.enabled;
      const targetMode = eng.id === 'equity'
        ? (body['targetMode'] === 'SINGLE_STOCK' ? 'SINGLE_STOCK' : body['targetMode'] === 'ALL_SCANNED' ? 'ALL_SCANNED' : eng.auto.targetMode ?? 'ALL_SCANNED')
        : 'ALL_SCANNED';
      const targetSymbol = typeof body['targetSymbol'] === 'string' && body['targetSymbol'].trim()
        ? body['targetSymbol'].trim().toUpperCase()
        : eng.auto.targetSymbol ?? 'RELIANCE';

      if (eng.id === 'equity' && targetMode === 'SINGLE_STOCK' && shared.singleTarget?.symbol !== targetSymbol) {
        const bad = await setSingleTarget(targetSymbol);
        if (bad && enabled) return json(404, { error: bad });
      }
      if (eng.id === 'fno' && enabled && !eng.fnoConfig.deskEnabled) {
        const err = await setFnoDesk(true);
        if (err) return json(502, { error: err });
      }
      eng.auto = {
        ...eng.auto,
        enabled,
        targetMode,
        targetSymbol,
      };
      await audit(sql, { kind: 'MODE_CHANGE', actor: 'user', mode: eng.currentMode(), payload: { engine: eng.id, auto: eng.auto as never } });
      persistSettings(eng.id);
      return json(200, {
        engine: eng.id,
        autoTrading: eng.auto.enabled,
        targetMode: eng.auto.targetMode,
        targetSymbol: eng.auto.targetSymbol,
      });
    }

    case '/strategy/target': {
      const eng = targetEngine;
      const targetMode = body['targetMode'] === 'SINGLE_STOCK' ? 'SINGLE_STOCK' : 'ALL_SCANNED';
      const targetSymbol = typeof body['targetSymbol'] === 'string' && body['targetSymbol'].trim()
        ? body['targetSymbol'].trim().toUpperCase()
        : eng.auto.targetSymbol ?? 'RELIANCE';

      if (eng.id === 'equity' && targetMode === 'SINGLE_STOCK') {
        const bad = await setSingleTarget(targetSymbol);
        if (bad) return json(404, { error: bad });
      }
      eng.auto = { ...eng.auto, targetMode, targetSymbol };
      persistSettings(eng.id);
      return json(200, { engine: eng.id, targetMode: eng.auto.targetMode, targetSymbol: eng.auto.targetSymbol });
    }

    case '/strategy/filters': {
      const eng = targetEngine;
      const targetMode = eng.id === 'equity'
        ? (body['targetMode'] === 'SINGLE_STOCK' ? 'SINGLE_STOCK' : body['targetMode'] === 'ALL_SCANNED' ? 'ALL_SCANNED' : eng.auto.targetMode ?? 'ALL_SCANNED')
        : 'ALL_SCANNED';
      const targetSymbol = typeof body['targetSymbol'] === 'string' && body['targetSymbol'].trim()
        ? body['targetSymbol'].trim().toUpperCase()
        : eng.auto.targetSymbol ?? 'RELIANCE';

      let minPrice = eng.auto.minPrice ?? 0;
      let maxPrice = eng.auto.maxPrice ?? 500000;
      if (body['minPrice'] !== undefined) {
        const val = Number(body['minPrice']);
        minPrice = Number.isFinite(val) && val >= 0 ? val : 0;
      }
      if (body['maxPrice'] !== undefined) {
        const val = Number(body['maxPrice']);
        maxPrice = Number.isFinite(val) && val > 0 ? val : 500000;
      }
      if (minPrice > 0 && maxPrice < 500000 && minPrice > maxPrice) {
        return json(400, { error: `min price ₹${minPrice} is above max price ₹${maxPrice}` });
      }
      if (eng.id === 'equity' && targetMode === 'SINGLE_STOCK') {
        const bad = await setSingleTarget(targetSymbol);
        if (bad) return json(404, { error: bad });
      }

      const side = body['tradeSide'];
      const tradeSide = side === 'BUY' || side === 'SELL' || side === 'BOTH' ? side : eng.auto.tradeSide;
      if (eng.id === 'equity' && tradeSide !== eng.auto.tradeSide) autoUniverse.attemptedAt = 0;

      eng.auto = { ...eng.auto, targetMode, targetSymbol, minPrice, maxPrice, tradeSide };

      const stratMode = body['strategyMode'];
      if (eng.id === 'equity' && (stratMode === 'INTRADAY' || stratMode === 'SWING' || stratMode === 'BOTH')) {
        setStrategyMode(eng, stratMode);
      }

      const szMode = body['sizingMode'];
      if (szMode === 'FIXED_QTY' || szMode === 'FIXED_BUDGET' || szMode === 'RISK_BASED') eng.sizing.mode = szMode;
      if (body['budget'] !== undefined) {
        const b = Number(body['budget']);
        if (Number.isFinite(b) && b > 0) eng.sizing.budget = b;
      }
      if (body['fixedQty'] !== undefined) {
        const q = Number(body['fixedQty']);
        if (Number.isFinite(q) && q > 0) eng.sizing.fixedQty = Math.floor(q);
      }
      if (body['riskPct'] !== undefined) {
        const r = Number(body['riskPct']);
        if (Number.isFinite(r) && r > 0 && r <= MAX_RISK_PCT) eng.sizing.riskPct = r;
      }
      if (typeof body['enabled'] === 'boolean') eng.auto.enabled = body['enabled'];

      await audit(sql, {
        kind: 'MODE_CHANGE', actor: 'user', mode: eng.currentMode(),
        payload: { engine: eng.id, auto: eng.auto as never, strategyMode: eng.strategyMode, sizing: { ...eng.sizing } },
      });
      persistSettings(eng.id);
      return json(200, {
        ok: true,
        engine: eng.id,
        autoTrading: eng.auto.enabled,
        targetMode: eng.auto.targetMode,
        targetSymbol: eng.auto.targetSymbol,
        minPrice: eng.auto.minPrice,
        maxPrice: eng.auto.maxPrice,
        tradeSide: eng.auto.tradeSide,
        strategyMode: eng.strategyMode,
        sizing: eng.sizing,
      });
    }

    case '/strategy/mode': {
      const eng = targetEngine;
      const m = body['mode'];
      if (m !== 'INTRADAY' && m !== 'SWING' && m !== 'BOTH') {
        return json(400, { error: 'invalid mode; must be INTRADAY, SWING, or BOTH' });
      }
      setStrategyMode(eng, m);
      persistSettings(eng.id);
      return json(200, { engine: eng.id, strategyMode: eng.strategyMode });
    }

    case '/sizing': {
      const eng = targetEngine;
      const num = (k: string): number | undefined => {
        const v = body[k];
        if (v === undefined) return undefined;
        const x = Number(v);
        return Number.isFinite(x) && x > 0 ? x : Number.NaN;
      };
      const mode = body['mode'];
      if (mode !== undefined && mode !== 'FIXED_QTY' && mode !== 'FIXED_BUDGET' && mode !== 'RISK_BASED') {
        return json(400, { error: 'mode must be FIXED_QTY, FIXED_BUDGET or RISK_BASED' });
      }
      const budget = num('budget');
      const fixedQty = num('fixedQty');
      const riskPct = num('riskPct');
      if ([budget, fixedQty, riskPct].some((x) => Number.isNaN(x))) {
        return json(400, { error: 'budget, fixedQty and riskPct must be positive numbers' });
      }
      if (riskPct !== undefined && riskPct > MAX_RISK_PCT) return json(400, { error: `riskPct above ${MAX_RISK_PCT}% per trade is refused` });
      if (mode) eng.sizing.mode = mode;
      if (budget !== undefined) eng.sizing.budget = budget;
      if (fixedQty !== undefined) eng.sizing.fixedQty = Math.floor(fixedQty);
      if (riskPct !== undefined) eng.sizing.riskPct = riskPct;
      await audit(sql, { kind: 'MODE_CHANGE', actor: 'user', mode: eng.currentMode(), payload: { engine: eng.id, sizing: { ...eng.sizing } } });
      persistSettings(eng.id);
      return json(200, { engine: eng.id, sizingMode: eng.sizing.mode, ...eng.sizing });
    }

    case '/limits': {
      const eng = targetEngine;
      const parsed = EngineLimitsSchema.safeParse({ ...eng.limits, ...body });
      if (!parsed.success) {
        return json(400, { error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
      }
      eng.limits = parsed.data;
      await audit(sql, { kind: 'MODE_CHANGE', actor: 'user', mode: eng.currentMode(), payload: { engine: eng.id, limits: eng.limits as never } });
      persistSettings(eng.id);
      return json(200, { ok: true, engine: eng.id, limits: eng.limits });
    }

    case '/positions/resolve': {
      const kind = body['resolution'];
      const note = String(body['note'] ?? '').trim();
      if (kind !== 'CLOSED' && kind !== 'MANAGING') return json(400, { error: 'resolution must be CLOSED or MANAGING' });
      if (note.length < 3) return json(400, { error: 'add a note saying what you verified at the broker' });
      let exitPrice: Paise | null = null;
      if (kind === 'CLOSED' && body['exitPrice'] !== undefined && body['exitPrice'] !== null && body['exitPrice'] !== '') {
        const px = Number(body['exitPrice']);
        if (!Number.isFinite(px) || px <= 0) return json(400, { error: 'exitPrice must be a positive number of rupees' });
        exitPrice = rupeesToPaise(px);
      }
      const positionId = String(body['positionId'] ?? '');
      const owner = scopedEngine ?? findPosition(positionId)?.engine;
      if (!owner) return json(404, { error: `position ${positionId} not found` });
      const r = await owner.trader.resolveOrphan(positionId, kind === 'CLOSED' ? { kind, exitPrice, note } : { kind, note });
      if (!r.ok) return json(409, { error: r.detail });
      const p = owner.trader.positions.get(positionId)!;
      if (kind === 'MANAGING') {
        if (p.broker === 'UPSTOX' && p.gttOrderId) {
          owner.ensureUpstoxBroker().adopt({
            positionId: p.id, gttOrderId: p.gttOrderId, instrumentKey: p.instrumentKey,
            side: p.side, product: p.product, entryDone: true,
          });
        } else if (p.broker === 'PAPER') {
          p.gttOrderId ??= `gtt-restored-${p.id}`;
          owner.paperBroker.adopt({ gttOrderId: p.gttOrderId, order: paperBracketOf(p), fillPrice: p.avgEntry ?? p.entry, exitPending: false });
        }
      }
      await audit(sql, {
        kind: 'RECONCILE', actor: 'user', mode: owner.currentMode(), positionId,
        payload: { engine: owner.id, resolution: kind, note, exitPrice: exitPrice !== null ? paiseToRupees(exitPrice) : null },
      });
      return json(200, { ok: true, engine: owner.id, detail: r.detail, state: p.state });
    }

    case '/watchlist/add': {
      const symbols = (Array.isArray(body['symbols']) ? body['symbols'] : [body['symbol']])
        .map((s) => String(s ?? '').trim().toUpperCase()).filter(Boolean);
      if (symbols.length === 0) return json(400, { error: 'symbol or symbols[] required' });
      const added: string[] = [];
      const failed: Array<{ symbol: string; error: string }> = [];
      for (const s of symbols.slice(0, MAX_WATCHLIST_EXTRA)) {
        const bad = await addToWatchlist(s);
        if (bad) failed.push({ symbol: s, error: bad }); else added.push(s);
      }
      if (added.length === 0) return json(409, { error: failed.map((f) => f.error).join('; '), added, failed });
      persistSettings('equity');
      return json(200, { added, failed, size: watchlistExtra.size, max: MAX_WATCHLIST_EXTRA });
    }

    case '/watchlist/remove': {
      const bad = removeFromWatchlist(String(body['symbol'] ?? '').trim().toUpperCase());
      if (bad) return json(409, { error: bad });
      persistSettings('equity');
      return json(200, { ok: true, size: watchlistExtra.size });
    }

    case '/positions/exit': {
      const positionId = String(body['positionId'] ?? '');
      const owner = scopedEngine ?? findPosition(positionId)?.engine;
      if (!owner) return json(404, { error: `position ${positionId} not found` });
      const r = await owner.trader.exit(positionId, 'MANUAL');
      return json(r.ok ? 200 : 409, r.ok ? { success: true, engine: owner.id, detail: r.detail } : { error: r.detail });
    }

    case '/kill': {
      const level = String(url.searchParams.get('level') ?? body['level'] ?? 'SOFT') as KillLevel;
      if (level !== 'SOFT' && level !== 'HARD' && level !== 'NUCLEAR') return json(400, { error: 'invalid level' });

      // Engine-scoped kill: stops/flattens ONLY the requested engine; the other engine keeps running!
      if (scopedEngine) {
        const { fired, result } = await killSingleEngine(scopedEngine, level);
        return result.errors.length > 0
          ? json(500, { error: `${scopedEngine.id} kill switch ${level} partially failed: ${result.errors.join('; ')}`, engine: scopedEngine.id, result })
          : json(200, { engine: scopedEngine.id, fired, result });
      }

      // Global kill: supports scope='LIVE_ONLY' (leaves PAPER engines untouched) or scope='ALL' (default).
      const scope = body['scope'] === 'LIVE_ONLY' ? 'LIVE_ONLY' : 'ALL';
      const affected = scope === 'LIVE_ONLY'
        ? allEngines().filter((e) => e.isLive() || e.trader.live('UPSTOX').length > 0)
        : allEngines();

      const result = await fire(level, {
        stopNewEntries: async () => {
          for (const e of affected) {
            e.manualHalt = true;
            e.auto = { ...e.auto, enabled: false };
          }
        },
        cancelAllOpenOrders: async () => {
          let n = 0;
          for (const e of affected) {
            const list = scope === 'LIVE_ONLY' ? e.trader.live('UPSTOX') : e.trader.live();
            for (const p of list) {
              if (p.state === 'ENTRY_ACKED' && (await e.trader.exit(p.id, 'KILL_SWITCH')).ok) n++;
            }
          }
          return n;
        },
        cancelAllGtt: async () => 0,
        exitAllPositions: async () => {
          let total = 0;
          for (const e of affected) {
            total += scope === 'LIVE_ONLY' ? await e.trader.flattenBroker('UPSTOX') : await e.trader.flattenAll();
          }
          return total;
        },
        disableSegment: async (seg) => {
          const r = await client.killSwitch(seg, 'DISABLE');
          if (!r.ok) throw new Error(r.error.message);
        },
      }, sql, anyLiveMode(), 'user');

      for (const e of affected) {
        if (e.arm.mode === 'LIVE') e.disarmToPaper();
      }
      // The US engine has no exchange kill switch: flatten it in software.
      if (scope === 'ALL' || usEngine.isLive() || usEngine.openPositions('UPSTOX').length > 0) {
        await usEngine.kill('user (global kill)').catch((e) => console.error('[us] kill failed', e));
      }
      return result.errors.length > 0
        ? json(500, { error: `kill switch ${level} partially failed: ${result.errors.join('; ')}`, scope, result })
        : json(200, { fired: level, scope, affected: affected.map((e) => e.id), result });
    }

    case '/halt/reset': {
      const targets = scopedEngine ? [scopedEngine] : allEngines();
      for (const eng of targets) {
        if (eng.trader.hasOrphan()) {
          return json(409, { error: `${eng.id}: an ORPHANED position exists — resolve it at the broker first` });
        }
      }
      for (const eng of targets) {
        eng.manualHalt = false;
        await audit(sql, { kind: 'RESUME', actor: 'user', mode: eng.currentMode(), payload: { engine: eng.id } });
      }
      return json(200, { manualHalt: false, engines: targets.map((e) => e.id) });
    }

    case '/mode/arm':
    case '/mode/switch':
    case '/mode/set': {
      const eng = targetEngine;
      const requestedMode = body['mode'] ? String(body['mode']).toUpperCase() : 'LIVE';
      if (requestedMode === 'PAPER') return json(200, await disarmEngine(eng, { switchedFromDashboard: true }));

      // Enforced here, not in the browser: a stray or scripted POST must not arm real money.
      if (body['confirmation'] !== LIVE_CONFIRMATION) {
        return json(400, { error: `To arm ${eng.id.toUpperCase()} LIVE, type the confirmation phrase exactly: ${LIVE_CONFIRMATION}` });
      }
      if (tokens.trading() === null) {
        return json(409, { error: 'No Upstox trading token — click "Login with Upstox" first to authenticate for live trading.' });
      }

      const pf = await preflight(sql, client, clock, { requireTrading: true });
      const failed = pf.checks.filter((c) => !c.passed && c.hard);
      if (failed.length > 0) {
        return json(409, { error: `Preflight failed: ${failed.map((c) => `${c.name} (${c.detail})`).join('; ')}` });
      }

      // Open paper positions on this engine stay on paperBroker; the other engine is untouched!
      const arm = eng.armLive('user');
      await audit(sql, { kind: 'ARM', actor: 'user', mode: eng.currentMode(), payload: { engine: eng.id, until: arm.armedUntilMs } });
      void startPortfolioFeed();
      if (!transport.isForcedHttp && !feed.isConnected) void feed.reconnect().catch((e) => console.error('[feed reconnect error]', e));
      return json(200, { engine: eng.id, mode: eng.currentMode(), armedUntilMs: arm.armedUntilMs });
    }

    case '/mode/disarm':
      return json(200, await disarmEngine(targetEngine, {}));

    case '/fno/toggle': {
      const bad = await setFnoDesk(typeof body['enabled'] === 'boolean' ? body['enabled'] : !fno.fnoConfig.deskEnabled);
      if (bad) return json(502, { error: bad });
      persistSettings('fno');
      return json(200, { enabled: fno.fnoConfig.deskEnabled });
    }

    case '/auto/fno': {
      if (typeof body['enabled'] !== 'boolean') return json(400, { error: 'enabled must be true or false' });
      const on = body['enabled'];
      if (on) {
        const bad = await setFnoDesk(true);
        if (bad) return json(502, { error: bad });
      }
      fno.auto = { ...fno.auto, enabled: on, segments: { intraday: false, swing: false, fno: true } };
      await audit(sql, { kind: 'MODE_CHANGE', actor: 'user', mode: fno.currentMode(), payload: { engine: 'fno', fnoAuto: on } });
      persistSettings('fno');
      return json(200, { fnoAuto: fno.auto.enabled, deskEnabled: fno.fnoConfig.deskEnabled });
    }

    case '/fno/analyze': {
      const symbol = String(body['symbol'] ?? '').toUpperCase();
      if (fnoDesk.universe === null) return json(409, { error: 'F&O desk not initialised — enable it first' });
      return json(200, await analyzeFno(symbol));
    }

    case '/analysis/focus': {
      const raw = body['symbol'];
      if (raw === null || raw === '') {
        shared.focus = null;
        return json(200, { focus: null });
      }
      const symbol = String(raw ?? '').trim().toUpperCase();
      const desk = fnoDesk.states.get(symbol);
      const eq = equities.find((e) => e.symbol === symbol) ?? DEFAULT_UNIVERSE.find((u) => u.symbol === symbol);
      const instrumentKey = eq?.instrumentKey ?? desk?.signalKey;
      if (!instrumentKey) return json(404, { error: `${symbol} not found among NSE equities${fno.fnoConfig.deskEnabled ? ' or F&O underlyings' : ''}` });
      shared.focus = { instrumentKey, symbol };
      feed.subscribe([instrumentKey], 'full');
      await loadCandles(instrumentKey);
      focusAi.sig = '';
      const [a] = equityAnalyzer.analyze(
        [{ instrumentKey, symbol, cashTradeable: instrumentKey.startsWith('NSE_EQ|'), fnoUnderlying: false }],
        registry.activeParams(), equity.auto.strategies, equity.auto,
        decisionContext(equity),
      );
      void refreshFocusAi();
      return json(200, { focus: shared.focus, analysis: a ? analysisView(a) : null });
    }

    case '/auto/config': {
      const eng = targetEngine;
      const incomingSegs = typeof body['segments'] === 'object' && body['segments'] ? (body['segments'] as Record<string, unknown>) : {};
      const forcedSegs = eng.id === 'fno'
        ? { intraday: false, swing: false, fno: true }
        : {
            intraday: typeof incomingSegs['intraday'] === 'boolean' ? incomingSegs['intraday'] : eng.auto.segments.intraday,
            swing: typeof incomingSegs['swing'] === 'boolean' ? incomingSegs['swing'] : eng.auto.segments.swing,
            fno: false,
          };
      const merged = { ...eng.auto, ...body, segments: forcedSegs };
      const parsed = AutoConfigSchema.safeParse(merged);
      if (!parsed.success) {
        return json(400, { error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
      }
      const unknown = [...parsed.data.strategies, ...parsed.data.offStrategies].filter((id) => !STRATEGY_CATALOG.some((d) => d.id === id));
      if (unknown.length > 0) return json(400, { error: `unknown strategies: ${unknown.join(', ')}` });
      if (eng.id === 'equity' && parsed.data.targetMode === 'SINGLE_STOCK' && shared.singleTarget?.symbol !== parsed.data.targetSymbol.toUpperCase()) {
        const bad = await setSingleTarget(parsed.data.targetSymbol.toUpperCase());
        if (bad) return json(404, { error: bad });
      }
      eng.auto = parsed.data;
      if (eng.id === 'equity') {
        autoUniverse.attemptedAt = 0;
        const m = modeForSegments(eng.auto.segments);
        if (m) {
          eng.strategyMode = m;
          strategyManager.setMode(m);
        }
      }
      await audit(sql, { kind: 'MODE_CHANGE', actor: 'user', mode: eng.currentMode(), payload: { engine: eng.id, auto: eng.auto as never } });
      persistSettings(eng.id);
      return json(200, eng.auto);
    }

    case '/scan': {
      const r = scanner.start((body['filters'] ?? body) as ScanFilters);
      return r.ok ? json(202, r.job) : json(409, { error: r.error });
    }

    case '/research/validate': {
      try {
        const days = body['days'] !== undefined ? Number(body['days']) : undefined;
        return json(202, lab.validate(String(body['versionId'] ?? ''), days && days > 0 ? days : undefined));
      } catch (e) {
        return json(400, { error: e instanceof Error ? e.message : String(e) });
      }
    }

    case '/research/propose': {
      try {
        return json(202, lab.propose(String(body['strategyId'] ?? '')));
      } catch (e) {
        return json(400, { error: e instanceof Error ? e.message : String(e) });
      }
    }

    case '/research/approve': {
      try {
        // Approval is the one human gate in the research loop; it is audited.
        const v = await registry.approve(String(body['versionId'] ?? ''), 'user');
        await audit(sql, { kind: 'MODE_CHANGE', actor: 'user', mode: anyLiveMode(), payload: { approved: v.id } });
        return json(200, v);
      } catch (e) {
        return json(409, { error: e instanceof Error ? e.message : String(e) });
      }
    }

    case '/research/retire': {
      try {
        return json(200, await registry.retire(String(body['versionId'] ?? '')));
      } catch (e) {
        return json(400, { error: e instanceof Error ? e.message : String(e) });
      }
    }

    case '/hooks/order':
      void audit(sql, { kind: 'WEBHOOK_HINT', actor: 'webhook', mode: anyLiveMode(), payload: { path: url.pathname } });
      syncAllUpstoxBrokers();
      return json(200, { accepted: true, action: 'resynced' });

    case '/hooks/token': {
      const candidate = typeof body['access_token'] === 'string' ? body['access_token'].trim() : '';
      if (candidate.length > 20) {
        const verified = await verifyUpstoxAccessToken(candidate);
        if (!verified) {
          void audit(sql, { kind: 'WEBHOOK_HINT', actor: 'webhook', mode: anyLiveMode(), payload: { path: url.pathname, rejected: 'profile_check_failed' } });
          return json(401, { accepted: false, error: 'access_token failed Upstox /v2/user/profile verification' });
        }
        tokens.setTrading(candidate);
        persistTradingToken(candidate);
        await audit(sql, { kind: 'TOKEN_REFRESH', actor: 'webhook', mode: anyLiveMode(), payload: { success: true, verified: true } });
        void startPortfolioFeed();
        if (!transport.isForcedHttp) void feed.reconnect({ force: true }).catch((e) => console.error('[feed reconnect failed]', e));
        void reverifyUpstox().catch((e) => console.error('[recovery] re-verify', e));
        return json(200, { accepted: true, action: 'token_promoted', expiresAt: tokens.msUntilExpiry() });
      }
      void audit(sql, { kind: 'WEBHOOK_HINT', actor: 'webhook', mode: anyLiveMode(), payload: { path: url.pathname } });
      syncAllUpstoxBrokers();
      return json(200, { accepted: true, action: 'resynced' });
    }
  }

  return json(404, { error: 'not found' });
}

async function main(): Promise<void> {
  console.log(`TradeForger 2-Engine Daemon booting — TF_MODE ${cfg.TF_MODE}, Equity(${cfg.TF_AUTO_TRADING_MODE}) + F&O(${cfg.TF_FNO_INSTRUMENT}), IST ${istHHMM(clock.now())}`);
  // Fail closed: without the journal the engine cannot recover positions after
  // a restart, so it does not trade at all.
  const applied = await runMigrations(sql);
  console.log(`[db] schema ${applied.length ? `migrated: ${applied.join(', ')}` : 'up to date'}`);
  await audit(sql, {
    kind: 'ENGINE_BOOT', actor: 'engine', mode: cfg.TF_MODE,
    payload: { version: '0.4.0-two-engine', sizingMode: cfg.TF_SIZING_MODE, strategyMode: cfg.TF_AUTO_TRADING_MODE, fno: cfg.TF_FNO_ENABLED },
  });

  if (cfg.TF_MODE === 'SANDBOX') {
    console.warn('SANDBOX has no market data or GTT support (docs/00-PLAN.md §0.3) — running PAPER brokers');
  }

  const pf = await preflight(sql, client, clock, { requireTrading: wantsLiveBroker });
  for (const c of pf.checks) console.log(`  ${c.passed ? '✓' : c.hard ? '✗' : '·'} ${c.name.padEnd(20)} ${c.detail}`);

  const liveCapableAtBoot = wantsLiveBroker && pf.passed;
  if (wantsLiveBroker && !pf.passed) {
    console.warn('Preflight failed — booting both engines on PAPER; arm LIVE per engine once authenticated');
  }

  const onDryRun = (engineId: EngineId, mode: Mode, kind: string, payload: unknown): void => {
    console.log(`[DRY RUN ${engineId.toUpperCase()} ${mode}] ${kind}`, JSON.stringify(payload));
    void audit(sql, { kind: 'ORDER_REQUEST', actor: 'engine', mode, payload: { engine: engineId, dryRun: true, kind, payload: payload as never } });
  };

  equity = new EngineUnit({
    id: 'equity',
    clock,
    cfg,
    client,
    machine: positionMachine,
    accountCapitalPaise: () => account.capitalPaise,
    onDryRun,
    onPositionClosed,
  });
  fno = new EngineUnit({
    id: 'fno',
    clock,
    cfg,
    client,
    machine: positionMachine,
    accountCapitalPaise: () => account.capitalPaise,
    onDryRun,
    onPositionClosed,
  });

  if (!liveCapableAtBoot) {
    equity.arm = { mode: 'PAPER', armedUntilMs: null, armedBy: null };
    fno.arm = { mode: 'PAPER', armedUntilMs: null, armedBy: null };
  }

  await loadMaster();
  try {
    await registry.load();
    console.log(`[registry] ${registry.list().length} strategy versions; approved: ${STRATEGY_CATALOG.filter((d) => registry.approved(d.id)).map((d) => d.id).join(', ') || 'none'}`);
  } catch (e) {
    console.error('[registry] failed to load (run npm run migrate) — LIVE autonomous entries will find no approved strategy:', e instanceof Error ? e.message : e);
  }

  await nse.refresh();
  if (nse.closedReason()) console.log(`[calendar] ${nse.closedReason()}: no entries`);
  await restoreSettings();
  await restoreReviewLogs();
  await history.restore();
  await restorePriorBars();
  await restoreTodayBars();
  // Before the loops start: nothing may enter until every journaled position is accounted for.
  await recoverPositions();
  await usEngine.init();
  await loadRefused();
  console.log(`[power] equity ${equity.powerStatus()} · fno ${fno.powerStatus()} · us ${usEngine.status()}`);

  if (fno.power === 'ON' && (fno.fnoConfig.deskEnabled || !fno.isLive() || fno.fnoConfig.symbols.length > 0)) {
    const err = await syncFnoDeskFromConfig();
    if (err) {
      console.error('[fno] disabled —', err);
    } else if (fnoDesk.universe) {
      console.log(`[fno] master loaded — ${fnoDesk.universe.size} contracts; desk: ${[...fnoDesk.states.values()].map((s) => `${s.symbol}${s.error ? ` (${s.error})` : ` ${s.expiry}`}`).join(', ')}`);
      await fnoDesk.refreshAll();
    }
  }

  if (!indianEnginesIdle()) {
    await seedWarmupCandles();
    await pollQuotesOnce();
  }
  startLoops();

  if (indianEnginesIdle()) {
    console.log('[feed] Equity and F&O are powered OFF — no market WebSocket');
  } else if (isMarketFeedWindow(clock.now())) {
    try {
      await feed.connect();
    } catch (err) {
      console.error('[feed connect failed]', err);
    }
  } else {
    console.log('[feed] outside market hours (08:55–15:40 IST) — deferring WebSocket until 08:55 IST');
  }
  void startPortfolioFeed();

  server.listen(cfg.TF_ENGINE_PORT, cfg.TF_ENGINE_HOST, () => {
    console.log(`✓ Control API on http://${cfg.TF_ENGINE_HOST}:${cfg.TF_ENGINE_PORT} (bearer auth required)`);
    console.log(`✓ Engines active concurrently: Equity(${equity.currentMode()}, auto=${equity.auto.enabled}) + F&O(${fno.currentMode()}, auto=${fno.auto.enabled})`);
    console.log(`✓ AI: local ensemble (3 quantitative models)${aiReviewer.remoteModels().length ? ` + ${aiReviewer.remoteModels().join(', ')}` : ''}`);
  });
}

let shuttingDown = false;
const shutdown = async (sig: string): Promise<void> => {
  // A supervisor may deliver several signals; one shutdown, one audit row.
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n${sig} — shutting down`);
  await audit(sql, {
    kind: 'ENGINE_SHUTDOWN',
    actor: 'engine',
    mode: anyLiveMode(),
    payload: {
      sig,
      openPositions: allLivePositions().length,
      equityOpen: equity?.trader.live().length ?? 0,
      fnoOpen: fno?.trader.live().length ?? 0,
    },
  });
  usEngine.stop();
  await persistTodayBars();
  // At most 5 s: the container is killed after 10.
  await Promise.race([history.stop(), new Promise((r) => setTimeout(r, 5_000))]);
  // Close frames let Upstox free both connection slots now, not at its own timeout.
  await Promise.allSettled([feed.closeGracefully(), portfolioFeed.closeGracefully()]);
  server.close();
  await closeDb();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

main().catch(async (e: unknown) => {
  console.error('Engine startup failure:', e);
  await closeDb();
  process.exit(1);
});

