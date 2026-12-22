import { type Candle, type Side, istDateKey, istMinutes } from '@tradeforger/core';
import { atr, latest } from '@tradeforger/indicators';
import { dailyTrendSide, getStrategy, type StrategyVote } from '@tradeforger/strategy';

/**
 * Trade plan for one stock: the best intraday and the best swing entry, each
 * with entry, stop and target, chosen from every strategy's signal and weighed
 * by how that strategy actually did on this stock (backtest). Pure: the
 * service feeds it bars and votes, the AI and Claude review come on top.
 * Read-only — nothing here touches the trading engine.
 */

export type PlanStyle = 'INTRADAY' | 'SWING';

export interface EdgeRow {
  readonly strategyId: string;
  readonly trades: number | null;
  readonly winRate: number | null;
  readonly expectancyR: number | null;
  readonly profitFactor: number | null;
}

export interface PlanBacktest {
  readonly trades: number;
  readonly winRatePct: number | null;
  readonly expectancyR: number | null;
  readonly profitFactor: number | null;
  /** STRATEGY: the strategy's own record on this stock; RULE: the next-session trigger rule replayed on this stock. */
  readonly source: 'STRATEGY' | 'RULE';
  readonly days: number | null;
}

export interface PlanCandidate {
  readonly style: PlanStyle;
  /** NOW: a strategy signals at the live price. NEXT_SESSION: a trigger to wait for. */
  readonly kind: 'NOW' | 'NEXT_SESSION';
  readonly side: Side;
  readonly strategyId: string;
  readonly strategyName: string;
  readonly entry: number;
  readonly stop: number;
  readonly target: number;
  readonly rewardRisk: number;
  /** Stop distance, % of entry. */
  readonly riskPct: number;
  /** For NEXT_SESSION plans: the condition to enter, e.g. "Buy above ₹1,245.60". */
  readonly trigger: string | null;
  readonly confidence: number;
  readonly agreeing: number;
  readonly conflicting: number;
  readonly backtest: PlanBacktest | null;
  /** Ranking score (higher is better); `scoreParts` says where it came from. */
  readonly score: number;
  readonly scoreParts: readonly string[];
  readonly reasons: readonly string[];
}

const r2 = (n: number): number => Math.round(n * 100) / 100;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));
const fmt = (n: number): string => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Every firing strategy of one style as a candidate, priced at the live price. Played-out signals are dropped. */
export function candidatesFromVotes(votes: readonly StrategyVote[], style: PlanStyle, ltp: number | null): Omit<PlanCandidate, 'backtest' | 'score' | 'scoreParts'>[] {
  const out: Omit<PlanCandidate, 'backtest' | 'score' | 'scoreParts'>[] = [];
  const firing = votes.filter((v) => v.style === style && v.signal && v.side);
  for (const v of firing) {
    const def = getStrategy(v.strategyId);
    if (def?.voteOnly || def?.fnoOnly) continue;
    const s = v.signal!;
    const long = s.side === 'BUY';
    const stop = s.stopLoss / 100;
    const target = s.target / 100;
    const entry = ltp !== null && ltp > 0 ? ltp : s.entry / 100;
    // Through the stop or past the target already: the trade has played out.
    if (long ? entry <= stop || entry >= target : entry >= stop || entry <= target) continue;
    const risk = Math.abs(entry - stop);
    if (!(risk > 0)) continue;
    out.push({
      style,
      kind: 'NOW',
      side: s.side,
      strategyId: v.strategyId,
      strategyName: v.name,
      entry: r2(entry),
      stop: r2(stop),
      target: r2(target),
      rewardRisk: r2(Math.abs(target - entry) / risk),
      riskPct: r2((risk / entry) * 100),
      trigger: null,
      confidence: v.confidence,
      agreeing: firing.filter((o) => o !== v && o.side === s.side).length,
      conflicting: firing.filter((o) => o.side !== s.side).length,
      reasons: [...s.reasons].slice(0, 4),
    });
  }
  return out;
}

/**
 * Rank a candidate. The backtest on this stock weighs most once it has a real
 * sample (≥ 8 trades); thin records count a little; confidence, agreement and
 * reward:risk break ties. R:R under 1.5 and stops under 0.5% are penalised —
 * the engine's own data says those lose after charges.
 */
