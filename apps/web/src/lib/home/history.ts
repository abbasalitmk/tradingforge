import { exitWords, prettyStrategy, ruleWords } from './view.ts';

/** The permanent record as the engine sends it (`/history/*`), and the words for it. */
export type HistoryStatus = 'BRIEF' | 'BLOCKED' | 'PASSED' | 'REFUSED' | 'ORDERED' | 'UNFILLED' | 'FAILED' | 'OPEN' | 'CLOSED';
export interface HistorySetup {
  key: string; day: string; engine: 'equity' | 'fno' | 'us'; ledger: 'PAPER' | 'LIVE'; symbol: string; side: 'BUY' | 'SELL';
  strategy_id: string; style: string; first_seen: string; last_seen: string; seen_count: number;
  entry: number; stop: number; target: number; reward_risk: number | null; quality: number | null;
  context: Record<string, unknown>; rules: string[]; blockers: string[]; status: HistoryStatus; gate: string | null; reason: string | null;
  position_id: string | null; would_r: number | null; would_end: 'TARGET' | 'STOP' | 'EOD' | null;
  result_r: number | null; net_pnl: number | null; mfe_r: number | null; mae_r: number | null; exit_reason: string | null;
}
export interface HistoryEvent { at: string; kind: string; text: string; data: Record<string, unknown> | null }
export interface HistoryAudit { at: string; kind: string; payload: Record<string, unknown> }
export interface HistoryStock { day: string; engine: HistorySetup['engine']; symbol: string; added_at: string | null; left_at: string | null; setups: number; trades: number; net: number | null }
export interface HistoryRule { engine: HistorySetup['engine']; rule: string; blocked: number; graded: number; avg_r: number | null; alone: number; alone_graded: number; alone_avg_r: number | null }
/** A stock that moved 5% or more and was not on the list; `added_at` when it came on it at another time that day. */
export interface HistoryMissed { day: string; engine: HistorySetup['engine']; symbol: string; at: string; reason: string; change_pct: number | null; added_at: string | null }
export interface HistoryScanFailure { at: string; engine: HistorySetup['engine']; text: string }
export interface HistoryDay { day: string; setups: number; trades: number; stocks: number }

export const ENGINE_WORDS: Record<HistorySetup['engine'], string> = { equity: 'Stocks', fno: 'F&O', us: 'US stocks' };

/** The groups on screen; each status is in exactly one. */
export const GROUPS = [
  { id: 'traded', name: 'Traded', statuses: ['CLOSED', 'OPEN', 'ORDERED'] },
  { id: 'unfilled', name: 'Not filled', statuses: ['UNFILLED', 'FAILED'] },
  { id: 'refused', name: 'Refused by a check', statuses: ['REFUSED'] },
  { id: 'passed', name: 'Could have traded', statuses: ['PASSED'] },
  { id: 'blocked', name: 'Blocked by a rule', statuses: ['BLOCKED'] },
  { id: 'brief', name: 'Gone too soon', statuses: ['BRIEF'] },
] as const satisfies ReadonlyArray<{ id: string; name: string; statuses: readonly HistoryStatus[] }>;

export const signed = (n: number, digits = 2): string => `${n < 0 ? '−' : n > 0 ? '+' : ''}${Math.abs(n).toFixed(digits)}`;
export const cash = (n: number, engine: HistorySetup['engine']): string => (engine === 'us'
  ? `${n < 0 ? '−' : n > 0 ? '+' : ''}$${Math.abs(n).toFixed(2)}`
  : `${n < 0 ? '−' : n > 0 ? '+' : ''}₹${Math.abs(Math.round(n)).toLocaleString('en-IN')}`);
