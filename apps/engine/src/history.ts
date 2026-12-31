import type { Candle, Clock } from '@tradeforger/core';
import type { JsonObject } from '@tradeforger/db';
import { gradeRefused, refusedReason } from './refused.ts';

/**
 * The permanent history: every stock on a scan list, every setup found, every
 * step it went through and how it ended, for the three engines and both
 * ledgers in one shape (`setup_history`, `history_events`).
 *
 * It only listens. Every call returns at once and never throws; rows wait in
 * memory and are saved in batches, so a slow or missing database cannot delay
 * or stop a trade. No trading decision reads it.
 */

export type HistoryEngine = 'equity' | 'fno' | 'us';
export type HistoryLedger = 'PAPER' | 'LIVE';
export type HistoryStatus = 'BRIEF' | 'BLOCKED' | 'PASSED' | 'REFUSED' | 'ORDERED' | 'UNFILLED' | 'FAILED' | 'OPEN' | 'CLOSED';
export type HistoryKind =
  | 'STOCK_ADDED' | 'STOCK_REMOVED' | 'STOCK_LEFT_OUT' | 'SCAN_FAILED'
  | 'FOUND' | 'BLOCKED' | 'PASSED' | 'HELD'
  | 'AI' | 'CLAUDE' | 'CLAUDE_CHECK_2' | 'CLAUDE_PLAN' | 'REFUSED' | 'PLACED'
  | 'ORDER' | 'FILLED' | 'EXIT' | 'RESULT' | 'GRADED';

/** Which setup a step belongs to. */
export interface SetupRef {
  readonly engine: HistoryEngine;
  readonly ledger: HistoryLedger;
  readonly symbol: string;
  readonly side: 'BUY' | 'SELL';
  readonly strategyId: string;
  readonly style: string;
}

export interface SetupSeen extends SetupRef {
  readonly instrumentKey: string;
  readonly entry: number;
  readonly stop: number;
  readonly target: number;
  readonly rewardRisk: number | null;
  readonly quality: number | null;
  /** Everything that stops it now; empty when it may trade. */
  readonly blockers: readonly string[];
  /** The market around it, read only when a snapshot is taken. */
  readonly context: () => JsonObject;
}

export interface TradeSeen extends SetupRef {
  readonly positionId: string;
  readonly signalId?: string;
  readonly instrumentKey: string;
  readonly state: string;
  readonly entry: number;
  readonly stop: number;
  readonly target: number;
  readonly quantity: number;
  readonly filled: number;
  readonly data?: JsonObject;
}

export interface HistoryRow {
  key: string;
  day: string;
  engine: HistoryEngine;
  ledger: HistoryLedger;
  symbol: string;
  instrument_key: string;
  side: 'BUY' | 'SELL';
  strategy_id: string;
  style: string;
  first_seen: number;
  last_seen: number;
  seen_count: number;
  anchor_at: number | null;
  entry: number;
  stop: number;
  target: number;
  reward_risk: number | null;
  quality: number | null;
  context: JsonObject;
  rules: string[];
  blockers: string[];
  status: HistoryStatus;
  gate: string | null;
  reason: string | null;
  position_id: string | null;
  would_r: number | null;
  would_end: 'TARGET' | 'STOP' | 'EOD' | null;
}

export interface HistoryEvent {
  uid: string;
  at: number;
  day: string;
  engine: HistoryEngine;
  ledger: HistoryLedger | null;
  symbol: string;
  setup_key: string | null;
  position_id: string | null;
  kind: HistoryKind;
  text: string;
  data: JsonObject | null;
}

export interface HistoryStore {
  save(rows: readonly HistoryRow[], events: readonly HistoryEvent[]): Promise<void>;
  /** Setups seen since `sinceMs`, and older ones whose trade is still open. */
  load(sinceMs: number): Promise<HistoryRow[]>;
  /** Stocks on each engine's list, from its latest day. */
  lists(sinceMs: number): Promise<Array<{ engine: HistoryEngine; day: string; symbol: string }>>;
  /** Copy the results of closed trades into their rows; returns how many closed trades have none yet. */
  syncResults(): Promise<number>;
}

