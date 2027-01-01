import { type Clock, type Signal, type Side, istDateKey, paiseToRupees } from '@tradeforger/core';
import type { UpstoxClient } from '@tradeforger/upstox';
import { FnoUniverse, fetchMaster, type DerivativeContract, type FnoUnderlyingInfo } from './contracts.ts';
import { chainFromUpstox, analyzeChain, computeChainDelta, type OptionChain, type ChainAnalytics, type ChainDelta } from './chain.ts';
import { pickExpiry } from './select.ts';
import { planOption, planFuture, type FnoPlan, type OptionPlanParams, type PlanResult } from './plan.ts';

export interface FnoSettings {
  readonly symbols: readonly string[];
  readonly instrument: 'OPTIONS' | 'FUTURES';
  readonly minDte: number;
  readonly plan: OptionPlanParams;
  readonly refreshMs: number;
}

export interface UnderlyingState {
  readonly symbol: string;
  underlyingKey: string;
  /** Instrument whose candles drive signals. Index candles carry no volume, so
   *  for an index this is the near-month future, which does. */
  signalKey: string;
  future: DerivativeContract | null;
  expiry: string | null;
  lotSize: number | null;
  chain: OptionChain | null;
  analytics: ChainAnalytics | null;
  /** Rolling intraday ~15-min delta vs earlier chain snapshot (null until ≥2 snapshots exist). */
  delta15m?: ChainDelta | null;
  error: string | null;
}

export type PlanStatus = 'ANALYSIS' | 'PLANNED' | 'PLACED' | 'REJECTED';

/** The JSON the dashboard renders for a setup. Rupees, not paise. */
export interface FnoPlanView {
  readonly id: string;
  readonly symbol: string;
  readonly contract: {
    instrumentKey: string; tradingSymbol: string; instrumentType: 'CE' | 'PE' | 'FUT';
    strike: number | null; expiry: string; lotSize: number;
  } | null;
  readonly side: Side;
  lots: number;
  quantity: number;
  readonly premium: { entry: number; stopLoss: number; target: number; trailingGap: number | null } | null;
  readonly underlying: { side: Side; entry: number; stopLoss: number; target: number };
  readonly delta: number | null;
  readonly iv: number | null;
  readonly spreadPct: number | null;
  costRupees: number;
  maxLossRupees: number;
  rewardRupees: number;
  readonly confidence: number;
  readonly reasons: readonly string[];
  readonly flags: readonly string[];
  status: PlanStatus;
  rejectReason: string | null;
  readonly createdAt: number;
}

export type DeskPlan = { ok: true; plan: FnoPlan; volume: number } | { ok: false; reasons: string[] };

/**
 * Live F&O analysis and planning for a small set of underlyings.
 *
 * Owns the instrument master, the option-chain cache and the recent-plans
 * journal. It never places orders — it hands a fully-specified plan back to the
 * engine, which runs it through the same breakers, sizing and Trader as equity.
 * The dashboard also runs one read-only, with only the analytics token.
 */
export class FnoDesk {
  universe: FnoUniverse | null = null;
  readonly states = new Map<string, UnderlyingState>();
  /**
   * More F&O stocks to look for setups in (`setWide`). Something else streams their shares, and their option chain is
   * fetched only when a setup wants one: they are in no feed list and no chain sweep.
   */
  readonly wide = new Map<string, UnderlyingState>();
  readonly plans: FnoPlanView[] = [];
  /** Rolling 35-min ring buffer of chain snapshots per symbol for intraday ΔOI / ΔPCR / ΔStraddle. */
  private readonly history = new Map<string, Array<{ chain: OptionChain; analytics: ChainAnalytics }>>();
  private readonly client: UpstoxClient;
  private readonly clock: Clock;
  private settings: FnoSettings;
  private readonly ltpOf: (key: string) => number | null;
  private loadedDay = '';
  private seq = 0;

