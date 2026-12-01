import type { Sql } from '@tradeforger/db';
import {
  ALL_LEDGERS,
  type EngineId,
  type EngineMode,
  type LedgerId,
  type Side,
  type Product,
  type SegmentChargesBreakdown,
  istDateKey,
} from '@tradeforger/core';

export interface LedgerPosition {
  readonly id: string;
  readonly ledger: LedgerId;
  readonly engine: EngineId;
  readonly mode: EngineMode;
  readonly strategyId: string;
  readonly instrumentKey: string;
  readonly symbol: string;
  readonly segment: 'EQ' | 'FO' | 'MCX';
  readonly side: Side;
  readonly product: Product;
  readonly quantity: number;
  readonly qtyMultiplier: number;
  readonly entryPrice: number;
  readonly currentPrice: number;
  readonly stopLoss: number;
  readonly target: number;
  readonly brokerOrderId?: string | undefined;
  readonly gttOrderId?: string | undefined;
  readonly bucket?: string | undefined;
  readonly openedAt: number;
  readonly updatedAt: number;
  readonly state: 'OPEN' | 'CLOSING' | 'CLOSED';
  readonly unrealisedPnlRs: number;
  readonly meta?: Record<string, unknown> | undefined;
}

export interface LedgerOrder {
  readonly id: string;
  readonly ledger: LedgerId;
  readonly engine: EngineId;
  readonly positionId?: string | undefined;
  readonly strategyId: string;
  readonly brokerOrderId?: string | undefined;
  readonly instrumentKey: string;
  readonly symbol: string;
  readonly side: Side;
  readonly orderType: string;
  readonly product: Product;
  readonly quantity: number;
  readonly qtyMultiplier: number;
  readonly priceRs: number;
  readonly fillPriceRs?: number | undefined;
  readonly status: 'PLACED' | 'FILLED' | 'REJECTED' | 'CANCELLED';
  readonly tag?: string | undefined;
  readonly chargesRs: number;
  readonly detail?: string | undefined;
  readonly createdAt: number;
}

export interface LedgerRejection {
  readonly id: string;
  readonly ledger: LedgerId;
  readonly engine: EngineId;
  readonly strategyId?: string | undefined;
  readonly symbol: string;
  readonly reasonCode: string;
  readonly detail: string;
  readonly createdAt: number;
}

export interface LedgerClosedTrade {
  readonly id: string;
  readonly ledger: LedgerId;
  readonly engine: EngineId;
  readonly mode: EngineMode;
  readonly positionId: string;
  readonly strategyId: string;
  readonly instrumentKey: string;
  readonly symbol: string;
  readonly segment: 'EQ' | 'FO' | 'MCX';
  readonly side: Side;
  readonly product: Product;
  readonly quantity: number;
  readonly qtyMultiplier: number;
  readonly entryPrice: number;
  readonly exitPrice: number;
  readonly grossPnlRs: number;
  readonly chargesRs: number;
  readonly netPnlRs: number;
  readonly chargesBreakdown?: SegmentChargesBreakdown | undefined;
  readonly exitReason: string;
  readonly openedAt: number;
  readonly closedAt: number;
}

export interface LedgerDailyStats {
  readonly ledger: LedgerId;
  readonly tradeDate: string;
  readonly realisedPnlRs: number;
  readonly unrealisedPnlRs: number;
  readonly chargesRs: number;
  readonly netPnlRs: number;
  readonly ordersToday: number;
  readonly tradesToday: number;
  readonly consecutiveLosses: number;
  readonly cooldownUntilMs: number | null;
  readonly halted: boolean;
  readonly haltReason: string | null;
}

export interface LedgerRepository {
  openPositions(ledger: LedgerId): LedgerPosition[];
  upsertPosition(pos: LedgerPosition): void;
  closePosition(ledger: LedgerId, positionId: string, trade: LedgerClosedTrade): void;
  modifyStopLoss(ledger: LedgerId, positionId: string, newStopLoss: number): LedgerPosition | null;
  recordOrder(order: LedgerOrder): void;
  recordRejection(rej: Omit<LedgerRejection, 'id'>): LedgerRejection;
  orders(ledger: LedgerId, limit?: number): LedgerOrder[];
  rejections(ledger: LedgerId, limit?: number): LedgerRejection[];
  trades(ledger: LedgerId, limit?: number): LedgerClosedTrade[];
  dailyStats(ledger: LedgerId, nowMs?: number): LedgerDailyStats;
  setCooldown(ledger: LedgerId, untilMs: number): void;
  setHalted(ledger: LedgerId, halted: boolean, reason?: string | null): void;
}

