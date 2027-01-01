import { z } from 'zod';
import {
  type Clock,
  type EngineId,
  type Mode,
  type Paise,
  type Product,
  type Side,
  type SizingMode,
  istDateKey,
  entrySession,
  pctOf,
  rupeesToPaise,
  paiseToRupees,
} from '@tradeforger/core';
import {
  PaperBroker,
  UpstoxBroker,
  type BrokerId,
} from '@tradeforger/broker';
import type { UpstoxClient } from '@tradeforger/upstox';
import type { PositionMachine } from '@tradeforger/execution';
import {
  type ArmState,
  type Limits,
  type RiskSnapshot,
  type Verdict,
  DEFAULT_LIMITS,
  armUntilSessionEnd,
  effectiveMode,
  evaluate,
} from '@tradeforger/safety';
import type { AutoTradingStrategyMode } from '@tradeforger/strategy';
import type { AiDecision } from '@tradeforger/ai';
import {
  AutoConfigSchema,
  DEFAULT_AUTO,
  type AutoConfig,
} from './live.ts';
import { Trader, type ManagedPosition } from './trader.ts';
import { MAX_RISK_PCT, type EngineConfig } from './config.ts';

export interface EntryTally {
  count: number;
  bySession: { MORNING: number; AFTERNOON: number };
}

/** What the daily limits need to know of an entry order. */
export interface EntryOrder extends Pick<ManagedPosition, 'state' | 'filledQuantity' | 'exitReason' | 'openedAt'> {
  readonly id: string;
  readonly broker?: BrokerId;
  readonly exitWanted?: string | null;
}

export interface AutoLogEntry {
  readonly at: number;
  readonly symbol: string;
  readonly style: 'INTRADAY' | 'SWING';
  readonly side: Side;
  readonly route: string;
  readonly quality: number;
  readonly strategyId: string;
  readonly broker?: BrokerId;
  readonly outcome: 'PLACED' | 'AI_BLOCKED' | 'REJECTED';
  readonly detail: string;
}

export interface AiReviewLogEntry {
  readonly at: number;
  readonly mode: 'PAPER' | 'LIVE';
  readonly symbol: string;
  readonly strategyId: string;
  readonly side: Side;
  readonly verdict: 'CONFIRM' | 'CAUTION' | 'REJECT';
  readonly grade: string | null;
  readonly sizeMultiplier: number;
  readonly enforced: boolean;
  readonly remote: boolean;
  readonly rationale: string;
  readonly latencyMs: number;
  /** External models that did not answer, with the reason. */
  readonly noAnswer?: readonly string[];
}

/** WAITING: accepted, not filled yet. FAILED: the broker refused or cancelled it, `reason` says why. */
export interface ClaudeOrderStatus {
  readonly status: 'WAITING' | 'FILLED' | 'EXPIRED' | 'FAILED';
  readonly reason: string | null;
}

/** An accepted order is not a trade: what the position says about its entry order. */
export function entryOrderStatus(p: {
  readonly state: string; readonly filledQuantity: number; readonly exitReason: string | null; readonly exitWanted?: string | null; readonly cancelNote?: string;
}): ClaudeOrderStatus {
  if (p.filledQuantity > 0) return { status: 'FILLED', reason: null };
  if (p.state !== 'CANCELLED' && p.state !== 'REJECTED') return { status: 'WAITING', reason: null };
  if (p.exitWanted === 'ENTRY_EXPIRED' || p.exitWanted === 'EOD_CANCEL') return { status: 'EXPIRED', reason: null };
  if (p.exitWanted === 'SETUP_GONE') return { status: 'EXPIRED', reason: `cancelled before it filled: ${p.cancelNote ?? 'the setup no longer passed the rules'}` };
  return { status: 'FAILED', reason: p.exitWanted ?? p.exitReason };
}

/**
 * One Claude Haiku verification of an equity entry, and what then happened to
 * the entry. `verdict: null` means Claude gave no answer (`why` says why).
 */
