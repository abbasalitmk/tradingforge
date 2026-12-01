import {
  type EngineId,
  type EngineMode,
  type LedgerId,
  type Side,
  type Product,
  type ChargeSegment,
  ledgerFor,
  computeSegmentCharges,
} from '@tradeforger/core';
import type { OrderRateLimiter } from '../transport/order-rate-limiter.ts';
import type { LedgerRepository, LedgerPosition, LedgerClosedTrade } from '../db/ledger-repo.ts';

export class ModeIsolationViolationError extends Error {
  readonly engineId: EngineId;
  readonly mode: EngineMode;
  readonly ledger: LedgerId;

  constructor(engineId: EngineId, mode: EngineMode, ledger: LedgerId, reason: string) {
    super(`[HARD MODE GATE VIOLATION] engine=${engineId} mode=${mode} ledger=${ledger}: ${reason}`);
    this.name = 'ModeIsolationViolationError';
    this.engineId = engineId;
    this.mode = mode;
    this.ledger = ledger;
  }
}

export interface ScopedOrderIntent {
  readonly engineId: EngineId;
  readonly mode: EngineMode;
  readonly ledger: LedgerId;
  readonly strategyId: string;
  readonly segment: 'EQ' | 'FO' | 'MCX';
  readonly chargeSegment: ChargeSegment;
  readonly instrumentKey: string;
  readonly symbol: string;
  readonly side: Side;
  readonly product: Product;
  readonly quantity: number;
  readonly qtyMultiplier: number;
  readonly tickSizeRs: number;
  readonly ltpRs: number;
  readonly bidRs?: number | undefined;
  readonly askRs?: number | undefined;
  readonly stopLossRs: number;
  readonly targetRs: number;
  readonly orderType: 'MARKETABLE_LIMIT' | 'MARKET';
  readonly limitTickBuffer: number;
  readonly bucket?: string | undefined;
  readonly isAgri?: boolean | undefined;
  readonly meta?: Record<string, unknown> | undefined;
}

export interface LiveBrokerSubmitResult {
  readonly ok: boolean;
  readonly brokerOrderId?: string | undefined;
  readonly fillPriceRs?: number | undefined;
  readonly errorCode?: string | undefined;
  readonly errorMessage?: string | undefined;
}

export interface LiveBrokerAdapter {
  submitEntry(intent: ScopedOrderIntent, meta: { limitPriceRs: number; tag: string; algoName: string }): Promise<LiveBrokerSubmitResult>;
  submitExit(position: LedgerPosition, meta: { exitPriceRs: number; tag: string; algoName: string; slice: boolean }): Promise<LiveBrokerSubmitResult>;
  exitAllSegment(segment: 'NSE_EQ' | 'NSE_FO' | 'MCX_FO'): Promise<{ ok: boolean; closedCount: number; errorMessage?: string }>;
}

const roundTick = (price: number, tick: number): number => {
  const t = tick > 0 ? tick : 0.05;
  return Math.round(price / t) * t;
};

/** Compute marketable-limit price `buffer` ticks beyond LTP/ask/bid to avoid raw Market MPP lock. */
export function marketableLimitPrice(
  side: Side,
  ltpRs: number,
  tickSizeRs: number,
  tickBuffer: number,
  bidRs?: number,
  askRs?: number,
): number {
  const base = side === 'BUY' ? (askRs && askRs > 0 ? askRs : ltpRs) : (bidRs && bidRs > 0 ? bidRs : ltpRs);
  const offset = Math.max(1, tickBuffer) * (tickSizeRs > 0 ? tickSizeRs : 0.05);
  return roundTick(side === 'BUY' ? base + offset : Math.max(tickSizeRs, base - offset), tickSizeRs);
}

/**
 * Hard Mode Isolation Execution Gate.
 *
 * Every order payload carries explicit `(engineId, mode, ledger, strategyId)`:
 *  - PAPER orders execute strictly in `PaperSimulator` (zero Live broker access).
 *  - LIVE orders MUST pass structural assertions (`intent.mode === 'LIVE'`,
 *    `intent.ledger === ledgerFor(engineId, 'LIVE')`, and engine live gate active)
 *    and acquire a slot from the single shared `OrderRateLimiter` (<10 OPS SEBI cap)
 *    before touching `liveAdapter`.
 */
