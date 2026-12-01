import type { UpstoxClient } from '@tradeforger/upstox';
import type { LiveBrokerAdapter, LiveBrokerSubmitResult, ScopedOrderIntent } from './execution-gate.ts';
import type { LedgerPosition } from '../db/ledger-repo.ts';

/**
 * Production Upstox v3 HFT Live Broker Adapter.
 *
 * Strictly segment-scoped (`NSE_EQ`, `NSE_FO`, `MCX_FO`) so `exitAllSegment()`
 * NEVER blasts positions owned by the other two engines.
 * Uses `https://api-hft.upstox.com/v3/order/place`, `slice: true` for derivatives/MCX,
 * mandatory `tag` + `X-Algo-Name`, and classifies `UDAPI1161`/`UDAPI1250` without throwing.
 */
export class UpstoxLiveBrokerAdapter implements LiveBrokerAdapter {
  private readonly client: UpstoxClient;

  constructor(client: UpstoxClient) {
    this.client = client;
  }

  async submitEntry(
    intent: ScopedOrderIntent,
    meta: { limitPriceRs: number; tag: string; algoName: string },
  ): Promise<LiveBrokerSubmitResult> {
    const isDerivative = intent.segment === 'FO' || intent.segment === 'MCX';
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
      slice: isDerivative,
      ...(orderType === 'MARKET' ? { market_protection: -1 } : {}),
    };

    const res = await this.client.placeOrder(payload, { hft: true, algoName: meta.algoName });
    if (!res.ok) {
      return {
        ok: false,
        errorCode: res.error.code ?? res.error.kind,
        errorMessage: res.error.message,
      };
    }

    const d = res.value as { data?: { order_id?: string; order_ids?: string[] } };
    const brokerOrderId = d?.data?.order_id ?? d?.data?.order_ids?.[0];
    return {
      ok: true,
      brokerOrderId,
      fillPriceRs: orderType === 'LIMIT' ? meta.limitPriceRs : intent.ltpRs,
    };
  }

  async submitExit(
    position: LedgerPosition,
    meta: { exitPriceRs: number; tag: string; algoName: string; slice: boolean },
  ): Promise<LiveBrokerSubmitResult> {
    const exitSide = position.side === 'BUY' ? 'SELL' : 'BUY';
    const payload: Record<string, unknown> = {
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
    };

    const res = await this.client.placeOrder(payload, { hft: true, algoName: meta.algoName });
    if (!res.ok) {
      return {
        ok: false,
        errorCode: res.error.code ?? res.error.kind,
        errorMessage: res.error.message,
      };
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
      return { ok: false, closedCount: 0, errorMessage: res.error.message };
    }
    const ids = (res.value as { data?: { order_ids?: string[] } })?.data?.order_ids ?? [];
    return { ok: true, closedCount: ids.length };
  }
}