export interface ClaudeLogEntry {
  readonly at: number;
  readonly mode: 'PAPER' | 'LIVE';
  readonly symbol: string;
  readonly strategyId: string;
  readonly side: Side;
  /** The levels Claude checked, rupees, at the live price. */
  readonly entry: number;
  readonly stop: number;
  readonly target: number;
  readonly rewardRisk: number;
  readonly verdict: 'CONFIRM' | 'CAUTION' | 'REJECT' | null;
  readonly entryGrade: string | null;
  readonly stopGrade: string | null;
  readonly targetGrade: string | null;
  readonly codes: readonly string[];
  readonly why: string;
  readonly confidence: number;
  readonly enforced: boolean;
  readonly reused: boolean;
  readonly latencyMs: number;
  /** Filled in when the entry finishes: placed, blocked, or rejected by a later check. */
  outcome: AutoLogEntry['outcome'] | 'REVIEW' | null;
  detail: string | null;
  /** The position a PLACED entry opened, and what became of its order at the broker. */
  positionId?: string;
  order?: ClaudeOrderStatus;
  /** PAPER traded a Claude REJECT anyway, tagged CLAUDE_REJECT (`claudeEnforcePaper` off). */
  tagged: boolean;
  /** Exactly what Claude was sent (the compact payload), to trace a wrong reason to bad input or a misread. */
  readonly input?: string;
  /** "Against" codes Claude gave that its own input contradicted (dropped from `codes`). */
  readonly contradicted?: readonly string[];
  /** The second, deeper check after a CONFIRM (`claudeDoubleCheck`); `verdict: null` is no answer. Only two CONFIRMs trade. */
  second?: { readonly at: number; readonly verdict: 'CONFIRM' | 'CAUTION' | 'REJECT' | null; readonly why: string; readonly codes: readonly string[]; readonly confidence: number; readonly latencyMs: number; readonly input: string };
  /** Set when Claude was asked for new levels: `entry`/`stop`/`target` above are its plan, `was` the setup's own. */
  readonly plan?: {
    readonly kind: 'NOW' | 'PULLBACK';
    readonly waitMin: number;
    readonly problems: readonly string[];
    readonly was: { readonly entry: number; readonly stop: number; readonly target: number; readonly rewardRisk: number };
  };
}

export interface SignalWithAi {
  readonly id: string;
  readonly instrumentKey: string;
  readonly symbol: string;
  readonly style: 'INTRADAY' | 'SWING';
  readonly side: Side;
  readonly entry: Paise;
  readonly stopLoss: Paise;
  readonly target: Paise;
  readonly confidence: number;
  readonly reasons: readonly string[];
  readonly ai: AiDecision;
  readonly generatedAt: number;
}

export const EngineLimitsSchema = z.object({
  maxSpendPerTrade: z.number().min(500).max(50_000_000),
  maxDeployed: z.number().min(1_000).max(100_000_000),
  dailyLossLimitPct: z.number().min(0.25).max(20),
  /**
   * Derive the LIVE spend and deployed limits from the capital instead of the
   * fixed rupee values: max spend per trade = `autoSpendRiskMultiple` × the
   * risk per trade (`sizing.riskPct` of capital) — for long options the most
   * a trade can lose is the premium, so this caps the worst case at a fixed
   * multiple of the planned risk — and max deployed = `autoDeployedPct` % of
   * capital. They follow the Upstox funds as the account grows or shrinks.
   */
  autoFromCapital: z.boolean().default(false),
  autoSpendRiskMultiple: z.number().min(1).max(20).default(5),
  autoDeployedPct: z.number().min(1).max(100).default(25),
});
export type EngineLimitsConfig = z.infer<typeof EngineLimitsSchema>;

export const EngineSizingSchema = z.object({
  mode: z.enum(['FIXED_QTY', 'FIXED_BUDGET', 'RISK_BASED']),
  budget: z.number().min(500).max(50_000_000),
  fixedQty: z.number().int().min(1).max(100_000),
  riskPct: z.number().min(0.1).max(MAX_RISK_PCT),
});
export type EngineSizingConfig = z.infer<typeof EngineSizingSchema>;

