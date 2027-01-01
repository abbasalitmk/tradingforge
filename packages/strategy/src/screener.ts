import { paiseToRupees, type Candle, type Clock } from '@tradeforger/core';
import { atr, latest, relativeVolume } from '@tradeforger/indicators';
import { analyzeHybrid, repriceToMarket, type HybridOptions, type HybridSetup } from './ensemble.ts';
import { getStrategy } from './catalog.ts';
import { completeBars15 } from './bias.ts';
import { guardSignalStop } from './liquidity.ts';

/** What the coarse stage knows about a stock: one quote, no candles. */
export interface QuoteLite {
  readonly instrumentKey: string;
  readonly symbol: string;
  readonly name: string;
  readonly ltp: number;
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly prevClose: number;
  readonly volume: number;
  /** Best bid and ask from the quote's depth; absent or 0 when one side is empty (pre-open, after hours). */
  readonly bid?: number;
  readonly ask?: number;
  /** Today's exchange price band. */
  readonly upperCircuit?: number;
  readonly lowerCircuit?: number;
}

export interface ScanFilters {
  readonly minPrice?: number;
  readonly maxPrice?: number;
  readonly minVolume?: number;
  /** Day turnover (ltp × volume) in crores of rupees. */
  readonly minTurnoverCr?: number;
  readonly minChangePct?: number;
  readonly maxChangePct?: number;
  /** ATR as % of price, on the setup's own timeframe. */
  readonly minAtrPct?: number;
  readonly maxAtrPct?: number;
  readonly minRvol?: number;
  readonly side?: 'BUY' | 'SELL' | 'ANY';
  readonly style?: 'INTRADAY' | 'SWING' | 'ANY';
  readonly minQuality?: number;
  readonly minRewardRisk?: number;
  readonly strategies?: string[];
  readonly limit?: number;
}

export interface ScanCandidate extends QuoteLite {
  readonly intraday: readonly Candle[];
  readonly daily: readonly Candle[];
}

export interface ScanResult {
  readonly setup: HybridSetup;
  readonly atrPct: number;
  readonly rvol: number | null;
  readonly changePct: number;
  readonly turnoverCr: number;
  readonly ltp: number;
  readonly name: string;
}

const CRORE = 1e7;

export const changePct = (q: QuoteLite): number =>
  q.prevClose > 0 ? ((q.ltp - q.prevClose) / q.prevClose) * 100 : 0;

export const turnoverCr = (q: QuoteLite): number => (q.ltp * q.volume) / CRORE;

/**
 * Coarse stage: quote-only filters over the whole market, then rank by
 * liquidity × movement and keep the top `maxCandidates`.
 *
 * Ranking by turnover × |change| favours stocks that are both tradeable and
 * actually doing something today — the cheapest proxy for "worth fetching
 * candles for". Log turnover keeps two or three mega-caps from crowding out
 * every mid-cap that is moving.
 */
export function prefilter(quotes: readonly QuoteLite[], f: ScanFilters, maxCandidates: number): QuoteLite[] {
  const side: 'BUY' | 'SELL' | 'BOTH' = f.side === 'BUY' ? 'BUY' : f.side === 'SELL' ? 'SELL' : 'BOTH';
  const passed = quotes.filter((q) => {
    if (!(q.ltp > 0)) return false;
    const ch = changePct(q);
    if (f.minPrice !== undefined && q.ltp < f.minPrice) return false;
    if (f.maxPrice !== undefined && q.ltp > f.maxPrice) return false;
    if (f.minVolume !== undefined && q.volume < f.minVolume) return false;
    if (f.minTurnoverCr !== undefined && turnoverCr(q) < f.minTurnoverCr) return false;
    if (f.minChangePct !== undefined && ch < f.minChangePct) return false;
    if (f.maxChangePct !== undefined && ch > f.maxChangePct) return false;
    // Reject 2%/5% surveillance bands and stocks pinned near circuit limits so they never steal scanner slots.
    if (executionBlocker(q, side, 0)) return false;
    return true;
  });
  // Prefer liquid fresh movers (0.5%–6%) over already-exhausted +15%–20% spikes.
  const score = (q: QuoteLite): number => {
    const absCh = Math.abs(changePct(q));
    const moveScore = absCh <= 6 ? 0.25 + absCh : 6.25 + Math.log1p(absCh - 6);
    return Math.log10(1 + turnoverCr(q) * CRORE) * moveScore;
  };
  return passed.sort((a, b) => score(b) - score(a)).slice(0, Math.max(0, maxCandidates));
}