export class HardExecutionGate {
  private readonly engineId: EngineId;
  private readonly getLiveAllowed: () => boolean;
  private readonly orderLimiter: OrderRateLimiter;
  private readonly ledgerRepo: LedgerRepository;
  private readonly liveAdapter: LiveBrokerAdapter | null;
  private readonly slippageTicks: number;
  private idSeq = 1;

  constructor(opts: {
    readonly engineId: EngineId;
    readonly getLiveAllowed: () => boolean;
    readonly orderLimiter: OrderRateLimiter;
    readonly ledgerRepo: LedgerRepository;
    readonly liveAdapter?: LiveBrokerAdapter | null;
    readonly slippageTicks?: number;
  }) {
    this.engineId = opts.engineId;
    this.getLiveAllowed = opts.getLiveAllowed;
    this.orderLimiter = opts.orderLimiter;
    this.ledgerRepo = opts.ledgerRepo;
    this.liveAdapter = opts.liveAdapter ?? null;
    this.slippageTicks = opts.slippageTicks ?? 1;
  }

  /** Execute an entry in strictly isolated PAPER or LIVE mode. */
  async executeEntry(intent: ScopedOrderIntent, nowMs = Date.now()): Promise<{
    readonly ok: boolean;
    readonly position?: LedgerPosition;
    readonly errorCode?: string;
    readonly errorMessage?: string;
  }> {
    const expectedLedger = ledgerFor(this.engineId, intent.mode);
    if (intent.engineId !== this.engineId || intent.ledger !== expectedLedger) {
      throw new ModeIsolationViolationError(
        intent.engineId,
        intent.mode,
        intent.ledger,
        `expected engine=${this.engineId} ledger=${expectedLedger}`,
      );
    }

    if (intent.mode === 'PAPER') {
      return this.executePaperEntry(intent, nowMs);
    }

    // ─── HARD LIVE BOUNDARY ASSERTION ───
    if (intent.mode !== 'LIVE' || !intent.ledger.endsWith('_live')) {
      throw new ModeIsolationViolationError(intent.engineId, intent.mode, intent.ledger, 'non-LIVE payload rejected at live boundary');
    }
    if (!this.getLiveAllowed()) {
      throw new ModeIsolationViolationError(intent.engineId, intent.mode, intent.ledger, 'engine is not currently armed in LIVE mode');
    }
    if (!this.liveAdapter) {
      return { ok: false, errorCode: 'NO_LIVE_BROKER', errorMessage: 'Live broker adapter is not connected' };
    }

    const { tag, algoName } = (await import('../transport/order-rate-limiter.ts')).OrderRateLimiter.buildTag(
      this.engineId,
      intent.strategyId,
    );
    await this.orderLimiter.acquire(this.engineId);

    const limitPriceRs = intent.orderType === 'MARKETABLE_LIMIT'
      ? marketableLimitPrice(intent.side, intent.ltpRs, intent.tickSizeRs, intent.limitTickBuffer, intent.bidRs, intent.askRs)
      : intent.ltpRs;

    const orderId = `ord_${this.engineId}_live_${nowMs}_${this.idSeq++}`;
    const res = await this.liveAdapter.submitEntry(intent, { limitPriceRs, tag, algoName });

    if (!res.ok) {
      this.ledgerRepo.recordOrder({
        id: orderId,
        ledger: intent.ledger,
        engine: this.engineId,
        strategyId: intent.strategyId,
        instrumentKey: intent.instrumentKey,
        symbol: intent.symbol,
        side: intent.side,
        orderType: intent.orderType,
        product: intent.product,
        quantity: intent.quantity,
        qtyMultiplier: intent.qtyMultiplier,
        priceRs: limitPriceRs,
        status: 'REJECTED',
        tag,
        chargesRs: 0,
        detail: `${res.errorCode ?? 'REJECTED'}: ${res.errorMessage ?? 'broker rejected'}`,
        createdAt: nowMs,
      });
      return {
        ok: false,
        ...(res.errorCode ? { errorCode: res.errorCode } : {}),
        ...(res.errorMessage ? { errorMessage: res.errorMessage } : {}),
      };
    }

    this.orderLimiter.recordTradeFill();
    const fillPrice = res.fillPriceRs ?? limitPriceRs;
    const posId = `pos_${this.engineId}_live_${nowMs}_${this.idSeq++}`;
    const pos: LedgerPosition = {
      id: posId,
      ledger: intent.ledger,
      engine: this.engineId,
      mode: 'LIVE',
      strategyId: intent.strategyId,
      instrumentKey: intent.instrumentKey,
      symbol: intent.symbol,
      segment: intent.segment,
      side: intent.side,
      product: intent.product,
      quantity: intent.quantity,
      qtyMultiplier: intent.qtyMultiplier,
      entryPrice: fillPrice,
      currentPrice: fillPrice,
      stopLoss: intent.stopLossRs,
      target: intent.targetRs,
      brokerOrderId: res.brokerOrderId,
      bucket: intent.bucket,
      openedAt: nowMs,
      updatedAt: nowMs,
      state: 'OPEN',
      unrealisedPnlRs: 0,
      meta: { chargeSegment: intent.chargeSegment, isAgri: intent.isAgri ?? false, ...(intent.meta ?? {}) },
    };

    this.ledgerRepo.upsertPosition(pos);
    this.ledgerRepo.recordOrder({
      id: orderId,
      ledger: intent.ledger,
      engine: this.engineId,
      positionId: posId,
      strategyId: intent.strategyId,
      brokerOrderId: res.brokerOrderId,
      instrumentKey: intent.instrumentKey,
      symbol: intent.symbol,
      side: intent.side,
      orderType: intent.orderType,
      product: intent.product,
      quantity: intent.quantity,
      qtyMultiplier: intent.qtyMultiplier,
      priceRs: limitPriceRs,
      fillPriceRs: fillPrice,
      status: 'FILLED',
      tag,
      chargesRs: 0,
      createdAt: nowMs,
    });
    return { ok: true, position: pos };
  }