/** Complete F&O Desk + Option Plan settings editable live from Tab 2 without touching .env. */
export const FnoEngineConfigSchema = z.object({
  deskEnabled: z.boolean().default(true),
  symbols: z.array(z.string().min(1).max(32)).min(1).max(25).default(['NIFTY', 'BANKNIFTY', 'FINNIFTY']),
  instrument: z.enum(['OPTIONS', 'FUTURES']).default('OPTIONS'),
  minDte: z.number().int().min(0).max(30).default(1),
  targetDelta: z.number().min(0.2).max(0.85).default(0.5),
  maxSpreadPct: z.number().min(0.2).max(15).default(3),
  maxPremiumLossPct: z.number().min(5).max(80).default(35),
  minPremiumLossPct: z.number().min(2).max(40).default(10),
  maxIv: z.number().min(10).max(200).default(60),
  maxThetaPctPerDay: z.number().min(1).max(50).default(12),
  vetoBiasScore: z.number().min(10).max(100).default(50),
  maxLots: z.number().int().min(1).max(50).default(2),
  timeStopMin: z.number().int().min(0).max(360).default(30),
  /** Automatically scan all ~180 NSE F&O equity underlyings every 10 min and rotate top trending liquid stocks alongside pinned symbols. */
  autoUniverse: z.boolean().default(true),
  /** How many trending F&O stocks to auto-pick (total pinned + auto capped at 25 to protect Upstox REST budget). */
  autoUniverseSize: z.number().int().min(0).max(15).default(6),
  /** PAPER also looks for setups in every F&O stock the share scan follows, not only the pinned and picked ones (owner, 1 Jan 2027). */
  wideUniverse: z.boolean().default(true),
  chainRefreshSec: z.number().int().min(15).max(300).default(60),
  trail: z.boolean().default(false),
  /**
   * Long-option TRAIL_R activation & trail gap. 1.2R / 0.8R since 23 Dec 2026: replaying all
   * 73 F&O trades with option candles on 1-min option bars, 0.9 / 0.55 averaged -0.123R a trade
   * (the trail gave back about half of each winner: trail exits +0.56R vs +1.10R held), while
   * 1.2 / 0.8 averaged -0.050R — better in both halves of December and on 7 of 10 days.
   */
  optionTrailStartR: z.number().min(0.25).max(5).default(1.2),
  optionTrailGapR: z.number().min(0.1).max(3).default(0.8),
  /**
   * PAPER lot ceiling. PAPER sizes F&O by risk on its own virtual capital (`riskPct` of
   * `paperCapital`), not LIVE's budget (owner: PAPER differs from LIVE only in capital and
   * limits). One lot usually risks ₹1,000–3,800, so the F&O engine needs `paperCapital` ₹10L
   * (set on the VPS 23 Dec) for more than one lot; at ₹2L nearly every trade is one lot.
   * LIVE keeps `maxLots` and its budget.
   */
  paperMaxLots: z.number().int().min(1).max(100).default(10),
});
export type FnoEngineConfig = z.infer<typeof FnoEngineConfigSchema>;

export interface PersistedEngineUnitSettings {
  auto: Omit<AutoConfig, 'enabled'>;
  sizing: EngineSizingConfig;
  limits: EngineLimitsConfig;
  strategyMode?: AutoTradingStrategyMode;
  watchlistExtra?: Array<{ instrumentKey: string; symbol: string; name: string }>;
  fnoConfig?: FnoEngineConfig;
  /** OFF engines run no analysis, scans, chains or subscriptions (see `powerStatus`). */
  power?: 'ON' | 'OFF';
}

export interface EngineUnitDeps {
  readonly id: EngineId;
  readonly clock: Clock;
  readonly cfg: EngineConfig;
  readonly client: UpstoxClient;
  readonly machine: PositionMachine;
  readonly accountCapitalPaise: () => Paise | null;
  readonly onDryRun: (engineId: EngineId, mode: Mode, kind: string, payload: unknown) => void;
  readonly onPositionClosed: (engineId: EngineId, p: ManagedPosition) => void;
  readonly log?: (msg: string) => void;
}

export interface SharedRiskInputs {
  readonly ltpOf: (key: string) => number | null;
  readonly lastTickMs: number | null;
  readonly brokerDivergence: boolean;
  readonly accountCapitalPaise: Paise | null;
  readonly accountUsedPaise: Paise | null;
  readonly accountAvailablePaise: Paise | null;
  /** Why NSE is closed for the whole day, or null. */
  readonly marketClosed?: string | null;
}

const UNBOUNDED_PAISE = 100_000_000_000 as Paise;

/** A finished trade as the next entry on the same stock sees it; rupees, `resultR` after charges. */
export interface ClosedTrade {
  readonly at: number;
  readonly side: 'BUY' | 'SELL';
  readonly entry: number;
  readonly exit: number | null;
  readonly resultR: number | null;
}

/**
 * Fully isolated runtime unit for ONE trading engine (`equity` or `fno`).
 *
 * Each unit owns its own:
 *  - `arm` (`PAPER` / `LIVE_ARMED` / `LIVE`, independent arm expiry & confirmation)
 *  - `auto` (`AutoConfig`, independent enabled toggle, filters, ranking settings)
 *  - `sizing` & `limits` (independent budget/riskPct/maxSpend/maxDeployed/dailyLossPct)
 *  - `paperBroker`, segment-scoped `upstoxBroker` (`NSE_EQ` vs `NSE_FO`), and `trader`
 *  - `manualHalt`, `acting` mutex, `cooldown`, `lastExitAt`, `autoEntries`, `autoLog`, `aiReviewLog`
 *
 * Because `equity` and `fno` hold zero shared mutable trading state, they run
 * simultaneously in any combination of PAPER/LIVE and Start/Pause without interference.
 */
export class EngineUnit {
  readonly id: EngineId;
  readonly segment: 'EQ' | 'FO';
  readonly upstoxSegment: 'NSE_EQ' | 'NSE_FO';

  arm: ArmState;
  auto: AutoConfig;
  sizing: EngineSizingConfig;
  limits: EngineLimitsConfig;
  strategyMode: AutoTradingStrategyMode;
  fnoConfig: FnoEngineConfig;

