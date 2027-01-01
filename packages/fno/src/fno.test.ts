import { describe, it, expect } from 'vitest';
import { newSignalId, FixedClock, type Paise, type Signal } from '@tradeforger/core';
import { parseMaster, parseEquities, parseIntradayKeys, FnoUniverse, daysToExpiry, type DerivativeContract } from './contracts.ts';
import { analyzeChain, classifyBuildup, computeChainDelta, type OptionChain, type OptionQuote, type ChainRow } from './chain.ts';
import { pickExpiry, pickStrike, DEFAULT_STRIKE_PARAMS } from './select.ts';
import { planOption, minUnderlyingStopPct, planFuture, bsmPrice, reanchorOptionPlan, optionTimeStopMinutes, DEFAULT_OPTION_PLAN } from './plan.ts';
import { FnoDesk } from './desk.ts';

const P = (r: number) => Math.round(r * 100) as Paise;

// ───────────────────────────── fixtures ─────────────────────────────

const masterRows = [
  { segment: 'NSE_FO', instrument_key: 'NSE_FO|1', trading_symbol: 'NIFTY FUT 24 NOV 26', instrument_type: 'FUT',
    underlying_symbol: 'NIFTY', underlying_key: 'NSE_INDEX|Nifty 50', underlying_type: 'INDEX',
    expiry: Date.parse('2026-11-24T18:29:59Z'), strike_price: 0, lot_size: 65, tick_size: 10, freeze_quantity: 1755 },
  { segment: 'NSE_FO', instrument_key: 'NSE_FO|2', trading_symbol: 'NIFTY FUT 29 DEC 26', instrument_type: 'FUT',
    underlying_symbol: 'NIFTY', underlying_key: 'NSE_INDEX|Nifty 50', underlying_type: 'INDEX',
    expiry: Date.parse('2026-12-29T18:29:59Z'), strike_price: 0, lot_size: 65, tick_size: 10, freeze_quantity: 1755 },
  { segment: 'NSE_FO', instrument_key: 'NSE_FO|3', trading_symbol: 'NIFTY 25000 CE 24 NOV 26', instrument_type: 'CE',
    underlying_symbol: 'NIFTY', underlying_key: 'NSE_INDEX|Nifty 50', underlying_type: 'INDEX',
    expiry: Date.parse('2026-11-24T18:29:59Z'), strike_price: 25000, lot_size: 65, tick_size: 5, freeze_quantity: 1755 },
  { segment: 'NSE_EQ', instrument_key: 'NSE_EQ|X', trading_symbol: 'X', instrument_type: 'EQ', lot_size: 1, tick_size: 5 },
  { segment: 'NSE_FO', instrument_key: 'NSE_FO|bad', trading_symbol: 'no expiry', instrument_type: 'CE', lot_size: 65, tick_size: 5 },
];

/** A smooth synthetic chain: deltas fall with strike, puts mirror calls. */
function chain(over: { spot?: number; callOi?: (k: number) => number; putOi?: (k: number) => number;
  spreadPct?: number; iv?: number; theta?: number; priceChgPct?: number; oiChgPct?: number } = {}): OptionChain {
  const spot = over.spot ?? 25010;
  const rows: ChainRow[] = [];
  for (let k = 24600; k <= 25400; k += 50) {
    const m = (spot - k) / 200;
    const cDelta = 1 / (1 + Math.exp(-m));
    const leg = (delta: number, oi: number, intrinsic: number): OptionQuote => {
      const ltp = Math.max(5, intrinsic + 120 * Math.exp(-((spot - k) ** 2) / 200_000));
      const half = (ltp * (over.spreadPct ?? 1)) / 200;
      const chg = 1 + (over.priceChgPct ?? 0) / 100;
      return {
        instrumentKey: `NSE_FO|${k}${delta > 0 ? 'C' : 'P'}`, ltp, bid: ltp - half, ask: ltp + half,
        closePrice: ltp / chg, oi, prevOi: oi / (1 + (over.oiChgPct ?? 0) / 100), volume: 10_000,
        iv: over.iv ?? 14, delta, gamma: 0.0006, theta: over.theta ?? -6, vega: 10,
      };
    };
    rows.push({
      strike: k,
      call: leg(cDelta, over.callOi?.(k) ?? 1_000_000, Math.max(0, spot - k)),
      put: leg(cDelta - 1, over.putOi?.(k) ?? 1_000_000, Math.max(0, k - spot)),
    });
  }
  return { underlyingKey: 'NSE_INDEX|Nifty 50', expiry: '2026-11-24', spot, rows, fetchedAt: 1 };
}

