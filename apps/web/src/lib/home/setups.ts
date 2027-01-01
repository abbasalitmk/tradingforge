import { plainRule, rulesInWords } from './history.ts';
import { prettyStrategy, type Ledger, type RawClaudeEntry, type RawState, type Verdict } from './view.ts';

/**
 * The Setups screen: what is on the board this moment, and every answer Claude gave
 * today. Cut down from the engine's analysis (about 400 KB). Pure, so it can be
 * tested on saved data.
 */

export type SetupStatus = 'READY' | 'ASKS_CLAUDE' | 'BLOCKED';

export interface LiveSetupView {
  id: string;
  engine: 'equity' | 'fno';
  symbol: string;
  side: 'BUY' | 'SELL';
  swing: boolean;
  strategy: string;
  quality: number;
  entry: number; stop: number; target: number; rewardRisk: number;
  status: SetupStatus;
  /** Every rule against it: plain words, and the engine's own text with the numbers. */
  rules: Array<{ name: string; detail: string }>;
  /** Why Claude has to say yes first. */
  confirm: string[];
  since: number;
  /** How busy the stock is against its usual day by now, in plain words; null: not known. */
  volume: string | null;
  /** Held now, in one account or both. */
  open: Ledger[];
  /** Claude's newest answer today on this stock, side and strategy. */
  claude: null | { id: string; verdict: Verdict | null; at: number };
}

/** `ledger` null: it was never meant for one account. */
export interface DecisionOutcome { ledger: Ledger | null; text: string; tone: 'up' | 'down' | 'wait' | 'flat' }

export interface ClaudeDecisionView {
  id: string;
  at: number;
  symbol: string;
  side: 'BUY' | 'SELL';
  strategy: string;
  verdict: Verdict | null;
  why: string;
  confidence: number;
  seconds: number;
  /** `entry`: checked before an order. `plan`: asked for better prices. `opinion`: a rule had already said no. */
  kind: 'entry' | 'plan' | 'opinion';
  entry: number; stop: number; target: number; rewardRisk: number;
  /** Claude's own word on each price; null when it was not asked for one. */
  grades: null | { entry: string | null; stop: string | null; target: string | null };
  /** The prices before Claude changed them. */
  was: null | { entry: number; stop: number; target: number; rewardRisk: number };
  waitMin: number | null;
  /** Its reasons, in plain words. */
  reasons: string[];
  /** What Claude was told about the market and the stock. */
  saw: Array<{ name: string; value: string }>;
  /** Why the setup needed a better price, or what had refused it. */
  problems: string[];
  /** The same question for Paper and Real is one line with two results. */
  outcomes: DecisionOutcome[];
}

export interface SetupsView {
  asOf: number;
  open: boolean;
  /** The NIFTY as the rules see it; null: not known. */
  nifty: 'up' | 'down' | 'flat' | null;
  live: LiveSetupView[];
  decisions: ClaudeDecisionView[];
  claude: { asked: number; limit: number; yes: number; unsure: number; no: number } | null;
}

interface RawLive {
  symbol: string; instrumentKey: string; style: string; side: 'BUY' | 'SELL'; entry: number; stopLoss: number; target: number; rewardRisk?: number;
  quality: number; primaryStrategyId: string; eligible: boolean; blockers: string[]; marketSide?: 'BUY' | 'SELL' | null;
  needsClaudeConfirm?: boolean; confirmFor?: string[]; stableSince?: number; generatedAt?: number; relVolume?: number | null;
}
type RawDecision = RawClaudeEntry & {
  second?: { verdict: 'CONFIRM' | 'CAUTION' | 'REJECT' | null; why: string };
  rewardRisk?: number; codes?: string[]; reused?: boolean; input?: string; tagged?: boolean;
  entryGrade?: string | null; stopGrade?: string | null; targetGrade?: string | null;
  plan?: { kind: 'NOW' | 'PULLBACK'; waitMin: number; problems: string[]; was: { entry: number; stop: number; target: number; rewardRisk: number } };
};
export interface RawSetups {
  setups?: RawLive[]; claudeLog?: RawDecision[]; strategies?: Array<{ id: string; name: string }>;
  claude?: { calls: number; maxCallsPerDay: number };
}