  manualHalt = false;
  /**
   * OFF: no analysis cycle, universe scans, candle warmup, option chains or
   * feed subscriptions for this engine. Open positions are still managed until
   * they close (`DRAINING`).
   */
  power: 'ON' | 'OFF' = 'ON';
  private readonly actingByBroker: Record<BrokerId, boolean> = { PAPER: false, UPSTOX: false };
  /** True while this broker (or the active broker by default) is executing an autonomous entry. */
  isActing(broker: BrokerId = this.trader.activeBroker): boolean {
    return this.actingByBroker[broker];
  }
  setActing(broker: BrokerId, active: boolean): void {
    this.actingByBroker[broker] = active;
  }
  get acting(): boolean {
    return this.actingByBroker[this.trader.activeBroker];
  }
  set acting(active: boolean) {
    this.actingByBroker[this.trader.activeBroker] = active;
  }
  /** Today's entry orders by position id; `entryTally` counts them. */
  private autoEntries: { day: string; orders: Map<string, EntryOrder> } = { day: '', orders: new Map() };
  readonly cooldown = new Map<string, number>();
  readonly lastExitAt = new Map<string, { at: number; loss: boolean }>();
  /** Trades closed per broker and symbol, by position id: a second entry a day is judged against the first (`secondEntryClaude`). */
  private readonly closedTrades = new Map<string, Map<string, ClosedTrade>>();
  readonly autoLog: AutoLogEntry[] = [];
  readonly aiReviewLog: AiReviewLogEntry[] = [];
  /** Claude Haiku verifications, newest first (equity only). */
  readonly claudeLog: ClaudeLogEntry[] = [];
  readonly recentSignals: SignalWithAi[] = [];
  signalsCount = 0;

  readonly paperBroker: PaperBroker;
  upstoxBroker: UpstoxBroker | null = null;
  readonly trader: Trader;

  private readonly clock: Clock;
  private readonly client: UpstoxClient;
  private readonly onDryRunCb: EngineUnitDeps['onDryRun'];

  constructor(deps: EngineUnitDeps) {
    this.id = deps.id;
    this.segment = deps.id === 'fno' ? 'FO' : 'EQ';
    this.upstoxSegment = deps.id === 'fno' ? 'NSE_FO' : 'NSE_EQ';
    this.clock = deps.clock;
    this.client = deps.client;
    this.onDryRunCb = deps.onDryRun;

    const wantsLive = deps.cfg.TF_MODE === 'LIVE' || deps.cfg.TF_MODE === 'LIVE_ARMED';
    this.arm = {
      mode: wantsLive ? 'LIVE_ARMED' : 'PAPER',
      armedUntilMs: null,
      armedBy: null,
    };

    const isFno = deps.id === 'fno';
    this.strategyMode = isFno ? 'INTRADAY' : (deps.cfg.TF_AUTO_TRADING_MODE as AutoTradingStrategyMode);

    this.auto = {
      ...DEFAULT_AUTO,
      enabled: deps.cfg.TF_AUTO_ENABLED && (!isFno || deps.cfg.TF_FNO_ENABLED),
      minQuality: deps.cfg.TF_AUTO_MIN_QUALITY,
      minRewardRisk: deps.cfg.TF_AUTO_MIN_RR,
      tradeSide: isFno ? 'BOTH' : DEFAULT_AUTO.tradeSide,
      // NIFTY direction is an equity rule: F&O trades tagged MARKET broke even (+0.02R, 16).
      marketFilter: isFno ? false : DEFAULT_AUTO.marketFilter,
      segments: isFno
        ? { intraday: false, swing: false, fno: true }
        : {
            intraday: deps.cfg.TF_AUTO_TRADING_MODE !== 'SWING',
            swing: deps.cfg.TF_AUTO_TRADING_MODE !== 'INTRADAY',
            fno: false,
          },
    };

    this.sizing = {
      mode: deps.cfg.TF_SIZING_MODE as SizingMode,
      budget: deps.cfg.TF_BUDGET,
      fixedQty: deps.cfg.TF_FIXED_QTY ?? 10,
      riskPct: Math.min(deps.cfg.TF_RISK_PCT, MAX_RISK_PCT),
    };

    this.limits = EngineLimitsSchema.parse({
      maxSpendPerTrade: deps.cfg.TF_MAX_SPEND_PER_TRADE,
      maxDeployed: deps.cfg.TF_MAX_DEPLOYED_CAPITAL,
      dailyLossLimitPct: deps.cfg.TF_DAILY_LOSS_LIMIT_PCT,
    });

    this.fnoConfig = {
      deskEnabled: true,
      symbols: [...new Set(deps.cfg.TF_FNO_UNDERLYINGS.map((s) => s.toUpperCase()))],
      instrument: deps.cfg.TF_FNO_INSTRUMENT,
      minDte: deps.cfg.TF_FNO_MIN_DTE,
      targetDelta: deps.cfg.TF_FNO_TARGET_DELTA,
      maxSpreadPct: deps.cfg.TF_FNO_MAX_SPREAD_PCT,
      maxPremiumLossPct: deps.cfg.TF_FNO_MAX_PREMIUM_LOSS_PCT,
      minPremiumLossPct: 10,
      maxIv: deps.cfg.TF_FNO_MAX_IV,
      maxThetaPctPerDay: 12,
      vetoBiasScore: 50,
      maxLots: deps.cfg.TF_FNO_MAX_LOTS,
      timeStopMin: deps.cfg.TF_FNO_TIME_STOP_MIN,
      autoUniverse: true,
      autoUniverseSize: 6,
      wideUniverse: true,
      chainRefreshSec: deps.cfg.TF_FNO_CHAIN_REFRESH_SEC,
      trail: false,
      optionTrailStartR: 1.2,
      optionTrailGapR: 0.8,
      paperMaxLots: 10,
    };

    this.paperBroker = new PaperBroker(this.clock);
    this.trader = new Trader({
      clock: this.clock,
      broker: this.paperBroker,
      brokerId: 'PAPER',
      machine: deps.machine,
      // Never tighter than risk sizing allows (uncapped in PAPER; real-money limits on UPSTOX even if disarmed).
      perTradeLossPaise: (b) => (b ?? this.trader.activeBroker) === 'PAPER'
        ? UNBOUNDED_PAISE
        : pctOf(this.liveCapitalPaise(deps.accountCapitalPaise()), Math.max(deps.cfg.limits.perTradeLossPct, this.sizing.riskPct)),
      stallEnabled: () => this.auto.stallExit,
      onClosed: (p) => deps.onPositionClosed(this.id, p),
      ...(deps.log ? { log: deps.log } : {}),
    });
  }

