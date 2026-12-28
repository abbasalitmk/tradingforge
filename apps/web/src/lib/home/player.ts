import { phasesOf, type Phase } from './flow.ts';
import type { Story } from './view.ts';

/**
 * Moves tickets along the line. Live is the normal state: the line stands as the day stands
 * now, and only what happens this minute travels. A replay of the day runs only when asked
 * for: stocks that were found together travel together, others wait for the one before to
 * end. Pure: the component only supplies the time.
 */
export const HOLD_MS: Record<Phase, number> = { found: 1_000, rules: 1_700, claude: 4_600, order: 2_900, trade: 3_600, out: 2_000 };
/** When a step gives its answer; until then the subtitle says what is going on. */
export const TOLD_MS: Partial<Record<Phase, number>> = { claude: 2_400, order: 1_500 };
/** How many travel at once; more wait until one has ended. */
export const AT_ONCE = 4;
/** Found within this of each other counts as the same moment (one round of the scanner). */
const SAME_MS = 20_000;
/** Together, but not on top of each other. */
const STAGGER_MS = 700;
/** Live: a setup older than this when it arrives is counted, not shown as news. */
export const NEWS_MS = 90_000;

export interface Flight {
  id: string;
  phase: number;
  since: number;
  told: boolean;
  /** `run`: its first time through. `again`: something new happened to it. `tapped`: the user follows it alone. */
  kind: 'run' | 'again' | 'tapped';
  /** Put at this step by hand: it stays there. */
  held?: boolean;
}

export interface Player {
  /** The day is being replayed; false: the line is live. */
  replay: boolean;
  /** In a replay: tickets that have set off, in order; the rest are still to come. */
  launched: number;
  lastLaunch: number;
  flights: Flight[];
  /** The ticket the user picked among those travelling. */
  focus: string | null;
  playing: boolean;
  fast: boolean;
}

export const newPlayer = (): Player => ({ replay: false, launched: 0, lastLaunch: 0, flights: [], focus: null, playing: true, fast: false });
/** The step that says how a ticket ended: for one that was refused, where and why, not just "no trade". */
export const endOf = (s: Story): number => Math.max(0, phasesOf(s).length - (s.stoppedAt ? 2 : 1));
export const paceOf = (p: Player): number => (p.fast ? 0.2 : 1);

export type Act =
  | { do: 'launch'; story: Story; now: number }
  /** Live: setups that were not there a moment ago. */
  | { do: 'arrive'; stories: readonly Story[]; now: number; /** The engine's clock: the phone's may be wrong. */ asOf: number }
  | { do: 'tick'; now: number; by: ReadonlyMap<string, Story> }
  | { do: 'again'; stories: Story[]; now: number }
  | { do: 'tap'; id: string; now: number }
  | { do: 'focus'; id: string }
  | { do: 'hold'; id: string; phase: number; now: number }
  | { do: 'seek'; launched: number }
  | { do: 'replay' }
  | { do: 'play'; on: boolean; now: number }
  | { do: 'live' }
  | { do: 'speed' }
  | { do: 'resume'; now: number };

const tellsAtOnce = (s: Story, phase: number): boolean => TOLD_MS[phasesOf(s)[phase] ?? 'found'] === undefined;