const signal = (side: 'BUY' | 'SELL', entry = 25010, risk = 40, rr = 2): Signal => ({
  id: newSignalId(), instrumentKey: 'NSE_FO|1', symbol: 'NIFTY', style: 'INTRADAY', side,
  entry: P(entry),
  stopLoss: P(side === 'BUY' ? entry - risk : entry + risk),
  target: P(side === 'BUY' ? entry + risk * rr : entry - risk * rr),
  atr: risk / 1.5, confidence: 75, reasons: ['ORB'], indicators: {}, generatedAt: 0,
});

const resolver = (c: OptionChain) => (strike: number, type: 'CE' | 'PE'): DerivativeContract => ({
  instrumentKey: `NSE_FO|${strike}${type[0]}`, tradingSymbol: `NIFTY ${strike} ${type} 24 NOV 26`,
  underlyingSymbol: 'NIFTY', underlyingKey: c.underlyingKey, underlyingType: 'INDEX', instrumentType: type,
  strike, expiry: c.expiry, expiryMs: 0, lotSize: 65, tickSize: 0.05, freezeQuantity: 1755, weekly: true,
});

// ───────────────────────────── contracts ─────────────────────────────

describe('instrument master', () => {
  const contracts = parseMaster(masterRows);

  it('keeps only well-formed NSE_FO rows', () => {
    expect(contracts.map((c) => c.instrumentKey)).toEqual(['NSE_FO|1', 'NSE_FO|2', 'NSE_FO|3']);
  });

  it('converts the master tick size from paise to rupees', () => {
    expect(contracts.find((c) => c.instrumentType === 'CE')!.tickSize).toBe(0.05);
    expect(contracts.find((c) => c.instrumentType === 'FUT')!.tickSize).toBe(0.1);
  });

  it('expresses expiry as the IST calendar date', () => {
    expect(contracts[0]!.expiry).toBe('2026-11-24');
  });

  it('rolls the signal future off the expiring contract', () => {
    const u = new FnoUniverse(contracts);
    expect(u.nearFuture('NIFTY', '2026-11-18')!.instrumentKey).toBe('NSE_FO|1');
    expect(u.nearFuture('NIFTY', '2026-11-23')!.instrumentKey).toBe('NSE_FO|2');
    expect(u.underlyingKey('NIFTY')).toBe('NSE_INDEX|Nifty 50');
  });

  it('extracts only EQ-series equities for the scan universe', () => {
    const eq = parseEquities([
      ...masterRows,
      { segment: 'NSE_EQ', instrument_key: 'NSE_EQ|INE002A01018', trading_symbol: 'RELIANCE', instrument_type: 'EQ', short_name: 'Reliance Industries', isin: 'INE002A01018' },
      { segment: 'NSE_EQ', instrument_key: 'NSE_EQ|SME1', trading_symbol: 'SMEX', instrument_type: 'SM' },
    ]);
    expect(eq.map((e) => e.symbol)).toEqual(['X', 'RELIANCE']);
    expect(eq[1]!.name).toBe('Reliance Industries');
    expect(eq.map((e) => e.tickPaise)).toEqual([5, undefined]);
  });

  it('counts days to expiry in calendar days', () => {
    expect(daysToExpiry('2026-11-24', '2026-11-18')).toBe(6);
    expect(daysToExpiry('2026-11-24', '2026-11-24')).toBe(0);
  });
});