const istDay = (ms: number): string => new Date(ms + 330 * 60_000).toISOString().slice(0, 10);
const LIVE_STATES = new Set(['ENTRY_FILLED', 'BRACKET_ARMED', 'MANAGING', 'EXIT_TRIGGERED', 'ORPHANED']);

const CONFIRM_WORDS: Record<string, string> = {
  UNRANKED: 'its strategy is not in the top list', FLAT_NIFTY: 'the NIFTY has no direction', AGAINST_NIFTY: 'it goes against the NIFTY',
  SECOND_ENTRY: 'the stock was already traded once today', EARLY: 'it is before 09:25',
};
const CODE_WORDS: Record<string, string> = {
  LATE_CHASE: 'Entered too late', EXHAUSTED_MOVE: 'The move is used up', STOP_IN_NOISE: 'Stop too close', STOP_TOO_WIDE: 'Stop too far', STOP_WRONG_SIDE: 'Stop on the wrong side',
  TARGET_PAST_RESISTANCE: 'Target behind a price barrier', TARGET_TOO_CLOSE: 'Target too close', TARGET_UNREALISTIC: 'Target too far', POOR_RR: 'Too little profit for the risk',
  AGAINST_MARKET: 'Against the NIFTY', AGAINST_DAILY_TREND: 'Against the daily trend', AGAINST_HTF: 'Against the 15-minute trend', AGAINST_SECTOR: 'Against its sector',
  CHOPPY: 'Price goes up and down', THIN_VOLUME: 'Little trading', WEAK_TIME: 'Weak time of the day', WEAK_STRATEGY: 'Weak strategy record', JUMPY_STOCK: 'Jumpy stock', CLEAN_SETUP: 'Clean setup',
};
export const codeWords = (code: string): string => CODE_WORDS[code] ?? prettyStrategy(code);

const DIRECTION: Record<string, string> = { BUY: 'Up', SELL: 'Down', FLAT: 'No direction' };
/** The part of Claude's input a person can use; the price bars stay out. */
export function sawOf(input: string | undefined): ClaudeDecisionView['saw'] {
  let x: Record<string, unknown>;
  try { x = JSON.parse(input ?? '') as Record<string, unknown>; } catch { return []; }
  const out: ClaudeDecisionView['saw'] = [];
  const add = (name: string, value: string | null | undefined): void => { if (value) out.push({ name, value }); };
  const num = (k: string): number | null => (typeof x[k] === 'number' ? x[k] as number : null);
  add('NIFTY', DIRECTION[String(x['mkt'])]);
  add('15-minute trend', DIRECTION[String(x['htf'])]);
  add('Daily trend', DIRECTION[String(x['dt'])]);
  const rs = num('rs');
  add('Compared with the NIFTY today', rs === null ? null : `${rs > 0 ? '+' : rs < 0 ? '−' : ''}${Math.abs(rs).toFixed(1)}%`);
  add('Sector stocks going up', num('sec') === null ? null : `${num('sec')}%`);
  add('Quality score', num('q') === null ? null : String(num('q')));
  add('Stop distance', num('rk') === null ? null : `${num('rk')}%`);
  const first = x['pt'] as { d?: string; r?: number; ago?: number } | undefined;
  if (first && typeof first === 'object') add('First trade today', `${first.d === 'SELL' ? 'Sold' : 'Bought'}${typeof first.r === 'number' ? `, ${first.r < 0 ? '−' : '+'}${Math.abs(first.r).toFixed(1)}R` : ''}, closed ${first.ago ?? '?'} minutes before`);
  const rec = x['rec'];
  if (Array.isArray(rec) && typeof rec[0] === 'number' && typeof rec[1] === 'number') add('Strategy so far', `${rec[0]} trades, ${rec[1] < 0 ? '−' : '+'}${Math.abs(rec[1]).toFixed(2)}R each`);
  return out;
}

