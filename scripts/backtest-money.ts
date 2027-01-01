/**
 * The money side of a day, as LIVE has it: equal shares of capital × leverage, risk per trade, the better ranked
 * strategy first, entry and position limits, one trade a stock (a second one only when strong), and no new trade once
 * the day's result, open trades at their present price included, is down `lossPct`.
 */
import type { Candle } from '@tradeforger/core';
import { sectorOf } from '@tradeforger/strategy';
import type { AutoConfig } from '../apps/engine/src/live.ts';
import type { Setup } from './backtest-replay.ts';
import { MONEY, filled, quantity, type Fill, type NoFill } from './backtest-trades.ts';

export interface Candidate { readonly x: Setup; readonly result: Fill | NoFill; readonly after: readonly Candle[] }
export interface Money { readonly capital: number; readonly leverage: number; readonly shares: number; readonly riskPct: number; readonly lossPct: number }
export interface Taken { readonly x: Setup; readonly t: Fill; readonly rs: number; readonly value: number }
export interface Day { readonly day: string; readonly taken: Taken[]; readonly rs: number; readonly low: number; readonly skipped: Record<string, number> }

interface Held { c: Candidate; until: number; value: number; qty: number; t: Fill | null }

/** `place`: rank of a strategy on that day, 1 = best; strategies without one come last. */
export function tradeDay(day: string, list: readonly Candidate[], place: (id: string) => number, cfg: AutoConfig, money: Money = MONEY): Day {
  const held: Held[] = [];
  const skipped: Record<string, number> = {};
  const no = (why: string): void => { skipped[why] = (skipped[why] ?? 0) + 1; };
  const limit = -(money.capital * money.lossPct) / 100;
  let low = 0;
  const midnight = Date.parse(`${day}T00:00:00+05:30`);
  /** Result of a held trade at minute `m` in rupees, costs in. */
  const worth = (h: Held, m: number): number => {
    const t = h.t;
    if (!t || t.at > m) return 0;
    const risk = (Math.abs(t.level - h.c.x.sl) || 1) * h.qty;
    if (t.out < m || (t.out <= m && t.why !== 'EOD')) return t.r * risk;
    const last = h.c.after.findLast((b) => b.ts + 300_000 <= midnight + m * 60_000);
    return last ? (last.close - t.entry) * (h.c.x.side === 'BUY' ? 1 : -1) * h.qty - (t.gross - t.r) * risk : 0;
  };
  const result = (m: number): number => held.reduce((a, h) => a + worth(h, m), 0);
  const byTime = new Map<number, Candidate[]>();
  for (const c of list) byTime.set(c.x.m, [...(byTime.get(c.x.m) ?? []), c]);
  for (let m = 560; m <= 905; m += 5) {
    const now = result(m);
    low = Math.min(low, now);
    const due = (byTime.get(m) ?? []).sort((a, b) => place(a.x.id) - place(b.x.id) || b.x.q - a.x.q);
    for (const c of due) {
      const open = held.filter((h) => h.until > m);
      // An order that was never filled gives its place back.
      const sent = held.filter((h) => h.t || h.until > m);
      const sector = sectorOf(c.x.s);
      const earlier = held.filter((h) => h.c.x.s === c.x.s && h.t);
      if (now <= limit) { no('day loss limit'); continue; }
      if (open.some((h) => h.c.x.s === c.x.s)) { no('already in this stock'); continue; }
      if (earlier.length > 1 || (earlier.length === 1 && !(cfg.secondEntryClaude && c.x.q >= cfg.againstNiftyMinQuality && c.x.ag0 === 0))) { no('traded today'); continue; }
      // An order that came to nothing is not placed again until its time is over and 5 minutes have passed (`engine.cooldown`).
      if (held.some((h) => !h.t && h.c.x.s === c.x.s && m < h.c.x.m + cfg.retestMaxMin + 5)) { no('just tried'); continue; }
      const last = earlier[0]?.t;
      if (last && m < last.out + (last.r < 0 ? cfg.lossReentryCooldownMin : cfg.reentryCooldownMin)) { no('traded today'); continue; }
      if (sent.length >= cfg.maxEntriesPerDay || (m >= 570 && m <= 690 && sent.filter((h) => h.c.x.m >= 570 && h.c.x.m <= 690).length >= cfg.maxEntriesMorning)
        || (m >= 810 && sent.filter((h) => h.c.x.m >= 810).length >= cfg.maxEntriesAfternoon)) { no('entry limit'); continue; }
      if (open.length >= cfg.maxOpenPositions || (sector && open.filter((h) => sectorOf(h.c.x.s) === sector).length >= cfg.maxPerSector)) { no('position limit'); continue; }
      const t = filled(c.result) ? c.result : null;
      if (!t && (c.result as NoFill).until === undefined) { no('no order'); continue; }
      const level = c.result.level;
      const room = money.capital * money.leverage - open.reduce((a, h) => a + h.value, 0);
      const qty = quantity(level, c.x.sl, room, money as typeof MONEY);
      if (qty * level < Math.max(2_000, 0.35 * (money.capital * money.leverage) / money.shares)) { no('no money'); continue; }
      held.push({ c, until: t ? t.out : (c.result as NoFill).until!, value: qty * level, qty, t });
    }
  }
  const taken = held.flatMap((h) => (h.t ? [{ x: h.c.x, t: h.t, rs: h.t.r * Math.abs(h.t.level - h.c.x.sl) * h.qty, value: h.value }] : []));
  const rs = taken.reduce((a, t) => a + t.rs, 0);
  return { day, taken, rs, low: Math.min(low, rs), skipped };
}