export const levelOf = (n: number, engine: HistorySetup['engine']): string => (engine === 'us' ? `$${n.toFixed(2)}` : `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);

/** Every rule against it in plain words, each once. */
export const rulesInWords = (blockers: readonly string[]): string[] => [...new Set(blockers.map((b) => plainRule(b)))];
/** A rule without its own words keeps the engine's text. */
export const plainRule = (rule: string): string => {
  // The words for a full sector do not fit the rule about how the sector trades today.
  if (/sector/i.test(rule) && !/open in/.test(rule)) return rule;
  if (/^quality /.test(rule)) return 'Quality score too low';
  // The amounts say it better than any short wording.
  if (/^no money left: /.test(rule)) return rule.replace(/^no/, 'No');
  const w = ruleWords(rule);
  return w === 'A rule refused it' ? rule : w;
};

/** What became of it, in one line. */
export function lineOf(s: HistorySetup): string {
  switch (s.status) {
    case 'CLOSED': return exitWords(s.exit_reason) ?? 'Closed';
    case 'OPEN': return 'Trade is open';
    case 'ORDERED': return 'Order sent';
    case 'UNFILLED': return 'The price never came, order cancelled';
    case 'FAILED': return s.reason ?? 'The order was not accepted';
    case 'REFUSED': return s.reason ?? 'Refused by a check';
    case 'PASSED': return !s.reason ? 'Passed every rule, no order was sent' : s.gate === 'LATER' ? `Passed, then blocked: ${rulesInWords(s.blockers).join('. ')}` : s.reason;
    case 'BLOCKED': return rulesInWords(s.blockers.length > 0 ? s.blockers : (s.reason ?? '').split('; ')).join('. ');
    case 'BRIEF': return 'The signal went away before it was confirmed';
  }
}

/** The number at the right: real money for a trade, otherwise what it would have made. */
export function outcomeOf(s: HistorySetup): { text: string; note: string; tone: 'up' | 'down' | 'flat' } {
  const tone = (n: number): 'up' | 'down' | 'flat' => (n > 0 ? 'up' : n < 0 ? 'down' : 'flat');
  if (s.net_pnl !== null) return { text: cash(s.net_pnl, s.engine), note: s.result_r === null ? '' : `${signed(s.result_r)}R`, tone: tone(s.net_pnl) };
  if (s.would_r !== null) return { text: `${signed(s.would_r)}R`, note: 'if traded', tone: tone(s.would_r) };
  return { text: '', note: '', tone: 'flat' };
}

const KIND_WORDS: Record<string, string> = {
  STOCK_ADDED: 'Stock came on the list', STOCK_REMOVED: 'Stock left the list', FOUND: 'Setup found', BLOCKED: 'Blocked by a rule', PASSED: 'Passed every rule',
  HELD: 'Held back', AI: 'AI models voted', CLAUDE: 'Claude answered', CLAUDE_PLAN: 'Claude looked for better prices', REFUSED: 'Refused', PLACED: 'Order placed',
  ORDER: 'Order', FILLED: 'Filled', EXIT: 'Exit', RESULT: 'What it taught', GRADED: 'If it had been traded',
};
export function eventWords(e: HistoryEvent): { title: string; line: string } {
  const title = e.kind === 'ORDER' || e.kind === 'EXIT' || e.kind === 'FILLED' ? e.text : KIND_WORDS[e.kind] ?? e.kind;
  if (e.kind === 'BLOCKED' && Array.isArray(e.data?.['blockers'])) return { title, line: rulesInWords(e.data['blockers'] as string[]).join('. ') };
  return { title, line: title === e.text ? '' : e.text };
}

const COLUMNS = ['day', 'first_seen', 'last_seen', 'engine', 'ledger', 'symbol', 'side', 'strategy_id', 'style', 'status', 'gate', 'reason', 'quality', 'entry', 'stop', 'target',
  'reward_risk', 'would_r', 'would_end', 'result_r', 'net_pnl', 'mfe_r', 'mae_r', 'exit_reason', 'seen_count', 'position_id', 'rules', 'blockers', 'context', 'key'] as const;
/** One value for a spreadsheet; text that a spreadsheet would run as a formula is made plain. */
const cell = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return String(v);
  const raw = typeof v === 'string' ? v : JSON.stringify(v);
  const text = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
export const toCsv = (rows: readonly HistorySetup[]): string => `${[COLUMNS.join(','), ...rows.map((r) => COLUMNS.map((c) => cell(r[c])).join(','))].join('\r\n')}\r\n`;

export const strategyWords = prettyStrategy;