interface PartitionBucket {
  positions: Map<string, LedgerPosition>;
  orders: LedgerOrder[];
  rejections: LedgerRejection[];
  trades: LedgerClosedTrade[];
  tradeDate: string;
  realisedPnlRs: number;
  chargesRs: number;
  ordersToday: number;
  tradesToday: number;
  consecutiveLosses: number;
  cooldownUntilMs: number | null;
  halted: boolean;
  haltReason: string | null;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * Six-Partition Isolated Ledger Repository.
 *
 * Maintains 6 completely disjoint in-memory partitions:
 *   equity_paper | equity_live | fno_paper | fno_live | mcx_paper | mcx_live
 * with optional asynchronous write-through to PostgreSQL tables created in
 * migration `0014_multi_engine_ledgers.sql`.
 */
export class PartitionedLedgerRepository implements LedgerRepository {
  private readonly buckets = new Map<LedgerId, PartitionBucket>();
  private readonly sql: Sql | null;
  private rejSeq = 1;

  constructor(sql: Sql | null = null) {
    this.sql = sql;
    const today = istDateKey(new Date());
    for (const id of ALL_LEDGERS) {
      this.buckets.set(id, {
        positions: new Map(),
        orders: [],
        rejections: [],
        trades: [],
        tradeDate: today,
        realisedPnlRs: 0,
        chargesRs: 0,
        ordersToday: 0,
        tradesToday: 0,
        consecutiveLosses: 0,
        cooldownUntilMs: null,
        halted: false,
        haltReason: null,
      });
    }
  }

  private bucket(ledger: LedgerId, nowMs = Date.now()): PartitionBucket {
    const b = this.buckets.get(ledger)!;
    const today = istDateKey(new Date(nowMs));
    if (b.tradeDate !== today) {
      b.tradeDate = today;
      b.realisedPnlRs = 0;
      b.chargesRs = 0;
      b.ordersToday = 0;
      b.tradesToday = 0;
      b.consecutiveLosses = 0;
      b.cooldownUntilMs = null;
      b.halted = false;
      b.haltReason = null;
    }
    return b;
  }

  openPositions(ledger: LedgerId): LedgerPosition[] {
    const b = this.buckets.get(ledger)!;
    return [...b.positions.values()].filter((p) => p.state !== 'CLOSED');
  }

  upsertPosition(pos: LedgerPosition): void {
    const b = this.bucket(pos.ledger, pos.updatedAt);
    // Enforce per-ledger uniqueness of open position per instrument (allows Paper+Live on same symbol!)
    if (pos.state !== 'CLOSED') {
      for (const existing of b.positions.values()) {
        if (existing.id !== pos.id && existing.state !== 'CLOSED' && existing.instrumentKey === pos.instrumentKey) {
          throw new Error(`duplicate open position for ${pos.instrumentKey} in ledger ${pos.ledger}`);
        }
      }
    }
    b.positions.set(pos.id, pos);
  }

  modifyStopLoss(ledger: LedgerId, positionId: string, newStopLoss: number): LedgerPosition | null {
    const b = this.buckets.get(ledger)!;
    const prev = b.positions.get(positionId);
    if (!prev || prev.state === 'CLOSED') return null;
    const updated: LedgerPosition = { ...prev, stopLoss: newStopLoss, updatedAt: Date.now() };
    b.positions.set(positionId, updated);
    return updated;
  }

  closePosition(ledger: LedgerId, positionId: string, trade: LedgerClosedTrade): void {
    if (trade.ledger !== ledger) {
      throw new Error(`cross-ledger write refused: target=${ledger}, trade=${trade.ledger}`);
    }
    const b = this.bucket(ledger, trade.closedAt);
    const prev = b.positions.get(positionId);
    if (prev) {
      b.positions.set(positionId, { ...prev, state: 'CLOSED', currentPrice: trade.exitPrice, unrealisedPnlRs: 0, updatedAt: trade.closedAt });
    }
    b.trades.unshift(trade);
    if (b.trades.length > 500) b.trades.length = 500;
    b.tradesToday += 1;
    b.realisedPnlRs = round2(b.realisedPnlRs + trade.netPnlRs);
    b.chargesRs = round2(b.chargesRs + trade.chargesRs);
    if (trade.netPnlRs < 0) b.consecutiveLosses += 1;
    else if (trade.netPnlRs > 0) b.consecutiveLosses = 0;

    if (this.sql) {
      void this.persistClosedTrade(trade, b).catch((e) => console.error('[ledger-repo] trade persist failed:', e));
    }
  }

  recordOrder(order: LedgerOrder): void {
    const b = this.bucket(order.ledger, order.createdAt);
    b.orders.unshift(order);
    if (b.orders.length > 500) b.orders.length = 500;
    b.ordersToday += 1;
    if (this.sql) {
      void this.persistOrder(order).catch((e) => console.error('[ledger-repo] order persist failed:', e));
    }
  }

  recordRejection(rej: Omit<LedgerRejection, 'id'>): LedgerRejection {
    const b = this.bucket(rej.ledger, rej.createdAt);
    const full: LedgerRejection = { ...rej, id: `rej_${this.rejSeq++}` };
    b.rejections.unshift(full);
    if (b.rejections.length > 300) b.rejections.length = 300;
    if (this.sql) {
      void this.persistRejection(full).catch((e) => console.error('[ledger-repo] rejection persist failed:', e));
    }
    return full;
  }