  constructor(opts: {
    client: UpstoxClient; clock: Clock; settings: FnoSettings; ltpOf: (key: string) => number | null;
  }) {
    this.client = opts.client;
    this.clock = opts.clock;
    this.settings = opts.settings;
    this.ltpOf = opts.ltpOf;
  }

  getSettings(): FnoSettings {
    return this.settings;
  }

  /** Full list of tradeable NSE F&O underlyings from today's Upstox master. */
  availableUnderlyings(): FnoUnderlyingInfo[] {
    return this.universe ? this.universe.underlyings(this.today()) : [];
  }

  /** Hot-reload F&O desk & option plan settings live without restarting the engine. */
  updateSettings(patch: {
    readonly symbols?: readonly string[];
    readonly instrument?: 'OPTIONS' | 'FUTURES';
    readonly minDte?: number;
    readonly refreshMs?: number;
    readonly plan?: Partial<Omit<OptionPlanParams, 'strike'>> & {
      readonly strike?: Partial<OptionPlanParams['strike']>;
    };
  }): FnoSettings {
    const nextSymbols = patch.symbols
      ? [...new Set(patch.symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))]
      : this.settings.symbols;
    const prevMinDte = this.settings.minDte;
    this.settings = {
      ...this.settings,
      ...(patch.symbols ? { symbols: nextSymbols } : {}),
      ...(patch.instrument ? { instrument: patch.instrument } : {}),
      ...(patch.minDte !== undefined ? { minDte: patch.minDte } : {}),
      ...(patch.refreshMs !== undefined ? { refreshMs: patch.refreshMs } : {}),
      plan: patch.plan
        ? {
            ...this.settings.plan,
            ...patch.plan,
            strike: patch.plan.strike
              ? { ...this.settings.plan.strike, ...patch.plan.strike }
              : this.settings.plan.strike,
          }
        : this.settings.plan,
    };

