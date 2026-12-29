import { type Paise, type Side, type Signal, istDateKey, paiseToRupees, rupeesToPaise } from '@tradeforger/core';
import type { ChainAnalytics, OptionChain } from './chain.ts';
import { daysToExpiry, type DerivativeContract } from './contracts.ts';
import { DEFAULT_STRIKE_PARAMS, pickStrike, type StrikeParams } from './select.ts';

export interface OptionPlanParams {
  readonly strike: StrikeParams;
  /** Never risk more than this share of the premium on one trade. */
  readonly maxPremiumLossPct: number;
  /** A stop tighter than this is inside the premium's own noise. */
  readonly minPremiumLossPct: number;
  readonly minRewardRisk: number;
  /** Buying volatility above this is paying for fear that may not pay out. */
  readonly maxIv: number;
  /** |theta| per day as % of premium. Above this, decay outruns the setup. */
  readonly maxThetaPctPerDay: number;
  /** Chain bias this far against the trade vetoes it outright. */
  readonly vetoBiasScore: number;
  /** Trail the stop at the initial risk distance (exchange-side). */
  readonly trail: boolean;
}

export const DEFAULT_OPTION_PLAN: OptionPlanParams = {
  strike: DEFAULT_STRIKE_PARAMS,
  maxPremiumLossPct: 35,
  minPremiumLossPct: 10,
  minRewardRisk: 1.5,
  maxIv: 60,
  maxThetaPctPerDay: 12,
  vetoBiasScore: 50,
  trail: true,
};

/**
 * The smallest stop on the underlying, % of its price, that is still worth `minPremiumLossPct` of the option it would
 * buy (delta only; `planOption` prices it exactly). Null without a usable strike: then only `planOption` judges.
 */
export function minUnderlyingStopPct(chain: OptionChain, side: Side, p: OptionPlanParams = DEFAULT_OPTION_PLAN): number | null {
  const picked = pickStrike(chain, side === 'BUY' ? 'CE' : 'PE', p.strike);
  if (!picked.ok || !(chain.spot > 0)) return null;
  const premium = picked.pick.quote.ask ?? picked.pick.quote.ltp;
  const delta = picked.pick.delta ?? 0.5;
  return premium && premium > 0 && delta > 0 ? (p.minPremiumLossPct * premium) / (delta * chain.spot) : null;
}

/** A fully specified derivative trade. Prices are the CONTRACT's, not the underlying's. */
export interface FnoPlan {
  readonly contract: DerivativeContract;
  /** Order side. Always BUY for options: this system never writes options. */
  readonly side: Side;
  readonly entry: Paise;
  readonly stopLoss: Paise;
  readonly target: Paise;
  readonly trailingGap: Paise | null;
  readonly delta: number | null;
  readonly iv: number | null;
  readonly thetaPctPerDay: number | null;
  readonly spreadPct: number | null;
  readonly confidence: number;
  readonly reasons: readonly string[];
  readonly flags: readonly string[];
}

export type PlanResult = { ok: true; plan: FnoPlan } | { ok: false; reasons: string[] };

const floorTick = (x: number, tick: number): number => Math.floor(x / tick + 1e-9) * tick;
const ceilTick = (x: number, tick: number): number => Math.ceil(x / tick - 1e-9) * tick;
const r2 = (x: number): number => Math.round(x * 100) / 100;

/**
 * Option intraday time-stop runway in minutes, scaled by DTE and strategy bar size.
 * Low-theta monthly options (≥10 DTE) need ≥60–75m of runway rather than a 30m
 * guillotine; mid-DTE (5–9) get 45–60m; high-theta near-expiry (<5 DTE) keep 30–45m.
 */
export function optionTimeStopMinutes(baseTimeStopMin: number, tfMin: 5 | 15, dte: number): number | null {
  if (!(baseTimeStopMin > 0)) return null;
  const floor = dte >= 10
    ? (tfMin === 15 ? 75 : 60)
    : dte >= 5
      ? (tfMin === 15 ? 60 : 45)
      : (tfMin === 15 ? 45 : 30);
  return Math.max(baseTimeStopMin, floor);
}

