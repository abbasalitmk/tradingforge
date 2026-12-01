import {
  type Side,
  type Product,
  istMinutes,
  NSE_SESSION,
} from '@tradeforger/core';
import type { EngineSettings, LedgerDailyStats, LedgerPosition } from '@tradeforger/platform';

export interface EquityRiskCheckInput {
  readonly symbol: string;
  readonly instrumentKey: string;
  readonly side: Side;
  readonly product: Product;
  readonly entryRs: number;
  readonly stopLossRs: number;
  readonly bidRs?: number | undefined;
  readonly askRs?: number | undefined;
  readonly now: Date;
  readonly settings: EngineSettings;
  readonly daily: LedgerDailyStats;
  readonly openPositions: readonly LedgerPosition[];
}

export type EquityRiskResult =
  | { readonly ok: true; readonly quantity: number; readonly riskRs: number }
  | { readonly ok: false; readonly code: string; readonly reason: string };

/**
 * Isolated Equity (Intraday MIS & Swing CNC) Risk Manager.
 * Enforces daily drawdown halt, position/trade caps, post-loss cooldown,
 * spread filter, NSE entry windows (MIS), long-only CNC rule, and risk-based sizing.
 */
export class EquityRiskManager {
  evaluate(input: EquityRiskCheckInput): EquityRiskResult {
    const { settings, daily, openPositions, now } = input;
    const capitalRs = (settings.mode === 'LIVE' ? settings.liveCapitalLimitPaise : settings.paperCapitalPaise) / 100;

    if (daily.halted) {
      return { ok: false, code: 'DAILY_LOSS_HALT', reason: daily.haltReason ?? 'Daily drawdown halt active' };
    }

    const maxLossRs = (capitalRs * settings.dailyLossLimitPct) / 100;
    if (daily.netPnlRs <= -maxLossRs) {
      return {
        ok: false,
        code: 'DAILY_LOSS_HALT',
        reason: `Daily drawdown ₹${Math.abs(daily.netPnlRs).toFixed(0)} reached ${settings.dailyLossLimitPct}% limit`,
      };
    }

    if (daily.cooldownUntilMs !== null && now.getTime() < daily.cooldownUntilMs) {
      return { ok: false, code: 'COOLDOWN', reason: 'Post-loss cooldown active for Equity ledger' };
    }

    if (openPositions.length >= settings.maxConcurrentPositions) {
      return { ok: false, code: 'MAX_POSITIONS', reason: `Open positions (${openPositions.length}) at cap (${settings.maxConcurrentPositions})` };
    }

    if (openPositions.some((p) => p.instrumentKey === input.instrumentKey)) {
      return { ok: false, code: 'DUPLICATE_POSITION', reason: `Already holding ${input.symbol} in this ledger` };
    }

    if (daily.tradesToday >= settings.maxTradesPerDay) {
      return { ok: false, code: 'MAX_TRADES', reason: `Daily trade cap (${settings.maxTradesPerDay}) reached` };
    }

    // CNC Swing is strictly long-only on Indian cash equities
    if (input.product === 'D' && input.side === 'SELL') {
      return { ok: false, code: 'SWING_LONG_ONLY', reason: 'CNC delivery swing shorts are not permitted on NSE cash' };
    }

    // Segment enable flags
    const seg = settings.segmentConfig;
    if (input.product === 'I' && seg['enableIntradayMis'] === false) {
      return { ok: false, code: 'MIS_DISABLED', reason: 'Intraday MIS is disabled in Equity settings' };
    }
    if (input.product === 'D' && seg['enableSwingCnc'] === false) {
      return { ok: false, code: 'CNC_DISABLED', reason: 'Positional CNC Swing is disabled in Equity settings' };
    }

    // NSE intraday session cutoff (MIS only; CNC swing is exempt)
    if (input.product === 'I') {
      const m = istMinutes(now);
      if (m < NSE_SESSION.entryStart || m > NSE_SESSION.entryEnd) {
        return { ok: false, code: 'OUTSIDE_WINDOW', reason: `Outside NSE MIS entry window (09:20–14:45 IST)` };
      }
    }

    // Spread guard
    if (input.bidRs && input.askRs && input.entryRs > 0) {
      const spreadPct = ((input.askRs - input.bidRs) / input.entryRs) * 100;
      if (spreadPct > settings.maxSpreadPct) {
        return { ok: false, code: 'SPREAD_WIDE', reason: `Bid/ask spread ${spreadPct.toFixed(2)}% exceeds ${settings.maxSpreadPct}%` };
      }
    }

    const riskPerShare = Math.abs(input.entryRs - input.stopLossRs);
    if (riskPerShare <= 0 || input.entryRs <= 0) {
      return { ok: false, code: 'INVALID_STOP', reason: 'Stop distance must be positive' };
    }

    const riskBudgetRs = (capitalRs * settings.riskPerTradePct) / 100;
    const byRisk = Math.floor(riskBudgetRs / riskPerShare);
    const maxNotionalRs = input.product === 'I' ? capitalRs * 0.5 : capitalRs * 0.25;
    const byCapital = Math.floor(maxNotionalRs / input.entryRs);
    const quantity = Math.min(byRisk, byCapital);
    if (quantity < 1) {
      return { ok: false, code: 'ZERO_QTY', reason: `Risk budget ₹${riskBudgetRs.toFixed(0)} insufficient for 1 share` };
    }

    return { ok: true, quantity, riskRs: Math.round(quantity * riskPerShare * 100) / 100 };
  }

  /** True when NSE MIS intraday positions must be auto-squared-off (15:05 IST). Never flattens CNC. */
  shouldSquareOffMis(now: Date, pos: LedgerPosition): boolean {
    if (pos.product !== 'I') return false;
    return istMinutes(now) >= NSE_SESSION.squareOff;
  }
}
