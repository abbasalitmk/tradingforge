import type { Candle, Clock } from '@tradeforger/core';

/**
 * New York time for the US engine.
 *
 * The US session is 09:30–16:00 America/New_York, which moves against IST
 * twice a year (EDT 19:00–01:30 IST, EST 20:00–02:30 IST). Every conversion
 * here goes through `Intl` with the IANA zone, never a fixed offset.
 */

const NY_TZ = 'America/New_York';
export const NY_OPEN_MIN = 9 * 60 + 30;
export const NY_CLOSE_MIN = 16 * 60;

const fmt = new Intl.DateTimeFormat('en-US', {
  timeZone: NY_TZ,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  weekday: 'short',
});

const DOW: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export interface NyParts {
  /** New York calendar date, YYYY-MM-DD. */
  readonly dateKey: string;
  /** Minutes since New York midnight. */
  readonly minutes: number;
  readonly seconds: number;
  /** 0 = Sunday. */
  readonly dow: number;
}

export function nyParts(ms: number): NyParts {
  const p: Record<string, string> = {};
  for (const part of fmt.formatToParts(new Date(ms))) p[part.type] = part.value;
  return {
    dateKey: `${p['year']}-${p['month']}-${p['day']}`,
    minutes: Number(p['hour']) * 60 + Number(p['minute']),
    seconds: Number(p['second']),
    dow: DOW[p['weekday'] ?? 'Sun'] ?? 0,
  };
}

export const nyDateKey = (ms: number): string => nyParts(ms).dateKey;

export function nyHHMM(ms: number): string {
  const m = nyParts(ms).minutes;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** "HH:MM" → minutes since midnight. */
export function parseHHMM(s: string): number {
  const [h, m] = s.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/** Epoch ms of a New York wall-clock time (`minutes` past midnight on `dateKey`). */
export function nyWallToMs(dateKey: string, minutes: number): number {
  const [y, mo, d] = dateKey.split('-').map(Number);
  const wall = Date.UTC(y!, mo! - 1, d!, 0, minutes);
  // New York is UTC-4 or UTC-5; start from -5 and correct by what Intl reports.
  let guess = wall + 5 * 3_600_000;
  for (let i = 0; i < 2; i++) {
    const p = nyParts(guess);
    const [py, pm, pd] = p.dateKey.split('-').map(Number);
    const seen = Date.UTC(py!, pm! - 1, pd!, 0, p.minutes);
    guess += wall - seen;
  }
  return guess;
}

/** The next New York calendar date after `dateKey`. */
export function nextDateKey(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + 1)).toISOString().slice(0, 10);
}

// ───────────────────────── virtual IST timeline ─────────────────────────

const IST_OFFSET_MS = 330 * 60_000;
/** 09:30 New York maps onto 09:15 IST: virtual minute = New York minute − 15. */
const VIRTUAL_SHIFT_MIN = 15;

/**
 * Map a real instant onto the "virtual IST" timeline the strategy catalog was
 * written for: the same calendar date, with 09:30 New York landing on 09:15
 * IST. The opening range, "today", the 14:45 cut-off (15:00 New York) and
 * every other NSE session rule then line up with the US session.
 */
export function toVirtualMs(ms: number): number {
  const p = nyParts(ms);
  const [y, m, d] = p.dateKey.split('-').map(Number);
  const istMidnight = Date.UTC(y!, m! - 1, d!) - IST_OFFSET_MS;
  return istMidnight + (p.minutes - VIRTUAL_SHIFT_MIN) * 60_000 + p.seconds * 1000 + (ms % 1000 + 1000) % 1000;
}

export const toVirtualCandle = (c: Candle): Candle => ({ ...c, ts: toVirtualMs(c.ts) });

/**
 * Daily bars arrive stamped at New York midnight (Alpaca) or 09:30 (Yahoo).
 * Pin each to 09:30 New York on its own date before mapping, so it keeps its
 * date on the virtual timeline.
 */
export function toVirtualDaily(c: Candle): Candle {
  return { ...c, ts: toVirtualMs(nyWallToMs(nyDateKey(c.ts), NY_OPEN_MIN)) };
}

/** A clock that reads the virtual IST time of a real clock. */
export class VirtualClock implements Clock {
  private readonly real: Clock;
  constructor(real: Clock) {
    this.real = real;
  }
  now(): Date {
    return new Date(this.ms());
  }
  ms(): number {
    return toVirtualMs(this.real.ms());
  }
}

// ───────────────────────────── session calendar ─────────────────────────────

export interface UsSession {
  readonly dateKey: string;
  /** Epoch ms; null when the market is closed all day (weekend or holiday). */
  readonly openMs: number | null;
  readonly closeMs: number | null;
  /** Where the hours came from. */
  readonly source: 'UPSTOX' | 'DEFAULT';
}

