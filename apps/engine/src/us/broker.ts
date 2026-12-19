import { US_ERRORS, US_FINAL_STATUSES, isUnconfirmed, usPrice, type UpstoxUsClient, type UsOrder } from '@tradeforger/upstox';

export type UsBrokerId = 'PAPER' | 'UPSTOX';

export interface UsFill {
  readonly orderId: string;
  readonly quantity: number;
  readonly avgPrice: number;
  /** USD, this leg. */
  readonly charges: number;
}

export type UsOrderOutcome =
  | { readonly ok: true; readonly fill: UsFill }
  /** `unknown`: the order may exist at the broker — reconcile before acting again. */
  | { readonly ok: false; readonly reason: string; readonly unknown?: boolean };

export interface UsBuy {
  readonly tag: string;
  readonly instrumentKey: string;
  readonly quantity: number;
  readonly ltp: number;
  /** Marketable LIMIT at LTP + this %; never pays more. */
  readonly maxSlipPct: number;
  readonly timeoutMs: number;
}

export interface UsSell {
  readonly tag: string;
  readonly instrumentKey: string;
  readonly quantity: number;
  readonly ltp: number;
  readonly timeoutMs: number;
}

/**
 * One way to buy and sell US shares. Upstox's US API has no stop, bracket or
 * GTT orders, so a position's exits are the engine's own `sell` calls.
 */
export interface UsBroker {
  readonly id: UsBrokerId;
  buy(o: UsBuy): Promise<UsOrderOutcome>;
  sell(o: UsSell): Promise<UsOrderOutcome>;
}

const round4 = (n: number): number => Math.round(n * 10_000) / 10_000;

/** Simulated fills at the live price ± slippage, with a flat cost model. */
export class UsPaperBroker implements UsBroker {
  readonly id = 'PAPER' as const;
  private seq = 0;
  private readonly costs: () => { slippagePct: number; costPct: number; commissionUsd: number };
  constructor(costs: () => { slippagePct: number; costPct: number; commissionUsd: number }) {
    this.costs = costs;
  }

  private charges(notional: number): number {
    const c = this.costs();
    return round4((notional * c.costPct) / 100 + c.commissionUsd);
  }

  async buy(o: UsBuy): Promise<UsOrderOutcome> {
    const price = usPrice(o.ltp * (1 + this.costs().slippagePct / 100));
    return { ok: true, fill: { orderId: `paper-${++this.seq}`, quantity: o.quantity, avgPrice: price, charges: this.charges(price * o.quantity) } };
  }

  async sell(o: UsSell): Promise<UsOrderOutcome> {
    const price = usPrice(o.ltp * (1 - this.costs().slippagePct / 100));
    return { ok: true, fill: { orderId: `paper-${++this.seq}`, quantity: o.quantity, avgPrice: price, charges: this.charges(price * o.quantity) } };
  }
}

export type UsOrderApi = Pick<UpstoxUsClient, 'placeOrder' | 'cancelOrder' | 'order' | 'orders' | 'estimate'>;

export interface UsLiveBrokerOptions {
  readonly api: UsOrderApi;
  /** Defaults to a real timer; tests pass a no-op. */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
  readonly pollMs?: number;
  /** Fallback when Upstox's charge estimate fails: % of notional. */
  readonly fallbackCostPct?: number;
  readonly log?: (msg: string) => void;
}

/**
 * Real orders through Upstox `/v2/us`. There is no order stream, so fills are
 * polled. Every order carries a unique tag, so an order whose outcome is
 * unknown (UDAPI1319, timeout) is looked up in the order book instead of being
 * blindly re-sent — a duplicate buy doubles the risk, a duplicate sell opens a short.
 */
export class UsLiveBroker implements UsBroker {
  readonly id = 'UPSTOX' as const;
  private readonly o: Required<Omit<UsLiveBrokerOptions, 'log'>> & Pick<UsLiveBrokerOptions, 'log'>;

  constructor(opts: UsLiveBrokerOptions) {
    this.o = {
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      now: () => Date.now(),
      pollMs: 1_500,
      fallbackCostPct: 0.1,
      ...opts,
    };
  }