const DAY_MS = 86_400_000;
const FLUSH_MS = 5_000;
/** A row where only the time last seen moved is saved this often. */
const TOUCH_MS = 60_000;
/** The same change of rules is not written again within this time: a price on the edge would fill the log. */
const REPEAT_MS = 30 * 60_000;
/** Different rule combinations written per setup a day; the row itself always has the latest. */
const MAX_CHANGES = 20;
const MAX_WAITING_EVENTS = 20_000;
const BATCH = 1_000;

/** The signal has to hold a few seconds first; until then nothing has judged it. */
const SETTLING = /^stable \d+s < \d+s$/;
const NOT_TRADED: ReadonlySet<HistoryStatus> = new Set(['BLOCKED', 'PASSED', 'REFUSED', 'UNFILLED', 'FAILED']);
const RANK: Record<HistoryStatus, number> = { BRIEF: 0, BLOCKED: 1, PASSED: 2, REFUSED: 3, UNFILLED: 4, FAILED: 4, ORDERED: 5, OPEN: 5, CLOSED: 5 };

/** One name for a rule, whatever its numbers, stock or strategy say: "R:R 1.32 < 1.5" → "R:R # < #". */
export function ruleName(blocker: string, ref: Pick<SetupRef, 'symbol' | 'strategyId'>): string {
  return blocker.split(ref.strategyId).join('strategy').split(ref.symbol).join('stock')
    .replace(/[+\-−]?\d[\d,]*(\.\d+)?/g, '#').replace(/\s+/g, ' ').trim().slice(0, 160);
}

export const historyKey = (day: string, r: SetupRef): string => [day, r.engine, r.ledger, r.symbol, r.side, r.strategyId, r.style].join('|');

const STATE_TEXT: Readonly<Record<string, readonly [HistoryKind, HistoryStatus, string]>> = {
  AI_REVIEWED: ['ORDER', 'ORDERED', 'Order being prepared'],
  RISK_APPROVED: ['ORDER', 'ORDERED', 'Size and risk checked'],
  ENTRY_SENT: ['ORDER', 'ORDERED', 'Order sent'],
  ENTRY_ACKED: ['ORDER', 'ORDERED', 'Order accepted, waiting for its price'],
  ENTRY_FILLED: ['FILLED', 'OPEN', 'Filled'],
  BRACKET_ARMED: ['ORDER', 'OPEN', 'Stop and target set'],
  MANAGING: ['ORDER', 'OPEN', 'Trade open'],
  OPEN: ['FILLED', 'OPEN', 'Trade open'],
  EXIT_TRIGGERED: ['EXIT', 'OPEN', 'Closing the trade'],
  EXIT_SENT: ['EXIT', 'OPEN', 'Closing the trade'],
  EXIT_FILLED: ['EXIT', 'OPEN', 'Exit filled'],
  CLOSED: ['EXIT', 'CLOSED', 'Trade closed'],
  CANCELLED: ['ORDER', 'UNFILLED', 'Order cancelled, never filled'],
  REJECTED: ['ORDER', 'FAILED', 'Order not accepted'],
  ORPHANED: ['ORDER', 'OPEN', 'Trade needs a manual check: its stop is not confirmed'],
};

interface Live {
  readonly row: HistoryRow;
  /** The rules now against it, as last written, and when each combination was written. */
  sig: string | null;
  readonly sigAt: Map<string, number>;
  changes: number;
  readonly held: Set<string>;
  dirty: boolean;
  savedAt: number;
}

export class HistoryLog {
  private readonly clock: Clock;
  private readonly store: HistoryStore;
  private readonly dayOf: (engine: HistoryEngine) => string;
  private readonly warn: (msg: string) => void;
  private readonly live = new Map<string, Live>();
  private readonly bySignal = new Map<string, string>();
  private readonly byPosition = new Map<string, string>();
  private readonly lists = new Map<HistoryEngine, { day: string; symbols: Set<string> }>();
  private leftOutSeen = { day: '', keys: new Set<string>() };
  private events: HistoryEvent[] = [];
  private saving: Promise<void> | null = null;
  private resultsDue = true;
  private timer: ReturnType<typeof setInterval> | null = null;
  private failing = false;
  private dropped = 0;
  private seq = 0;
  private readonly boot: string;

