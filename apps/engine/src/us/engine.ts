import { z } from 'zod';
import { type Candle, type Clock, istDateKey } from '@tradeforger/core';
import {
  dailyTrendSide,
  evaluateHybridVotes,
  marketDirection,
  selectHybridBest,
  type HybridSetup,
  type StrategyVote,
} from '@tradeforger/strategy';
import { US_MAX_ORDER_USD, US_MIN_ORDER_USD, type UpstoxUsClient, type UsFunds } from '@tradeforger/upstox';
import type { UsMarketData } from './data.ts';
import { UsLiveBroker, UsPaperBroker, type UsBroker, type UsBrokerId } from './broker.ts';
import type { UsStore, UsStrategyStat } from './store.ts';
import type { HistoryLog, SetupRef } from '../history.ts';
import {
  NY_CLOSE_MIN,
  NY_OPEN_MIN,
  UsSessionCalendar,
  VirtualClock,
  entryBlock,
  nyDateKey,
  nyHHMM,
  nyParts,
  squareOffMs,
  toVirtualCandle,
  toVirtualDaily,
} from './session.ts';
import { DEFAULT_US_UNIVERSE, US_MARKET_SYMBOL, usInstrument, type UsInstrument } from './universe.ts';

// ─────────────────────────────────── config ───────────────────────────────────

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/**
 * Everything editable on the US engine. LIVE fields are the real-money rules;
 * `paper*` fields are the looser aggressive-PAPER ones that keep strategy
 * ranking learning (PAPER tags what LIVE would refuse instead of skipping it).
 */
export const UsConfigSchema = z.object({
  universe: z.array(z.string().regex(/^[A-Z][A-Z0-9.]{0,9}$/)).min(1).max(60).default([...DEFAULT_US_UNIVERSE]),
  sizingMode: z.enum(['RISK_BASED', 'FIXED_BUDGET']).default('RISK_BASED'),
  /** % of capital risked per LIVE trade (entry − stop). */
  riskPct: z.number().min(0.1).max(2).default(0.5),
  /** USD per trade in FIXED_BUDGET. */
  budgetUsd: z.number().min(5).max(US_MAX_ORDER_USD).default(200),
  maxPositionUsd: z.number().min(5).max(US_MAX_ORDER_USD).default(500),
  maxDeployedUsd: z.number().min(5).max(1_000_000).default(1_500),
  maxOpenPositions: z.number().int().min(1).max(20).default(3),
  maxEntriesPerDay: z.number().int().min(1).max(50).default(6),
  dailyLossLimitPct: z.number().min(0.25).max(10).default(2),
  minRewardRisk: z.number().min(1).max(10).default(1.7),
  minStopPct: z.number().min(0.1).max(5).default(0.4),
  minQuality: z.number().min(0).max(100).default(60),
  minPriceUsd: z.number().min(1).max(1_000).default(5),
  /** LIVE longs only while SPY's 15-min trend is up and SPY is above today's open. */
  marketFilter: z.boolean().default(true),
  /** LIVE longs refused when the stock's daily trend is down. */
  dailyTrendFilter: z.boolean().default(true),
  allowFractional: z.boolean().default(true),
  entryWindows: z.array(z.object({ from: hhmm, to: hhmm })).min(1).max(4)
    .default([{ from: '09:45', to: '11:30' }, { from: '13:30', to: '15:00' }]),
  squareOffEt: hhmm.default('15:45'),
  /** The entry is a LIMIT at LTP + this %, so a fast market never fills far above the plan. */
  entrySlippagePct: z.number().min(0.01).max(1).default(0.15),
  entryTimeoutSec: z.number().int().min(5).max(300).default(60),
  /** Exit a trade that has not reached +0.3R after this long; 0 = off. */
  timeStopMin: z.number().int().min(0).max(390).default(90),
  trail: z.boolean().default(true),
  trailStartR: z.number().min(0.25).max(5).default(1),
  trailGapR: z.number().min(0.1).max(3).default(0.6),
  reentryCooldownMin: z.number().int().min(0).max(390).default(30),
  /** LIVE position with no fresh price for this long is exited: there is no broker-side stop. */
  staleExitSec: z.number().int().min(15).max(600).default(60),
  barsRefreshSec: z.number().int().min(30).max(600).default(60),
  liveTopStrategies: z.number().int().min(1).max(40).default(10),
  liveMinTrades: z.number().int().min(1).max(100).default(3),
  rankWindowDays: z.number().int().min(5).max(365).default(60),
  paperShadowWhenLive: z.boolean().default(true),
  paperCapitalUsd: z.number().min(100).max(10_000_000).default(10_000),
  paperMaxPositionUsd: z.number().min(5).max(US_MAX_ORDER_USD).default(2_500),
  paperMaxOpenPositions: z.number().int().min(1).max(50).default(10),
  paperMaxEntriesPerDay: z.number().int().min(1).max(200).default(40),
  paperMinRewardRisk: z.number().min(0.5).max(10).default(1.2),
  paperMinStopPct: z.number().min(0.05).max(5).default(0.2),
  paperMinQuality: z.number().min(0).max(100).default(40),
  paperSlippagePct: z.number().min(0).max(1).default(0.02),
  /** Simulated spread + regulatory fees, % of notional per side. */
  paperCostPct: z.number().min(0).max(1).default(0.05),
  paperCommissionUsd: z.number().min(0).max(20).default(0),
});
export type UsConfig = z.infer<typeof UsConfigSchema>;

export const DEFAULT_US_CONFIG: UsConfig = UsConfigSchema.parse({});

// ─────────────────────────────────── types ───────────────────────────────────

export type UsPositionState = 'ENTRY_SENT' | 'OPEN' | 'EXIT_SENT' | 'CLOSED' | 'REJECTED' | 'CANCELLED' | 'ORPHANED';
const TERMINAL: ReadonlySet<UsPositionState> = new Set(['CLOSED', 'REJECTED', 'CANCELLED']);

export interface UsPosition {
  id: string;
  broker: UsBrokerId;
  instrumentKey: string;
  symbol: string;
  fractionable: boolean;
  strategyId: string;
  quality: number;
  rewardRisk: number;
  reasons: string[];
  agreeing: string[];
  /** Filters LIVE would have refused (PAPER only). */
  tags: string[];
  state: UsPositionState;
  /** Shares still held. */
  quantity: number;
  plannedQuantity: number;
  plannedEntry: number;
  entryPrice: number | null;
  initialStop: number;
  stop: number;
  target: number;
  openedAt: number;
  filledAt: number | null;
  closedAt: number | null;
  soldQuantity: number;
  soldValue: number;
  exitPrice: number | null;
  exitReason: string | null;
  entryOrderId: string | null;
  exitOrderIds: string[];
  /** USD, both legs. */
  charges: number;
  grossPnl: number;
  netPnl: number;
  rMultiple: number | null;
  high: number | null;
  low: number | null;
  maeR: number | null;
  mfeR: number | null;
  exitAttempts: number;
  lastError: string | null;
}

export interface UsDecision {
  readonly at: number;
  readonly broker: UsBrokerId;
  readonly symbol: string;
  readonly strategyId: string;
  readonly outcome: 'PLACED' | 'FILLED' | 'SKIPPED' | 'REJECTED' | 'EXIT' | 'ERROR';
  readonly detail: string;
}

export interface UsCandidate {
  readonly setup: HybridSetup;
  readonly instrument: UsInstrument;
  /** Hard refusals for this broker. */
  readonly blockers: string[];
  /** PAPER only: what LIVE would have refused. */
  readonly tags: string[];
}

export interface UsScreenContext {
  readonly broker: UsBrokerId;
  readonly cfg: UsConfig;
  /** SPY's direction, or undefined without SPY data. */
  readonly marketSide: 'BUY' | 'SELL' | null | undefined;
  readonly dailySide: 'BUY' | 'SELL' | null;
  /** Why LIVE may not enter now (entry windows), or null. */
  readonly liveWindowBlock: string | null;
  /** Why no entry at all is possible now, or null. */
  readonly sessionBlock: string | null;
  readonly liveAllowed: ReadonlySet<string>;
}