/** Standard normal CDF (Abramowitz & Stegun 7.1.26, max error < 1.5e-7). */
function normCdf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * ax);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
  return 0.5 * (1 + sign * y);
}

/** Black-Scholes-Merton European option price (strictly monotonic in spot, handles large stops cleanly). */
export function bsmPrice(
  spot: number, strike: number, tYears: number, r: number, sigma: number, type: 'CE' | 'PE',
): number {
  if (!(spot > 0) || !(strike > 0)) return 0;
  if (!(tYears > 1e-6) || !(sigma > 1e-4)) {
    return type === 'CE' ? Math.max(0, spot - strike) : Math.max(0, strike - spot);
  }
  const sqrtT = Math.sqrt(tYears);
  const d1 = (Math.log(spot / strike) + (r + 0.5 * sigma * sigma) * tYears) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;
  const disc = Math.exp(-r * tYears);
  return type === 'CE'
    ? Math.max(0, spot * normCdf(d1) - strike * disc * normCdf(d2))
    : Math.max(0, strike * disc * normCdf(-d2) - spot * normCdf(-d1));
}

/** Re-anchor an option plan's entry/stop/target to a freshly fetched live premium while preserving risk/reward ratios. */
export function reanchorOptionPlan(plan: FnoPlan, livePremiumRs: number): FnoPlan {
  if (plan.contract.instrumentType === 'FUT' || !(livePremiumRs > 0)) return plan;
  const oldEntry = paiseToRupees(plan.entry);
  if (!(oldEntry > 0) || Math.abs(livePremiumRs - oldEntry) / oldEntry < 0.005) return plan;
  const tick = plan.contract.tickSize > 0 ? plan.contract.tickSize : 0.05;
  const riskPct = (oldEntry - paiseToRupees(plan.stopLoss)) / oldEntry;
  const rewardPct = (paiseToRupees(plan.target) - oldEntry) / oldEntry;
  const entry = ceilTick(livePremiumRs, tick);
  const stopLoss = floorTick(Math.max(tick, entry * (1 - riskPct)), tick);
  const target = floorTick(entry * (1 + rewardPct), tick);
  if (stopLoss >= entry || target <= entry) return plan;
  const trailingGap = plan.trailingGap !== null ? rupeesToPaise(ceilTick(entry - stopLoss, tick)) : null;
  return {
    ...plan,
    entry: rupeesToPaise(entry),
    stopLoss: rupeesToPaise(stopLoss),
    target: rupeesToPaise(target),
    trailingGap,
  };
}

/**
 * Turn a directional signal on the underlying into a long CE (bullish) or long
 * PE (bearish).
 *
 * Premium levels come from the underlying's stop/target distances through
 * delta and gamma — premium moves ≈ Δ·m + ½Γ·m² — then the stop is clamped to
 * a band of the premium. Both clamps are about honesty: a 70% premium stop is
 * a different trade from the one the signal described, and a 3% one is noise.
 *
 * Long options only. Maximum loss is the premium paid, so a gap through the
 * stop cannot cost more than the position — the property that makes options
 * the safer way for an autonomous system to express a view. Writing options
 * has unbounded loss and is deliberately not offered.
 */