  constructor(deps: { clock: Clock; store: HistoryStore; dayOf: (engine: HistoryEngine) => string; warn?: (msg: string) => void }) {
    this.clock = deps.clock;
    this.store = deps.store;
    this.dayOf = deps.dayOf;
    this.warn = deps.warn ?? ((m) => console.warn(m));
    this.boot = `${deps.clock.ms().toString(36)}${Math.floor(Math.random() * 46_656).toString(36)}`;
  }

  // ───────────── lifecycle ─────────────

  /** Continue today's rows after a restart. A failure only means a few steps are written twice. */
  async restore(): Promise<void> {
    try {
      const since = this.clock.ms() - DAY_MS;
      for (const row of await this.store.load(since)) {
        const l: Live = { row, sig: row.anchor_at === null ? null : this.signature(row, row.blockers), sigAt: new Map(), changes: 0, held: new Set(), dirty: false, savedAt: this.clock.ms() };
        this.live.set(row.key, l);
        if (row.position_id) this.byPosition.set(row.position_id, row.key);
      }
      for (const s of await this.store.lists(since)) {
        const list = this.lists.get(s.engine);
        if (list?.day === s.day) list.symbols.add(s.symbol);
        else if (!list || list.day < s.day) this.lists.set(s.engine, { day: s.day, symbols: new Set([s.symbol]) });
      }
    } catch (e) {
      this.warn(`[history] not restored: ${message(e)}`);
    }
  }

  start(): void {
    this.timer ??= setInterval(() => void this.flush(), FLUSH_MS);
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.saving;
    await this.flush(true);
  }

  /** Save what waits. What cannot be saved now stays for the next try. */
  flush(all = false): Promise<void> {
    this.saving ??= this.save(all).finally(() => { this.saving = null; });
    return this.saving;
  }

  private async save(all: boolean): Promise<void> {
    const now = this.clock.ms();
    const rows = [...this.live.values()].filter((l) => l.dirty && (all || l.savedAt === 0 || now - l.savedAt >= TOUCH_MS));
    const events = this.events.slice(0, all ? undefined : BATCH);
    try {
      if (rows.length > 0 || events.length > 0) {
        for (const l of rows) l.dirty = false;
        const known = new Set(events);
        try {
          await this.store.save(rows.map((l) => l.row), events);
        } catch (e) {
          for (const l of rows) l.dirty = true;
          throw e;
        }
        for (const l of rows) l.savedAt = now;
        this.events = this.events.filter((e) => !known.has(e));
      }
      if (this.resultsDue) {
        this.resultsDue = false;
        const missing = await this.store.syncResults().catch((e) => { this.resultsDue = true; throw e; });
        if (missing > 0) this.resultsDue = true;
      }
      if (this.failing || this.dropped > 0) this.warn(`[history] saving again${this.dropped > 0 ? `; ${this.dropped} oldest steps were lost` : ''}`);
      this.failing = false;
      this.dropped = 0;
    } catch (e) {
      if (!this.failing) this.warn(`[history] not saved, will retry: ${message(e)}`);
      this.failing = true;
    }
    this.forget(now);
  }

  /** Drop finished days from memory; the database keeps them. */
  private forget(now: number): void {
    for (const [key, l] of this.live) {
      if (l.dirty || now - l.row.last_seen < DAY_MS || l.row.status === 'OPEN' || l.row.status === 'ORDERED') continue;
      this.live.delete(key);
      if (l.row.position_id) this.byPosition.delete(l.row.position_id);
    }
    for (const [signal, key] of this.bySignal) if (!this.live.has(key)) this.bySignal.delete(signal);
  }

  // ───────────── what the engines report ─────────────

  /** The stocks an engine scans now: writes who came and who left since the last call. */
  stocks(engine: HistoryEngine, now: ReadonlyArray<{ symbol: string; data?: () => JsonObject }>): void {
    this.guard(() => {
      const day = this.dayOf(engine);
      const before = this.lists.get(engine);
      const known = before?.day === day ? before.symbols : new Set<string>();
      const next = new Set(now.map((s) => s.symbol));
      for (const s of now) if (!known.has(s.symbol)) this.push(engine, null, s.symbol, null, null, 'STOCK_ADDED', 'Came on the scan list', s.data?.() ?? null);
      for (const symbol of known) if (!next.has(symbol)) this.push(engine, null, symbol, null, null, 'STOCK_REMOVED', 'Left the scan list', null);
      this.lists.set(engine, { day, symbols: next });
    });
  }

