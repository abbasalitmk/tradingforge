import type { Station, Story } from './view.ts';

/** The line every good setup travels: pure bookkeeping, so the picture can never claim more than the data. */
export const STATIONS: readonly Station[] = ['found', 'rules', 'claude', 'order', 'trade'];

/** One step of a ticket's journey; `out` is leaving the line without a trade. */
export type Phase = Station | 'out';

export function phasesOf(s: Story): Phase[] {
  const last: Station = s.stoppedAt ?? (s.trade ? 'trade' : s.order.step === 'CHECKING' ? 'claude' : 'order');
  // F&O trades have no Claude check: that stop is skipped, not shown as passed.
  const path = STATIONS.slice(0, STATIONS.indexOf(last) + 1).filter((x) => x !== 'claude' || s.review !== null);
  return s.stoppedAt ? [...path, 'out'] : [...path];
}

export type Mark = 'ok' | 'no' | 'wait';
/** What happened to one ticket at one stop, in a word or two. */
export interface StopResult { state: 'done' | 'here' | 'next' | 'ahead' | 'skipped'; mark: Mark | null; word: string }

const VERDICT: Record<string, readonly [Mark, string]> = { CONFIRM: ['ok', 'Yes'], REJECT: ['no', 'No'], CAUTION: ['no', 'Not sure'] };
const ORDER: Record<string, readonly [Mark, string]> = {
  FILLED: ['ok', 'Filled'], WAITING: ['wait', 'Waiting'], EXPIRED: ['no', 'Not filled'], FAILED: ['no', 'Refused'], BLOCKED: ['no', 'Stopped'], SENT: ['wait', 'Sent'],
};

/**
 * One ticket's story along the line, up to the step it is at. `told`: that step has given
 * its answer. Stops it has not reached say nothing: the picture never runs ahead of itself.
 */
export function resultsOf(s: Story, at: number, told: boolean, words: { time: string; pnl: string }): Record<Station, StopResult> {
  const phases = phasesOf(s);
  const ended = phases[at] === 'out';
  const path = phases.filter((x): x is Station => x !== 'out');
  const answer = (x: Station): readonly [Mark, string] => {
    if (x === 'found') return ['ok', words.time];
    if (x === 'rules') return !s.rule ? ['ok', 'Passed'] : s.rule.retry ? ['wait', 'Asks Claude'] : ['no', 'Refused'];
    if (x === 'claude') return VERDICT[s.review?.verdict ?? ''] ?? ['wait', s.order.step === 'CHECKING' ? 'Checking' : 'No answer'];
    if (x === 'order') return ORDER[s.order.step] ?? ['wait', 'Checking'];
    return [(s.trade?.pnl ?? 0) >= 0 ? 'ok' : 'no', words.pnl];
  };
  return Object.fromEntries(STATIONS.map((x, i): [Station, StopResult] => {
    const n = path.indexOf(x);
    if (n < 0) {
      // On the way (F&O has no Claude check) or beyond where it is: only the first is a skip.
      const passedBy = path.some((y, k) => k <= at && STATIONS.indexOf(y) > i);
      return [x, { state: passedBy ? 'skipped' : 'ahead', mark: null, word: passedBy ? 'Not needed' : '' }];
    }
    if (n > at) return [x, n === at + 1 ? { state: 'next', mark: null, word: 'Next' } : { state: 'ahead', mark: null, word: '' }];
    const here = n === at && !ended;
    if (here && !told) return [x, { state: 'here', mark: null, word: x === 'order' ? 'Placing' : 'Checking' }];
    const [mark, word] = answer(x);
    return [x, { state: here ? 'here' : 'done', mark, word }];
  })) as Record<Station, StopResult>;
}

export interface Board {
  /** How many reached each stop, and how many left there without a trade. */
  reached: Record<Station, number>;
  stopped: Record<Station, number>;
  checking: Story[];
  waiting: Story[];
  open: Story[];
  closed: Story[];
}

const zero = (): Record<Station, number> => ({ found: 0, rules: 0, claude: 0, order: 0, trade: 0 });

/** The board after the first `done` tickets, as it stood at `at` (null: now). */
export function boardAt(items: readonly Story[], done: number, at: number | null): Board {
  const b: Board = { reached: zero(), stopped: zero(), checking: [], waiting: [], open: [], closed: [] };
  for (const s of items.slice(0, done)) {
    for (const p of phasesOf(s)) if (p !== 'out' && p !== 'trade') b.reached[p] += 1;
    if (s.stoppedAt) { b.stopped[s.stoppedAt] += 1; continue; }
    if (s.order.step === 'CHECKING') { b.checking.push(s); continue; }
    const filled = s.trade !== null && (at === null || (s.filledAt ?? s.at) <= at);
    if (!filled) { if (s.trade !== null || s.order.step === 'WAITING') b.waiting.push(s); continue; }
    b.reached.trade += 1;
    const closed = !s.trade!.open && (at === null || (s.closedAt ?? s.at) <= at);
    (closed ? b.closed : b.open).push(s);
  }
  return b;
}

/** The tickets that left the line at a stop, newest first. */
export const stoppedAt = (items: readonly Story[], done: number, station: Station): Story[] =>
  items.slice(0, done).filter((s) => s.stoppedAt === station).reverse();

/** How many tickets were found up to a time: where the slider puts the line. */
export function doneBy(items: readonly Story[], at: number): number {
  let n = 0;
  while (n < items.length && items[n]!.at <= at) n += 1;
  return n;
}

export const DAY_START_MIN = 9 * 60 + 15;
export const DAY_END_MIN = 15 * 60 + 30;

/** The step a dragged ticket shows at a stop: the nearest one it really reached. */
export function phaseNear(s: Story, col: number): number {
  const phases = phasesOf(s);
  let best = 0;
  phases.forEach((x, i) => { if (x !== 'out' && Math.abs(STATIONS.indexOf(x) - col) < Math.abs(STATIONS.indexOf(phases[best] as Station) - col)) best = i; });
  // An order that came to nothing is told by its last step; elsewhere the stop itself has the answer.
  return phases[best] === 'order' && s.stoppedAt === 'order' ? phases.length - 1 : best;
}
