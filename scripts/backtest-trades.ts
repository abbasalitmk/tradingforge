/**
 * What a setup would have made, filled and closed as the engine does it, after real charges and slippage.
 *
 * - The entry is decided when a 5-minute bar closes, so the first price that can be had is the next bar's open.
 * - A breakout order rests at the engine's own retest level and fills only when the price trades through it. It is
 *   cancelled after `retestMaxMin` minutes, or earlier when `cancel` says the setup has died (checked at each closed bar).
 * - In one bar the stop counts before the target; in the bar an order fills in, the target does not count.
 * - Market entries, stops and the 15:05 exit pay slippage. Brokerage, STT, exchange fees, stamp duty and GST are the
 *   engine's own `computeIndianCharges`, on a position of one equal share of the money.
 */
import { computeIndianCharges, type Candle } from '@tradeforger/core';
import { getStrategy } from '@tradeforger/strategy';
import { equityTickPaise, levelsOnTick, retestLevel, retestWaitMin, shouldRetestEntry, type AutoConfig } from '../apps/engine/src/live.ts';
import type { Setup } from './backtest-replay.ts';

const BAR = 300_000;
export const SQUARE_OFF = 905;
/** Share of the price lost against the last price: market entry and 15:05 exit, and a stop that fires in a moving market. */
export const SLIP = { market: 0.0003, stop: 0.0005 } as const;
/** One of four equal shares of ₹49,397 × 3, and 1.5% of it at risk. */
export const MONEY = { capital: 49_397, leverage: 3, shares: 4, riskPct: 1.5, lossPct: 3 } as const;

export interface Fill {
  /** Order price, and the price and time it filled at. */ level: number; entry: number; at: number; waited: number;
  exit: number; out: number; why: 'TARGET' | 'STOP' | 'TRAIL' | 'EOD';
  /** Best and worst point of the trade, and the result before and after costs, all in R of the planned risk. */
  mfe: number; mae: number; gross: number; r: number; qty: number;
}
/** `until`: how long the order held its money; absent when none was sent. */
export type NoFill = { miss: 'EXPIRED' | 'CANCELLED' | 'PAST_LEVEL' | 'COSTS'; level: number; until?: number };
export const filled = (x: Fill | NoFill): x is Fill => 'entry' in x;

/** Shares bought: an equal share of the money, or less when the risk rule gives less (`size` in packages/risk). */
export function quantity(entry: number, stop: number, room = Infinity, m: typeof MONEY | (Omit<typeof MONEY, 'shares' | 'riskPct'> & { shares: number; riskPct: number }) = MONEY): number {
  const spend = Math.min((m.capital * m.leverage) / m.shares, room);
  const risk = (m.capital * m.riskPct) / 100 - 25;
  return Math.max(0, Math.floor(Math.min(spend / entry, risk / (Math.abs(entry - stop) + 0.0006 * entry))));
}

const charges = (side: 'BUY' | 'SELL', qty: number, entry: number, exit: number): number =>
  computeIndianCharges({ style: 'INTRADAY', qty, buyPrice: side === 'BUY' ? entry : exit, sellPrice: side === 'BUY' ? exit : entry }).totalCharges;

/** Where the engine puts the order (`enterEquity`), on the price step; `rest` = it waits there. */
export function orderLevels(x: Setup, cfg: AutoConfig): { rest: boolean; entry: number; stop: number; target: number } | null {
  const dir = x.side === 'BUY' ? 1 : -1;
  const [e, sl] = [Math.round(x.e * 100), Math.round(x.sl * 100)];
  let level = e;
  const rest = shouldRetestEntry(x.id, cfg) && x.atr > 0;
  if (rest) {
    const back = Math.round(e - dir * cfg.retestAtr * x.atr * 100);
    level = back;
    if (x.tr !== null && x.tr > 0) {
      const trig = Math.round((x.tr + dir * 0.05 * x.atr) * 100);
      if ((e - trig) * dir > 0 && (trig - sl) * dir > 0) level = dir === 1 ? Math.max(trig, back) : Math.min(trig, back);
    }
    if ((level - sl) * dir <= 0) return null;
    level = retestLevel(x.side, level, e, sl, cfg.minStopPct);
  }
  const l = levelsOnTick(x.side, { entry: level, stopLoss: sl, target: Math.round(x.tg * 100) }, equityTickPaise(undefined, level));
  return { rest, entry: l.entry / 100, stop: l.stopLoss / 100, target: l.target / 100 };
}

