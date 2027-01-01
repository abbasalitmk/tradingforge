import { gunzipSync } from 'node:zlib';
import { z } from 'zod';
import { istDateKey } from '@tradeforger/core';

/** Public, unauthenticated, refreshed daily by Upstox. ~2 MB gzipped. */
export const NSE_MASTER_URL = 'https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz';

export type DerivativeType = 'CE' | 'PE' | 'FUT';

export interface DerivativeContract {
  readonly instrumentKey: string;      // "NSE_FO|50978"
  readonly tradingSymbol: string;      // "NIFTY 27000 CE 29 DEC 26"
  readonly underlyingSymbol: string;   // "NIFTY"
  readonly underlyingKey: string;      // "NSE_INDEX|Nifty 50"
  readonly underlyingType: 'INDEX' | 'EQUITY';
  readonly instrumentType: DerivativeType;
  readonly strike: number | null;
  /** IST calendar date, YYYY-MM-DD — the form the option-chain API takes. */
  readonly expiry: string;
  readonly expiryMs: number;
  readonly lotSize: number;
  /** In RUPEES. The master publishes tick size in paise (5.0 = ₹0.05). */
  readonly tickSize: number;
  /** Largest quantity the exchange accepts in one order. */
  readonly freezeQuantity: number;
  readonly weekly: boolean;
}

const masterRow = z.object({
  segment: z.string(),
  instrument_key: z.string(),
  trading_symbol: z.string(),
  instrument_type: z.string(),
  underlying_symbol: z.string().optional(),
  underlying_key: z.string().optional(),
  underlying_type: z.string().optional(),
  expiry: z.number().optional(),
  strike_price: z.number().optional(),
  lot_size: z.number(),
  tick_size: z.number(),
  freeze_quantity: z.number().optional(),
  weekly: z.boolean().optional(),
}).passthrough();

/**
 * Keep only well-formed NSE derivatives. A row missing an expiry, lot size or
 * underlying cannot be traded safely, so it is dropped rather than defaulted.
 */
export function parseMaster(rows: readonly unknown[]): DerivativeContract[] {
  const out: DerivativeContract[] = [];
  for (const raw of rows) {
    const r = masterRow.safeParse(raw);
    if (!r.success) continue;
    const m = r.data;
    if (m.segment !== 'NSE_FO') continue;
    const type = m.instrument_type;
    if (type !== 'CE' && type !== 'PE' && type !== 'FUT') continue;
    if (!m.expiry || !m.underlying_symbol || !m.underlying_key || m.lot_size < 1 || !(m.tick_size > 0)) continue;
    out.push({
      instrumentKey: m.instrument_key,
      tradingSymbol: m.trading_symbol,
      underlyingSymbol: m.underlying_symbol,
      underlyingKey: m.underlying_key,
      underlyingType: m.underlying_type === 'INDEX' ? 'INDEX' : 'EQUITY',
      instrumentType: type,
      strike: type === 'FUT' ? null : (m.strike_price ?? null),
      expiry: istDateKey(new Date(m.expiry)),
      expiryMs: m.expiry,
      lotSize: m.lot_size,
      tickSize: m.tick_size / 100,
      freezeQuantity: m.freeze_quantity ?? Number.MAX_SAFE_INTEGER,
      weekly: m.weekly ?? false,
    });
  }
  return out;
}

export interface EquityInstrument {
  readonly instrumentKey: string;   // "NSE_EQ|INE002A01018"
  readonly symbol: string;          // "RELIANCE"
  readonly name: string;
  readonly isin: string | null;
  /** Price step in PAISE, as the master publishes it (10 = ₹0.10). The exchange refuses any other price. */
  readonly tickPaise?: number;
}

/**
 * Plain NSE equities from the same master — the full-market scan universe.
 * Only `EQ` series: BE/BZ/SM trade-for-trade and SME series have settlement
 * and liquidity rules the intraday engine is not built for.
 */
export function parseEquities(rows: readonly unknown[]): EquityInstrument[] {
  const out: EquityInstrument[] = [];
  for (const raw of rows) {
    const r = raw as Record<string, unknown>;
    if (r['segment'] !== 'NSE_EQ' || r['instrument_type'] !== 'EQ') continue;
    const key = r['instrument_key'];
    const symbol = r['trading_symbol'];
    if (typeof key !== 'string' || typeof symbol !== 'string') continue;
    out.push({
      instrumentKey: key,
      symbol,
      name: typeof r['short_name'] === 'string' ? r['short_name'] : typeof r['name'] === 'string' ? r['name'] : symbol,
      isin: typeof r['isin'] === 'string' ? r['isin'] : null,
      ...(typeof r['tick_size'] === 'number' && r['tick_size'] > 0 ? { tickPaise: r['tick_size'] } : {}),
    });
  }
  return out;
}