export function planOption(
  signal: Signal,
  chain: OptionChain,
  analytics: ChainAnalytics,
  resolve: (strike: number, type: 'CE' | 'PE') => DerivativeContract | null,
  p: OptionPlanParams = DEFAULT_OPTION_PLAN,
  /**
   * `recordOnly` (aggressive PAPER): the judgement vetoes — chain bias
   * against the view, IV and theta ceilings — become flags instead of
   * rejections (`CHAIN_BIAS_VETO`, `IV_ABOVE_CEILING`, `THETA_ABOVE_CEILING`),
   * so paper still trades and records them. Liquidity, spread, contract and
   * reward:risk stay hard rejections.
   */
  opts: { readonly recordOnly?: boolean } = {},
): PlanResult {
  const long = signal.side === 'BUY';
  const type = long ? 'CE' : 'PE';
  const vetoFlags: string[] = [];

  // Vet against chain positioning before doing any work.
  const against = long ? -analytics.biasScore : analytics.biasScore;
  if (against >= p.vetoBiasScore) {
    const why = `option chain strongly ${analytics.bias} (${analytics.biasScore}) against a ${long ? 'bullish' : 'bearish'} signal`;
    if (!opts.recordOnly) return { ok: false, reasons: [why] };
    vetoFlags.push('CHAIN_BIAS_VETO');
  }

  const picked = pickStrike(chain, type, p.strike);
  if (!picked.ok) return { ok: false, reasons: picked.reasons.map((r) => `${type} ${r}`) };
  const { row, quote, delta, spreadPct } = picked.pick;

  const contract = resolve(row.strike, type);
  if (!contract) return { ok: false, reasons: [`no ${type} ${row.strike} contract for ${chain.expiry} in the master`] };
  const tick = contract.tickSize;

  const reasons: string[] = [];
  const flags: string[] = [...vetoFlags];

  if (quote.iv !== null && quote.iv > p.maxIv) {
    if (!opts.recordOnly) return { ok: false, reasons: [`IV ${quote.iv.toFixed(1)}% above ${p.maxIv}% ceiling`] };
    flags.push('IV_ABOVE_CEILING');
  }

  const premium = ceilTick(quote.ask ?? quote.ltp!, tick);
  const thetaPct = quote.theta !== null ? (Math.abs(quote.theta) / premium) * 100 : null;
  if (thetaPct !== null && thetaPct > p.maxThetaPctPerDay) {
    if (!opts.recordOnly) return { ok: false, reasons: [`theta ${thetaPct.toFixed(1)}%/day of premium above ${p.maxThetaPctPerDay}%`] };
    flags.push('THETA_ABOVE_CEILING');
  }

  const entryU = paiseToRupees(signal.entry);
  const risk = Math.abs(entryU - paiseToRupees(signal.stopLoss));
  const reward = Math.abs(paiseToRupees(signal.target) - entryU);
  // Without greeks, assume ATM-like behaviour rather than refusing outright.
  const d = delta ?? 0.5;
  if (delta === null) flags.push('NO_GREEKS');

  // BUG FIX (B9): replace quadratic Taylor expansion (which bends upward into a gain on
  // large adverse stops!) with exact Black-Scholes-Merton repricing + intraday theta & mild IV stress.
  let modelStop: number;
  let modelTarget: number;
  if (quote.iv !== null && quote.iv > 0 && chain.spot > 0) {
    const sigma = quote.iv / 100;
    const dte = chain.fetchedAt > 86_400_000
      ? Math.max(0.5, daysToExpiry(chain.expiry, istDateKey(new Date(chain.fetchedAt))))
      : 5;
    const tNow = dte / 365;
    const tHold = Math.max(1 / 3650, (dte - 2 / 24) / 365); // ~2-hour intraday hold theta decay
    const rRate = 0.065;
    const spotAtStop = Math.max(1, chain.spot + (long ? -risk : risk));
    const spotAtTarget = Math.max(1, chain.spot + (long ? reward : -reward));
    const bsmNow = bsmPrice(chain.spot, row.strike, tNow, rRate, sigma, type);
    const bsmStop = bsmPrice(spotAtStop, row.strike, tHold, rRate, sigma, type);
    const bsmTarget = bsmPrice(spotAtTarget, row.strike, tHold, rRate, Math.max(0.05, sigma - 0.005), type);
    modelStop = Math.max(tick, premium + (bsmStop - bsmNow));
    modelTarget = Math.max(premium + tick, premium + (bsmTarget - bsmNow));
  } else {
    // Monotonic delta fallback when IV is absent: adverse moves always reduce option value.
    const g = Math.min(quote.gamma ?? 0, d / Math.max(1, risk * 2));
    modelStop = Math.max(tick, premium - d * risk);
    modelTarget = premium + d * reward + 0.5 * g * reward * reward;
  }

  const maxStop = premium * (1 - p.minPremiumLossPct / 100);   // tightest allowed
  const minStop = premium * (1 - p.maxPremiumLossPct / 100);   // widest allowed
  const stopLoss = floorTick(Math.min(maxStop, Math.max(minStop, modelStop)), tick);
  if (modelStop < minStop) flags.push('STOP_CLAMPED_TO_MAX_LOSS');
  // The share's own stop is worth less than the option's noise: the stop would be stretched and the target not. Such
  // trades lost in PAPER (-0.39R, 36) and in both halves of a 115-session test (29 Dec 2026).
  if (modelStop > maxStop) {
    const worth = ((premium - modelStop) / premium) * 100;
    return { ok: false, reasons: [`too small a move for an option: the stop is worth ${worth.toFixed(1)}% of the premium (min ${p.minPremiumLossPct}%)`] };
  }

  const target = floorTick(modelTarget, tick);
  const premiumRisk = premium - stopLoss;
  if (stopLoss <= 0 || premiumRisk <= 0) {
    return { ok: false, reasons: ['premium too small to place a stop below it'] };
  }
  const rr = (target - premium) / premiumRisk;
  if (rr < p.minRewardRisk) {
    return { ok: false, reasons: [`premium reward:risk ${rr.toFixed(2)} below ${p.minRewardRisk}`] };
  }

  reasons.push(
    `${type} ${row.strike} ${chain.expiry}: Δ ${delta !== null ? delta.toFixed(2) : 'n/a'}, premium ₹${premium.toFixed(2)}`,
    `premium SL ₹${stopLoss.toFixed(2)} / target ₹${target.toFixed(2)} (R:R ${rr.toFixed(2)})`,
  );

  // Walls between here and the target cap the move the premium needs.
  const spotTarget = chain.spot + (long ? reward : -reward);
  if (long && analytics.callWall > chain.spot && analytics.callWall < spotTarget) {
    flags.push(`CALL_WALL_${analytics.callWall}_BEFORE_TARGET`);
  }
  if (!long && analytics.putWall < chain.spot && analytics.putWall > spotTarget) {
    flags.push(`PUT_WALL_${analytics.putWall}_BEFORE_TARGET`);
  }

  let confidence = signal.confidence;
  if (against <= -20) {
    confidence += 10;
    reasons.push(`chain bias ${analytics.bias} (${analytics.biasScore}) agrees`);
  } else if (against >= 20) {
    confidence -= 10;
    flags.push(`CHAIN_BIAS_${analytics.bias}`);
  }
  confidence -= 5 * flags.filter((f) => f !== 'NO_GREEKS').length;

  const trailingGap = p.trail ? rupeesToPaise(ceilTick(premiumRisk, tick)) : null;

  return {
    ok: true,
    plan: {
      contract,
      side: 'BUY',
      entry: rupeesToPaise(premium),
      stopLoss: rupeesToPaise(stopLoss),
      target: rupeesToPaise(target),
      trailingGap,
      delta: delta !== null ? r2(delta) : null,
      iv: quote.iv,
      thetaPctPerDay: thetaPct !== null ? r2(thetaPct) : null,
      spreadPct: spreadPct !== null ? r2(spreadPct) : null,
      confidence: Math.max(0, Math.min(100, Math.round(confidence))),
      reasons,
      flags,
    },
  };
}

