/**
 * What the Home screen shows, cut down from the engine's full state (about 350 KB)
 * and analysis (about 400 KB) to a few KB. Pure, so it can be tested on saved data.
 */

export type Ledger = 'PAPER' | 'LIVE';
export type EngineId = 'equity' | 'fno';
export type Verdict = 'CONFIRM' | 'CAUTION' | 'REJECT';

export interface HomeLedger { total: number; open: number; afterCharges: number | null }

export interface HomeEngine {
  mode: Ledger;
  auto: boolean;
  power: 'ON' | 'DRAINING' | 'OFF';
  halted: boolean;
  ledgers: Record<Ledger, HomeLedger>;
}

export interface HomePosition {
  id: string;
  engine: EngineId;
  ledger: Ledger;
  symbol: string;
  side: 'BUY' | 'SELL';
  quantity: number;
  entry: number;
  /** The stop the trade began with. */
  stop: number;
  /** Where the stop has moved to, once the trail has started. */
  movingStop: number | null;
  /** The price at which the stop starts to follow. */
  trailStartsAt: number | null;
  target: number;
  /** 0 while there is no price yet. */
  ltp: number;
  pnl: number;
  /** The entry order is at the exchange but has not filled. */
  waiting: boolean;
  /** Engine and broker disagree: a person has to resolve it. */
  orphaned: boolean;
  /** The engine accepts an exit (or a cancel) only in these states. */
  canExit: boolean;
  since: number;
}

export type OrderStep = 'CHECKING' | 'SENT' | 'BLOCKED' | 'WAITING' | 'FILLED' | 'EXPIRED' | 'FAILED';

/** The stops on the line every good setup travels. */
export type Station = 'found' | 'rules' | 'claude' | 'order' | 'trade';

/** One trade idea from the moment it was found to its end: one ticket on the line. */
export interface Story {
  id: string;
  at: number;
  engine: EngineId;
  ledger: Ledger;
  symbol: string;
  side: 'BUY' | 'SELL';
  strategy: string;
  entry: number;
  stop: number;
  target: number;
  review: null | {
    verdict: Verdict | null;
    why: string;
    confidence: number;
    /** Claude set its own entry, stop and target. */
    replanned: boolean;
    seconds: number;
  };
  order: { step: OrderStep; note: string | null; quantity: number | null; price: number | null };
  trade: null | { open: boolean; price: number; pnl: number; reason: string | null; movingStop?: number };
  /** The rule that refused it, in plain words. `retry`: Claude was asked for a better price; otherwise only for its opinion. */
  rule: null | { why: string; retry: boolean };
  /** Where it left the line without a trade. */
  stoppedAt: 'rules' | 'claude' | 'order' | null;
  filledAt: number | null;
  closedAt: number | null;
}

/** A good setup on the board right now that has not become an order. */
export interface Candidate {
  id: string; symbol: string; side: 'BUY' | 'SELL'; quality: number; entry: number; stop: number; target: number;
  /** Null: every rule says yes, it is about to be checked. */
  why: string | null;
}

export interface HomeView {
  asOf: number;
  market: { open: boolean; label: string };
  /** Something stops new trades although the market is open; plain words. */
  blocked: string | null;
  /** The search for new stocks has fallen behind; plain words. */
  finder: string | null;
  login: { ok: boolean; url: string | null };
  watching: number;
  claudeChecks: number;
  engines: Record<EngineId, HomeEngine>;
  us: { on: boolean; open: number; pnlUsd: number } | null;
  positions: HomePosition[];
  stories: Story[];
  /** Good setups a rule refused, newer than the caller asked for; they never change, so each is sent once. */
  passed: Story[];
  candidates: Candidate[];
  day: string;
}

// ───────────────────────── what the engine sends (only the fields read here) ─────────────────────────