describe('expiry selection', () => {
  it('skips expiry-day contracts by default', () => {
    expect(pickExpiry(['2026-11-18', '2026-11-25'], '2026-11-18')).toBe('2026-11-25');
  });
  it('returns null when nothing qualifies', () => {
    expect(pickExpiry(['2026-11-18'], '2026-11-18', 1)).toBeNull();
  });
});

// ───────────────────────────── analytics ─────────────────────────────

describe('chain analytics', () => {
  it('finds the ATM strike, PCR and walls', () => {
    const a = analyzeChain(chain({
      callOi: (k) => (k === 25200 ? 9_000_000 : 1_000_000),
      putOi: (k) => (k === 24800 ? 8_000_000 : 1_000_000),
    }));
    expect(a.atmStrike).toBe(25000);
    expect(a.callWall).toBe(25200);
    expect(a.putWall).toBe(24800);
    expect(a.straddle).toBeGreaterThan(0);
    expect(a.expectedMovePct).toBeCloseTo((a.straddle! / 25010) * 100, 1);
  });

  it('puts max pain at the strike that pays writers least', () => {
    // All OI stacked at 25100 on both sides: writers pay nothing if it expires there.
    const big = (k: number) => (k === 25100 ? 5_000_000 : 0);
    expect(analyzeChain(chain({ callOi: big, putOi: big })).maxPain).toBe(25100);
  });

  it('reads heavy put writing as bullish and heavy call writing as bearish', () => {
    expect(analyzeChain(chain({ putOi: () => 2_000_000 })).biasScore).toBeGreaterThan(0);
    expect(analyzeChain(chain({ callOi: () => 2_000_000 })).biasScore).toBeLessThan(0);
  });

  it('classifies the price/OI quadrant', () => {
    expect(classifyBuildup(3, 5)).toBe('LONG_BUILDUP');
    expect(classifyBuildup(-3, 5)).toBe('SHORT_BUILDUP');
    expect(classifyBuildup(3, -5)).toBe('SHORT_COVERING');
    expect(classifyBuildup(-3, -5)).toBe('LONG_UNWINDING');
    expect(classifyBuildup(0.1, 5)).toBe('NEUTRAL');
  });

  it('explains every point of the bias score', () => {
    const a = analyzeChain(chain({ putOi: () => 2_000_000 }));
    const fromNotes = a.notes.reduce((s, n) => s + Number(n.split(' ')[0]), 0);
    expect(fromNotes).toBe(a.biasScore);
  });
});

// ───────────────────────────── selection ─────────────────────────────

describe('strike selection', () => {
  it('picks the CE nearest the target delta', () => {
    const r = pickStrike(chain(), 'CE');
    expect(r.ok).toBe(true);
    if (r.ok) expect(Math.abs(r.pick.delta! - 0.5)).toBeLessThan(0.1);
  });

  it('picks a put for a bearish view with |delta| near target', () => {
    const r = pickStrike(chain(), 'PE');
    expect(r.ok && r.pick.quote.delta! < 0).toBe(true);
  });

  it('rejects an illiquid chain and says why', () => {
    const r = pickStrike(chain({ spreadPct: 10 }), 'CE');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reasons.join()).toContain('spread');
  });

  it('respects the premium band', () => {
    const r = pickStrike(chain(), 'CE', { ...DEFAULT_STRIKE_PARAMS, maxPremium: 1 });
    expect(r.ok).toBe(false);
  });
});

// ───────────────────────────── planning ─────────────────────────────