/** Where the LTP sits in the day's range: 0 at the low, 1 at the high. */
export const rangePosition = (q: QuoteLite): number =>
  q.high > q.low ? (q.ltp - q.low) / (q.high - q.low) : 0.5;

/** A day move smaller than this is not a mover; above max is already over-extended for fresh trend entries. */
export const PICK_CHANGE_PCT = { min: 0.4, max: 5.0 } as const;

export interface UniversePickOptions {
  readonly size: number;
  readonly minTurnoverCr: number;
  readonly minPrice?: number;
  readonly maxPrice?: number;
  readonly minChangePct?: number;
  readonly maxChangePct?: number;
  /** The direction traded. BUY keeps stocks a long can work on, SELL ones a short can. */
  readonly side: 'BUY' | 'SELL' | 'BOTH';
  /** IST minutes since midnight (e.g. 565 for 09:25). Scales morning turnover floor proportionally. */
  readonly sessionMinutes?: number;
  /** Widest bid-ask spread kept, % of price; only judged when both sides are quoted. 0 = off. */
  readonly maxSpreadPct?: number;
  /**
   * When true, diversify the picked universe across 3 complementary buckets:
   * Fresh Momentum Movers (~55%), Pre-Breakout Coils (~25%), and Pullback Leaders (~20%)
   * so strategies see quality stocks BEFORE they spike to day highs.
   */
  readonly multiBucket?: boolean;
  /** Widest day range (% of price) a pick may have; default max(7.5, 1.5 × maxChangePct). */
  readonly maxRangePct?: number;
  /**
   * Fill leftover capacity with every other liquid stock, most turnover first,
   * so the strategies see the whole liquid market, not only today's movers.
   */
  readonly fillLiquid?: boolean;
  /**
   * A stock's turnover on a normal day, ₹ crore. From `fromMin` on, one that usually trades `minCr` passes the
   * turnover floor whatever it has traded today. Year, trades that passed every rule: the stocks today's floor leaves
   * out did worse before 09:45 (-0.33R, 170, against -0.12R) and better from 10:00 (+0.02R, 368, against -0.17R).
   */
  readonly usual?: { readonly cr: (instrumentKey: string) => number | undefined; readonly minCr: number; readonly fromMin: number };
}

/** Whether the stock's usual turnover stands in for today's at this minute. */
const usuallyLiquid = (q: QuoteLite, o: UniversePickOptions): boolean =>
  o.usual !== undefined && (o.sessionMinutes ?? 0) >= o.usual.fromMin && (o.usual.cr(q.instrumentKey) ?? 0) >= o.usual.minCr;

/**
 * A price band of 2% or 5% is what NSE gives illiquid and surveillance-listed
 * stocks (ASM/GSM, T2T); liquid names trade on 10–20% bands or none.
 */
export const NARROW_BAND_PCT = 5.5;
/** Closer than this to the circuit the move is heading for, the stock can freeze with no exit. */
export const CIRCUIT_ROOM_PCT = 1.5;

/** Bid-ask spread as % of price, or null when the book has an empty side. */
export const spreadPct = (q: QuoteLite): number | null =>
  q.bid && q.ask && q.bid > 0 && q.ask >= q.bid ? ((q.ask - q.bid) / ((q.ask + q.bid) / 2)) * 100 : null;

/** Why a stock is not safe to trade intraday on execution grounds, or null. */
export function executionBlocker(
  q: QuoteLite,
  side: 'BUY' | 'SELL' | 'BOTH',
  maxSpreadPct = 0,
  opts: { rejectEmptyBook?: boolean } = {},
): string | null {
  if (opts.rejectEmptyBook && q.bid !== undefined && q.ask !== undefined && (q.bid <= 0 || q.ask <= 0)) {
    return 'empty order book (one-sided bid/ask)';
  }
  const sp = spreadPct(q);
  if (maxSpreadPct > 0 && sp !== null && sp > maxSpreadPct) return `spread ${sp.toFixed(2)}% > ${maxSpreadPct}%`;
  if (q.upperCircuit && q.lowerCircuit && q.prevClose > 0) {
    const band = ((q.upperCircuit - q.prevClose) / q.prevClose) * 100;
    if (band > 0 && band <= NARROW_BAND_PCT) return `${band.toFixed(0)}% price band (surveillance / illiquid)`;
    const roomUp = ((q.upperCircuit - q.ltp) / q.ltp) * 100;
    const roomDown = ((q.ltp - q.lowerCircuit) / q.ltp) * 100;
    if (side !== 'SELL' && roomUp < CIRCUIT_ROOM_PCT && changePct(q) > 0) return `${roomUp.toFixed(1)}% below upper circuit`;
    if (side !== 'BUY' && roomDown < CIRCUIT_ROOM_PCT && changePct(q) < 0) return `${roomDown.toFixed(1)}% above lower circuit`;
  }
  return null;
}