  /** Open positions on either broker. */
  openCount(): number {
    return this.trader.live('PAPER').length + this.trader.live('UPSTOX').length;
  }

  /** ON, DRAINING (OFF but still managing open positions), or OFF. */
  powerStatus(): 'ON' | 'DRAINING' | 'OFF' {
    if (this.power === 'ON') return 'ON';
    return this.openCount() > 0 ? 'DRAINING' : 'OFF';
  }

  /** Effective execution mode right now (handles session-end arm expiry automatically). */
  currentMode(): Mode {
    return effectiveMode(this.arm, this.clock);
  }

  isLive(): boolean {
    return this.currentMode() === 'LIVE';
  }

  ensureUpstoxBroker(): UpstoxBroker {
    if (!this.upstoxBroker) {
      this.upstoxBroker = new UpstoxBroker({
        client: this.client,
        clock: this.clock,
        segment: this.upstoxSegment,
        modeGate: () => this.currentMode(),
        onDryRun: (kind, payload) => this.onDryRunCb(this.id, this.currentMode(), kind, payload),
      });
      this.trader.register('UPSTOX', this.upstoxBroker);
    }
    return this.upstoxBroker;
  }

  /** Arm ONLY this engine for LIVE trading until session end; open PAPER positions remain managed on PaperBroker. */
  armLive(actor = 'user'): ArmState {
    this.trader.setBroker('UPSTOX', this.ensureUpstoxBroker());
    this.arm = armUntilSessionEnd(this.clock, actor);
    return this.arm;
  }

  /** Disarm ONLY this engine back to PAPER; open UPSTOX positions remain managed on UpstoxBroker. */
  disarmToPaper(): { mode: Mode; openLiveCount: number } {
    this.arm = { mode: 'PAPER', armedUntilMs: null, armedBy: null };
    this.trader.setBroker('PAPER', this.paperBroker);
    return { mode: this.currentMode(), openLiveCount: this.trader.live('UPSTOX').length };
  }

  /**
   * Reconcile session-end LIVE arm expiry: once `armedUntilMs` has passed,
   * automatically switch `activeBroker` back to PAPER so the engine is never
   * left dry-running against UPSTOX after 15:30 IST.
   */
  reconcileArmExpiry(): boolean {
    if (this.arm.mode === 'LIVE' && effectiveMode(this.arm, this.clock) !== 'LIVE') {
      this.disarmToPaper();
      return true;
    }
    return false;
  }

  rollAutoDay(): void {
    const today = istDateKey(this.clock.now());
    if (this.autoEntries.day !== today) {
      this.autoEntries = { day: today, orders: new Map() };
    }
  }

  /** Forget today's entry orders before the journal is read back. */
  resetEntries(): void {
    this.autoEntries = { day: istDateKey(this.clock.now()), orders: new Map() };
  }

  /** An entry order of today, sent now or read back from the journal. */
  noteEntry(p: EntryOrder): void {
    this.rollAutoDay();
    this.autoEntries.orders.set(p.id, p);
  }

