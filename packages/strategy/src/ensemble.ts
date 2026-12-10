import { type Candle, type Clock, type Side, type Signal, paiseToRupees, rupeesToPaise } from '@tradeforger/core';
import { STRATEGY_CATALOG, getStrategy, type Params, type StrategyDefinition } from './catalog.ts';
import type { OptionWalls } from './profile.ts';
import { completeBars15 } from './bias.ts';

export interface StrategyVote {
  readonly strategyId: string;
  readonly name: string;
  readonly style: 'INTRADAY' | 'SWING';
  /** null = the strategy sees no trade. */
  readonly side: Side | null;
  readonly confidence: number;
  readonly signal: Signal | null;
  readonly reasons: readonly string[];
}

export interface HybridSetup {
  readonly instrumentKey: string;
  readonly symbol: string;
  readonly style: 'INTRADAY' | 'SWING';
  readonly side: Side;
  /** Current executable entry price (LTP when re-priced to live market). */
  readonly entry: number;
  /** Original closed-bar signal close before live re-pricing. */
  readonly barCloseEntry?: number;
  /** Original algorithmic signal trigger price from the strategy (ORB high/low, PDH/PDL, etc.). */
  readonly signalEntry?: number;
  readonly stopLoss: number;
  readonly target: number;
  readonly rewardRisk: number;
  /** Strategy ATR at signal generation, in rupees. */
  readonly atr?: number;
  /** 0-100. See `setupQuality`. */
  readonly quality: number;
  readonly primaryStrategyId: string;
  readonly agreeing: string[];
  readonly conflicting: string[];
  readonly votes: StrategyVote[];
  readonly reasons: string[];
  readonly generatedAt: number;
  /** Set when the live price has already gone through the stop or target: the setup has played out. */
  readonly invalidReason?: string | null;
}

export interface HybridInput {
  readonly instrumentKey: string;
  readonly symbol: string;
  /** 5-minute bars, prior sessions allowed for warmup, oldest first. */
  readonly intraday: readonly Candle[];
  /** Daily bars, oldest first. */
  readonly daily: readonly Candle[];
  readonly clock: Clock;
  /**
   * Live price, when known. Setups are re-priced to it (`repriceToMarket`):
   * daily strategies decide on the last completed close and scanners often
   * hold only closed 5-minute bars, but an order fills at the live price.
   */
  readonly ltp?: number | null;
  /** Option-chain walls, for an F&O underlying with a loaded chain. */
  readonly options?: OptionWalls | null;
}

export interface HybridOptions {
  /** Catalog ids to run. Default: every strategy. */
  readonly strategies?: readonly string[];
  /** Per-strategy params (e.g. the registry's approved versions). Default: each definition's defaults. */
  readonly params?: Readonly<Record<string, Params>>;
  /**
   * Which firing votes may LEAD a setup — e.g. only approved strategies in
   * LIVE, only BUY signals when shorting is off. Votes that may not lead still
   * count as agreement or conflict. When no firing vote qualifies, the
   * strongest leads anyway so the setup (and why it is blocked) stays visible.
   */
  readonly canLead?: (vote: StrategyVote, peers?: readonly StrategyVote[]) => boolean;
  /**
   * Which firing votes count as agreement or conflict. A strategy whose
   * parameters failed validation has shown it loses money; its signal is no
   * confirmation of anything. Default: every vote counts.
   */
  readonly canVote?: (vote: StrategyVote) => boolean;
  /**
   * Among the votes that may lead, prefer these when any fire — e.g. in
   * aggressive PAPER, a vote every LIVE rule accepts over a stronger one LIVE
   * would refuse (a 0.3% stop), so the paper record is evidence LIVE can use.
   */
  readonly preferLead?: (vote: StrategyVote, peers?: readonly StrategyVote[]) => boolean;
  /** Allow intraday strategies across 09:15–15:05 IST (used in PAPER mode). */
  readonly marketHoursEntry?: boolean;
}

/** Each additional strategy on the same side adds this, up to AGREE_CAP. */
export const AGREE_BONUS = 8;
export const AGREE_CAP = 24;
/** Each opposing strategy costs this much, scaled by its confidence relative to the lead. */
export const CONFLICT_PENALTY = 20;
/** An opposing signal within this many points of the lead caps quality at COIN_FLIP_CAP. */
export const COIN_FLIP_MARGIN = 10;
export const COIN_FLIP_CAP = 40;
/** Quality points per unit of reward:risk away from 2:1, clamped to ±RR_ADJ_CAP. */
export const RR_ADJ_PER_UNIT = 5;
export const RR_ADJ_CAP = 10;
/**
 * Stop distance as % of price below which a setup is untradeable: round-trip
 * costs, spread and tick noise are of the same size as the risk, so the
 * position size balloons and the edge is gone. Such setups are capped at
 * UNTRADEABLE_CAP whatever the strategies say.
 */