describe('option trade plan', () => {
  const c = chain();
  const a = analyzeChain(c);

  it('buys a CE for a bullish signal and a PE for a bearish one — never writes', () => {
    const bull = planOption(signal('BUY'), c, a, resolver(c));
    const bear = planOption(signal('SELL'), c, a, resolver(c));
    expect(bull.ok && bull.plan.contract.instrumentType).toBe('CE');
    expect(bear.ok && bear.plan.contract.instrumentType).toBe('PE');
    expect(bull.ok && bull.plan.side).toBe('BUY');
    expect(bear.ok && bear.plan.side).toBe('BUY');
  });

  it('places stop below and target above the premium, on the tick grid', () => {
    const r = planOption(signal('BUY'), c, a, resolver(c));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const { entry, stopLoss, target } = r.plan;
    expect(stopLoss).toBeLessThan(entry);
    expect(target).toBeGreaterThan(entry);
    for (const px of [entry, stopLoss, target]) expect(px % 5).toBe(0); // ₹0.05 = 5 paise
  });

  it('never risks more than the premium-loss ceiling', () => {
    // A huge underlying stop would imply losing most of the premium.
    const r = planOption(signal('BUY', 25010, 400, 2), c, a, resolver(c));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const lossPct = ((r.plan.entry - r.plan.stopLoss) / r.plan.entry) * 100;
    expect(lossPct).toBeLessThanOrEqual(DEFAULT_OPTION_PLAN.maxPremiumLossPct + 0.5);
    expect(r.plan.flags).toContain('STOP_CLAMPED_TO_MAX_LOSS');
  });

  it('rejects when the premium reward:risk is too thin', () => {
    const r = planOption(signal('BUY', 25010, 40, 0.5), c, a, resolver(c));
    expect(r.ok).toBe(false);
  });

  it('refuses a move too small for an option instead of stretching its stop (29 Dec 2026)', () => {
    const r = planOption(signal('BUY', 25010, 8, 6), c, a, resolver(c));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reasons[0]).toMatch(/^too small a move for an option: the stop is worth \d+\.\d% of the premium \(min 10%\)$/);
  });

  it('gives the smallest stop on the underlying that is worth 10% of the option', () => {
    const min = minUnderlyingStopPct(c, 'BUY')!;
    const pick = pickStrike(c, 'CE');
    if (!pick.ok) throw new Error('no strike');
    expect((min / 100) * c.spot * pick.pick.delta!).toBeCloseTo((pick.pick.quote.ask ?? pick.pick.quote.ltp!) * 0.1, 6);
    expect(minUnderlyingStopPct(c, 'SELL')).toBeGreaterThan(0);
    // No strike it could buy: left to planOption.
    expect(minUnderlyingStopPct(chain({ spreadPct: 10 }), 'BUY')).toBeNull();
  });

  it('refuses to buy expensive volatility', () => {
    const hot = chain({ iv: 90 });
    expect(planOption(signal('BUY'), hot, analyzeChain(hot), resolver(hot)).ok).toBe(false);
  });

  it('refuses when theta decay outruns the setup', () => {
    const decaying = chain({ theta: -60 });
    expect(planOption(signal('BUY'), decaying, analyzeChain(decaying), resolver(decaying)).ok).toBe(false);
  });

  it('vetoes a trade when the chain is strongly positioned against it', () => {
    const bearish = { ...a, biasScore: -70, bias: 'BEARISH' as const };
    const r = planOption(signal('BUY'), c, bearish, resolver(c));
    expect(r.ok).toBe(false);
  });

  it('aggressive PAPER (recordOnly) records the judgement vetoes and still plans; hard limits still reject', () => {
    const rec = { recordOnly: true };
    const bearish = { ...a, biasScore: -70, bias: 'BEARISH' as const };
    const vetoed = planOption(signal('BUY'), c, bearish, resolver(c), DEFAULT_OPTION_PLAN, rec);
    expect(vetoed.ok && vetoed.plan.flags).toContain('CHAIN_BIAS_VETO');
    // High IV with enough reward on the underlying that the premium R:R still clears 1.5.
    const hot = chain({ iv: 90 });
    const iv = planOption(signal('BUY', 25010, 40, 4), hot, analyzeChain(hot), resolver(hot), DEFAULT_OPTION_PLAN, rec);
    expect(iv.ok && iv.plan.flags).toContain('IV_ABOVE_CEILING');
    const decaying = chain({ theta: -60 });
    const theta = planOption(signal('BUY'), decaying, analyzeChain(decaying), resolver(decaying), DEFAULT_OPTION_PLAN, rec);
    expect(theta.ok && theta.plan.flags).toContain('THETA_ABOVE_CEILING');
    // Reward:risk is a hard limit even in PAPER.
    expect(planOption(signal('BUY', 25010, 40, 0.5), c, a, resolver(c), DEFAULT_OPTION_PLAN, rec).ok).toBe(false);
  });

  it('flags a call wall sitting between spot and the target', () => {
    const r = planOption(signal('BUY'), c, { ...a, callWall: 25050 }, resolver(c));
    expect(r.ok && r.plan.flags.some((f) => f.startsWith('CALL_WALL'))).toBe(true);
  });

  it('sets the trailing gap at the initial premium risk', () => {
    const r = planOption(signal('BUY'), c, a, resolver(c));
    if (r.ok) expect(r.plan.trailingGap).toBe(r.plan.entry - r.plan.stopLoss);
  });
});