  /** Big movers of the day the scan did not take, and why: each reason once per stock a day. */
  leftOut(engine: HistoryEngine, now: ReadonlyArray<{ symbol: string; reason: string; data?: JsonObject }>): void {
    this.guard(() => {
      const day = this.dayOf(engine);
      if (this.leftOutSeen.day !== day) this.leftOutSeen = { day, keys: new Set() };
      for (const s of now) {
        const key = `${engine}|${s.symbol}|${ruleName(s.reason, { symbol: s.symbol, strategyId: '-' })}`;
        if (this.leftOutSeen.keys.has(key)) continue;
        this.leftOutSeen.keys.add(key);
        this.push(engine, null, s.symbol, null, null, 'STOCK_LEFT_OUT', s.reason, s.data ?? null);
      }
    });
  }

  /** The search for stocks itself failed; the engine goes on with its last list. */
  scanFailed(engine: HistoryEngine, why: string): void {
    this.guard(() => this.push(engine, null, '*', null, null, 'SCAN_FAILED', why, null));
  }

  /** Every setup of one analysis pass, blocked or not. */
  setups(seen: readonly SetupSeen[]): void {
    for (const s of seen) this.guard(() => this.setup(s));
  }

  private setup(s: SetupSeen): void {
    const now = this.clock.ms();
    const key = historyKey(this.dayOf(s.engine), s);
    let l = this.live.get(key);
    if (!l) {
      l = this.open(key, s, now, s.context());
      this.push(s.engine, s.ledger, s.symbol, key, null, 'FOUND', `${s.strategyId} ${s.side}: entry ${s.entry}, stop ${s.stop}, target ${s.target}`,
        { entry: s.entry, stop: s.stop, target: s.target, rewardRisk: s.rewardRisk, quality: s.quality, context: l.row.context });
    } else {
      l.row.last_seen = now;
      l.row.seen_count++;
      l.dirty = true;
    }
    if (s.blockers.some((b) => SETTLING.test(b))) return;

    const passed = s.blockers.length === 0;
    if (l.row.anchor_at === null || (passed && RANK[l.row.status] < RANK.PASSED)) this.anchor(l, s, now);
    const sig = this.signature(l.row, s.blockers);
    l.row.blockers = [...s.blockers];
    if (sig === l.sig) return;
    l.sig = sig;
    if (RANK[l.row.status] <= RANK.PASSED) {
      if (passed) this.raise(l, 'PASSED', null, null);
      // It could have traded once; a later block explains why it did not, but does not undo that.
      else if (l.row.status === 'PASSED') this.raise(l, 'PASSED', 'LATER', s.blockers.join('; '));
      else this.raise(l, 'BLOCKED', 'RULES', s.blockers.join('; '));
    }
    if (now - (l.sigAt.get(sig) ?? -Infinity) < REPEAT_MS || (!passed && l.changes >= MAX_CHANGES)) return;
    l.changes++;
    l.sigAt.set(sig, now);
    l.savedAt = 0;
    this.push(s.engine, s.ledger, s.symbol, key, null, passed ? 'PASSED' : 'BLOCKED', passed ? 'Passed every rule' : s.blockers.join('; '),
      { price: s.entry, stop: s.stop, target: s.target, rewardRisk: s.rewardRisk, quality: s.quality, blockers: [...s.blockers], ...(passed ? { context: l.row.context } : {}) });
  }

  /** It may trade, but something outside the setup holds it back. Written once per reason. */
  held(ref: SetupRef, reason: string): void {
    this.guard(() => {
      const l = this.live.get(historyKey(this.dayOf(ref.engine), ref));
      if (!l || l.held.has(ruleName(reason, ref))) return;
      l.held.add(ruleName(reason, ref));
      if (l.row.status === 'PASSED') this.raise(l, 'PASSED', 'HELD', reason);
      this.push(ref.engine, ref.ledger, ref.symbol, l.row.key, null, 'HELD', reason, null);
    });
  }