export const MIN_RISK_PCT: Readonly<Record<'INTRADAY' | 'SWING', number>> = { INTRADAY: 0.2, SWING: 0.75 };
export const UNTRADEABLE_CAP = 30;

const rr = (s: Signal): number => {
  const risk = Math.abs(s.entry - s.stopLoss);
  return risk > 0 ? Math.abs(s.target - s.entry) / risk : 0;
};

/** Strategy family key: collapse correlated 5m/15m pairs (e.g. ORB_SUPERTREND & ORB_SUPERTREND_15M) into one independent family. */
const strategyFamily = (id: string): string => id.replace(/_15M$/i, '');

/**
 * Setup quality for one style.
 *
 *   quality = lead.confidence
 *           + min(AGREE_CAP, AGREE_BONUS × other strategies on the same side)
 *           − Σ CONFLICT_PENALTY × (opposing.confidence / lead.confidence)
 *           + clamp((R:R − 2) × RR_ADJ_PER_UNIT, ±RR_ADJ_CAP)
 *
 * clamped to 0–100, then capped at COIN_FLIP_CAP if any opposing strategy is
 * within COIN_FLIP_MARGIN of the lead's confidence. Independent strategies
 * agreeing is evidence; comparably strong strategies disagreeing means the
 * market is not telling us anything, and no setup beats a coin flip.
 */
export function setupQuality(lead: Signal, agreeing: readonly Signal[], opposing: readonly Signal[]): number {
  let q = lead.confidence;
  q += Math.min(AGREE_CAP, AGREE_BONUS * agreeing.length);
  for (const o of opposing) q -= CONFLICT_PENALTY * (o.confidence / Math.max(1, lead.confidence));
  q += Math.max(-RR_ADJ_CAP, Math.min(RR_ADJ_CAP, (rr(lead) - 2) * RR_ADJ_PER_UNIT));
  q = Math.max(0, Math.min(100, Math.round(q)));
  if (opposing.some((o) => o.confidence >= lead.confidence - COIN_FLIP_MARGIN)) q = Math.min(q, COIN_FLIP_CAP);
  return q;
}

/**
 * Evaluate all selected strategies on one instrument's candles without yet picking
 * a leader. Pure and deterministic for a given candle snapshot — callers on closed
 * 5-minute bars can cache these votes between bar closes and re-run only the cheap
 * leader selection + live-LTP repricing (`selectHybridBest`) every tick/cycle.
 */
export function evaluateHybridVotes(
  input: Omit<HybridInput, 'ltp'>,
  opts: Pick<HybridOptions, 'strategies' | 'params' | 'marketHoursEntry'> = {},
): StrategyVote[] {
  const defs: StrategyDefinition[] = opts.strategies && opts.strategies.length > 0
    ? STRATEGY_CATALOG.filter((d) => opts.strategies!.includes(d.id))
    : STRATEGY_CATALOG;

  // Resample 5m → 15m once per instrument instead of repeating for every 15m strategy.
  let bars15: readonly Candle[] | null = null;
  const get15m = (): readonly Candle[] => (bars15 ??= completeBars15(input.intraday));

  return defs.map((def) => {
    const candles = def.timeframe === '1d'
      ? input.daily
      : def.timeframe === '15m'
        ? get15m()
        : input.intraday;
    let signal: Signal | null = null;
    if (candles.length > 0) {
      signal = def.create(opts.params?.[def.id]).evaluate({
        instrumentKey: input.instrumentKey,
        symbol: input.symbol,
        candles,
        higherTf: def.timeframe !== '1d' ? input.daily : [],
        clock: input.clock,
        ...(def.timeframe !== '1d' && input.options ? { options: input.options } : {}),
        ...(def.timeframe !== '1d' && opts.marketHoursEntry ? { marketHoursEntry: true } : {}),
      });
    }
    return {
      strategyId: def.id,
      name: def.name,
      style: def.style,
      side: signal?.side ?? null,
      confidence: signal?.confidence ?? 0,
      signal,
      reasons: signal?.reasons ?? [],
    };
  });
}

/**
 * Pick the lead INTRADAY and SWING setups from pre-computed `votes`, applying live
 * `canLead` / `canVote` gates and optional `ltp` repricing.
 */