export type UsAccountApi = Pick<UpstoxUsClient, 'funds' | 'holdings' | 'timings' | 'placeOrder' | 'cancelOrder' | 'order' | 'orders' | 'estimate'>;

export interface UsEngineDeps {
  readonly clock: Clock;
  readonly data: UsMarketData;
  readonly store: UsStore;
  /** The permanent record of setups, decisions and trades. */
  readonly history?: HistoryLog;
  /** Upstox US API; null means PAPER only (LIVE arm refused). */
  readonly api: UsAccountApi | null;
  /** Replaces the live broker (tests). */
  readonly liveBroker?: UsBroker;
  readonly loadMaster?: () => Promise<Map<string, UsInstrument>>;
  /** Power at boot when nothing is persisted (TF_US_ENABLED). */
  readonly powerOnByDefault?: boolean;
  readonly log?: (msg: string) => void;
}

interface PersistedUs {
  power?: 'ON' | 'OFF';
  autoTrade?: boolean;
  cfg?: Partial<UsConfig>;
}

// ─────────────────────────────────── pure rules ───────────────────────────────────

const round2 = (n: number): number => Math.round(n * 100) / 100;
const round4 = (n: number): number => Math.round(n * 10_000) / 10_000;

/** The filters one setup meets or fails, for one broker. Pure. */
export function screenSetup(setup: HybridSetup, inst: UsInstrument, x: UsScreenContext): { blockers: string[]; tags: string[] } {
  const c = x.cfg;
  const blockers: string[] = [];
  const tags: string[] = [];
  const live = x.broker === 'UPSTOX';
  const stopPct = setup.entry > 0 ? ((setup.entry - setup.stopLoss) / setup.entry) * 100 : 0;

  // Structural: both brokers.
  if (setup.side !== 'BUY') blockers.push('long-only (Upstox US: no documented short selling)');
  if (setup.invalidReason) blockers.push(setup.invalidReason);
  if (!inst.tradable) blockers.push('not tradable on Upstox US');
  if (setup.entry < c.minPriceUsd) blockers.push(`price $${setup.entry.toFixed(2)} < $${c.minPriceUsd}`);
  if (x.sessionBlock) blockers.push(x.sessionBlock);

  // LIVE rule → PAPER floor + tag.
  const rule = (failLive: boolean, failPaper: boolean, tag: string, why: string): void => {
    if (live ? failLive : failPaper) blockers.push(why);
    else if (!live && failLive) tags.push(tag);
  };
  rule(stopPct < c.minStopPct, stopPct < c.paperMinStopPct, 'STOP_FLOOR',
    `stop ${stopPct.toFixed(2)}% < ${(live ? c.minStopPct : c.paperMinStopPct)}%`);
  rule(setup.rewardRisk < c.minRewardRisk, setup.rewardRisk < c.paperMinRewardRisk, 'LOW_RR',
    `R:R ${setup.rewardRisk.toFixed(2)} < ${(live ? c.minRewardRisk : c.paperMinRewardRisk)}`);
  rule(setup.quality < c.minQuality, setup.quality < c.paperMinQuality, 'LOW_QUALITY',
    `quality ${setup.quality} < ${(live ? c.minQuality : c.paperMinQuality)}`);

  // LIVE-only rules; PAPER takes the trade and tags it.
  const liveOnly = (fails: boolean, tag: string, why: string): void => {
    if (!fails) return;
    if (live) blockers.push(why);
    else tags.push(tag);
  };
  if (c.marketFilter) {
    liveOnly(x.marketSide !== 'BUY', 'MARKET', x.marketSide === undefined
      ? 'SPY data unavailable — market direction unknown'
      : `SPY ${x.marketSide === null ? 'has no clear direction' : 'is falling'} — no longs`);
  }
  if (c.dailyTrendFilter) liveOnly(x.dailySide === 'SELL', 'DAILY_TREND', 'daily trend is down');
  liveOnly(x.liveWindowBlock !== null, 'OFF_WINDOW', x.liveWindowBlock ?? '');
  liveOnly(!x.liveAllowed.has(setup.primaryStrategyId), 'UNRANKED',
    `${setup.primaryStrategyId} is not in the top ${c.liveTopStrategies} US PAPER strategies`);

  return { blockers, tags };
}

/** LIVE strategies: the top `n` by US PAPER expectancy with enough trades and a positive edge. */
export function liveStrategySet(stats: readonly UsStrategyStat[], n: number, minTrades: number): string[] {
  return stats
    .filter((s) => s.trades >= minTrades && s.expectancyR > 0)
    .sort((a, b) => b.expectancyR - a.expectancyR || b.trades - a.trades)
    .slice(0, n)
    .map((s) => s.strategyId);
}

export interface UsSizeInput {
  readonly entry: number;
  readonly stop: number;
  readonly fractionable: boolean;
  readonly cfg: UsConfig;
  readonly broker: UsBrokerId;
  /** USD the risk % applies to. */
  readonly capitalUsd: number;
  /** USD still spendable: deployed ceiling, cash, settled-cash rule. */
  readonly roomUsd: number;
}

/** Shares to buy, or why none. Pure. */
export function sizeUsTrade(x: UsSizeInput): { quantity: number; notional: number; riskUsd: number } | { reason: string } {
  const perShare = x.entry - x.stop;
  if (!(perShare > 0) || !(x.entry > 0)) return { reason: 'stop is not below entry' };
  const paper = x.broker === 'PAPER';
  const wanted = x.cfg.sizingMode === 'FIXED_BUDGET'
    ? x.cfg.budgetUsd / x.entry
    : ((x.capitalUsd * x.cfg.riskPct) / 100) / perShare;
  const capUsd = Math.min(paper ? x.cfg.paperMaxPositionUsd : x.cfg.maxPositionUsd, US_MAX_ORDER_USD, x.roomUsd);
  let qty = Math.min(wanted, capUsd / x.entry);
  const fractional = x.fractionable && x.cfg.allowFractional;
  qty = fractional ? Math.floor(qty * 1000) / 1000 : Math.floor(qty);
  if (!(qty > 0)) {
    return { reason: fractional ? `no room: $${capUsd.toFixed(2)} available` : `one share ($${x.entry.toFixed(2)}) exceeds the $${capUsd.toFixed(2)} available` };
  }
  const notional = round2(qty * x.entry);
  if (notional < US_MIN_ORDER_USD) return { reason: `order $${notional} below the $${US_MIN_ORDER_USD} minimum` };
  return { quantity: qty, notional, riskUsd: round2(qty * perShare) };
}

/** Keep regular-session bars (09:30–16:00 New York) only. */
export const regularSession = (bars: readonly Candle[]): Candle[] =>
  bars.filter((b) => {
    const m = nyParts(b.ts).minutes;
    return m >= NY_OPEN_MIN && m < NY_CLOSE_MIN;
  });

// ─────────────────────────────────── engine ───────────────────────────────────

let idSeq = 0;
const newPositionId = (now: number): string =>
  `us-${now.toString(36)}-${(++idSeq % 1296).toString(36).padStart(2, '0')}${Math.floor(Math.random() * 1296).toString(36).padStart(2, '0')}`;

const historyRef = (broker: UsBrokerId, symbol: string, strategyId: string): SetupRef => ({
  engine: 'us', ledger: broker === 'PAPER' ? 'PAPER' : 'LIVE', symbol, side: 'BUY', strategyId, style: 'INTRADAY',
});

/**
 * The US stocks engine: PAPER and LIVE auto-trading through Upstox `/v2/us`,
 * isolated from the Equity / F&O engines (own positions, tables, timers).
 *
 * Long-only and intraday. Upstox US has no stop orders, so every exit —
 * stop, target, trail, time, square-off — is sent by this engine from the
 * latest price. With power OFF it runs no timers and makes no calls.
 */
