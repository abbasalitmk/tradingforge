import { gunzipSync } from 'node:zlib';
import { istDateKey } from '@tradeforger/core';
import type { UpstoxClient } from '@tradeforger/upstox';

export const MCX_MASTER_URL = 'https://assets.upstox.com/market-quote/instruments/exchange/MCX.json.gz';

export type McxBucket = 'BULLION' | 'ENERGY' | 'BASE_METAL' | 'AGRI';

export interface McxContractSpec {
  readonly underlying: string;
  readonly instrumentKey: string;
  readonly tradingSymbol: string;
  readonly instrumentType: 'FUTCOM' | 'OPTFUT' | 'FUT' | 'CE' | 'PE';
  readonly strike: number | null;
  readonly expiry: string; // YYYY-MM-DD
  readonly expiryMs: number;
  readonly lotSize: number;
  readonly qtyMultiplier: number;
  readonly tickSizeRs: number;
  readonly freezeQuantity: number;
  readonly bucket: McxBucket;
  readonly isAgri: boolean;
}

/**
 * Exact verified MCX contract multipliers & tick sizes.
 * Dynamic values from `MCX.json.gz` override lot/freeze/expiry, while these
 * guarantee exact P&L & ATR-sizing multiplier math even when broker metadata omits it.
 */
export const MCX_STATIC_SPECS: Readonly<Record<string, {
  readonly qtyMultiplier: number;
  readonly tickSizeRs: number;
  readonly bucket: McxBucket;
  readonly isAgri: boolean;
}>> = {
  GOLDM: { qtyMultiplier: 10, tickSizeRs: 1.0, bucket: 'BULLION', isAgri: false },
  GOLDPETAL: { qtyMultiplier: 1, tickSizeRs: 1.0, bucket: 'BULLION', isAgri: false },
  GOLD: { qtyMultiplier: 100, tickSizeRs: 1.0, bucket: 'BULLION', isAgri: false },
  SILVERM: { qtyMultiplier: 5, tickSizeRs: 1.0, bucket: 'BULLION', isAgri: false },
  SILVERMIC: { qtyMultiplier: 1, tickSizeRs: 1.0, bucket: 'BULLION', isAgri: false },
  SILVER: { qtyMultiplier: 30, tickSizeRs: 1.0, bucket: 'BULLION', isAgri: false },
  CRUDEOILM: { qtyMultiplier: 10, tickSizeRs: 1.0, bucket: 'ENERGY', isAgri: false },
  CRUDEOIL: { qtyMultiplier: 100, tickSizeRs: 1.0, bucket: 'ENERGY', isAgri: false },
  NATGASMINI: { qtyMultiplier: 250, tickSizeRs: 0.1, bucket: 'ENERGY', isAgri: false },
  NATURALGAS: { qtyMultiplier: 1250, tickSizeRs: 0.1, bucket: 'ENERGY', isAgri: false },
  COPPER: { qtyMultiplier: 2500, tickSizeRs: 0.05, bucket: 'BASE_METAL', isAgri: false },
  ZINCMINI: { qtyMultiplier: 1000, tickSizeRs: 0.05, bucket: 'BASE_METAL', isAgri: false },
  ZINC: { qtyMultiplier: 5000, tickSizeRs: 0.05, bucket: 'BASE_METAL', isAgri: false },
  ALUMINI: { qtyMultiplier: 1000, tickSizeRs: 0.05, bucket: 'BASE_METAL', isAgri: false },
  ALUMINIUM: { qtyMultiplier: 5000, tickSizeRs: 0.05, bucket: 'BASE_METAL', isAgri: false },
};

export function classifyMcxBucket(underlying: string): McxBucket {
  const u = underlying.toUpperCase();
  const known = MCX_STATIC_SPECS[u];
  if (known) return known.bucket;
  if (u.startsWith('GOLD') || u.startsWith('SILVER')) return 'BULLION';
  if (u.startsWith('CRUDE') || u.startsWith('NAT') || u.startsWith('ELEC')) return 'ENERGY';
  if (u.startsWith('COPPER') || u.startsWith('ZINC') || u.startsWith('ALUM') || u.startsWith('LEAD') || u.startsWith('NICKEL')) {
    return 'BASE_METAL';
  }
  return 'AGRI';
}