  /** One step of a setup: the AI votes, Claude's answer, a refusal. */
  step(ref: SetupRef, kind: HistoryKind, text: string, data: JsonObject | null = null): void {
    this.guard(() => {
      const key = historyKey(this.dayOf(ref.engine), ref);
      const l = this.live.get(key);
      if (kind === 'REFUSED' && l && RANK[l.row.status] <= RANK.REFUSED) this.raise(l, 'REFUSED', refusedReason('REJECTED', text), text);
      this.push(ref.engine, ref.ledger, ref.symbol, key, null, kind, text, data);
    });
  }

  /** The order about to be sent for this setup carries this signal id. */
  expect(signalId: string, ref: SetupRef): void {
    this.guard(() => { this.bySignal.set(`${ref.ledger}|${signalId}`, historyKey(this.dayOf(ref.engine), ref)); });
  }

  /** Every change of a trade. One the engines did not find themselves (a manual entry) gets its own row. */
  trade(t: TradeSeen): void {
    this.guard(() => {
      const l = this.tradeRow(t);
      const [kind, status, text] = STATE_TEXT[t.state] ?? ['ORDER', l.row.status, t.state];
      if (l.row.status !== 'CLOSED') {
        l.row.status = status;
        l.row.gate = status === 'FAILED' || status === 'UNFILLED' ? 'ORDER' : null;
        l.row.reason = l.row.gate ? text : null;
      }
      l.row.last_seen = this.clock.ms();
      l.dirty = true;
      l.savedAt = 0;
      if (status === 'CLOSED') this.resultsDue = true;
      this.push(t.engine, t.ledger, t.symbol, l.row.key, t.positionId, kind, text,
        { state: t.state, entry: t.entry, stop: t.stop, target: t.target, quantity: t.quantity, filled: t.filled, ...(t.data ?? {}) });
    });
  }

  /** What a closed trade taught, once its result is stored. */
  result(t: Omit<TradeSeen, 'state'>, text: string, data: JsonObject): void {
    this.guard(() => {
      this.resultsDue = true;
      this.push(t.engine, t.ledger, t.symbol, this.tradeRow(t).row.key, t.positionId, 'RESULT', text, data);
    });
  }

  // ───────────── grading ─────────────

  private ungraded(engine: HistoryEngine): Live[] {
    const day = this.dayOf(engine);
    return [...this.live.values()].filter((l) => l.row.engine === engine && l.row.day === day && l.row.style === 'INTRADAY'
      && l.row.would_r === null && l.row.anchor_at !== null && NOT_TRADED.has(l.row.status));
  }

  /**
   * What each setup that was not traded would have made: its own levels against
   * the real 5-minute bars, stop first when a bar holds both, before charges.
   * Returns the stocks whose bars end too early to close the day.
   */
  grade(engine: HistoryEngine, barsOf: (instrumentKey: string) => readonly Candle[], squareOffMs: number): string[] {
    const short = new Set<string>();
    this.guard(() => {
      const now = this.clock.ms();
      const cache = new Map<string, readonly Candle[]>();
      for (const l of this.ungraded(engine)) {
        const r = l.row;
        if (r.anchor_at! >= squareOffMs) continue;
        let bars = cache.get(r.instrument_key);
        if (!bars) {
          const all = barsOf(r.instrument_key);
          bars = all.filter((b) => b.ts > squareOffMs - DAY_MS / 2);
          cache.set(r.instrument_key, bars);
        }
        const complete = (bars[bars.length - 1]?.ts ?? 0) >= squareOffMs - 20 * 60_000;
        const g = gradeRefused({ at: r.anchor_at!, side: r.side, entry: r.entry, stop: r.stop, target: r.target }, bars, squareOffMs,
          complete ? now : Math.min(now, squareOffMs - 1));
        if (!g) {
          if (now >= squareOffMs && !complete) short.add(r.instrument_key);
          continue;
        }
        r.would_r = g.outcomeR;
        r.would_end = g.outcome;
        l.dirty = true;
        l.savedAt = 0;
        const end = { TARGET: 'reached its target', STOP: 'hit its stop', EOD: 'was still open at the close' }[g.outcome];
        this.push(r.engine, r.ledger, r.symbol, r.key, null, 'GRADED', `Not traded. It ${end}: ${g.outcomeR >= 0 ? '+' : ''}${g.outcomeR}R before charges`, { wouldR: g.outcomeR, end: g.outcome });
      }
    });
    return [...short];
  }