export class UsEngine {
  cfg: UsConfig = DEFAULT_US_CONFIG;
  power: 'ON' | 'OFF';
  autoTrade = false;
  arm: { live: boolean; until: number | null; by: string | null } = { live: false, until: null, by: null };
  halt: string | null = null;

  readonly positions = new Map<string, UsPosition>();
  readonly closed: UsPosition[] = [];
  readonly decisions: UsDecision[] = [];
  setups: Array<{ symbol: string; broker: UsBrokerId; setup: HybridSetup; blockers: string[]; tags: string[] }> = [];

  readonly calendar: UsSessionCalendar;
  readonly paperBroker: UsPaperBroker;
  readonly liveBroker: UsBroker | null;

  private readonly clock: Clock;
  private readonly vclock: VirtualClock;
  private readonly data: UsMarketData;
  private readonly store: UsStore;
  private readonly history: HistoryLog | null;
  /** The state each position was last written to the history in. */
  private readonly toldState = new Map<string, string>();
  private readonly api: UsAccountApi | null;
  private readonly loadMasterFn: (() => Promise<Map<string, UsInstrument>>) | null;
  private readonly log: (msg: string) => void;

  private readonly bars = new Map<string, Candle[]>();
  private readonly daily = new Map<string, Candle[]>();
  private readonly ltp = new Map<string, { price: number; at: number }>();
  private lastBarsAt = 0;
  private dailyKey = '';
  private master: Map<string, UsInstrument> | null = null;
  private masterTriedAt = 0;
  private masterDay = '';
  funds: (UsFunds & { at: number }) | null = null;
  fundsError: string | null = null;
  private ranking: { stats: UsStrategyStat[]; live: Set<string>; at: number } = { stats: [], live: new Set(), at: 0 };
  private day: { key: string; entries: Record<UsBrokerId, number>; realised: Record<UsBrokerId, number> } = {
    key: '', entries: { PAPER: 0, UPSTOX: 0 }, realised: { PAPER: 0, UPSTOX: 0 },
  };
  private readonly lastExit = new Map<string, number>();
  private readonly acting: Record<UsBrokerId, boolean> = { PAPER: false, UPSTOX: false };
  private readonly holdingMismatch = new Map<string, number>();
  outsideHoldings: Array<{ symbol: string; quantity: number }> = [];
  private timers: ReturnType<typeof setInterval>[] = [];
  private cycleRunning = false;
  private quotesRunning = false;
  lastCycleAt = 0;
  lastCycleMs = 0;
  dataCalls = 0;

  constructor(deps: UsEngineDeps) {
    this.clock = deps.clock;
    this.vclock = new VirtualClock(deps.clock);
    this.data = deps.data;
    this.store = deps.store;
    this.history = deps.history ?? null;
    this.api = deps.api;
    this.loadMasterFn = deps.loadMaster ?? null;
    this.log = deps.log ?? ((m) => console.log(m));
    this.power = deps.powerOnByDefault ? 'ON' : 'OFF';
    this.paperBroker = new UsPaperBroker(() => ({
      slippagePct: this.cfg.paperSlippagePct, costPct: this.cfg.paperCostPct, commissionUsd: this.cfg.paperCommissionUsd,
    }));
    this.liveBroker = deps.liveBroker ?? (deps.api ? new UsLiveBroker({ api: deps.api, log: this.log }) : null);
    const api = deps.api;
    this.calendar = new UsSessionCalendar(deps.clock, api ? async (date) => {
      const r = await api.timings(date);
      if (!r.ok) return 'UNKNOWN';
      const t = r.value.find((x) => x.exchange === 'US_EQ') ?? r.value[0];
      return t ? { open: t.start_time, close: t.end_time } : null;
    } : null);
  }

  // ───────────── lifecycle / power ─────────────

  /** Restore settings and open positions, then start if powered on. */
  async init(): Promise<void> {
    try {
      const saved = await this.store.getSettings<PersistedUs>();
      if (saved) {
        if (saved.power) this.power = saved.power;
        if (typeof saved.autoTrade === 'boolean') this.autoTrade = saved.autoTrade;
        const parsed = UsConfigSchema.safeParse({ ...this.cfg, ...(saved.cfg ?? {}) });
        if (parsed.success) this.cfg = parsed.data;
      }
    } catch (e) {
      this.log(`[us] settings not loaded: ${e instanceof Error ? e.message : e}`);
    }
    try {
      for (const p of await this.store.loadOpen()) this.positions.set(p.id, p);
      if (this.positions.size > 0) this.log(`[us] recovered ${this.positions.size} open US position(s)`);
      await this.recoverPending();
    } catch (e) {
      this.log(`[us] open positions not loaded: ${e instanceof Error ? e.message : e}`);
    }
    if (this.power === 'ON' || this.openPositions().length > 0) this.start();
  }

  /**
   * Positions caught mid-order by a restart. PAPER ones are settled locally.
   * LIVE ones are looked up in the Upstox US order book by their tag; what
   * cannot be confirmed becomes ORPHANED and halts LIVE entries.
   */
  private async recoverPending(): Promise<void> {
    for (const p of this.openPositions()) {
      if (p.state !== 'ENTRY_SENT' && p.state !== 'EXIT_SENT') continue;
      if (p.broker === 'PAPER') {
        if (p.state === 'ENTRY_SENT') {
          p.state = 'CANCELLED';
          p.closedAt = this.clock.ms();
          this.positions.delete(p.id);
        } else {
          p.state = 'OPEN';
        }
        this.save(p);
        continue;
      }
      const tag = p.state === 'ENTRY_SENT' ? `${p.id}-E` : `${p.id}-X${p.exitAttempts}`;
      const book = this.api ? await this.api.orders(tag) : null;
      const order = book?.ok ? book.value[0] : undefined;
      const filled = order?.filled_quantity ?? 0;
      if (!book?.ok) {
        p.state = 'ORPHANED';
        p.lastError = `restart: order book unavailable for ${tag}`;
      } else if (p.state === 'ENTRY_SENT') {
        if (filled > 0) {
          p.state = 'OPEN';
          p.quantity = filled;
          p.entryPrice = order?.average_price ?? p.plannedEntry;
          p.entryOrderId = order?.order_id ?? null;
          p.filledAt = p.openedAt;
          p.high = p.entryPrice;
          p.low = p.entryPrice;
        } else {
          if (order && !['complete', 'cancelled', 'failed', 'expired', 'rejected'].includes(order.status)) {
            await this.api!.cancelOrder(order.order_id);
          }
          p.state = 'CANCELLED';
          p.closedAt = this.clock.ms();
          this.positions.delete(p.id);
        }
      } else {
        // EXIT_SENT: whatever filled is sold; the rest is still held.
        if (filled > 0) {
          const px = order?.average_price ?? p.entryPrice ?? p.plannedEntry;
          p.soldQuantity = round4(p.soldQuantity + filled);
          p.soldValue = round4(p.soldValue + filled * px);
          p.quantity = Math.max(0, round4(p.quantity - filled));
        }
        if (p.quantity <= 1e-6) {
          this.finish(p, 'RECOVERED');
          continue;
        }
        p.state = 'OPEN';
      }
      if (p.state === 'ORPHANED') this.halt = `US ${p.symbol}: order state unknown after restart — resolve it`;
      this.save(p);
    }
  }

