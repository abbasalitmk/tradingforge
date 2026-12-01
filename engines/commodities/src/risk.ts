import { type Product, istMinutes, HHMM } from '@tradeforger/core';
import type { EngineSettings, LedgerDailyStats, LedgerPosition } from '@tradeforger/platform';
import type { McxContractSpec } from './contracts.ts';
import type { McxMarketHours } from './market-hours.ts';

export type McxStrategyStyle = 'BREAKOUT' | 'MEAN_REVERSION' | 'TREND' | 'SWING' | 'OPTIONS';

export interface McxRiskCheckInput {
  readonly contract: McxContractSpec;
  readonly daysToExpiry: number;
  readonly product: Product;
  readonly strategyStyle: McxStrategyStyle;
  readonly entryRs: number;
  readonly atrRs: number;
  readonly slAtrMult: number;
  readonly bidRs?: number | undefined;
  readonly askRs?: number | undefined;
  readonly availableMarginRs?: number | undefined;
  readonly now: Date;
  readonly settings: EngineSettings;
  readonly daily: LedgerDailyStats;
  readonly openPositions: readonly LedgerPosition[];
  readonly marketHours: McxMarketHours;
}

export type McxRiskResult =
  | {
    readonly ok: true;
    readonly lots: number;
    readonly riskRs: number;
    readonly asianScaled: boolean;
  }
  | { readonly ok: false; readonly code: string; readonly reason: string };

/**
 * Institutional MCX Commodities Risk Manager — enforced identically in BOTH Paper and Live.
 *
 * Rules:
 *  1. Multiplier-Aware ATR Sizing: `allowedLots = floor((capital * riskPct) / ((atr * slMult) * qtyMultiplier))`
 *     with ZERO-LOT REJECTION (`RISK_EXCEEDS_1_LOT`) — never forces 1 lot.
 *  2. Correlated Bucket Exposure Cap: Combined open risk across BULLION or ENERGY <= 1.5% of MCX capital.
 *  3. Dual-Session Windows & Kill Switch:
 *     - 09:00–09:15 IST blocked (`MCX_OPEN_BLOCK`)
 *     - 09:15–16:45 IST (Asian): mean-reversion full size, breakouts scaled 50%
 *     - 17:15–22:45 IST (London/US Overlap): full size
 *     - Pre-Close Intraday Auto-Square-Off at 23:10 IST (or 23:35 IST on 23:55 winter DST close days)
 *  4. US Macro & Weekly EIA News Blackout (20m pre → 10m post).
 *  5. Pre-Expiry Tender Cutoff (`T - 5` trading days): blocks new entries & auto-exits positional futures.
 *  6. Bid/Ask Spread Guard: rejects if `(ask - bid) / ltp > 1.5%`.
 *  7. Circuit Breakers: hard daily MCX drawdown halt at 2.5%–3.0%, 60m cooldown after 3 consecutive stop-outs,
 *     max concurrent positions (3), max daily trades (6).
 */