export type TimingsFetcher = (dateKey: string) => Promise<{ open: number; close: number } | null | 'UNKNOWN'>;

/** Weekday 09:30–16:00 New York; used when Upstox's timings are not available. */
export function defaultSession(dateKey: string): UsSession {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dow = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
  if (dow === 0 || dow === 6) return { dateKey, openMs: null, closeMs: null, source: 'DEFAULT' };
  return { dateKey, openMs: nyWallToMs(dateKey, NY_OPEN_MIN), closeMs: nyWallToMs(dateKey, NY_CLOSE_MIN), source: 'DEFAULT' };
}

/**
 * Trading hours per New York date, from Upstox `/v2/us/market/timings/:date`
 * (holidays and early closes included) with a weekday default until that
 * answers. Cached per date; a failed lookup is retried after 10 minutes.
 */
export class UsSessionCalendar {
  private readonly cache = new Map<string, UsSession>();
  private readonly triedAt = new Map<string, number>();
  private readonly fetchTimings: TimingsFetcher | null;
  private readonly clock: Clock;

  constructor(clock: Clock, fetchTimings: TimingsFetcher | null) {
    this.clock = clock;
    this.fetchTimings = fetchTimings;
  }

  /** Cached session for a date (Upstox if known, else the weekday default). */
  get(dateKey: string): UsSession {
    return this.cache.get(dateKey) ?? defaultSession(dateKey);
  }

  today(): UsSession {
    return this.get(nyDateKey(this.clock.ms()));
  }

  /** Ask Upstox for today's hours if not known yet. Never throws. */
  async refresh(dateKey: string = nyDateKey(this.clock.ms())): Promise<void> {
    if (!this.fetchTimings || this.cache.get(dateKey)?.source === 'UPSTOX') return;
    const last = this.triedAt.get(dateKey) ?? 0;
    if (this.clock.ms() - last < 10 * 60_000) return;
    this.triedAt.set(dateKey, this.clock.ms());
    try {
      const t = await this.fetchTimings(dateKey);
      if (t === 'UNKNOWN') return;
      this.cache.set(dateKey, t === null
        ? { dateKey, openMs: null, closeMs: null, source: 'UPSTOX' }
        : { dateKey, openMs: t.open, closeMs: t.close, source: 'UPSTOX' });
      for (const k of this.cache.keys()) if (k < dateKey) this.cache.delete(k);
    } catch {
      // keep the default
    }
  }

  isOpen(ms: number = this.clock.ms()): boolean {
    const s = this.get(nyDateKey(ms));
    return s.openMs !== null && s.closeMs !== null && ms >= s.openMs && ms < s.closeMs;
  }
}

// ───────────────────────────── entry / exit windows ─────────────────────────────

export interface UsWindowConfig {
  readonly entryWindows: ReadonlyArray<{ readonly from: string; readonly to: string }>;
  /** Intraday flatten time, New York. */
  readonly squareOffEt: string;
}

/** Minutes before the close that new entries stop, whatever the configured windows say. */
export const ENTRY_STOP_BEFORE_CLOSE_MIN = 30;
/** Square-off happens at least this long before the close (early-close days). */
export const SQUARE_OFF_BEFORE_CLOSE_MIN = 15;

/** Square-off instant for a session: the configured time, or earlier on an early close. */
export function squareOffMs(s: UsSession, cfg: UsWindowConfig): number | null {
  if (s.openMs === null || s.closeMs === null) return null;
  return Math.min(nyWallToMs(s.dateKey, parseHHMM(cfg.squareOffEt)), s.closeMs - SQUARE_OFF_BEFORE_CLOSE_MIN * 60_000);
}

/**
 * Why a LIVE entry is not allowed at `ms`, or null when it is. PAPER passes
 * `anyTime` to trade the whole session (open + 5 min to the entry stop) and
 * tags what LIVE would refuse instead.
 */
export function entryBlock(ms: number, s: UsSession, cfg: UsWindowConfig, anyTime = false): string | null {
  if (s.openMs === null || s.closeMs === null) return 'US market closed today';
  if (ms < s.openMs) return 'before the US open';
  const lastEntry = Math.min(s.closeMs - ENTRY_STOP_BEFORE_CLOSE_MIN * 60_000, squareOffMs(s, cfg)! - 15 * 60_000);
  if (ms >= lastEntry) return 'too close to the US close';
  if (ms < s.openMs + 5 * 60_000) return 'opening auction (first 5 min)';
  if (anyTime) return null;
  const m = nyParts(ms).minutes;
  const inside = cfg.entryWindows.some((w) => m >= parseHHMM(w.from) && m < parseHHMM(w.to));
  return inside ? null : `outside entry windows (${cfg.entryWindows.map((w) => `${w.from}–${w.to}`).join(', ')} NY)`;
}