  /** Manual resolution of an ORPHANED position after checking the Upstox app. */
  resolve(id: string, as: 'OPEN' | 'CLOSED', opts: { quantity?: number; price?: number } = {}): { ok: boolean; error?: string } {
    const p = this.positions.get(id);
    if (!p || p.state !== 'ORPHANED') return { ok: false, error: 'no ORPHANED US position with that id' };
    if (as === 'OPEN') {
      const qty = opts.quantity ?? (p.quantity > 0 ? p.quantity : p.plannedQuantity);
      if (!(qty > 0)) return { ok: false, error: 'quantity required' };
      p.quantity = qty;
      p.entryPrice ??= opts.price ?? p.plannedEntry;
      p.filledAt ??= p.openedAt;
      p.state = 'OPEN';
      p.exitAttempts = 0;
      this.save(p);
    } else {
      const px = opts.price ?? this.priceOf(p.symbol)?.price ?? p.entryPrice ?? p.plannedEntry;
      if (p.entryPrice !== null && p.quantity > 0) {
        p.soldQuantity = round4(p.soldQuantity + p.quantity);
        p.soldValue = round4(p.soldValue + p.quantity * px);
      }
      p.quantity = 0;
      p.entryPrice ??= p.plannedEntry;
      this.finish(p, 'RESOLVED');
    }
    if (!this.openPositions().some((x) => x.state === 'ORPHANED')) this.halt = null;
    return { ok: true };
  }

  /** ON, DRAINING (OFF but still managing open positions), or OFF. */
  status(): 'ON' | 'DRAINING' | 'OFF' {
    if (this.power === 'ON') return 'ON';
    return this.openPositions().length > 0 ? 'DRAINING' : 'OFF';
  }

  get running(): boolean {
    return this.timers.length > 0;
  }

  start(): void {
    if (this.timers.length > 0) return;
    this.log('[us] engine timers started');
    const safe = (name: string, fn: () => Promise<void>) => () => void fn().catch((e) => this.log(`[us:${name}] ${e instanceof Error ? e.stack ?? e.message : e}`));
    this.timers.push(
      setInterval(safe('tick', () => this.tick()), 2_000),
      setInterval(safe('quotes', () => this.refreshHeldQuotes()), 5_000),
      setInterval(safe('cycle', () => this.cycle()), 30_000),
      setInterval(safe('account', () => this.accountTick()), 30_000),
    );
    void safe('cycle', () => this.cycle())();
  }

  stop(): void {
    for (const t of this.timers) clearInterval(t);
    if (this.timers.length > 0) this.log('[us] engine timers stopped — no US data or API calls until powered on');
    this.timers = [];
  }

  async setPower(on: boolean, opts: { flatten?: boolean } = {}): Promise<{ status: string; open: number }> {
    if (on) {
      this.power = 'ON';
      this.start();
    } else {
      this.power = 'OFF';
      this.autoTrade = false;
      this.disarm();
      if (opts.flatten) await this.exitAll('POWER_OFF');
      if (this.openPositions().length === 0) this.stop();
    }
    await this.persist();
    return { status: this.status(), open: this.openPositions().length };
  }

  async persist(): Promise<void> {
    await this.store.setSettings({ power: this.power, autoTrade: this.autoTrade, cfg: this.cfg } satisfies PersistedUs)
      .catch((e) => this.log(`[us] settings not persisted: ${e instanceof Error ? e.message : e}`));
  }