interface RawLedger { openCount: number; pnl: { total: number } }
interface RawPosition {
  id: string; symbol: string; side: 'BUY' | 'SELL'; state: string; quantity: number; filledQuantity: number;
  entry: number; avgEntry: number | null; stopLoss: number; target: number; plannedTarget?: number; trailingStop?: number; trailStartsAt?: number;
  ltp: number; pnlRupees: number; openedAt: number; filledAt?: number | null; closedAt?: number | null; exitPrice?: number | null; exitReason?: string | null;
  broker?: 'PAPER' | 'UPSTOX'; strategyId?: string | null; contract?: { tradingSymbol: string }; cancelNote?: string;
}
interface RawEngine {
  mode: string; autoTrading: boolean; manualHalt: boolean; powerStatus?: 'ON' | 'DRAINING' | 'OFF';
  pnl: { total: number }; liveLedger?: RawLedger; paperLedger?: RawLedger;
  breakers: { allowEntries: boolean; trips: Array<{ id: string; detail: string }> };
  positions: RawPosition[];
}
export interface RawState {
  watchlist?: unknown[];
  stockFinderTrouble?: string | null;
  auth?: { hasTradingToken: boolean; loginUrl: string };
  engines?: {
    equity?: RawEngine; fno?: RawEngine;
    us?: { status: string; openPositions: number; pnlTodayUsd: number };
  };
}
export interface RawClaudeEntry {
  at: number; mode: Ledger; symbol: string; strategyId: string; side: 'BUY' | 'SELL';
  entry: number; stop: number; target: number; verdict: Verdict | null;
  why: string; confidence: number; latencyMs: number;
  outcome: 'PLACED' | 'AI_BLOCKED' | 'REJECTED' | 'REVIEW' | null; detail: string | null;
  positionId?: string; order?: { status: 'WAITING' | 'FILLED' | 'EXPIRED' | 'FAILED'; reason: string | null };
  plan?: unknown;
}
export interface RawSetup {
  symbol: string; style: string; side: 'BUY' | 'SELL'; entry: number; stopLoss: number; target: number;
  quality: number; primaryStrategyId: string; eligible: boolean; blockers: string[];
}
export interface RawAnalysis { claudeLog?: RawClaudeEntry[]; setups?: RawSetup[]; auto?: { minQuality?: number }; strategies?: Array<{ id: string; name: string }> }
export interface RawTrade {
  positionId: string; mode: string; segment: 'EQ' | 'FO'; symbol: string; side: 'BUY' | 'SELL'; strategyId: string | null;
  quantity: number; entryTime: number | null; entryPrice: number | null; plannedEntry: number; stopLoss: number; target: number;
  exitTime: number | null; exitPrice: number | null; exitReason: string | null; charges: number; grossPnl: number; netPnl: number;
}

// ───────────────────────── helpers ─────────────────────────

const OPEN = new Set(['ENTRY_SENT', 'ENTRY_ACKED', 'ENTRY_FILLED', 'BRACKET_ARMED', 'MANAGING', 'EXIT_TRIGGERED', 'ORPHANED']);
const istDay = (ms: number): string => new Date(ms + 330 * 60_000).toISOString().slice(0, 10);
const istMinutes = (ms: number): number => Math.floor(((ms + 330 * 60_000) % 86_400_000) / 60_000);
const ledgerOf = (broker: string | undefined): Ledger => (broker === 'UPSTOX' ? 'LIVE' : 'PAPER');
const NSE_OPEN = 9 * 60 + 15;
const NSE_CLOSE = 15 * 60 + 30;

/** `SMC_STRUCTURE_15M` → `SMC Structure 15m`, for a strategy the engine did not name. */
export const prettyStrategy = (id: string | null | undefined): string => (id
  ? id.split('_').map((w) => (/^\d+M$/.test(w) ? w.toLowerCase() : w.length <= 3 ? w : w[0] + w.slice(1).toLowerCase())).join(' ')
  : 'Strategy');