  /** Close an open position strictly inside its own owning ledger (Paper or Live). */
  async executeExit(
    pos: LedgerPosition,
    exitLtpRs: number,
    reason: string,
    nowMs = Date.now(),
    bidAsk?: { bid?: number; ask?: number },
  ): Promise<{ readonly ok: boolean; readonly trade?: LedgerClosedTrade; readonly errorMessage?: string }> {
    const exitSide: Side = pos.side === 'BUY' ? 'SELL' : 'BUY';
    const chargeSegment = (pos.meta?.['chargeSegment'] as ChargeSegment | undefined)
      ?? (pos.segment === 'MCX'
        ? 'MCX_FUTURES'
        : pos.segment === 'FO'
          ? 'NFO_OPTIONS'
          : pos.product === 'D' ? 'EQ_DELIVERY' : 'EQ_INTRADAY');

    let fillExitPrice = exitLtpRs;

    if (pos.mode === 'PAPER') {
      const tick = (pos.meta?.['tickSizeRs'] as number | undefined) ?? (pos.segment === 'MCX' ? 1 : 0.05);
      const ref = exitSide === 'SELL' ? (bidAsk?.bid ?? exitLtpRs) : (bidAsk?.ask ?? exitLtpRs);
      fillExitPrice = roundTick(
        exitSide === 'SELL' ? Math.max(tick, ref - this.slippageTicks * tick) : ref + this.slippageTicks * tick,
        tick,
      );
    } else {
      if (!this.liveAdapter) {
        return { ok: false, errorMessage: 'Live broker adapter unavailable for exit' };
      }
      const { tag, algoName } = (await import('../transport/order-rate-limiter.ts')).OrderRateLimiter.buildTag(
        this.engineId,
        `X_${pos.strategyId}`,
      );
      await this.orderLimiter.acquire(this.engineId);
      const r = await this.liveAdapter.submitExit(pos, {
        exitPriceRs: exitLtpRs,
        tag,
        algoName,
        slice: pos.segment === 'FO' || pos.segment === 'MCX',
      });
      if (!r.ok) {
        return { ok: false, errorMessage: r.errorMessage ?? 'Live exit rejected' };
      }
      this.orderLimiter.recordTradeFill();
      fillExitPrice = r.fillPriceRs ?? exitLtpRs;
    }

    const breakdown = computeSegmentCharges({
      segment: chargeSegment,
      entryPrice: pos.entryPrice,
      exitPrice: fillExitPrice,
      quantity: pos.quantity,
      qtyMultiplier: pos.qtyMultiplier,
      side: pos.side,
      isAgri: Boolean(pos.meta?.['isAgri']),
    });

    const trade: LedgerClosedTrade = {
      id: `trd_${pos.ledger}_${nowMs}_${this.idSeq++}`,
      ledger: pos.ledger,
      engine: pos.engine,
      mode: pos.mode,
      positionId: pos.id,
      strategyId: pos.strategyId,
      instrumentKey: pos.instrumentKey,
      symbol: pos.symbol,
      segment: pos.segment,
      side: pos.side,
      product: pos.product,
      quantity: pos.quantity,
      qtyMultiplier: pos.qtyMultiplier,
      entryPrice: pos.entryPrice,
      exitPrice: fillExitPrice,
      grossPnlRs: breakdown.grossPnl,
      chargesRs: breakdown.totalCharges,
      netPnlRs: breakdown.netPnl,
      chargesBreakdown: breakdown,
      exitReason: reason,
      openedAt: pos.openedAt,
      closedAt: nowMs,
    };

    this.ledgerRepo.recordOrder({
      id: `ord_x_${pos.ledger}_${nowMs}_${this.idSeq++}`,
      ledger: pos.ledger,
      engine: pos.engine,
      positionId: pos.id,
      strategyId: pos.strategyId,
      instrumentKey: pos.instrumentKey,
      symbol: pos.symbol,
      side: exitSide,
      orderType: 'EXIT',
      product: pos.product,
      quantity: pos.quantity,
      qtyMultiplier: pos.qtyMultiplier,
      priceRs: exitLtpRs,
      fillPriceRs: fillExitPrice,
      status: 'FILLED',
      chargesRs: breakdown.totalCharges,
      detail: reason,
      createdAt: nowMs,
    });
    this.ledgerRepo.closePosition(pos.ledger, pos.id, trade);
    return { ok: true, trade };
  }

