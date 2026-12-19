import type { Candle } from '@tradeforger/core';

/**
 * US prices. Upstox's US API has none (no candles, no LTP, no stream), so the
 * engine reads them from a market-data provider behind this interface.
 * Per-symbol failures are left out of the result, never thrown.
 */
export interface UsMarketData {
  readonly name: 'yahoo' | 'alpaca';
  /** Regular-session 5-minute bars, oldest first, over the last `days` sessions (in-progress bar included). */
  bars5m(symbols: readonly string[], days: number): Promise<Map<string, Candle[]>>;
  /** Daily bars, oldest first, about a year. */
  daily(symbols: readonly string[]): Promise<Map<string, Candle[]>>;
  /** Latest trade price. */
  quotes(symbols: readonly string[]): Promise<Map<string, { price: number; at: number }>>;
  /** Last provider error, for the dashboard. */
  readonly lastError: string | null;
}

export type FetchFn = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

async function getJson(fetchFn: FetchFn, url: string, headers: Record<string, string>, timeoutMs = 10_000): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, { headers, signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** Run `fn` over `items`, at most `limit` at a time. */
async function pool<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]!);
  });
  await Promise.all(workers);
}

// ───────────────────────────────── Yahoo ─────────────────────────────────

interface YahooChart {
  chart?: {
    result?: Array<{
      meta?: { regularMarketPrice?: number; regularMarketTime?: number };
      timestamp?: number[];
      indicators?: { quote?: Array<{ open?: (number | null)[]; high?: (number | null)[]; low?: (number | null)[]; close?: (number | null)[]; volume?: (number | null)[] }> };
    }> | null;
    error?: { description?: string } | null;
  };
}

/** Yahoo spells class shares with a dash (BRK-B); Upstox with a dot (BRK.B). */
const yahooSymbol = (s: string): string => s.replace('.', '-');

export function parseYahooChart(body: unknown): { candles: Candle[]; price: number | null; at: number | null } {
  const r = (body as YahooChart)?.chart?.result?.[0];
  if (!r) {
    const why = (body as YahooChart)?.chart?.error?.description;
    throw new Error(why ?? 'empty chart');
  }
  const ts = r.timestamp ?? [];
  const q = r.indicators?.quote?.[0] ?? {};
  const candles: Candle[] = [];
  for (let i = 0; i < ts.length; i++) {
    const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
    if (o == null || h == null || l == null || c == null) continue;
    candles.push({ ts: ts[i]! * 1000, open: o, high: h, low: l, close: c, volume: q.volume?.[i] ?? 0 });
  }
  const price = r.meta?.regularMarketPrice ?? null;
  const at = r.meta?.regularMarketTime ? r.meta.regularMarketTime * 1000 : null;
  return { candles, price, at };
}

/** Yahoo Finance chart API: no key, consolidated volume, one symbol per call. */
export class YahooUsData implements UsMarketData {
  readonly name = 'yahoo' as const;
  lastError: string | null = null;
  private readonly fetchFn: FetchFn;
  private readonly base: string;
  private static readonly HEADERS = { 'user-agent': 'Mozilla/5.0 (TradeForger US engine)', accept: 'application/json' };

  constructor(fetchFn: FetchFn = fetch as unknown as FetchFn, base = 'https://query1.finance.yahoo.com') {
    this.fetchFn = fetchFn;
    this.base = base;
  }

  private async chart(symbol: string, interval: string, range: string) {
    const url = `${this.base}/v8/finance/chart/${encodeURIComponent(yahooSymbol(symbol))}?interval=${interval}&range=${range}&includePrePost=false`;
    return parseYahooChart(await getJson(this.fetchFn, url, YahooUsData.HEADERS));
  }

  private async each<T>(symbols: readonly string[], fn: (s: string) => Promise<T | null>): Promise<Map<string, T>> {
    const out = new Map<string, T>();
    let failures = 0;
    await pool(symbols, 4, async (s) => {
      try {
        const v = await fn(s);
        if (v !== null) out.set(s, v);
      } catch (e) {
        failures++;
        this.lastError = `${s}: ${e instanceof Error ? e.message : String(e)}`;
      }
    });
    if (failures === 0 && out.size > 0) this.lastError = null;
    return out;
  }