const SESSION_OPEN_MIN = 9 * 60 + 15;

/**
 * NSE cumulative intraday volume follows a strong U-curve rather than a flat
 * linear ramp (first 30 min = ~25-30% of day turnover). Scale the full-day
 * turnover floor along that curve so liquid mid-caps qualify early without
 * letting thin names pass in the afternoon.
 */
function effectiveMinTurnoverCr(minTurnoverCr: number, sessionMinutes?: number): number {
  if (sessionMinutes === undefined || sessionMinutes < SESSION_OPEN_MIN) return minTurnoverCr;
  const elapsed = Math.max(0, sessionMinutes - SESSION_OPEN_MIN);
  let factor: number;
  if (elapsed <= 30) factor = 0.15 + (elapsed / 30) * 0.15;        // 09:15–09:45: 15% → 30% (09:25 = 20%)
  else if (elapsed <= 75) factor = 0.30 + ((elapsed - 30) / 45) * 0.20; // 09:45–10:30: 30% → 50%
  else if (elapsed <= 165) factor = 0.50 + ((elapsed - 75) / 90) * 0.30; // 10:30–12:00: 50% → 80%
  else factor = Math.min(1, 0.80 + ((elapsed - 165) / 75) * 0.20);      // 12:00–13:15: 80% → 100%
  return minTurnoverCr * factor;
}

/** Up on the day, above the open, upper half of the range — or the mirror for a short. */
const holdsMove = (q: QuoteLite, side: 'BUY' | 'SELL', minCh: number = PICK_CHANGE_PCT.min): boolean => {
  const ch = changePct(q);
  return side === 'BUY'
    ? ch >= minCh && q.ltp >= q.open && rangePosition(q) >= 0.5
    : -ch >= minCh && q.ltp <= q.open && rangePosition(q) <= 0.5;
};

/** Tight pre-breakout coil: constructive liquidity, narrow intraday range (<2.2%), hugging upper/lower half before expansion. */
const isPreBreakoutCoil = (q: QuoteLite, side: 'BUY' | 'SELL' | 'BOTH'): boolean => {
  const ch = changePct(q);
  const rangePct = q.ltp > 0 ? ((q.high - q.low) / q.ltp) * 100 : 99;
  if (rangePct <= 0 || rangePct > 2.2) return false;
  const rp = rangePosition(q);
  if (side === 'BUY') return ch >= -0.3 && ch <= 1.8 && rp >= 0.45;
  if (side === 'SELL') return ch <= 0.3 && ch >= -1.8 && rp <= 0.55;
  return Math.abs(ch) <= 1.8;
};

/** Constructive intraday pullback leader: liquid stock resting mid-range (0.25–0.70) rather than chasing extremes. */
const isPullbackLeader = (q: QuoteLite, side: 'BUY' | 'SELL' | 'BOTH'): boolean => {
  const ch = changePct(q);
  const rp = rangePosition(q);
  if (rp < 0.25 || rp > 0.72) return false;
  if (side === 'BUY') return ch >= -1.5 && ch <= 2.5;
  if (side === 'SELL') return ch <= 1.5 && ch >= -2.5;
  return Math.abs(ch) <= 2.5;
};