    if (this.universe) {
      const keep = new Set(this.settings.symbols);
      // A followed stock that joins the desk brings its chain along.
      for (const sym of keep) {
        const w = this.wide.get(sym);
        if (w && !this.states.has(sym)) this.states.set(sym, w);
        this.wide.delete(sym);
      }
      if (prevMinDte !== this.settings.minDte) for (const sym of this.wide.keys()) this.wide.set(sym, this.stateOf(sym, this.wide.get(sym)));
      for (const sym of [...this.states.keys()]) {
        if (!keep.has(sym)) {
          this.states.delete(sym);
          this.history.delete(sym);
        }
      }
      for (const sym of this.settings.symbols) {
        if (!this.states.has(sym) || prevMinDte !== this.settings.minDte) {
          this.resolve(sym);
        }
      }
    }
    return this.settings;
  }

  /** Follow exactly these stocks besides the desk's own; a name already on the desk is left out. Returns the signal keys dropped. */
  setWide(symbols: readonly string[]): string[] {
    const next = new Set(this.universe ? symbols.filter((s) => !this.states.has(s)) : []);
    const dropped: string[] = [];
    for (const [sym, s] of [...this.wide]) {
      if (next.has(sym)) continue;
      this.wide.delete(sym);
      this.history.delete(sym);
      if (s.signalKey) dropped.push(s.signalKey);
    }
    for (const sym of next) {
      if (this.wide.has(sym)) continue;
      const s = this.stateOf(sym, undefined);
      if (!s.error) this.wide.set(sym, s);
    }
    return dropped;
  }

  private today(): string {
    return istDateKey(this.clock.now());
  }

  /** Load the master and resolve every underlying. Re-run daily: contracts expire. */
  async init(contracts?: readonly DerivativeContract[]): Promise<void> {
    this.universe = new FnoUniverse(contracts ?? await fetchMaster());
    this.loadedDay = this.today();
    for (const symbol of this.settings.symbols) this.resolve(symbol);
    const followed = [...this.wide.keys()];
    this.wide.clear();
    this.setWide(followed);
  }

  needsReload(): boolean {
    return this.loadedDay !== this.today();
  }

  private resolve(symbol: string): void {
    this.states.set(symbol, this.stateOf(symbol, this.states.get(symbol)));
  }

  private stateOf(symbol: string, prev: UnderlyingState | undefined): UnderlyingState {
    const u = this.universe!;
    const today = this.today();
    const underlyingKey = u.underlyingKey(symbol);
    const future = u.nearFuture(symbol, today);
    if (!underlyingKey || !future) {
      return {
        symbol, underlyingKey: underlyingKey ?? '', signalKey: '', future: null,
        expiry: null, lotSize: null, chain: null, analytics: null,
        error: `${symbol} has no tradeable F&O contracts in today's master`,
      };
    }
    // Stock F&O enters physical delivery margin escalation during expiry week: enforce >= 5 DTE.
    const effectiveMinDte = future.underlyingType === 'EQUITY'
      ? Math.max(this.settings.minDte, 5)
      : this.settings.minDte;
    const expiry = pickExpiry(u.expiries(symbol, 'OPTION', today), today, effectiveMinDte);
    const sameExpiry = prev?.expiry === expiry && expiry !== null;
    if (!sameExpiry) this.history.delete(symbol);
    return {
      symbol,
      underlyingKey,
      signalKey: underlyingKey.startsWith('NSE_INDEX|') ? future.instrumentKey : underlyingKey,
      future,
      expiry,
      lotSize: future.lotSize,
      chain: sameExpiry ? (prev?.chain ?? null) : null,
      analytics: sameExpiry ? (prev?.analytics ?? null) : null,
      delta15m: sameExpiry ? (prev?.delta15m ?? null) : null,
      error: expiry ? null : `no option expiry with ≥${effectiveMinDte} days left`,
    };
  }

  /** Every key the market feed must carry for the desk to work. */
  feedKeys(): string[] {
    const keys = new Set<string>();
    for (const s of this.states.values()) {
      if (s.signalKey) keys.add(s.signalKey);
      if (s.underlyingKey) keys.add(s.underlyingKey);
      if (s.future) keys.add(s.future.instrumentKey);
    }
    return [...keys];
  }

  symbolForSignalKey(key: string): string | null {
    for (const s of this.states.values()) if (s.signalKey === key) return s.symbol;
    return null;
  }

  async refresh(symbol: string, maxAgeMs = this.settings.refreshMs): Promise<UnderlyingState | null> {
    const s = this.states.get(symbol) ?? this.wide.get(symbol);
    if (!s || !s.expiry || !s.underlyingKey) return s ?? null;
    if (s.chain && this.clock.ms() - s.chain.fetchedAt < maxAgeMs) return s;

    const r = await this.client.optionChain(s.underlyingKey, s.expiry);
    if (!r.ok) {
      s.error = `option chain: ${r.error.message}`;
      return s;
    }
    const chain = chainFromUpstox(r.value, this.clock.ms());
    if (!chain || chain.rows.length === 0) {
      s.error = 'option chain empty (market closed or expiry has no strikes)';
      return s;
    }
    const analytics = analyzeChain(chain);
    s.chain = chain;
    s.analytics = analytics;
    const buf = this.history.get(symbol) ?? [];
    buf.push({ chain, analytics });
    const cutoff = chain.fetchedAt - 35 * 60_000;
    while (buf.length > 1 && buf[0]!.chain.fetchedAt < cutoff) buf.shift();
    this.history.set(symbol, buf);
    // Find snapshot closest to 15 minutes ago (falling back to oldest available if <15m into session).
    const targetTs = chain.fetchedAt - 15 * 60_000;
    let ref: { chain: OptionChain; analytics: ChainAnalytics } | null = null;
    if (buf.length >= 2) {
      ref = buf[0]!;
      let bestDiff = Math.abs(ref.chain.fetchedAt - targetTs);
      for (let i = 1; i < buf.length - 1; i++) {
        const diff = Math.abs(buf[i]!.chain.fetchedAt - targetTs);
        if (diff < bestDiff) { bestDiff = diff; ref = buf[i]!; }
      }
    }
    s.delta15m = ref ? computeChainDelta(ref.chain, ref.analytics, chain, analytics) : null;
    s.error = null;
    return s;
  }

  /** Build live OptionWalls + intraday 15m deltas for strategy evaluation. */
  optionWalls(symbol: string): {
    spot: number; callWall: number; putWall: number;
    callWallOiChange: number; putWallOiChange: number; at: number;
    callWallDeltaOi15m?: number; putWallDeltaOi15m?: number;
    prevCallWall?: number; prevPutWall?: number;
    prevCallWallDeltaOi15m?: number; prevPutWallDeltaOi15m?: number;
    basis?: number;
    nearPcrOi?: number; nearPcrDelta15m?: number;
    straddle?: number | null; straddleDeltaPct15m?: number | null;
    callBuildup?: string; putBuildup?: string; atmIv?: number | null; biasScore?: number;
  } | null {
    const s = this.states.get(symbol);
    if (!s?.chain || !s.analytics) return null;
    const oiChangeAt = (strike: number, side: 'call' | 'put'): number => {
      const q = s.chain!.rows.find((r) => r.strike === strike)?.[side];
      return q ? q.oi - q.prevOi : 0;
    };
    const d = s.delta15m;
    // Signal bars are the near future for an index, the cash stock otherwise.
    // Strikes are in spot terms, so a strategy needs the futures-spot basis
    // measured at one instant (never last bar close minus a minutes-old spot).
    let basis: number | undefined;
    if (s.signalKey === s.underlyingKey) basis = 0;
    else {
      const sig = this.ltpOf(s.signalKey);
      const und = this.ltpOf(s.underlyingKey);
      if (sig !== null && und !== null && sig > 0 && und > 0) basis = sig - und;
    }
    return {
      spot: s.chain.spot,
      callWall: s.analytics.callWall,
      putWall: s.analytics.putWall,
      callWallOiChange: oiChangeAt(s.analytics.callWall, 'call'),
      putWallOiChange: oiChangeAt(s.analytics.putWall, 'put'),
      at: s.chain.fetchedAt,
      ...(d ? {
        callWallDeltaOi15m: d.callWallDeltaOi,
        putWallDeltaOi15m: d.putWallDeltaOi,
        prevCallWall: d.prevCallWall,
        prevPutWall: d.prevPutWall,
        prevCallWallDeltaOi15m: d.prevCallWallDeltaOi,
        prevPutWallDeltaOi15m: d.prevPutWallDeltaOi,
        nearPcrDelta15m: d.nearPcrDelta,
        straddleDeltaPct15m: d.straddleDeltaPct,
      } : {}),
      ...(basis !== undefined ? { basis } : {}),
      ...(s.analytics.nearPcrOi !== undefined ? { nearPcrOi: s.analytics.nearPcrOi } : {}),
      straddle: s.analytics.straddle,
      callBuildup: s.analytics.callBuildup,
      putBuildup: s.analytics.putBuildup,
      atmIv: s.analytics.atmIv,
      biasScore: s.analytics.biasScore,
    };
  }

  async refreshAll(opts?: { readonly pauseMs?: number; readonly shouldContinue?: () => boolean }): Promise<void> {
    const pauseMs = opts?.pauseMs ?? 0;
    for (const symbol of this.states.keys()) {
      if (opts?.shouldContinue && !opts.shouldContinue()) break;
      await this.refresh(symbol);
      if (pauseMs > 0) await new Promise((r) => setTimeout(r, pauseMs));
    }
  }

  /** Build a plan from a signal on the underlying. Chains older than 10s are refetched. */
  /** `recordOnly`: see `planOption` — aggressive PAPER records the judgement vetoes instead of obeying them. */
  async plan(symbol: string, signal: Signal, opts: { readonly recordOnly?: boolean } = {}): Promise<DeskPlan> {
    const s = await this.refresh(symbol, 10_000);
    if (!s) return { ok: false, reasons: [`${symbol} is not on the F&O desk`] };
    if (s.error) return { ok: false, reasons: [s.error] };

    if (this.settings.instrument === 'FUTURES') {
      if (!s.future) return { ok: false, reasons: ['no near-month future'] };
      const futLtp = this.ltpOf(s.future.instrumentKey);
      const sigLtp = this.ltpOf(s.signalKey);
      if (futLtp === null || sigLtp === null) return { ok: false, reasons: ['no live price for the future'] };
      const r: PlanResult = planFuture(signal, s.future, futLtp, sigLtp);
      return r.ok ? { ok: true, plan: r.plan, volume: 0 } : r;
    }

    if (!s.chain || !s.analytics || !s.expiry) return { ok: false, reasons: ['no option chain yet'] };
    const u = this.universe!;
    const expiry = s.expiry;
    const r = planOption(signal, s.chain, s.analytics, (strike, type) => u.option(symbol, expiry, strike, type), this.settings.plan, opts);
    if (!r.ok) return r;
    const row = s.chain.rows.find((x) => x.strike === r.plan.contract.strike);
    const leg = r.plan.contract.instrumentType === 'CE' ? row?.call : row?.put;
    return { ok: true, plan: r.plan, volume: leg?.volume ?? 0 };
  }

  view(
    symbol: string, signal: Signal, plan: FnoPlan | null, status: PlanStatus,
    rejectReason: string | null, lots = 0,
  ): FnoPlanView {
    const c = plan?.contract;
    const qty = c ? lots * c.lotSize : 0;
    const perUnitRisk = plan ? Math.abs(plan.entry - plan.stopLoss) : 0;
    const perUnitReward = plan ? Math.abs(plan.target - plan.entry) : 0;
    this.seq += 1;
    return {
      id: `fno-${this.clock.ms()}-${this.seq}`,
      symbol,
      contract: c ? {
        instrumentKey: c.instrumentKey, tradingSymbol: c.tradingSymbol, instrumentType: c.instrumentType,
        strike: c.strike, expiry: c.expiry, lotSize: c.lotSize,
      } : null,
      side: plan?.side ?? signal.side,
      lots,
      quantity: qty,
      premium: plan ? {
        entry: paiseToRupees(plan.entry), stopLoss: paiseToRupees(plan.stopLoss),
        target: paiseToRupees(plan.target),
        trailingGap: plan.trailingGap !== null ? paiseToRupees(plan.trailingGap) : null,
      } : null,
      underlying: {
        side: signal.side, entry: paiseToRupees(signal.entry),
        stopLoss: paiseToRupees(signal.stopLoss), target: paiseToRupees(signal.target),
      },
      delta: plan?.delta ?? null,
      iv: plan?.iv ?? null,
      spreadPct: plan?.spreadPct ?? null,
      costRupees: plan ? paiseToRupees((plan.entry * qty) as never) : 0,
      maxLossRupees: paiseToRupees((perUnitRisk * qty) as never),
      rewardRupees: paiseToRupees((perUnitReward * qty) as never),
      confidence: plan?.confidence ?? signal.confidence,
      reasons: plan ? [...signal.reasons, ...plan.reasons] : [...signal.reasons],
      flags: plan ? [...plan.flags] : [],
      status,
      rejectReason,
      createdAt: this.clock.ms(),
    };
  }

  record(v: FnoPlanView): FnoPlanView {
    this.plans.unshift(v);
    if (this.plans.length > 30) this.plans.pop();
    return v;
  }

  /** Dashboard shape for GET /state. */
  snapshot(enabled: boolean): unknown {
    return {
      enabled,
      instrument: this.settings.instrument,
      underlyings: [...this.states.values()].map((s) => ({
        symbol: s.symbol,
        underlyingKey: s.underlyingKey,
        signalKey: s.signalKey,
        spot: this.ltpOf(s.underlyingKey) ?? s.chain?.spot ?? null,
        expiry: s.expiry,
        lotSize: s.lotSize,
        error: s.error,
        analytics: s.analytics,
      })),
      plans: this.plans,
    };
  }
}