export function scoreCandidate(c: Omit<PlanCandidate, 'backtest' | 'score' | 'scoreParts'>, bt: PlanBacktest | null): { score: number; parts: string[] } {
  const parts: string[] = [];
  let score = 0;
  if (bt && bt.trades > 0 && bt.expectancyR !== null) {
    const w = bt.trades >= 8 ? 40 : 15;
    const s = clamp(bt.expectancyR, -1, 1) * w;
    score += s;
    parts.push(`backtest ${bt.expectancyR >= 0 ? '+' : ''}${bt.expectancyR.toFixed(2)}R over ${bt.trades} trades: ${s >= 0 ? '+' : ''}${s.toFixed(1)}`);
    if (bt.trades >= 8 && (bt.profitFactor ?? 0) >= 1.2) {
      score += 5;
      parts.push('profit factor ≥ 1.2: +5');
    }
  } else {
    parts.push('no backtest record on this stock: 0');
  }
  const conf = c.confidence * 0.3;
  score += conf;
  parts.push(`strategy confidence ${c.confidence}: +${conf.toFixed(1)}`);
  if (c.agreeing) {
    score += c.agreeing * 4;
    parts.push(`${c.agreeing} agreeing: +${c.agreeing * 4}`);
  }
  if (c.conflicting) {
    score -= c.conflicting * 6;
    parts.push(`${c.conflicting} against: −${c.conflicting * 6}`);
  }
  const rr = Math.min(c.rewardRisk, 3) * 5;
  score += rr;
  parts.push(`R:R ${c.rewardRisk}: +${rr.toFixed(1)}`);
  if (c.rewardRisk < 1.5) {
    score -= 15;
    parts.push('R:R under 1.5: −15');
  }
  if (c.style === 'INTRADAY' && c.riskPct < 0.5) {
    score -= 10;
    parts.push('stop under 0.5% (inside charges and noise): −10');
  }
  return { score: Math.round(score * 10) / 10, parts };
}

/** Bars grouped by IST session date, oldest first. */
function sessions(bars: readonly Candle[]): Array<{ day: string; bars: Candle[] }> {
  const m = new Map<string, Candle[]>();
  for (const b of bars) {
    const d = istDateKey(new Date(b.ts));
    const list = m.get(d) ?? [];
    list.push(b);
    m.set(d, list);
  }
  return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, list]) => ({ day, bars: list }));
}

const priorDailyAtr = (daily: readonly Candle[], beforeDay: string): number | null =>
  latest(atr(daily.filter((c) => istDateKey(new Date(c.ts)) < beforeDay), 14));

/** Breakout rule levels: through the prior session's extreme in the daily-trend direction. */
export function breakoutLevels(side: Side, prevHigh: number, prevLow: number, dailyAtr: number): { entry: number; stop: number; target: number } {
  const long = side === 'BUY';
  const entry = long ? prevHigh * 1.0005 : prevLow * 0.9995;
  const risk = Math.max(entry * 0.0085, dailyAtr * 0.35);
  return { entry: r2(entry), stop: r2(long ? entry - risk : entry + risk), target: r2(long ? entry + 2 * risk : entry - 2 * risk) };
}

/**
 * Replay the next-session breakout rule on the stock's own 5-min history:
 * each day, side = the daily trend as of the day before; enter when a bar
 * between 09:20 and 14:30 trades through the trigger; exit at the stop (first,
 * when one bar spans both), the target or 15:05. Net of ~0.1% round-trip costs.
 */
export function backtestBreakoutRule(five: readonly Candle[], daily: readonly Candle[]): PlanBacktest {
  const days = sessions(five);
  const rs: number[] = [];
  for (let i = 1; i < days.length; i++) {
    const prev = days[i - 1]!.bars;
    const today = days[i]!;
    const side = dailyTrendSide(daily, today.day);
    const dAtr = priorDailyAtr(daily, today.day);
    if (!side || dAtr === null || prev.length === 0) continue;
    const lv = breakoutLevels(side, Math.max(...prev.map((b) => b.high)), Math.min(...prev.map((b) => b.low)), dAtr);
    const long = side === 'BUY';
    const risk = Math.abs(lv.entry - lv.stop);
    let inTrade = false;
    let result: number | null = null;
    let last: Candle | null = null;
    for (const b of today.bars) {
      const m = istMinutes(new Date(b.ts));
      if (m > 15 * 60 + 5) break;
      last = b;
      if (!inTrade) {
        if (m < 9 * 60 + 20 || m > 14 * 60 + 30) continue;
        if (long ? b.high >= lv.entry : b.low <= lv.entry) inTrade = true; else continue;
      }
      if (long ? b.low <= lv.stop : b.high >= lv.stop) { result = -1; break; }
      if (long ? b.high >= lv.target : b.low <= lv.target) { result = 2; break; }
    }
    if (!inTrade) continue;
    if (result === null && last) result = ((last.close - lv.entry) / risk) * (long ? 1 : -1);
    if (result === null) continue;
    rs.push(result - (lv.entry * 0.001) / risk);
  }
  const wins = rs.filter((r) => r > 0);
  const losses = rs.filter((r) => r <= 0);
  const grossLoss = -losses.reduce((a, r) => a + r, 0);
  return {
    trades: rs.length,
    winRatePct: rs.length ? Math.round((wins.length / rs.length) * 1000) / 10 : null,
    expectancyR: rs.length ? Math.round((rs.reduce((a, r) => a + r, 0) / rs.length) * 1000) / 1000 : null,
    profitFactor: grossLoss > 0 ? Math.round((wins.reduce((a, r) => a + r, 0) / grossLoss) * 100) / 100 : null,
    source: 'RULE',
    days: days.length,
  };
}

