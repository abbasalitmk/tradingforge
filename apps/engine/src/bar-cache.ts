import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import type { Candle } from '@tradeforger/core';

/**
 * Prior-session and daily bars on disk, so a restart does not fetch them again.
 *
 * They do not change during a day, yet cost two of the three candle calls each
 * stock needs. On 23 Dec 2026 a restart left 43–48 of 278 stocks without prices for
 * half an hour, because the 30-minute candle budget ran out reloading them.
 */
export interface PriorBars {
  readonly history: readonly Candle[];
  readonly daily: readonly Candle[];
}

type Row = readonly [ts: number, open: number, high: number, low: number, close: number, volume: number];
const pack = (bars: readonly Candle[]): Row[] => bars.map((b) => [b.ts, b.open, b.high, b.low, b.close, b.volume]);
const unpack = (rows: unknown): Candle[] | null => {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const out: Candle[] = [];
  for (const r of rows) {
    if (!Array.isArray(r) || r.length !== 6 || !r.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
    const [ts, open, high, low, close, volume] = r as unknown as Row;
    out.push({ ts, open, high, low, close, volume });
  }
  return out;
};

/** Writes `bars` for `day`; the file is replaced in one step, so a crash never leaves half of it. */
export async function savePriorBars(path: string, day: string, bars: ReadonlyMap<string, PriorBars>): Promise<void> {
  await writeBars(path, { day, bars: [...bars].map(([key, b]) => [key, pack(b.history), pack(b.daily)]) });
}

async function writeBars(path: string, value: unknown): Promise<void> {
  const body = await promisify(gzip)(JSON.stringify(value));
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.tmp`, body);
  await rename(`${path}.tmp`, path);
}

/** Today's closed bars per stock, for a restart during the session. Same file rules as the prior bars. */
export async function saveTodayBars(path: string, day: string, bars: ReadonlyMap<string, readonly Candle[]>): Promise<void> {
  await writeBars(path, { day, bars: [...bars].map(([key, b]) => [key, pack(b)]) });
}

export async function loadTodayBars(path: string, day: string): Promise<Map<string, Candle[]>> {
  const out = new Map<string, Candle[]>();
  try {
    const raw = JSON.parse((await promisify(gunzip)(await readFile(path))).toString('utf8')) as { day?: unknown; bars?: unknown };
    if (raw.day !== day || !Array.isArray(raw.bars)) return out;
    for (const entry of raw.bars) {
      const bars = Array.isArray(entry) && typeof entry[0] === 'string' ? unpack(entry[1]) : null;
      if (bars) out.set(entry[0] as string, bars);
    }
  } catch {
    // Missing or damaged: every stock is fetched, as before.
  }
  return out;
}

/** The bars saved for `day`. Empty when there are none, they are from another day, or the file is damaged. */
export async function loadPriorBars(path: string, day: string): Promise<Map<string, PriorBars>> {
  const out = new Map<string, PriorBars>();
  try {
    const raw = JSON.parse((await promisify(gunzip)(await readFile(path))).toString('utf8')) as { day?: unknown; bars?: unknown };
    if (raw.day !== day || !Array.isArray(raw.bars)) return out;
    for (const entry of raw.bars) {
      if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue;
      const history = unpack(entry[1]);
      const daily = unpack(entry[2]);
      if (history && daily) out.set(entry[0], { history, daily });
    }
  } catch {
    // Missing or damaged: every stock is fetched, as before.
  }
  return out;
}