  /**
   * Entries that use up the daily and session limits: filled, or still waiting to fill. An order that expired, was
   * cancelled or was refused gives its place back: on 30 Dec 2026 six orders that never filled and four trades reached
   * the limit of 10 at 12:05.
   */
  entryTally(broker: BrokerId = this.trader.activeBroker): EntryTally {
    this.rollAutoDay();
    const tally: EntryTally = { count: 0, bySession: { MORNING: 0, AFTERNOON: 0 } };
    for (const saved of this.autoEntries.orders.values()) {
      const p: EntryOrder = this.trader.positions.get(saved.id) ?? saved;
      if ((p.broker ?? 'PAPER') !== broker) continue;
      const { status } = entryOrderStatus(p);
      if (status !== 'FILLED' && status !== 'WAITING') continue;
      tally.count++;
      const session = entrySession(new Date(p.openedAt));
      if (session) tally.bySession[session]++;
    }
    return tally;
  }

  exitKey(broker: BrokerId, symbol: string): string {
    return `${broker}|${symbol}`;
  }

  recordExitTime(broker: BrokerId, symbol: string, atMs: number, loss = false): void {
    const k = this.exitKey(broker, symbol);
    const prev = this.lastExitAt.get(k);
    if (!prev || atMs >= prev.at) {
      this.lastExitAt.set(k, { at: atMs, loss });
    }
  }

  reentryWaitSec(symbol: string, broker: BrokerId = this.trader.activeBroker): number {
    const last = this.lastExitAt.get(this.exitKey(broker, symbol));
    if (!last) return 0;
    const minCooldown = last.loss
      ? Math.max(this.auto.reentryCooldownMin, this.auto.lossReentryCooldownMin)
      : this.auto.reentryCooldownMin;
    return Math.max(0, Math.ceil((last.at + minCooldown * 60_000 - this.clock.ms()) / 1000));
  }

  /** An entry on `symbol` closed today on this broker. */
  tradedToday(symbol: string, broker: BrokerId = this.trader.activeBroker): boolean {
    const last = this.lastExitAt.get(this.exitKey(broker, symbol));
    return last !== undefined && istDateKey(new Date(last.at)) === istDateKey(this.clock.now());
  }

  recordClosedTrade(broker: BrokerId, symbol: string, positionId: string, trade: ClosedTrade): void {
    const k = this.exitKey(broker, symbol);
    const day = istDateKey(new Date(trade.at));
    const kept = [...(this.closedTrades.get(k) ?? [])].filter(([, t]) => istDateKey(new Date(t.at)) === day);
    this.closedTrades.set(k, new Map([...kept, [positionId, trade]]));
  }

  /** Trades on `symbol` closed today on this broker, oldest first. */
  tradesToday(symbol: string, broker: BrokerId = this.trader.activeBroker): ClosedTrade[] {
    const today = istDateKey(this.clock.now());
    return [...(this.closedTrades.get(this.exitKey(broker, symbol))?.values() ?? [])]
      .filter((t) => istDateKey(new Date(t.at)) === today).sort((a, b) => a.at - b.at);
  }

  liveCapitalPaise(accountCapitalPaise: Paise | null): Paise {
    const cap = rupeesToPaise(this.limits.maxDeployed);
    if (accountCapitalPaise === null || accountCapitalPaise <= 0) return cap;
    return Math.min(accountCapitalPaise, cap) as Paise;
  }

  capitalPaise(accountCapitalPaise: Paise | null, broker: BrokerId = this.trader.activeBroker): Paise {
    return broker === 'PAPER'
      ? rupeesToPaise(this.auto.paperCapital)
      : this.liveCapitalPaise(accountCapitalPaise);
  }

  exposureRoomPaise(
    product: Product,
    accountCapitalPaise: Paise | null,
    broker: BrokerId = this.trader.activeBroker,
  ): Paise {
    if (broker === 'PAPER') return UNBOUNDED_PAISE;
    const deployed = this.trader.deployed('UPSTOX');
    const ceiling = rupeesToPaise(this.limits.maxDeployed) - deployed;
    const mult = product === 'I' ? this.auto.maxLeverage : 1;
    return Math.max(0, Math.min(ceiling, this.capitalPaise(accountCapitalPaise, 'UPSTOX') * mult - deployed)) as Paise;
  }

  /** The most one cash trade may use: an equal share of the intraday buying power (`equalShares`), PAPER and LIVE alike; null = no split. */
  equalSharePaise(product: Product, accountCapitalPaise: Paise | null, broker: BrokerId = this.trader.activeBroker): Paise | null {
    if (product !== 'I' || !(this.auto.equalShares > 0)) return null;
    const power = this.capitalPaise(accountCapitalPaise, broker) * this.auto.maxLeverage;
    const room = broker === 'PAPER' ? power : Math.min(power, rupeesToPaise(this.limits.maxDeployed));
    return Math.floor(room / this.auto.equalShares) as Paise;
  }