export function selectHybridBest(
  input: Pick<HybridInput, 'instrumentKey' | 'symbol' | 'clock' | 'ltp' | 'options'>,
  votes: StrategyVote[],
  opts: Pick<HybridOptions, 'canLead' | 'canVote' | 'preferLead'> = {},
): { votes: StrategyVote[]; best: { INTRADAY: HybridSetup | null; SWING: HybridSetup | null } } {
  const bestFor = (style: 'INTRADAY' | 'SWING'): HybridSetup | null => {
    const firing = votes.filter((v) => v.style === style && v.signal !== null);
    if (firing.length === 0) return null;
    // Otherwise a stronger vote that could never be traded (an unapproved
    // strategy in LIVE, a short when shorting is off) hides one that could.
    const peerPool = opts.canVote ? firing.filter(opts.canVote) : firing;
    // A vote-only strategy (no structural trigger of its own) can agree or disagree, never lead.
    const leadable = firing.filter((v) => !getStrategy(v.strategyId)?.voteOnly);
    if (leadable.length === 0) return null;
    const leaders = opts.canLead ? leadable.filter((v) => opts.canLead!(v, peerPool)) : leadable;
    const pool = leaders.length > 0 ? leaders : leadable;
    const preferred = opts.preferLead ? pool.filter((v) => opts.preferLead!(v, peerPool)) : [];
    const lead = (preferred.length > 0 ? preferred : pool).reduce((a, b) => (b.confidence > a.confidence ? b : a));
    const ls = lead.signal!;
    const leadDef = getStrategy(lead.strategyId);
    const leadFamily = strategyFamily(lead.strategyId);
    const voters = opts.canVote ? firing.filter((v) => v === lead || opts.canVote!(v)) : firing;
    const agreeing = voters.filter((v) => v !== lead && v.side === lead.side);
    const opposing = voters.filter((v) => v.side !== lead.side);
    // Deduplicate agreeing votes by strategy family so 5m/15m twins never double-count +8 agreement.
    const seenFamilies = new Set<string>([leadFamily]);
    const uniqueAgreeingSignals: Signal[] = [];
    for (const v of agreeing) {
      const fam = strategyFamily(v.strategyId);
      if (!seenFamilies.has(fam) && v.signal) {
        seenFamilies.add(fam);
        uniqueAgreeingSignals.push(v.signal);
      }
    }
    // Counter-trend overbought fades (BB_RSI_REVERSION, FAILED_BREAKOUT_TRAP, OI_WALL_REVERSAL)
    // should not trigger COIN_FLIP_CAP = 40 against a genuine trend breakout.
    const effectiveOpposingSignals = !leadDef?.counterTrend
      ? opposing.filter((v) => !getStrategy(v.strategyId)?.counterTrend).map((v) => v.signal!)
      : opposing.map((v) => v.signal!);
    const riskPct = (Math.abs(ls.entry - ls.stopLoss) / ls.entry) * 100;
    const minRisk = style === 'INTRADAY' && (input.instrumentKey.startsWith('NSE_FO|') || input.options != null)
      ? 0.05
      : MIN_RISK_PCT[style];
    const tooTight = riskPct < minRisk;
    let quality = setupQuality(ls, uniqueAgreeingSignals, effectiveOpposingSignals);
    if (tooTight) quality = Math.min(quality, UNTRADEABLE_CAP);
    const origEntry = paiseToRupees(ls.entry);
    const triggerPrice = ls.indicators?.['triggerPrice']
      ?? (ls.side === 'BUY' ? ls.indicators?.['channelHigh'] : ls.indicators?.['channelLow'])
      ?? (ls.side === 'BUY' ? ls.indicators?.['orbHigh'] : ls.indicators?.['orbLow'])
      ?? origEntry;
    return {
      instrumentKey: input.instrumentKey,
      symbol: input.symbol,
      style,
      side: ls.side,
      entry: origEntry,
      barCloseEntry: origEntry,
      signalEntry: triggerPrice,
      stopLoss: paiseToRupees(ls.stopLoss),
      target: paiseToRupees(ls.target),
      rewardRisk: Math.round(rr(ls) * 100) / 100,
      ...(ls.atr > 0 ? { atr: ls.atr } : {}),
      quality,
      primaryStrategyId: lead.strategyId,
      agreeing: agreeing.map((v) => v.strategyId),
      conflicting: opposing.map((v) => v.strategyId),
      votes: votes.filter((v) => v.style === style),
      reasons: [
        `${lead.name}: ${ls.reasons.join('; ')}`,
        ...agreeing.map((v) => `confirmed by ${v.name}`),
        ...opposing.map((v) => `contradicted by ${v.name} (${v.side} ${v.confidence})`),
        ...(tooTight ? [`stop only ${riskPct.toFixed(2)}% from entry — inside costs and noise (min ${MIN_RISK_PCT[style]}%)`] : []),
      ],
      generatedAt: input.clock.ms(),
    };
  };

  const live = (s: HybridSetup | null): HybridSetup | null => {
    if (!s || input.ltp === undefined || input.ltp === null) return s;
    const { setup, invalid } = repriceToMarket(s, input.ltp);
    return { ...setup, invalidReason: invalid };
  };
  return { votes, best: { INTRADAY: live(bestFor('INTRADAY')), SWING: live(bestFor('SWING')) } };
}