describe('futures plan', () => {
  const fut = parseMaster(masterRows)[0]!;

  it('keeps the signal side and shifts levels across the basis', () => {
    const r = planFuture(signal('SELL', 2500, 10), fut, 2515, 2500);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.side).toBe('SELL');
    expect(r.plan.entry).toBe(P(2515));
    expect(r.plan.stopLoss - r.plan.entry).toBe(P(10));
    expect(r.plan.flags).toContain('UNCAPPED_GAP_RISK');
  });
});

describe('Phase 2 F&O hardening', () => {
  it('BSM option repricing is strictly monotonic even on very large adverse stops (B9 fix)', () => {
    const pAtSpot = bsmPrice(25000, 25000, 5 / 365, 0.065, 0.14, 'CE');
    const pDown200 = bsmPrice(24800, 25000, 5 / 365, 0.065, 0.14, 'CE');
    const pDown1000 = bsmPrice(24000, 25000, 5 / 365, 0.065, 0.14, 'CE');
    expect(pDown200).toBeLessThan(pAtSpot);
    expect(pDown1000).toBeLessThan(pDown200);
    expect(pDown1000).toBeGreaterThanOrEqual(0);
  });

  it('prefers strikes with valid greeks over missing-greeks ATM strikes (B10 fix)', () => {
    const ch = chain();
    const mutated: OptionChain = {
      ...ch,
      rows: ch.rows.map((r) => (r.strike === 25000 && r.call ? { ...r, call: { ...r.call, delta: null } } : r)),
    };
    const picked = pickStrike(mutated, 'CE');
    expect(picked.ok).toBe(true);
    if (picked.ok) expect(picked.pick.delta).not.toBeNull();
  });

  it('computes 15m intraday chain deltas (callWall unwinding, nearPcr delta, straddle expansion)', () => {
    const t0 = Date.parse('2026-11-20T04:30:00Z');
    const c0 = { ...chain({ callOi: (k) => (k === 25200 ? 5_000_000 : 1_000_000), putOi: () => 1_000_000 }), fetchedAt: t0 };
    const c1 = { ...chain({ callOi: (k) => (k === 25200 ? 4_200_000 : 1_000_000), putOi: () => 1_400_000 }), fetchedAt: t0 + 15 * 60_000 };
    const d = computeChainDelta(c0, analyzeChain(c0), c1, analyzeChain(c1));
    expect(d.windowMin).toBe(15);
    expect(d.callWallDeltaOi).toBe(-800_000);
    expect(d.nearPcrDelta).toBeGreaterThan(0);
  });

  it('keeps the earlier snapshot\'s wall strikes, since a broken wall is re-picked above the new spot', () => {
    const t0 = Date.parse('2026-11-20T04:30:00Z');
    const c0 = { ...chain({ spot: 25150, callOi: (k) => (k === 25200 ? 5_000_000 : 1_000_000) }), fetchedAt: t0 };
    const c1 = {
      ...chain({ spot: 25230, callOi: (k) => (k === 25200 ? 4_000_000 : k === 25300 ? 3_000_000 : 1_000_000) }),
      fetchedAt: t0 + 15 * 60_000,
    };
    const a0 = analyzeChain(c0);
    const a1 = analyzeChain(c1);
    expect(a0.callWall).toBe(25200);
    expect(a1.callWall).toBe(25300); // strictly above the new spot: the broken 25200 is gone
    const d = computeChainDelta(c0, a0, c1, a1);
    expect(d.prevCallWall).toBe(25200);
    expect(d.prevCallWallDeltaOi).toBe(-1_000_000);
    expect(d.prevPutWall).toBe(a0.putWall);
  });

  it('follows more stocks without streaming them or sweeping their chains, and loads a chain when a setup wants one', async () => {
    const stock = (n: number, sym: string) => (['FUT', 'CE'] as const).map((type) => ({
      segment: 'NSE_FO', instrument_key: `NSE_FO|${sym}${type}`, trading_symbol: `${sym} ${type}`, instrument_type: type,
      underlying_symbol: sym, underlying_key: `NSE_EQ|${n}`, underlying_type: 'EQUITY',
      expiry: Date.parse('2026-12-29T18:29:59Z'), strike_price: 1000, lot_size: 500, tick_size: 5, freeze_quantity: 50_000,
    }));
    const asked: string[] = [];
    const desk = new FnoDesk({
      client: { optionChain: async (key: string) => { asked.push(key); return { ok: false, error: { message: 'test' } }; } } as never,
      clock: new FixedClock(new Date('2026-11-20T05:00:00Z')), ltpOf: () => null,
      settings: { symbols: ['AAA'], instrument: 'OPTIONS', minDte: 1, plan: DEFAULT_OPTION_PLAN, refreshMs: 60_000 },
    });
    expect(desk.setWide(['BBB'])).toEqual([]); // no master yet
    expect(desk.wide.size).toBe(0);
    await desk.init(parseMaster([...stock(1, 'AAA'), ...stock(2, 'BBB'), ...stock(3, 'CCC')]));
    desk.setWide(['AAA', 'BBB', 'CCC', 'NOT_FNO']);
    expect([...desk.wide.keys()]).toEqual(['BBB', 'CCC']);
    expect(desk.feedKeys()).toEqual(['NSE_EQ|1', 'NSE_FO|AAAFUT']);
    await desk.refreshAll();
    expect(asked).toEqual(['NSE_EQ|1']);
    expect(await desk.plan('BBB', signal('BUY'))).toEqual({ ok: false, reasons: ['option chain: test'] });
    expect(asked).toEqual(['NSE_EQ|1', 'NSE_EQ|2']);

    // A stock that is held joins the desk with what is known of it; the others may leave.
    const known = desk.wide.get('BBB');
    desk.updateSettings({ symbols: ['AAA', 'BBB'] });
    expect(desk.states.get('BBB')).toBe(known);
    expect([...desk.wide.keys()]).toEqual(['CCC']);
    await desk.init(parseMaster([...stock(1, 'AAA'), ...stock(2, 'BBB'), ...stock(3, 'CCC')])); // the next day's master
    expect([...desk.wide.keys()]).toEqual(['CCC']);
    expect(desk.setWide([])).toEqual(['NSE_EQ|3']);
  });

  it('publishes prior walls and a same-instant futures-spot basis on OptionWalls', () => {
    const t0 = Date.parse('2026-11-20T04:30:00Z');
    const c0 = { ...chain({ spot: 25150, callOi: (k) => (k === 25200 ? 5_000_000 : 1_000_000) }), fetchedAt: t0 };
    const c1 = { ...chain({ spot: 25230, callOi: (k) => (k === 25200 ? 4_000_000 : k === 25300 ? 3_000_000 : 1_000_000) }), fetchedAt: t0 + 15 * 60_000 };
    const a0 = analyzeChain(c0);
    const a1 = analyzeChain(c1);
    const ltp = new Map<string, number>([['NSE_INDEX|Nifty 50', 25232], ['NSE_FO|2', 25292]]);
    const desk = new FnoDesk({
      client: {} as never, clock: new FixedClock(new Date(t0 + 15 * 60_000)), ltpOf: (k) => ltp.get(k) ?? null,
      settings: { symbols: ['NIFTY'], instrument: 'OPTIONS', minDte: 0, plan: DEFAULT_OPTION_PLAN, refreshMs: 60_000 },
    });
    const state = {
      symbol: 'NIFTY', underlyingKey: 'NSE_INDEX|Nifty 50', signalKey: 'NSE_FO|2', future: null,
      expiry: '2026-11-24', lotSize: 65, chain: c1, analytics: a1, delta15m: computeChainDelta(c0, a0, c1, a1), error: null,
    };
    desk.states.set('NIFTY', state);
    const w = desk.optionWalls('NIFTY')!;
    expect(w.callWall).toBe(25300);
    expect(w.prevCallWall).toBe(25200);
    expect(w.prevCallWallDeltaOi15m).toBe(-1_000_000);
    expect(w.basis).toBe(60); // future minus index, both live
    // Signals on the cash underlying itself: basis 0.
    desk.states.set('NIFTY', { ...state, signalKey: 'NSE_INDEX|Nifty 50' });
    expect(desk.optionWalls('NIFTY')!.basis).toBe(0);
    // A missing live price leaves the basis unmeasured rather than guessed.
    ltp.delete('NSE_FO|2');
    desk.states.set('NIFTY', state);
    expect(desk.optionWalls('NIFTY')!.basis).toBeUndefined();
  });

  it('re-anchors option plan entry/stop/target proportionally to live primePrice', () => {
    const c = chain();
    const r = planOption(signal('BUY'), c, analyzeChain(c), resolver(c));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const oldEntry = r.plan.entry / 100;
    const reanchored = reanchorOptionPlan(r.plan, oldEntry * 1.1);
    expect(reanchored.entry).toBeGreaterThan(r.plan.entry);
    expect(reanchored.stopLoss).toBeLessThan(reanchored.entry);
    expect(reanchored.target).toBeGreaterThan(reanchored.entry);
  });

  it('scales option time-stop runway properly for low-theta monthly options vs near-expiry weeklies', () => {
    expect(optionTimeStopMinutes(0, 5, 25)).toBeNull();
    // Monthly options (>=10 DTE) get >=60m on 5m strategies and >=75m on 15m strategies (not 30m guillotine)
    expect(optionTimeStopMinutes(30, 5, 25)).toBe(60);
    expect(optionTimeStopMinutes(30, 15, 25)).toBe(75);
    // Mid-DTE (5-9)
    expect(optionTimeStopMinutes(30, 5, 6)).toBe(45);
    expect(optionTimeStopMinutes(30, 15, 6)).toBe(60);
    // Near-expiry (<5 DTE) keeps tight theta guard
    expect(optionTimeStopMinutes(30, 5, 2)).toBe(30);
    expect(optionTimeStopMinutes(30, 15, 2)).toBe(45);
    // Respects higher user-configured baseTimeStop
    expect(optionTimeStopMinutes(90, 5, 2)).toBe(90);
  });
});

describe('parseIntradayKeys', () => {
  it('keeps the cash stocks on the list and ignores broken rows', () => {
    expect([...parseIntradayKeys([{ segment: 'NSE_EQ', instrument_key: 'NSE_EQ|A' }, { segment: 'BSE_EQ', instrument_key: 'BSE_EQ|A' }, { segment: 'NSE_EQ' }])]).toEqual(['NSE_EQ|A']);
  });
});
