/** Reads the replayed setups of a month together with the bars around them. */
import { existsSync, readFileSync } from 'node:fs';
import type { Candle } from '@tradeforger/core';
import { DIR, NIFTY, dayOf, monthBars, monthBefore, unzip } from './backtest-prices.ts';
import type { DayLine, Setup } from './backtest-replay.ts';

export interface Seen {
  readonly x: Setup;
  /** First time this stock, side and strategy passed every rule that day (always true for a refused one). */ readonly first: boolean;
  /** Closed bars up to the signal (this day and the sessions before it), and the day's bars after it. */ readonly before: readonly Candle[]; readonly after: readonly Candle[];
  /** Closes of the last daily bars before the day, and the NIFTY's bars. */ readonly closes: readonly number[]; readonly nifty: readonly Candle[];
}

export const replayed = (): string[] => Object.keys(JSON.parse(readFileSync(`${DIR}plan.json`, 'utf8')) as object).sort().filter((m) => existsSync(`${DIR}signals/${m}.jsonl`));
export const daysOf = (month: string): DayLine[] => readFileSync(`${DIR}signals/${month}.jsonl`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as DayLine);

export function* seenIn(month: string, want: (x: Setup) => boolean = (x) => x.ok): Generator<Seen> {
  const bars = new Map<string, { list: Candle[]; byDay: Map<string, [number, number]>; daily: [number, number][] }>();
  const load = (s: string) => {
    let v = bars.get(s);
    if (!v) {
      const list = [...monthBars(monthBefore(month), s).slice(-400), ...monthBars(month, s)];
      const byDay = new Map<string, [number, number]>();
      for (const [i, b] of list.entries()) { const d = dayOf(b.ts); const r = byDay.get(d); if (r) r[1] = i + 1; else byDay.set(d, [i, i + 1]); }
      bars.set(s, v = { list, byDay, daily: s === NIFTY.symbol ? [] : unzip(`${DIR}days/${s}.gz`).map((d) => [d[0], d[4]]) });
    }
    return v;
  };
  const index = load(NIFTY.symbol);
  for (const line of daysOf(month)) {
    const start = Date.parse(`${line.day}T00:00:00+05:30`);
    const seen = new Set<string>();
    const ni = index.byDay.get(line.day);
    const nifty = ni ? index.list.slice(...ni) : [];
    for (const x of line.rows) {
      if (!want(x)) continue;
      const key = `${x.s}|${x.side}|${x.id}|${x.ok}`;
      const first = !seen.has(key);
      seen.add(key);
      const b = load(x.s);
      const range = b.byDay.get(line.day)!;
      let i = range[0];
      while (i < range[1] && b.list[i]!.ts < start + x.m * 60_000) i++;
      const end = b.daily.findLastIndex((d) => d[0] < start) + 1;
      yield { x, first, before: b.list.slice(Math.max(0, i - 160), i), after: b.list.slice(i, range[1]), closes: b.daily.slice(Math.max(0, end - 25), end).map((d) => d[1]), nifty };
    }
  }
}