  private executePaperEntry(intent: ScopedOrderIntent, nowMs: number): {
    readonly ok: boolean;
    readonly position: LedgerPosition;
  } {
    const tick = intent.tickSizeRs > 0 ? intent.tickSizeRs : 0.05;
    const base = intent.side === 'BUY'
      ? (intent.askRs && intent.askRs > 0 ? intent.askRs : intent.ltpRs)
      : (intent.bidRs && intent.bidRs > 0 ? intent.bidRs : intent.ltpRs);
    const fillPrice = roundTick(
      intent.side === 'BUY' ? base + this.slippageTicks * tick : Math.max(tick, base - this.slippageTicks * tick),
      tick,
    );

    const posId = `pos_${this.engineId}_paper_${nowMs}_${this.idSeq++}`;
    const pos: LedgerPosition = {
      id: posId,
      ledger: intent.ledger,
      engine: this.engineId,
      mode: 'PAPER',
      strategyId: intent.strategyId,
      instrumentKey: intent.instrumentKey,
      symbol: intent.symbol,
      segment: intent.segment,
      side: intent.side,
      product: intent.product,
      quantity: intent.quantity,
      qtyMultiplier: intent.qtyMultiplier,
      entryPrice: fillPrice,
      currentPrice: fillPrice,
      stopLoss: intent.stopLossRs,
      target: intent.targetRs,
      bucket: intent.bucket,
      openedAt: nowMs,
      updatedAt: nowMs,
      state: 'OPEN',
      unrealisedPnlRs: 0,
      meta: {
        chargeSegment: intent.chargeSegment,
        tickSizeRs: tick,
        isAgri: intent.isAgri ?? false,
        ...(intent.meta ?? {}),
      },
    };

    this.ledgerRepo.upsertPosition(pos);
    this.ledgerRepo.recordOrder({
      id: `ord_${this.engineId}_paper_${nowMs}_${this.idSeq++}`,
      ledger: intent.ledger,
      engine: this.engineId,
      positionId: posId,
      strategyId: intent.strategyId,
      instrumentKey: intent.instrumentKey,
      symbol: intent.symbol,
      side: intent.side,
      orderType: intent.orderType,
      product: intent.product,
      quantity: intent.quantity,
      qtyMultiplier: intent.qtyMultiplier,
      priceRs: intent.ltpRs,
      fillPriceRs: fillPrice,
      status: 'FILLED',
      tag: `SIM_${intent.strategyId}`.slice(0, 20),
      chargesRs: 0,
      createdAt: nowMs,
    });
    return { ok: true, position: pos };
  }
}
