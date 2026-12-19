import { type Clock, type Result, SystemClock, err, ok } from '@tradeforger/core';
import type { UpstoxHttp } from './http.ts';
import { UpstoxError } from './errors.ts';
import { RateLimiter } from './ratelimit.ts';

/**
 * Upstox US Stocks API (`/v2/us/*`), verified against the docs 2026-12-19.
 *
 * Same OAuth token as the Indian APIs, but US investing must be activated in
 * the Upstox app first (else 403 UDAPI1316). The API has orders, funds,
 * holdings and market hours only — no prices, candles or stream — and only
 * MARKET / LIMIT DAY orders: no stop, bracket, GTT or modify.
 */

export const US_ERRORS = {
  NOT_ACTIVATED: 'UDAPI1316',
  /** Place/cancel not confirmed in time: the order may exist. Check the book by tag. */
  UNCONFIRMED: 'UDAPI1319',
  /** No LTP for a MARKET order; send a price. */
  NO_LTP: 'UDAPI1321',
  ORDER_FINISHED: 'UDAPI100040',
  ORDER_NOT_FOUND: 'UDAPI100010',
} as const;

/** Upstox US caps (UDAPI1310 / UDAPI1323). */
export const US_MIN_ORDER_USD = 1;
export const US_MAX_ORDER_USD = 40_000;

/** Place / cancel: 3 req/s. Everything else: 10 req/s. */
export const US_ORDER_LIMITS = { perSecond: 3, perMinute: 150, per30Min: 2000 } as const;
export const US_STANDARD_LIMITS = { perSecond: 10, perMinute: 400, per30Min: 2000 } as const;

export interface UsPlaceOrder {
  readonly instrumentKey: string;
  readonly side: 'BUY' | 'SELL';
  readonly orderType: 'MARKET' | 'LIMIT';
  /** Shares; up to 9 decimals for fractionable stocks. */
  readonly quantity: number;
  /** USD; required for LIMIT. */
  readonly price?: number;
  /** Max 40 chars; `/order/retrieve-all?tag=` matches it exactly. */
  readonly tag: string;
}

export interface UsOrder {
  readonly order_id: string;
  readonly instrument_key: string;
  readonly trading_symbol: string;
  readonly order_type: string;
  readonly transaction_type: 'BUY' | 'SELL';
  readonly price: number | null;
  readonly average_price: number | null;
  readonly quantity: number | null;
  readonly filled_quantity: number | null;
  readonly pending_quantity: number | null;
  /** e.g. open, scheduled, complete, cancelled, cancelled_partially, failed, failed_partially, expired. */
  readonly status: string;
  readonly status_message: string | null;
  readonly order_timestamp: string | null;
  readonly is_amo: boolean | null;
  readonly tag: string | null;
}

export interface UsHolding {
  readonly instrument_key: string;
  readonly trading_symbol: string;
  readonly average_price: number | null;
  readonly quantity: number;
  readonly available_quantity: number | null;
  readonly transaction_type: 'long' | 'short';
  readonly last_price: number | null;
}

export interface UsFunds {
  readonly available_to_trade: number;
  readonly available_to_withdraw: number;
  /** Settled cash. */
  readonly cash: number;
  readonly unsettled_cash: number;
  readonly exchange_rate: number | null;
}

export interface UsChargeEstimate {
  readonly trade_value: number;
  readonly brokerage: number;
  readonly gst: number;
  readonly regulatory_fee: number;
  readonly taf_fee: number;
  readonly cat_fee: number;
  readonly total_charges: number;
  readonly estimated_total: number;
}

export interface UsTiming {
  readonly exchange: string;
  /** Epoch ms. */
  readonly start_time: number;
  readonly end_time: number;
}

/** Terminal order states: nothing more will fill. */
export const US_FINAL_STATUSES: ReadonlySet<string> = new Set([
  'complete', 'cancelled', 'cancelled_partially', 'failed', 'failed_partially', 'expired', 'rejected',
]);

interface Envelope<T> { readonly status?: string; readonly data: T }

/** Round a USD price to what Upstox accepts: 2 dp at or above $1, 4 dp below (UDAPI1309). */
export function usPrice(p: number): number {
  const dp = p >= 1 ? 100 : 10_000;
  return Math.round(p * dp) / dp;
}