/** Why a stock cannot be picked at all, in plain words, or null when it can. */
export function pickBlocker(q: QuoteLite, o: UniversePickOptions): string | null {
  const maxCh = o.maxChangePct ?? PICK_CHANGE_PCT.max;
  const minTurnCr = effectiveMinTurnoverCr(o.minTurnoverCr, o.sessionMinutes);
  const liveMarketHours = o.sessionMinutes !== undefined && o.sessionMinutes >= SESSION_OPEN_MIN && o.sessionMinutes < 15 * 60 + 30;
  if (!(q.ltp > 0)) return 'no price';
  if (o.minPrice !== undefined && o.minPrice > 0 && q.ltp < o.minPrice) return `price ₹${q.ltp} below ₹${o.minPrice}`;
  if (o.maxPrice !== undefined && o.maxPrice > 0 && q.ltp > o.maxPrice) return `price ₹${q.ltp} above ₹${o.maxPrice}`;
  if (turnoverCr(q) < minTurnCr && !usuallyLiquid(q, o)) return `only ₹${turnoverCr(q).toFixed(1)} Cr traded so far (needs ₹${minTurnCr.toFixed(1)} Cr by now)`;
  if (Math.abs(changePct(q)) > maxCh) return `moved ${changePct(q).toFixed(1)}% today (max ${maxCh}%)`;
  // Skip hyper-volatile news/circuit-whipsaw stocks whose intraday range already exceeded 7.5% (or 1.5x maxCh).
  const maxRangePct = o.maxRangePct ?? Math.max(7.5, maxCh * 1.5);
  const range = ((q.high - q.low) / q.ltp) * 100;
  if (q.high > q.low && range > maxRangePct) return `day range ${range.toFixed(1)}% (max ${maxRangePct}%)`;
  return executionBlocker(q, o.side, o.maxSpreadPct ?? 0, { rejectEmptyBook: liveMarketHours && Boolean(o.multiBucket) });
}

/**
 * The intraday universe for autonomous mode: the day's liquid movers, from
 * one batch-quote pass over the market — no candles.
 *
 * Caps extreme vertical extensions (> 5%) and peaks scoring in the 1.0%–3.5%
 * healthy expansion band so breakout strategies receive fresh setups rather
 * than exhausted +6%–+8% stocks with no remaining ADR room.
 */
export function pickUniverse(quotes: readonly QuoteLite[], o: UniversePickOptions): QuoteLite[] {
  const minCh = o.minChangePct ?? PICK_CHANGE_PCT.min;
  const minTurnCr = effectiveMinTurnoverCr(o.minTurnoverCr, o.sessionMinutes);
  const baseEligible = quotes.filter((q) => pickBlocker(q, o) === null);

  const momentumScore = (q: QuoteLite): number => {
    const absCh = Math.abs(changePct(q));
    const strength = changePct(q) >= 0 ? rangePosition(q) : 1 - rangePosition(q);
    // Sweet spot for fresh intraday expansion is 0.5–3.5%; steeply penalize stretched +4–5% names.
    const moveWeight = absCh <= 3.5 ? absCh : Math.max(0.25, 3.5 - (absCh - 3.5) * 1.5);
    return Math.log10(1 + turnoverCr(q) * CRORE) * moveWeight * (0.5 + strength);
  };

  const movers = baseEligible
    .filter((q) => (o.side === 'BOTH' ? holdsMove(q, 'BUY', minCh) || holdsMove(q, 'SELL', minCh) : holdsMove(q, o.side, minCh)))
    .sort((a, b) => momentumScore(b) - momentumScore(a));

  const targetSize = Math.max(0, o.size);
  if (!o.multiBucket || targetSize === 0) return movers.slice(0, targetSize);

  // Multi-bucket discovery: Fresh Movers (~55%), Pre-Breakout Coils (~25%), Pullback Leaders (~20%).
  const moverQuota = Math.ceil(targetSize * 0.55);
  const coilQuota = Math.ceil(targetSize * 0.25);
  const picked: QuoteLite[] = [];
  const seen = new Set<string>();
  const add = (list: readonly QuoteLite[], maxCount: number) => {
    let added = 0;
    for (const q of list) {
      if (picked.length >= targetSize || added >= maxCount) break;
      if (seen.has(q.instrumentKey)) continue;
      seen.add(q.instrumentKey);
      picked.push(q);
      added++;
    }
  };

  add(movers, moverQuota);

  const coils = baseEligible
    .filter((q) => !seen.has(q.instrumentKey) && turnoverCr(q) >= minTurnCr * 1.2 && isPreBreakoutCoil(q, o.side))
    .sort((a, b) => {
      const rangeA = (a.high - a.low) / a.ltp;
      const rangeB = (b.high - b.low) / b.ltp;
      const scoreA = Math.log10(1 + turnoverCr(a) * CRORE) / Math.max(0.004, rangeA);
      const scoreB = Math.log10(1 + turnoverCr(b) * CRORE) / Math.max(0.004, rangeB);
      return scoreB - scoreA;
    });
  add(coils, coilQuota);

  const pullbacks = baseEligible
    .filter((q) => !seen.has(q.instrumentKey) && turnoverCr(q) >= minTurnCr * 1.3 && isPullbackLeader(q, o.side))
    .sort((a, b) => turnoverCr(b) - turnoverCr(a));
  add(pullbacks, targetSize - picked.length);

  // Fill any remaining capacity with additional fresh movers.
  if (picked.length < targetSize) add(movers, targetSize - picked.length);
  if (o.fillLiquid && picked.length < targetSize) {
    const size = (q: QuoteLite): number => Math.max(turnoverCr(q), usuallyLiquid(q, o) ? o.usual!.cr(q.instrumentKey)! : 0);
    add([...baseEligible].sort((a, b) => size(b) - size(a)), targetSize - picked.length);
  }
  return picked;
}