/**
 * A futures trade carrying the signal's own levels across the basis.
 *
 * When the signal was computed on the future itself (index underlyings), the
 * basis is zero. For a stock signal read off the cash market, every level is
 * shifted by (future − spot) so the stop and target keep their distances.
 * Unlike a long option, a futures loss is NOT capped by the stop: a gap goes
 * straight through it. That is why futures are opt-in.
 */
export function planFuture(signal: Signal, contract: DerivativeContract, futureLtp: number, signalLtp: number): PlanResult {
  const basis = futureLtp - signalLtp;
  const tick = contract.tickSize;
  const shift = (p: Paise): Paise => rupeesToPaise(floorTick(paiseToRupees(p) + basis, tick));
  return {
    ok: true,
    plan: {
      contract,
      side: signal.side,
      entry: shift(signal.entry),
      stopLoss: shift(signal.stopLoss),
      target: shift(signal.target),
      trailingGap: null,
      delta: 1,
      iv: null,
      thetaPctPerDay: null,
      spreadPct: null,
      confidence: signal.confidence,
      reasons: [`${contract.tradingSymbol}${basis !== 0 ? `, basis ${basis >= 0 ? '+' : ''}${basis.toFixed(2)}` : ''}`],
      flags: ['UNCAPPED_GAP_RISK'],
    },
  };
}
