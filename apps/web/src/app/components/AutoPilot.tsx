'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Panel, Chip, Pill, Stat, Note, inputStyle, buttonStyle, api, rupees, num, sideColor, qualityColor, useNarrow, type Side } from './ui.tsx';
import StrategyLab from './StrategyLab.tsx';
import AiReviewPanel, { type AiReviewLogEntry, type AiModelHealth } from './AiReviewPanel.tsx';
import ClaudePanel, { type ClaudeMode, type ClaudeStatsView, type ClaudeLogEntry, type ClaudeStudyRow } from './ClaudePanel.tsx';

interface AutoConfig {
  enabled: boolean;
  targetMode: 'ALL_SCANNED' | 'SINGLE_STOCK';
  targetSymbol: string;
  minPrice: number;
  maxPrice: number;
  segments: { intraday: boolean; swing: boolean; fno: boolean };
  minQuality: number;
  minRewardRisk: number;
  minNetRewardRisk: number;
  confirmSeconds: number;
  strategies: string[];
  offStrategies: string[];
  maxEntriesPerDay: number;
  maxOpenPositions: number;
  maxPerStrategy: number;
  maxSameSide: number;
  trailStop: boolean;
  pauseLosingStrategies: boolean;
  skipFailedStrategies: boolean;
  tradeSide: 'BUY' | 'SELL' | 'BOTH';
  autoUniverse: boolean;
  autoUniverseSize: number;
  autoUniverseMinTurnoverCr: number;
  maxEntriesMorning: number;
  maxEntriesAfternoon: number;
  maxPerSector: number;
  reentryCooldownMin: number;
  closedBarEntries: boolean;
  htfBias: boolean;
  htfBiasStrict: boolean;
  maxLeverage: number;
  equalShares: number;
  giveUpWaitingMin: number;
  fnoPaperUnranked: boolean;
  fnoClaudeOpinion: boolean;
  maxVwapStretchAtr: number;
  maxSetupAgeMin: number;
  minStopPct: number;
  minStopDailyAtr: number;
  stopClusterGuard: boolean;
  marketFilter: boolean;
  marketStrongExempt: boolean;
  marketExemptSize: number;
  marketExemptMinQuality: number;
  marketExemptMinAgreeing: number;
  marketAboveOpen: boolean;
  marketTrend: '5M' | '15M';
  marketFlatRsPct: number;
  marketAgainstRsPct: number;
  relativeStrength: boolean;
  minRelStrengthPct: number;
  dailyTrendFilter: boolean;
  narrowMorningFilter: boolean;
  chopFilter: boolean;
  sectorBreadthFilter: boolean;
  sellBreadthFilter: boolean;
  sellBreadthMaxPct: number;
  buyBreadthFilter: boolean;
  buyBreadthMinPct: number;
  lateEntryFilter: boolean;
  maxRunAtr: number;
  maxDayRangeAtr: number;
  targetR: number;
  maxTargetDailyAtr: number;
  minRoomDailyAtr: number;
  maxEntryChaseAtr: number;
  stagedTrail: boolean;
  maxCostPctOfRisk: number;
  maxSpreadPct: number;
  stallExit: boolean;
  stallBars: number;
  stallMinR: number;
  retestEntry: boolean;
  retestAtr: number;
  retestBars: number;
  retestMaxMin: number;
  recheckWaiting: boolean;
  liveFromPaper: boolean;
  paperAggressive: boolean;
  paperMirrorLive: boolean;
  claudeConfirmUnranked: boolean;
  claudeReviewBlocked: boolean;
  flatNiftyClaude: boolean;
  secondEntryClaude: boolean;
  claudeDoubleCheck: boolean;
  earlyStrongEntries: boolean;
  claudeReplan: boolean;
  againstNiftyClaude: boolean;
  againstNiftyMinQuality: number;
  liveTopFill: boolean;
  paperMaxEntriesPerDay: number;
  paperMaxOpenPositions: number;
  paperCapital: number;
  liveTopStrategies: number;
  liveMinPaperTrades: number;
  liveMinPaperExpectancyR: number;
  liveTopUnconditional: boolean;
  liveTopMinTrades: number;
  rankPriorTrades: number;
  liveStrongOverride: boolean;
  liveStrongMinQuality: number;
  liveStrongMinAgreeing: number;
  offWindowQuality: boolean;
  blockMiddayChop: boolean;
  slotFilter: boolean;
  onePerSymbolDay: boolean;
  liveEvidenceSizing: boolean;
  offWindowMinQuality: number;
  offWindowMinAgreeing: number;
  paperShadowWhenLive: boolean;
  aiReview: boolean;
  aiEnforcePaper: boolean;
  aiLlmInPaper: boolean;
  claudeMode: ClaudeMode;
  claudeEnforcePaper: boolean;
  claudeOnError: 'BLOCK' | 'ALLOW';
  claudeCautionBlocks?: boolean;
  paperRespectFilters: string[];
}


interface PaperRank {
  strategyId: string;
  trades: number;
  paperTrades?: number;
  liveTrades?: number;
  wins?: number;
  winRatePct?: number;
  expectancyR: number;
  profitFactor?: number;
  maxDrawdownR?: number;
  avgMfeR?: number;
  avgCaptureRatio?: number | null;
  targetHitRatePct?: number;
  score?: number;
  topFinding?: string | null;
  learnedTargetR?: number | null;
  priorR?: number;
  backtestTrades?: number;
  backtestAvgR?: number | null;
  heldBack?: 'SWITCHED_OFF' | 'TOO_FEW_TRADES' | 'RECENT_FORM' | 'NOT_PROFITABLE' | null;
  rankR?: number;
  sqn?: number | null;
  recentExpectancyR?: number | null;
  worstR?: number | null;
  qualified: boolean;
  live: boolean;
}

interface FilterStudyRow {
  filter: string;
  blockedTrades: number;
  blockedExpectancyR: number | null;
  passedTrades: number;
  passedExpectancyR: number | null;
  verdict: 'HELPS' | 'HURTS' | null;
}

interface SlotStudyRow {
  slot: number;
  label: string;
  trades: number;
  expectancyR: number;
  profitFactor: number | null;
  weak: boolean;
}

/** Every filter aggressive PAPER can obey; it obeys one only while LIVE has it switched on. */
const PAPER_LIVE_RULES = ['MARKET', 'REL_STRENGTH', 'HTF_BIAS', 'DAILY_TREND', 'VWAP_STRETCH', 'PRICE_RANGE', 'ENTRY_LOCATION', 'STOP_FLOOR', 'LOW_RR', 'MIDDAY_CHOP', 'WEAK_SLOT', 'REENTRY', 'LATE_ENTRY', 'AI_REJECT', 'JUMPY_DAY', 'NARROW_MORNING', 'TWO_SIDED_CHOP', 'SECTOR_AGAINST', 'BREADTH_AGAINST', 'MOVE_GONE'] as const;

const FILTER_LABEL: Record<string, string> = {
  MARKET: 'NIFTY direction', REL_STRENGTH: 'Relative strength', HTF_BIAS: '15-min trend',
  DAILY_TREND: 'Daily trend (EMA20/50)',
  VWAP_STRETCH: 'VWAP stretch', PRICE_RANGE: 'Price range', ENTRY_LOCATION: 'Entry vs VWAP / day range',
  STOP_FLOOR: 'Min stop (% / daily ATR)', LOW_RR: 'Min R:R floor', MIDDAY_CHOP: 'Midday chop (11:30–13:30)', WEAK_SLOT: 'Losing time of day (learned)', REENTRY: 'Second entry on a stock today', LATE_ENTRY: 'Late afternoon cutoff',
  AI_REJECT: 'AI consensus reject', JUMPY_DAY: 'Jumpy day (±5% / 7.5% range)', NARROW_MORNING: 'Quiet first hour (< 0.6× ATR)', TWO_SIDED_CHOP: 'Two-sided chop (VWAP/ORB whip)', SECTOR_AGAINST: 'Sector breadth against', BREADTH_AGAINST: 'Against most stocks (sell / buy)', MOVE_GONE: 'Move already gone', EARLY_ENTRY: 'Entry before 09:25',
};

interface ClosedTradeAnalysisView {
  verdict: 'WIN' | 'SCRATCH' | 'LOSS';
  successful: boolean;
  holdMinutes: number | null;
  plannedRiskRs: number;
  plannedRR: number;
  entrySlippagePct: number;
  costDragPct: number;
  captureRatio: number | null;
  targetReachedPct: number | null;
  findings: string[];
  diagnosis: string;
}

interface RecentTradeAnalysis {
  positionId: string;
  strategyId: string | null;
  mode: string;
  symbol: string;
  side: Side;
  quantity: number;
  entryPrice: number | null;
  plannedEntry: number;
  stopLoss: number;
  target: number;
  exitPrice: number | null;
  exitReason: string | null;
  netPnl: number;
  rMultiple: number | null;
  maeR: number | null;
  mfeR: number | null;
  exitTime: number | null;
  analysis?: ClosedTradeAnalysisView;
}

interface AutoUniverseView {
  enabled: boolean;
  picks: string[];
  refreshedAt: number | null;
  scanned: number;
  error: string | null;
}

interface LiveSetupView {
  instrumentKey: string;
  symbol: string;
  style: 'INTRADAY' | 'SWING';
  side: Side;
  entry: number;
  stopLoss: number;
  target: number;
  rewardRisk: number;
  quality: number;
  primaryStrategyId: string;
  agreeing: string[];
  conflicting: string[];
  reasons: string[];
  stableSeconds: number;
  partialBar: boolean;
  route: 'EQ_INTRADAY' | 'EQ_SWING' | 'FNO' | null;
  eligible: boolean;
  blockers: string[];
}

interface AutoLogEntry {
  at: number;
  symbol: string;
  style: string;
  side: Side;
  route: string;
  quality: number;
  strategyId: string;
  broker?: 'PAPER' | 'UPSTOX';
  outcome: 'PLACED' | 'REJECTED' | 'AI_BLOCKED';
  detail: string;
}

interface LiveAnalysisResponse {
  intervalMs: number;
  mode: string;
  auto: AutoConfig;
  entriesToday: number;
  entriesBySession?: { MORNING: number; AFTERNOON: number };
  account?: {
    riskCapital: number; fromBroker: boolean; available: number | null;
    marginUtilisationPct: number; maxExposure: number; deployed: number;
  };
  setups: LiveSetupView[];
  analyzed: number;
  autoUniverse?: AutoUniverseView;
  autoLog: AutoLogEntry[];
  aiReviewLog?: AiReviewLogEntry[];
  aiHealth?: AiModelHealth[];
  claude?: ClaudeStatsView;
  claudeLog?: ClaudeLogEntry[];
  claudeStudy?: ClaudeStudyRow[];
  claudeStudyLive?: ClaudeStudyRow[];
  /** Entries that passed every rule and were refused, graded on real bars (last 30 days). */
  refusedStudy?: Array<{ reason: 'CLAUDE' | 'AI' | 'RR' | 'OTHER' | 'REVIEW_CONFIRM' | 'REVIEW_OTHER'; refused: number; graded: number; wouldHaveR: number | null; winners: number }>;
  refusedToday?: Array<{ at: number; broker: 'PAPER' | 'UPSTOX'; symbol: string; side: Side; strategyId: string; entry: number; stop: number; target: number; reason: string; detail: string; outcomeR: number | null; outcome: string | null }>;
  priceSource?: 'WEBSOCKET' | 'REST_POLL' | 'NONE';
  feedIssue?: string | null;
  breakers?: Array<{ id: string; detail: string }>;
  backtest?: { from: string; to: string; days: number; trades: number; avgR: number };
  paperRanking?: PaperRank[];
  paperRankingSwing?: PaperRank[];
  paperRankingFno?: PaperRank[];
  pooledTargetR?: number | null;
  filterStudy?: FilterStudyRow[];
  slotStudy?: SlotStudyRow[];
  recentTradeAnalyses?: RecentTradeAnalysis[];
  fno?: {
    deskEnabled: boolean;
    instrument: 'OPTIONS' | 'FUTURES';
    maxLots: number;
    underlyings: Array<{ symbol: string; expiry: string | null; lotSize: number | null; error: string | null; spot: number | null }>;
  };
  strategies: Array<{
    id: string; name: string; style: 'INTRADAY' | 'SWING'; timeframe?: '5m' | '15m' | '1d'; approved: string | null;
    record: { trades: number; expectancyR: number } | null;
    verdict: { status: 'APPROVED' | 'VALIDATED' | 'REJECTED'; oosExpectancyR: number | null } | null;
  }>;
}

interface WatchlistResponse {
  max: number;
  default: string[];
  added: Array<{ symbol: string; name: string; instrumentKey: string; bars: number }>;
  autoUniverse?: AutoUniverseView;
}