export interface Options {
  /** Minutes a waiting order may live; default as configured. */ waitMin?: number;
  /** Called at each closed bar while an order waits, with the bars since the signal: true = cancel it now. */
  cancel?: (since: readonly Candle[], order: { level: number; stop: number; dir: 1 | -1; setup: Setup }) => boolean;
  /**
   * Do not fill while the price is falling into the order: once it is touched, wait for a 5-minute bar that closes back
   * on the trade's side of it (`green`: and in the trade's direction), then enter at the next open.
   */
  confirm?: 'close' | 'green';
  /** Every cost multiplied, for the stress test. */ costs?: number;
  /** Enter at once at the market instead of waiting. */ atOnce?: boolean;
  room?: number;
}

/** `after`: the day's bars from the one that opens at the signal. */
export function trade(x: Setup, after: readonly Candle[], cfg: AutoConfig, o: Options = {}): Fill | NoFill {
  const plan = orderLevels(x, cfg);
  const dir = x.side === 'BUY' ? 1 : -1;
  if (!plan || after.length === 0) return { miss: 'PAST_LEVEL', level: x.e };
  const rest = plan.rest && !o.atOnce;
  const level = plan.rest && o.atOnce ? x.e : plan.entry;
  const { stop, target } = plan;
  const costs = o.costs ?? 1;
  const midnight = Date.parse(`${x.d}T00:00:00+05:30`);
  const minute = (b: Candle): number => (b.ts - midnight) / 60_000;
  const tick = equityTickPaise(undefined, level * 100) / 100;
  const wait = o.waitMin ?? retestWaitMin(getStrategy(x.id)?.timeframe === '15m' ? 15 : 5, cfg);

  const qty = quantity(level, stop, o.room);
  if (qty * level < 2_000) return { miss: 'COSTS', level };
  const riskRs = Math.abs(level - stop) * qty;
  const [atStop, atTarget] = [charges(x.side, qty, level, stop), charges(x.side, qty, level, target)];
  if (cfg.maxCostPctOfRisk > 0 && ((atStop + level * qty * 0.0004) / riskRs) * 100 > cfg.maxCostPctOfRisk) return { miss: 'COSTS', level };
  if ((Math.abs(target - level) * qty - atTarget) / (riskRs + atStop) < cfg.minNetRewardRisk) return { miss: 'COSTS', level };

  let i = 0;
  let entry = 0;
  let atOpen = true;
  if (!rest) {
    entry = after[0]!.open * (1 + dir * SLIP.market * costs);
    if ((entry - stop) * dir <= 0 || (target - entry) * dir <= 0 || minute(after[0]!) >= SQUARE_OFF) return { miss: 'PAST_LEVEL', level };
  } else {
    let touched = false;
    for (; ; i++) {
      const b = after[i];
      if (o.confirm && i > 0) {
        const p = after[i - 1]!;
        if (((dir > 0 ? p.low : p.high) - level) * dir <= 0) touched = true;
        if ((p.close - stop) * dir <= 0) return { miss: 'CANCELLED', level, until: x.m + i * 5 };
        if (touched && b && minute(b) < 900 && (p.close - level) * dir >= 0 && (o.confirm === 'close' || (p.close - p.open) * dir > 0)) {
          entry = b.open * (1 + dir * SLIP.market * costs);
          if ((entry - stop) * dir <= 0 || (target - entry) * dir <= 0) return { miss: 'PAST_LEVEL', level };
          break;
        }
      }
      if (!b || minute(b) >= x.m + wait || minute(b) >= 900) return { miss: 'EXPIRED', level, until: Math.min(x.m + wait, 900) };
      if (i > 0 && o.cancel?.(after.slice(0, i), { level, stop, dir, setup: x })) return { miss: 'CANCELLED', level, until: minute(b) };
      if (o.confirm) continue;
      if ((b.open - level) * dir <= 0) {
        entry = b.open;
        if ((entry - stop) * dir <= 0) return { miss: 'PAST_LEVEL', level };
        break;
      }
      // Touching the price is not enough to be filled: others are in front in the queue.
      if (((dir > 0 ? b.low : b.high) - level) * dir <= -tick + 1e-9) { entry = level; atOpen = false; break; }
    }
  }
  const risk = Math.abs(level - stop);
  const at = minute(after[i]!);
  let best = entry;
  let worst = entry;
  let cur = stop;
  let exit = entry;
  let out = at;
  let why: Fill['why'] = 'EOD';
  let done = false;
  for (let j = i; j < after.length; j++) {
    const b = after[j]!;
    out = minute(b);
    if (out >= SQUARE_OFF) { exit = b.open * (1 - dir * SLIP.market * costs); done = true; break; }
    const inBar = j === i && !atOpen;
    const [against, inFavour] = dir > 0 ? [b.low, b.high] : [b.high, b.low];
    if ((against - cur) * dir <= 0) {
      const gapped = !inBar && (b.open - cur) * dir < 0;
      exit = (gapped ? b.open : cur) * (1 - dir * SLIP.stop * costs);
      why = cur === stop ? 'STOP' : 'TRAIL';
      worst = dir > 0 ? Math.min(worst, exit) : Math.max(worst, exit);
      done = true;
      break;
    }
    worst = dir > 0 ? Math.min(worst, against) : Math.max(worst, against);
    if (!inBar) {
      if ((inFavour - target) * dir >= 0) { exit = target; why = 'TARGET'; best = target; done = true; break; }
      best = dir > 0 ? Math.max(best, inFavour) : Math.min(best, inFavour);
    } else best = dir > 0 ? Math.max(best, b.close) : Math.min(best, b.close);
    if ((best - entry) * dir >= cfg.trailStartR * risk) {
      const t = best - dir * cfg.trailGapR * risk;
      cur = dir > 0 ? Math.max(cur, t) : Math.min(cur, t);
    }
  }
  if (!done) { const b = after.at(-1)!; exit = b.close * (1 - dir * SLIP.market * costs); out = minute(b) + 5; }
  const gross = ((exit - entry) * dir) / risk;
  return {
    level, entry, at, waited: at - x.m, exit, out, why, mfe: ((best - entry) * dir) / risk, mae: ((worst - entry) * dir) / risk,
    gross, r: gross - (charges(x.side, qty, entry, exit) * costs) / (risk * qty), qty,
  };
}