export class UpstoxUsClient {
  private readonly http: UpstoxHttp;
  private readonly orderLimiter: RateLimiter;
  private readonly standardLimiter: RateLimiter;

  constructor(http: UpstoxHttp, clock: Clock = SystemClock) {
    this.http = http;
    this.orderLimiter = new RateLimiter(US_ORDER_LIMITS, clock, 'us-order');
    this.standardLimiter = new RateLimiter(US_STANDARD_LIMITS, clock, 'us-standard');
  }

  private async call<T>(
    path: string,
    o: { method?: 'GET' | 'POST' | 'DELETE'; query?: Record<string, string>; body?: unknown; order?: boolean } = {},
  ): Promise<Result<T, UpstoxError>> {
    await (o.order ? this.orderLimiter : this.standardLimiter).acquire();
    const res = await this.http.request<Envelope<T>>(`/v2/us${path}`, {
      method: o.method ?? 'GET',
      ...(o.query ? { query: o.query } : {}),
      ...(o.body !== undefined ? { body: o.body } : {}),
      category: o.order ? 'order' : 'standard',
    });
    if (!res.ok) return res;
    if (!res.value || typeof res.value !== 'object' || !('data' in res.value)) {
      return err(new UpstoxError('SERVER_ERROR', `unexpected response from /v2/us${path}`));
    }
    return ok(res.value.data);
  }

  async placeOrder(o: UsPlaceOrder): Promise<Result<{ orderId: string }, UpstoxError>> {
    const body: Record<string, unknown> = {
      instrument_key: o.instrumentKey,
      transaction_type: o.side,
      order_type: o.orderType,
      validity: 'DAY',
      quantity: o.quantity,
      tag: o.tag.slice(0, 40),
    };
    if (o.orderType === 'LIMIT' || o.price !== undefined) body['price'] = usPrice(o.price ?? 0);
    const res = await this.call<{ order_id: string }>('/order/place', { method: 'POST', body, order: true });
    return res.ok ? ok({ orderId: res.value.order_id }) : res;
  }

  async cancelOrder(orderId: string): Promise<Result<void, UpstoxError>> {
    const res = await this.call<unknown>('/order/cancel', { method: 'DELETE', query: { order_id: orderId }, order: true });
    return res.ok ? ok(undefined) : res;
  }

  orders(tag?: string): Promise<Result<UsOrder[], UpstoxError>> {
    return this.call<UsOrder[]>('/order/retrieve-all', tag ? { query: { tag } } : {});
  }

  order(orderId: string): Promise<Result<UsOrder, UpstoxError>> {
    return this.call<UsOrder>('/order/details', { query: { order_id: orderId } });
  }

  holdings(): Promise<Result<UsHolding[], UpstoxError>> {
    return this.call<UsHolding[]>('/portfolio/holdings');
  }

  funds(): Promise<Result<UsFunds, UpstoxError>> {
    return this.call<UsFunds>('/funds');
  }

  estimate(o: { instrumentKey: string; side: 'BUY' | 'SELL'; quantity: number; price: number }): Promise<Result<UsChargeEstimate, UpstoxError>> {
    return this.call<UsChargeEstimate>('/order/estimate', {
      method: 'POST',
      body: {
        instrument_key: o.instrumentKey,
        transaction_type: o.side,
        order_type: 'LIMIT',
        quantity: o.quantity,
        price: usPrice(o.price),
      },
    });
  }

  /** Regular-session timings for a New York date (YYYY-MM-DD); empty on a weekend or holiday. */
  timings(date: string): Promise<Result<UsTiming[], UpstoxError>> {
    return this.call<UsTiming[]>(`/market/timings/${date}`);
  }

  status(): Promise<Result<{ exchange: string; status: string; last_updated: number }, UpstoxError>> {
    return this.call('/market/status');
  }
}

/** True when the failure means "the order may have been placed — look before retrying". */
export const isUnconfirmed = (e: UpstoxError): boolean =>
  e.code === US_ERRORS.UNCONFIRMED || e.kind === 'TIMEOUT' || e.kind === 'NETWORK' || e.kind === 'SERVER_ERROR';