type Draft = Pick<AutoConfig,
  | 'minQuality' | 'minRewardRisk' | 'minNetRewardRisk' | 'confirmSeconds' | 'maxEntriesPerDay' | 'strategies' | 'offStrategies'
  | 'maxOpenPositions' | 'maxPerStrategy' | 'maxSameSide' | 'trailStop' | 'pauseLosingStrategies' | 'skipFailedStrategies'
  | 'autoUniverse' | 'autoUniverseSize' | 'autoUniverseMinTurnoverCr'
  | 'maxEntriesMorning' | 'maxEntriesAfternoon' | 'maxPerSector' | 'reentryCooldownMin' | 'closedBarEntries' | 'htfBias' | 'htfBiasStrict' | 'maxLeverage' | 'equalShares' | 'giveUpWaitingMin' | 'fnoPaperUnranked' | 'fnoClaudeOpinion' | 'maxVwapStretchAtr' | 'maxSetupAgeMin' | 'minStopPct' | 'stopClusterGuard' | 'marketFilter' | 'marketStrongExempt' | 'marketExemptSize' | 'marketExemptMinQuality' | 'marketExemptMinAgreeing' | 'marketAboveOpen' | 'marketTrend' | 'marketFlatRsPct' | 'marketAgainstRsPct' | 'relativeStrength' | 'minRelStrengthPct' | 'dailyTrendFilter' | 'narrowMorningFilter' | 'chopFilter' | 'sectorBreadthFilter' | 'sellBreadthFilter' | 'sellBreadthMaxPct' | 'buyBreadthFilter' | 'buyBreadthMinPct' | 'lateEntryFilter' | 'maxRunAtr' | 'maxDayRangeAtr' | 'targetR' | 'maxTargetDailyAtr' | 'minRoomDailyAtr' | 'maxEntryChaseAtr' | 'stagedTrail' | 'maxCostPctOfRisk'
  | 'maxSpreadPct' | 'stallExit' | 'stallBars' | 'stallMinR' | 'retestEntry' | 'retestAtr' | 'retestBars' | 'retestMaxMin' | 'recheckWaiting'
  | 'liveFromPaper' | 'paperAggressive' | 'paperMirrorLive' | 'claudeConfirmUnranked' | 'claudeReviewBlocked' | 'flatNiftyClaude' | 'secondEntryClaude' | 'claudeDoubleCheck' | 'earlyStrongEntries' | 'claudeReplan' | 'againstNiftyClaude' | 'againstNiftyMinQuality' | 'liveTopFill' | 'paperMaxEntriesPerDay' | 'paperMaxOpenPositions' | 'paperCapital' | 'liveTopStrategies' | 'liveMinPaperTrades' | 'liveMinPaperExpectancyR' | 'liveTopUnconditional' | 'liveTopMinTrades' | 'rankPriorTrades' | 'liveStrongOverride' | 'liveStrongMinQuality' | 'liveStrongMinAgreeing' | 'offWindowQuality' | 'blockMiddayChop' | 'slotFilter' | 'onePerSymbolDay' | 'liveEvidenceSizing' | 'offWindowMinQuality' | 'offWindowMinAgreeing'
  | 'paperShadowWhenLive' | 'aiReview' | 'aiEnforcePaper' | 'aiLlmInPaper' | 'minStopDailyAtr' | 'paperRespectFilters'>;

const draftOf = (a: AutoConfig): Draft => ({
  minQuality: a.minQuality, minRewardRisk: a.minRewardRisk, minNetRewardRisk: a.minNetRewardRisk, confirmSeconds: a.confirmSeconds,
  maxEntriesPerDay: a.maxEntriesPerDay, strategies: [...a.strategies], offStrategies: [...(a.offStrategies ?? [])],
  maxOpenPositions: a.maxOpenPositions, maxPerStrategy: a.maxPerStrategy, maxSameSide: a.maxSameSide,
  trailStop: a.trailStop, pauseLosingStrategies: a.pauseLosingStrategies, skipFailedStrategies: a.skipFailedStrategies,
  autoUniverse: a.autoUniverse,
  autoUniverseSize: a.autoUniverseSize, autoUniverseMinTurnoverCr: a.autoUniverseMinTurnoverCr,
  maxEntriesMorning: a.maxEntriesMorning, maxEntriesAfternoon: a.maxEntriesAfternoon,
  maxPerSector: a.maxPerSector, reentryCooldownMin: a.reentryCooldownMin,
  closedBarEntries: a.closedBarEntries, htfBias: a.htfBias, htfBiasStrict: a.htfBiasStrict,
  maxLeverage: a.maxLeverage, equalShares: a.equalShares ?? 4, giveUpWaitingMin: a.giveUpWaitingMin ?? 15, fnoPaperUnranked: a.fnoPaperUnranked ?? true, fnoClaudeOpinion: a.fnoClaudeOpinion ?? true, maxVwapStretchAtr: a.maxVwapStretchAtr, maxSetupAgeMin: a.maxSetupAgeMin,
  minStopPct: a.minStopPct, stopClusterGuard: a.stopClusterGuard,
  marketFilter: a.marketFilter, marketStrongExempt: a.marketStrongExempt ?? true, marketExemptSize: a.marketExemptSize ?? 0.5, marketExemptMinQuality: a.marketExemptMinQuality ?? 90, marketExemptMinAgreeing: a.marketExemptMinAgreeing ?? 0, marketAboveOpen: a.marketAboveOpen ?? true, marketTrend: a.marketTrend ?? '5M', marketFlatRsPct: a.marketFlatRsPct ?? 0, marketAgainstRsPct: a.marketAgainstRsPct ?? 0, relativeStrength: a.relativeStrength, minRelStrengthPct: a.minRelStrengthPct ?? 0.25, dailyTrendFilter: a.dailyTrendFilter ?? true, narrowMorningFilter: a.narrowMorningFilter ?? false, chopFilter: a.chopFilter ?? false, sectorBreadthFilter: a.sectorBreadthFilter ?? false, sellBreadthFilter: a.sellBreadthFilter ?? true, sellBreadthMaxPct: a.sellBreadthMaxPct ?? 50, buyBreadthFilter: a.buyBreadthFilter ?? true, buyBreadthMinPct: a.buyBreadthMinPct ?? 50, lateEntryFilter: a.lateEntryFilter ?? true, maxRunAtr: a.maxRunAtr ?? 3, maxDayRangeAtr: a.maxDayRangeAtr ?? 1, targetR: a.targetR,
  maxTargetDailyAtr: a.maxTargetDailyAtr ?? 1.25,
  minRoomDailyAtr: a.minRoomDailyAtr ?? 0.5,
  maxEntryChaseAtr: a.maxEntryChaseAtr ?? 0.5,
  stagedTrail: a.stagedTrail ?? false,
  maxCostPctOfRisk: a.maxCostPctOfRisk ?? 20,
  maxSpreadPct: a.maxSpreadPct ?? 0.15,
  stallExit: a.stallExit ?? false,
  stallBars: a.stallBars ?? 4,
  stallMinR: a.stallMinR ?? 0.25,
  retestEntry: a.retestEntry ?? false,
  retestAtr: a.retestAtr ?? 0.25,
  retestBars: a.retestBars ?? 3,
  retestMaxMin: a.retestMaxMin ?? 10,
  recheckWaiting: a.recheckWaiting ?? true,
  liveFromPaper: a.liveFromPaper ?? true,
  paperAggressive: a.paperAggressive ?? true,
  paperMirrorLive: a.paperMirrorLive ?? true,
  claudeConfirmUnranked: a.claudeConfirmUnranked ?? true,
  claudeReviewBlocked: a.claudeReviewBlocked ?? true,
  flatNiftyClaude: a.flatNiftyClaude ?? true,
  secondEntryClaude: a.secondEntryClaude ?? true,
  claudeDoubleCheck: a.claudeDoubleCheck ?? true,
  earlyStrongEntries: a.earlyStrongEntries ?? true,
  claudeReplan: a.claudeReplan ?? true,
  againstNiftyClaude: a.againstNiftyClaude ?? true, againstNiftyMinQuality: a.againstNiftyMinQuality ?? 75,
  liveTopFill: a.liveTopFill ?? true,
  paperMaxEntriesPerDay: a.paperMaxEntriesPerDay ?? 1000,
  paperMaxOpenPositions: a.paperMaxOpenPositions ?? 1000,
  paperCapital: a.paperCapital ?? 200_000,
  liveTopStrategies: a.liveTopStrategies ?? 10,
  liveMinPaperTrades: a.liveMinPaperTrades ?? 30,
  liveMinPaperExpectancyR: a.liveMinPaperExpectancyR ?? 0.1,
  liveTopUnconditional: a.liveTopUnconditional ?? true,
  liveTopMinTrades: a.liveTopMinTrades ?? 1,
  rankPriorTrades: a.rankPriorTrades ?? 50,
  liveStrongOverride: a.liveStrongOverride ?? true,
  liveStrongMinQuality: a.liveStrongMinQuality ?? 95,
  liveStrongMinAgreeing: a.liveStrongMinAgreeing ?? 1,
  offWindowQuality: a.offWindowQuality ?? true,
  blockMiddayChop: a.blockMiddayChop ?? true,
  slotFilter: a.slotFilter ?? true,
  onePerSymbolDay: a.onePerSymbolDay ?? true,
  liveEvidenceSizing: a.liveEvidenceSizing ?? true,
  offWindowMinQuality: a.offWindowMinQuality ?? 90,
  offWindowMinAgreeing: a.offWindowMinAgreeing ?? 1,
  paperShadowWhenLive: a.paperShadowWhenLive ?? true,
  aiReview: a.aiReview ?? true,
  aiEnforcePaper: a.aiEnforcePaper ?? false,
  aiLlmInPaper: a.aiLlmInPaper ?? false,
  minStopDailyAtr: a.minStopDailyAtr ?? 0.2,
  paperRespectFilters: [...(a.paperRespectFilters ?? [])],
});
const sameDraft = (x: Draft, y: Draft): boolean => JSON.stringify(x) === JSON.stringify(y);

const ROUTE_LABEL: Record<string, string> = { EQ_INTRADAY: 'Cash · Intraday', EQ_SWING: 'Cash · Swing', FNO: 'F&O' };
const OUTCOME_COLOR: Record<AutoLogEntry['outcome'], string> = { PLACED: 'var(--ok)', REJECTED: 'var(--warn)', AI_BLOCKED: 'var(--danger)' };