  /** LIVE spend / deployed limits in rupees: fixed, or derived from `capitalPaise` (see `autoFromCapital`). */
  effectiveLimits(capitalPaise: Paise | null): { maxSpendPerTrade: number; maxDeployed: number; auto: boolean } {
    if (!this.limits.autoFromCapital || capitalPaise === null || !(capitalPaise > 0)) {
      return { maxSpendPerTrade: this.limits.maxSpendPerTrade, maxDeployed: this.limits.maxDeployed, auto: false };
    }
    const capital = paiseToRupees(capitalPaise);
    const riskRs = (capital * this.sizing.riskPct) / 100;
    return {
      maxSpendPerTrade: Math.max(500, Math.round(riskRs * this.limits.autoSpendRiskMultiple)),
      maxDeployed: Math.max(1_000, Math.round((capital * this.limits.autoDeployedPct) / 100)),
      auto: true,
    };
  }

  limitsNow(broker: BrokerId = this.trader.activeBroker, capitalPaise: Paise | null = null): Limits {
    const eff = this.effectiveLimits(capitalPaise);
    const base: Limits = {
      ...DEFAULT_LIMITS,
      maxSpendPerTradePaise: rupeesToPaise(eff.maxSpendPerTrade),
      maxDeployedCapitalPaise: rupeesToPaise(eff.maxDeployed),
      dailyLossPct: this.limits.dailyLossLimitPct,
    };
    if (broker !== 'PAPER') {
      return {
        ...base,
        // A trade sized to risk riskPct may lose that much before its stop; a 1% breaker under a
        // 2% sizing froze every LIVE entry once one trade was halfway to its stop (MINDACORP, 15 Dec).
        perTradeLossPct: Math.max(base.perTradeLossPct, this.sizing.riskPct),
        maxConcurrentPositions: this.auto.maxOpenPositions,
        qualityOffWindow: this.auto.offWindowQuality,
        // Equity (owner, 1 Jan 2027): only real loss stops new trades. Trades after three losses in a row did no worse
        // over a year (+0.04R, 119, against -0.14R), and every order's own margin is checked before it is sent, so
        // the fourth equal share may use money the general 80% mark would hold back.
        ...(this.id === 'equity' ? { maxConsecutiveLosses: 1_000, maxMarginUtilisationPct: 95 } : {}),
      };
    }
    return {
      ...base,
      // Cap single-trade PAPER notional at maxLeverage × paperCapital (e.g. ₹6L on ₹2L × 3×) so tight stops never buy ₹11–14L notional.
      maxSpendPerTradePaise: rupeesToPaise(Math.round(this.auto.paperCapital * this.auto.maxLeverage)),
      maxDeployedCapitalPaise: UNBOUNDED_PAISE,
      maxConcurrentPositions: this.auto.paperMaxOpenPositions,
      maxConsecutiveLosses: 1_000,
      dailyLossPct: 100,
      perTradeLossPct: 100,
      maxOrdersPerDay: Math.max(base.maxOrdersPerDay, this.auto.paperMaxEntriesPerDay * 3),
      maxOrdersPerMinute: Math.max(base.maxOrdersPerMinute, 30),
      allowAnyMarketHour: true,
    };
  }

  marginUtilisationPct(inputs: SharedRiskInputs, broker: BrokerId = this.trader.activeBroker): number {
    if (broker === 'PAPER' || this.currentMode() !== 'LIVE') return 0;
    if (!inputs.accountCapitalPaise || inputs.accountCapitalPaise <= 0 || inputs.accountUsedPaise === null) return 0;
    return Math.round((inputs.accountUsedPaise / inputs.accountCapitalPaise) * 1000) / 10;
  }

  unrealisedTotal(ltpOf: (key: string) => number | null, broker: BrokerId = this.trader.activeBroker): Paise {
    return this.trader
      .live(broker)
      .reduce((s, p) => s + this.trader.unrealised(p, ltpOf(p.instrumentKey)), 0) as Paise;
  }