function outcomeOf(e: RawDecision): DecisionOutcome {
  const say = (text: string, tone: DecisionOutcome['tone']): DecisionOutcome => ({ ledger: e.mode, text, tone });
  if (e.outcome === null) return say('Checking now', 'wait');
  if (e.outcome === 'REVIEW') return { ledger: null, text: e.plan ? 'No better price found, no trade' : 'Only an opinion, no trade', tone: 'flat' };
  if (e.outcome === 'AI_BLOCKED') return say(e.verdict === null || e.second?.verdict === null ? 'No answer, no trade' : e.second && e.second.verdict !== 'CONFIRM' ? 'The second check stopped it' : e.verdict === 'CONFIRM' ? 'The other AI models said no' : 'Claude stopped it', 'down');
  if (e.outcome === 'REJECTED') return say(`Not traded: ${rulesInWords((e.detail ?? '').replace(/^(Plan dropped( by the rules)?: |post-(AI|Claude) )/, '').split('; ')).join('. ') || 'a last check stopped it'}`, 'down');
  switch (e.order?.status) {
    case 'FILLED': return say(e.side === 'BUY' ? 'Bought' : 'Sold', 'up');
    case 'WAITING': return say('Order waits for the price', 'wait');
    case 'EXPIRED': return say(e.order.reason ? 'Cancelled: the setup was gone before it filled' : 'The price never came', 'flat');
    case 'FAILED': return say(e.order.reason ?? 'The broker refused it', 'down');
    default: return say('Order sent', 'up');
  }
}

/** "Trading 2.3 times its usual volume": 1 is a normal day by this time. */
export function volumeWords(r: number | null | undefined): string | null {
  if (r == null || !(r >= 0)) return null;
  if (r < 0.7) return `Quiet today: ${Math.round(r * 100)}% of its usual volume by now`;
  return r < 1.5 ? 'About its usual volume today' : `Busy today: ${r.toFixed(1)} times its usual volume`;
}

/** One line per rule in plain words; the engine's texts behind it stay together. */
export function rulesOf(blockers: readonly string[]): LiveSetupView['rules'] {
  const by = new Map<string, string[]>();
  for (const b of blockers) { const n = plainRule(b); by.set(n, [...(by.get(n) ?? []), ...(n === b ? [] : [b])]); }
  return [...by].map(([name, texts]) => ({ name, detail: texts.join('; ') }));
}

const setupId = (x: { symbol: string; side: string }, strategyId: string): string => `${x.symbol}|${x.side}|${strategyId}`;
/** Paper and Real ask about the same setup seconds apart; the second gets the saved answer. */
const SAME_ANSWER_MS = 5 * 60_000;

function decisionsOf(log: readonly RawDecision[], nameOf: (id: string) => string, today: string): Array<ClaudeDecisionView & { setup: string }> {
  const out: Array<ClaudeDecisionView & { setup: string }> = [];
  for (const e of [...log].filter((x) => istDay(x.at) === today).sort((a, b) => a.at - b.at)) {
    const setup = setupId(e, e.strategyId);
    const kind = e.plan ? 'plan' as const : e.outcome === 'REVIEW' ? 'opinion' as const : 'entry' as const;
    const why = e.second ? `${e.why} Second check: ${e.second.verdict ?? 'no answer'}. ${e.second.why}` : e.why;
    const twin = out.findLast((d) => d.setup === setup && d.kind === kind && d.verdict === e.verdict && d.why === why
      && e.at - d.at < SAME_ANSWER_MS && !d.outcomes.some((o) => o.ledger === e.mode));
    if (twin) { twin.outcomes.push(outcomeOf(e)); continue; }
    out.push({
      id: `${e.at}-${e.mode}-${e.symbol}`, setup, at: e.at, symbol: e.symbol, side: e.side, strategy: nameOf(e.strategyId), verdict: e.verdict, why,
      confidence: e.confidence, seconds: e.reused ? 0 : Math.round(e.latencyMs / 100) / 10, kind,
      entry: e.entry, stop: e.stop, target: e.target, rewardRisk: e.rewardRisk ?? 0,
      grades: e.entryGrade || e.stopGrade || e.targetGrade ? { entry: e.entryGrade ?? null, stop: e.stopGrade ?? null, target: e.targetGrade ?? null } : null,
      was: e.plan && e.verdict === 'CONFIRM' ? e.plan.was : null,
      waitMin: e.plan?.kind === 'PULLBACK' && e.verdict === 'CONFIRM' ? e.plan.waitMin : null,
      reasons: (e.codes ?? []).map(codeWords), saw: sawOf(e.input),
      problems: e.plan ? rulesInWords(e.plan.problems) : kind === 'opinion' ? rulesInWords((e.detail ?? '').replace(/^.*?(refused it|Blocked by): /, '').split('; ')) : [],
      outcomes: [outcomeOf(e)],
    });
  }
  return out.reverse();
}