/** Blocker groups, first match wins — order matters ("outside the entry sessions: quality" is a time block). */
const BLOCKER_GROUPS: ReadonlyArray<readonly [string, RegExp]> = [
  ['Time', /IST|window|session|cutoff|cooldown|stale|stable \d+s|square-off|first hour/i],
  ['NIFTY', /NIFTY/],
  ['Jumpy stock', /jumpy day/],
  ['Trend', /15-min|daily trend|VWAP|range|trend/i],
  ['Price / stop', /stop|R:R|chased|price|ATR|ADR|₹/i],
  ['Limits', /cap \d+ reached|positions open|open from|open in|\(max \d+/i],
  ['Quality', /quality/i],
  ['Strategy', /not enabled|switched off|paused|validation|approved|paper|F&O-only/i],
];

interface BlockerGroup { group: string; reason: string; count: number; symbols: string[] }

/** What is stopping the current setups, grouped by kind, biggest first. */
function summariseBlockers(setups: readonly LiveSetupView[]): BlockerGroup[] {
  const groups = new Map<string, { symbols: Set<string>; reasons: Map<string, { text: string; n: number }> }>();
  for (const s of setups) {
    if (s.eligible) continue;
    for (const b of s.blockers) {
      const group = BLOCKER_GROUPS.find(([, re]) => re.test(b))?.[0] ?? 'Other';
      const g = groups.get(group) ?? { symbols: new Set<string>(), reasons: new Map() };
      g.symbols.add(s.symbol);
      // Numbers differ per stock; group "quality 52 < 60" with "quality 48 < 60".
      const key = b.replace(/[\d.]+/g, '#');
      const r = g.reasons.get(key) ?? { text: b, n: 0 };
      r.n += 1;
      g.reasons.set(key, r);
      groups.set(group, g);
    }
  }
  return [...groups].map(([group, g]) => ({
    group,
    reason: [...g.reasons.values()].sort((x, y) => y.n - x.n)[0]?.text ?? '',
    count: g.symbols.size,
    symbols: [...g.symbols],
  })).sort((x, y) => y.count - x.count);
}

type RulesTab = 'LIVE' | 'PAPER' | 'COMMON';
type RankingTab = 'INTRADAY' | 'SWING' | 'FNO';
type NumberKey = { [K in keyof Draft]: Draft[K] extends number ? K : never }[keyof Draft];
const RULES_TABS: ReadonlyArray<readonly [RulesTab, string, string]> = [
  ['LIVE', 'LIVE', 'real-money rules: caps, ranking → LIVE, market filters'],
  ['PAPER', 'PAPER', 'paper limits and capital'],
  ['COMMON', 'Common', 'rules both modes share: quality, R:R, stops, targets, exits, stock selection, strategies'],
];

function RankingTable({ rows, study, styleLabel, live }: { rows: PaperRank[]; study: boolean; styleLabel: 'intraday' | 'swing' | 'F&O'; live: LiveAnalysisResponse }) {
  return (
    <>
        {rows.length === 0
          ? <Note>No closed {styleLabel} trades yet — the ranking fills in automatically as PAPER and LIVE trades close.</Note>
          : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr>
                    <th style={th}>#</th><th style={th}>Strategy</th><th style={th} title={`Professional composite 0–100: edge 35, recent form 15, profit factor 15, consistency (SQN) 10, win rate 5, drawdown 10, tail risk 5, execution 5 — damped for short records.${study ? '' : ' This orders the ranking.'}`}>Score</th><th style={th} title={study ? 'Own trades and backtest together, profit per trade after charges. This orders the ranking.' : 'Profit per trade after charges, pulled toward zero on few trades'}>Rank R</th><th style={th} title="System Quality Number: average R ÷ spread × √trades">SQN</th><th style={th}>Last 10</th><th style={th}>Trades (Win%)</th>
                    <th style={th}>Avg R</th>{study && <th style={th} title={live.backtest ? `${live.backtest.from} to ${live.backtest.to}, ${live.backtest.days} trading days: average per trade that passed every rule, after charges, without Claude (number of trades)` : undefined}>Backtest 2026</th>}<th style={th}>PF</th><th style={th}>Avg MFE / Hit%</th><th style={th}>Max DD</th><th style={th}>LIVE Target</th><th style={th}>Primary Finding</th><th style={th}>LIVE</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={r.strategyId} style={{ borderTop: '1px solid var(--border)' }}>
                      <td style={{ padding: '6px 10px' }}>{i + 1}</td>
                      <td style={{ padding: '6px 10px', fontWeight: 600 }}>{r.strategyId}</td>
                      <td style={{ padding: '6px 10px', fontWeight: 700, color: (r.score ?? 0) >= 60 ? 'var(--ok)' : (r.score ?? 0) >= 40 ? 'var(--warn)' : 'var(--muted)' }}>{r.score != null ? r.score.toFixed(1) : '—'}</td>
                      <td style={{ padding: '6px 10px', fontWeight: 600, color: (r.rankR ?? r.expectancyR) >= 0 ? 'var(--ok)' : 'var(--danger)' }}>{fmtR(r.rankR ?? r.expectancyR)}</td>
                      <td style={{ padding: '6px 10px', color: 'var(--muted)' }}>{r.sqn != null ? r.sqn.toFixed(1) : '—'}</td>
                      <td style={{ padding: '6px 10px', color: (r.recentExpectancyR ?? 0) >= 0 ? 'var(--ok)' : 'var(--danger)' }}>{r.recentExpectancyR != null ? fmtR(r.recentExpectancyR) : '—'}</td>
                      <td style={{ padding: '6px 10px' }} title={r.paperTrades != null || r.liveTrades != null ? `${r.paperTrades ?? 0} paper · ${r.liveTrades ?? 0} live` : undefined}>
                        {r.trades}{r.winRatePct != null ? ` (${r.winRatePct.toFixed(0)}%)` : ''}
                        {(r.liveTrades ?? 0) > 0 && <span style={{ fontSize: 10.5, color: 'var(--accent)', marginLeft: 4 }}>· {r.liveTrades}L</span>}
                      </td>
                      <td style={{ padding: '6px 10px', color: r.expectancyR >= 0 ? 'var(--ok)' : 'var(--danger)', fontWeight: 600 }}>{r.expectancyR >= 0 ? '+' : ''}{r.expectancyR.toFixed(2)}R</td>
                      {study && <td style={{ padding: '6px 10px', color: 'var(--muted)' }}>{r.backtestAvgR != null ? `${fmtR(r.backtestAvgR)} (${r.backtestTrades})` : 'no trades'}</td>}
                      <td style={{ padding: '6px 10px' }}>{r.profitFactor != null ? r.profitFactor.toFixed(2) : '—'}</td>
                      <td style={{ padding: '6px 10px', color: 'var(--muted)' }}>{r.avgMfeR != null ? `${r.avgMfeR.toFixed(2)}R` : '—'}{r.targetHitRatePct != null ? ` · ${r.targetHitRatePct.toFixed(0)}% tgt` : ''}</td>
                      <td style={{ padding: '6px 10px', color: 'var(--muted)' }}>{r.maxDrawdownR != null ? `${r.maxDrawdownR.toFixed(2)}R` : '—'}</td>
                      <td style={{ padding: '6px 10px', color: 'var(--muted)' }}>{r.learnedTargetR != null ? `${r.learnedTargetR.toFixed(1)}R` : live.pooledTargetR != null ? `${live.pooledTargetR.toFixed(1)}R pooled` : `${live.auto.targetR}R`}</td>
                      <td style={{ padding: '6px 10px', fontSize: 11, color: 'var(--muted)' }}>{r.topFinding ?? '—'}</td>
                      <td style={{ padding: '6px 10px' }}>{r.live ? <Pill color="var(--ok)">TOP {live.auto.liveTopStrategies} LIVE</Pill> : r.qualified ? 'qualified (outside top)'
                        : r.heldBack === 'SWITCHED_OFF' ? 'switched off'
                        : r.heldBack === 'RECENT_FORM' ? 'last 10 trades lost too much'
                        : r.heldBack === 'TOO_FEW_TRADES' ? 'under 10 trades'
                        : live.auto.liveTopUnconditional
                        ? (r.trades < (live.auto.liveTopMinTrades) ? `needs ${(live.auto.liveTopMinTrades) - r.trades} more trades` : 'not net-profitable')
                        : `needs ${Math.max(0, live.auto.liveMinPaperTrades - r.trades)} more${r.expectancyR < live.auto.liveMinPaperExpectancyR ? ` & ≥ ${live.auto.liveMinPaperExpectancyR}R` : ''}`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
    </>
  );
}

const fmtR = (v: number): string => `${v >= 0 ? '+' : ''}${v.toFixed(2)}R`;
const th: React.CSSProperties = { padding: '8px 10px', textAlign: 'left', fontSize: 10.5, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.04em', whiteSpace: 'nowrap' };
const td: React.CSSProperties = { padding: '8px 10px', fontSize: 12, verticalAlign: 'top' };

/**
 * What autonomous mode is actually doing: the rules it applies, every setup it
 * is watching with the exact reasons it is or is not trading each one, its
 * recent decisions, and the set of stocks it watches.
 */
export default function AutoPilot({
  engine = 'equity',
  hideStrategyLab = false,
  remoteModels = [],
  afterStatus,
  onToast,
}: {
  engine?: 'equity' | 'fno';
  hideStrategyLab?: boolean;
  remoteModels?: string[];
  /** Rendered right under the status panel (the Equity desk puts its positions here). */
  afterStatus?: React.ReactNode;
  onToast: (msg: string, kind?: 'ok' | 'error') => void;
}) {
  const isFno = engine === 'fno';
  const engineLabel = isFno ? 'F&O' : 'Equity';
  const [live, setLive] = useState<LiveAnalysisResponse | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [watch, setWatch] = useState<WatchlistResponse | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [addSymbol, setAddSymbol] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [logFilter, setLogFilter] = useState<'LIVE' | 'PAPER' | 'ALL'>('PAPER');
  const [analysisFilter, setAnalysisFilter] = useState<'LIVE' | 'PAPER' | 'ALL'>('PAPER');
  const lastModeRef = useRef<string | null>(null);
  const [rulesTab, setRulesTab] = useState<RulesTab>('LIVE');
  const [rankingTab, setRankingTab] = useState<RankingTab>(isFno ? 'FNO' : 'INTRADAY');
  const narrow = useNarrow();
  const serverDraft = useRef<Draft | null>(null);

  useEffect(() => {
    setRankingTab(isFno ? 'FNO' : 'INTRADAY');
    serverDraft.current = null;
    lastModeRef.current = null;
    setDraft(null);
  }, [isFno]);

  const loadLive = useCallback(async () => {
    const r = await api<LiveAnalysisResponse>(`/api/proxy/engines/${engine}/analysis`);
    if (!r.ok) { setLiveError(r.error); return; }
    setLiveError(null);
    setLive(r.data);
    if (lastModeRef.current !== r.data.mode) {
      lastModeRef.current = r.data.mode;
      const def = r.data.mode === 'LIVE' ? 'LIVE' : 'PAPER';
      setLogFilter(def);
      setAnalysisFilter(def);
    }
    const fresh = draftOf(r.data.auto);
    // Follow the engine until the user starts editing; never clobber an unsaved edit.
    setDraft((d) => (d === null || (serverDraft.current && sameDraft(d, serverDraft.current)) ? fresh : d));
    serverDraft.current = fresh;
  }, [engine]);

  const loadWatch = useCallback(async () => {
    if (isFno) return;
    const r = await api<WatchlistResponse>('/api/proxy/watchlist');
    if (r.ok) setWatch(r.data);
  }, [isFno]);

  useEffect(() => {
    void loadLive();
    void loadWatch();
    const a = setInterval(() => void loadLive(), 2_000);
    const b = setInterval(() => void loadWatch(), 15_000);
    return () => { clearInterval(a); clearInterval(b); };
  }, [loadLive, loadWatch]);

  const dirty = draft !== null && serverDraft.current !== null && !sameDraft(draft, serverDraft.current);

  const save = async () => {
    if (!draft || !live) return;
    setSaving(true);
    const r = await api<AutoConfig>(`/api/proxy/engines/${engine}/auto/config`, {
      minQuality: draft.minQuality,
      minRewardRisk: draft.minRewardRisk,
      minNetRewardRisk: draft.minNetRewardRisk,
      confirmSeconds: draft.confirmSeconds,
      maxEntriesPerDay: draft.maxEntriesPerDay,
      strategies: draft.strategies,
      offStrategies: draft.offStrategies,
      maxOpenPositions: draft.maxOpenPositions,
      maxPerStrategy: draft.maxPerStrategy,
      maxSameSide: draft.maxSameSide,
      trailStop: draft.trailStop,
      pauseLosingStrategies: draft.pauseLosingStrategies,
      skipFailedStrategies: draft.skipFailedStrategies,
      autoUniverse: draft.autoUniverse,
      autoUniverseSize: draft.autoUniverseSize,
      autoUniverseMinTurnoverCr: draft.autoUniverseMinTurnoverCr,
      maxEntriesMorning: draft.maxEntriesMorning,
      maxEntriesAfternoon: draft.maxEntriesAfternoon,
      maxPerSector: draft.maxPerSector,
      reentryCooldownMin: draft.reentryCooldownMin,
      closedBarEntries: draft.closedBarEntries,
      htfBias: draft.htfBias,
      narrowMorningFilter: draft.narrowMorningFilter ?? false,
      chopFilter: draft.chopFilter ?? false,
      sectorBreadthFilter: draft.sectorBreadthFilter ?? false,
      sellBreadthFilter: draft.sellBreadthFilter ?? true,
      sellBreadthMaxPct: draft.sellBreadthMaxPct ?? 50,
      buyBreadthFilter: draft.buyBreadthFilter,
      buyBreadthMinPct: draft.buyBreadthMinPct,
      lateEntryFilter: draft.lateEntryFilter,
      maxRunAtr: draft.maxRunAtr,
      maxDayRangeAtr: draft.maxDayRangeAtr,
      htfBiasStrict: draft.htfBiasStrict,
      maxLeverage: draft.maxLeverage,
      equalShares: draft.equalShares,
      giveUpWaitingMin: draft.giveUpWaitingMin,
      fnoPaperUnranked: draft.fnoPaperUnranked,
      fnoClaudeOpinion: draft.fnoClaudeOpinion,
      maxVwapStretchAtr: draft.maxVwapStretchAtr,
      maxSetupAgeMin: draft.maxSetupAgeMin,
      minStopPct: draft.minStopPct,
      stopClusterGuard: draft.stopClusterGuard,
      marketFilter: draft.marketFilter,
      marketStrongExempt: draft.marketStrongExempt,
      marketExemptSize: draft.marketExemptSize,
      marketExemptMinQuality: draft.marketExemptMinQuality,
      marketExemptMinAgreeing: draft.marketExemptMinAgreeing,
      marketAboveOpen: draft.marketAboveOpen,
      marketTrend: draft.marketTrend,
      marketFlatRsPct: draft.marketFlatRsPct,
      marketAgainstRsPct: draft.marketAgainstRsPct,
      relativeStrength: draft.relativeStrength,
      targetR: draft.targetR,
      maxTargetDailyAtr: draft.maxTargetDailyAtr,
      minRoomDailyAtr: draft.minRoomDailyAtr,
      maxEntryChaseAtr: draft.maxEntryChaseAtr,
      stagedTrail: draft.stagedTrail,
      maxCostPctOfRisk: draft.maxCostPctOfRisk,
      maxSpreadPct: draft.maxSpreadPct,
      stallExit: draft.stallExit,
      stallBars: draft.stallBars,
      stallMinR: draft.stallMinR,
      retestEntry: draft.retestEntry,
      retestAtr: draft.retestAtr,
      retestBars: draft.retestBars,
      retestMaxMin: draft.retestMaxMin,
      recheckWaiting: draft.recheckWaiting,
      liveFromPaper: draft.liveFromPaper,
      paperAggressive: draft.paperAggressive,
      paperMirrorLive: draft.paperMirrorLive,
      claudeConfirmUnranked: draft.claudeConfirmUnranked,
      claudeReviewBlocked: draft.claudeReviewBlocked,
      flatNiftyClaude: draft.flatNiftyClaude,
      secondEntryClaude: draft.secondEntryClaude,
      claudeDoubleCheck: draft.claudeDoubleCheck,
      earlyStrongEntries: draft.earlyStrongEntries,
      claudeReplan: draft.claudeReplan,
      againstNiftyClaude: draft.againstNiftyClaude,
      againstNiftyMinQuality: draft.againstNiftyMinQuality,
      liveTopFill: draft.liveTopFill,
      paperMaxEntriesPerDay: draft.paperMaxEntriesPerDay,
      paperMaxOpenPositions: draft.paperMaxOpenPositions,
      paperCapital: draft.paperCapital,
      liveTopStrategies: draft.liveTopStrategies,
      liveMinPaperTrades: draft.liveMinPaperTrades,
      liveMinPaperExpectancyR: draft.liveMinPaperExpectancyR,
      liveTopUnconditional: draft.liveTopUnconditional,
      liveTopMinTrades: draft.liveTopMinTrades,
      rankPriorTrades: draft.rankPriorTrades,
      liveStrongOverride: draft.liveStrongOverride,
      liveStrongMinQuality: draft.liveStrongMinQuality,
      liveStrongMinAgreeing: draft.liveStrongMinAgreeing,
      offWindowQuality: draft.offWindowQuality,
      offWindowMinQuality: draft.offWindowMinQuality,
      offWindowMinAgreeing: draft.offWindowMinAgreeing,
      paperShadowWhenLive: draft.paperShadowWhenLive,
      aiReview: draft.aiReview,
      aiEnforcePaper: draft.aiEnforcePaper,
      aiLlmInPaper: draft.aiLlmInPaper,
      minStopDailyAtr: draft.minStopDailyAtr,
      paperRespectFilters: draft.paperRespectFilters,
    });
    setSaving(false);
    if (!r.ok) return onToast(`${engineLabel} autopilot rules NOT saved: ${r.error}`, 'error');
    serverDraft.current = draftOf(r.data);
    setDraft(draftOf(r.data));
    onToast(`✓ ${engineLabel} autopilot rules saved — applied from the next cycle`);
  };

  const addToWatch = async () => {
    const symbols = addSymbol.split(/[\s,]+/).map((s) => s.trim().toUpperCase()).filter(Boolean);
    if (symbols.length === 0) return;
    const r = await api<{ added: string[]; failed: Array<{ symbol: string; error: string }> }>('/api/proxy/watchlist/add', { symbols });
    if (!r.ok) return onToast(`Watchlist: ${r.error}`, 'error');
    setAddSymbol('');
    void loadWatch();
    const failed = r.data.failed.map((f) => `${f.symbol} (${f.error})`).join(', ');
    onToast(`Watching ${r.data.added.join(', ')} live${failed ? ` — not added: ${failed}` : ''}`, failed ? 'error' : 'ok');
  };

  const removeFromWatch = async (symbol: string) => {
    const r = await api('/api/proxy/watchlist/remove', { symbol });
    if (!r.ok) return onToast(`Could not remove ${symbol}: ${r.error}`, 'error');
    void loadWatch();
  };

  if (!live || !draft) {
    return (
      <Panel title="Autopilot" subtitle="Live analysis and autonomous entry rules">
        <Note kind={liveError ? 'danger' : 'muted'}>{liveError ? `Engine analysis unavailable: ${liveError}` : 'Loading live analysis…'}</Note>
      </Panel>
    );
  }

  const a = live.auto;
  const eligible = live.setups.filter((s) => s.eligible);
  const blocked = summariseBlockers(live.setups);
  const liveApproved = live.strategies.filter((st) => st.approved).map((st) => st.name);
  const shown = showAll ? live.setups : live.setups.slice(0, 30);
  const numberFields = (list: ReadonlyArray<readonly [NumberKey, string, number, number, number, string]>) => list.map(([key, label, min, max, step, hint]) => (
    <label key={key} style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>
      {label}
      <input
        type="number" min={min} max={max} step={step} value={draft[key]}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (Number.isFinite(v)) setDraft({ ...draft, [key]: v });
        }}
        style={inputStyle}
      />
      <span style={{ fontWeight: 400, fontSize: 10.5 }}>{hint}</span>
    </label>
  ));

  const toggleStrategy = (id: string) => setDraft((d) => d && ({
    ...d, strategies: d.strategies.includes(id) ? d.strategies.filter((x) => x !== id) : [...d.strategies, id],
  }));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <Panel
        title={`${engineLabel} Autopilot Status`}
        subtitle={`Every ${Math.round(live.intervalMs / 1000)}s the ${engineLabel} engine re-analyses ${live.analyzed} ${isFno ? 'F&O underlyings' : 'NSE equities'} with every enabled strategy independently of the other engine.`}
        right={<Pill color={a.enabled ? 'var(--ok)' : 'var(--muted)'}>{a.enabled ? '● AUTO ON' : '○ AUTO OFF'}</Pill>}
      >
        {blocked.length > 0 && (
          <div style={{ border: '1px solid var(--warn)', borderRadius: 8, padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 5 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--warn)' }}>
              Blocked now: {live.setups.length - eligible.length} of {live.setups.length} setups
            </div>
            {blocked.map((g) => (
              <div key={g.group} style={{ display: 'flex', gap: 8, alignItems: 'baseline', fontSize: 12, flexWrap: 'wrap' }}>
                <Pill color="var(--warn)">{g.group} · {g.count}</Pill>
                <span>{g.reason}</span>
                <span style={{ color: 'var(--muted)', fontSize: 11 }}>
                  {g.symbols.slice(0, 4).join(', ')}{g.symbols.length > 4 ? ` +${g.symbols.length - 4}` : ''}
                </span>
              </div>
            ))}
          </div>
        )}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 6 }}>
          <Stat label="Mode" value={live.mode} color={live.mode === 'LIVE' ? 'var(--danger)' : undefined} />
          <Stat
            label={isFno ? 'Underlyings' : 'Scope'}
            value={
              isFno
                ? (live.fno?.underlyings.map((u) => u.symbol).join(', ') || 'None')
                : (a.targetMode === 'SINGLE_STOCK' ? a.targetSymbol : 'All watched')
            }
          />
          <Stat label="Eligible now" value={eligible.length} color={eligible.length ? 'var(--ok)' : undefined} />
          <Stat label="Entries today" value={`${live.entriesToday} / ${a.maxEntriesPerDay}`} />
          <Stat
            label="AM · PM entries"
            value={`${live.entriesBySession?.MORNING ?? 0}/${a.maxEntriesMorning} · ${live.entriesBySession?.AFTERNOON ?? 0}/${a.maxEntriesAfternoon}`}
          />
          {live.account && (
            <Stat
              label={live.account.fromBroker ? 'Capital (Upstox)' : 'Capital (configured)'}
              value={`₹${live.account.riskCapital.toLocaleString('en-IN')} · ₹${live.account.deployed.toLocaleString('en-IN')} / ₹${live.account.maxExposure.toLocaleString('en-IN')}`}
            />
          )}
          {live.account?.fromBroker && (
            <Stat
              label="Margin used"
              value={`${live.account.marginUtilisationPct}%`}
              color={live.account.marginUtilisationPct >= 80 ? 'var(--danger)' : live.account.marginUtilisationPct >= 60 ? 'var(--warn)' : undefined}
            />
          )}
          <Stat label="Direction" value={a.tradeSide === 'BUY' ? 'Buy only' : a.tradeSide === 'SELL' ? 'Short only' : 'Buy + Short'} />
          <Stat
            label={isFno ? 'Contract Mode' : 'Segments'}
            value={
              isFno
                ? `${live.fno?.instrument ?? 'OPTIONS'} · max ${live.fno?.maxLots ?? '—'} lots`
                : ([a.segments.intraday && 'Intraday', a.segments.swing && 'Swing'].filter(Boolean).join(' + ') || 'none')
            }
          />
          <Stat
            label="Prices"
            value={live.priceSource === 'WEBSOCKET' ? 'Live ticks' : live.priceSource === 'REST_POLL' ? 'REST · 2s' : 'NO PRICES'}
            color={live.priceSource === 'WEBSOCKET' ? 'var(--ok)' : live.priceSource === 'REST_POLL' ? 'var(--warn)' : 'var(--danger)'}
          />
        </div>
        {live.breakers && live.breakers.length > 0 && (
          <Note kind="danger">Entries blocked by circuit breaker: {live.breakers.map((b) => `${b.id} (${b.detail})`).join(' · ')}</Note>
        )}
        {live.feedIssue && <Note kind="warn">Market feed: {live.feedIssue}. Prices come from REST polling every 2 s, so entries and exits react slower than tick data.</Note>}
        {!a.enabled && <Note>Autonomous entries are off — the table below shows what it <em>would</em> do. Turn it on from the command hub.</Note>}
        {live.mode === 'LIVE' && (
          <Note kind={liveApproved.length < 3 ? 'warn' : 'muted'}>
            In LIVE only strategies with an APPROVED version can lead an entry: {liveApproved.length ? liveApproved.join(', ') : 'none'}.
            {liveApproved.length < 3 ? ' Validate and approve more in the Strategy Lab below to trade more setups.' : ''}
          </Note>
        )}
      </Panel>

      {/* Claude's checks sit above the trade blotter: they decide which entries become trades. */}
      {!isFno && (
        <ClaudePanel
          settings={live.auto ? { claudeMode: live.auto.claudeMode ?? 'OFF', claudeEnforcePaper: live.auto.claudeEnforcePaper ?? false, claudeOnError: live.auto.claudeOnError ?? 'BLOCK', claudeCautionBlocks: live.auto.claudeCautionBlocks ?? true } : null}
          stats={live.claude}
          entries={live.claudeLog ?? []}
          study={live.claudeStudy ?? []}
          studyLive={live.claudeStudyLive ?? []}
          engineMode={live.mode}
          paperAsLive={live.auto?.paperMirrorLive ?? true}
          onSaved={() => void loadLive()}
          onToast={onToast}
        />
      )}

      {afterStatus}

      <Panel
        collapsible
        collapseKey={`${engine}:entry-rules`}
        title={`${engineLabel} Entry Rules`}
        subtitle={`Isolated rules for the ${engineLabel} engine. Every rule must pass before ${engineLabel} opens a trade.`}
        right={
          <button type="button" onClick={save} disabled={!dirty || saving}
            style={{ ...buttonStyle, opacity: !dirty || saving ? 0.5 : 1, cursor: !dirty || saving ? 'default' : 'pointer' }}>
            {saving ? 'Saving…' : dirty ? 'Save rules' : 'Saved'}
          </button>
        }
      >
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {RULES_TABS.map(([id, label, hint]) => (
            <Chip key={id} on={rulesTab === id} onClick={() => setRulesTab(id)} title={hint}>{label}</Chip>
          ))}
        </div>

        {rulesTab === 'LIVE' && (
          <>
            <Note>Real money only. With Aggressive PAPER on, paper skips the market filters below, so they decide LIVE alone.</Note>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
              {numberFields([
                ['maxOpenPositions', 'LIVE: max open positions', 1, 50, 1, 'across all strategies; PAPER uses its own cap'],
                ['maxSameSide', 'LIVE: max same direction', 1, 50, 1, 'open longs, or open shorts'],
                ['maxPerStrategy', 'LIVE: max per strategy', 1, 50, 1, 'open positions one strategy may lead'],
                ['maxPerSector', 'LIVE: max per sector', 1, 50, 1, 'open positions in one NSE industry'],
                ['maxEntriesPerDay', 'LIVE: max entries per day', 0, 50, 1, '0 pauses LIVE entries; PAPER uses its own cap'],
                ['maxEntriesMorning', 'LIVE: max morning entries', 0, 50, 1, '09:30–11:30 IST (no session caps in PAPER)'],
                ['maxEntriesAfternoon', 'LIVE: max afternoon entries', 0, 50, 1, '13:30–14:45 IST (no session caps in PAPER)'],
                ['liveTopStrategies', 'LIVE: top strategies', 1, 24, 1, 'how many of the best-ranked strategies get the money first; the others trade equity on Claude CONFIRM'],
                ['liveMinPaperTrades', 'LIVE: min paper trades', 5, 500, 1, 'paper trades a strategy needs before it can trade LIVE'],
                ['liveTopMinTrades', 'LIVE warm-up: min trades', 0, 500, 1, 'closed trades a top-ranked strategy needs in warm-up mode before it can trade LIVE'],
                ['liveMinPaperExpectancyR', 'LIVE: min paper avg (R)', 0, 2, 0.05, 'average paper result after charges needed for LIVE'],
                ['sellBreadthMaxPct', 'Sells: max % of stocks above VWAP', 0, 100, 1, 'no equity intraday trend sell while more than this share of the scanned stocks is above its average price of the day'],
                ['buyBreadthMinPct', 'Buys: min % of stocks above VWAP', 0, 100, 1, 'no equity intraday trend buy while less than this share of the scanned stocks is above its average price of the day'],
                ['maxRunAtr', 'Move gone: max run in 30 min (× ATR)', 0, 20, 0.1, 'no equity intraday trend entry when the stock already ran this far that way in 30 minutes; 0 = off'],
                ['maxDayRangeAtr', 'Move gone: max day range (× daily ATR)', 0, 5, 0.05, 'no equity intraday trend entry when the day has already covered this much of a usual day; 0 = off'],
                ['rankPriorTrades', 'Intraday ranking: backtest weight (trades)', 0, 500, 1, 'the backtest counts as this many trades in the intraday ranking, so a few lucky trades cannot outrank years of evidence; 0 = own trades only'],
                ['liveStrongMinQuality', 'LIVE strong setup: min quality', 0, 100, 1, 'a setup this good, with the agreement below and none against, trades LIVE even outside the top N'],
                ['marketExemptSize', 'Strong entry vs NIFTY: size multiple', 0.1, 1, 0.05, 'size of a strong entry that trades against the NIFTY direction (1 = full size)'],
                ['againstNiftyMinQuality', 'Against NIFTY on AI + Claude CONFIRM: min quality', 0, 100, 1, 'setup quality needed before Claude is asked about a trade without or against the NIFTY direction, or a second trade on a stock'],
                ['marketExemptMinQuality', 'Strong entry vs NIFTY: min quality', 0, 100, 1, 'setup quality at or above which the NIFTY direction alone never blocks an entry'],
                ['marketExemptMinAgreeing', 'Strong entry vs NIFTY: strategies agreeing', 0, 10, 1, 'other strategies that must agree (none may disagree); 0 = quality alone'],
                ['liveStrongMinAgreeing', 'LIVE strong setup: strategies agreeing', 0, 10, 1, 'other strategies that must agree for a strong setup (none may disagree)'],
                ['offWindowMinQuality', 'LIVE off-window: min quality', 0, 100, 1, 'between the entry sessions (09:20–09:29, 11:30–13:29) only setups at least this good'],
                ['offWindowMinAgreeing', 'LIVE off-window: strategies agreeing', 0, 10, 1, 'other strategies that must agree with the lead between the entry sessions (none may disagree)'],
                ['marketFlatRsPct', 'Strong stock, flat NIFTY (% vs NIFTY)', 0, 10, 0.25, 'when NIFTY has no clear direction, still trade a stock at least this % ahead of it (behind, for shorts); 0 = off'],
                ['marketAgainstRsPct', 'Strong stock, NIFTY against (% vs NIFTY)', 0, 10, 0.25, 'the same when NIFTY clearly moves the other way; 0 = off'],
                ['maxVwapStretchAtr', 'Max distance from VWAP (ATR)', 0, 20, 0.5, "don't chase a move already this far from VWAP; 0 = off"],
              ] as const)}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--muted)' }}>Ranking → LIVE:</span>
              <Chip on={draft.liveFromPaper} onClick={() => setDraft({ ...draft, liveFromPaper: !draft.liveFromPaper })}
                title="Let the top paper strategies (by their own recent paper results) trade LIVE, besides approved ones, once they have enough paper trades at a good enough average">
                LIVE from paper ranking {draft.liveFromPaper ? 'on' : 'off'}
              </Chip>
              <Chip on={draft.liveTopUnconditional} onClick={() => setDraft({ ...draft, liveTopUnconditional: !draft.liveTopUnconditional })}
                title="On: any net-profitable strategy (avg > 0R, PF ≥ 1.0) in the top N trades LIVE without waiting for minimum trade count; losing strategies never promote. Off: requires full minimum paper trades, average and profit factor first">
                LIVE top {draft.liveTopStrategies}: {draft.liveTopUnconditional ? 'profitable warm-up' : 'qualified only'}
              </Chip>
              {isFno && (
                <>
                  <Chip on={draft.fnoPaperUnranked} onClick={() => setDraft({ ...draft, fnoPaperUnranked: !draft.fnoPaperUnranked })}
                    title="PAPER only: a strategy outside the F&O list trades too, so it can earn a place. After 5 trades with a loss it stops. LIVE trades only the list">
                    PAPER tries new F&amp;O strategies: {draft.fnoPaperUnranked ? 'on' : 'off'}
                  </Chip>
                  <Chip on={draft.fnoClaudeOpinion} onClick={() => setDraft({ ...draft, fnoClaudeOpinion: !draft.fnoClaudeOpinion })}
                    title="Claude says what it thinks of every F&O setup that passed the rules. It is only written to the history: it never blocks, sizes or delays a trade">
                    Claude&apos;s opinion on F&amp;O: {draft.fnoClaudeOpinion ? 'recorded' : 'off'}
                  </Chip>
                </>
              )}
              <Chip on={draft.liveStrongOverride} onClick={() => setDraft({ ...draft, liveStrongOverride: !draft.liveStrongOverride })}
                title="On: a strong setup (quality ≥ min quality, none against, and either enough agreeing strategies or positive blended profitability) trades LIVE even outside the top N, and entries rank by combined trade score & profitability">
                LIVE strong setups: {draft.liveStrongOverride ? 'trade outside the top' : 'top only'}
              </Chip>
              <Chip on={draft.offWindowQuality} onClick={() => setDraft({ ...draft, offWindowQuality: !draft.offWindowQuality })}
                title="On (recommended): allows high-quality opening setups (09:20–09:29 IST) when quality ≥ min quality and peers agree. Off: blocks all entries outside 09:30–11:30 and 13:30–14:45">
                LIVE 09:20–09:29 opening: {draft.offWindowQuality ? 'quality setups' : 'blocked'}
              </Chip>
              <Chip on={draft.blockMiddayChop} onClick={() => setDraft({ ...draft, blockMiddayChop: !draft.blockMiddayChop })}
                title="Blocks LIVE cash intraday entries during 11:30–13:30 IST midday chop while aggressive PAPER tags MIDDAY_CHOP so midday chop does not distort LIVE strategy rankings">
                Block LIVE midday (11:30–13:30): {draft.blockMiddayChop ? 'on' : 'off'}
              </Chip>
              <Chip on={draft.slotFilter} onClick={() => setDraft({ ...draft, slotFilter: !draft.slotFilter })}
                title="Learned from closed trades: a half-hour whose LIVE-eligible trades lost (20+ trades, ≤ −0.15R each, PF < 0.8) pauses LIVE entries there. PAPER keeps trading it, so the half-hour reopens once it recovers">
                LIVE losing half-hours: {draft.slotFilter ? 'paused' : 'traded'}
              </Chip>
              <Chip on={draft.onePerSymbolDay} onClick={() => setDraft({ ...draft, onePerSymbolDay: !draft.onePerSymbolDay })}
                title="On: a stock is traded once a day, and a second time only as the next switch allows. Off: no limit on entries per stock. PAPER and LIVE alike under “PAPER = LIVE rules”">
                Limit entries per stock a day: {draft.onePerSymbolDay ? 'on' : 'off'}
              </Chip>
              {draft.onePerSymbolDay && (
                <Chip on={draft.secondEntryClaude} onClick={() => setDraft({ ...draft, secondEntryClaude: !draft.secondEntryClaude })}
                  title={`After the first trade on a stock has closed, a strong setup (quality ${draft.againstNiftyMinQuality ?? 75} or more, no strategy against it) that passes every rule may trade once more, only if Claude answers CONFIRM. Claude is told how the first trade ended. Never a third. PAPER needs no Claude when Claude is off for PAPER`}>
                  Second entry on a stock: {draft.secondEntryClaude ? 'on Claude CONFIRM' : 'blocked'}
                </Chip>
              )}
              <Chip on={draft.liveEvidenceSizing} onClick={() => setDraft({ ...draft, liveEvidenceSizing: !draft.liveEvidenceSizing })}
                title="LIVE cash size grows with the strategy's evidence: ¼ size under 10 ranked trades, ½ under 30, full from 30. Any profitable strategy still trades LIVE from its first trade">
                LIVE size by evidence: {draft.liveEvidenceSizing ? '¼ → ½ → full' : 'always full'}
              </Chip>
              <Chip on={draft.pauseLosingStrategies} onClick={() => setDraft({ ...draft, pauseLosingStrategies: !draft.pauseLosingStrategies })}
                title="A strategy whose own last 20+ recorded trades in this mode have negative expectancy after costs stops leading new entries">
                Pause losing strategies {draft.pauseLosingStrategies ? 'on' : 'off'}
              </Chip>
              <Chip on={draft.skipFailedStrategies} onClick={() => setDraft({ ...draft, skipFailedStrategies: !draft.skipFailedStrategies })}
                title="LIVE: a strategy whose parameters in use FAILED validation in the Strategy Lab does not lead entries (paper still trades it, for the ranking)">
                Skip failed strategies {draft.skipFailedStrategies ? 'on' : 'off'}
              </Chip>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--muted)' }}>Market filters:</span>
              <Chip on={draft.htfBias} onClick={() => setDraft({ ...draft, htfBias: !draft.htfBias })}
                title="Intraday entries only in the direction of the 15-minute trend: close vs VWAP, EMA20 vs EMA50, ADX ≥ 20">
                15-min trend filter {draft.htfBias ? 'on' : 'off'}
              </Chip>
              {draft.htfBias && (
                <Chip on={draft.htfBiasStrict} onClick={() => setDraft({ ...draft, htfBiasStrict: !draft.htfBiasStrict })}
                  title="Strict: VWAP side, EMA20/50 and ADX must all agree. Off: price on the trade's side of 15-min VWAP and no full 15-min trend against it">
                  {draft.htfBiasStrict ? 'Strict: full alignment' : 'VWAP side, no trend against'}
                </Chip>
              )}
              <Chip on={draft.marketFilter} onClick={() => setDraft({ ...draft, marketFilter: !draft.marketFilter })}
                title="Trend entries only with the NIFTY: buy when its EMA20 is above EMA50; short on the mirror">
                With the NIFTY {draft.marketFilter ? 'on' : 'off'}
              </Chip>
              <Chip on={draft.marketStrongExempt} onClick={() => setDraft({ ...draft, marketStrongExempt: !draft.marketStrongExempt })}
                title={`A strong setup (quality ≥ ${draft.marketExemptMinQuality}, ${draft.marketExemptMinAgreeing}+ agreeing, none against) is never blocked by the NIFTY direction alone; it trades at ×${draft.marketExemptSize} size and every other LIVE rule still applies`}>
                Strong entries vs NIFTY: {draft.marketStrongExempt ? `allowed ×${draft.marketExemptSize}` : 'blocked'}
              </Chip>
              <Chip on={draft.marketAboveOpen} onClick={() => setDraft({ ...draft, marketAboveOpen: !draft.marketAboveOpen })}
                title="Also require the NIFTY above today's open for longs (below for shorts). On by default: over 20 months it did better in 3 of 4 periods, though it blocks more entries as 'no clear direction'">
                NIFTY above open {draft.marketAboveOpen ? 'on' : 'off'}
              </Chip>
              <Chip on={draft.marketTrend !== '15M'} onClick={() => setDraft({ ...draft, marketTrend: draft.marketTrend === '15M' ? '5M' : '15M' })}
                title="Which chart gives the NIFTY's direction. 5-min sees a turn the same day; 15-min still carries yesterday. Over 58 sessions the top strategies made +0.26R a trade with 5-min, +0.11R with 15-min">
                NIFTY direction: {draft.marketTrend === '15M' ? '15-min (slow)' : '5-min (fast)'}
              </Chip>
              <Chip on={draft.relativeStrength} onClick={() => setDraft({ ...draft, relativeStrength: !draft.relativeStrength })}
                title="Buy only stocks beating the NIFTY today by the required margin; short only those lagging it">
                Relative strength {draft.relativeStrength ? 'on' : 'off'}
              </Chip>
              <Chip on={draft.dailyTrendFilter ?? true} onClick={() => setDraft({ ...draft, dailyTrendFilter: !(draft.dailyTrendFilter ?? true) })}
                title="Stock-specific daily trend alignment (prior daily close vs EMA20 vs EMA50): blocks LIVE intraday entries directly fighting the stock's established daily trend, independent of NIFTY">
                Daily trend (EMA20/50) {(draft.dailyTrendFilter ?? true) ? 'on' : 'off'}
              </Chip>
              <Chip on={draft.narrowMorningFilter ?? false} onClick={() => setDraft({ ...draft, narrowMorningFilter: !(draft.narrowMorningFilter ?? false) })}
                title="After 10:15, skip LIVE intraday entries when the first hour's range was under 0.6× the stock's daily ATR (replay: -0.19R vs +0.01R). PAPER always takes them and tags NARROW_MORNING for the filter study">
                Quiet first hour {(draft.narrowMorningFilter ?? false) ? 'on' : 'off'}
              </Chip>
              <Chip on={draft.chopFilter ?? false} onClick={() => setDraft({ ...draft, chopFilter: !(draft.chopFilter ?? false) })}
                title="Skip LIVE intraday entries during two-sided chop (4+ VWAP crosses in 12 bars or both 15m ORH and ORL broken today). PAPER always takes them and tags TWO_SIDED_CHOP for the filter study">
                Two-sided chop {(draft.chopFilter ?? false) ? 'on' : 'off'}
              </Chip>
              <Chip on={draft.sectorBreadthFilter ?? false} onClick={() => setDraft({ ...draft, sectorBreadthFilter: !(draft.sectorBreadthFilter ?? false) })}
                title="Skip LIVE intraday trend entries when <35% of liquid NSE sector peers move in the trade direction. PAPER always takes them and tags SECTOR_AGAINST for the filter study">
                Sector breadth {(draft.sectorBreadthFilter ?? false) ? 'on' : 'off'}
              </Chip>
              <Chip on={draft.sellBreadthFilter ?? true} onClick={() => setDraft({ ...draft, sellBreadthFilter: !(draft.sellBreadthFilter ?? true) })}
                title={`No equity intraday trend sell while more than ${draft.sellBreadthMaxPct ?? 50}% of the scanned stocks are above their average price of the day (VWAP), PAPER and LIVE alike. One-year test: such sells lost 0.33R a trade, other sells 0.10R. Buys, reversal strategies and F&O are not affected`}>
                No sells while most stocks rise {(draft.sellBreadthFilter ?? true) ? 'on' : 'off'}
              </Chip>
              <Chip on={draft.buyBreadthFilter} onClick={() => setDraft({ ...draft, buyBreadthFilter: !draft.buyBreadthFilter })}
                title={`No equity intraday trend buy while less than ${draft.buyBreadthMinPct}% of the scanned stocks are above their average price of the day (VWAP), PAPER and LIVE alike. Three-year test: such buys lost 0.28R a trade, other entries 0.15R. Reversal strategies and F&O are not affected`}>
                No buys while most stocks fall {draft.buyBreadthFilter ? 'on' : 'off'}
              </Chip>
              <Chip on={draft.lateEntryFilter} onClick={() => setDraft({ ...draft, lateEntryFilter: !draft.lateEntryFilter })}
                title={`No intraday trend entry after the move, in shares and in options on shares: the stock already ran ${draft.maxRunAtr} ATR that way in the last 30 minutes, or the day's range is already ${draft.maxDayRangeAtr}× a usual day. PAPER and LIVE alike. Three-year test: such entries lost 0.32R a trade in shares, others 0.17R; in options 0.12R against 0.02R. Reversal strategies and indexes are not affected`}>
                No entry after the move {draft.lateEntryFilter ? 'on' : 'off'}
              </Chip>
            </div>
          </>
        )}

        {rulesTab === 'PAPER' && (
          <>
            <Note>Paper builds the strategy ranking, so it trades far more freely than LIVE: no session caps, no losing-streak or daily-loss stop.</Note>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
              {numberFields([
                ['paperMaxEntriesPerDay', 'PAPER: max entries per day', 1, 1000, 1, '1000 = no practical limit; PAPER takes every entry LIVE\'s rules allow'],
                ['paperMaxOpenPositions', 'PAPER: max open positions', 1, 1000, 1, '1000 = no practical limit'],
                ['paperCapital', 'PAPER: capital (₹)', 10000, 10000000, 10000, 'virtual capital used for PAPER sizing; no ₹10k spend or deployed cap in paper'],
              ] as const)}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--muted)' }}>Paper &amp; Shadow:</span>
              <Chip on={draft.paperMirrorLive ?? true} onClick={() => setDraft({ ...draft, paperMirrorLive: !(draft.paperMirrorLive ?? true) })}
                title="On: PAPER trades by LIVE's rules — every LIVE filter, the LIVE strategy list (top N, or Claude CONFIRM for others), LIVE targets and entry sessions — but with its own virtual capital and no entry or position limits. Claude checks PAPER only when “Verify entries” includes PAPER; without it PAPER takes trades Claude would refuse in LIVE. Off: aggressive PAPER (all strategies, filters only tagged)">
                PAPER = LIVE rules {(draft.paperMirrorLive ?? true) ? 'on' : 'off'}
              </Chip>
              <Chip on={draft.claudeConfirmUnranked ?? true} onClick={() => setDraft({ ...draft, claudeConfirmUnranked: !(draft.claudeConfirmUnranked ?? true) })}
                title="The LIVE top N strategies trade first. A strategy outside it may still trade an equity entry when Claude answers CONFIRM (in LIVE also when Claude is off). PAPER needs no Claude when Claude is off for PAPER">
                Outside top {draft.liveTopStrategies}: Claude CONFIRM {(draft.claudeConfirmUnranked ?? true) ? 'on' : 'off'}
              </Chip>
              <Chip on={draft.claudeDoubleCheck} onClick={() => setDraft({ ...draft, claudeDoubleCheck: !draft.claudeDoubleCheck })}
                title={`When Claude confirms an equity entry whose strategy is outside the top ${draft.liveTopStrategies}, or that comes before 09:25, it is asked a second time with more price bars, the strategy's rank, its record and its one-year test. Only two CONFIRMs trade`}>
                Claude checks these twice {draft.claudeDoubleCheck ? 'on' : 'off'}
              </Chip>
              <Chip on={draft.earlyStrongEntries} onClick={() => setDraft({ ...draft, earlyStrongEntries: !draft.earlyStrongEntries })}
                title={`Normal entries start at 09:25. On: from 09:20, when the first 5-minute candle has closed, a strong setup (quality ${draft.againstNiftyMinQuality ?? 75} or more, no strategy against it) in the NIFTY's direction may trade, only on Claude CONFIRM. PAPER needs no Claude when Claude is off for PAPER. One-year test: such entries made no profit and no loss (5 trades)`}>
                Strong entries from 09:20: {draft.earlyStrongEntries ? 'on Claude CONFIRM' : 'blocked'}
              </Chip>
              <Chip on={draft.flatNiftyClaude ?? false} onClick={() => setDraft({ ...draft, flatNiftyClaude: !(draft.flatNiftyClaude ?? false) })}
                title={`When the NIFTY has no clear direction, a strong equity setup (quality ${draft.againstNiftyMinQuality ?? 75} or more, no strategy against it) that passes every other rule trades only if Claude answers CONFIRM. PAPER needs no Claude when Claude is off for PAPER. Off: a flat NIFTY blocks all trend entries`}>
                Strong in a flat NIFTY: {(draft.flatNiftyClaude ?? false) ? 'trade on Claude CONFIRM' : 'blocked'}
              </Chip>
              <Chip on={draft.againstNiftyClaude ?? false} onClick={() => setDraft({ ...draft, againstNiftyClaude: !(draft.againstNiftyClaude ?? false) })}
                title={`A strong equity setup against the NIFTY direction (quality ${draft.againstNiftyMinQuality ?? 75} or more, no strategy against it) that passes every other rule trades only if Claude answers CONFIRM. PAPER needs no Claude when Claude is off for PAPER. Off: always blocked`}>
                Strong vs NIFTY: {(draft.againstNiftyClaude ?? false) ? 'trade on Claude CONFIRM' : 'blocked'}
              </Chip>
              <Chip on={draft.claudeReplan ?? true} onClick={() => setDraft({ ...draft, claudeReplan: !(draft.claudeReplan ?? true) })}
                title="When only the price levels block an equity setup (R:R, stop too close, entered too late), or Claude refused it, Claude may plan a pullback entry with its own stop and target, and the order waits there. The plan trades only if it passes every rule again, at most 2 LIVE orders a day. PAPER only when Claude is on for PAPER">
                Claude re-plans levels {(draft.claudeReplan ?? true) ? 'on' : 'off'}
              </Chip>
              <Chip on={draft.claudeReviewBlocked ?? true} onClick={() => setDraft({ ...draft, claudeReviewBlocked: !(draft.claudeReviewBlocked ?? true) })}
                title="Claude also gives its opinion on good equity setups that only a market rule blocks (NIFTY direction, 15-min or daily trend, R:R just under the minimum). Never traded: the verdict is recorded and checked later against what the stock did">
                Claude reviews blocked setups {(draft.claudeReviewBlocked ?? true) ? 'on' : 'off'}
              </Chip>
              <Chip on={draft.liveTopFill} onClick={() => setDraft({ ...draft, liveTopFill: !draft.liveTopFill })}
                title="Swing and F&amp;O. On: the top list always holds the best strategies by ranking score (profitable ones first, then the next best with trades). Off: only net-profitable strategies make the list. The intraday list is always filled from the backtest ranking while Claude checks LIVE">
                Fill top {draft.liveTopStrategies} by performance {draft.liveTopFill ? 'on' : 'off'}
              </Chip>
              <Chip on={draft.paperAggressive} onClick={() => setDraft({ ...draft, paperAggressive: !draft.paperAggressive })}
                title="PAPER skips the market-context filters (NIFTY direction, relative strength, 15-min trend, VWAP stretch, price range) so every strategy trades as often as it signals; quality, R:R, stop, chase and staleness gates still apply. Each paper trade records the filters it skipped, for the filter study">
                Aggressive PAPER {draft.paperAggressive ? 'on' : 'off'}
              </Chip>
              <Chip on={PAPER_LIVE_RULES.every((f) => draft.paperRespectFilters.includes(f))}
                onClick={() => setDraft({
                  ...draft,
                  paperRespectFilters: PAPER_LIVE_RULES.every((f) => draft.paperRespectFilters.includes(f)) ? [] : [...PAPER_LIVE_RULES],
                })}
                title="On: aggressive PAPER obeys every filter LIVE has switched on (15-min trend, NIFTY, relative strength, VWAP stretch, price range, entry location, min stop, AI reject), so PAPER results forecast LIVE. PAPER still trades every strategy, not just LIVE's top N. Off: PAPER only tags those filters for the filter study">
                PAPER follows LIVE rules {PAPER_LIVE_RULES.every((f) => draft.paperRespectFilters.includes(f)) ? 'on' : 'off'}
              </Chip>
              <Chip on={draft.paperShadowWhenLive} onClick={() => setDraft({ ...draft, paperShadowWhenLive: !draft.paperShadowWhenLive })}
                title="When this engine is LIVE with real money, simultaneously run a parallel PAPER pass across all 36 strategies so strategy rankings keep learning without risking capital">
                Shadow PAPER while LIVE {draft.paperShadowWhenLive ? 'on' : 'off'}
              </Chip>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--muted)' }}>AI Review Policy:</span>
              <Chip on={draft.aiReview} onClick={() => setDraft({ ...draft, aiReview: !draft.aiReview })}
                title="Run AI consensus review before entries (always uses full remote LLMs + local models when LIVE)">
                AI Review {draft.aiReview ? 'on' : 'off'}
              </Chip>
              {draft.paperMirrorLive ? (
                <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                  PAPER uses the same AI checks as LIVE: all models are asked and their answer counts, because “PAPER = LIVE rules” is on.
                </span>
              ) : (
                <>
                  <Chip on={draft.aiEnforcePaper} onClick={() => setDraft({ ...draft, aiEnforcePaper: !draft.aiEnforcePaper })}
                    title="Off: PAPER records AI verdicts without blocking trades so you can measure AI accuracy. On: AI REJECT/CAUTION blocks or shrinks PAPER trades too">
                    Enforce AI in PAPER {draft.aiEnforcePaper ? 'on' : 'off'}
                  </Chip>
                  <Chip on={draft.aiLlmInPaper} onClick={() => setDraft({ ...draft, aiLlmInPaper: !draft.aiLlmInPaper })}
                    title="Off: PAPER uses the 3 zero-cost local models only. On: also asks Gemini and Groq in PAPER">
                    Remote LLMs in PAPER {draft.aiLlmInPaper ? 'on' : 'off'}
                  </Chip>
                </>
              )}
            </div>

          </>
        )}

        {rulesTab === 'COMMON' && (
          <>
            <Note>Applies to both LIVE and PAPER.</Note>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
              {numberFields([
                ['minQuality', 'Min setup quality', 40, 100, 1, '0–100 ensemble score'],
                ['minRewardRisk', 'Min reward : risk', 1, 10, 0.1, 'strategy levels, at the live price'],
                ['minNetRewardRisk', 'Min R:R after charges', 0.5, 10, 0.05, 'brokerage, STT, fees, GST, stamp'],
                ['minStopPct', 'Min intraday stop (%)', 0, 5, 0.05, 'tighter stops lose the edge to charges; 0 = off'],
                ['minStopDailyAtr', 'Min intraday stop (× daily ATR)', 0, 2, 0.05, "tighter stops sit inside the day's noise; 0 = off"],
                ['maxCostPctOfRisk', 'Max fee % of 1R risk', 0, 100, 5, 'reject if charges exceed this % of initial stop risk; 0 = off'],
                ['targetR', 'Trend target (× risk)', 0, 6, 0.25, "winners must carry charges; 0 = strategy's own"],
                ['maxTargetDailyAtr', 'Max daily ADR target (× ATR)', 0, 5, 0.25, 'caps intraday target within prior 14d Daily ATR from open'],
                ['minRoomDailyAtr', 'Min day range left (× ATR)', 0, 2, 0.25, "skip if the day's normal move is already spent; 0 = off"],
                ['maxEntryChaseAtr', 'Max entry chase (× ATR)', 0, 5, 0.1, 'reject LTP drift past signal bar close / breakout trigger'],
                ['confirmSeconds', 'Hold before entry (s)', 2, 300, 1, 'setup must stay unchanged'],
                ['maxSetupAgeMin', 'Max setup age (min)', 0, 120, 1, 'older signals are stale — not taken when a slot frees; 0 = off'],
                ['reentryCooldownMin', 'Re-entry cooldown (min)', 0, 120, 1, 'after a position in the symbol closes'],
                ['maxLeverage', 'Max intraday leverage (×)', 1, 5, 0.5, 'open MIS exposure ÷ capital; risk stays a % of capital'],
                ...(!isFno ? ([
                  ['equalShares', 'Split money into equal shares', 0, 10, 1, 'one intraday stock uses at most one share of capital × leverage, or less if the risk per trade allows less; 0 = no split'],
                  ['giveUpWaitingMin', 'Waiting order gives up its money (min)', 0, 120, 5, 'LIVE: when a new confirmed trade finds no money, an order unfilled this long is cancelled for it; 0 = off'],
                  ['autoUniverseSize', 'Auto-picked stocks', 1, 500, 1, "today's movers added to the watchlist (a wide list is analysed in turns, each stock every few seconds)"],
                  ['autoUniverseMinTurnoverCr', 'Pick min turnover (₹ Cr)', 1, 5000, 1, 'day turnover of an auto-picked stock'],
                  ['maxSpreadPct', 'Pick max spread (%)', 0, 2, 0.05, 'bid-ask spread of an auto-picked stock; 0 = off'],
                ] as const) : []),
                ['stallBars', 'No-follow-through bars', 1, 24, 1, "strategy-timeframe bars before a trade that hasn't moved is cut"],
                ['stallMinR', 'No-follow-through min move (R)', 0, 1.5, 0.05, 'favourable move a trade needs by then to be kept'],
                ['retestAtr', 'Retest depth (× ATR)', 0.05, 2, 0.05, 'how far back toward the breakout the resting entry sits'],
                ['retestBars', 'Retest wait (bars)', 1, 12, 1, 'strategy-timeframe bars before an unfilled retest order is cancelled'],
                ['retestMaxMin', 'Retest wait, at most (min)', 0, 120, 5, 'longest wait whatever the timeframe; late fills lose; 0 = bars only'],
              ] as const)}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--muted)' }}>Exits & stops:</span>
              <Chip on={draft.stopClusterGuard} onClick={() => setDraft({ ...draft, stopClusterGuard: !draft.stopClusterGuard })}
                title="Move a stop that sits on a stop cluster (previous-day high/low, opening range, equal highs/lows, round number) just beyond the sweep zone, when that is a small move">
                Stop-hunt guard {draft.stopClusterGuard ? 'on' : 'off'}
              </Chip>
              <Chip on={draft.stagedTrail} onClick={() => setDraft({ ...draft, stagedTrail: !draft.stagedTrail })}
                title="At +1R locks +0.4R (covering charges); at +1.4R locks +0.75R and trails 0.85 ATR behind the best price">
                Staged profit trail {draft.stagedTrail ? 'on' : 'off'}
              </Chip>
              <Chip on={draft.stallExit} onClick={() => setDraft({ ...draft, stallExit: !draft.stallExit })}
                title="Close an intraday trade that is flat or losing after the set bars without the set favourable move. Backtest Aug–Nov 2026: stop-outs 32% → 18% of trades, expectancy unchanged">
                No-follow-through exit {draft.stallExit ? 'on' : 'off'}
              </Chip>
              <Chip on={draft.trailStop} onClick={() => setDraft({ ...draft, trailStop: !draft.trailStop })}
                title="Legacy exchange-side trailing GTT from bar 0. Prefer Staged profit trail for intraday.">
                Exchange GTT trail {draft.trailStop ? 'on' : 'off'}
              </Chip>
              <Note>Each entry is re-checked at its real size: R:R after round-trip charges must clear the floor above.</Note>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--muted)' }}>Entry timing:</span>
              <Chip on={draft.closedBarEntries} onClick={() => setDraft({ ...draft, closedBarEntries: !draft.closedBarEntries })}
                title="Intraday setups are read off closed 5-minute bars only, never the bar still forming">
                Closed-bar entries {draft.closedBarEntries ? 'on' : 'off'}
              </Chip>
              <Chip on={draft.retestEntry} onClick={() => setDraft({ ...draft, retestEntry: !draft.retestEntry })}
                title="Instead of buying at market when a breakout bar closes, rest the entry a little back toward the breakout and fill only if price returns within the set bars">
                Retest entry {draft.retestEntry ? 'on' : 'off'}
              </Chip>
              <Chip on={draft.recheckWaiting} onClick={() => setDraft({ ...draft, recheckWaiting: !draft.recheckWaiting })}
                title="A waiting breakout order is checked again at every closed 5-minute candle; if its strategy no longer sees the setup or a rule now refuses it, the order is cancelled before it fills">
                Check waiting orders each candle {draft.recheckWaiting ? 'on' : 'off'}
              </Chip>
              <Note>LIVE entries 09:30–11:30 and 13:30–14:45 IST (PAPER all session). Pending entries cancel at 15:00; intraday positions square off at 15:05.</Note>
            </div>
              {!isFno && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                  <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--muted)' }}>Stock selection:</span>
                  <Chip on={draft.autoUniverse} onClick={() => setDraft({ ...draft, autoUniverse: !draft.autoUniverse })}
                    title="Every 5 minutes from 09:20, pick the day's most liquid stocks that are up and holding their gains, and analyse them with the watchlist">
                    Auto-pick today&apos;s movers {draft.autoUniverse ? 'on' : 'off'}
                  </Chip>
                </div>
              )}

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--muted)' }}>Segments:</span>
                {!isFno ? (
                  <>
                    <Pill color={a.segments.intraday ? 'var(--ok)' : 'var(--muted)'}>Intraday {a.segments.intraday ? 'on' : 'off'}</Pill>
                    <Pill color={a.segments.swing ? 'var(--ok)' : 'var(--muted)'}>Swing {a.segments.swing ? 'on' : 'off'}</Pill>
                    <Note>Intraday / Swing follow the Equity Scope &amp; Mode strip above.</Note>
                  </>
                ) : (
                  <>
                    <Pill color={live.fno?.deskEnabled ? 'var(--ok)' : 'var(--muted)'}>F&amp;O {live.fno?.instrument ?? 'OPTIONS'} {live.fno?.deskEnabled ? 'on' : 'off'}</Pill>
                    <Note>F&amp;O underlyings, OPTIONS/FUTURES mode &amp; option-chain filters are configured in the F&amp;O Settings panel above.</Note>
                  </>
                )}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--muted)' }}>
                  Strategies allowed to lead an entry {draft.strategies.length === 0 ? '— all' : `— ${draft.strategies.length} selected`}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  <Chip on={draft.strategies.length === 0} onClick={() => setDraft({ ...draft, strategies: [] })}>All strategies</Chip>
                  {live.strategies.map((st) => (
                    <Chip key={st.id} on={draft.strategies.includes(st.id)} onClick={() => toggleStrategy(st.id)}
                      title={`${st.style}${st.approved ? ' · has an APPROVED version (eligible in LIVE)' : ' · no APPROVED version — paper only'}${st.verdict ? ` · validation ${st.verdict.status}${st.verdict.oosExpectancyR !== null ? ` (${st.verdict.oosExpectancyR.toFixed(2)}R out-of-sample)` : ''}` : ' · not validated'}`}>
                      {st.name} <span style={{ opacity: 0.7 }}>· {st.style === 'SWING' ? 'D' : st.timeframe ?? '5m'}</span>{st.approved ? ' ✓' : ''}
                      {st.verdict?.status === 'REJECTED' && <span style={{ color: 'var(--danger)' }}> ✗</span>}
                    </Chip>
                  ))}
                </div>
                <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--muted)' }}>
                  Switched off, never lead an entry in PAPER or LIVE {draft.offStrategies.length === 0 ? '— none' : `— ${draft.offStrategies.length}`}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {live.strategies.map((st) => {
                    const off = draft.offStrategies;
                    return (
                      <Chip key={st.id} on={off.includes(st.id)} onClick={() => setDraft({ ...draft, offStrategies: off.includes(st.id) ? off.filter((x) => x !== st.id) : [...off, st.id] })}
                        title="Selected = switched off: it starts no trade, not even when Claude confirms it">
                        {st.name}
                      </Chip>
                    );
                  })}
                </div>
                <Note>Every strategy still votes on every stock — these lists only limit which one may <em>lead</em> an entry. ✓ = human-approved, required for LIVE. ✗ = failed validation, skipped while “Skip failed strategies” is on.</Note>
              </div>
          </>
        )}
      </Panel>

      <Panel
        title="Live setups"
        subtitle={`Analyzing ${live.analyzed} ${isFno ? 'F&O underlyings' : 'stocks'} across all strategies · showing ${shown.length} of ${live.setups.length} active-segment setups ranked by priority & quality.`}
        right={live.setups.length > 30 ? <Chip on={showAll} onClick={() => setShowAll(!showAll)}>{showAll ? 'Top 30' : `All ${live.setups.length}`}</Chip> : undefined}
      >
        {live.setups.length === 0 ? (
          <Note>No strategy currently sees a setup on the watched instruments. Intraday strategies fire 09:20–14:45 IST on today&apos;s bars; entries are placed 09:30–11:30 and 13:30–14:45.</Note>
        ) : narrow ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {shown.map((s) => (
              <div key={`${s.instrumentKey}|${s.style}`} style={{ border: '1px solid var(--line)', borderLeft: `3px solid ${s.eligible ? 'var(--ok)' : 'var(--line)'}`, borderRadius: 8, padding: '7px 10px', fontSize: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <span><strong>{s.symbol}</strong> <span style={{ color: sideColor(s.side), fontWeight: 700 }}>{s.side}</span> <span style={{ color: 'var(--muted)' }}>{s.style === 'SWING' ? 'Swing' : 'Intraday'}</span></span>
                  <span style={{ fontWeight: 700, color: qualityColor(s.quality) }}>Q{s.quality} · R:R {num(s.rewardRisk)}</span>
                </div>
                <div style={{ fontFamily: 'ui-monospace, monospace', fontSize: 11, color: 'var(--muted)' }}>
                  {rupees(s.entry)} · SL {rupees(s.stopLoss)} · T {rupees(s.target)} · {s.primaryStrategyId}
                </div>
                <div style={{ fontSize: 11, color: s.eligible ? 'var(--ok)' : 'var(--warn)' }}>
                  {s.eligible ? `✓ eligible · ${ROUTE_LABEL[s.route ?? ''] ?? ''}` : s.blockers.join(' · ')}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 760 }}>
              <thead><tr style={{ borderBottom: '1px solid var(--line)' }}>
                {['Stock', 'Setup', 'Quality', 'Entry / SL / Target', 'R:R', 'Lead strategy', 'Status'].map((h) => <th key={h} style={th}>{h}</th>)}
              </tr></thead>
              <tbody>
                {shown.map((s) => (
                  <tr key={`${s.instrumentKey}|${s.style}`} style={{ borderBottom: '1px solid var(--line)', background: s.eligible ? 'var(--ok-subtle, transparent)' : undefined }}>
                    <td style={{ ...td, fontWeight: 700 }}>{s.symbol}</td>
                    <td style={td}>
                      <span style={{ color: sideColor(s.side), fontWeight: 700 }}>{s.side}</span>{' '}
                      <span style={{ color: 'var(--muted)' }}>{s.style === 'SWING' ? 'Swing' : 'Intraday'}</span>
                      <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>held {s.stableSeconds}s{s.partialBar ? ' · forming bar' : ''}</div>
                    </td>
                    <td style={{ ...td, fontWeight: 700, color: qualityColor(s.quality) }}>{s.quality}</td>
                    <td style={{ ...td, fontFamily: 'ui-monospace, monospace', whiteSpace: 'nowrap' }}>
                      {rupees(s.entry)}<div style={{ fontSize: 10.5, color: 'var(--muted)' }}>{rupees(s.stopLoss)} / {rupees(s.target)}</div>
                    </td>
                    <td style={{ ...td, fontFamily: 'ui-monospace, monospace' }}>{num(s.rewardRisk)}</td>
                    <td style={td}>
                      {s.primaryStrategyId}
                      {(s.agreeing.length > 0 || s.conflicting.length > 0) && (
                        <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>+{s.agreeing.length} agree · {s.conflicting.length} oppose</div>
                      )}
                    </td>
                    <td style={td}>
                      {s.eligible
                        ? <Pill color="var(--ok)">✓ {ROUTE_LABEL[s.route ?? ''] ?? 'eligible'}</Pill>
                        : (
                          <ul style={{ margin: 0, paddingLeft: 14, fontSize: 11, color: 'var(--warn)', lineHeight: 1.4 }}>
                            {s.blockers.map((b) => <li key={b}>{b}</li>)}
                          </ul>
                        )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16 }}>
        {(() => {
          const isLiveLog = (l: LiveAnalysisResponse['autoLog'][number]) =>
            l.broker === 'UPSTOX' || (!l.broker && !l.detail.includes('[SHADOW PAPER]') && live.mode === 'LIVE');
          const liveLogs = live.autoLog.filter(isLiveLog);
          const paperLogs = live.autoLog.filter((l) => !isLiveLog(l));
          const visibleLog = logFilter === 'LIVE' ? liveLogs : logFilter === 'PAPER' ? paperLogs : live.autoLog;
          const filterBtn = (active: boolean, kind: 'LIVE' | 'PAPER' | 'ALL'): React.CSSProperties => ({
            fontSize: 10.5,
            fontWeight: 700,
            padding: '2px 8px',
            borderRadius: 999,
            cursor: 'pointer',
            border: `1px solid ${active ? (kind === 'LIVE' ? 'var(--danger)' : kind === 'PAPER' ? 'var(--accent)' : 'var(--fg)') : 'var(--line)'}`,
            background: !active ? 'transparent' : kind === 'LIVE' ? 'var(--danger)' : kind === 'PAPER' ? 'var(--accent)' : 'var(--panel-subtle)',
            color: active && kind !== 'ALL' ? '#ffffff' : active ? 'var(--fg)' : 'var(--muted)',
          });
          return (
            <Panel
              collapsible
              collapseKey={`${engine}:decision-log`}
              title={`${engineLabel} Decision Log`}
              subtitle={`Filter ${engineLabel} autonomous decisions cleanly by LIVE (Real ₹) vs PAPER — latest first.`}
              right={
                <div style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}>
                  <button type="button" onClick={() => setLogFilter('LIVE')} style={filterBtn(logFilter === 'LIVE', 'LIVE')}>
                    LIVE ({liveLogs.length})
                  </button>
                  <button type="button" onClick={() => setLogFilter('PAPER')} style={filterBtn(logFilter === 'PAPER', 'PAPER')}>
                    PAPER ({paperLogs.length})
                  </button>
                  <button type="button" onClick={() => setLogFilter('ALL')} style={filterBtn(logFilter === 'ALL', 'ALL')}>
                    All ({live.autoLog.length})
                  </button>
                </div>
              }
            >
              {visibleLog.length === 0 ? <Note>No {logFilter === 'ALL' ? '' : `${logFilter} `}autonomous decisions yet this session.</Note> : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 360, overflowY: 'auto' }}>
                  {visibleLog.map((l, idx) => {
                    const liveEntry = isLiveLog(l);
                    return (
                      <div key={`${l.at}-${l.symbol}-${l.style}-${idx}`} style={{ borderLeft: `3px solid ${liveEntry ? 'var(--danger)' : 'var(--accent)'}`, paddingLeft: 10 }}>
                        <div style={{ fontSize: 12, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                          <span
                            style={{
                              fontSize: 9.5,
                              fontWeight: 800,
                              padding: '1px 5px',
                              borderRadius: 4,
                              background: liveEntry ? 'var(--danger)' : 'var(--accent-subtle)',
                              color: liveEntry ? '#ffffff' : 'var(--accent-fg)',
                              border: liveEntry ? '1px solid var(--danger)' : '1px solid var(--accent)',
                            }}
                          >
                            {liveEntry ? 'LIVE' : 'PAPER'}
                          </span>
                          <strong>{l.symbol}</strong>
                          <span style={{ color: sideColor(l.side), fontWeight: 700 }}>{l.side}</span>
                          <span style={{ color: 'var(--muted)' }}>{l.style} · {ROUTE_LABEL[l.route] ?? l.route} · Q{l.quality} · {l.strategyId}</span>
                          <span style={{ marginLeft: 'auto', color: 'var(--muted)', fontSize: 10.5 }}>{new Date(l.at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })}</span>
                        </div>
                        <div style={{ fontSize: 11.5, color: OUTCOME_COLOR[l.outcome], fontWeight: 600 }}>{l.outcome.replace('_', ' ')}</div>
                        <div style={{ fontSize: 11, color: 'var(--muted)' }}>{l.detail}</div>
                      </div>
                    );
                  })}
                </div>
              )}
            </Panel>
          );
        })()}

        <Panel
          collapsible
          collapseKey={`${engine}:refused`}
          title={`${engineLabel} Refused entries — what happened`}
          subtitle="Entries that passed every rule and were then refused (Claude, AI, R:R at the live price, sizing), graded on real 5-min bars to their stop, target or 15:05. Below 0R = the refusals saved money."
        >
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {(live.refusedStudy ?? []).filter((r) => r.refused > 0).map((r) => (
              <Pill key={r.reason} color={r.wouldHaveR === null ? 'var(--muted)' : r.wouldHaveR < 0 ? 'var(--ok)' : 'var(--danger)'}>
                {({ CLAUDE: 'Claude', AI: 'AI consensus', RR: 'R:R at live price', OTHER: 'Other', REVIEW_CONFIRM: 'Rule-blocked, Claude would CONFIRM', REVIEW_OTHER: 'Rule-blocked, Claude agreed to skip' } as const)[r.reason]}: {r.refused} {r.reason.startsWith('REVIEW') ? 'reviewed' : 'refused'}
                {r.wouldHaveR !== null ? ` · would have made ${r.wouldHaveR >= 0 ? '+' : ''}${r.wouldHaveR.toFixed(2)}R avg · ${r.winners}/${r.graded} winners` : ' · grading…'}
              </Pill>
            ))}
            {(live.refusedStudy ?? []).every((r) => r.refused === 0) && <Note>No refused entries recorded yet (recording started 22 Dec 2026).</Note>}
          </div>
          {(live.refusedToday ?? []).length > 0 && (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5 }}>
                <thead>
                  <tr style={{ color: 'var(--muted)', textAlign: 'left' }}>
                    {['Time', 'Stock', 'Strategy', 'Entry / SL / TG', 'Refused by', 'Would have'].map((h) => <th key={h} style={{ padding: '4px 6px', fontWeight: 600 }}>{h}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {[...(live.refusedToday ?? [])].reverse().map((r) => (
                    <tr key={`${r.at}-${r.symbol}`} style={{ borderTop: '1px solid var(--line)' }}>
                      <td style={{ padding: '4px 6px', whiteSpace: 'nowrap' }}>{new Date(r.at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false })}</td>
                      <td style={{ padding: '4px 6px', whiteSpace: 'nowrap' }}><strong style={{ color: sideColor(r.side) }}>{r.side}</strong> {r.symbol}</td>
                      <td style={{ padding: '4px 6px' }}>{r.strategyId}</td>
                      <td style={{ padding: '4px 6px', fontFamily: 'monospace', whiteSpace: 'nowrap' }}>{num(r.entry)} / {num(r.stop)} / {num(r.target)}</td>
                      <td style={{ padding: '4px 6px', color: 'var(--muted)', maxWidth: 320 }} title={r.detail}>{r.detail.slice(0, 90)}</td>
                      <td style={{ padding: '4px 6px', fontWeight: 700, whiteSpace: 'nowrap', color: r.outcomeR === null ? 'var(--muted)' : r.outcomeR > 0 ? 'var(--danger)' : 'var(--ok)' }}>
                        {r.outcomeR === null ? 'open' : `${r.outcomeR >= 0 ? '+' : ''}${r.outcomeR.toFixed(2)}R ${r.outcome}`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>

        {!isFno ? (
          <Panel
            collapsible
            collapseKey="equity:watchlist"
            title="Live watchlist"
            subtitle={`Every stock here is streamed, analysed each cycle and eligible for "All watched" scope. ${watch ? `${watch.default.length} default + ${watch.added.length}/${watch.max} added.` : ''}`}
          >
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                value={addSymbol} onChange={(e) => setAddSymbol(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void addToWatch(); }}
                placeholder="NSE symbols, e.g. TATASTEEL, BEL" style={{ ...inputStyle, flex: 1 }}
              />
              <button type="button" onClick={() => void addToWatch()} style={buttonStyle}>Watch</button>
            </div>
            <Note>Tip: add stocks straight from the Market Scanner with its “Watch live” button.</Note>
            {watch && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {watch.default.map((s) => <Pill key={s} color="var(--muted)">{s}</Pill>)}
                {watch.added.map((w) => (
                  <span key={w.instrumentKey} title={`${w.name} · ${w.bars} bars today`}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 700, padding: '2px 4px 2px 8px', borderRadius: 999, border: '1px solid var(--accent)', color: 'var(--accent-fg)', background: 'var(--accent-subtle)' }}>
                    {w.symbol}
                    <button type="button" aria-label={`Stop watching ${w.symbol}`} onClick={() => void removeFromWatch(w.symbol)}
                      style={{ border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: 12, padding: '0 4px' }}>×</button>
                  </span>
                ))}
              </div>
            )}
            {watch?.autoUniverse && (
              watch.autoUniverse.enabled ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <Note kind={watch.autoUniverse.error ? 'warn' : 'muted'}>
                    Auto-picked from {watch.autoUniverse.scanned || 'the whole'} NSE stocks
                    {watch.autoUniverse.refreshedAt ? ` at ${new Date(watch.autoUniverse.refreshedAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })}` : ' — first pick at 09:20, then every 5 min'}
                    {watch.autoUniverse.error ? ` · last refresh failed: ${watch.autoUniverse.error}` : ''}
                  </Note>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {watch.autoUniverse.picks.map((s) => <Pill key={s} color="var(--ok)">{s}</Pill>)}
                  </div>
                </div>
              ) : <Note>Auto-pick is off — only the stocks above are analysed.</Note>
            )}
          </Panel>
        ) : (
          <AiReviewPanel engineLabel="F&O" engineMode={live.mode} entries={live.aiReviewLog ?? []} remoteModels={remoteModels} health={live.aiHealth ?? []} paperAsLive={live.auto?.paperMirrorLive ?? true} />
        )}
      </div>

      {!isFno && (
        <AiReviewPanel engineLabel="Equity" engineMode={live.mode} entries={live.aiReviewLog ?? []} remoteModels={remoteModels} health={live.aiHealth ?? []} paperAsLive={live.auto?.paperMirrorLive ?? true} />
      )}

      <Panel
        collapsible
        collapseKey={`${engine}:ranking`}
        title={`${rankingTab === 'INTRADAY' ? 'Intraday' : rankingTab === 'SWING' ? 'Swing' : 'F&O'} Strategy Ranking → LIVE Top ${live.auto.liveTopStrategies}`}
        subtitle={rankingTab === 'INTRADAY'
          ? (live.auto.liveFromPaper
            ? `Ranked by profit per trade after charges: the system's own PAPER and LIVE trades (last 50 per strategy)${live.backtest && live.auto.rankPriorTrades > 0 ? ` together with a backtest of ${live.backtest.days} trading days, which counts as ${live.auto.rankPriorTrades} trades` : ''}. When several setups pass at once, the best place gets the money first. Every other strategy can still trade when Claude confirms the entry. A place needs 10 trades, and the last 10 must not have lost too much. LIVE targets are learned from how far each strategy's trades ran (pooled: ${live.pooledTargetR != null ? `${live.pooledTargetR.toFixed(1)}R` : `${live.auto.targetR}R until 30 trades`}).`
            : 'LIVE from ranking is off — only approved strategies trade LIVE.')
          : rankingTab === 'SWING'
            ? `Swing strategies ranked separately on their own PAPER and LIVE closed trades (${live.auto.segments.swing ? 'Swing segment on' : 'Swing segment off'}). No backtest applied; thin records shrink toward break-even. Top ${live.auto.liveTopStrategies} lead Swing LIVE.`
            : `F&O (options / futures) strategies ranked separately on closed F&O PAPER and LIVE trades (${live.auto.enabled && live.mode === 'LIVE' ? 'LIVE F&O auto-trading active' : live.auto.enabled ? 'PAPER F&O auto-trading active' : 'F&O auto-trading paused'}). Top ${live.auto.liveTopStrategies} lead F&O LIVE when F&O is armed LIVE.`}
      >
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 4 }}>
          <Chip on={rankingTab === 'INTRADAY'} onClick={() => setRankingTab('INTRADAY')}>
            Intraday ({(live.paperRanking ?? []).length})
          </Chip>
          <Chip on={rankingTab === 'SWING'} onClick={() => setRankingTab('SWING')}>
            Swing ({(live.paperRankingSwing ?? []).length})
          </Chip>
          <Chip on={rankingTab === 'FNO'} onClick={() => setRankingTab('FNO')}>
            F&amp;O ({(live.paperRankingFno ?? []).length})
          </Chip>
        </div>
        {rankingTab === 'INTRADAY'
          ? <RankingTable rows={live.paperRanking ?? []} study styleLabel="intraday" live={live} />
          : rankingTab === 'SWING'
            ? <RankingTable rows={live.paperRankingSwing ?? []} study={false} styleLabel="swing" live={live} />
            : <RankingTable rows={live.paperRankingFno ?? []} study={false} styleLabel="F&O" live={live} />}
      </Panel>

      {!isFno && (
      <Panel
        collapsible
        collapseKey={`${engine}:filter-study`}
        title="LIVE Filter Study"
        subtitle="Aggressive PAPER takes trades LIVE's market filters would block and tags them. Comparing those trades with the rest shows whether each filter protects LIVE or only costs it trades (verdict after 20 trades on each side)."
      >
        {(live.filterStudy ?? []).length === 0
          ? <Note>No closed paper trades yet.</Note>
          : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr>
                    <th style={th}>LIVE filter</th><th style={th}>Trades it would block</th><th style={th}>Trades it passes</th><th style={th}>Verdict</th>
                  </tr>
                </thead>
                <tbody>
                  {(live.filterStudy ?? []).map((f) => {
                    const fmt = (n: number, r: number | null) => `${n}${r !== null ? ` · ${r >= 0 ? '+' : ''}${r.toFixed(2)}R` : ''}`;
                    return (
                      <tr key={f.filter} style={{ borderTop: '1px solid var(--border)' }}>
                        <td style={{ padding: '6px 10px', fontWeight: 600 }}>{FILTER_LABEL[f.filter] ?? f.filter}</td>
                        <td style={{ padding: '6px 10px' }}>{fmt(f.blockedTrades, f.blockedExpectancyR)}</td>
                        <td style={{ padding: '6px 10px' }}>{fmt(f.passedTrades, f.passedExpectancyR)}</td>
                        <td style={{ padding: '6px 10px' }}>
                          {f.verdict === 'HELPS' ? <Pill color="var(--ok)">HELPS — keep in LIVE</Pill>
                            : f.verdict === 'HURTS' ? <Pill color="var(--warn)">HURTS — consider off</Pill>
                              : <span style={{ color: 'var(--muted)' }}>collecting</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
      </Panel>
      )}

      {!isFno && (
      <Panel
        collapsible
        collapseKey={`${engine}:slot-study`}
        title="LIVE Time-of-Day Study"
        subtitle="Closed cash intraday trades LIVE's other filters would have taken, grouped by the half-hour they entered. A half-hour with 20+ trades that lost (≤ −0.15R a trade, PF < 0.8) pauses LIVE there while PAPER keeps testing it."
      >
        {(live.slotStudy ?? []).length === 0
          ? <Note>No closed trades yet.</Note>
          : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr>
                    <th style={th}>Entry time (IST)</th><th style={th}>Trades</th><th style={th}>Avg R</th><th style={th}>PF</th><th style={th}>LIVE</th>
                  </tr>
                </thead>
                <tbody>
                  {(live.slotStudy ?? []).map((r) => (
                    <tr key={r.slot} style={{ borderTop: '1px solid var(--border)' }}>
                      <td style={{ padding: '6px 10px', fontWeight: 600 }}>{r.label}</td>
                      <td style={{ padding: '6px 10px' }}>{r.trades}</td>
                      <td style={{ padding: '6px 10px', color: r.expectancyR >= 0 ? 'var(--ok)' : 'var(--danger)' }}>
                        {r.expectancyR >= 0 ? '+' : ''}{r.expectancyR.toFixed(2)}R
                      </td>
                      <td style={{ padding: '6px 10px' }}>{r.profitFactor !== null ? r.profitFactor.toFixed(2) : '—'}</td>
                      <td style={{ padding: '6px 10px' }}>
                        {r.weak ? <Pill color="var(--warn)">paused — losing half-hour</Pill>
                          : r.trades < 20 ? <span style={{ color: 'var(--muted)' }}>collecting</span>
                            : <span style={{ color: 'var(--ok)' }}>open</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </Panel>
      )}

      {(() => {
        const allAnalyses = live.recentTradeAnalyses ?? [];
        const liveAnalyses = allAnalyses.filter((t) => t.mode === 'LIVE');
        const paperAnalyses = allAnalyses.filter((t) => t.mode !== 'LIVE');
        const shownAnalyses = analysisFilter === 'LIVE' ? liveAnalyses : analysisFilter === 'PAPER' ? paperAnalyses : allAnalyses;
        const filterBtn = (active: boolean, kind: 'LIVE' | 'PAPER' | 'ALL'): React.CSSProperties => ({
          fontSize: 10.5,
          fontWeight: 700,
          padding: '2px 8px',
          borderRadius: 999,
          cursor: 'pointer',
          border: `1px solid ${active ? (kind === 'LIVE' ? 'var(--danger)' : kind === 'PAPER' ? 'var(--accent)' : 'var(--fg)') : 'var(--line)'}`,
          background: !active ? 'transparent' : kind === 'LIVE' ? 'var(--danger)' : kind === 'PAPER' ? 'var(--accent)' : 'var(--panel-subtle)',
          color: active && kind !== 'ALL' ? '#ffffff' : active ? 'var(--fg)' : 'var(--muted)',
        });
        return (
          <Panel
            collapsible
            collapseKey={`${engine}:deep-analysis`}
            title={`${engineLabel} Closed-Trade Deep Analysis`}
            subtitle="Automatic post-close inspection of execution slippage, charges as % of 1R risk, MFE capture, and target distance — separated by LIVE vs PAPER."
            right={
              <div style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}>
                <button type="button" onClick={() => setAnalysisFilter('LIVE')} style={filterBtn(analysisFilter === 'LIVE', 'LIVE')}>
                  LIVE ({liveAnalyses.length})
                </button>
                <button type="button" onClick={() => setAnalysisFilter('PAPER')} style={filterBtn(analysisFilter === 'PAPER', 'PAPER')}>
                  PAPER ({paperAnalyses.length})
                </button>
                <button type="button" onClick={() => setAnalysisFilter('ALL')} style={filterBtn(analysisFilter === 'ALL', 'ALL')}>
                  All ({allAnalyses.length})
                </button>
              </div>
            }
          >
            {shownAnalyses.length === 0
              ? <Note>No closed {analysisFilter === 'ALL' ? '' : `${analysisFilter} `}{engineLabel} trades analysed yet.</Note>
              : (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                    <thead>
                      <tr>
                        <th style={th}>Symbol</th><th style={th}>Strategy</th><th style={th}>Ledger</th><th style={th}>Verdict</th>
                        <th style={th}>Net P&L (R)</th><th style={th}>MFE / Tgt%</th><th style={th}>Fees %1R</th><th style={th}>Exit</th><th style={th}>Deep Finding</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shownAnalyses.map((t) => {
                        const a = t.analysis;
                        const color = a?.verdict === 'WIN' ? 'var(--ok)' : a?.verdict === 'SCRATCH' ? 'var(--warn)' : 'var(--danger)';
                        const isLiveTrade = t.mode === 'LIVE';
                        return (
                          <tr key={t.positionId} style={{ borderTop: '1px solid var(--border)', borderLeft: `3px solid ${isLiveTrade ? 'var(--danger)' : 'var(--accent)'}` }}>
                            <td style={{ padding: '6px 10px', fontWeight: 600 }}>{t.symbol} <span style={{ fontSize: 10, color: sideColor(t.side) }}>{t.side}</span></td>
                            <td style={{ padding: '6px 10px' }}>{t.strategyId ?? '—'}</td>
                            <td style={{ padding: '6px 10px' }}>
                              <span
                                style={{
                                  display: 'inline-block',
                                  fontSize: 9.5,
                                  fontWeight: 800,
                                  padding: '1px 6px',
                                  borderRadius: 4,
                                  background: isLiveTrade ? 'var(--danger)' : 'var(--accent-subtle)',
                                  color: isLiveTrade ? '#ffffff' : 'var(--accent-fg)',
                                  border: isLiveTrade ? '1px solid var(--danger)' : '1px solid var(--accent)',
                                }}
                              >
                                {isLiveTrade ? 'LIVE' : 'PAPER'}
                              </span>
                            </td>
                            <td style={{ padding: '6px 10px' }}><Pill color={color}>{a?.verdict ?? '—'}</Pill></td>
                            <td style={{ padding: '6px 10px', color: t.netPnl >= 0 ? 'var(--ok)' : 'var(--danger)' }}>
                              {t.netPnl >= 0 ? '+' : ''}₹{t.netPnl.toFixed(0)} ({t.rMultiple != null ? `${t.rMultiple >= 0 ? '+' : ''}${t.rMultiple.toFixed(2)}R` : '—'})
                            </td>
                            <td style={{ padding: '6px 10px', color: 'var(--muted)' }}>
                              {t.mfeR != null ? `${t.mfeR.toFixed(2)}R` : '—'}{a?.targetReachedPct != null ? ` (${a.targetReachedPct}%)` : ''}
                            </td>
                            <td style={{ padding: '6px 10px', color: (a?.costDragPct ?? 0) >= 25 ? 'var(--warn)' : 'var(--muted)' }}>
                              {a ? `${a.costDragPct.toFixed(0)}%` : '—'}
                            </td>
                            <td style={{ padding: '6px 10px', color: 'var(--muted)' }}>{t.exitReason ?? '—'}</td>
                            <td style={{ padding: '6px 10px', fontSize: 11, color: 'var(--muted)', maxWidth: 320 }}>{a?.diagnosis ?? '—'}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
          </Panel>
        );
      })()}

      {!hideStrategyLab && (
        <StrategyLab
          mode={live.mode}
          records={Object.fromEntries(live.strategies.map((st) => [st.id, st.record]))}
          onToast={onToast}
        />
      )}
    </div>
  );
}
