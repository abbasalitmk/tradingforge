import { rupeesToPaise } from '@tradeforger/core';
import type { ClaudePlanDecision, ClaudePlanInput } from '@tradeforger/ai';
import { repriceToMarket } from '@tradeforger/strategy';
import { entryOrderStatus, type ClaudeLogEntry } from './engine-unit.ts';
import type { AutoConfig, LiveSetup } from './live.ts';
import type { ManagedPosition } from './trader.ts';

/**
 * Claude's re-planned entries (`claudeReplan`). Claude proposes; this file and
 * `decide` dispose: a plan that misses one limit is dropped, never adjusted to
 * fit, so a wrong number from the model costs a missed trade and nothing else.
 */

/** Widest stop a plan may use, % of price: past it an intraday target is out of reach. */
export const PLAN_MAX_STOP_PCT = 2;
/** Furthest a pullback entry may wait from the live price. */
const MAX_PULLBACK_ATR = 2.5;
const MAX_PULLBACK_PCT = 1;
/** Same setup, when Claude's plan was dropped by a rule: ask again after this long, at most this often a day. */
export const PLAN_RETRY_MS = 10 * 60_000;
export const PLAN_ASKS_PER_SETUP = 4;
/** No answer (a timeout, an API error) is not a "no": ask again this soon, this many times, then wait like any other ask. */
export const PLAN_NO_ANSWER_RETRY_MS = 30_000;
export const PLAN_NO_ANSWER_RETRIES = 2;

/** What one ledger has asked Claude about one setup today. */
export interface PlanAsk {
  readonly nextAt: number;
  readonly count: number;
  /** Asks in a row that got no answer. */
  readonly noAnswer: number;
}

export const planAskDue = (ask: PlanAsk | undefined, now: number): boolean =>
  !ask || (now >= ask.nextAt && ask.count < PLAN_ASKS_PER_SETUP);

/** The record after an ask: a quick retry is not used up as one of the day's asks. */
export function planAsked(before: PlanAsk | undefined, now: number, answered: boolean): PlanAsk {
  const count = before?.count ?? 0;
  const noAnswer = answered ? 0 : (before?.noAnswer ?? 0) + 1;
  if (!answered && noAnswer <= PLAN_NO_ANSWER_RETRIES) return { nextAt: now + PLAN_NO_ANSWER_RETRY_MS, count, noAnswer };
  return { nextAt: now + PLAN_RETRY_MS, count: count + 1, noAnswer: 0 };
}

export interface PlanRefusal { readonly at: number; readonly why: string }

export const setupKey = (s: { readonly symbol: string; readonly side: string; readonly strategyId: string }): string => `${s.symbol}|${s.side}|${s.strategyId}`;

/**
 * Setups Claude looked at today and would not re-plan, from the saved review log.
 * That "no" stands for the day: asked again until it said yes, Claude approved
 * MEESHO 4 minutes and UPL 10 minutes after refusing them, and both hit their stop
 * (24 Dec 2026). The tests behind `claudeReplan` asked once per setup. The second, deeper check
 * (`claudeDoubleCheck`) that does not confirm stands for the day in the same way.
 */
export function planRefusals(
  log: Iterable<Pick<ClaudeLogEntry, 'at' | 'symbol' | 'side' | 'strategyId' | 'verdict' | 'why' | 'plan' | 'second'>>, since: number,
): Map<string, PlanRefusal> {
  const out = new Map<string, PlanRefusal>();
  for (const e of log) {
    if (e.at < since) continue;
    const no = e.plan && e.verdict === 'REJECT' ? { at: e.at, why: e.why }
      : e.second?.verdict && e.second.verdict !== 'CONFIRM' ? { at: e.second.at, why: e.second.why } : null;
    if (!no) continue;
    const key = setupKey(e);
    const known = out.get(key);
    if (!known || no.at < known.at) out.set(key, no);
  }
  return out;
}

type ReplanOrder = Parameters<typeof entryOrderStatus>[0] & Pick<ManagedPosition, 'id' | 'broker' | 'openedAt' | 'aiMeta'>;