/**
 * Fine stage: every candidate through the hybrid ensemble, setup-level filters,
 * then rank by quality (ties broken by reward:risk). Mirrors live engine stop-cluster
 * guard and closed-bar -> LTP repricing order for 1-to-1 scanner/live parity.
 */
export function screen(
  candidates: readonly ScanCandidate[],
  f: ScanFilters,
  clock: Clock,
  opts: HybridOptions = {},
): ScanResult[] {
  const out: ScanResult[] = [];
  for (const c of candidates) {
    const { best } = analyzeHybrid(
      { instrumentKey: c.instrumentKey, symbol: c.symbol, intraday: c.intraday, daily: c.daily, clock, ltp: null },
      { ...opts, ...(f.strategies && f.strategies.length ? { strategies: f.strategies } : {}) },
    );
    for (const rawSetup of [best.INTRADAY, best.SWING]) {
      if (!rawSetup) continue;
      // Apply live-parity stop-cluster guard on intraday setups before repricing to live LTP.
      let guarded = rawSetup;
      if (rawSetup.style === 'INTRADAY' && c.intraday.length >= 16) {
        const lead = rawSetup.votes.find((v) => v.strategyId === rawSetup.primaryStrategyId);
        if (lead?.signal) {
          const gSig = guardSignalStop(lead.signal, c.intraday);
          if (gSig !== lead.signal) {
            const [entryRs, stopRs, targetRs] = [gSig.entry, gSig.stopLoss, gSig.target].map(paiseToRupees) as [number, number, number];
            guarded = {
              ...rawSetup,
              stopLoss: stopRs,
              rewardRisk: Math.round((Math.abs(targetRs - entryRs) / Math.abs(entryRs - stopRs)) * 100) / 100,
              votes: rawSetup.votes.map((v) => (v === lead ? { ...v, signal: gSig } : v)),
            };
          }
        }
      }
      const repriced = c.ltp > 0 ? repriceToMarket(guarded, c.ltp) : { setup: guarded, invalid: null };
      const setup: HybridSetup = { ...repriced.setup, invalidReason: repriced.invalid };
      // A setup the market already played out (through its stop or target) is not an opportunity.
      if (setup.invalidReason) continue;
      if (f.style && f.style !== 'ANY' && setup.style !== f.style) continue;
      if (f.side && f.side !== 'ANY' && setup.side !== f.side) continue;
      if (f.minQuality !== undefined && setup.quality < f.minQuality) continue;
      if (f.minRewardRisk !== undefined && setup.rewardRisk < f.minRewardRisk) continue;

      const tf = getStrategy(setup.primaryStrategyId)?.timeframe;
      const bars = setup.style === 'SWING'
        ? c.daily
        : tf === '15m'
          ? completeBars15(c.intraday)
          : c.intraday;
      const a = latest(atr(bars, 14));
      const price = bars[bars.length - 1]?.close ?? c.ltp;
      const atrPct = a !== null && price > 0 ? (a / price) * 100 : 0;
      if (f.minAtrPct !== undefined && atrPct < f.minAtrPct) continue;
      if (f.maxAtrPct !== undefined && atrPct > f.maxAtrPct) continue;
      const rvol = latest(relativeVolume(bars, 20));
      if (f.minRvol !== undefined && (rvol === null || rvol < f.minRvol)) continue;

      out.push({
        setup,
        atrPct: Math.round(atrPct * 100) / 100,
        rvol: rvol !== null ? Math.round(rvol * 100) / 100 : null,
        changePct: Math.round(changePct(c) * 100) / 100,
        turnoverCr: Math.round(turnoverCr(c) * 100) / 100,
        ltp: c.ltp,
        name: c.name,
      });
    }
  }
  out.sort((a, b) => b.setup.quality - a.setup.quality || b.setup.rewardRisk - a.setup.rewardRisk);
  return out.slice(0, f.limit ?? 25);
}
