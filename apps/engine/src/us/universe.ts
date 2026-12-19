import { gunzipSync } from 'node:zlib';

/**
 * Liquid US large caps and ETFs: tight spreads, deep books, clean 5-minute
 * bars. Intraday edge needs liquidity first; a thin name's spread eats the R.
 */
export const DEFAULT_US_UNIVERSE: readonly string[] = [
  'AAPL', 'MSFT', 'NVDA', 'AMZN', 'META', 'GOOGL', 'TSLA', 'AVGO', 'AMD', 'NFLX',
  'ORCL', 'CRM', 'ADBE', 'INTC', 'QCOM', 'MU', 'PLTR', 'UBER', 'SHOP', 'COIN',
  'JPM', 'BAC', 'GS', 'V', 'MA', 'XOM', 'CVX', 'LLY', 'UNH', 'JNJ',
  'WMT', 'COST', 'HD', 'DIS', 'BA', 'CAT', 'SMCI', 'ARM', 'QQQ', 'IWM',
];

/** The market proxy for the US market filter (the NIFTY's role on NSE). */
export const US_MARKET_SYMBOL = 'SPY';

export interface UsInstrument {
  readonly instrumentKey: string;
  readonly symbol: string;
  readonly name: string;
  readonly fractionable: boolean;
  readonly tradable: boolean;
  readonly isEtf: boolean;
}

export const US_MASTER_URL = 'https://assets.upstox.com/market-quote/instruments/exchange/US.json.gz';

interface MasterRow {
  instrument_key?: string;
  trading_symbol?: string;
  name?: string;
  fractionable?: boolean;
  tradable?: boolean;
  status?: string;
  is_etf?: boolean;
}

export function parseUsMaster(rows: readonly MasterRow[]): Map<string, UsInstrument> {
  const out = new Map<string, UsInstrument>();
  for (const r of rows) {
    if (!r.instrument_key || !r.trading_symbol) continue;
    out.set(r.trading_symbol.toUpperCase(), {
      instrumentKey: r.instrument_key,
      symbol: r.trading_symbol.toUpperCase(),
      name: r.name ?? r.trading_symbol,
      fractionable: r.fractionable === true,
      tradable: r.tradable !== false && (r.status ?? 'active') === 'active',
      isEtf: r.is_etf === true,
    });
  }
  return out;
}

/** Download and parse Upstox's US instrument master (~320 KB gzipped, refreshed daily by Upstox). */
export async function loadUsMaster(fetchFn: typeof fetch = fetch): Promise<Map<string, UsInstrument>> {
  const res = await fetchFn(US_MASTER_URL, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`US instrument master HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const rows = JSON.parse(gunzipSync(buf).toString('utf8')) as MasterRow[];
  return parseUsMaster(rows);
}

/**
 * The instrument for a symbol. Without the master, assume a whole-share,
 * tradable `US_EQ|SYMBOL` — Upstox rejects an unknown key (UDAPI1300), so a
 * wrong guess fails safe.
 */
export function usInstrument(master: ReadonlyMap<string, UsInstrument> | null, symbol: string): UsInstrument {
  const s = symbol.toUpperCase();
  return master?.get(s) ?? { instrumentKey: `US_EQ|${s}`, symbol: s, name: s, fractionable: false, tradable: true, isEtf: false };
}