const EXIT_WORDS: Record<string, string> = {
  STOPLOSS: 'Stop loss hit', TARGET: 'Target reached', TRAILING_STOP: 'The moving stop closed it', TIME_STOP: 'Time was up',
  EOD_SQUARE_OFF: 'Closed at the end of the day', MANUAL: 'You closed it', KILL_SWITCH: 'Closed by the stop button',
};
export const exitWords = (reason: string | null | undefined): string | null =>
  (reason ? EXIT_WORDS[reason] ?? prettyStrategy(reason) : null);

const TRIP_WORDS: Record<string, string> = {
  MANUAL_HALT: 'Stopped by you', DAILY_LOSS: 'Daily loss limit reached', PER_TRADE_LOSS: 'One trade lost too much',
  CONSECUTIVE_LOSSES: 'Too many losses in a row', MAX_POSITIONS: 'Maximum open trades reached', ORDERS_PER_DAY: 'Daily order limit reached',
  ORDERS_PER_MINUTE: 'Too many orders at once', REJECT_RATE: 'The broker refused several orders', FEED_STALE: 'Live prices are not arriving',
  DIVERGENCE: 'The broker shows something different', MARGIN: 'Not enough margin left', MAINTENANCE_WINDOW: 'Upstox maintenance until 05:30',
};

function marketOf(state: RawState, now: number): HomeView['market'] {
  const closed = state.engines?.equity?.breakers.trips.find((t) => t.id === 'MARKET_CLOSED');
  if (closed) return { open: false, label: closed.detail };
  const day = new Date(now + 330 * 60_000).getUTCDay();
  if (day === 0 || day === 6) return { open: false, label: 'NSE is closed at the weekend' };
  const mins = istMinutes(now);
  if (mins < NSE_OPEN) return { open: false, label: 'Market opens at 09:15' };
  if (mins >= NSE_CLOSE) return { open: false, label: 'Market closed for today' };
  return { open: true, label: 'Market open' };
}

function engineOf(raw: RawEngine | undefined, closed: readonly RawTrade[]): HomeEngine {
  const live = raw?.mode === 'LIVE';
  const ledger = (name: Ledger): HomeLedger => {
    const l = name === 'LIVE' ? raw?.liveLedger : raw?.paperLedger;
    const total = l?.pnl.total ?? (raw && live === (name === 'LIVE') ? raw.pnl.total : 0);
    const mine = closed.filter((t) => (t.mode === 'LIVE') === (name === 'LIVE'));
    return {
      total, open: l?.openCount ?? 0,
      afterCharges: mine.length > 0 ? Math.round((total - mine.reduce((a, t) => a + t.charges, 0)) * 100) / 100 : null,
    };
  };
  return {
    mode: live ? 'LIVE' : 'PAPER',
    auto: raw?.autoTrading ?? false,
    power: raw?.powerStatus ?? 'ON',
    halted: raw?.manualHalt ?? false,
    ledgers: { PAPER: ledger('PAPER'), LIVE: ledger('LIVE') },
  };
}

// ───────────────────────── stories ─────────────────────────

/** Entries logged without a position id (older rows): the first unclaimed trade of the same stock, side and account soon after. */
const LINK_MS = 45 * 60_000;

const MAX_STORIES = 60;
const MAX_CANDIDATES = 12;

function tradeOf(id: string | undefined, positions: ReadonlyMap<string, RawPosition>, trades: ReadonlyMap<string, RawTrade>): Story['trade'] {
  const t = id ? trades.get(id) : undefined;
  if (t && t.exitPrice !== null) return { open: false, price: t.exitPrice, pnl: t.netPnl, reason: exitWords(t.exitReason) };
  const p = id ? positions.get(id) : undefined;
  if (!p || p.filledQuantity <= 0) return null;
  const open = OPEN.has(p.state);
  return { open, price: open ? p.ltp : p.exitPrice ?? p.ltp, pnl: p.pnlRupees, reason: open ? null : exitWords(p.exitReason), ...(open && p.trailingStop !== undefined ? { movingStop: p.trailingStop } : {}) };
}