  orders(ledger: LedgerId, limit = 100): LedgerOrder[] {
    return this.buckets.get(ledger)!.orders.slice(0, limit);
  }

  rejections(ledger: LedgerId, limit = 100): LedgerRejection[] {
    return this.buckets.get(ledger)!.rejections.slice(0, limit);
  }

  trades(ledger: LedgerId, limit = 100): LedgerClosedTrade[] {
    return this.buckets.get(ledger)!.trades.slice(0, limit);
  }

  setCooldown(ledger: LedgerId, untilMs: number): void {
    const b = this.bucket(ledger);
    b.cooldownUntilMs = untilMs;
  }

  setHalted(ledger: LedgerId, halted: boolean, reason: string | null = null): void {
    const b = this.bucket(ledger);
    b.halted = halted;
    b.haltReason = halted ? reason : null;
  }

  dailyStats(ledger: LedgerId, nowMs = Date.now()): LedgerDailyStats {
    const b = this.bucket(ledger, nowMs);
    let unrealised = 0;
    for (const p of b.positions.values()) {
      if (p.state !== 'CLOSED') unrealised += p.unrealisedPnlRs;
    }
    const unrealisedPnlRs = round2(unrealised);
    return {
      ledger,
      tradeDate: b.tradeDate,
      realisedPnlRs: b.realisedPnlRs,
      unrealisedPnlRs,
      chargesRs: b.chargesRs,
      netPnlRs: round2(b.realisedPnlRs + unrealisedPnlRs),
      ordersToday: b.ordersToday,
      tradesToday: b.tradesToday,
      consecutiveLosses: b.consecutiveLosses,
      cooldownUntilMs: b.cooldownUntilMs !== null && b.cooldownUntilMs > nowMs ? b.cooldownUntilMs : null,
      halted: b.halted,
      haltReason: b.haltReason,
    };
  }

  private async persistOrder(o: LedgerOrder): Promise<void> {
    if (!this.sql) return;
    await this.sql`
      INSERT INTO ledger_orders (
        id, ledger, engine, position_id, strategy_id, broker_order_id,
        instrument_key, symbol, side, order_type, product, quantity, qty_multiplier,
        price_paise, fill_price_paise, status, tag, charges_paise, detail
      ) VALUES (
        ${o.id}, ${o.ledger}, ${o.engine}, ${o.positionId ?? null}, ${o.strategyId},
        ${o.brokerOrderId ?? null}, ${o.instrumentKey}, ${o.symbol}, ${o.side},
        ${o.orderType}, ${o.product}, ${o.quantity}, ${o.qtyMultiplier},
        ${Math.round(o.priceRs * 100)}, ${o.fillPriceRs !== undefined ? Math.round(o.fillPriceRs * 100) : null},
        ${o.status}, ${o.tag ?? null}, ${Math.round(o.chargesRs * 100)}, ${o.detail ?? null}
      )
      ON CONFLICT (id) DO UPDATE SET
        status = EXCLUDED.status,
        fill_price_paise = EXCLUDED.fill_price_paise,
        charges_paise = EXCLUDED.charges_paise,
        detail = EXCLUDED.detail,
        updated_at = now()
    `;
  }

  private async persistRejection(r: LedgerRejection): Promise<void> {
    if (!this.sql) return;
    await this.sql`
      INSERT INTO ledger_rejections (ledger, engine, strategy_id, symbol, reason_code, detail)
      VALUES (${r.ledger}, ${r.engine}, ${r.strategyId ?? null}, ${r.symbol}, ${r.reasonCode}, ${r.detail})
    `;
  }

  private async persistClosedTrade(t: LedgerClosedTrade, b: PartitionBucket): Promise<void> {
    if (!this.sql) return;
    await this.sql`
      INSERT INTO risk_days (
        ledger, trade_date, realised_pnl_paise, charges_paise,
        orders_count, trades_count, consecutive_losses, cooldown_until_ms, halted, halt_reason
      ) VALUES (
        ${t.ledger}, ${b.tradeDate}::date, ${Math.round(b.realisedPnlRs * 100)}, ${Math.round(b.chargesRs * 100)},
        ${b.ordersToday}, ${b.tradesToday}, ${b.consecutiveLosses}, ${b.cooldownUntilMs}, ${b.halted}, ${b.haltReason}
      )
      ON CONFLICT (ledger, trade_date) DO UPDATE SET
        realised_pnl_paise = EXCLUDED.realised_pnl_paise,
        charges_paise = EXCLUDED.charges_paise,
        orders_count = EXCLUDED.orders_count,
        trades_count = EXCLUDED.trades_count,
        consecutive_losses = EXCLUDED.consecutive_losses,
        cooldown_until_ms = EXCLUDED.cooldown_until_ms,
        halted = EXCLUDED.halted,
        halt_reason = EXCLUDED.halt_reason,
        updated_at = now()
    `;
  }
}