  // ───────────── inside ─────────────

  private guard(fn: () => void): void {
    try {
      fn();
    } catch (e) {
      this.warn(`[history] step not written: ${message(e)}`);
    }
  }

  private signature(ref: { symbol: string; strategy_id: string }, blockers: readonly string[]): string {
    return blockers.map((b) => ruleName(b, { symbol: ref.symbol, strategyId: ref.strategy_id })).sort().join(' | ');
  }

  private open(key: string, s: Omit<SetupSeen, 'blockers' | 'context'>, now: number, context: JsonObject): Live {
    const l: Live = {
      row: {
        key, day: this.dayOf(s.engine), engine: s.engine, ledger: s.ledger, symbol: s.symbol, instrument_key: s.instrumentKey, side: s.side,
        strategy_id: s.strategyId, style: s.style, first_seen: now, last_seen: now, seen_count: 1, anchor_at: null,
        entry: s.entry, stop: s.stop, target: s.target, reward_risk: s.rewardRisk, quality: s.quality, context, rules: [], blockers: [],
        status: 'BRIEF', gate: null, reason: null, position_id: null, would_r: null, would_end: null,
      },
      sig: null, sigAt: new Map(), changes: 0, held: new Set(), dirty: true, savedAt: 0,
    };
    this.live.set(key, l);
    return l;
  }

  /** Take the levels the setup is judged on from here. */
  private anchor(l: Live, s: SetupSeen, now: number): void {
    Object.assign(l.row, {
      anchor_at: now, entry: s.entry, stop: s.stop, target: s.target, reward_risk: s.rewardRisk, quality: s.quality, context: s.context(),
      rules: [...new Set(s.blockers.map((b) => ruleName(b, s)))], would_r: null, would_end: null,
    });
  }

  private raise(l: Live, status: HistoryStatus, gate: string | null, reason: string | null): void {
    Object.assign(l.row, { status, gate, reason });
    l.dirty = true;
    l.savedAt = 0;
  }

  private tradeRow(t: Omit<TradeSeen, 'state'>): Live {
    const known = this.live.get(this.byPosition.get(t.positionId) ?? '');
    if (known) return known;
    const now = this.clock.ms();
    const from = this.live.get(this.bySignal.get(`${t.ledger}|${t.signalId}`) ?? '');
    let l: Live;
    if (from && from.row.position_id === null) l = from;
    else if (from) {
      // A second trade of the same setup on the same day.
      l = this.open(`${from.row.key}|${t.positionId}`, { ...t, side: from.row.side, instrumentKey: from.row.instrument_key, rewardRisk: from.row.reward_risk, quality: from.row.quality, entry: from.row.entry, stop: from.row.stop, target: from.row.target }, now, from.row.context);
      l.row.anchor_at = now;
    } else {
      l = this.open(`trade:${t.positionId}`, { ...t, rewardRisk: null, quality: null }, now, {});
      l.row.anchor_at = now;
    }
    l.row.position_id = t.positionId;
    l.row.would_r = null;
    l.row.would_end = null;
    this.byPosition.set(t.positionId, l.row.key);
    return l;
  }

  private push(engine: HistoryEngine, ledger: HistoryLedger | null, symbol: string, setupKey: string | null, positionId: string | null, kind: HistoryKind, text: string, data: JsonObject | null): void {
    if (this.events.length >= MAX_WAITING_EVENTS) {
      this.events.shift();
      this.dropped++;
    }
    this.events.push({
      uid: `${this.boot}-${(this.seq++).toString(36)}`, at: this.clock.ms(), day: this.dayOf(engine), engine, ledger, symbol,
      setup_key: setupKey, position_id: positionId, kind, text: text.slice(0, 1_000), data,
    });
  }
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
