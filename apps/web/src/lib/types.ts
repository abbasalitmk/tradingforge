export type EngineId = 'equity' | 'fno' | 'commodities';
export type EngineMode = 'PAPER' | 'LIVE';
export type EngineStatus = 'STOPPED' | 'RUNNING' | 'PAUSED' | 'HALTED_DRAWDOWN';

export interface StrategyToggleConfig {
  enabled: boolean;
  timeframe?: string;
  params?: Record<string, number | string | boolean>;
}

export interface EngineSettingsView {
  engine: EngineId;
  mode: EngineMode;
  isRunning: boolean;
  status: EngineStatus;
  paperCapitalPaise: number;
  liveCapitalLimitPaise: number;
  riskPerTradePct: number;
  dailyLossLimitPct: number;
  maxTradesPerDay: number;
  maxConcurrentPositions: number;
  cooldownAfterLossMin: number;
  maxSpreadPct: number;
  maxSlippagePct: number;
  orderType: 'MARKETABLE_LIMIT' | 'MARKET';
  limitTickBuffer: number;
  sessionConfig: Record<string, unknown>;
  watchlist: string[];
  strategies: Record<string, StrategyToggleConfig>;
  segmentConfig: Record<string, unknown>;
  updatedAt: string;
}

export interface LedgerPositionView {
  id: string;
  ledger: string;
  engine: EngineId;
  mode: EngineMode;
  strategyId: string;
  instrumentKey: string;
  symbol: string;
  segment: 'EQ' | 'FO' | 'MCX';
  side: 'BUY' | 'SELL';
  product: 'I' | 'D';
  quantity: number;
  qtyMultiplier: number;
  entryPrice: number;
  currentPrice: number;
  stopLoss: number;
  target: number;
  openedAt: number;
  state: 'OPEN' | 'CLOSING' | 'CLOSED';
  unrealisedPnlRs: number;
}

export interface LedgerOrderView {
  id: string;
  ledger: string;
  strategyId: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  orderType: string;
  product: string;
  quantity: number;
  qtyMultiplier: number;
  priceRs: number;
  fillPriceRs?: number;
  status: 'PLACED' | 'FILLED' | 'REJECTED' | 'CANCELLED';
  tag?: string;
  chargesRs: number;
  detail?: string;
  createdAt: number;
}

export interface LedgerRejectionView {
  id: string;
  strategyId?: string;
  symbol: string;
  reasonCode: string;
  detail: string;
  createdAt: number;
}

export interface LedgerTradeView {
  id: string;
  strategyId: string;
  symbol: string;
  segment: string;
  side: 'BUY' | 'SELL';
  product: string;
  quantity: number;
  qtyMultiplier: number;
  entryPrice: number;
  exitPrice: number;
  grossPnlRs: number;
  chargesRs: number;
  netPnlRs: number;
  exitReason: string;
  openedAt: number;
  closedAt: number;
}

export interface WatchlistQuoteView {
  symbol: string;
  instrumentKey: string;
  ltp: number;
  changePct: number;
  spreadPct: number | null;
  badge: string;
}

export interface StrategyRowItem {
  id: string;
  name: string;
  timeframe: string;
  style?: string;
  summary?: string;
  enabled: boolean;
}

export interface McxSessionView {
  phase: string;
  isWinterDst: boolean;
  closeIst: string;
  squareOffIst: string;
  minutesToSquareOff: number;
  isHolidayClosed: boolean;
  activeBlackout: { name: string; endsAtMs: number } | null;
}

export interface EngineSnapshotView {
  engine: EngineId;
  mode: EngineMode;
  status: EngineStatus;
  isRunning: boolean;
  activeLedger: string;
  lastError: string | null;
  capitalRs: number;
  availableMarginRs: number;
  daily: {
    realisedPnlRs: number;
    unrealisedPnlRs: number;
    chargesRs: number;
    netPnlRs: number;
    ordersToday: number;
    tradesToday: number;
    consecutiveLosses: number;
    halted: boolean;
    haltReason: string | null;
  };
  settings: EngineSettingsView;
  openPositions: LedgerPositionView[];
  otherModeOpenPositionsCount: number;
  recentOrders: LedgerOrderView[];
  recentRejections: LedgerRejectionView[];
  recentTrades: LedgerTradeView[];
  watchlistQuotes: WatchlistQuoteView[];
  extra?: {
    strategies?: StrategyRowItem[];
    session?: McxSessionView;
    apiDisabledBanner?: { code: string; message: string; detectedAt: number } | null;
    squareOffIst?: string;
  };
}

export interface PlatformStateResponse {
  ts: number;
  ist: string;
  token: {
    hasTradingToken: boolean;
    hasAnalyticsToken: boolean;
    tradingExpiresInMs: number | null;
    loginUrl: string;
    source: string;
  };
  transport: {
    mode: 'WS_CONNECTING' | 'WS_LIVE' | 'HTTP_POLLING';
    wsConnected: boolean;
    forcedHttp: boolean;
    wsSubscribedKeys: number;
    httpOverflowKeys: number;
    totalUniqueKeys: number;
    pollIntervalMs: number;
    http429Count: number;
    failoverReason: string | null;
  };
  restBudget: {
    used30m: number;
    limit30m: number;
    utilizationPct30m: number;
    inCooldown: boolean;
  };
  orderRate: {
    opsCurrent: number;
    opsRegulatoryLimit: number;
    ordersSent: number;
    otr: number;
  };
  engines: Record<EngineId, EngineSnapshotView>;
}

export interface ChartCandle {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export function fmtInr(v: number, showSign = false): string {
  const abs = Math.abs(v);
  const formatted = abs.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (v < 0) return `-₹${formatted}`;
  if (showSign && v > 0) return `+₹${formatted}`;
  return `₹${formatted}`;
}

export function fmtTimeIst(ms: number): string {
  return new Date(ms).toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export async function proxyApi<T>(path: string, body?: unknown): Promise<{ ok: true; data: T } | { ok: false; error: string; offline?: boolean }> {
  try {
    const res = await fetch(`/api/proxy${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? { accept: 'application/json' } : { 'content-type': 'application/json', accept: 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: 'no-store',
    });
    const json = await res.json().catch(() => ({})) as Record<string, unknown>;
    if (!res.ok) {
      return {
        ok: false,
        error: String(json['error'] ?? `HTTP ${res.status}`),
        offline: res.status === 503 || Boolean(json['offline']),
      };
    }
    return { ok: true, data: json as T };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Network error', offline: true };
  }
}