/**
 * The plan for the next session when no intraday strategy signals now (market
 * closed, or nothing firing): a breakout through the last session's extreme in
 * the direction of the daily trend. Null when the daily trend is mixed.
 */
export function nextSessionIntraday(
  five: readonly Candle[], daily: readonly Candle[], ltp: number | null,
): Omit<PlanCandidate, 'backtest' | 'score' | 'scoreParts'> | null {
  const days = sessions(five);
  const lastSession = days[days.length - 1];
  if (!lastSession) return null;
  // `daily` must include the last session (see `withSessionBar`): the trend is judged after it.
  const side = dailyTrendSide(daily, `${lastSession.day}~`);
  const dAtr = latest(atr(daily, 14));
  if (!side || dAtr === null) return null;
  const hi = Math.max(...lastSession.bars.map((b) => b.high));
  const lo = Math.min(...lastSession.bars.map((b) => b.low));
  const lv = breakoutLevels(side, hi, lo, dAtr);
  // A trigger more than a day's average range from the price is not a plan for tomorrow.
  if (ltp !== null && Math.abs(lv.entry - ltp) > dAtr) return null;
  const risk = Math.abs(lv.entry - lv.stop);
  return {
    style: 'INTRADAY',
    kind: 'NEXT_SESSION',
    side,
    strategyId: 'SESSION_BREAKOUT',
    strategyName: 'Session breakout with the daily trend',
    entry: lv.entry,
    stop: lv.stop,
    target: lv.target,
    rewardRisk: 2,
    riskPct: r2((risk / lv.entry) * 100),
    trigger: `${side === 'BUY' ? 'Buy above' : 'Sell below'} ${fmt(lv.entry)} (through ${lastSession.day}'s ${side === 'BUY' ? 'high' : 'low'}), between 09:20 and 14:30`,
    confidence: 50,
    agreeing: 0,
    conflicting: 0,
    reasons: [`Daily trend ${side === 'BUY' ? 'up' : 'down'} (close vs EMA20 vs EMA50)`, `Stop 0.35× daily ATR or 0.85%, target 2R`],
  };
}

/**
 * Today's session as a daily bar when the daily series does not have it yet
 * (Upstox publishes the day's daily candle after the close): a stock that fell
 * 6% today must not still read as a daily uptrend.
 */
export function withSessionBar(daily: readonly Candle[], five: readonly Candle[], ltp: number | null): Candle[] {
  const days = sessions(five);
  const last = days[days.length - 1];
  const lastDaily = daily[daily.length - 1];
  if (!last || (lastDaily && istDateKey(new Date(lastDaily.ts)) >= last.day)) return [...daily];
  const b = last.bars;
  return [...daily, {
    ts: new Date(`${last.day}T00:00:00+05:30`).getTime(),
    open: b[0]!.open,
    high: Math.max(...b.map((x) => x.high)),
    low: Math.min(...b.map((x) => x.low)),
    close: ltp ?? b[b.length - 1]!.close,
    volume: b.reduce((a, x) => a + x.volume, 0),
  }];
}

/** Swing breakout levels: through the last daily bar's extreme, stop 1.5× daily ATR, target 2R (3× ATR). */
export function swingLevels(side: Side, lastHigh: number, lastLow: number, dailyAtr: number): { entry: number; stop: number; target: number } {
  const long = side === 'BUY';
  const entry = long ? lastHigh * 1.001 : lastLow * 0.999;
  const risk = 1.5 * dailyAtr;
  return { entry: r2(entry), stop: r2(long ? entry - risk : entry + risk), target: r2(long ? entry + 2 * risk : entry - 2 * risk) };
}