/** Where the price stood when the signal came, in the trade's own direction: what "it has already gone" is measured with. */
export interface Look {
  /** Move of the day from the open, and from yesterday's close, in daily ATR. */ dayMove: number; fromClose: number;
  /** Today's high – low in daily ATR. */ range: number;
  /** Move over the last 15, 30 and 60 minutes, in 5-minute ATR. */ run3: number; run6: number; run12: number;
  /** Distance from the worst price of the last hour, in ATR: the leg the entry would be joining. */ leg: number;
  /** Straightness of the last hour (1 = one way, 0 = went nowhere). */ straight: number;
  /** High – low of the last 30 minutes in ATR: small = sideways. */ flat6: number;
  /** Bars in a row in the trade's direction, and bars since the day's extreme on that side. */ streak: number; since: number;
  /** Last bar's volume against the 12 before it; its close within its own range, 1 = at the trade's side. */ vol: number; close: number;
  /** Five-day move in daily ATR. */ days5: number;
  /** NIFTY's move from its open in the trade's direction, %. */ nifty: number;
}

export function look(x: Setup, before: readonly Candle[], closes: readonly number[], nifty: readonly Candle[]): Look | null {
  const dir = x.side === 'BUY' ? 1 : -1;
  const midnight = Date.parse(`${x.d}T00:00:00+05:30`);
  const today = before.filter((b) => b.ts > midnight);
  const last = before.at(-1);
  if (!last || today.length === 0 || !(x.atr > 0) || !x.da || closes.length < 6) return null;
  const ago = (n: number): number => before[before.length - 1 - n]?.close ?? before[0]!.close;
  const run = (n: number): number => ((x.e - ago(n)) * dir) / x.atr;
  const hi = Math.max(...today.map((b) => b.high));
  const lo = Math.min(...today.map((b) => b.low));
  const hour = before.slice(-12);
  const half = before.slice(-6);
  const path = hour.slice(1).reduce((a, b, i) => a + Math.abs(b.close - hour[i]!.close), 0);
  let streak = 0;
  for (let i = before.length - 1; i >= 0 && (before[i]!.close - before[i]!.open) * dir > 0; i--) streak++;
  const edge = today.map((b) => (dir > 0 ? b.high : -b.low));
  const vol = before.slice(-13, -1).reduce((a, b) => a + b.volume, 0) / 12;
  const ni = nifty.filter((b) => b.ts > midnight && b.ts + BAR <= midnight + x.m * 60_000);
  const size = last.high - last.low;
  return {
    dayMove: ((x.e - today[0]!.open) * dir) / x.da, fromClose: ((x.e - closes.at(-1)!) * dir) / x.da, range: (hi - lo) / x.da,
    run3: run(3), run6: run(6), run12: run(12), leg: ((x.e - (dir > 0 ? Math.min(...hour.map((b) => b.low)) : Math.max(...hour.map((b) => b.high)))) * dir) / x.atr,
    straight: path > 0 ? ((hour.at(-1)!.close - hour[0]!.close) * dir) / path : 0, flat6: (Math.max(...half.map((b) => b.high)) - Math.min(...half.map((b) => b.low))) / x.atr,
    streak, since: edge.length - 1 - edge.lastIndexOf(Math.max(...edge)), vol: vol > 0 ? last.volume / vol : 1, close: size > 0 ? (dir > 0 ? last.close - last.low : last.high - last.close) / size : 0.5,
    days5: ((x.e - closes.at(-6)!) * dir) / x.da, nifty: ni.length ? ((ni.at(-1)!.close / ni[0]!.open - 1) * 100 * dir) : 0,
  };
}
