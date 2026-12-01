import type { UpstoxClient } from '@tradeforger/upstox';
import type {
  LiveBrokerAdapter,
  LiveBrokerSubmitResult,
  ScopedOrderIntent,
  LedgerPosition,
} from '@tradeforger/platform';

export interface McxApiDisabledBanner {
  readonly code: 'UDAPI1161' | 'UDAPI1250';
  readonly message: string;
  readonly detectedAt: number;
}

/**
 * Clean swappable broker abstraction for Live MCX execution.
 * Any alternate live MCX broker adapter can implement this interface later
 * without modifying MCX strategies, MCXRiskManager, or the Tab 3 UI.
 */
export interface CommodityOrderExecutor extends LiveBrokerAdapter {
  getApiDisabledBanner(): McxApiDisabledBanner | null;
  clearApiDisabledBanner(): void;
  fetchAvailableCommodityMarginRs(): Promise<number | null>;
}

const MCX_DISABLED_CODES = new Set(['UDAPI1161', 'UDAPI1250']);

/**
 * Upstox v3 HFT Live MCX Executor with Graceful `UDAPI1161` / `UDAPI1250` Handling.
 *
 *  - Routes orders via Upstox v3 HFT (`https://api-hft.upstox.com/v3/order/place`,
 *    `product: 'I' | 'D'`, `slice: true`, `tag: strategyId`, `X-Algo-Name`, marketable LIMIT).
 *  - Performs pre-trade margin check (`GET /v2/user/get-funds-and-margin?segment=COM`).
 *  - Scopes flatten strictly to `POST /v2/order/positions/exit?segment=MCX_FO`.
 *  - On `UDAPI1161` / `UDAPI1250` (*MCX orders via API temporarily disabled*):
 *    stops retries immediately, latches a clean non-blocking Tab 3 warning banner,
 *    and leaves live market data, MCX Paper Mode, Equity, and F&O 100% unaffected.
 */
export class UpstoxMcxLiveExecutor implements CommodityOrderExecutor {
  private readonly client: UpstoxClient;
  private banner: McxApiDisabledBanner | null = null;

  constructor(client: UpstoxClient) {
    this.client = client;
  }

  getApiDisabledBanner(): McxApiDisabledBanner | null {
    return this.banner;
  }

  clearApiDisabledBanner(): void {
    this.banner = null;
  }

  async fetchAvailableCommodityMarginRs(): Promise<number | null> {
    const r = await this.client.commodityFunds();
    return r.ok ? r.value.available : null;
  }

  async submitEntry(
    intent: ScopedOrderIntent,
    meta: { limitPriceRs: number; tag: string; algoName: string },
  ): Promise<LiveBrokerSubmitResult> {
    if (this.banner) {
      return {
        ok: false,
        errorCode: this.banner.code,
        errorMessage: `MCX Live API paused (${this.banner.code}): ${this.banner.message}`,
      };
    }

    // Pre-trade commodity margin check when funds endpoint responds
    const avail = await this.fetchAvailableCommodityMarginRs();
    if (avail !== null && avail <= 0) {
      return { ok: false, errorCode: 'INSUFFICIENT_COM_MARGIN', errorMessage: 'Zero available MCX commodity margin' };
    }

    const orderType = intent.orderType === 'MARKETABLE_LIMIT' ? 'LIMIT' : 'MARKET';
    const payload: Record<string, unknown> = {
      quantity: intent.quantity,
      product: intent.product,
      validity: 'DAY',
      price: orderType === 'LIMIT' ? meta.limitPriceRs : 0,
      tag: meta.tag,
      instrument_token: intent.instrumentKey,
      order_type: orderType,
      transaction_type: intent.side,
      disclosed_quantity: 0,
      trigger_price: 0,
      is_amo: false,
      slice: true,
      ...(orderType === 'MARKET' ? { market_protection: -1 } : {}),
    };

    const res = await this.client.placeOrder(payload, { hft: true, algoName: meta.algoName });
    if (!res.ok) {
      const code = res.error.code ?? res.error.kind;
      if (MCX_DISABLED_CODES.has(code) || res.error.kind === 'MCX_API_DISABLED') {
        this.banner = {
          code: (code === 'UDAPI1161' ? 'UDAPI1161' : 'UDAPI1250'),
          message: res.error.message || 'MCX orders via Upstox API are temporarily disabled. Live data & Paper Mode continue unaffected.',
          detectedAt: Date.now(),
        };
      }
      return {
        ok: false,
        errorCode: code,
        errorMessage: res.error.message,
      };
    }

    const d = res.value as { data?: { order_id?: string; order_ids?: string[] } };
    return {
      ok: true,
      brokerOrderId: d?.data?.order_id ?? d?.data?.order_ids?.[0],
      fillPriceRs: orderType === 'LIMIT' ? meta.limitPriceRs : intent.ltpRs,
    };
  }

  async submitExit(
    position: LedgerPosition,
    meta: { exitPriceRs: number; tag: string; algoName: string; slice: boolean },
  ): Promise<LiveBrokerSubmitResult> {
    const exitSide = position.side === 'BUY' ? 'SELL' : 'BUY';
    const res = await this.client.placeOrder(
      {
        quantity: position.quantity,
        product: position.product,
        validity: 'DAY',
        price: 0,
        tag: meta.tag,
        instrument_token: position.instrumentKey,
        order_type: 'MARKET',
        transaction_type: exitSide,
        disclosed_quantity: 0,
        trigger_price: 0,
        is_amo: false,
        slice: meta.slice,
        market_protection: -1,
      },
      { hft: true, algoName: meta.algoName },
    );

    if (!res.ok) {
      const code = res.error.code ?? res.error.kind;
      if (MCX_DISABLED_CODES.has(code) || res.error.kind === 'MCX_API_DISABLED') {
        this.banner = {
          code: (code === 'UDAPI1161' ? 'UDAPI1161' : 'UDAPI1250'),
          message: res.error.message || 'MCX orders via Upstox API are temporarily disabled.',
          detectedAt: Date.now(),
        };
      }
      return { ok: false, errorCode: code, errorMessage: res.error.message };
    }

    const d = res.value as { data?: { order_id?: string; order_ids?: string[] } };
    return {
      ok: true,
      brokerOrderId: d?.data?.order_id ?? d?.data?.order_ids?.[0],
      fillPriceRs: meta.exitPriceRs,
    };
  }

  async exitAllSegment(segment: 'NSE_EQ' | 'NSE_FO' | 'MCX_FO'): Promise<{
    ok: boolean;
    closedCount: number;
    errorMessage?: string;
  }> {
    const res = await this.client.exitAllPositions({ segment });
    if (!res.ok) {
      const code = res.error.code ?? res.error.kind;
      if (MCX_DISABLED_CODES.has(code) || res.error.kind === 'MCX_API_DISABLED') {
        this.banner = {
          code: (code === 'UDAPI1161' ? 'UDAPI1161' : 'UDAPI1250'),
          message: res.error.message || 'MCX orders via Upstox API are temporarily disabled.',
          detectedAt: Date.now(),
        };
      }
      return { ok: false, closedCount: 0, errorMessage: res.error.message };
    }
    const ids = (res.value as { data?: { order_ids?: string[] } })?.data?.order_ids ?? [];
    return { ok: true, closedCount: ids.length };
  }
}