/**
 * LIVE entries on Claude's levels since `since` that use up `claudeReplanMaxLive`:
 * filled, or still waiting to fill. An order that expired or was refused gives its
 * place back. `saved` is the journal, which outlives a restart; `current` wins.
 */
export function liveReplansUsed(saved: Iterable<ReplanOrder>, current: Iterable<ReplanOrder>, since: number): number {
  const byId = new Map<string, ReplanOrder>();
  for (const p of saved) byId.set(p.id, p);
  for (const p of current) byId.set(p.id, p);
  return [...byId.values()].filter((p) => {
    if (p.broker !== 'UPSTOX' || !p.aiMeta?.claude?.replanned || p.openedAt < since) return false;
    const { status } = entryOrderStatus(p);
    return status === 'FILLED' || status === 'WAITING';
  }).length;
}

type PlanLimits = ClaudePlanInput['limits'];

/** The numbers a plan must meet, or null when the day's range is unknown and no target can be judged. */
export function planLimits(
  side: 'BUY' | 'SELL',
  price: number,
  atr5m: number | null | undefined,
  dailyAtr: number | null | undefined,
  day: { readonly high: number; readonly low: number } | null | undefined,
  cfg: Pick<AutoConfig, 'minStopPct' | 'minStopDailyAtr' | 'minRewardRisk' | 'maxTargetDailyAtr'>,
): PlanLimits | null {
  if (!(price > 0) || !atr5m || !(atr5m > 0) || !dailyAtr || !(dailyAtr > 0) || !day) return null;
  const reach = dailyAtr * (cfg.maxTargetDailyAtr > 0 ? cfg.maxTargetDailyAtr : 1.25);
  return {
    minStopPct: Math.max(cfg.minStopPct, (cfg.minStopDailyAtr * dailyAtr * 100) / price),
    maxStopPct: PLAN_MAX_STOP_PCT,
    minRewardRisk: cfg.minRewardRisk,
    furthestTarget: side === 'BUY' ? day.low + reach : day.high - reach,
    maxPullback: Math.min(MAX_PULLBACK_ATR * atr5m, (price * MAX_PULLBACK_PCT) / 100),
  };
}

export interface CheckedPlan {
  readonly kind: 'NOW' | 'PULLBACK';
  readonly entry: number;
  readonly stop: number;
  readonly target: number;
  readonly rewardRisk: number;
}

/** Claude's CONFIRM against the limits and the price now: the plan to trade, or why not. */
export function checkClaudePlan(
  plan: Pick<ClaudePlanDecision, 'kind' | 'entry' | 'stop' | 'target' | 'confidence'>,
  side: 'BUY' | 'SELL',
  price: number,
  atr5m: number,
  limits: PlanLimits,
  minConfidence: number,
): { ok: true; plan: CheckedPlan } | { ok: false; reason: string } {
  const no = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });
  const { stop, target } = plan;
  // 23 Dec 2026, 420 replayed setups: plans entering at once made -0.55R (10), pullback plans +0.02R (26).
  if (plan.kind !== 'PULLBACK') return no('plan does not wait for a better price');
  if (![plan.entry, stop, target].every((n) => Number.isFinite(n) && n > 0)) return no('plan has an unusable price');
  if (plan.confidence < minConfidence) return no(`confidence ${plan.confidence} < ${minConfidence}`);
  const dir = side === 'BUY' ? 1 : -1;
  if ((price - stop) * dir <= 0) return no(`price ₹${price.toFixed(2)} is already through the planned stop ₹${stop.toFixed(2)}`);
  if ((target - price) * dir <= 0) return no(`price ₹${price.toFixed(2)} is already past the planned target ₹${target.toFixed(2)}`);

  // Positive: the plan waits for a better price than now.
  const better = (price - plan.entry) * dir;
  const kind = better > 0 ? 'PULLBACK' : 'NOW';
  if (kind === 'PULLBACK' && better > limits.maxPullback + 1e-9) return no(`pullback entry ₹${plan.entry.toFixed(2)} is ₹${better.toFixed(2)} away (max ₹${limits.maxPullback.toFixed(2)})`);
  // A pullback that already came goes in at the live price, which is at least as good.
  const entry = kind === 'PULLBACK' ? plan.entry : price;

  const risk = (entry - stop) * dir;
  if (risk <= 0) return no(`stop ₹${stop.toFixed(2)} is on the wrong side of the entry ₹${entry.toFixed(2)}`);
  const stopPct = (risk / entry) * 100;
  if (stopPct + 1e-9 < limits.minStopPct) return no(`stop ${stopPct.toFixed(2)}% from the entry (min ${limits.minStopPct.toFixed(2)}%)`);
  if (stopPct > limits.maxStopPct) return no(`stop ${stopPct.toFixed(2)}% from the entry (max ${limits.maxStopPct}%)`);
  if ((target - limits.furthestTarget) * dir > 1e-9) return no(`target ₹${target.toFixed(2)} is past what today's range can reach (₹${limits.furthestTarget.toFixed(2)})`);
  const rewardRisk = Math.round((((target - entry) * dir) / risk) * 100) / 100;
  if (rewardRisk < limits.minRewardRisk) return no(`R:R ${rewardRisk.toFixed(2)} < ${limits.minRewardRisk}`);
  return { ok: true, plan: { kind, entry, stop, target, rewardRisk } };
}

