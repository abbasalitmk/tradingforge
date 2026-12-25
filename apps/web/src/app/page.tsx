'use client';

import React, { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import dynamic from 'next/dynamic';
import TopBar, { type EngineTabId, type TopTabId, type EnginePowerView, type TransportDiagnostics } from './components/TopBar.tsx';
import EnginePower from './components/EnginePower.tsx';
import EngineHero, { type EngineUnitSnapshot } from './components/EngineHero.tsx';
import EquityFilterStrip, { type TradeSide } from './components/EquityFilterStrip.tsx';
import type { FnoAutoUniverseView, FnoEngineConfig } from './components/FnoSettingsPanel.tsx';
import type { FnoAnalyzeResult, FnoPlanView, FnoUnderlying } from './components/FnoChainDesk.tsx';
import OrphanResolver from './components/OrphanResolver.tsx';
import type { BlotterPosition } from './components/TradeBlotter.tsx';
import BeginnerCard from './components/BeginnerCard.tsx';
import LiveStatusBar from './components/LiveStatusBar.tsx';
import { Panel, Pill, Note, type Catalog } from './components/ui.tsx';
import HomeScreen from './components/home/HomeScreen.tsx';
import { AppNav, MoreScreen } from './components/home/Shell.tsx';
import { Opening, orReload } from './components/home/lazy.tsx';
import type { HomeView, Story } from '@/lib/home/view';
import { isStocks, navOf, parseRoute, type EqTab, type FnoTab, type NavId } from '@/lib/home/route';

// Panels that are not on Home load only when they are opened.
const HistoryScreen = dynamic(() => orReload(import('./components/history/HistoryScreen.tsx')), { ssr: false, loading: Opening });
const UsDesk = dynamic(() => orReload(import('./components/UsDesk.tsx')), { ssr: false, loading: Opening });
const FnoSettingsPanel = dynamic(() => orReload(import('./components/FnoSettingsPanel.tsx')), { ssr: false, loading: Opening });
const FnoChainDesk = dynamic(() => orReload(import('./components/FnoChainDesk.tsx')), { ssr: false, loading: Opening });
const StockAnalysis = dynamic(() => orReload(import('./components/StockAnalysis.tsx')), { ssr: false, loading: Opening });
const StockPlan = dynamic(() => orReload(import('./components/StockPlan.tsx')), { ssr: false, loading: Opening });
const MarketScanner = dynamic(() => orReload(import('./components/MarketScanner.tsx')), { ssr: false, loading: Opening });
const AutoPilot = dynamic(() => orReload(import('./components/AutoPilot.tsx')), { ssr: false, loading: Opening });
const TradeBlotter = dynamic(() => orReload(import('./components/TradeBlotter.tsx')), { ssr: false, loading: Opening });
const StrategyLab = dynamic(() => orReload(import('./components/StrategyLab.tsx')), { ssr: false, loading: Opening });

interface WatchlistItem {
  instrumentKey: string;
  symbol: string;
  name: string;
  ltp: number;
  changePct: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  lastUpdated: number;
  bars?: number;
  autoPicked?: boolean;
}

interface TradeSetup {
  side: 'BUY' | 'SELL';
  entry: number;
  stopLoss: number;
  target1: number;
  target2: number;
  trailingGap: number;
  riskPerShare: number;
  rewardToRisk1: number;
  rewardToRisk2: number;
}

interface ScoredStockItem {
  instrumentKey: string;
  symbol: string;
  name: string;
  ltp: number;
  changePct: number;
  volume: number;
  orbStatus: 'ABOVE' | 'BELOW' | 'INSIDE';
  supertrendDir: 'BULLISH' | 'BEARISH';
  rsi: number;
  vwap: number;
  rvol: number;
  atr: number;
  score: number;
  rank: number;
  reasons: string[];
  tradeSetup: TradeSetup;
}

interface MultiModelVote {
  model: string;
  verdict: 'CONFIRM' | 'CAUTION' | 'REJECT';
  confidence: number;
  rationale: string;
  flags?: string[];
}

interface SignalItem {
  id: string;
  instrumentKey: string;
  symbol: string;
  style: 'INTRADAY' | 'SWING';
  side: 'BUY' | 'SELL';
  entry: number;
  stopLoss: number;
  target: number;
  confidence: number;
  reasons: string[];
  ai: {
    verdict: 'CONFIRM' | 'CAUTION' | 'REJECT';
    confidence: number;
    consensusGrade?: 'A+' | 'A' | 'B' | 'REJECT';
    riskFlags: string[];
    rationale: string;
    sizeMultiplier: number;
    blocked: boolean;
    model: string;
    votes?: MultiModelVote[];
  };
  generatedAt: number;
}

interface FullEngineUnitState extends EngineUnitSnapshot {
  auto: {
    enabled: boolean;
    targetMode: 'ALL_SCANNED' | 'SINGLE_STOCK';
    targetSymbol: string;
    minPrice: number;
    maxPrice: number;
    tradeSide: TradeSide;
    paperShadowWhenLive?: boolean;
  };
  positions: BlotterPosition[];
  recentSignals: SignalItem[];
  fnoConfig?: FnoEngineConfig;
}

interface EngineState {
  mode: 'PAPER' | 'SANDBOX' | 'LIVE_ARMED' | 'LIVE';
  autoTrading: boolean;
  telemetry: {
    istTime: string;
    uptimeMs: number;
    ticks: number;
    feedStaleness: number | null;
    subscribedCount: number;
    priceSource?: 'WEBSOCKET' | 'REST_POLL' | 'NONE';
    feedIssue?: string | null;
    ordersCount: number;
    signalsCount: number;
  };
  auth?: {
    hasTradingToken: boolean;
    hasAnalyticsToken: boolean;
    tradingExpiresInMs: number | null;
    loginUrl: string;
  };
  watchlist: WatchlistItem[];
  rankedStocks?: ScoredStockItem[];
  positions: BlotterPosition[];
  recentSignals: SignalItem[];
  fno?: {
    enabled: boolean;
    instrument: 'OPTIONS' | 'FUTURES';
    underlyings: FnoUnderlying[];
    plans: FnoPlanView[];
    autoUniverse?: FnoAutoUniverseView;
  };
  engines?: {
    equity: FullEngineUnitState;
    fno: FullEngineUnitState;
    us?: { power: 'ON' | 'OFF'; status: 'ON' | 'DRAINING' | 'OFF'; mode: 'PAPER' | 'LIVE'; autoTrading: boolean; halt: string | null; marketOpen: boolean; openPositions: number; pnlTodayUsd: number };
  };
  power?: EnginePowerView;
  transport?: TransportDiagnostics;
  ai?: {
    localModels: number;
    remoteModels: string[];
  };
}

interface MarketOverview {
  asOf: number;
  watchlist: WatchlistItem[];
  rankedStocks: ScoredStockItem[];
}

interface MarketFno {
  asOf: number;
  instrument: 'OPTIONS' | 'FUTURES';
  underlyings: FnoUnderlying[];
}

type ApiResult<T = Record<string, unknown>> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; error: string; offline: boolean };