  async buy(b: UsBuy): Promise<UsOrderOutcome> {
    const limit = usPrice(b.ltp * (1 + b.maxSlipPct / 100));
    const placed = await this.place({ instrumentKey: b.instrumentKey, side: 'BUY', orderType: 'LIMIT', quantity: b.quantity, price: limit, tag: b.tag });
    if (!placed.ok) return placed;
    return this.settle(placed.orderId, b.instrumentKey, 'BUY', b.quantity, limit, b.timeoutMs);
  }

  async sell(s: UsSell): Promise<UsOrderOutcome> {
    let placed = await this.place({ instrumentKey: s.instrumentKey, side: 'SELL', orderType: 'MARKET', quantity: s.quantity, tag: s.tag });
    if (!placed.ok && placed.reason.includes(US_ERRORS.NO_LTP)) {
      // No LTP at Upstox for a MARKET order: a marketable LIMIT 1% under ours.
      placed = await this.place({
        instrumentKey: s.instrumentKey, side: 'SELL', orderType: 'LIMIT', quantity: s.quantity, price: usPrice(s.ltp * 0.99), tag: `${s.tag}L`,
      });
    }
    if (!placed.ok) return placed;
    return this.settle(placed.orderId, s.instrumentKey, 'SELL', s.quantity, s.ltp, s.timeoutMs);
  }

  private async place(req: Parameters<UsOrderApi['placeOrder']>[0]): Promise<{ ok: true; orderId: string } | { ok: false; reason: string; unknown?: boolean }> {
    const r = await this.o.api.placeOrder(req);
    if (r.ok) return { ok: true, orderId: r.value.orderId };
    const reason = `${r.error.code ?? r.error.kind}: ${r.error.message}`;
    if (!isUnconfirmed(r.error)) return { ok: false, reason };
    this.o.log?.(`[us] ${req.side} ${req.instrumentKey} unconfirmed (${reason}) — checking the order book for tag ${req.tag}`);
    for (let i = 0; i < 3; i++) {
      await this.o.sleep(2_000);
      const book = await this.o.api.orders(req.tag);
      const found = book.ok ? book.value.find((x) => x.transaction_type === req.side) : undefined;
      if (found) return { ok: true, orderId: found.order_id };
    }
    return { ok: false, reason: `order outcome unknown (${reason})`, unknown: true };
  }

  /** Poll until filled, final, or timed out; on time-out cancel the rest and report what filled. */
  private async settle(orderId: string, instrumentKey: string, side: 'BUY' | 'SELL', wanted: number, refPrice: number, timeoutMs: number): Promise<UsOrderOutcome> {
    const deadline = this.o.now() + timeoutMs;
    let last: UsOrder | null = null;
    for (;;) {
      const d = await this.o.api.order(orderId);
      if (d.ok) {
        last = d.value;
        if (US_FINAL_STATUSES.has(last.status) || (last.filled_quantity ?? 0) >= wanted - 1e-9) break;
      }
      if (this.o.now() >= deadline) break;
      await this.o.sleep(this.o.pollMs);
    }
    if (!last || !US_FINAL_STATUSES.has(last.status)) {
      if (!last || (last.filled_quantity ?? 0) < wanted - 1e-9) {
        const c = await this.o.api.cancelOrder(orderId);
        if (!c.ok && c.error.code !== US_ERRORS.ORDER_FINISHED) {
          this.o.log?.(`[us] cancel ${orderId} failed: ${c.error.message}`);
        }
        await this.o.sleep(this.o.pollMs);
        const after = await this.o.api.order(orderId);
        if (after.ok) last = after.value;
      }
    }
    const filled = last?.filled_quantity ?? 0;
    if (!last) return { ok: false, reason: `no status for order ${orderId}`, unknown: true };
    if (!(filled > 0)) return { ok: false, reason: `${side} ${last.status}${last.status_message ? `: ${last.status_message}` : ''}` };
    const avgPrice = last.average_price && last.average_price > 0 ? last.average_price : refPrice;
    return { ok: true, fill: { orderId, quantity: filled, avgPrice, charges: await this.charges(instrumentKey, side, filled, avgPrice) } };
  }

  private async charges(instrumentKey: string, side: 'BUY' | 'SELL', quantity: number, price: number): Promise<number> {
    const e = await this.o.api.estimate({ instrumentKey, side, quantity, price }).catch(() => null);
    if (e?.ok) return round4(e.value.total_charges);
    return round4((quantity * price * this.o.fallbackCostPct) / 100);
  }
}