function storiesOf(state: RawState, analysis: RawAnalysis, closed: readonly RawTrade[], today: string): Story[] {
  const timesOf = (p: RawPosition | undefined, t: RawTrade | undefined) => ({
    filledAt: t?.entryTime ?? (p && p.filledQuantity > 0 ? p.filledAt ?? p.openedAt : null),
    closedAt: t?.exitTime ?? (p && !OPEN.has(p.state) ? p.closedAt ?? null : null),
  });
  const names = new Map((analysis.strategies ?? []).map((s) => [s.id, s.name]));
  const nameOf = (id: string | null | undefined) => ((id && names.get(id)) || prettyStrategy(id)).replace(/\s*\(.*\)$/, '');
  const raw = (['equity', 'fno'] as const).flatMap((engine) => (state.engines?.[engine]?.positions ?? []).map((p) => ({ engine, p })));
  const positions = new Map(raw.map(({ p }) => [p.id, p]));
  const trades = new Map(closed.map((t) => [t.positionId, t]));
  const told = new Set<string>();
  const out: Story[] = [];

  for (const e of analysis.claudeLog ?? []) {
    // A REVIEW is a setup a rule had already refused: told by `passedOf`.
    if (e.outcome === 'REVIEW' || istDay(e.at) !== today) continue;
    const id = e.positionId ?? (e.outcome === 'PLACED' ? closed.find((t) => !told.has(t.positionId) && t.symbol === e.symbol && t.side === e.side
      && t.mode === e.mode && t.entryTime !== null && t.entryTime >= e.at - 5_000 && t.entryTime - e.at < LINK_MS)?.positionId : undefined);
    if (id) told.add(id);
    const p = id ? positions.get(id) : undefined;
    const t = id ? trades.get(id) : undefined;
    const step: OrderStep = e.outcome === null ? 'CHECKING' : e.outcome !== 'PLACED' ? 'BLOCKED' : e.order?.status ?? (t ? 'FILLED' : 'SENT');
    out.push({
      id: `${e.at}-${e.mode}-${e.symbol}`, at: e.at, engine: 'equity', ledger: e.mode, symbol: e.symbol, side: e.side,
      strategy: nameOf(e.strategyId), entry: e.entry, stop: e.stop, target: e.target,
      review: {
        verdict: e.verdict, why: e.why, confidence: e.confidence, replanned: e.plan !== undefined, seconds: Math.round(e.latencyMs / 100) / 10,
      },
      order: {
        step,
        note: step === 'BLOCKED' ? blockedWords(e) : step === 'FAILED' || step === 'EXPIRED' ? e.order?.reason ?? null : null,
        quantity: t?.quantity ?? (p ? p.filledQuantity || p.quantity : null),
        price: t?.entryPrice ?? p?.avgEntry ?? null,
      },
      trade: tradeOf(id, positions, trades),
      rule: null,
      stoppedAt: step === 'BLOCKED' ? (e.outcome === 'REJECTED' ? 'order' : 'claude') : step === 'EXPIRED' || step === 'FAILED' ? 'order' : null,
      ...timesOf(p, t),
    });
  }

  // Trades Claude does not check (F&O), or whose check is no longer in the log.
  for (const { engine, p } of raw) {
    if (told.has(p.id) || istDay(p.openedAt) !== today) continue;
    told.add(p.id);
    const waiting = p.filledQuantity <= 0 && OPEN.has(p.state);
    out.push({
      id: p.id, at: p.openedAt, engine, ledger: ledgerOf(p.broker), symbol: p.contract?.tradingSymbol ?? p.symbol, side: p.side,
      strategy: nameOf(p.strategyId), entry: p.entry, stop: p.stopLoss, target: p.plannedTarget ?? p.target, review: null,
      order: {
        step: p.filledQuantity > 0 ? 'FILLED' : waiting ? 'WAITING' : p.state === 'REJECTED' ? 'FAILED' : 'EXPIRED', note: p.cancelNote ? 'The setup was gone before the price came' : null,
        quantity: p.filledQuantity || p.quantity, price: p.avgEntry,
      },
      trade: tradeOf(p.id, positions, trades),
      rule: null, stoppedAt: p.filledQuantity > 0 || waiting ? null : 'order', ...timesOf(p, trades.get(p.id)),
    });
  }
  for (const t of closed) {
    if (told.has(t.positionId) || t.entryTime === null || istDay(t.entryTime) !== today) continue;
    out.push({
      id: t.positionId, at: t.entryTime, engine: t.segment === 'FO' ? 'fno' : 'equity', ledger: t.mode === 'LIVE' ? 'LIVE' : 'PAPER',
      symbol: t.symbol, side: t.side, strategy: nameOf(t.strategyId), entry: t.plannedEntry, stop: t.stopLoss, target: t.target, review: null,
      order: { step: 'FILLED', note: null, quantity: t.quantity, price: t.entryPrice },
      trade: tradeOf(t.positionId, positions, trades),
      rule: null, stoppedAt: null, ...timesOf(undefined, t),
    });
  }
  return out.sort((a, b) => b.at - a.at).slice(0, MAX_STORIES);
}