async function postEngine<T = Record<string, unknown>>(path: string, body: unknown = {}): Promise<ApiResult<T>> {
  let res: Response;
  try {
    res = await fetch(`/api/proxy${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (e) {
    return { ok: false, status: 0, offline: true, error: `Dashboard unreachable: ${e instanceof Error ? e.message : String(e)}` };
  }
  const obj = ((await res.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  if (res.ok) return { ok: true, status: res.status, data: obj as T };
  const isOffline = obj['offline'] === true || obj['error'] === 'engine_offline';
  const msg = typeof obj['error'] === 'string' ? obj['error'] : typeof obj['message'] === 'string' ? obj['message'] : `HTTP ${res.status}`;
  return { ok: false, status: res.status, offline: isOffline, error: isOffline ? 'Engine offline — action NOT executed' : `${msg} (HTTP ${res.status})` };
}

async function postMarket<T = Record<string, unknown>>(path: string, body: unknown): Promise<ApiResult<T>> {
  try {
    const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (res.ok && data) return { ok: true, status: res.status, data: data as T };
    const msg = typeof data?.['message'] === 'string' ? data['message'] : typeof data?.['error'] === 'string' ? data['error'] : `HTTP ${res.status}`;
    return { ok: false, status: res.status, offline: false, error: msg };
  } catch (e) {
    return { ok: false, status: 0, offline: true, error: `Dashboard unreachable: ${e instanceof Error ? e.message : String(e)}` };
  }
}

type KillTarget = 'global' | 'equity' | 'fno';

const OPEN_STATES = new Set(['ENTRY_SENT', 'ENTRY_ACKED', 'ENTRY_FILLED', 'BRACKET_ARMED', 'MANAGING', 'EXIT_TRIGGERED', 'ORPHANED']);
const agoSec = (ts: number, now: number): string => `${Math.max(0, Math.round((now - ts) / 1000))}s ago`;

const DEFAULT_FNO_CONFIG: FnoEngineConfig = {
  deskEnabled: true,
  symbols: ['NIFTY', 'BANKNIFTY', 'FINNIFTY'],
  instrument: 'OPTIONS',
  minDte: 1,
  targetDelta: 0.5,
  maxSpreadPct: 3,
  maxPremiumLossPct: 35,
  minPremiumLossPct: 10,
  maxIv: 60,
  maxThetaPctPerDay: 12,
  vetoBiasScore: 50,
  maxLots: 2,
  paperMaxLots: 10,
  optionTrailStartR: 1.2,
  optionTrailGapR: 0.8,
  timeStopMin: 30,
  autoUniverse: true,
  autoUniverseSize: 6,
  chainRefreshSec: 60,
  trail: false,
};

const onHash = (changed: () => void) => {
  window.addEventListener('hashchange', changed);
  return () => window.removeEventListener('hashchange', changed);
};

/** Runs `load` now and then every `ms`, but only while the page is on screen. */
function pollWhileVisible(load: () => void, ms: number): () => void {
  let timer: ReturnType<typeof setInterval> | null = null;
  const sync = () => {
    if (timer) clearInterval(timer);
    timer = null;
    if (document.hidden) return;
    load();
    timer = setInterval(load, ms);
  };
  sync();
  document.addEventListener('visibilitychange', sync);
  return () => {
    if (timer) clearInterval(timer);
    document.removeEventListener('visibilitychange', sync);
  };
}

export default function Dashboard() {
  // The address says which screen is open, so links and the phone's back button work.
  const hash = useSyncExternalStore(onHash, () => window.location.hash, () => '');
  const route = useMemo(() => parseRoute(hash), [hash]);
  const { view, engine: activeEngine, eq: eqSubTab, fno: fnoSubTab } = route;
  /** The separate US stocks engine has its own panel instead of the Equity/F&O workspace. */
  const showUs = route.us;
  const stocksGroup = isStocks(route);
  const go = useCallback((to: string) => { window.location.hash = to; }, []);
  const setEqSubTab = (t: EqTab) => go(`equity/${t}`);
  const setFnoSubTab = (t: FnoTab) => go(`fno/${t}`);
  useEffect(() => { window.scrollTo(0, 0); }, [hash]);

  const [home, setHome] = useState<(HomeView & { partial?: boolean }) | null>(null);
  const [passed, setPassed] = useState<Story[]>([]);
  const passedDay = useRef({ day: '', after: 0 });
  const [homeError, setHomeError] = useState<string | null>(null);
  const [news, setNews] = useState(false);
  const seenEvents = useRef<string | null>(null);

  const [state, setState] = useState<EngineState | null>(null);
  const [offlineReason, setOfflineReason] = useState<string | null>(null);
  const [lastLiveAt, setLastLiveAt] = useState<number | null>(null);
  const [now, setNow] = useState<number>(() => Date.now());
  const [manualRefreshing, setManualRefreshing] = useState(false);

  const [market, setMarket] = useState<MarketOverview | null>(null);
  const [marketFno, setMarketFno] = useState<MarketFno | null>(null);
  const [marketFnoError, setMarketFnoError] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);

  const [focusSymbol, setFocusSymbol] = useState('RELIANCE');
  const [fnoResults, setFnoResults] = useState<Record<string, FnoAnalyzeResult>>({});
  const [resolving, setResolving] = useState<BlotterPosition | null>(null);
  const [toast, setToast] = useState<{ text: string; kind: 'ok' | 'error' } | null>(null);

  // Native <dialog> state for Kill Switch
  const killDialogRef = useRef<HTMLDialogElement | null>(null);
  const killTitleId = useId();
  const [killTarget, setKillTarget] = useState<KillTarget>('global');
  const [globalKillScope, setGlobalKillScope] = useState<'LIVE_ONLY' | 'ALL'>('LIVE_ONLY');
  const [killPending, setKillPending] = useState<'SOFT' | 'HARD' | 'NUCLEAR' | null>(null);
  const [killError, setKillError] = useState<string | null>(null);

  // Native <dialog> state for Deep AI Breakout Analysis
  const deepDialogRef = useRef<HTMLDialogElement | null>(null);
  const deepTitleId = useId();
  const [deepStock, setDeepStock] = useState<ScoredStockItem | null>(null);
  const [deepVotes, setDeepVotes] = useState<MultiModelVote[] | null>(null);
  const [deepLoading, setDeepLoading] = useState(false);
  const [deepError, setDeepError] = useState<string | null>(null);

  // Strategy Lab records cache (per engine)
  const [strategyRecords, setStrategyRecords] = useState<Record<EngineTabId, Record<string, { trades: number; expectancyR: number } | null>>>({
    equity: {},
    fno: {},
  });

  const announced = useRef<Map<string, 'OPEN' | 'CLOSED'> | null>(null);

  const showToast = useCallback((text: string, kind: 'ok' | 'error' = 'ok') => {
    setToast({ text, kind });
    setTimeout(() => setToast((cur) => (cur && cur.text === text ? null : cur)), kind === 'error' ? 7500 : 3200);
  }, []);

  // The small Home summary: every 2 s on Home, now and then elsewhere for the top line.
  const fetchHome = useCallback(async (fresh = false) => {
    try {
      const res = await fetch(`/api/home?after=${passedDay.current.after}${fresh ? '&fresh=1' : ''}`, { cache: 'no-store' });
      const body = (await res.json().catch(() => null)) as (HomeView & { partial?: boolean }) | null;
      if (!res.ok || !body?.engines) return setHomeError('The engine did not answer');
      setHome(body);
      // Each refused setup is sent once; a new day starts a new collection.
      const newDay = passedDay.current.day !== body.day;
      if (newDay && passedDay.current.after > 0) passedDay.current = { day: body.day, after: 0 };
      else passedDay.current = { day: body.day, after: Math.max(passedDay.current.after, ...body.passed.map((x) => x.at)) };
      if (newDay || body.passed.length > 0) {
        setPassed((had) => {
          const ids = new Set(newDay ? [] : had.map((x) => x.id));
          return [...(newDay ? [] : had), ...body.passed.filter((x) => !ids.has(x.id))];
        });
      }
      setHomeError(null);
    } catch {
      setHomeError('No connection to the dashboard');
    }
  }, []);

  useEffect(() => pollWhileVisible(() => void fetchHome(), view === 'home' ? 2_000 : 8_000), [fetchHome, view]);

  // A dot on the Home button when something happened while another screen was open.
  useEffect(() => {
    if (!home) return;
    const events = home.stories.map((x) => `${x.id}${x.order.step}${x.trade?.open ?? ''}`).join();
    if (view === 'home') setNews(false);
    else if (seenEvents.current !== null && seenEvents.current !== events) setNews(true);
    seenEvents.current = events;
  }, [home, view]);

  // The full engine state (large): only on the screens that show it.
  const fetchEngineState = useCallback(async () => {
    let reason: string | null = null;
    let data: EngineState | null = null;
    try {
      const res = await fetch('/api/proxy/state', { cache: 'no-store' });
      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (res.ok && body) {
        data = body as unknown as EngineState;
      } else if (res.status === 503 || body?.['offline'] === true) {
        reason = 'Engine unreachable';
      } else {
        reason = `${typeof body?.['error'] === 'string' ? body['error'] : 'Bad response'} (HTTP ${res.status})`;
      }
    } catch {
      reason = 'Dashboard server unreachable';
    }
    setNow(Date.now());
    if (data) {
      setState(data);
      setOfflineReason(null);
      setLastLiveAt(Date.now());
    } else {
      setOfflineReason(reason);
    }
  }, []);

  const needsState = view === 'trades' || view === 'work' || view === 'system';
  useEffect(() => {
    if (!needsState) return;
    // Start afresh: what happened while this was off is on Home, not in a row of old pop-ups.
    announced.current = null;
    return pollWhileVisible(() => void fetchEngineState(), 1_500);
  }, [fetchEngineState, needsState]);

  /** After an action: show its effect at once on whatever screen is open. */
  const refresh = useCallback(() => {
    void fetchHome(true);
    if (needsState) void fetchEngineState();
  }, [fetchHome, fetchEngineState, needsState]);

  useEffect(() => {
    window.addEventListener('tf:mode-change', refresh);
    return () => window.removeEventListener('tf:mode-change', refresh);
  }, [refresh]);

  // Independent dashboard market routes (work even if trading daemon is offline)
  /** Power, mode and autopilot belong to the two rules screens, not to every tab. */
  const onDesk = view === 'work' && !showUs && (activeEngine === 'fno' ? fnoSubTab === 'settings' : eqSubTab === 'desk');
  const needsMarket = stocksGroup;
  const needsFno = view === 'work' && !showUs && activeEngine === 'fno';
  useEffect(() => {
    if (!needsMarket && !needsFno) return;
    let mounted = true;
    const load = async <T,>(path: string, set: (v: T) => void, setErr?: (e: string | null) => void) => {
      try {
        const res = await fetch(path, { cache: 'no-store' });
        const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        if (!mounted) return;
        if (res.ok && body) {
          set(body as T);
          setErr?.(null);
        } else {
          setErr?.(typeof body?.['message'] === 'string' ? body['message'] : `HTTP ${res.status}`);
        }
      } catch {
        if (mounted) setErr?.('Dashboard server unreachable');
      }
    };
    const loadOverview = () => void load<MarketOverview>('/api/market/overview', setMarket);
    const loadFno = () => void load<MarketFno>('/api/market/fno', setMarketFno, setMarketFnoError);
    const stop: Array<() => void> = [];
    if (needsMarket) {
      stop.push(pollWhileVisible(loadOverview, 10_000));
      void load<Catalog>('/api/market/catalog', setCatalog);
    }
    if (needsFno) stop.push(pollWhileVisible(loadFno, 60_000));
    return () => {
      mounted = false;
      for (const f of stop) f();
    };
  }, [needsMarket, needsFno]);

  // Load strategy records when opening Strategy Lab sub-tab
  useEffect(() => {
    const inLab = view === 'work' && !showUs && ((activeEngine === 'equity' && eqSubTab === 'lab') || (activeEngine === 'fno' && fnoSubTab === 'lab'));
    if (!inLab) return;
    let active = true;
    const loadRecs = async () => {
      try {
        const res = await fetch(`/api/proxy/engines/${activeEngine}/analysis`, { cache: 'no-store' });
        if (!res.ok || !active) return;
        const body = (await res.json()) as { strategies?: Array<{ id: string; record: { trades: number; expectancyR: number } | null }> };
        if (body.strategies) {
          const map = Object.fromEntries(body.strategies.map((st) => [st.id, st.record]));
          setStrategyRecords((prev) => ({ ...prev, [activeEngine]: map }));
        }
      } catch {
        // silent
      }
    };
    void loadRecs();
    const t = setInterval(() => void loadRecs(), 10_000);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [view, activeEngine, eqSubTab, fnoSubTab, showUs]);

  // Announce fills and closes across BOTH engines
  useEffect(() => {
    if (!state) return;
    const first = announced.current === null;
    const seen = announced.current ?? new Map<string, 'OPEN' | 'CLOSED'>();
    for (const p of state.positions) {
      const phase = p.state === 'CLOSED' ? 'CLOSED' : p.filledQuantity > 0 ? 'OPEN' : null;
      if (!phase || seen.get(p.id) === phase) continue;
      seen.set(p.id, phase);
      if (first) continue;
      const sym = p.contract?.tradingSymbol ?? p.symbol;
      const where = p.broker === 'UPSTOX' ? 'LIVE' : 'PAPER';
      const isFnoPos = p.segment === 'FO' || p.engine === 'fno' || Boolean(p.contract);
      const engMode = isFnoPos ? state.engines?.fno?.mode : state.engines?.equity?.mode;
      // When an engine is armed LIVE, suppress background Shadow PAPER popups so LIVE stays conflict-free.
      if (engMode === 'LIVE' && p.broker !== 'UPSTOX') continue;
      const engTag = isFnoPos ? '[F&O]' : '[EQ]';
      if (phase === 'OPEN') {
        showToast(`${engTag} ${p.side} ${p.filledQuantity} × ${sym} @ ₹${(p.avgEntry ?? p.entry).toFixed(2)} (${where})`);
      } else {
        showToast(
          `${engTag} Closed ${sym} · ${p.exitReason ?? 'exit'} · ${p.pnlRupees >= 0 ? '+' : ''}₹${p.pnlRupees.toFixed(2)} (${where})`,
          p.pnlRupees >= 0 ? 'ok' : 'error',
        );
      }
    }
    announced.current = seen;
  }, [state, showToast]);

  const equityEngine = state?.engines?.equity ?? null;
  const fnoEngine = state?.engines?.fno ?? null;
  const currentUnit = activeEngine === 'fno' ? fnoEngine : equityEngine;
  const remoteModels = state?.ai?.remoteModels ?? [];

  const equityLiveOpen = useMemo(() => (equityEngine?.positions ?? []).filter((p) => OPEN_STATES.has(p.state) && p.broker === 'UPSTOX').length, [equityEngine]);
  const equityPaperOpen = useMemo(() => (equityEngine?.positions ?? []).filter((p) => OPEN_STATES.has(p.state) && p.broker !== 'UPSTOX').length, [equityEngine]);
  const equityOpenCount = equityEngine?.mode === 'LIVE' ? equityLiveOpen : equityPaperOpen;
  const equityOpenBadge = equityLiveOpen > 0 && equityPaperOpen > 0
    ? `${equityLiveOpen}L · ${equityPaperOpen}P`
    : equityLiveOpen > 0
      ? `${equityLiveOpen} LIVE`
      : equityPaperOpen > 0
        ? `${equityPaperOpen} PAPER`
        : null;

  const fnoLiveOpen = useMemo(() => (fnoEngine?.positions ?? []).filter((p) => OPEN_STATES.has(p.state) && p.broker === 'UPSTOX').length, [fnoEngine]);
  const fnoPaperOpen = useMemo(() => (fnoEngine?.positions ?? []).filter((p) => OPEN_STATES.has(p.state) && p.broker !== 'UPSTOX').length, [fnoEngine]);
  const fnoOpenCount = fnoEngine?.mode === 'LIVE' ? fnoLiveOpen : fnoPaperOpen;
  const fnoOpenBadge = fnoLiveOpen > 0 && fnoPaperOpen > 0
    ? `${fnoLiveOpen}L · ${fnoPaperOpen}P`
    : fnoLiveOpen > 0
      ? `${fnoLiveOpen} LIVE`
      : fnoPaperOpen > 0
        ? `${fnoPaperOpen} PAPER`
        : null;

  const handleManualRefresh = async () => {
    setManualRefreshing(true);
    try {
      await Promise.allSettled([
        fetchEngineState(),
        fetch('/api/market/overview', { cache: 'no-store' }).then((r) => r.ok ? r.json() : null).then((b) => { if (b) setMarket(b as MarketOverview); }),
        fetch('/api/market/fno', { cache: 'no-store' }).then((r) => r.ok ? r.json() : null).then((b) => { if (b) setMarketFno(b as MarketFno); }),
      ]);
      showToast('Engine & market telemetry refreshed');
    } finally {
      setTimeout(() => setManualRefreshing(false), 300);
    }
  };

  const handleToggleAuto = async (engine: EngineTabId, nextEnabled: boolean) => {
    const r = await postEngine<{ autoTrading?: boolean }>(`/engines/${engine}/strategy/autotrade`, { enabled: nextEnabled });
    if (!r.ok) return showToast(`${engine.toUpperCase()} AutoPilot toggle failed: ${r.error}`, 'error');
    showToast(`${engine === 'fno' ? 'F&O' : 'Equity'} AutoPilot ${r.data.autoTrading ? 'STARTED' : 'PAUSED'}`);
    refresh();
  };

  const handleResetHalt = async (engine: EngineTabId) => {
    const r = await postEngine(`/engines/${engine}/halt/reset`, {});
    if (!r.ok) return showToast(`Could not clear ${engine.toUpperCase()} halt: ${r.error}`, 'error');
    showToast(`${engine === 'fno' ? 'F&O' : 'Equity'} manual halt cleared`);
    refresh();
  };

  const handleExitPosition = async (engine: EngineTabId, positionId: string) => {
    const r = await postEngine(`/engines/${engine}/positions/exit`, { positionId });
    if (!r.ok) return showToast(`Exit failed: ${r.error}`, 'error');
    showToast(`Exit submitted on ${engine === 'fno' ? 'F&O' : 'Equity'} engine`);
    refresh();
  };

  const handleWatchLive = async (symbol: string) => {
    const r = await postEngine('/watchlist/add', { symbol });
    if (!r.ok) return showToast(`Watchlist add failed: ${r.error}`, 'error');
    showToast(`${symbol} added to Equity live watchlist`);
  };

  const openKillModal = (target: KillTarget) => {
    setKillTarget(target);
    setKillError(null);
    setGlobalKillScope('LIVE_ONLY');
    killDialogRef.current?.showModal();
  };

  const executeKill = async (level: 'SOFT' | 'HARD' | 'NUCLEAR') => {
    setKillPending(level);
    setKillError(null);
    const path = killTarget === 'global' ? '/kill' : `/engines/${killTarget}/kill`;
    const body = killTarget === 'global' ? { level, scope: globalKillScope } : { level };
    const r = await postEngine<{ fired?: string }>(path, body);
    setKillPending(null);
    if (!r.ok) {
      setKillError(`It did NOT work: ${r.error}. Check your positions in the Upstox app.`);
      showToast(`Stop trading FAILED: ${r.error}`, 'error');
      return;
    }
    killDialogRef.current?.close();
    const label = killTarget === 'global' ? (globalKillScope === 'LIVE_ONLY' ? 'real money' : 'everything') : killTarget === 'fno' ? 'F&O' : 'stocks';
    showToast(`${level === 'SOFT' ? 'No new trades' : 'Closed and stopped'}: ${label}`);
    refresh();
  };

  const handleDeepAnalyze = async (stock: ScoredStockItem) => {
    setDeepStock(stock);
    setDeepVotes(null);
    setDeepError(null);
    setDeepLoading(true);
    deepDialogRef.current?.showModal();
    const style = equityEngine?.strategyMode === 'SWING' ? 'SWING' : 'INTRADAY';
    const r = await postMarket<{ consensus?: { votes?: MultiModelVote[] }; votes?: MultiModelVote[] }>('/api/market/analyze', { symbol: stock.symbol, style });
    if (r.ok) {
      setDeepVotes(r.data.consensus?.votes ?? r.data.votes ?? []);
    } else {
      setDeepError(r.error);
    }
    setDeepLoading(false);
  };

  const handleFnoAnalyze = async (symbol: string) => {
    setFnoResults((prev) => ({
      ...prev,
      [symbol]: { loading: true, error: null, analytics: prev[symbol]?.analytics ?? null, plan: null, rejected: [] },
    }));
    // Prefer live engine F&O desk (honors hot-reloaded underlyings, OPTIONS/FUTURES & option-plan gates),
    // falling back to the standalone Next.js market desk if the trading daemon is offline.
    let r: ApiResult<{ analytics?: FnoAnalyzeResult['analytics']; plan?: FnoPlanView | null; rejected?: string[] }>;
    if (state !== null && fnoEngine?.fnoConfig?.deskEnabled) {
      r = await postEngine<{ analytics?: FnoAnalyzeResult['analytics']; plan?: FnoPlanView | null; rejected?: string[] }>('/fno/analyze', { symbol });
      if (!r.ok && r.offline) {
        r = await postMarket<{ analytics?: FnoAnalyzeResult['analytics']; plan?: FnoPlanView | null; rejected?: string[] }>('/api/market/fno/analyze', { symbol });
      }
    } else {
      r = await postMarket<{ analytics?: FnoAnalyzeResult['analytics']; plan?: FnoPlanView | null; rejected?: string[] }>('/api/market/fno/analyze', { symbol });
    }
    setFnoResults((prev) => ({
      ...prev,
      [symbol]: r.ok
        ? { loading: false, error: null, analytics: r.data.analytics ?? null, plan: r.data.plan ?? null, rejected: r.data.rejected ?? [] }
        : { loading: false, error: r.error, analytics: prev[symbol]?.analytics ?? null, plan: null, rejected: [] },
    }));
  };

  const handleSelectStockForAnalysis = (symbol: string) => {
    setFocusSymbol(symbol);
    setEqSubTab('analysis');
  };

  const watchlist = state?.watchlist ?? market?.watchlist ?? [];
  const rankedStocks = state?.rankedStocks ?? market?.rankedStocks ?? [];
  const fnoUnderlyings = state?.fno?.underlyings ?? marketFno?.underlyings ?? null;
  const fnoInstrument = fnoEngine?.fnoConfig?.instrument ?? state?.fno?.instrument ?? marketFno?.instrument ?? 'OPTIONS';
  const fnoPlans = state?.fno?.plans ?? [];

  const renderSignalsAndBreakers = (unit: FullEngineUnitState | null, engine: EngineTabId) => {
    if (!unit) return <Note>Engine offline — live signals and circuit breakers unavailable.</Note>;
    return (
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 14 }}>
        <Panel
          collapsible
          collapseKey={`${engine}:signals`}
          title={`${engine === 'fno' ? 'F&O' : 'Equity'} Recent Signals`}
          subtitle={`Latest AI-reviewed signals generated by the ${engine === 'fno' ? 'F&O' : 'Equity'} engine.`}
        >
          {unit.recentSignals.length === 0 ? (
            <Note>No signals emitted yet for {engine === 'fno' ? 'F&O' : 'Equity'} in this session.</Note>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 360, overflowY: 'auto' }}>
              {unit.recentSignals.slice(0, 20).map((sig) => {
                const vColor = sig.ai.verdict === 'CONFIRM' ? 'var(--ok)' : sig.ai.verdict === 'CAUTION' ? 'var(--warn)' : 'var(--danger)';
                return (
                  <div key={sig.id} style={{ border: '1px solid var(--line)', borderLeft: `3px solid ${vColor}`, borderRadius: 8, padding: '8px 10px', fontSize: 12 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <span>
                        <strong>{sig.symbol}</strong>{' '}
                        <span style={{ color: sig.side === 'BUY' ? 'var(--ok)' : 'var(--danger)', fontWeight: 700 }}>{sig.side}</span>{' '}
                        <span style={{ color: 'var(--muted)', fontSize: 11 }}>{sig.style} · {sig.confidence}%</span>
                      </span>
                      <Pill color={vColor}>{sig.ai.verdict}{sig.ai.consensusGrade ? ` · ${sig.ai.consensusGrade}` : ''}</Pill>
                    </div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--muted)', marginTop: 3 }}>
                      Entry ₹{(sig.entry / 100).toFixed(2)} · SL ₹{(sig.stopLoss / 100).toFixed(2)} · T ₹{(sig.target / 100).toFixed(2)}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--fg-secondary)', marginTop: 4 }}>{sig.ai.rationale}</div>
                  </div>
                );
              })}
            </div>
          )}
        </Panel>

        <Panel
          collapsible
          collapseKey={`${engine}:breakers`}
          title={`${engine === 'fno' ? 'F&O' : 'Equity'} Circuit Breakers & Limits`}
          subtitle="Evaluated independently on every tick and before every order for this engine."
          right={
            <Pill color={unit.breakers.allowEntries ? 'var(--ok)' : 'var(--danger)'}>
              {unit.breakers.allowEntries ? 'ENTRIES OPEN' : 'ENTRIES HALTED'}
            </Pill>
          }
        >
          {unit.breakers.trips.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--ok)', fontWeight: 600 }}>✓ All circuit breakers clear.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {unit.breakers.trips.map((t) => (
                <div key={t.id} style={{ padding: '7px 10px', borderRadius: 7, background: 'var(--danger-subtle)', border: '1px solid var(--danger)', fontSize: 11.5 }}>
                  <strong className="mono" style={{ color: 'var(--danger-fg)' }}>{t.id}</strong> — {t.detail}
                </div>
              ))}
            </div>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 8 }}>
            <div style={{ background: 'var(--panel-subtle)', border: '1px solid var(--line)', borderRadius: 7, padding: '8px 10px' }}>
              <div style={{ fontSize: 10, color: 'var(--muted)' }}>Max Spend / Trade</div>
              <div className="mono" style={{ fontWeight: 700, marginTop: 2 }}>
                {unit.mode === 'LIVE' ? `₹${unit.limits.maxSpendPerTrade.toLocaleString('en-IN')}` : 'Uncapped (PAPER)'}
              </div>
            </div>
            <div style={{ background: 'var(--panel-subtle)', border: '1px solid var(--line)', borderRadius: 7, padding: '8px 10px' }}>
              <div style={{ fontSize: 10, color: 'var(--muted)' }}>Max Deployed Capital</div>
              <div className="mono" style={{ fontWeight: 700, marginTop: 2 }}>
                {unit.mode === 'LIVE' ? `₹${unit.limits.maxDeployed.toLocaleString('en-IN')}` : 'Uncapped (PAPER)'}
              </div>
            </div>
            <div style={{ background: 'var(--panel-subtle)', border: '1px solid var(--line)', borderRadius: 7, padding: '8px 10px' }}>
              <div style={{ fontSize: 10, color: 'var(--muted)' }}>Daily Loss Breaker</div>
              <div className="mono" style={{ fontWeight: 700, marginTop: 2 }}>{unit.limits.dailyLossLimitPct}% capital</div>
            </div>
            <div style={{ background: 'var(--panel-subtle)', border: '1px solid var(--line)', borderRadius: 7, padding: '8px 10px' }}>
              <div style={{ fontSize: 10, color: 'var(--muted)' }}>Exit Path Status</div>
              <div style={{ fontWeight: 700, marginTop: 2, color: unit.breakers.allowExits ? 'var(--ok)' : 'var(--danger)' }}>
                {unit.breakers.allowExits ? 'Exits Allowed' : 'Manual Intervention'}
              </div>
            </div>
          </div>
        </Panel>
      </div>
    );
  };

  return (
    <>
      <AppNav
        active={navOf(route)}
        news={news}
        home={home}
        offline={homeError !== null}
        onToggleAuto={(engine, enabled) => void handleToggleAuto(engine, enabled)}
        onModeChanged={refresh}
        onOpen={go}
        onToast={showToast}
        onStop={() => openKillModal('global')}
        onGo={(id: NavId) => go(id === 'stocks' ? 'equity/breakouts' : id)}
        status={{ open: home?.market.open ?? false, bad: homeError !== null, label: homeError ? 'Not connected' : home?.market.label ?? '' }}
      />

      {/* Non-blocking status toast */}
      {toast && (
        <div
          role={toast.kind === 'error' ? 'alert' : 'status'}
          className={`app-toast ${toast.kind === 'error' ? 'is-bad' : ''}`}
        >
          {toast.text}
        </div>
      )}

      {view === 'home' && (
        <main className="app-main">
          <HomeScreen
            home={home}
            passed={passed}
            error={homeError}
            onExit={(engine, id) => void handleExitPosition(engine, id)}
            onStop={() => openKillModal('global')}
            onResetHalt={(engine) => void handleResetHalt(engine)}
            onOpen={go}
          />
        </main>
      )}

      {view === 'more' && <main className="app-main"><MoreScreen onOpen={go} /></main>}

      {view === 'history' && <main className="app-main"><HistoryScreen onBack={() => go('more')} /></main>}

      {needsState && <main className="tf-main" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {(view === 'system' || (view === 'work' && !stocksGroup)) && (
          <button type="button" className="back" onClick={() => go('more')}>
            <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M12 4l-6 6 6 6" /></svg>
            More
          </button>
        )}
        {/* Offline Banner (Market Scanner & Stock Analysis stay live!) */}
        {offlineReason && (
          <div
            role="alert"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              background: 'var(--danger-subtle)',
              border: '1px solid var(--danger)',
              borderRadius: 10,
              padding: '10px 14px',
              fontSize: 12,
            }}
          >
            <div>
              <strong style={{ color: 'var(--danger-fg)' }}>Trading daemon offline ({offlineReason})</strong> —{' '}
              Market Scanner, Stock Analysis &amp; Option Chain analytics remain live.
              {lastLiveAt ? ` Last engine sync ${agoSec(lastLiveAt, now)}.` : ''}
            </div>
            <button
              type="button"
              onClick={() => openKillModal('global')}
              style={{ border: '1px solid var(--danger)', background: 'var(--panel)', color: 'var(--danger-fg)', borderRadius: 6, padding: '5px 10px', fontWeight: 700, cursor: 'pointer', fontSize: 11.5 }}
            >
              Attempt Kill Switch
            </button>
          </div>
        )}

        {view === 'system' && (
          <>
            <div className="system-bar">
          <TopBar
            activeEngine={'equity'}
            onSelectEngine={(t: TopTabId) => go(t === 'us' ? 'us' : t === 'fno' ? 'fno/settings' : 'equity/desk')}
            usSummary={
              state?.engines?.us
                ? {
                    mode: state.engines.us.mode,
                    autoTrading: state.engines.us.autoTrading,
                    openCount: state.engines.us.openPositions,
                    pnlTotal: state.engines.us.pnlTodayUsd,
                    currency: 'USD',
                    hasTrip: state.engines.us.halt !== null,
                  }
                : null
            }
            power={state?.power}
            onPowerChanged={() => refresh()}
            equitySummary={
              equityEngine
                ? {
                    mode: equityEngine.mode,
                    autoTrading: equityEngine.autoTrading,
                    openCount: equityOpenCount,
                    liveOpenCount: equityLiveOpen,
                    paperOpenCount: equityPaperOpen,
                    pnlTotal: equityEngine.mode === 'LIVE'
                      ? (equityEngine.liveLedger?.pnl.total ?? equityEngine.pnl.total)
                      : (equityEngine.paperLedger?.pnl.total ?? equityEngine.pnl.total),
                    hasTrip: equityEngine.breakers.trips.length > 0,
                  }
                : null
            }
            fnoSummary={
              fnoEngine
                ? {
                    mode: fnoEngine.mode,
                    autoTrading: fnoEngine.autoTrading,
                    openCount: fnoOpenCount,
                    liveOpenCount: fnoLiveOpen,
                    paperOpenCount: fnoPaperOpen,
                    pnlTotal: fnoEngine.mode === 'LIVE'
                      ? (fnoEngine.liveLedger?.pnl.total ?? fnoEngine.pnl.total)
                      : (fnoEngine.paperLedger?.pnl.total ?? fnoEngine.pnl.total),
                    hasTrip: fnoEngine.breakers.trips.length > 0,
                  }
                : null
            }
            transport={state?.transport ?? null}
            auth={state?.auth}
            isOffline={offlineReason !== null}
            onOpenGlobalKill={() => openKillModal('global')}
            onToast={showToast}
          />
            </div>
        <LiveStatusBar
          lastUpdated={lastLiveAt ?? market?.asOf ?? 0}
          feedStaleness={state?.telemetry.feedStaleness ?? null}
          subscribedCount={state?.telemetry.subscribedCount ?? 0}
          ordersCount={state?.telemetry.ordersCount ?? 0}
          marketOpen={home?.market.open ?? null}
          isEngineConnected={offlineReason === null && state !== null}
          onRefresh={() => void handleManualRefresh()}
          refreshing={manualRefreshing}
        />
            {(['equity', 'fno'] as const).map((engine) => (
              <EnginePower key={engine} engine={engine} status={state?.power?.[engine]} onDone={refresh} onToast={showToast} />
            ))}
            <Note>US stocks have their own power switch on the US stocks screen.</Note>
          </>
        )}

        {view === 'trades' && <h1 className="page-title">Trades</h1>}
        {view === 'trades' && (['equity', 'fno'] as const).map((engine) => {
          const unit = engine === 'fno' ? fnoEngine : equityEngine;
          return (
            <TradeBlotter
              key={engine}
              simple
              engine={engine}
              engineMode={unit?.mode}
              positions={unit?.positions ?? []}
              realisedToday={unit?.pnl.realised ?? 0}
              unrealised={unit?.pnl.unrealised ?? 0}
              liveLedger={unit?.liveLedger}
              paperLedger={unit?.paperLedger}
              now={now}
              onExit={(id) => void handleExitPosition(engine, id)}
              onResolve={(p) => setResolving(p)}
            />
          );
        })}

        {view === 'work' && showUs && <UsDesk onToast={showToast} />}

        {/* Active Engine Power + Hero Control Strip */}
        {onDesk && (
          <EnginePower
            engine={activeEngine}
            status={state?.power?.[activeEngine]}
            onDone={() => refresh()}
            onToast={showToast}
          />
        )}
        {onDesk && <EngineHero
          engine={activeEngine}
          snapshot={currentUnit}
          auth={state?.auth}
          aiRemoteModels={remoteModels}
          onToggleAuto={() => { if (currentUnit) void handleToggleAuto(activeEngine, !currentUnit.autoTrading); }}
          onEngineKill={() => openKillModal(activeEngine)}
          onResetHalt={() => void handleResetHalt(activeEngine)}
          onModeChanged={() => refresh()}
          onToast={showToast}
        />}

        {/* ════════════════════ TAB 1: EQUITY (INTRADAY & SWING) ════════════════════ */}
        {view === 'work' && !showUs && activeEngine === 'equity' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <nav
              role="tablist"
              aria-label="Equity workspace sections"
              style={{ display: 'flex', alignItems: 'center', gap: 6, borderBottom: '1px solid var(--line)', paddingBottom: 8, overflowX: 'auto' }}
            >
              {([
                ['desk', 'AutoPilot & Positions', equityOpenBadge ?? (equityEngine?.autoTrading ? 'ON' : null)],
                ['breakouts', 'Watchlist & Breakouts', rankedStocks.length ? String(rankedStocks.length) : null],
                ['scanner', 'Market Scanner', '500+ NSE'],
                ['analysis', 'Stock Analysis', focusSymbol],
                ['lab', 'Strategy Lab', null],
              ] as const).filter(([id]) => (id === 'desk' || id === 'lab') !== stocksGroup).map(([id, label, badge]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={eqSubTab === id}
                  onClick={() => setEqSubTab(id)}
                  className="tf-subtab"
                >
                  <span>{label}</span>
                  {badge && (
                    <span style={{ fontSize: 10, fontWeight: 700, padding: '1px 6px', borderRadius: 999, background: 'var(--panel-subtle)', border: '1px solid var(--line)', color: 'var(--muted)' }}>
                      {badge}
                    </span>
                  )}
                </button>
              ))}
            </nav>

            {eqSubTab === 'desk' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {equityEngine && (
                  <EquityFilterStrip
                    snapshot={{
                      targetMode: equityEngine.auto.targetMode,
                      targetSymbol: equityEngine.auto.targetSymbol,
                      minPrice: equityEngine.auto.minPrice,
                      maxPrice: equityEngine.auto.maxPrice,
                      tradeSide: equityEngine.auto.tradeSide,
                      strategyMode: equityEngine.strategyMode,
                      sizing: equityEngine.sizing,
                      limits: equityEngine.limits,
                    }}
                    onSaved={() => refresh()}
                    onToast={showToast}
                  />
                )}
                <AutoPilot
                  engine="equity"
                  hideStrategyLab
                  remoteModels={remoteModels}
                  onToast={showToast}
                  afterStatus={
                    <TradeBlotter
                      engine="equity"
                      engineMode={equityEngine?.mode}
                      positions={equityEngine?.positions ?? []}
                      realisedToday={equityEngine?.pnl.realised ?? 0}
                      unrealised={equityEngine?.pnl.unrealised ?? 0}
                      liveLedger={equityEngine?.liveLedger}
                      paperLedger={equityEngine?.paperLedger}
                      now={now}
                      onExit={(id) => void handleExitPosition('equity', id)}
                      onResolve={(p) => setResolving(p)}
                    />
                  }
                />
                {renderSignalsAndBreakers(equityEngine, 'equity')}
              </div>
            )}

            {eqSubTab === 'breakouts' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <Panel
                  title="Top Breakout Setups (Momentum & ORB Radar)"
                  subtitle="Click Analyze AI for multi-model breakdown or Deep Chart to open Stock Analysis."
                  right={<Pill color="var(--accent)">{rankedStocks.length} scored</Pill>}
                >
                  {rankedStocks.length === 0 ? (
                    <Note>Waiting for intraday bars to rank breakout setups.</Note>
                  ) : (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 10 }}>
                      {rankedStocks.slice(0, 12).map((st) => (
                        <div
                          key={st.instrumentKey}
                          style={{
                            background: 'var(--panel-subtle)',
                            border: '1px solid var(--line)',
                            borderRadius: 9,
                            padding: 11,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 6,
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <div>
                              <strong>{st.symbol}</strong>{' '}
                              <span className="mono" style={{ fontSize: 12 }}>₹{st.ltp.toFixed(2)}</span>{' '}
                              <span className="mono" style={{ fontSize: 11, color: st.changePct >= 0 ? 'var(--ok)' : 'var(--danger)' }}>
                                {st.changePct >= 0 ? '+' : ''}{st.changePct.toFixed(2)}%
                              </span>
                            </div>
                            <Pill color={st.score >= 70 ? 'var(--ok)' : 'var(--accent)'}>Score {st.score}</Pill>
                          </div>
                          <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                            {st.tradeSetup.side} · Entry ₹{st.tradeSetup.entry.toFixed(2)} · SL ₹{st.tradeSetup.stopLoss.toFixed(2)} · T1 ₹{st.tradeSetup.target1.toFixed(2)}
                          </div>
                          <div style={{ fontSize: 11, color: 'var(--fg-secondary)' }}>
                            ORB {st.orbStatus} · RSI {st.rsi.toFixed(0)} · RVOL {st.rvol.toFixed(1)}× · {st.supertrendDir}
                          </div>
                          <div style={{ display: 'flex', gap: 6, marginTop: 2 }}>
                            <button
                              type="button"
                              onClick={() => void handleDeepAnalyze(st)}
                              style={{ flex: 1, padding: '5px 8px', borderRadius: 6, border: '1px solid var(--accent)', background: 'var(--accent-subtle)', color: 'var(--accent-fg)', fontWeight: 700, fontSize: 11, cursor: 'pointer' }}
                            >
                              AI Breakdown
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSelectStockForAnalysis(st.symbol)}
                              style={{ flex: 1, padding: '5px 8px', borderRadius: 6, border: '1px solid var(--line-strong)', background: 'var(--panel)', color: 'var(--fg)', fontWeight: 650, fontSize: 11, cursor: 'pointer' }}
                            >
                              Deep Chart
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </Panel>

                <Panel collapsible collapseKey="equity:watchlist" title="Equity Live Watchlist" subtitle={`${watchlist.length} NSE symbols streamed & analysed every cycle.`}>
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, minWidth: 680 }}>
                      <thead>
                        <tr style={{ borderBottom: '1px solid var(--line)', color: 'var(--muted)', fontSize: 10.5, textAlign: 'left', textTransform: 'uppercase' }}>
                          <th style={{ padding: '7px 10px' }}>Symbol</th>
                          <th style={{ padding: '7px 10px' }}>LTP</th>
                          <th style={{ padding: '7px 10px' }}>Change %</th>
                          <th style={{ padding: '7px 10px' }}>Day Range</th>
                          <th style={{ padding: '7px 10px' }}>Volume</th>
                          <th style={{ padding: '7px 10px' }}>Bars</th>
                          <th style={{ padding: '7px 10px' }}>Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {watchlist.map((w) => (
                          <tr key={w.instrumentKey} style={{ borderBottom: '1px solid var(--line-subtle)' }}>
                            <td style={{ padding: '7px 10px', fontWeight: 700 }}>
                              {w.symbol}
                              {w.autoPicked && <span style={{ marginLeft: 6, fontSize: 10, color: 'var(--ok)' }}>AUTO</span>}
                            </td>
                            <td className="mono" style={{ padding: '7px 10px' }}>₹{w.ltp.toFixed(2)}</td>
                            <td className="mono" style={{ padding: '7px 10px', color: w.changePct >= 0 ? 'var(--ok)' : 'var(--danger)', fontWeight: 700 }}>
                              {w.changePct >= 0 ? '+' : ''}{w.changePct.toFixed(2)}%
                            </td>
                            <td className="mono" style={{ padding: '7px 10px', color: 'var(--muted)' }}>
                              ₹{w.low.toFixed(2)} – ₹{w.high.toFixed(2)}
                            </td>
                            <td className="mono" style={{ padding: '7px 10px', color: 'var(--muted)' }}>{w.volume.toLocaleString('en-IN')}</td>
                            <td className="mono" style={{ padding: '7px 10px', color: 'var(--muted)' }}>{w.bars ?? '—'}</td>
                            <td style={{ padding: '7px 10px' }}>
                              <button
                                type="button"
                                onClick={() => handleSelectStockForAnalysis(w.symbol)}
                                style={{ border: '1px solid var(--line-strong)', background: 'var(--panel-subtle)', borderRadius: 5, padding: '3px 8px', fontSize: 11, fontWeight: 650, cursor: 'pointer' }}
                              >
                                Analyze
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Panel>
                <BeginnerCard />
              </div>
            )}

            {eqSubTab === 'scanner' && (
              <MarketScanner catalog={catalog} onAnalyze={handleSelectStockForAnalysis} onWatch={(sym) => void handleWatchLive(sym)} />
            )}

            {eqSubTab === 'analysis' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <StockPlan symbol={focusSymbol} onSymbolChange={setFocusSymbol} />
                {/* The per-strategy realtime view stays available, folded away (mounted only when opened). */}
                <Panel collapsible collapseKey="equity:analysis-strategies" title="All strategies (advanced)" subtitle="Every strategy's realtime vote, indicators and per-strategy backtest on this stock.">
                  <StockAnalysis symbol={focusSymbol} onSymbolChange={setFocusSymbol} catalog={catalog} />
                </Panel>
              </div>
            )}

            {eqSubTab === 'lab' && (
              <StrategyLab mode={equityEngine?.mode ?? 'PAPER'} records={strategyRecords.equity} onToast={showToast} />
            )}
          </div>
        )}

        {/* ════════════════════ TAB 2: F&O (FUTURES & OPTIONS) ════════════════════ */}
        {view === 'work' && !showUs && activeEngine === 'fno' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <nav
              role="tablist"
              aria-label="F&O workspace sections"
              style={{ display: 'flex', alignItems: 'center', gap: 6, borderBottom: '1px solid var(--line)', paddingBottom: 8, overflowX: 'auto' }}
            >
              {([
                ['settings', 'AutoPilot & Full Settings', fnoEngine?.autoTrading ? 'ON' : null],
                ['chain', 'Option Chain & Plans', fnoInstrument],
                ['positions', 'Positions & Blotter', fnoOpenBadge],
                ['lab', 'Strategy Lab', null],
              ] as const).map(([id, label, badge]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={fnoSubTab === id}
                  onClick={() => setFnoSubTab(id)}
                  className="tf-subtab"
                >
                  <span>{label}</span>
                  {badge && (
                    <span style={{ fontSize: 10, fontWeight: 700, padding: '1px 6px', borderRadius: 999, background: 'var(--fno-subtle)', border: '1px solid var(--fno)', color: 'var(--fno-fg)' }}>
                      {badge}
                    </span>
                  )}
                </button>
              ))}
            </nav>

            {fnoSubTab === 'settings' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <FnoSettingsPanel
                  config={fnoEngine?.fnoConfig ?? DEFAULT_FNO_CONFIG}
                  sizing={fnoEngine?.sizing ?? { mode: 'FIXED_BUDGET', budget: 10000, fixedQty: 1, riskPct: 1 }}
                  limits={fnoEngine?.limits ?? { maxSpendPerTrade: 10000, maxDeployed: 50000, dailyLossLimitPct: 2 }}
                  tradeSide={fnoEngine?.auto.tradeSide ?? 'BOTH'}
                  autoUniverseState={state?.fno?.autoUniverse ?? null}
                  onSaved={() => refresh()}
                  onToast={showToast}
                />
                <AutoPilot engine="fno" hideStrategyLab remoteModels={remoteModels} onToast={showToast} />
              </div>
            )}

            {fnoSubTab === 'chain' && (
              <FnoChainDesk
                instrument={fnoInstrument}
                underlyings={fnoUnderlyings}
                autoPickedSymbols={state?.fno?.autoUniverse?.picks.map((p) => p.symbol) ?? []}
                plans={fnoPlans}
                marketAsOf={marketFno?.asOf ?? null}
                marketError={marketFnoError}
                now={now}
                analyzeResults={fnoResults}
                onAnalyze={(sym) => void handleFnoAnalyze(sym)}
              />
            )}

            {fnoSubTab === 'positions' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <TradeBlotter
                  engine="fno"
                  engineMode={fnoEngine?.mode}
                  positions={fnoEngine?.positions ?? []}
                  realisedToday={fnoEngine?.pnl.realised ?? 0}
                  unrealised={fnoEngine?.pnl.unrealised ?? 0}
                  liveLedger={fnoEngine?.liveLedger}
                  paperLedger={fnoEngine?.paperLedger}
                  now={now}
                  onExit={(id) => void handleExitPosition('fno', id)}
                  onResolve={(p) => setResolving(p)}
                />
                {renderSignalsAndBreakers(fnoEngine, 'fno')}
              </div>
            )}

            {fnoSubTab === 'lab' && (
              <StrategyLab mode={fnoEngine?.mode ?? 'PAPER'} records={strategyRecords.fno} onToast={showToast} />
            )}
          </div>
        )}
      </main>}

      {/* Native <dialog> — Kill Switch (supports Global LIVE_ONLY / ALL or Single Engine) */}
      <dialog ref={killDialogRef} className="tf-dialog tf-dialog--danger" aria-labelledby={killTitleId}>
        <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <h1 id={killTitleId} style={{ margin: 0, fontSize: 16.5, fontWeight: 800, color: 'var(--danger)' }}>
            {killTarget === 'global'
              ? 'Stop trading'
              : `Stop trading: ${killTarget === 'fno' ? 'F&O only' : 'stocks only'}`}
          </h1>

          <p style={{ margin: 0, fontSize: 12.5, color: 'var(--fg-secondary)' }}>
            {killTarget === 'global'
              ? 'Choose what to stop, then how.'
              : `Only ${killTarget === 'fno' ? 'F&O' : 'stock'} trading stops. The other engine keeps running.`}
          </p>

          {killTarget === 'global' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 8, border: `1px solid ${globalKillScope === 'LIVE_ONLY' ? 'var(--danger)' : 'var(--line)'}`, background: 'var(--panel-subtle)', cursor: 'pointer', fontSize: 12 }}>
                <input type="radio" name="kill-scope" checked={globalKillScope === 'LIVE_ONLY'} onChange={() => setGlobalKillScope('LIVE_ONLY')} />
                <span><strong>Real money only (recommended).</strong> Paper trading keeps running.</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 8, border: `1px solid ${globalKillScope === 'ALL' ? 'var(--danger)' : 'var(--line)'}`, background: 'var(--panel-subtle)', cursor: 'pointer', fontSize: 12 }}>
                <input type="radio" name="kill-scope" checked={globalKillScope === 'ALL'} onChange={() => setGlobalKillScope('ALL')} />
                <span><strong>Everything.</strong> Stocks and F&amp;O, real money and paper.</span>
              </label>
            </div>
          )}

          {killError && (
            <div role="alert" style={{ padding: '9px 12px', borderRadius: 7, background: 'var(--danger)', color: '#ffffff', fontSize: 12, fontWeight: 700 }}>
              {killError}
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <button
              type="button"
              disabled={killPending !== null}
              onClick={() => void executeKill('SOFT')}
              style={{ padding: '10px 12px', borderRadius: 8, border: '1px solid var(--warn)', background: 'var(--warn-subtle)', color: 'var(--warn-fg)', textAlign: 'left', fontWeight: 700, cursor: 'pointer' }}
            >
              {killPending === 'SOFT' ? 'Stopping…' : 'Stop new trades. Open trades keep their stop and target.'}
            </button>
            <button
              type="button"
              disabled={killPending !== null}
              onClick={() => void executeKill('HARD')}
              style={{ padding: '10px 12px', borderRadius: 8, border: '1px solid var(--danger)', background: 'var(--danger-subtle)', color: 'var(--danger-fg)', textAlign: 'left', fontWeight: 700, cursor: 'pointer' }}
            >
              {killPending === 'HARD' ? 'Closing…' : 'Stop and close every open trade now, and cancel waiting orders.'}
            </button>
            <button
              type="button"
              disabled={killPending !== null}
              onClick={() => void executeKill('NUCLEAR')}
              style={{ padding: '10px 12px', borderRadius: 8, border: 'none', background: 'var(--danger)', color: '#ffffff', textAlign: 'left', fontWeight: 800, cursor: 'pointer' }}
            >
              {killPending === 'NUCLEAR' ? 'Closing and locking…' : 'Close everything and also switch off trading at Upstox.'}
            </button>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button
              type="button"
              autoFocus
              onClick={() => killDialogRef.current?.close()}
              style={{ padding: '8px 14px', borderRadius: 7, border: '1px solid var(--line-strong)', background: 'var(--panel-subtle)', color: 'var(--fg)', fontWeight: 700, cursor: 'pointer' }}
            >
              Cancel
            </button>
          </div>
        </div>
      </dialog>

      {/* Native <dialog> — Breakout AI Breakdown */}
      <dialog ref={deepDialogRef} className="tf-dialog tf-dialog--wide" aria-labelledby={deepTitleId}>
        {deepStock && (
          <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h1 id={deepTitleId} style={{ margin: 0, fontSize: 17, fontWeight: 800 }}>
                {deepStock.symbol} <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--muted)' }}>{deepStock.name}</span>
              </h1>
              <Pill color="var(--ok)">SCORE {deepStock.score}/100</Pill>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8, textAlign: 'center' }}>
              <div style={{ background: 'var(--panel-subtle)', border: '1px solid var(--line)', padding: 8, borderRadius: 7 }}>
                <div style={{ fontSize: 10, color: 'var(--muted)' }}>ENTRY</div>
                <div className="mono" style={{ fontWeight: 800 }}>₹{deepStock.tradeSetup.entry.toFixed(2)}</div>
              </div>
              <div style={{ background: 'var(--danger-subtle)', border: '1px solid var(--danger)', padding: 8, borderRadius: 7 }}>
                <div style={{ fontSize: 10, color: 'var(--danger-fg)' }}>STOP LOSS</div>
                <div className="mono" style={{ fontWeight: 800, color: 'var(--danger-fg)' }}>₹{deepStock.tradeSetup.stopLoss.toFixed(2)}</div>
              </div>
              <div style={{ background: 'var(--ok-subtle)', border: '1px solid var(--ok)', padding: 8, borderRadius: 7 }}>
                <div style={{ fontSize: 10, color: 'var(--ok-fg)' }}>TARGET 1</div>
                <div className="mono" style={{ fontWeight: 800, color: 'var(--ok-fg)' }}>₹{deepStock.tradeSetup.target1.toFixed(2)}</div>
              </div>
              <div style={{ background: 'var(--ok-subtle)', border: '1px solid var(--ok)', padding: 8, borderRadius: 7 }}>
                <div style={{ fontSize: 10, color: 'var(--ok-fg)' }}>TARGET 2</div>
                <div className="mono" style={{ fontWeight: 800, color: 'var(--ok-fg)' }}>₹{deepStock.tradeSetup.target2.toFixed(2)}</div>
              </div>
            </div>

            {deepLoading ? (
              <Note>Running 3-model AI consensus evaluation…</Note>
            ) : deepError ? (
              <Note kind="danger">Analysis failed: {deepError}</Note>
            ) : deepVotes ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {deepVotes.map((v, i) => (
                  <div
                    key={i}
                    style={{
                      background: 'var(--panel-subtle)',
                      border: '1px solid var(--line)',
                      borderLeft: `3px solid ${v.verdict === 'CONFIRM' ? 'var(--ok)' : 'var(--warn)'}`,
                      borderRadius: 8,
                      padding: '8px 12px',
                      fontSize: 12,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700 }}>
                      <span>{v.model}</span>
                      <span style={{ color: v.verdict === 'CONFIRM' ? 'var(--ok)' : 'var(--warn)' }}>
                        {v.verdict} ({v.confidence}%)
                      </span>
                    </div>
                    <div style={{ color: 'var(--fg-secondary)', marginTop: 3 }}>{v.rationale}</div>
                  </div>
                ))}
              </div>
            ) : null}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                onClick={() => {
                  const sym = deepStock.symbol;
                  deepDialogRef.current?.close();
                  handleSelectStockForAnalysis(sym);
                }}
                style={{ padding: '8px 14px', borderRadius: 7, border: '1px solid var(--accent)', background: 'var(--accent-subtle)', color: 'var(--accent-fg)', fontWeight: 700, cursor: 'pointer' }}
              >
                Open Deep Chart
              </button>
              <button
                type="button"
                autoFocus
                onClick={() => deepDialogRef.current?.close()}
                style={{ padding: '8px 16px', borderRadius: 7, border: 'none', background: 'var(--accent)', color: '#ffffff', fontWeight: 750, cursor: 'pointer' }}
              >
                Close
              </button>
            </div>
          </div>
        )}
      </dialog>

      {/* Native <dialog> — Orphaned Position Resolver */}
      {resolving && <OrphanResolver position={resolving} onClose={() => setResolving(null)} onDone={showToast} />}
    </>
  );
}