/**
 * Run several independent strategies on one instrument and combine them.
 *
 * Every strategy votes on its own timeframe (5-min or daily). Per style, the
 * highest-confidence signal leads; the others either corroborate it or argue
 * against it. Pure and deterministic: same candles, same clock, same answer —
 * which is what lets the 2-second live loop, the scanner and the tests all
 * share it.
 */
export function analyzeHybrid(
  input: HybridInput,
  opts: HybridOptions = {},
): { votes: StrategyVote[]; best: { INTRADAY: HybridSetup | null; SWING: HybridSetup | null } } {
  const votes = evaluateHybridVotes(input, opts);
  return selectHybridBest(input, votes, opts);
}

/**
 * Re-price a setup to the live market.
 *
 * Entry moves to the LTP; the stop and target stay where the strategy put them
 * (they are structural levels), so R:R shows what would actually be traded — a
 * move toward the target shrinks it, and an R:R floor does the rest. A price
 * already through either level means the setup has played out and must not be
 * entered at all.
 */
export function repriceToMarket(s: HybridSetup, ltp: number): { setup: HybridSetup; invalid: string | null } {
  const signalEntry = s.signalEntry ?? s.entry;
  const barCloseEntry = s.barCloseEntry ?? s.entry;
  if (!(ltp > 0) || ltp === s.entry) return { setup: { ...s, signalEntry, barCloseEntry }, invalid: null };
  const long = s.side === 'BUY';
  const fmt = (n: number) => `₹${n.toFixed(2)}`;
  if (long ? ltp <= s.stopLoss : ltp >= s.stopLoss) {
    return { setup: { ...s, signalEntry, barCloseEntry }, invalid: `price ${fmt(ltp)} already through stop ${fmt(s.stopLoss)}` };
  }
  if (long ? ltp >= s.target : ltp <= s.target) {
    return { setup: { ...s, signalEntry, barCloseEntry }, invalid: `price ${fmt(ltp)} already past target ${fmt(s.target)}` };
  }
  // Microstructure invalidation: if live LTP already fell back inside an ORB
  // opening range or crossed to the wrong side of session VWAP after the bar
  // closed on the trend side, the breakout / trend entry has already failed.
  if (s.style === 'INTRADAY') {
    const leadSig = s.votes.find((v) => v.strategyId === s.primaryStrategyId)?.signal;
    const ind = leadSig?.indicators;
    if (ind) {
      if (s.primaryStrategyId.startsWith('ORB_')) {
        const orbHigh = ind['orbHigh'];
        const orbLow = ind['orbLow'];
        if (long && orbHigh && orbHigh > 0 && ltp <= orbHigh) {
          return { setup: { ...s, signalEntry, barCloseEntry }, invalid: `breakout failed — price ${fmt(ltp)} fell back inside opening range (ORH ${fmt(orbHigh)})` };
        }
        if (!long && orbLow && orbLow > 0 && ltp >= orbLow) {
          return { setup: { ...s, signalEntry, barCloseEntry }, invalid: `breakdown failed — price ${fmt(ltp)} climbed back inside opening range (ORL ${fmt(orbLow)})` };
        }
      }
      const leadDef = getStrategy(s.primaryStrategyId);
      const vw = ind['vwap'];
      if (!leadDef?.counterTrend && vw && vw > 0) {
        if (long && barCloseEntry > vw && ltp < vw) {
          return { setup: { ...s, signalEntry, barCloseEntry }, invalid: `trend invalidated — price ${fmt(ltp)} slipped below session VWAP ${fmt(vw)}` };
        }
        if (!long && barCloseEntry < vw && ltp > vw) {
          return { setup: { ...s, signalEntry, barCloseEntry }, invalid: `trend invalidated — price ${fmt(ltp)} climbed above session VWAP ${fmt(vw)}` };
        }
      }
    }
  }
  const rewardRisk = Math.round((Math.abs(s.target - ltp) / Math.abs(ltp - s.stopLoss)) * 100) / 100;
  const entryPaise = rupeesToPaise(ltp);
  const votes = s.votes.map((v) => (v.strategyId === s.primaryStrategyId && v.signal
    ? { ...v, signal: { ...v.signal, entry: entryPaise } }
    : v));
  // Material moves only: a few paise of drift on a forming bar is not news.
  const moved = Math.abs(ltp - signalEntry) / signalEntry >= 0.001;
  return {
    setup: {
      ...s,
      entry: ltp,
      barCloseEntry,
      signalEntry,
      rewardRisk,
      votes,
      reasons: moved ? [...s.reasons, `entry re-priced from trigger ${fmt(signalEntry)} (signal close) to live market ${fmt(ltp)}`] : s.reasons,
    },
    invalid: null,
  };
}