/** The engine's rule text in plain words; with several, the one that says most. */
const RULE_WORDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/ is switched off/, 'This strategy is switched off'],
  [/too small a move for an option/, 'Too small a move for an option'],
  [/no money left/, 'No money left: it is in other trades and waiting orders'],
  [/bound by margin|BELOW_MIN_TICKET/, 'Too little free money for this order'],
  [/already traded today/, 'Already traded today'],
  [/range left/, 'The day\'s move is used up'],
  [/NIFTY has no/, 'NIFTY has no direction'],
  [/NIFTY is/, 'It goes against NIFTY'],
  [/against daily/, 'It goes against the daily trend'],
  [/chased/, 'The price had already run away'],
  [/R:R/, 'Too little profit for the risk'],
  [/\bstop\b/, 'The stop would be too close'],
  [/VWAP/, "On the wrong side of the day's average price"],
  [/no trend|ADX/, 'No clear trend'],
  [/volume|RVOL/i, 'Too little buying and selling'],
  [/cooldown|re-?entry/i, 'It was traded a short while ago'],
  [/sector/i, 'Enough trades in this sector already'],
  [/window|session|square-off|market/i, 'Not at this time of the day'],
];
export const ruleWords = (text: string): string => RULE_WORDS.find(([re]) => re.test(text))?.[1] ?? 'A rule refused it';

/** Good setups a rule refused, with what Claude thought of them. */
function passedOf(analysis: RawAnalysis, today: string, after: number): Story[] {
  const names = new Map((analysis.strategies ?? []).map((s) => [s.id, s.name]));
  return (analysis.claudeLog ?? []).filter((e) => e.outcome === 'REVIEW' && e.at > after && istDay(e.at) === today).map((e): Story => {
    const retry = !/^Review only/.test(e.detail ?? '');
    const why = ruleWords((e.detail ?? '').replace(/^.*?(refused it|Blocked by): /, ''));
    return {
      id: `${e.at}-${e.mode}-${e.symbol}`, at: e.at, engine: 'equity', ledger: e.mode, symbol: e.symbol, side: e.side,
      strategy: (names.get(e.strategyId) ?? prettyStrategy(e.strategyId)).replace(/\s*\(.*\)$/, ''), entry: e.entry, stop: e.stop, target: e.target,
      review: {
        verdict: e.verdict, why: e.why, confidence: e.confidence, replanned: false, seconds: Math.round(e.latencyMs / 100) / 10,
      },
      order: { step: 'BLOCKED', note: why, quantity: null, price: null }, trade: null,
      rule: { why, retry }, stoppedAt: retry ? 'claude' : 'rules', filledAt: null, closedAt: null,
    };
  });
}