/** Stocks Upstox allows for intraday orders, refreshed daily; SDE (1 Jan 2027) was refused for not being on it. */
export const NSE_INTRADAY_URL = 'https://assets.upstox.com/market-quote/instruments/exchange/NSE_MIS.json.gz';

/** Instrument keys of the cash stocks on Upstox's intraday list. */
export const parseIntradayKeys = (rows: readonly unknown[]): Set<string> => new Set(rows.flatMap((raw) => {
  const r = raw as Record<string, unknown>;
  return r['segment'] === 'NSE_EQ' && typeof r['instrument_key'] === 'string' ? [r['instrument_key']] : [];
}));

/** The raw master rows — one download serves derivatives and equities. */
export async function fetchMasterRows(
  url: string = NSE_MASTER_URL,
  fetchFn: typeof fetch = fetch,
): Promise<unknown[]> {
  // Without a limit a stalled download holds up the stock finder for minutes.
  const res = await fetchFn(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`instrument master: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const rows: unknown = JSON.parse(gunzipSync(buf).toString('utf8'));
  if (!Array.isArray(rows)) throw new Error('instrument master: expected a JSON array');
  return rows;
}

export async function fetchMaster(
  url: string = NSE_MASTER_URL,
  fetchFn: typeof fetch = fetch,
): Promise<DerivativeContract[]> {
  const contracts = parseMaster(await fetchMasterRows(url, fetchFn));
  if (contracts.length === 0) throw new Error('instrument master: no NSE_FO contracts parsed');
  return contracts;
}

/** Calendar days from an IST date to an expiry date; 0 on expiry day. */
export function daysToExpiry(expiry: string, today: string): number {
  return Math.round((Date.parse(expiry) - Date.parse(today)) / 86_400_000);
}

export interface FnoUnderlyingInfo {
  readonly symbol: string;
  readonly underlyingKey: string;
  readonly underlyingType: 'INDEX' | 'EQUITY';
  readonly lotSize: number;
  readonly nearestExpiry: string;
}

export interface FnoQuoteSample {
  readonly ltp: number;
  readonly prevClose?: number;
  readonly volume: number;
  readonly bid?: number;
  readonly ask?: number;
}

export interface FnoAutoPick {
  readonly symbol: string;
  readonly underlyingKey: string;
  readonly changePct: number;
  readonly turnoverCr: number;
  readonly score: number;
}

const INDEX_PRIORITY: Readonly<Record<string, number>> = {
  NIFTY: 0,
  BANKNIFTY: 1,
  FINNIFTY: 2,
  MIDCPNIFTY: 3,
  NIFTYNXT50: 4,
};

/** A stock this far from its previous close leaves an F&O setup no room: the rules refuse it. */
export const FNO_PICK_MAX_MOVE_PCT = 3;

/**
 * The `limit` F&O stocks that trade the most money today and have moved less than `maxMovePct`, up or down.
 * Until 30 Dec 2026 the biggest movers were picked: 12 of the 22 names F&O watched were 4-9% down, the rules refused
 * them all and no trade came. 115 replayed sessions, June-Sep / Oct-Dec, % of the premium after costs: movers -4.9% (55
 * setups) / -3.1% (38), this pick -1.8% (90) / +5.8% (73).
 */
export function pickFnoAutoUnderlyings(
  universe: readonly FnoUnderlyingInfo[],
  quotes: ReadonlyMap<string, FnoQuoteSample>,
  opts: {
    readonly exclude?: ReadonlySet<string>;
    readonly limit: number;
    readonly minTurnoverCr?: number;
    readonly maxSpreadPct?: number;
    readonly maxMovePct?: number;
  },
): FnoAutoPick[] {
  if (opts.limit <= 0) return [];
  const minTurnover = opts.minTurnoverCr ?? 10;
  const maxSpread = opts.maxSpreadPct ?? 0.35;
  const scored: FnoAutoPick[] = [];

  for (const u of universe) {
    if (u.underlyingType !== 'EQUITY') continue;
    if (opts.exclude?.has(u.symbol)) continue;
    const q = quotes.get(u.underlyingKey);
    if (!q || !(q.ltp >= 50) || !(q.volume > 0)) continue;

    const turnoverCr = (q.ltp * q.volume) / 1e7;
    if (turnoverCr < minTurnover) continue;

    if (q.bid && q.ask && q.bid > 0 && q.ask > q.bid) {
      const spreadPct = ((q.ask - q.bid) / q.ltp) * 100;
      if (spreadPct > maxSpread) continue;
    }

    const ref = q.prevClose && q.prevClose > 0 ? q.prevClose : q.ltp;
    const changePct = ref > 0 ? ((q.ltp - ref) / ref) * 100 : 0;
    const absMove = Math.abs(changePct);
    if (absMove >= (opts.maxMovePct ?? FNO_PICK_MAX_MOVE_PCT)) continue;
    const score = turnoverCr;
    scored.push({
      symbol: u.symbol,
      underlyingKey: u.underlyingKey,
      changePct: Math.round(changePct * 100) / 100,
      turnoverCr: Math.round(turnoverCr * 10) / 10,
      score: Math.round(score * 1000) / 1000,
    });
  }

  return scored
    .sort((a, b) => b.score - a.score || b.turnoverCr - a.turnoverCr)
    .slice(0, opts.limit);
}

/** Lookup over one day's derivative contracts. */
export class FnoUniverse {
  private readonly bySymbol = new Map<string, DerivativeContract[]>();
  private readonly byKey = new Map<string, DerivativeContract>();

  constructor(contracts: readonly DerivativeContract[]) {
    for (const c of contracts) {
      this.byKey.set(c.instrumentKey, c);
      const list = this.bySymbol.get(c.underlyingSymbol) ?? [];
      list.push(c);
      this.bySymbol.set(c.underlyingSymbol, list);
    }
  }

  get size(): number {
    return this.byKey.size;
  }

  has(symbol: string): boolean {
    return this.bySymbol.has(symbol);
  }

  contract(instrumentKey: string): DerivativeContract | null {
    return this.byKey.get(instrumentKey) ?? null;
  }

  underlyingKey(symbol: string): string | null {
    return this.bySymbol.get(symbol)?.[0]?.underlyingKey ?? null;
  }

  /** Expiries still tradeable on `today`, nearest first. */
  expiries(symbol: string, kind: 'OPTION' | 'FUT', today: string): string[] {
    const set = new Set<string>();
    for (const c of this.bySymbol.get(symbol) ?? []) {
      if ((kind === 'FUT') !== (c.instrumentType === 'FUT')) continue;
      if (c.expiry >= today) set.add(c.expiry);
    }
    return [...set].sort();
  }

  /**
   * The future to read signals from. Rolls to the next month once the near
   * contract is within `rollDays` of expiry: volume migrates and the expiring
   * contract's candles stop being representative.
   */
  nearFuture(symbol: string, today: string, rollDays = 1): DerivativeContract | null {
    const futs = (this.bySymbol.get(symbol) ?? [])
      .filter((c) => c.instrumentType === 'FUT' && c.expiry >= today)
      .sort((a, b) => a.expiryMs - b.expiryMs);
    return futs.find((c) => daysToExpiry(c.expiry, today) > rollDays) ?? futs[0] ?? null;
  }

  option(symbol: string, expiry: string, strike: number, type: 'CE' | 'PE'): DerivativeContract | null {
    return (this.bySymbol.get(symbol) ?? []).find(
      (c) => c.instrumentType === type && c.expiry === expiry && c.strike === strike,
    ) ?? null;
  }

  /** Every tradeable F&O underlying in today's master (indices first, then stocks A–Z). */
  underlyings(today: string): FnoUnderlyingInfo[] {
    const out: FnoUnderlyingInfo[] = [];
    for (const symbol of this.bySymbol.keys()) {
      const fut = this.nearFuture(symbol, today);
      if (!fut) continue;
      const optExpiries = this.expiries(symbol, 'OPTION', today);
      if (optExpiries.length === 0) continue;
      out.push({
        symbol,
        underlyingKey: fut.underlyingKey,
        underlyingType: fut.underlyingType,
        lotSize: fut.lotSize,
        nearestExpiry: optExpiries[0] ?? fut.expiry,
      });
    }
    return out.sort((a, b) => {
      if (a.underlyingType !== b.underlyingType) return a.underlyingType === 'INDEX' ? -1 : 1;
      if (a.underlyingType === 'INDEX') {
        const pa = INDEX_PRIORITY[a.symbol] ?? 99;
        const pb = INDEX_PRIORITY[b.symbol] ?? 99;
        if (pa !== pb) return pa - pb;
      }
      return a.symbol.localeCompare(b.symbol);
    });
  }
}