export function step(p: Player, a: Act): Player {
  switch (a.do) {
    case 'launch':
      if (p.flights.length >= AT_ONCE || p.flights.some((f) => f.id === a.story.id)) return p;
      return { ...p, launched: p.launched + 1, lastLaunch: a.now, flights: [...p.flights, { id: a.story.id, phase: 0, since: a.now, told: true, kind: 'run' }] };
    case 'arrive': {
      // Not over a replay or a stock the user is looking at: they are in the counts anyway.
      if (p.replay || p.flights.some((f) => f.kind === 'tapped')) return p;
      const room = AT_ONCE - p.flights.length;
      const fresh = a.stories.filter((s) => a.asOf - s.at <= NEWS_MS && !p.flights.some((f) => f.id === s.id)).slice(0, Math.max(0, room));
      if (fresh.length === 0) return p;
      return { ...p, playing: true, flights: [...p.flights, ...fresh.map((s, i): Flight => ({ id: s.id, phase: 0, since: a.now + i * STAGGER_MS, told: true, kind: 'run' }))] };
    }
    case 'tick': {
      const pace = paceOf(p);
      let changed = false;
      const flights = p.flights.flatMap((f): Flight[] => {
        const s = a.by.get(f.id);
        if (!s) { changed = true; return []; }
        if (f.held) return [f];
        const phases = phasesOf(s);
        const at = Math.min(f.phase, phases.length - 1);
        const phase = phases[at]!;
        const gone = a.now - f.since;
        if (gone >= HOLD_MS[phase] * pace) {
          if (at + 1 < phases.length) { changed = true; return [{ ...f, phase: at + 1, since: a.now, told: tellsAtOnce(s, at + 1) }]; }
          // A tapped ticket stays on its last step until the user moves on.
          if (f.kind === 'tapped') { if (f.told) return [f]; changed = true; return [{ ...f, told: true }]; }
          changed = true;
          return [];
        }
        if (!f.told && gone >= (TOLD_MS[phase] ?? 0) * pace) { changed = true; return [{ ...f, told: true }]; }
        return [f];
      });
      if (!changed) return p;
      // The replay has reached the present: the line is live again.
      if (p.replay && flights.length === 0 && p.launched >= a.by.size) return newPlayer();
      return { ...p, flights, focus: flights.some((f) => f.id === p.focus) ? p.focus : null };
    }
    case 'again': {
      const flights = [...p.flights];
      for (const s of a.stories) {
        if (flights.length >= AT_ONCE || flights.some((f) => f.id === s.id)) continue;
        const phase = endOf(s);
        flights.push({ id: s.id, phase, since: a.now, told: tellsAtOnce(s, phase), kind: 'again' });
      }
      return { ...p, flights };
    }
    case 'tap': return { ...p, playing: true, focus: null, flights: [{ id: a.id, phase: 0, since: a.now, told: true, kind: 'tapped' }] };
    case 'hold': return { ...p, playing: false, focus: null, flights: [{ id: a.id, phase: a.phase, since: a.now, told: true, kind: 'tapped', held: true }] };
    case 'focus': return { ...p, focus: a.id };
    case 'seek': return { ...p, replay: true, launched: a.launched, flights: [], focus: null, playing: false };
    case 'replay': return { ...newPlayer(), replay: true, fast: true };
    case 'play': return a.on
      ? { ...p, playing: true, flights: p.flights.filter((f) => f.kind !== 'tapped').map((f) => ({ ...f, since: a.now })) }
      : { ...p, playing: false };
    case 'live': return newPlayer();
    case 'speed': return { ...p, fast: !p.fast };
    // Back on screen: each step starts over rather than all of them ending at once.
    case 'resume': return { ...p, flights: p.flights.map((f) => ({ ...f, since: a.now })) };
  }
}

/** In a replay, when the next ticket may set off, in ms from now; null: not while these are travelling. */
export function launchIn(p: Player, stories: readonly Story[], now: number): number | null {
  const next = stories[p.launched];
  if (!p.replay || !next || !p.playing || p.flights.length >= AT_ONCE || p.flights.some((f) => f.kind === 'tapped')) return null;
  if (p.flights.length === 0) return 0;
  const before = stories[p.launched - 1];
  if (!before || next.at - before.at > SAME_MS) return null;
  return Math.max(0, STAGGER_MS * paceOf(p) - (now - p.lastLaunch));
}

/** When something on the line changes next, in ms from now; null: nothing will by itself. */
export function wakeIn(p: Player, by: ReadonlyMap<string, Story>, now: number): number | null {
  const pace = paceOf(p);
  const due = p.flights.flatMap((f) => {
    const s = by.get(f.id);
    if (!s) return [0];
    if (f.held) return [];
    const phases = phasesOf(s);
    const at = Math.min(f.phase, phases.length - 1);
    if (f.kind === 'tapped' && f.told && at === phases.length - 1) return [];
    const phase = phases[at]!;
    return [f.since + (f.told ? HOLD_MS[phase] : TOLD_MS[phase] ?? 0) * pace - now];
  });
  return due.length ? Math.max(0, Math.min(...due)) : null;
}