  snapshot(inputs: SharedRiskInputs, broker: BrokerId = this.trader.activeBroker): RiskSnapshot {
    const isPaper = broker === 'PAPER';
    const cap = this.capitalPaise(inputs.accountCapitalPaise, broker);
    const liveOpen = this.trader.live(broker);
    const unreal = this.unrealisedTotal(inputs.ltpOf, broker);
    // Equity LIVE: the daily loss limit counts what was really lost, charges included.
    const realised = (this.trader.realisedPnlFor(broker) - (this.id === 'equity' && !isPaper ? this.trader.chargesFor(broker) : 0)) as Paise;

    let worst = 0;
    for (const p of liveOpen) {
      worst = Math.min(worst, this.trader.unrealised(p, inputs.ltpOf(p.instrumentKey)));
    }

    return {
      startingCapitalPaise: cap,
      realisedPnlPaise: realised,
      unrealisedPnlPaise: unreal,
      openPositions: liveOpen.length,
      ordersToday: this.trader.ordersTodayFor(broker),
      consecutiveLosses: this.trader.consecutiveLossesFor(broker),
      rejectsLast5Min: this.trader.rejectsLast5MinFor(broker),
      orderTimestamps: this.trader.orderTimestampsFor(broker),
      lastTickMs: inputs.lastTickMs,
      marginUtilisationPct: this.marginUtilisationPct(inputs, broker),
      divergenceDetected: this.trader.hasOrphan(broker) || (!isPaper && inputs.brokerDivergence),
      manualHalt: this.manualHalt,
      marketClosed: inputs.marketClosed ?? null,
      worstOpenLossPaise: Math.abs(worst) as Paise,
    };
  }

  verdict(inputs: SharedRiskInputs, broker: BrokerId = this.trader.activeBroker): Verdict {
    return evaluate(this.snapshot(inputs, broker), this.limitsNow(broker), this.clock);
  }

  logAuto(entry: AutoLogEntry): void {
    this.autoLog.unshift(entry);
    if (this.autoLog.length > 50) this.autoLog.pop();
  }

  logAiReview(entry: AiReviewLogEntry): void {
    this.aiReviewLog.unshift(entry);
    if (this.aiReviewLog.length > 100) this.aiReviewLog.pop();
  }

  logClaude(entry: ClaudeLogEntry): void {
    this.claudeLog.unshift(entry);
    if (this.claudeLog.length > 200) this.claudeLog.pop();
  }

  recordRecentSignal(sig: SignalWithAi): void {
    this.recentSignals.unshift(sig);
    if (this.recentSignals.length > 50) this.recentSignals.pop();
    this.signalsCount += 1;
  }

  toPersisted(extra?: { watchlistExtra?: Array<{ instrumentKey: string; symbol: string; name: string }> }): PersistedEngineUnitSettings {
    const { enabled: _ignored, ...auto } = this.auto;
    return {
      auto,
      sizing: { ...this.sizing },
      limits: { ...this.limits },
      ...(this.id === 'equity' ? { strategyMode: this.strategyMode } : {}),
      ...(this.id === 'equity' && extra?.watchlistExtra ? { watchlistExtra: extra.watchlistExtra } : {}),
      ...(this.id === 'fno' ? { fnoConfig: { ...this.fnoConfig, symbols: [...this.fnoConfig.symbols] } } : {}),
      power: this.power,
    };
  }

  hydratePersisted(saved: Partial<PersistedEngineUnitSettings>): void {
    if (saved.auto) {
      const mergedSegments = this.id === 'fno'
        ? { intraday: false, swing: false, fno: true }
        : {
            intraday: saved.auto.segments?.intraday ?? this.auto.segments.intraday,
            swing: saved.auto.segments?.swing ?? this.auto.segments.swing,
            fno: false,
          };
      const parsed = AutoConfigSchema.safeParse({
        ...this.auto,
        ...saved.auto,
        enabled: this.auto.enabled, // Autonomy never auto-enables from DB across crash/restart unless TF_AUTO_ENABLED=true
        segments: mergedSegments,
      });
      if (parsed.success) this.auto = parsed.data;
    }

    if (saved.sizing) {
      const s = EngineSizingSchema.safeParse(saved.sizing);
      if (s.success) this.sizing = s.data;
    }

    if (saved.limits) {
      const l = EngineLimitsSchema.safeParse(saved.limits);
      if (l.success) this.limits = l.data;
    }

    if (saved.power === 'ON' || saved.power === 'OFF') this.power = saved.power;

    if (this.id === 'equity' && saved.strategyMode) {
      this.strategyMode = saved.strategyMode;
    }

    if (this.id === 'fno' && saved.fnoConfig) {
      const f = FnoEngineConfigSchema.safeParse({ ...this.fnoConfig, ...saved.fnoConfig });
      if (f.success) this.fnoConfig = f.data;
    }
  }

  /** Helper formatting capital metrics cleanly for API snapshots. */
  summaryPnl(ltpOf: (key: string) => number | null, broker: BrokerId = this.trader.activeBroker): {
    realised: number;
    unrealised: number;
    total: number;
  } {
    const realised = this.trader.realisedPnlFor(broker);
    const unrealised = this.unrealisedTotal(ltpOf, broker);
    return {
      realised: paiseToRupees(realised),
      unrealised: paiseToRupees(unrealised),
      total: paiseToRupees((realised + unrealised) as Paise),
    };
  }
}