export class MCXRiskManager {
  evaluate(input: McxRiskCheckInput): McxRiskResult {
    const { contract, settings, daily, openPositions, now, marketHours } = input;
    const capitalRs = (settings.mode === 'LIVE' ? settings.liveCapitalLimitPaise : settings.paperCapitalPaise) / 100;
    const seg = settings.segmentConfig;
    const sessCfg = settings.sessionConfig;

    // 1. Circuit breakers: daily drawdown halt & 60m post-3-loss cooldown
    if (daily.halted) {
      return { ok: false, code: 'DAILY_LOSS_HALT', reason: daily.haltReason ?? 'MCX daily drawdown halt active' };
    }
    const dailyCapPct = Math.min(3.0, Math.max(0.5, settings.dailyLossLimitPct));
    const maxDailyLossRs = (capitalRs * dailyCapPct) / 100;
    if (daily.netPnlRs <= -maxDailyLossRs) {
      return {
        ok: false,
        code: 'DAILY_LOSS_HALT',
        reason: `MCX daily drawdown ₹${Math.abs(daily.netPnlRs).toFixed(0)} hit ${dailyCapPct}% limit`,
      };
    }

    const consecCap = Number(seg['consecutiveLossCooldownCount'] ?? 3);
    if (daily.cooldownUntilMs !== null && now.getTime() < daily.cooldownUntilMs) {
      return { ok: false, code: 'CONSECUTIVE_LOSS_COOLDOWN', reason: `60m cooldown active after ${consecCap} consecutive stop-outs` };
    }

    // 2. Position & daily trade caps
    if (openPositions.length >= settings.maxConcurrentPositions) {
      return { ok: false, code: 'MAX_POSITIONS', reason: `MCX open positions (${openPositions.length}) at cap (${settings.maxConcurrentPositions})` };
    }
    if (openPositions.some((p) => p.instrumentKey === contract.instrumentKey)) {
      return { ok: false, code: 'DUPLICATE_POSITION', reason: `Already holding ${contract.tradingSymbol} in MCX ledger` };
    }
    if (daily.tradesToday >= settings.maxTradesPerDay) {
      return { ok: false, code: 'MAX_TRADES', reason: `MCX daily trade cap (${settings.maxTradesPerDay}) reached` };
    }

    // 3. Pre-expiry tender cutoff (T - 5 trading days)
    const rolloverDays = Number(seg['rolloverDaysToExpiry'] ?? 5);
    if (input.daysToExpiry <= rolloverDays) {
      return {
        ok: false,
        code: 'T5_PRE_EXPIRY_CUTOFF',
        reason: `${contract.tradingSymbol} within T-${rolloverDays} tender cutoff (DTE=${input.daysToExpiry})`,
      };
    }

    // 4. MCX dual-session windows & open/close guards
    const m = istMinutes(now);
    const session = marketHours.sessionFor(now);
    if (m < session.open || m >= session.squareOff) {
      return { ok: false, code: 'MCX_SESSION_CLOSED', reason: `Outside MCX entry hours (square-off at ${Math.floor(session.squareOff / 60)}:${String(session.squareOff % 60).padStart(2, '0')} IST)` };
    }
    if (m >= HHMM(9, 0) && m < HHMM(9, 15)) {
      return { ok: false, code: 'MCX_OPEN_BLOCK', reason: 'MCX entries blocked during opening 09:00–09:15 IST volatility window' };
    }
    if (m > HHMM(22, 45) && input.product === 'I') {
      return { ok: false, code: 'MCX_LATE_ENTRY_BLOCK', reason: 'No fresh intraday MCX entries after 22:45 IST' };
    }

    // 5. US Macro & Weekly EIA News Blackout
    const enableBlackouts = sessCfg['enableNewsBlackouts'] !== false;
    if (enableBlackouts) {
      const preMin = Number(sessCfg['newsBlackoutPreMin'] ?? 20);
      const postMin = Number(sessCfg['newsBlackoutPostMin'] ?? 10);
      const blackout = marketHours.activeNewsBlackout(now, contract.bucket, preMin, postMin);
      if (blackout) {
        return {
          ok: false,
          code: blackout.name.startsWith('EIA') ? 'NEWS_BLACKOUT_EIA' : 'NEWS_BLACKOUT_US_MACRO',
          reason: `Blocked during ${blackout.name} blackout (${preMin}m pre / ${postMin}m post)`,
        };
      }
    }

    // 6. Spread guard: (ask - bid) / ltp > 1.5%
    const maxSpread = settings.maxSpreadPct || 1.5;
    if (input.bidRs && input.askRs && input.entryRs > 0) {
      const spreadPct = ((input.askRs - input.bidRs) / input.entryRs) * 100;
      if (spreadPct > maxSpread) {
        return { ok: false, code: 'SPREAD_WIDE', reason: `MCX spread ${spreadPct.toFixed(2)}% exceeds ${maxSpread}%` };
      }
    }

    // 7. Options margin guard: premium * qty_multiplier <= available_margin
    if (input.strategyStyle === 'OPTIONS' && input.availableMarginRs !== undefined) {
      const oneLotPremium = input.entryRs * contract.qtyMultiplier;
      if (oneLotPremium > input.availableMarginRs) {
        return {
          ok: false,
          code: 'INSUFFICIENT_OPTION_MARGIN',
          reason: `Option 1-lot cost ₹${oneLotPremium.toFixed(0)} exceeds available margin ₹${input.availableMarginRs.toFixed(0)}`,
        };
      }
    }

    // 8. Multiplier-Aware ATR Sizing with strict Zero-Lot Rejection
    const stopDistRs = input.atrRs * input.slAtrMult;
    const riskPerLotRs = stopDistRs * contract.qtyMultiplier;
    if (riskPerLotRs <= 0 || !Number.isFinite(riskPerLotRs)) {
      return { ok: false, code: 'INVALID_STOP', reason: 'Stop distance × qtyMultiplier must be positive' };
    }

    const isAsianWindow = m >= HHMM(9, 15) && m <= HHMM(16, 45);
    const asianScale = isAsianWindow && input.strategyStyle === 'BREAKOUT'
      ? Number(seg['asianBreakoutSizeScale'] ?? 0.5)
      : 1.0;

    const effectiveRiskBudgetRs = ((capitalRs * settings.riskPerTradePct) / 100) * asianScale;
    const allowedLots = Math.floor(effectiveRiskBudgetRs / riskPerLotRs);

    if (allowedLots < 1) {
      return {
        ok: false,
        code: 'RISK_EXCEEDS_1_LOT',
        reason: `1-lot ATR risk ₹${riskPerLotRs.toFixed(0)} (${contract.qtyMultiplier}× multiplier) exceeds budget ₹${effectiveRiskBudgetRs.toFixed(0)} — zero-lot rejected`,
      };
    }

    // 9. Correlated Exposure Cap: Bullion <= 1.5%, Energy <= 1.5%
    if (contract.bucket === 'BULLION' || contract.bucket === 'ENERGY') {
      const capPct = contract.bucket === 'BULLION'
        ? Number(seg['bullionBucketCapPct'] ?? 1.5)
        : Number(seg['energyBucketCapPct'] ?? 1.5);
      const maxBucketRiskRs = (capitalRs * capPct) / 100;

      let openBucketRiskRs = 0;
      for (const p of openPositions) {
        if (p.bucket === contract.bucket) {
          openBucketRiskRs += Math.abs(p.entryPrice - p.stopLoss) * p.quantity * p.qtyMultiplier;
        }
      }
      const proposedRiskRs = allowedLots * riskPerLotRs;
      if (openBucketRiskRs + proposedRiskRs > maxBucketRiskRs) {
        // See if reducing lots fits inside correlated bucket cap
        const remainingRisk = maxBucketRiskRs - openBucketRiskRs;
        const cappedLots = Math.floor(remainingRisk / riskPerLotRs);
        if (cappedLots < 1) {
          return {
            ok: false,
            code: 'CORR_BUCKET_CAP',
            reason: `${contract.bucket} open risk ₹${openBucketRiskRs.toFixed(0)} + ₹${proposedRiskRs.toFixed(0)} exceeds ${capPct}% cap (₹${maxBucketRiskRs.toFixed(0)})`,
          };
        }
        return {
          ok: true,
          lots: cappedLots,
          riskRs: Math.round(cappedLots * riskPerLotRs * 100) / 100,
          asianScaled: asianScale < 1,
        };
      }
    }

    return {
      ok: true,
      lots: allowedLots,
      riskRs: Math.round(allowedLots * riskPerLotRs * 100) / 100,
      asianScaled: asianScale < 1,
    };
  }