  bars5m(symbols: readonly string[], days: number): Promise<Map<string, Candle[]>> {
    const range = days <= 1 ? '1d' : days <= 5 ? '5d' : '1mo';
    return this.each(symbols, async (s) => (await this.chart(s, '5m', range)).candles);
  }

  daily(symbols: readonly string[]): Promise<Map<string, Candle[]>> {
    return this.each(symbols, async (s) => (await this.chart(s, '1d', '1y')).candles);
  }

  quotes(symbols: readonly string[]): Promise<Map<string, { price: number; at: number }>> {
    return this.each(symbols, async (s) => {
      const r = await this.chart(s, '1d', '1d');
      return r.price !== null && r.price > 0 ? { price: r.price, at: r.at ?? Date.now() } : null;
    });
  }
}

// ───────────────────────────────── Alpaca ─────────────────────────────────

interface AlpacaBar { t: string; o: number; h: number; l: number; c: number; v: number }

/** Alpaca Market Data v2 (free IEX feed): official API, many symbols per call. */
export class AlpacaUsData implements UsMarketData {
  readonly name = 'alpaca' as const;
  lastError: string | null = null;
  private readonly fetchFn: FetchFn;
  private readonly headers: Record<string, string>;
  private readonly feed: string;
  private readonly base = 'https://data.alpaca.markets';

  constructor(keyId: string, secret: string, opts: { fetchFn?: FetchFn; feed?: 'iex' | 'sip' } = {}) {
    this.fetchFn = opts.fetchFn ?? (fetch as unknown as FetchFn);
    this.headers = { 'APCA-API-KEY-ID': keyId, 'APCA-API-SECRET-KEY': secret, accept: 'application/json' };
    this.feed = opts.feed ?? 'iex';
  }

  private async bars(symbols: readonly string[], timeframe: string, startMs: number): Promise<Map<string, Candle[]>> {
    const out = new Map<string, Candle[]>();
    try {
      for (let i = 0; i < symbols.length; i += 50) {
        const chunk = symbols.slice(i, i + 50);
        let page: string | null = null;
        do {
          const q = new URLSearchParams({
            symbols: chunk.join(','),
            timeframe,
            start: new Date(startMs).toISOString(),
            limit: '10000',
            feed: this.feed,
            adjustment: 'raw',
          });
          if (page) q.set('page_token', page);
          const body = await getJson(this.fetchFn, `${this.base}/v2/stocks/bars?${q}`, this.headers) as {
            bars?: Record<string, AlpacaBar[]>; next_page_token?: string | null;
          };
          for (const [sym, rows] of Object.entries(body.bars ?? {})) {
            const list = out.get(sym) ?? [];
            for (const b of rows) list.push({ ts: Date.parse(b.t), open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v });
            out.set(sym, list);
          }
          page = body.next_page_token ?? null;
        } while (page);
      }
      this.lastError = null;
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e);
    }
    return out;
  }

  bars5m(symbols: readonly string[], days: number): Promise<Map<string, Candle[]>> {
    // Calendar days, padded for weekends; the engine keeps regular-session bars only.
    return this.bars(symbols, '5Min', Date.now() - (days + 3) * 86_400_000);
  }

  daily(symbols: readonly string[]): Promise<Map<string, Candle[]>> {
    return this.bars(symbols, '1Day', Date.now() - 400 * 86_400_000);
  }

  async quotes(symbols: readonly string[]): Promise<Map<string, { price: number; at: number }>> {
    const out = new Map<string, { price: number; at: number }>();
    try {
      const q = new URLSearchParams({ symbols: symbols.join(','), feed: this.feed });
      const body = await getJson(this.fetchFn, `${this.base}/v2/stocks/trades/latest?${q}`, this.headers) as {
        trades?: Record<string, { p: number; t: string }>;
      };
      for (const [sym, t] of Object.entries(body.trades ?? {})) {
        if (t.p > 0) out.set(sym, { price: t.p, at: Date.parse(t.t) });
      }
      this.lastError = null;
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e);
    }
    return out;
  }
}