/**
 * Replay the swing breakout rule on daily bars: side = the daily trend before
 * the day; enter when the day trades through the prior day's extreme; exit at
 * the stop (first when one bar spans both), the target, or the 10th day's
 * close. Net of ~0.25% delivery round-trip costs.
 */
export function backtestSwingRule(daily: readonly Candle[]): PlanBacktest {
  const rs: number[] = [];
  for (let i = 60; i < daily.length; i++) {
    const prev = daily[i - 1]!;
    const dayKey = istDateKey(new Date(daily[i]!.ts));
    const side = dailyTrendSide(daily, dayKey);
    const dAtr = latest(atr(daily.slice(0, i), 14));
    if (!side || dAtr === null) continue;
    const lv = swingLevels(side, prev.high, prev.low, dAtr);
    const long = side === 'BUY';
    if (!(long ? daily[i]!.high >= lv.entry : daily[i]!.low <= lv.entry)) continue;
    const risk = Math.abs(lv.entry - lv.stop);
    let result: number | null = null;
    let j = i;
    for (; j < Math.min(daily.length, i + 10); j++) {
      const b = daily[j]!;
      if (long ? b.low <= lv.stop : b.high >= lv.stop) { result = -1; break; }
      if (long ? b.high >= lv.target : b.low <= lv.target) { result = 2; break; }
    }
    if (result === null) {
      if (i + 10 > daily.length) continue; // still open at the end of the data
      result = ((daily[i + 9]!.close - lv.entry) / risk) * (long ? 1 : -1);
    }
    rs.push(result - (lv.entry * 0.0025) / risk);
    i = j; // one position at a time
  }
  const wins = rs.filter((r) => r > 0);
  const grossLoss = -rs.filter((r) => r <= 0).reduce((a, r) => a + r, 0);
  return {
    trades: rs.length,
    winRatePct: rs.length ? Math.round((wins.length / rs.length) * 1000) / 10 : null,
    expectancyR: rs.length ? Math.round((rs.reduce((a, r) => a + r, 0) / rs.length) * 1000) / 1000 : null,
    profitFactor: grossLoss > 0 ? Math.round((wins.reduce((a, r) => a + r, 0) / grossLoss) * 100) / 100 : null,
    source: 'RULE',
    days: daily.length,
  };
}

/** The swing plan when no daily strategy signals: a breakout through the last daily bar in the trend direction. */
export function nextSessionSwing(daily: readonly Candle[], ltp: number | null): Omit<PlanCandidate, 'backtest' | 'score' | 'scoreParts'> | null {
  const last = daily[daily.length - 1];
  if (!last) return null;
  const lastKey = istDateKey(new Date(last.ts));
  const side = dailyTrendSide(daily, `${lastKey}~`);
  const dAtr = latest(atr(daily, 14));
  if (!side || dAtr === null) return null;
  const lv = swingLevels(side, last.high, last.low, dAtr);
  if (ltp !== null && Math.abs(lv.entry - ltp) > dAtr) return null;
  return {
    style: 'SWING',
    kind: 'NEXT_SESSION',
    side,
    strategyId: 'DAILY_BREAKOUT',
    strategyName: 'Daily breakout with the trend',
    entry: lv.entry,
    stop: lv.stop,
    target: lv.target,
    rewardRisk: 2,
    riskPct: r2((Math.abs(lv.entry - lv.stop) / lv.entry) * 100),
    trigger: `${side === 'BUY' ? 'Buy above' : 'Sell below'} ${fmt(lv.entry)} (through ${lastKey}'s ${side === 'BUY' ? 'high' : 'low'}) on a daily close basis; hold up to 10 sessions`,
    confidence: 50,
    agreeing: 0,
    conflicting: 0,
    reasons: [`Daily trend ${side === 'BUY' ? 'up' : 'down'} (close vs EMA20 vs EMA50)`, 'Stop 1.5× daily ATR, target 2R, exit after 10 sessions'],
  };
}

/** Score, rank and keep the best plus two alternatives. */
export function rankCandidates(
  cands: readonly Omit<PlanCandidate, 'backtest' | 'score' | 'scoreParts'>[],
  backtestOf: (c: Omit<PlanCandidate, 'backtest' | 'score' | 'scoreParts'>) => PlanBacktest | null,
): PlanCandidate[] {
  return cands
    .map((c) => {
      const backtest = backtestOf(c);
      const { score, parts } = scoreCandidate(c, backtest);
      return { ...c, backtest, score, scoreParts: parts };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
}