/** Count weekday trading days strictly between `fromDate` and `expiryDate` (YYYY-MM-DD). */
export function tradingDaysToExpiry(fromDate: Date, expiryIso: string): number {
  const fromKey = istDateKey(fromDate);
  if (fromKey >= expiryIso) return 0;
  const start = new Date(`${fromKey}T00:00:00Z`);
  const end = new Date(`${expiryIso}T00:00:00Z`);
  let days = 0;
  const cur = new Date(start.getTime() + 86_400_000);
  while (cur <= end) {
    const dow = cur.getUTCDay();
    if (dow >= 1 && dow <= 5) days += 1;
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return days;
}

interface RawMcxRow {
  segment?: string;
  instrument_key?: string;
  trading_symbol?: string;
  name?: string;
  instrument_type?: string;
  underlying_symbol?: string;
  asset_symbol?: string;
  expiry?: number | string;
  strike_price?: number;
  lot_size?: number;
  minimum_lot?: number;
  qty_multiplier?: number;
  tick_size?: number;
  freeze_quantity?: number;
}

export function parseMcxMasterRows(rows: readonly RawMcxRow[]): McxContractSpec[] {
  const out: McxContractSpec[] = [];
  for (const r of rows) {
    if (r.segment !== 'MCX_FO') continue;
    if (!r.instrument_key || !r.trading_symbol || !r.expiry) continue;

    const rawType = (r.instrument_type ?? '').toUpperCase();
    const instrumentType: McxContractSpec['instrumentType'] | null =
      rawType === 'FUTCOM' || rawType === 'FUT'
        ? 'FUTCOM'
        : rawType === 'OPTFUT' || rawType === 'CE' || rawType === 'PE'
          ? (rawType as 'OPTFUT' | 'CE' | 'PE')
          : null;
    if (!instrumentType) continue;

    const expiryMs = typeof r.expiry === 'number' ? r.expiry : Date.parse(String(r.expiry));
    if (!Number.isFinite(expiryMs)) continue;

    const underlying = (r.asset_symbol ?? r.underlying_symbol ?? r.name ?? r.trading_symbol.split(' ')[0] ?? '').toUpperCase();
    if (!underlying) continue;

    const known = MCX_STATIC_SPECS[underlying];
    const tickRaw = Number(r.tick_size ?? 0);
    // Upstox master publishes tick_size in paise (e.g. 100 = ₹1.00, 10 = ₹0.10, 5 = ₹0.05)
    const tickSizeRs = tickRaw > 0
      ? (tickRaw >= 1 && !Number.isInteger(tickRaw / 100) && tickRaw > 2 ? tickRaw / 100 : tickRaw >= 5 ? tickRaw / 100 : tickRaw)
      : (known?.tickSizeRs ?? 1.0);

    const qtyMultiplier = known?.qtyMultiplier
      ?? (r.qty_multiplier && r.qty_multiplier > 0 ? r.qty_multiplier : (r.lot_size && r.lot_size > 0 ? r.lot_size : 1));
    const lotSize = r.lot_size && r.lot_size > 0 ? r.lot_size : 1;
    const freezeQuantity = r.freeze_quantity && r.freeze_quantity > 0 ? r.freeze_quantity : 100;
    const bucket = known?.bucket ?? classifyMcxBucket(underlying);

    out.push({
      underlying,
      instrumentKey: r.instrument_key,
      tradingSymbol: r.trading_symbol,
      instrumentType,
      strike: r.strike_price && r.strike_price > 0 ? r.strike_price : null,
      expiry: istDateKey(new Date(expiryMs)),
      expiryMs,
      lotSize,
      qtyMultiplier,
      tickSizeRs,
      freezeQuantity,
      bucket,
      isAgri: known?.isAgri ?? bucket === 'AGRI',
    });
  }
  return out;
}

/**
 * Daily BOD MCX Instrument Master & Auto-Rollover Resolver.
 * Loads `MCX.json.gz` (plus fallback `/v2/instruments/search?exchanges=MCX`)
 * and automatically rolls active front-month futures whenever `daysToExpiry <= rolloverDays` (T-5).
 */
export class McxContractMaster {
  private contracts: McxContractSpec[] = [];
  private loadedDay = '';

  constructor(initial: readonly McxContractSpec[] = []) {
    this.contracts = [...initial];
  }

  seed(contracts: readonly McxContractSpec[], dayKey = ''): void {
    this.contracts = [...contracts];
    this.loadedDay = dayKey;
  }

  needsReload(now: Date): boolean {
    return this.loadedDay !== istDateKey(now) || this.contracts.length === 0;
  }

  async loadDailyMaster(now: Date = new Date(), url = MCX_MASTER_URL): Promise<number> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`MCX master fetch failed: HTTP ${res.status}`);
    const gz = Buffer.from(await res.arrayBuffer());
    const jsonText = gunzipSync(gz).toString('utf8');
    const rows = JSON.parse(jsonText) as RawMcxRow[];
    this.contracts = parseMcxMasterRows(rows);
    this.loadedDay = istDateKey(now);
    return this.contracts.length;
  }

  async searchSupplement(client: UpstoxClient, query: string): Promise<number> {
    const r = await client.searchInstruments(query, { exchanges: 'MCX' });
    if (!r.ok) return 0;
    let added = 0;
    for (const i of r.value) {
      if (this.contracts.some((c) => c.instrumentKey === i.instrumentKey)) continue;
      const underlying = i.tradingSymbol.split(/\s+/)[0]?.toUpperCase() ?? i.name.toUpperCase();
      const known = MCX_STATIC_SPECS[underlying];
      const farExpiry = new Date(Date.now() + 30 * 86_400_000);
      this.contracts.push({
        underlying,
        instrumentKey: i.instrumentKey,
        tradingSymbol: i.tradingSymbol,
        instrumentType: 'FUTCOM',
        strike: null,
        expiry: istDateKey(farExpiry),
        expiryMs: farExpiry.getTime(),
        lotSize: i.lotSize || 1,
        qtyMultiplier: known?.qtyMultiplier ?? (i.lotSize || 1),
        tickSizeRs: known?.tickSizeRs ?? (i.tickSize || 1),
        freezeQuantity: 100,
        bucket: known?.bucket ?? classifyMcxBucket(underlying),
        isAgri: known?.isAgri ?? false,
      });
      added += 1;
    }
    return added;
  }

  /**
   * Auto-select active front-month futures contract for `underlying`.
   * Automatically rolls to the next expiry whenever `tradingDaysToExpiry <= rolloverDays` (default T-5).
   */
  selectActiveFuture(
    underlying: string,
    now: Date,
    rolloverDays = 5,
  ): { contract: McxContractSpec; daysToExpiry: number; rolledFrom: string | null } | null {
    const u = underlying.toUpperCase();
    const futs = this.contracts
      .filter((c) => c.underlying === u && (c.instrumentType === 'FUTCOM' || c.instrumentType === 'FUT'))
      .sort((a, b) => a.expiryMs - b.expiryMs);

    if (futs.length === 0) return null;

    let rolledFrom: string | null = null;
    for (const c of futs) {
      const dte = tradingDaysToExpiry(now, c.expiry);
      if (dte > rolloverDays) {
        return { contract: c, daysToExpiry: dte, rolledFrom };
      }
      if (dte > 0 && rolledFrom === null) rolledFrom = c.tradingSymbol;
    }

    // Fallback to farthest contract if all are inside tender window
    const last = futs[futs.length - 1]!;
    return { contract: last, daysToExpiry: tradingDaysToExpiry(now, last.expiry), rolledFrom };
  }

  byKey(instrumentKey: string): McxContractSpec | undefined {
    return this.contracts.find((c) => c.instrumentKey === instrumentKey);
  }

  allContracts(): readonly McxContractSpec[] {
    return this.contracts;
  }
}