  /**
   * Check whether an open MCX position must auto-exit due to:
   *  - Intraday pre-close kill switch (`23:10 IST` summer / `23:35 IST` winter DST)
   *  - Asian mean-reversion cutoff (`16:45 IST`)
   *  - Positional futures `T - 5` pre-expiry tender cutoff
   *  - Option scalper time-stop (20 min flat/losing)
   */
  shouldAutoExit(
    now: Date,
    pos: LedgerPosition,
    marketHours: McxMarketHours,
    daysToExpiry: number,
    rolloverDays = 5,
  ): string | null {
    const m = istMinutes(now);
    const session = marketHours.sessionFor(now);

    if (pos.product === 'I' && m >= session.squareOff) {
      return `MCX_SQUAREOFF_${Math.floor(session.squareOff / 60)}${String(session.squareOff % 60).padStart(2, '0')}`;
    }
    if (pos.strategyId === 'MCX_ASIAN_RANGE_MEAN_REVERSION' && m >= HHMM(16, 45)) {
      return 'MCX_ASIAN_WINDOW_END_1645';
    }
    if (pos.product === 'D' && daysToExpiry <= rolloverDays) {
      return `MCX_T${rolloverDays}_PRE_EXPIRY_EXIT`;
    }
    if (pos.strategyId === 'MCX_OPTIONS_MOMENTUM_SCALPER') {
      const heldMin = (now.getTime() - pos.openedAt) / 60_000;
      if (heldMin >= 20 && pos.unrealisedPnlRs <= 0) {
        return 'MCX_OPT_TIME_STOP_20M';
      }
    }
    return null;
  }
}