/** The setup with Claude's levels, ready for `decide` and the normal entry path. `price`: where the stock trades now. */
export function replannedSetup(s: LiveSetup, p: CheckedPlan, price: number): LiveSetup {
  const { needsClaudeConfirm: _n, confirmFor: _c, contextBlocked: _x, levelsBlocked: _l, ...rest } = s;
  return {
    ...rest,
    entry: p.entry,
    // The chase check measures from the plan, not from the trigger it replaced.
    barCloseEntry: p.entry,
    signalEntry: p.entry,
    stopLoss: p.stop,
    target: p.target,
    rewardRisk: p.rewardRisk,
    votes: s.votes.map((v) => (v.strategyId === s.primaryStrategyId && v.signal
      ? { ...v, signal: { ...v.signal, entry: rupeesToPaise(p.entry), stopLoss: rupeesToPaise(p.stop), target: rupeesToPaise(p.target), indicators: { ...v.signal.indicators, livePrice: price } } }
      : v)),
  };
}

/**
 * Why the setup would be dead at the plan's own entry price, or null. A pullback entry may lie
 * where the engine itself calls the setup failed: back inside the opening range, or on the wrong
 * side of the session VWAP. (31 Dec 2026, OBEROIRLTY: sell planned at 1698.50, opening-range low
 * 1698.10; filled two seconds after "breakdown failed", -0.96R.)
 */
export function planEntryBlocker(s: LiveSetup, p: CheckedPlan): string | null {
  // Entry 0: the check must run even when the plan's entry equals the setup's.
  const at = { ...s, entry: 0, stopLoss: p.stop, target: p.target, signalEntry: s.signalEntry ?? s.entry, barCloseEntry: s.barCloseEntry ?? s.entry };
  const invalid = repriceToMarket(at, p.entry).invalid;
  return invalid ? `at the planned entry the setup has already failed: ${invalid}` : null;
}

/**
 * A re-planned entry goes only with the NIFTY, fades too: `decide` exempts fades from the NIFTY rule,
 * which let a re-planned sell through while the NIFTY was rising (31 Dec 2026, URBANCO, -1.24R).
 */
export function planMarketBlocker(side: LiveSetup['side'], marketSide: LiveSetup['side'] | null | undefined, cfg: Pick<AutoConfig, 'marketFilter'>): string | null {
  if (!cfg.marketFilter || marketSide === side) return null;
  const nifty = marketSide === undefined ? 'direction is unknown' : marketSide === null ? 'has no clear direction' : marketSide === 'BUY' ? 'is rising' : 'is falling';
  return `the NIFTY ${nifty}: a re-planned ${side} needs it on its side`;
}