/** What is on the board this moment, best first; one line per stock and side. */
function candidatesOf(analysis: RawAnalysis): Candidate[] {
  const best = new Map<string, RawSetup>();
  for (const s of analysis.setups ?? []) {
    if (s.style !== 'INTRADAY' || s.quality < (analysis.auto?.minQuality ?? 70)) continue;
    const key = `${s.symbol}-${s.side}`;
    const had = best.get(key);
    if (!had || Number(s.eligible) > Number(had.eligible) || (s.eligible === had.eligible && s.quality > had.quality)) best.set(key, s);
  }
  return [...best].sort(([, a], [, b]) => Number(b.eligible) - Number(a.eligible) || b.quality - a.quality).slice(0, MAX_CANDIDATES)
    .map(([key, s]) => ({
      id: `now-${key}`, symbol: s.symbol, side: s.side, quality: Math.round(s.quality), entry: s.entry, stop: s.stopLoss, target: s.target,
      why: s.eligible ? null : ruleWords(s.blockers.join('; ')),
    }));
}

/** Who stopped the entry, in plain words. */
function blockedWords(e: RawClaudeEntry): string {
  if (e.outcome === 'REJECTED') {
    if (/R:R/.test(e.detail ?? '')) return 'The price moved, so the profit was too small for the risk';
    if (/chased/.test(e.detail ?? '')) return 'The price had already run away';
    return 'A last safety check stopped it';
  }
  if (e.verdict === null) return 'Claude did not answer, so no trade';
  if (e.verdict === 'CONFIRM') return 'The other AI models voted no';
  return e.verdict === 'CAUTION' ? 'Claude was not sure, so no trade' : 'Claude said no';
}

// ───────────────────────── the view ─────────────────────────

export function buildHome(state: RawState, analysis: RawAnalysis, trades: readonly RawTrade[], now: number, passedAfter = 0): HomeView {
  const today = istDay(now);
  const closed = trades.filter((t) => t.exitTime !== null && istDay(t.exitTime) === today);
  const of = (id: EngineId) => engineOf(state.engines?.[id], closed.filter((t) => (t.segment === 'FO') === (id === 'fno')));
  const market = marketOf(state, now);
  const trip = state.engines?.equity?.breakers.trips.find((t) => t.id !== 'OUTSIDE_WINDOW' && t.id !== 'MARKET_CLOSED');
  const us = state.engines?.us;
  return {
    asOf: now,
    market,
    blocked: trip && (market.open || trip.id !== 'FEED_STALE') ? TRIP_WORDS[trip.id] ?? trip.detail : null,
    finder: state.stockFinderTrouble ?? null,
    login: { ok: state.auth?.hasTradingToken ?? false, url: state.auth?.loginUrl ?? null },
    watching: state.watchlist?.length ?? 0,
    claudeChecks: (analysis.claudeLog ?? []).filter((e) => istDay(e.at) === today).length,
    engines: { equity: of('equity'), fno: of('fno') },
    us: us && us.status !== 'OFF' ? { on: us.status === 'ON', open: us.openPositions, pnlUsd: us.pnlTodayUsd } : null,
    positions: (['equity', 'fno'] as const).flatMap((engine) => (state.engines?.[engine]?.positions ?? [])
      .filter((p) => OPEN.has(p.state))
      .map((p): HomePosition => ({
        id: p.id, engine, ledger: ledgerOf(p.broker), symbol: p.contract?.tradingSymbol ?? p.symbol, side: p.side,
        quantity: p.filledQuantity || p.quantity, entry: p.avgEntry ?? p.entry, stop: p.stopLoss,
        movingStop: p.trailingStop ?? null, trailStartsAt: p.trailStartsAt ?? null,
        target: p.plannedTarget ?? p.target, ltp: p.ltp, pnl: p.pnlRupees, waiting: p.filledQuantity <= 0,
        orphaned: p.state === 'ORPHANED', canExit: p.state === 'MANAGING' || p.state === 'ENTRY_ACKED', since: p.filledAt ?? p.openedAt,
      }))),
    stories: storiesOf(state, analysis, closed, today),
    passed: passedOf(analysis, today, passedAfter),
    candidates: market.open ? candidatesOf(analysis) : [],
    day: today,
  };
}