  async updateConfig(patch: Record<string, unknown>): Promise<{ ok: true; cfg: UsConfig } | { ok: false; error: string }> {
    const universe = Array.isArray(patch['universe'])
      ? [...new Set((patch['universe'] as unknown[]).map((s) => String(s).trim().toUpperCase()).filter(Boolean))]
      : undefined;
    const parsed = UsConfigSchema.safeParse({ ...this.cfg, ...patch, ...(universe ? { universe } : {}) });
    if (!parsed.success) return { ok: false, error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
    const universeChanged = parsed.data.universe.join(',') !== this.cfg.universe.join(',');
    this.cfg = parsed.data;
    if (universeChanged) {
      this.lastBarsAt = 0;
      this.dailyKey = '';
    }
    await this.persist();
    return { ok: true, cfg: this.cfg };
  }

  async setAutoTrade(on: boolean): Promise<void> {
    if (on && this.power !== 'ON') throw new Error('power the US engine ON first');
    this.autoTrade = on;
    await this.persist();
  }

  // ───────────── mode ─────────────

  isLive(): boolean {
    return this.arm.live && this.arm.until !== null && this.clock.ms() < this.arm.until;
  }

  mode(): 'PAPER' | 'LIVE' {
    return this.isLive() ? 'LIVE' : 'PAPER';
  }

  activeBroker(): UsBrokerId {
    return this.isLive() ? 'UPSTOX' : 'PAPER';
  }

  /** Arm LIVE until today's US close. Checks the Upstox US account answers first. */
  async armLive(by = 'user'): Promise<{ ok: true; until: number } | { ok: false; error: string }> {
    if (this.power !== 'ON') return { ok: false, error: 'power the US engine ON first' };
    if (!this.api || !this.liveBroker) return { ok: false, error: 'Upstox US API not configured' };
    if (this.halt) return { ok: false, error: `halted: ${this.halt} — reset first` };
    await this.calendar.refresh();
    const s = this.calendar.today();
    if (s.closeMs === null || this.clock.ms() >= s.closeMs) return { ok: false, error: 'no US session left today — arm on the next trading day' };
    const f = await this.api.funds();
    if (!f.ok) {
      const why = f.error.code === 'UDAPI1316' ? 'US investing is not activated on this Upstox account' : f.error.message;
      return { ok: false, error: `preflight failed: ${why}` };
    }
    this.funds = { ...f.value, at: this.clock.ms() };
    const until = s.closeMs + 5 * 60_000;
    this.arm = { live: true, until, by };
    await this.store.audit('ARM', 'LIVE', { until, by, cash: f.value.cash, availableToTrade: f.value.available_to_trade });
    this.log(`[us] LIVE armed by ${by} until ${new Date(until).toISOString()}`);
    return { ok: true, until };
  }

  disarm(): void {
    if (this.arm.live) void this.store.audit('DISARM', 'PAPER', { openLive: this.openPositions('UPSTOX').length });
    this.arm = { live: false, until: null, by: null };
  }

  resetHalt(): void {
    this.halt = null;
  }

  // ───────────── positions ─────────────

  openPositions(broker?: UsBrokerId): UsPosition[] {
    return [...this.positions.values()].filter((p) => !TERMINAL.has(p.state) && (!broker || p.broker === broker));
  }

  private deployed(broker: UsBrokerId): number {
    return this.openPositions(broker).reduce((s, p) => s + (p.entryPrice ?? p.plannedEntry) * (p.state === 'ENTRY_SENT' ? p.plannedQuantity : p.quantity), 0);
  }

  priceOf(symbol: string): { price: number; at: number } | null {
    return this.ltp.get(symbol) ?? null;
  }

  private unrealised(p: UsPosition): number {
    const px = this.priceOf(p.symbol)?.price;
    if (px === undefined || p.entryPrice === null) return 0;
    return (px - p.entryPrice) * p.quantity;
  }

  private rollDay(): void {
    const key = nyDateKey(this.clock.ms());
    if (this.day.key !== key) this.day = { key, entries: { PAPER: 0, UPSTOX: 0 }, realised: { PAPER: 0, UPSTOX: 0 } };
  }

  private record(d: Omit<UsDecision, 'at'>): void {
    this.decisions.unshift({ at: this.clock.ms(), ...d });
    if (this.decisions.length > 80) this.decisions.pop();
  }

  private save(p: UsPosition): void {
    void this.store.savePosition(p).catch((e) => this.log(`[us] position ${p.id} not saved: ${e instanceof Error ? e.message : e}`));
    if (this.toldState.get(p.id) === p.state) return;
    this.toldState.set(p.id, p.state);
    this.history?.trade({
      ...historyRef(p.broker, p.symbol, p.strategyId), positionId: p.id, signalId: p.id, instrumentKey: p.instrumentKey, state: p.state,
      entry: p.entryPrice ?? p.plannedEntry, stop: p.stop, target: p.target, quantity: p.plannedQuantity, filled: p.state === 'ENTRY_SENT' ? 0 : p.quantity,
      data: {
        currency: 'USD', tags: [...p.tags],
        ...(p.lastError ? { error: p.lastError } : {}),
        ...(p.exitReason ? { exitReason: p.exitReason, exit: p.exitPrice, pnl: p.netPnl, r: p.rMultiple, charges: p.charges } : {}),
      },
    });
    if (TERMINAL.has(p.state)) this.toldState.delete(p.id);
  }

  // ───────────── data ─────────────

  private symbols(): string[] {
    return [...new Set([...this.cfg.universe, US_MARKET_SYMBOL, ...this.openPositions().map((p) => p.symbol)])];
  }

  private async refreshData(): Promise<void> {
    const now = this.clock.ms();
    const today = nyDateKey(now);
    if (this.loadMasterFn && this.masterDay !== today && now - this.masterTriedAt > 60 * 60_000) {
      this.masterTriedAt = now;
      try {
        this.master = await this.loadMasterFn();
        this.masterDay = today;
      } catch (e) {
        this.log(`[us] instrument master not loaded: ${e instanceof Error ? e.message : e}`);
      }
    }
    if (this.dailyKey !== today) {
      this.dataCalls++;
      const d = await this.data.daily(this.symbols());
      for (const [s, c] of d) this.daily.set(s, c);
      if (d.size > 0) this.dailyKey = today;
    }
    if (now - this.lastBarsAt >= this.cfg.barsRefreshSec * 1000) {
      this.dataCalls++;
      const b = await this.data.bars5m(this.symbols(), 5);
      for (const [s, c] of b) {
        const reg = regularSession(c);
        this.bars.set(s, reg);
        const last = reg[reg.length - 1];
        // The in-progress bar's close is the latest trade: a free LTP for every symbol.
        if (last) {
          const prev = this.ltp.get(s);
          if (!prev || prev.at < now - 1_000) this.ltp.set(s, { price: last.close, at: now });
        }
      }
      if (b.size > 0) this.lastBarsAt = now;
    }
  }

  /** Fresh prices for held symbols — the software stops run on these. */
  async refreshHeldQuotes(): Promise<void> {
    if (this.quotesRunning) return;
    const held = [...new Set(this.openPositions().map((p) => p.symbol))];
    if (held.length === 0 || !this.calendar.isOpen()) return;
    this.quotesRunning = true;
    try {
      this.dataCalls++;
      const q = await this.data.quotes(held);
      const now = this.clock.ms();
      for (const [s, v] of q) this.ltp.set(s, { price: v.price, at: Math.min(now, Math.max(v.at, now - 15_000)) });
    } finally {
      this.quotesRunning = false;
    }
  }

  /** Set a price directly (tests, manual marks). */
  setPrice(symbol: string, price: number, at = this.clock.ms()): void {
    this.ltp.set(symbol, { price, at });
  }

  setBars(symbol: string, intraday: Candle[], daily?: Candle[]): void {
    this.bars.set(symbol, intraday);
    if (daily) this.daily.set(symbol, daily);
  }

  private closedBars(symbol: string): Candle[] {
    const now = this.clock.ms();
    return (this.bars.get(symbol) ?? []).filter((b) => b.ts + 5 * 60_000 <= now);
  }

  // ───────────── ranking / account ─────────────

  async refreshRanking(force = false): Promise<void> {
    if (!force && this.clock.ms() - this.ranking.at < 5 * 60_000) return;
    try {
      const stats = await this.store.strategyStats('PAPER', this.cfg.rankWindowDays);
      this.ranking = { stats, live: new Set(liveStrategySet(stats, this.cfg.liveTopStrategies, this.cfg.liveMinTrades)), at: this.clock.ms() };
    } catch (e) {
      this.log(`[us] ranking not refreshed: ${e instanceof Error ? e.message : e}`);
    }
  }

  async refreshFunds(): Promise<UsFunds | null> {
    if (!this.api) return null;
    const f = await this.api.funds();
    if (f.ok) {
      this.funds = { ...f.value, at: this.clock.ms() };
      this.fundsError = null;
      return f.value;
    }
    this.fundsError = f.error.message;
    return null;
  }

  /** Funds every 30 s while LIVE matters; holdings reconcile for LIVE positions. */
  async accountTick(): Promise<void> {
    const liveOpen = this.openPositions('UPSTOX').length > 0;
    if (!this.api || (!this.isLive() && !liveOpen)) return;
    await this.refreshFunds();
    if (liveOpen) await this.reconcile();
  }

  /**
   * Broker truth for LIVE positions. A tracked position the account no longer
   * holds (sold in the app) is closed as EXTERNAL after two checks in a row;
   * a smaller holding shrinks the position. Holdings we did not open are
   * reported, never touched — they may be long-term investments.
   */
  async reconcile(): Promise<void> {
    if (!this.api) return;
    const h = await this.api.holdings();
    if (!h.ok) return;
    const held = new Map<string, number>();
    for (const x of h.value) if (x.transaction_type === 'long') held.set(x.instrument_key, (held.get(x.instrument_key) ?? 0) + x.quantity);
    const now = this.clock.ms();
    const ours = new Map<string, number>();
    for (const p of this.openPositions('UPSTOX')) {
      if (p.state !== 'OPEN' || p.filledAt === null) continue;
      ours.set(p.instrumentKey, (ours.get(p.instrumentKey) ?? 0) + p.quantity);
      if (now - p.filledAt < 120_000) continue;
      const qty = held.get(p.instrumentKey) ?? 0;
      if (qty + 1e-6 >= p.quantity) {
        this.holdingMismatch.delete(p.id);
        continue;
      }
      const n = (this.holdingMismatch.get(p.id) ?? 0) + 1;
      this.holdingMismatch.set(p.id, n);
      if (n < 2) continue;
      this.holdingMismatch.delete(p.id);
      void this.store.audit('DIVERGENCE', 'LIVE', { symbol: p.symbol, tracked: p.quantity, held: qty }, p.id);
      if (qty <= 1e-6) {
        const px = this.priceOf(p.symbol)?.price ?? p.entryPrice ?? p.plannedEntry;
        p.soldQuantity += p.quantity;
        p.soldValue += p.quantity * px;
        p.quantity = 0;
        this.finish(p, 'EXTERNAL');
      } else {
        p.quantity = qty;
        this.save(p);
      }
    }
    this.outsideHoldings = h.value
      .filter((x) => x.transaction_type === 'long' && x.quantity > (ours.get(x.instrument_key) ?? 0) + 1e-6)
      .map((x) => ({ symbol: x.trading_symbol, quantity: round4(x.quantity - (ours.get(x.instrument_key) ?? 0)) }));
  }

  // ───────────── the cycle ─────────────

  /** Every 30 s: refresh data in session, analyse, enter. No calls when OFF or the market is shut. */
  async cycle(): Promise<void> {
    if (this.cycleRunning) return;
    this.cycleRunning = true;
    const started = Date.now();
    try {
      if (this.arm.live && !this.isLive()) {
        this.log('[us] LIVE arm expired at the US close — back to PAPER');
        this.disarm();
      }
      if (this.power !== 'ON') {
        if (this.openPositions().length === 0) this.stop();
        return;
      }
      this.rollDay();
      await this.calendar.refresh();
      const s = this.calendar.today();
      const now = this.clock.ms();
      if (s.openMs === null || s.closeMs === null || now < s.openMs - 5 * 60_000 || now >= s.closeMs) {
        this.setups = [];
        return;
      }
      await Promise.all([this.refreshData(), this.refreshRanking()]);
      if (now < s.openMs) return;

      const brokers: UsBrokerId[] = this.isLive()
        ? (this.cfg.paperShadowWhenLive ? ['UPSTOX', 'PAPER'] : ['UPSTOX'])
        : ['PAPER'];
      const candidates = this.analyze(brokers);
      this.tellHistory(candidates, s);
      this.setups = candidates
        .filter((c) => c.broker === this.activeBroker())
        .sort((a, b) => b.c.setup.quality - a.c.setup.quality)
        .slice(0, 40)
        .map((c) => ({ symbol: c.c.instrument.symbol, broker: c.broker, setup: c.c.setup, blockers: c.c.blockers, tags: c.c.tags }));
      if (this.autoTrade && !this.halt) {
        for (const b of brokers) {
          await this.actOn(b, candidates.filter((c) => c.broker === b).map((c) => c.c));
        }
      }
      this.lastCycleAt = now;
    } finally {
      this.lastCycleMs = Date.now() - started;
      this.cycleRunning = false;
    }
  }

  /** Write the stocks, the setups and, after the square-off, what the untraded ones would have made. */
  private tellHistory(candidates: ReadonlyArray<{ broker: UsBrokerId; c: UsCandidate }>, s: ReturnType<UsSessionCalendar['today']>): void {
    if (!this.history) return;
    this.history.stocks('us', this.cfg.universe.map((symbol) => ({ symbol, data: () => ({ price: this.priceOf(symbol)?.price ?? null }) })));
    this.history.setups(candidates.map(({ broker, c }) => ({
      ...historyRef(broker, c.instrument.symbol, c.setup.primaryStrategyId), instrumentKey: c.instrument.instrumentKey, side: c.setup.side,
      entry: c.setup.entry, stop: c.setup.stopLoss, target: c.setup.target, rewardRisk: c.setup.rewardRisk, quality: c.setup.quality, blockers: c.blockers,
      context: () => ({ currency: 'USD', atr5m: c.setup.atr ?? null, agreeing: [...c.setup.agreeing], conflicting: [...c.setup.conflicting], reasons: c.setup.reasons.slice(0, 6), tags: [...c.tags] }),
    })));
    const symbolOf = new Map(this.cfg.universe.map((symbol) => [usInstrument(this.master, symbol).instrumentKey, symbol]));
    const end = squareOffMs(s, this.cfg);
    if (end !== null) this.history.grade('us', (key) => this.closedBars(symbolOf.get(key) ?? ''), end);
  }

  /** Strategy votes once per symbol, then each broker's best long setup and its filters. */
  analyze(brokers: readonly UsBrokerId[]): Array<{ broker: UsBrokerId; c: UsCandidate }> {
    const now = this.clock.ms();
    const s = this.calendar.today();
    const sessionBlock = entryBlock(now, s, this.cfg, true);
    const liveWindowBlock = entryBlock(now, s, this.cfg, false);
    const spy = this.closedBars(US_MARKET_SYMBOL).map(toVirtualCandle);
    const marketSide = spy.length > 0 ? marketDirection(spy, { requireAboveOpen: true }) : undefined;
    const vToday = istDateKey(this.vclock.now());
    const out: Array<{ broker: UsBrokerId; c: UsCandidate }> = [];

    for (const symbol of this.cfg.universe) {
      const intraday = this.closedBars(symbol).map(toVirtualCandle);
      if (intraday.length < 20) continue;
      const daily = (this.daily.get(symbol) ?? []).map(toVirtualDaily);
      const instrument = usInstrument(this.master, symbol);
      const ltp = this.priceOf(symbol)?.price ?? intraday[intraday.length - 1]!.close;
      const input = { instrumentKey: instrument.instrumentKey, symbol, intraday, daily, clock: this.vclock };
      let votes: StrategyVote[];
      try {
        votes = evaluateHybridVotes(input, { marketHoursEntry: true });
      } catch (e) {
        this.log(`[us] ${symbol} analysis failed: ${e instanceof Error ? e.message : e}`);
        continue;
      }
      const dailySide = dailyTrendSide(daily, vToday);
      for (const broker of brokers) {
        const best = selectHybridBest({ ...input, ltp }, votes, {
          canLead: (v) => v.side === 'BUY' && (broker === 'PAPER' || this.ranking.live.has(v.strategyId)),
        }).best.INTRADAY;
        if (!best) continue;
        const setup = { ...best, generatedAt: now };
        const { blockers, tags } = screenSetup(setup, instrument, {
          broker, cfg: this.cfg, marketSide, dailySide, liveWindowBlock, sessionBlock, liveAllowed: this.ranking.live,
        });
        out.push({ broker, c: { setup, instrument, blockers, tags } });
      }
    }
    return out;
  }

  private entryGate(broker: UsBrokerId): string | null {
    const paper = broker === 'PAPER';
    const open = this.openPositions(broker).length;
    if (open >= (paper ? this.cfg.paperMaxOpenPositions : this.cfg.maxOpenPositions)) return `${open} positions open (max)`;
    if (this.day.entries[broker] >= (paper ? this.cfg.paperMaxEntriesPerDay : this.cfg.maxEntriesPerDay)) return 'daily entry cap reached';
    if (!paper) {
      if (!this.liveBroker) return 'no live broker';
      const capital = this.liveCapital();
      const pnl = this.day.realised.UPSTOX + this.openPositions('UPSTOX').reduce((s, p) => s + this.unrealised(p), 0);
      if (capital > 0 && pnl <= -(capital * this.cfg.dailyLossLimitPct) / 100) return `daily loss limit (${this.cfg.dailyLossLimitPct}%) hit`;
      if (this.openPositions('UPSTOX').some((p) => p.state === 'ORPHANED')) return 'an ORPHANED LIVE position needs attention';
    }
    return null;
  }

  private liveCapital(): number {
    const f = this.funds;
    if (!f) return 0;
    return Math.min(this.cfg.maxDeployedUsd, f.available_to_trade + this.deployed('UPSTOX'));
  }

  private async actOn(broker: UsBrokerId, candidates: readonly UsCandidate[]): Promise<void> {
    if (this.acting[broker]) return;
    const gate = this.entryGate(broker);
    if (gate) {
      for (const c of candidates) if (c.blockers.length === 0) this.history?.held(historyRef(broker, c.instrument.symbol, c.setup.primaryStrategyId), `Entries stopped: ${gate}`);
      return;
    }
    const now = this.clock.ms();
    const rankR = new Map(this.ranking.stats.map((r) => [r.strategyId, r.expectancyR]));
    const ranked = candidates
      .filter((c) => c.blockers.length === 0)
      .filter((c) => !this.openPositions(broker).some((p) => p.symbol === c.instrument.symbol))
      .filter((c) => (this.lastExit.get(`${broker}|${c.instrument.symbol}`) ?? 0) + this.cfg.reentryCooldownMin * 60_000 <= now)
      .sort((a, b) => (b.setup.quality + 10 * (rankR.get(b.setup.primaryStrategyId) ?? 0))
        - (a.setup.quality + 10 * (rankR.get(a.setup.primaryStrategyId) ?? 0)));
    const pick = ranked[0];
    if (!pick) return;
    this.acting[broker] = true;
    try {
      await this.enter(pick, broker);
    } finally {
      this.acting[broker] = false;
    }
  }

  /** Size and place one entry. Public for tests and manual entries. */
  async enter(c: UsCandidate, broker: UsBrokerId): Promise<UsPosition | null> {
    const paper = broker === 'PAPER';
    const { setup, instrument } = c;
    const sym = instrument.symbol;
    const ltp = this.priceOf(sym)?.price ?? setup.entry;
    const ref = historyRef(broker, sym, setup.primaryStrategyId);
    let room: number;
    let capital: number;
    if (paper) {
      capital = this.cfg.paperCapitalUsd;
      room = Math.max(0, this.cfg.paperCapitalUsd - this.deployed('PAPER'));
    } else {
      // Fresh funds before real money. Settled cash only: buying with unsettled
      // sale proceeds and selling the same day is a good-faith violation.
      const f = await this.refreshFunds();
      if (!f) {
        this.record({ broker, symbol: sym, strategyId: setup.primaryStrategyId, outcome: 'SKIPPED', detail: `funds unavailable: ${this.fundsError ?? 'no API'}` });
        this.history?.step(ref, 'REFUSED', `Funds unavailable: ${this.fundsError ?? 'no API'}`);
        return null;
      }
      capital = this.liveCapital();
      room = Math.max(0, Math.min(this.cfg.maxDeployedUsd - this.deployed('UPSTOX'), f.cash, f.available_to_trade));
    }
    const size = sizeUsTrade({ entry: ltp, stop: setup.stopLoss, fractionable: instrument.fractionable, cfg: this.cfg, broker, capitalUsd: capital, roomUsd: room });
    if ('reason' in size) {
      this.record({ broker, symbol: sym, strategyId: setup.primaryStrategyId, outcome: 'SKIPPED', detail: size.reason });
      this.history?.step(ref, 'REFUSED', size.reason);
      return null;
    }

    const now = this.clock.ms();
    const p: UsPosition = {
      id: newPositionId(now),
      broker,
      instrumentKey: instrument.instrumentKey,
      symbol: sym,
      fractionable: instrument.fractionable,
      strategyId: setup.primaryStrategyId,
      quality: setup.quality,
      rewardRisk: setup.rewardRisk,
      reasons: setup.reasons.slice(0, 6),
      agreeing: [...setup.agreeing],
      tags: [...c.tags],
      state: 'ENTRY_SENT',
      quantity: 0,
      plannedQuantity: size.quantity,
      plannedEntry: round4(ltp),
      entryPrice: null,
      initialStop: setup.stopLoss,
      stop: setup.stopLoss,
      target: setup.target,
      openedAt: now,
      filledAt: null,
      closedAt: null,
      soldQuantity: 0,
      soldValue: 0,
      exitPrice: null,
      exitReason: null,
      entryOrderId: null,
      exitOrderIds: [],
      charges: 0,
      grossPnl: 0,
      netPnl: 0,
      rMultiple: null,
      high: null,
      low: null,
      maeR: null,
      mfeR: null,
      exitAttempts: 0,
      lastError: null,
    };
    this.positions.set(p.id, p);
    this.history?.expect(p.id, ref);
    this.day.entries[broker]++;
    this.save(p);
    const mode = paper ? 'PAPER' : 'LIVE';
    void this.store.audit('ORDER_REQUEST', mode, {
      side: 'BUY', symbol: sym, quantity: size.quantity, ltp, stop: setup.stopLoss, target: setup.target,
      strategy: setup.primaryStrategyId, quality: setup.quality, riskUsd: size.riskUsd, tags: c.tags,
    }, p.id);
    this.record({ broker, symbol: sym, strategyId: p.strategyId, outcome: 'PLACED', detail: `BUY ${size.quantity} @ ~$${ltp.toFixed(2)} SL $${p.stop.toFixed(2)} TG $${p.target.toFixed(2)}${c.tags.length ? ` [${c.tags.join(',')}]` : ''}` });

    const b = paper ? this.paperBroker : this.liveBroker!;
    const r = await b.buy({
      tag: `${p.id}-E`, instrumentKey: p.instrumentKey, quantity: size.quantity, ltp,
      maxSlipPct: this.cfg.entrySlippagePct, timeoutMs: this.cfg.entryTimeoutSec * 1000,
    });
    if (!r.ok) {
      p.lastError = r.reason;
      p.closedAt = this.clock.ms();
      if (r.unknown) {
        p.state = 'ORPHANED';
        this.halt = `US entry ${sym} outcome unknown — check the Upstox US order book`;
      } else {
        p.state = 'REJECTED';
        this.day.entries[broker]--;
      }
      this.save(p);
      void this.store.audit('ORDER_REJECT', mode, { symbol: sym, reason: r.reason, unknown: Boolean(r.unknown) }, p.id);
      this.record({ broker, symbol: sym, strategyId: p.strategyId, outcome: 'REJECTED', detail: r.reason });
      return p;
    }
    p.state = 'OPEN';
    p.quantity = r.fill.quantity;
    p.entryPrice = r.fill.avgPrice;
    p.entryOrderId = r.fill.orderId;
    p.charges = round4(p.charges + r.fill.charges);
    p.filledAt = this.clock.ms();
    p.high = r.fill.avgPrice;
    p.low = r.fill.avgPrice;
    this.save(p);
    void this.store.audit('ORDER_FILL', mode, { side: 'BUY', symbol: sym, quantity: r.fill.quantity, price: r.fill.avgPrice, orderId: r.fill.orderId }, p.id);
    this.record({ broker, symbol: sym, strategyId: p.strategyId, outcome: 'FILLED', detail: `bought ${r.fill.quantity} @ $${r.fill.avgPrice.toFixed(2)}` });
    return p;
  }

  // ───────────── exits (software-managed) ─────────────

  /** Every 2 s: stop, target, trail, time stop, stale price, square-off. */
  async tick(): Promise<void> {
    const now = this.clock.ms();
    if (this.power !== 'ON' && this.openPositions().length === 0) {
      this.stop();
      return;
    }
    const s = this.calendar.today();
    const sqOff = squareOffMs(s, this.cfg);
    const sessionOpen = this.calendar.isOpen(now);
    for (const p of this.openPositions()) {
      if (p.state !== 'OPEN' || p.entryPrice === null) continue;
      const q = this.priceOf(p.symbol);
      const risk = p.entryPrice - p.initialStop;

      // Carried from an earlier day (restart): flatten at the next chance.
      const carried = p.filledAt !== null && nyDateKey(p.filledAt) !== s.dateKey;
      if (!sessionOpen) {
        // A LIVE sell outside the session would sit as an after-market order. PAPER can mark it.
        if (carried && p.broker === 'PAPER' && q) void this.exit(p, 'EOD', q.price);
        continue;
      }
      if (!q) continue;
      const stale = now - q.at > this.cfg.staleExitSec * 1000;
      if (stale) {
        if (p.broker === 'UPSTOX') void this.exit(p, 'STALE_PRICE', q.price);
        continue;
      }
      const px = q.price;
      p.high = Math.max(p.high ?? px, px);
      p.low = Math.min(p.low ?? px, px);
      if (risk > 0) {
        p.mfeR = round4(((p.high ?? px) - p.entryPrice) / risk);
        p.maeR = round4(((p.low ?? px) - p.entryPrice) / risk);
      }
      if (carried || (sqOff !== null && now >= sqOff)) { void this.exit(p, 'EOD', px); continue; }
      if (px <= p.stop) { void this.exit(p, p.stop > p.initialStop ? 'TRAIL' : 'STOP', px); continue; }
      if (px >= p.target) { void this.exit(p, 'TARGET', px); continue; }
      if (risk > 0 && this.cfg.trail && px - p.entryPrice >= this.cfg.trailStartR * risk) {
        const trailed = Math.round((px - this.cfg.trailGapR * risk) * 100) / 100;
        if (trailed > p.stop) p.stop = trailed;
      }
      if (risk > 0 && this.cfg.timeStopMin > 0 && p.filledAt !== null
        && now - p.filledAt >= this.cfg.timeStopMin * 60_000 && (px - p.entryPrice) / risk < 0.3) {
        void this.exit(p, 'TIME', px);
      }
    }
  }

  /** Sell what is held. A partial fill leaves the rest OPEN for the next tick. */
  async exit(p: UsPosition, reason: string, price: number): Promise<void> {
    if (p.state !== 'OPEN' || p.quantity <= 0) return;
    p.state = 'EXIT_SENT';
    p.exitAttempts++;
    this.save(p);
    const b = p.broker === 'PAPER' ? this.paperBroker : this.liveBroker;
    if (!b) {
      p.state = 'ORPHANED';
      p.lastError = 'no live broker to exit with';
      this.halt = `US ${p.symbol}: no live broker`;
      this.save(p);
      return;
    }
    const r = await b.sell({ tag: `${p.id}-X${p.exitAttempts}`, instrumentKey: p.instrumentKey, quantity: p.quantity, ltp: price, timeoutMs: 30_000 });
    const mode = p.broker === 'PAPER' ? 'PAPER' : 'LIVE';
    if (!r.ok) {
      p.lastError = r.reason;
      if (r.unknown || p.exitAttempts >= 5) {
        p.state = 'ORPHANED';
        this.halt = `US exit ${p.symbol} failed ${p.exitAttempts}× — check the Upstox US app`;
      } else {
        p.state = 'OPEN';
      }
      this.save(p);
      void this.store.audit('ORDER_REJECT', mode, { side: 'SELL', symbol: p.symbol, reason: r.reason, attempt: p.exitAttempts }, p.id);
      this.record({ broker: p.broker, symbol: p.symbol, strategyId: p.strategyId, outcome: 'ERROR', detail: `exit (${reason}) failed: ${r.reason}` });
      return;
    }
    p.exitOrderIds.push(r.fill.orderId);
    p.soldQuantity = round4(p.soldQuantity + r.fill.quantity);
    p.soldValue = round4(p.soldValue + r.fill.quantity * r.fill.avgPrice);
    p.charges = round4(p.charges + r.fill.charges);
    p.quantity = Math.max(0, round4(p.quantity - r.fill.quantity));
    void this.store.audit('ORDER_FILL', mode, { side: 'SELL', symbol: p.symbol, quantity: r.fill.quantity, price: r.fill.avgPrice, reason }, p.id);
    if (p.quantity > 1e-6) {
      p.state = 'OPEN';
      this.save(p);
      return;
    }
    this.finish(p, reason);
  }

  private finish(p: UsPosition, reason: string): void {
    const entry = p.entryPrice ?? p.plannedEntry;
    p.state = 'CLOSED';
    p.closedAt = this.clock.ms();
    p.exitReason = reason;
    p.exitPrice = p.soldQuantity > 0 ? round4(p.soldValue / p.soldQuantity) : entry;
    p.grossPnl = round4(p.soldValue - entry * p.soldQuantity);
    p.netPnl = round4(p.grossPnl - p.charges);
    const riskUsd = (entry - p.initialStop) * p.soldQuantity;
    p.rMultiple = riskUsd > 0 ? round4(p.netPnl / riskUsd) : null;
    this.rollDay();
    this.day.realised[p.broker] = round4(this.day.realised[p.broker] + p.netPnl);
    this.lastExit.set(`${p.broker}|${p.symbol}`, p.closedAt);
    this.positions.delete(p.id);
    this.closed.unshift(p);
    if (this.closed.length > 50) this.closed.pop();
    this.save(p);
    const mode = p.broker === 'PAPER' ? 'PAPER' : 'LIVE';
    void this.store.recordTrade(p, mode).catch((e) => this.log(`[us] trade ${p.id} not recorded: ${e instanceof Error ? e.message : e}`));
    void this.store.audit('POSITION_CLOSED', mode, { symbol: p.symbol, reason, netPnl: p.netPnl, r: p.rMultiple }, p.id);
    this.record({ broker: p.broker, symbol: p.symbol, strategyId: p.strategyId, outcome: 'EXIT', detail: `${reason} @ $${p.exitPrice.toFixed(2)} net $${p.netPnl.toFixed(2)}${p.rMultiple !== null ? ` (${p.rMultiple.toFixed(2)}R)` : ''}` });
    if (this.power !== 'ON' && this.openPositions().length === 0) this.stop();
  }

  async exitPosition(id: string): Promise<{ ok: boolean; error?: string }> {
    const p = this.positions.get(id);
    if (!p || TERMINAL.has(p.state)) return { ok: false, error: 'no such open US position' };
    if (p.state !== 'OPEN') return { ok: false, error: `position is ${p.state}` };
    const q = this.priceOf(p.symbol);
    if (!q) return { ok: false, error: 'no price for this symbol yet' };
    if (p.broker === 'UPSTOX' && !this.calendar.isOpen()) return { ok: false, error: 'US market closed — a sell now would wait as an after-market order' };
    await this.exit(p, 'MANUAL', q.price);
    return { ok: true };
  }

  /** Exit every OPEN position (both brokers). */
  async exitAll(reason: string): Promise<number> {
    const open = this.openPositions().filter((p) => p.state === 'OPEN');
    await Promise.all(open.map((p) => {
      const q = this.priceOf(p.symbol);
      if (!q) return Promise.resolve();
      if (p.broker === 'UPSTOX' && !this.calendar.isOpen()) return Promise.resolve();
      return this.exit(p, reason, q.price);
    }));
    return open.length;
  }

  async kill(by = 'user'): Promise<{ exited: number }> {
    this.autoTrade = false;
    this.disarm();
    this.halt = `kill switch by ${by}`;
    const exited = await this.exitAll('KILL');
    await this.store.audit('KILL_SWITCH', 'LIVE', { by, exited });
    await this.persist();
    return { exited };
  }

  /** Today's P&L (realised + open) on the active broker, USD. */
  todayPnl(): number {
    const b = this.activeBroker();
    this.rollDay();
    return round2(this.day.realised[b] + this.openPositions(b).reduce((a, p) => a + this.unrealised(p), 0));
  }

  // ───────────── view ─────────────

  view(): Record<string, unknown> {
    const now = this.clock.ms();
    const s = this.calendar.today();
    const view = (p: UsPosition) => {
      const q = this.priceOf(p.symbol);
      return {
        ...p,
        ltp: q?.price ?? null,
        priceAgeSec: q ? Math.round((now - q.at) / 1000) : null,
        unrealised: round2(this.unrealised(p)),
      };
    };
    return {
      engine: 'us',
      power: this.power,
      status: this.status(),
      running: this.running,
      mode: this.mode(),
      armedUntil: this.arm.until,
      autoTrade: this.autoTrade,
      halt: this.halt,
      clock: { ny: nyHHMM(now), nyDate: nyDateKey(now), utc: new Date(now).toISOString() },
      session: {
        ...s,
        open: this.calendar.isOpen(now),
        squareOffMs: squareOffMs(s, this.cfg),
        liveEntryBlock: entryBlock(now, s, this.cfg, false),
      },
      data: {
        provider: this.data.name,
        error: this.data.lastError,
        barsAgeSec: this.lastBarsAt ? Math.round((now - this.lastBarsAt) / 1000) : null,
        symbols: this.bars.size,
        dailyFor: this.dailyKey || null,
        calls: this.dataCalls,
        lastCycleAt: this.lastCycleAt || null,
        lastCycleMs: this.lastCycleMs,
        instrumentMaster: this.master ? this.master.size : null,
      },
      funds: this.funds,
      fundsError: this.fundsError,
      today: { ...this.day },
      pnl: {
        paper: { realised: this.day.realised.PAPER, unrealised: round2(this.openPositions('PAPER').reduce((a, p) => a + this.unrealised(p), 0)) },
        live: { realised: this.day.realised.UPSTOX, unrealised: round2(this.openPositions('UPSTOX').reduce((a, p) => a + this.unrealised(p), 0)) },
      },
      positions: this.openPositions().map(view),
      closed: this.closed.slice(0, 30),
      outsideHoldings: this.outsideHoldings,
      setups: this.setups.map((x) => ({
        symbol: x.symbol,
        broker: x.broker,
        strategyId: x.setup.primaryStrategyId,
        quality: x.setup.quality,
        entry: x.setup.entry,
        stop: x.setup.stopLoss,
        target: x.setup.target,
        rewardRisk: x.setup.rewardRisk,
        agreeing: x.setup.agreeing,
        reasons: x.setup.reasons.slice(0, 3),
        blockers: x.blockers,
        tags: x.tags,
      })),
      decisions: this.decisions.slice(0, 50),
      ranking: {
        live: [...this.ranking.live],
        stats: [...this.ranking.stats].sort((a, b) => b.expectancyR - a.expectancyR),
        at: this.ranking.at || null,
      },
      config: this.cfg,
    };
  }
}
