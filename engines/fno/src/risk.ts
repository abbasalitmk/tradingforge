import {
  istMinutes,
  NSE_SESSION,
  HHMM,
} from '@tradeforger/core';
import type { EngineSettings, LedgerDailyStats, LedgerPosition } from '@tradeforger/platform';

export interface FnoContractSpec {
  readonly underlying: string;
  readonly instrumentKey: string;
  readonly tradingSymbol: string;
  readonly kind: 'CE' | 'PE' | 'FUT';
  readonly isIndex: boolean;
  readonly lotSize: number;
  readonly freezeQuantity: number;
  readonly tickSizeRs: number;
  readonly expiryDate: string;
  readonly daysToExpiry: number;
}

export interface FnoRiskCheckInput {
  readonly contract: FnoContractSpec;
  readonly entryRs: number;
  readonly stopLossRs: number;
  readonly bidRs?: number | undefined;
  readonly askRs?: number | undefined;
  readonly oi?: number | undefined;
  readonly now: Date;
  readonly settings: EngineSettings;
  readonly daily: LedgerDailyStats;
  readonly openPositions: readonly LedgerPosition[];
}

export type FnoRiskResult =
  | { readonly ok: true; readonly lots: number; readonly quantity: number; readonly needsSlice: boolean }
  | { readonly ok: false; readonly code: string; readonly reason: string };

/**
 * Isolated NSE F&O Risk Manager.
 * Enforces lot sizing, freeze-quantity slicing flags, Stock F&O physical-settlement week
 * block (DTE <= 5), expiry-day auto-exit cutoff, spread/OI guards, and 30m option time-stop.
 */
export class FnoRiskManager {
  evaluate(input: FnoRiskCheckInput): FnoRiskResult {
    const { contract, settings, daily, openPositions, now } = input;
    const capitalRs = (settings.mode === 'LIVE' ? settings.liveCapitalLimitPaise : settings.paperCapitalPaise) / 100;

    if (daily.halted) {
      return { ok: false, code: 'DAILY_LOSS_HALT', reason: daily.haltReason ?? 'F&O daily drawdown halt active' };
    }

    const maxLossRs = (capitalRs * settings.dailyLossLimitPct) / 100;
    if (daily.netPnlRs <= -maxLossRs) {
      return { ok: false, code: 'DAILY_LOSS_HALT', reason: `F&O daily drawdown hit ${settings.dailyLossLimitPct}%` };
    }

    if (daily.cooldownUntilMs !== null && now.getTime() < daily.cooldownUntilMs) {
      return { ok: false, code: 'COOLDOWN', reason: 'F&O post-loss cooldown active' };
    }

    if (openPositions.length >= settings.maxConcurrentPositions) {
      return { ok: false, code: 'MAX_POSITIONS', reason: `F&O open positions (${openPositions.length}) at cap` };
    }

    if (openPositions.some((p) => p.instrumentKey === contract.instrumentKey)) {
      return { ok: false, code: 'DUPLICATE_POSITION', reason: `Already holding ${contract.tradingSymbol}` };
    }

    if (daily.tradesToday >= settings.maxTradesPerDay) {
      return { ok: false, code: 'MAX_TRADES', reason: `F&O daily trade limit (${settings.maxTradesPerDay}) reached` };
    }

    // NSE F&O session window
    const m = istMinutes(now);
    if (m < NSE_SESSION.entryStart || m > NSE_SESSION.entryEnd) {
      return { ok: false, code: 'OUTSIDE_WINDOW', reason: 'Outside NFO entry window (09:20–14:45 IST)' };
    }

    // Expiry-day and Stock F&O physical-settlement week block
    const seg = settings.segmentConfig;
    const minDteIndex = Number(seg['minDteIndex'] ?? 1);
    const minDteStock = Number(seg['minDteStock'] ?? 5);
    const blockPhysical = seg['blockPhysicalSettlementWeek'] !== false;

    if (!contract.isIndex && blockPhysical && contract.daysToExpiry <= minDteStock) {
      return {
        ok: false,
        code: 'PHYSICAL_SETTLEMENT_BLOCK',
        reason: `Stock F&O ${contract.underlying} within ${minDteStock}d physical-delivery expiry week (DTE=${contract.daysToExpiry})`,
      };
    }

    if (contract.isIndex && contract.daysToExpiry < minDteIndex) {
      return {
        ok: false,
        code: 'EXPIRY_DAY_BLOCK',
        reason: `Index F&O ${contract.underlying} blocked below minDte=${minDteIndex} (DTE=${contract.daysToExpiry})`,
      };
    }

    // Spread & OI liquidity guards
    if (input.bidRs && input.askRs && input.entryRs > 0) {
      const spreadPct = ((input.askRs - input.bidRs) / input.entryRs) * 100;
      if (spreadPct > settings.maxSpreadPct) {
        return { ok: false, code: 'SPREAD_WIDE', reason: `Option/Fut spread ${spreadPct.toFixed(2)}% > ${settings.maxSpreadPct}%` };
      }
    }

    const minOi = Number(seg['minOi'] ?? 5_000);
    if (input.oi !== undefined && input.oi < minOi) {
      return { ok: false, code: 'LOW_OI', reason: `Open interest ${input.oi} below minimum ${minOi}` };
    }

    const riskPerUnit = Math.abs(input.entryRs - input.stopLossRs);
    const riskPerLot = riskPerUnit * contract.lotSize;
    if (riskPerLot <= 0 || input.entryRs <= 0) {
      return { ok: false, code: 'INVALID_STOP', reason: 'Invalid stop-loss geometry for F&O contract' };
    }

    const riskBudgetRs = (capitalRs * settings.riskPerTradePct) / 100;
    const maxLotsCfg = Math.max(1, Number(seg['maxLots'] ?? 4));
    const lotsByRisk = Math.floor(riskBudgetRs / riskPerLot);
    const lotCostRs = input.entryRs * contract.lotSize;
    const lotsByCapital = Math.floor((capitalRs * 0.5) / lotCostRs);
    const lots = Math.min(lotsByRisk, lotsByCapital, maxLotsCfg);

    if (lots < 1) {
      return {
        ok: false,
        code: 'RISK_EXCEEDS_1_LOT',
        reason: `1-lot risk ₹${riskPerLot.toFixed(0)} exceeds F&O risk budget ₹${riskBudgetRs.toFixed(0)}`,
      };
    }

    const quantity = lots * contract.lotSize;
    const needsSlice = quantity > contract.freezeQuantity;
    return { ok: true, lots, quantity, needsSlice };
  }

  shouldAutoExit(now: Date, pos: LedgerPosition, settings: EngineSettings): string | null {
    const m = istMinutes(now);
    const daysToExpiry = Number(pos.meta?.['daysToExpiry'] ?? 99);
    if (daysToExpiry === 0 && m >= HHMM(14, 30)) {
      return 'EXPIRY_DAY_CUTOFF_1430';
    }
    if (m >= NSE_SESSION.squareOff) {
      return 'FNO_1505_SQUAREOFF';
    }
    const timeStopMin = Number(settings.segmentConfig['timeStopMin'] ?? 30);
    if (pos.meta?.['kind'] !== 'FUT' && timeStopMin > 0) {
      const heldMin = (now.getTime() - pos.openedAt) / 60_000;
      if (heldMin >= timeStopMin && pos.unrealisedPnlRs <= 0) {
        return `OPTION_TIME_STOP_${timeStopMin}M`;
      }
    }
    return null;
  }
}