const RANK: Record<SetupStatus, number> = { READY: 0, ASKS_CLAUDE: 1, BLOCKED: 2 };

export function buildSetups(equity: RawSetups, fno: RawSetups, state: RawState, now: number): SetupsView {
  const names = new Map([...(equity.strategies ?? []), ...(fno.strategies ?? [])].map((s) => [s.id, s.name]));
  const nameOf = (id: string): string => (names.get(id) ?? prettyStrategy(id)).replace(/\s*\(.*\)$/, '');
  const all = decisionsOf(equity.claudeLog ?? [], nameOf, istDay(now));
  const held = (['equity', 'fno'] as const).flatMap((engine) => (state.engines?.[engine]?.positions ?? [])
    .filter((p) => LIVE_STATES.has(p.state) && p.filledQuantity > 0)
    .map((p) => ({ engine, symbol: p.symbol, ledger: (p.broker === 'UPSTOX' ? 'LIVE' : 'PAPER') as Ledger })));
  const live = ([['equity', equity], ['fno', fno]] as const).flatMap(([engine, a]) => (a.setups ?? []).map((s): LiveSetupView => {
    const said = engine === 'equity' ? all.find((d) => d.setup === setupId(s, s.primaryStrategyId)) : undefined;
    return {
      id: `${engine}|${s.instrumentKey}|${s.style}|${s.side}|${s.primaryStrategyId}`, engine, symbol: s.symbol, side: s.side, swing: s.style === 'SWING',
      strategy: nameOf(s.primaryStrategyId), quality: Math.round(s.quality), entry: s.entry, stop: s.stopLoss, target: s.target, rewardRisk: s.rewardRisk ?? 0,
      status: !s.eligible ? 'BLOCKED' : s.needsClaudeConfirm ? 'ASKS_CLAUDE' : 'READY',
      rules: rulesOf(s.blockers), confirm: (s.confirmFor ?? []).map((c) => CONFIRM_WORDS[c] ?? prettyStrategy(c)),
      since: s.stableSince ?? s.generatedAt ?? now, volume: volumeWords(s.relVolume),
      open: [...new Set(held.filter((h) => h.engine === engine && h.symbol === s.symbol).map((h) => h.ledger))],
      claude: said ? { id: said.id, verdict: said.verdict, at: said.at } : null,
    };
  })).sort((a, b) => RANK[a.status] - RANK[b.status] || a.rules.length - b.rules.length || b.quality - a.quality || a.id.localeCompare(b.id));
  const side = (equity.setups ?? []).find((s) => s.marketSide !== undefined)?.marketSide;
  const count = (v: Verdict): number => all.filter((d) => d.verdict === v).length;
  return {
    asOf: now,
    open: !(state.engines?.equity?.breakers.trips.some((t) => t.id === 'MARKET_CLOSED') ?? true),
    nifty: side === undefined ? null : side === 'BUY' ? 'up' : side === 'SELL' ? 'down' : 'flat',
    live,
    decisions: all.map(({ setup: _setup, ...d }) => d),
    claude: equity.claude ? { asked: equity.claude.calls, limit: equity.claude.maxCallsPerDay, yes: count('CONFIRM'), unsure: count('CAUTION'), no: count('REJECT') } : null,
  };
}
