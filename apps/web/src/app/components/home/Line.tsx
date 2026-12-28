'use client';

import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { DAY_END_MIN, DAY_START_MIN, STATIONS, boardAt, doneBy, phasesOf, resultsOf, stoppedAt, type Phase } from '@/lib/home/flow';
import { HOLD_MS, endOf, launchIn, newPlayer, paceOf, step, wakeIn, type Flight } from '@/lib/home/player';
import type { Candidate, Station, Story } from '@/lib/home/view';
import { captionOf, clock, isRunning, money, nowWords, onTrack, price, resultOf, shortName, stampOf, stopWords, tone } from './format.ts';

const NAME: Record<Station, string> = { found: 'Found', rules: 'Rules', claude: 'Claude', order: 'Order', trade: 'Trade' };
const SHORT_LABEL: Record<Station, string> = { found: 'FOUND', rules: 'RULES', claude: 'CLAUDE AI', order: 'ORDER', trade: 'TRADE' };
const STATION_COLOR: Record<Station, string> = {
  found: '#38bdf8',
  rules: '#fbbf24',
  claude: '#a78bfa',
  order: '#60a5fa',
  trade: '#34d399',
};
const ICON: Record<Station, string> = {
  found: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.5 15.5 20 20',
  rules: 'M5 7l2 2 3-4M5 16l2 2 3-4M13 7h6M13 16h6',
  claude: 'M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M18 6l-2.5 2.5M8.5 15.5 6 18',
  order: 'M4 12l16-7-6 15-3-6z',
  trade: 'M4 17l5-6 4 3 7-9M15 5h5v5',
};

const seconds = (ms: number): string => new Date(ms).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata' });
const minuteOf = (ms: number): number => Math.floor(((ms + 330 * 60_000) % 86_400_000) / 60_000);
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const easeOutCubic = (t: number): number => 1 - Math.pow(1 - t, 3);

type RibbonFilter = 'all' | 'trades' | 'replans' | 'refused';

interface Pt { x: number; y: number }

function cubicPt(p0: Pt, p1: Pt, p2: Pt, p3: Pt, t: number): Pt {
  const mt = 1 - t;
  return {
    x: mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x,
    y: mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y,
  };
}

interface HitOrb {
  x: number;
  y: number;
  r: number;
  story: Story;
  label: string;
}

interface HitStation {
  x: number;
  y: number;
  r: number;
  station: Station;
}

const useMedia = (query: string): boolean => {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const read = () => setOn(mq.matches);
    read();
    mq.addEventListener('change', read);
    return () => mq.removeEventListener('change', read);
  }, [query]);
  return on;
};

/**
 * Neural Flow River + Live Hero Telemetry Deck.
 *
 * Replaces static horizontal rows with a 60fps interactive Sankey particle funnel:
 *   299 watched -> Found -> Rules -> Claude AI (orbital neural core + golden pullback arc) -> Order -> Trade
 * with downward refusal collector streams so rejected setups peel off gracefully
 * without leaving dead space. Every orb, station node, and stock chip is interactive.
 */
export default function Line({ stories, candidates, pick, watching, market, idle, asOf, stale }: {
  /** Every good setup of the day, oldest first. */
  stories: Story[];
  candidates: Candidate[];
  /** Tapped in the list below; `n` changes on every tap so the same one runs again. */
  pick: { id: string; n: number } | null;
  watching: number;
  market: { open: boolean; label: string };
  idle: { title: string; line: string };
  /** When these numbers were read, and whether they stopped arriving. */
  asOf: number;
  stale: boolean;
}) {
  const reduced = useMedia('(prefers-reduced-motion: reduce)');
  const box = useRef<HTMLElement | null>(null);
  const canvasWrap = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const expand = useRef<HTMLButtonElement | null>(null);

  const total = stories.length;
  const [p, act] = useReducer(step, undefined, newPlayer);
  const [visible, setVisible] = useState(true);
  const [wide, setWide] = useState(false);
  const [list, setList] = useState<Station | null>(null);
  const [asked, setAsked] = useState<Candidate | null>(null);
  const [ribbonFilter, setRibbonFilter] = useState<RibbonFilter>('all');
  const [hoverTip, setHoverTip] = useState<{ x: number; y: number; title: string; sub: string; tone: string } | null>(null);
  const [canvasCursor, setCanvasCursor] = useState<'default' | 'pointer'>('default');

  const seen = useRef<Map<string, string> | null>(null);
  const hitOrbsRef = useRef<HitOrb[]>([]);
  const hitStationsRef = useRef<HitStation[]>([]);
  const trailsRef = useRef<Map<string, Pt[]>>(new Map());
  const hoveredOrbIdRef = useRef<string | null>(null);
  const hoveredStationRef = useRef<Station | null>(null);

  const by = useMemo(() => new Map(stories.map((s) => [s.id, s])), [stories]);
  /** Where the stock stands now; its way there is replayed only on the button. */
  const show = useCallback((id: string) => {
    const s = by.get(id);
    if (!s) return;
    setList(null);
    setAsked(null);
    act({ do: 'hold', id, phase: endOf(s), now: Date.now() });
  }, [by]);
  const replayStock = (id: string): void => { setList(null); setAsked(null); act({ do: 'tap', id, now: Date.now() }); };
  const goLive = (): void => { setList(null); setAsked(null); act({ do: 'live' }); };

  /** The ticket the telemetry card belongs to: focused flight, first flight, or latest launched. */
  const flight = p.flights.find((f) => f.id === p.focus && by.has(f.id)) ?? p.flights.find((f) => by.has(f.id)) ?? null;
  const tapped = flight?.kind === 'tapped';
  const hero = flight ? by.get(flight.id)! : null;
  /** Live: the whole day so far counts, and the card shows what is running before what is over. */
  const done = p.replay ? p.launched : total;
  const inPlay = p.replay ? undefined : stories.findLast((s) => s.order.step === 'CHECKING') ?? stories.findLast((s) => s.order.step === 'WAITING') ?? stories.findLast((s) => s.trade?.open);
  const story = hero ?? inPlay ?? stories[done - 1] ?? null;
  const phases = useMemo(() => (story ? phasesOf(story) : []), [story]);
  const phaseAt = flight ? Math.min(flight.phase, phases.length - 1) : story ? endOf(story) : 0;
  const phase: Phase = phases[phaseAt] ?? 'found';
  const pace = paceOf(p);
  const live = !p.replay && !tapped;
  const running = p.playing && visible;
  const told = reduced || !flight || flight.told;
  const beat = `${story?.id}:${phase}`;

  // Player clock
  useEffect(() => {
    if (!running) return;
    const now = Date.now();
    const wake = wakeIn(p, by, now);
    const launch = launchIn(p, stories, now);
    const timers = [
      ...(wake !== null ? [setTimeout(() => act({ do: 'tick', now: Date.now(), by }), wake)] : []),
      ...(launch !== null ? [setTimeout(() => act({ do: 'launch', story: stories[p.launched]!, now: Date.now() }), launch)] : []),
    ];
    return () => timers.forEach(clearTimeout);
  }, [running, p, by, stories]);
  useEffect(() => { if (visible) act({ do: 'resume', now: Date.now() }); }, [visible]);

  // Live updates to stories (fills / closes)
  useEffect(() => {
    const before = seen.current;
    seen.current = new Map(stories.map((s) => [s.id, stampOf(s)]));
    if (!before || p.replay || p.flights.some((f) => f.kind === 'tapped')) return;
    const fresh = stories.filter((s) => !before.has(s.id));
    const changed = stories.filter((s) => before.has(s.id) && before.get(s.id) !== stampOf(s));
    if (fresh.length > 0) act({ do: 'arrive', stories: fresh, now: Date.now(), asOf });
    if (changed.length > 0) act({ do: 'again', stories: changed, now: Date.now() });
  }, [stories, p.replay, p.flights, asOf]);

  const picked = useRef(0);
  useEffect(() => {
    if (!pick || picked.current === pick.n) return;
    picked.current = pick.n;
    show(pick.id);
  }, [pick, show]);

  useEffect(() => {
    const el = box.current;
    if (!el || !('IntersectionObserver' in window)) return;
    const io = new IntersectionObserver(([e]) => setVisible(e?.isIntersecting ?? true), { threshold: 0.08 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!wide) return;
    const before = document.body.style.overflow;
    const button = expand.current;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setWide(false); };
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', key);
    return () => { document.body.style.overflow = before; window.removeEventListener('keydown', key); button?.focus(); };
  }, [wide]);

  // ── Board tallies ──
  const boardTime = done >= total ? null : stories[done - 1]?.at ?? null;
  const board = useMemo(() => {
    const travelling = new Map(p.flights.filter((f) => f.kind === 'run').map((f) => [f.id, f]));
    const rest = stories.slice(0, done).filter((s) => !travelling.has(s.id));
    const b = boardAt(rest, rest.length, boardTime);
    for (const f of travelling.values()) {
      const s = by.get(f.id);
      if (s) {
        for (const x of phasesOf(s).slice(0, f.phase + 1)) {
          if (x === 'out') b.stopped[s.stoppedAt!] += 1;
          else b.reached[x] += 1;
        }
      }
    }
    return b;
  }, [stories, by, done, p.flights, boardTime]);

  const held = live ? candidates.filter((c) => c.why !== null) : [];
  const ready = live ? candidates.filter((c) => c.why === null) : [];
  const here: Record<Station, number> = {
    found: ready.length,
    rules: held.length,
    claude: board.checking.length,
    order: board.waiting.length,
    trade: board.open.length,
  };
  const closedPnl = board.closed.reduce((a, s) => a + (s.trade?.pnl ?? 0), 0);
  const nowMin = done === 0 ? DAY_START_MIN : clamp(minuteOf(boardTime ?? stories.at(-1)!.at), DAY_START_MIN, DAY_END_MIN);
  const timeText = `${String(Math.floor(nowMin / 60)).padStart(2, '0')}:${String(nowMin % 60).padStart(2, '0')}`;

  // Recent stories visible on the river + interactive stock ribbon
  const launchedStories = useMemo(() => stories.slice(0, done), [stories, done]);
  const ribbonStories = useMemo(() => {
    const listRev = [...launchedStories].reverse();
    const filtered = listRev.filter((s) => {
      if (ribbonFilter === 'trades') return s.trade !== null || s.order.step === 'WAITING';
      if (ribbonFilter === 'replans') return Boolean(s.review?.replanned || s.rule?.retry);
      if (ribbonFilter === 'refused') return s.stoppedAt !== null;
      return true;
    });
    return filtered.slice(0, 14);
  }, [launchedStories, ribbonFilter]);

  // Day timeline event ticks
  const timelineTicks = useMemo(() => {
    const span = DAY_END_MIN - DAY_START_MIN;
    const buckets = new Map<number, 'trade' | 'order' | 'setup'>();
    for (const s of stories) {
      const m = clamp(minuteOf(s.at), DAY_START_MIN, DAY_END_MIN);
      const b = Math.round((m - DAY_START_MIN) / 3) * 3;
      const prev = buckets.get(b);
      const kind: 'trade' | 'order' | 'setup' = s.trade ? 'trade' : !s.stoppedAt || s.stoppedAt === 'order' ? 'order' : 'setup';
      if (!prev || kind === 'trade' || (kind === 'order' && prev === 'setup')) buckets.set(b, kind);
    }
    return [...buckets.entries()].map(([offsetMin, kind]) => ({
      key: offsetMin,
      pos: clamp(offsetMin / span, 0, 1),
      kind,
    }));
  }, [stories]);

  // Focus Telemetry Card badge & price data
  const focusBadge = useMemo((): { label: string; tone: 'ok' | 'no' | 'wait' | 'ai' | 'idle' } => {
    if (asked) return asked.why ? { label: 'RULE HOLD', tone: 'wait' } : { label: 'READY FOR CLAUDE', tone: 'ai' };
    if (!story) return market.open ? { label: 'SCANNING LIVE', tone: 'ok' } : { label: 'MARKET CLOSED', tone: 'idle' };
    if (phase === 'found') return { label: 'SIGNAL FOUND', tone: 'wait' };
    if (phase === 'rules') return story.rule ? (story.rule.retry ? { label: 'PULLBACK RE-PLAN', tone: 'ai' } : { label: 'BLOCKED BY RULE', tone: 'no' }) : { label: 'RULES PASSED', tone: 'ok' };
    if (phase === 'claude') {
      if (!told) return { label: 'CLAUDE ANALYZING', tone: 'ai' };
      if (story.review?.verdict === 'CONFIRM') return { label: story.review.replanned ? 'CLAUDE RE-PLANNED' : 'CLAUDE APPROVED', tone: 'ok' };
      return { label: 'CLAUDE REFUSED', tone: 'no' };
    }
    if (phase === 'out') return { label: 'NO TRADE', tone: 'no' };
    if (phase === 'order') {
      if (!told) return { label: 'SENDING ORDER', tone: 'wait' };
      if (story.order.step === 'FILLED') return { label: 'ORDER FILLED', tone: 'ok' };
      if (story.order.step === 'WAITING') return { label: 'WAITING FOR PRICE', tone: 'wait' };
      return { label: 'ORDER STOPPED', tone: 'no' };
    }
    if (story.trade?.open) return { label: 'LIVE POSITION', tone: story.trade.pnl >= 0 ? 'ok' : 'no' };
    return { label: (story.trade?.pnl ?? 0) >= 0 ? 'CLOSED PROFIT' : 'CLOSED LOSS', tone: (story.trade?.pnl ?? 0) >= 0 ? 'ok' : 'no' };
  }, [asked, story, phase, told, market.open]);

  const activePrices = asked
    ? {
        side: asked.side, symbol: asked.symbol, entry: asked.entry, stop: asked.stop, target: asked.target,
        strategy: `Quality ${asked.quality}`, at: null as number | null, pnl: null as number | null,
        livePrice: null as number | null, replanned: false,
      }
    : story
      ? {
          side: story.side, symbol: story.symbol, entry: story.entry, stop: story.stop, target: story.target,
          strategy: story.strategy, at: story.at, pnl: story.trade ? story.trade.pnl : null,
          livePrice: story.trade ? story.trade.price : story.order.price,
          replanned: Boolean(story.review?.replanned),
        }
      : null;

  const activeRR = useMemo(() => {
    if (!activePrices) return null;
    const risk = Math.abs(activePrices.entry - activePrices.stop);
    const rew = Math.abs(activePrices.target - activePrices.entry);
    if (!(risk > 0) || !(rew > 0)) return null;
    return (rew / risk).toFixed(2);
  }, [activePrices]);

  const caption = asked
    ? { title: asked.why ?? 'Ready for Claude', line: `${asked.symbol}, quality ${asked.quality}. Entry ${price(asked.entry)}, stop ${price(asked.stop)}, target ${price(asked.target)}.` }
    : story ? captionOf(story, phase, told) : idle;

  const refused = list ? stoppedAt(stories, done, list) : [];
  const rows: Story[] = list === 'found' ? stories.slice(0, done).reverse()
    : list === 'trade' ? [...board.open, ...board.closed].sort((x, y) => y.at - x.at)
      : list === 'order' ? [...board.waiting, ...refused]
        : list === 'claude' ? [...board.checking, ...refused] : refused;
  const nowCands = list === 'found' ? ready : list === 'rules' ? held : [];
  const LIST_TITLE: Record<Station, string> = {
    found: 'Good stocks found',
    rules: 'Refused by a rule',
    claude: 'Refused at Claude',
    order: 'Orders without a trade',
    trade: 'Trades',
  };

  // ──────────────────────── 60fps Neural Flow River Canvas Engine ────────────────────────
  const renderStateRef = useRef({
    board,
    here,
    flights: p.flights,
    by,
    launchedStories,
    focusId: story?.id ?? null,
    pace,
    marketOpen: market.open,
    watching,
    reduced,
    list,
    playing: p.playing,
  });
  renderStateRef.current = {
    board,
    here,
    flights: p.flights,
    by,
    launchedStories,
    focusId: story?.id ?? null,
    pace,
    marketOpen: market.open,
    watching,
    reduced,
    list,
    playing: p.playing,
  };

  const drawFrame = useCallback((nowPerf: number) => {
    const canvas = canvasRef.current;
    const wrap = canvasWrap.current;
    if (!canvas || !wrap) return;
    const rect = wrap.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 20) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.round(rect.width * dpr);
    const targetH = Math.round(rect.height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = rect.width;
    const h = rect.height;
    const compact = w < 520;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const st = renderStateRef.current;
    const nowEpoch = Date.now();
    const yMain = h * 0.44;
    const yDrop = h * 0.85;
    const xs = [w * 0.11, w * 0.305, w * 0.51, w * 0.72, w * 0.89];
    const speedScale = st.reduced ? 0 : (st.pace < 1 ? 2.4 : 1);

    // Compute dynamic funnel widths based on real day counts
    const fTotal = Math.max(1, st.board.reached.found);
    const pipeRatio = (n: number) => 5 + Math.pow(clamp(n / fTotal, 0, 1), 0.55) * (compact ? 10 : 16);
    const pipeW = [
      pipeRatio(st.board.reached.rules || st.board.reached.found),
      pipeRatio(st.board.reached.claude || st.board.reached.rules * 0.8),
      pipeRatio(st.board.reached.order || Math.max(1, fTotal * 0.1)),
      pipeRatio(st.board.reached.trade || Math.max(1, fTotal * 0.06)),
    ];

    // 1. Ambient scanner micro-stream entering from left into Found (299 watched stocks)
    const particleCount = compact ? 10 : 18;
    const intakeSpeed = st.marketOpen ? 0.00034 : 0.00014;
    for (let k = 0; k < particleCount; k++) {
      const t = st.reduced ? (k / particleCount) : ((nowPerf * intakeSpeed * (speedScale || 1) + k / particleCount) % 1);
      const px = t * xs[0]!;
      const spread = (1 - t) * (compact ? 26 : 42);
      const py = yMain + Math.sin(k * 2.45 + t * 4.5) * spread;
      ctx.beginPath();
      ctx.arc(px, py, 1.8 + t * 1.1, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(56, 189, 248, ${(st.marketOpen ? 0.18 : 0.09) + t * (st.marketOpen ? 0.58 : 0.28)})`;
      ctx.fill();
    }

    // 2. Tapering glowing Sankey conduit pipes between the 5 stations
    for (let i = 0; i < 4; i++) {
      const cA = STATION_COLOR[STATIONS[i]!];
      const cB = STATION_COLOR[STATIONS[i + 1]!];
      const grad = ctx.createLinearGradient(xs[i]!, yMain, xs[i + 1]!, yMain);
      grad.addColorStop(0, `${cA}48`);
      grad.addColorStop(1, `${cB}48`);

      ctx.beginPath();
      ctx.moveTo(xs[i]!, yMain);
      ctx.lineTo(xs[i + 1]!, yMain);
      ctx.strokeStyle = grad;
      ctx.lineWidth = pipeW[i]!;
      ctx.lineCap = 'round';
      ctx.stroke();

      // Inner luminous flow filament
      ctx.beginPath();
      ctx.moveTo(xs[i]!, yMain);
      ctx.lineTo(xs[i + 1]!, yMain);
      ctx.strokeStyle = 'rgba(241, 245, 249, 0.24)';
      ctx.lineWidth = 2;
      ctx.setLineDash([7, 15]);
      ctx.lineDashOffset = st.reduced ? 0 : -(nowPerf * 0.042 * (speedScale || 1));
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 3. Golden Claude Pullback Re-Plan Arc (curving gracefully above Claude -> Order)
    const arcY = yMain - (compact ? 64 : 84);
    const hasActiveReplan = st.flights.some((f) => {
      const s = st.by.get(f.id);
      return s && (s.review?.replanned || s.rule?.retry);
    });
    ctx.beginPath();
    ctx.moveTo(xs[2]!, yMain - 24);
    ctx.bezierCurveTo((xs[2]! + xs[3]!) * 0.47, arcY, (xs[2]! + xs[3]!) * 0.56, arcY, xs[3]!, yMain - 14);
    ctx.strokeStyle = hasActiveReplan ? 'rgba(251, 191, 36, 0.65)' : 'rgba(251, 191, 36, 0.24)';
    ctx.lineWidth = hasActiveReplan ? 3.2 : 2.2;
    ctx.setLineDash([5, 7]);
    ctx.lineDashOffset = st.reduced ? 0 : -(nowPerf * 0.032 * (speedScale || 1));
    ctx.stroke();
    ctx.setLineDash([]);

    if (!compact) {
      ctx.font = '600 11.5px system-ui, -apple-system, sans-serif';
      ctx.fillStyle = hasActiveReplan ? 'rgba(253, 224, 71, 0.95)' : 'rgba(253, 224, 71, 0.62)';
      ctx.textAlign = 'center';
      ctx.fillText('↺ Pullback re-plan', (xs[2]! + xs[3]!) / 2, arcY + 12);
    }

    // 4. Downward coral refusal collector branches (Rules out, Claude out, Order out)
    const dropSpecs: Array<{ idx: number; station: 'rules' | 'claude' | 'order'; dx: number; count: number; label: string }> = [
      { idx: 1, station: 'rules', dx: compact ? 18 : 34, count: st.board.stopped.rules, label: 'rule out' },
      { idx: 2, station: 'claude', dx: compact ? 22 : 44, count: st.board.stopped.claude, label: 'Claude out' },
      { idx: 3, station: 'order', dx: compact ? 16 : 30, count: st.board.stopped.order, label: 'no fill' },
    ];
    for (const d of dropSpecs) {
      const sx = xs[d.idx]!;
      const ex = sx + d.dx;
      const activeDrop = st.flights.some((f) => {
        const s = st.by.get(f.id);
        return s && s.stoppedAt === d.station && phasesOf(s)[f.phase] === 'out';
      });
      ctx.beginPath();
      ctx.moveTo(sx, yMain + 22);
      ctx.bezierCurveTo(sx + d.dx * 0.3, yMain + (yDrop - yMain) * 0.45, ex - d.dx * 0.2, yDrop - 24, ex, yDrop);
      ctx.strokeStyle = activeDrop ? 'rgba(251, 113, 133, 0.65)' : d.count > 0 ? 'rgba(251, 113, 133, 0.25)' : 'rgba(148, 179, 214, 0.1)';
      ctx.lineWidth = activeDrop ? 3.2 : 2.2;
      ctx.stroke();

      // Collector dish pill at bottom of branch
      if (d.count > 0) {
        ctx.font = '600 11.5px system-ui, -apple-system, sans-serif';
        ctx.fillStyle = 'rgba(253, 164, 175, 0.85)';
        ctx.textAlign = 'center';
        ctx.fillText(w < 350 ? `${d.count} out` : `${d.count} ${d.label}`, ex, yDrop + 18);
      }
    }

    // 5. Five Station Nodes + Rotating Claude AI Neural Core
    const stationHits: HitStation[] = [];
    for (let i = 0; i < STATIONS.length; i++) {
      const xKey = STATIONS[i]!;
      const cx = xs[i]!;
      const cy = yMain;
      const isClaude = xKey === 'claude';
      const baseR = isClaude ? (compact ? 23 : 29) : (compact ? 19 : 24);
      const isBusy = st.flights.some((f) => {
        const s = st.by.get(f.id);
        if (!s) return false;
        const ph = phasesOf(s)[Math.min(f.phase, phasesOf(s).length - 1)];
        return ph === xKey;
      });
      const claudeThinking = isClaude && st.flights.some((f) => {
        const s = st.by.get(f.id);
        if (!s || f.told) return false;
        return phasesOf(s)[Math.min(f.phase, phasesOf(s).length - 1)] === 'claude';
      });
      const isHov = hoveredStationRef.current === xKey || st.list === xKey;
      const col = STATION_COLOR[xKey];

      stationHits.push({ x: cx, y: cy, r: baseR + 10, station: xKey });

      // Ambient halo
      const haloR = baseR * (isBusy || isHov ? 2.45 : 1.9);
      const halo = ctx.createRadialGradient(cx, cy, baseR * 0.25, cx, cy, haloR);
      halo.addColorStop(0, `${col}${isBusy || isHov ? '55' : '28'}`);
      halo.addColorStop(1, 'transparent');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(cx, cy, haloR, 0, Math.PI * 2);
      ctx.fill();

      // Rotating orbital rings around Claude AI core
      if (isClaude) {
        const spin = st.reduced ? 0 : nowPerf * (claudeThinking ? 0.0032 : 0.001) * (speedScale || 1);
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(spin);
        ctx.beginPath();
        ctx.arc(0, 0, baseR + 7, 0, Math.PI * 1.35);
        ctx.strokeStyle = claudeThinking ? 'rgba(233, 213, 255, 0.92)' : 'rgba(167, 139, 250, 0.45)';
        ctx.lineWidth = claudeThinking ? 2.6 : 1.7;
        ctx.lineCap = 'round';
        ctx.stroke();

        ctx.rotate(-spin * 1.85);
        ctx.beginPath();
        ctx.arc(0, 0, baseR + 12, 0.4, Math.PI * 0.95);
        ctx.strokeStyle = claudeThinking ? 'rgba(251, 191, 36, 0.78)' : 'rgba(56, 189, 248, 0.25)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
      }

      // Active breathing ring on any busy station
      if (isBusy && !st.reduced) {
        const wave = (nowPerf * 0.0014) % 1;
        ctx.beginPath();
        ctx.arc(cx, cy, baseR + wave * 18, 0, Math.PI * 2);
        ctx.strokeStyle = `${col}${Math.round((1 - wave) * 140).toString(16).padStart(2, '0')}`;
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      // Station disc
      ctx.beginPath();
      ctx.arc(cx, cy, baseR, 0, Math.PI * 2);
      const discGrad = ctx.createRadialGradient(cx - baseR * 0.3, cy - baseR * 0.3, 2, cx, cy, baseR);
      if (isBusy) {
        discGrad.addColorStop(0, '#ffffff');
        discGrad.addColorStop(0.35, col);
        discGrad.addColorStop(1, '#0b1628');
      } else {
        discGrad.addColorStop(0, '#1e324d');
        discGrad.addColorStop(1, '#0a1424');
      }
      ctx.fillStyle = discGrad;
      ctx.fill();
      ctx.lineWidth = isHov || isBusy ? 2.4 : 1.6;
      ctx.strokeStyle = isHov ? '#ffffff' : col;
      ctx.stroke();

      // Count inside node
      const countVal = st.board.reached[xKey];
      ctx.fillStyle = isBusy ? '#06101e' : '#f8fafc';
      ctx.font = `700 ${compact ? 12 : 14}px system-ui, -apple-system, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(countVal), cx, cy + 0.5);
      ctx.textBaseline = 'alphabetic';

      // Station label above node
      ctx.fillStyle = isBusy || isHov ? '#ffffff' : '#9eb3cc';
      ctx.font = `700 ${compact ? 10.5 : 11.5}px system-ui, -apple-system, sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(SHORT_LABEL[xKey], cx, cy - baseR - (isClaude ? 16 : 11));

      // Live standing badge (top-right of node)
      const liveHere = st.here[xKey];
      if (liveHere > 0) {
        const bx = cx + baseR * 0.72;
        const by = cy - baseR * 0.72;
        ctx.beginPath();
        ctx.arc(bx, by, 9.5, 0, Math.PI * 2);
        ctx.fillStyle = '#fbbf24';
        ctx.fill();
        ctx.strokeStyle = '#060d18';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.fillStyle = '#1b1202';
        ctx.font = '800 10.5px system-ui, -apple-system, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(liveHere), bx, by + 0.5);
        ctx.textBaseline = 'alphabetic';
      }
    }
    hitStationsRef.current = stationHits;

    // 6. Settled / Recent Resting Orbs (clickable on canvas so there is never an empty dead stage)
    const flyingIds = new Set(st.flights.map((f) => f.id));
    // What still runs always has its place, however long ago it was found.
    const settled = st.launchedStories.filter((s) => !flyingIds.has(s.id));
    const recentSettled = settled.filter((s, i) => i >= settled.length - 14 || isRunning(s));

    // Group settled items neatly by resting zone
    const dropBuckets: Record<'rules' | 'claude' | 'order', Story[]> = { rules: [], claude: [], order: [] };
    const waitingOrders: Story[] = [];
    const tradedStories: Story[] = [];

    for (const s of recentSettled) {
      if (s.stoppedAt) dropBuckets[s.stoppedAt].push(s);
      else if (s.trade) tradedStories.push(s);
      else if (s.order.step === 'WAITING') waitingOrders.push(s);
      else dropBuckets.order.push(s);
    }

    const orbHits: HitOrb[] = [];
    const drawOrb = (
      s: Story,
      pt: Pt,
      color: string,
      opts: { flying: boolean; focused: boolean; hovered: boolean; showPill: boolean; statusWord: string },
    ) => {
      const r = opts.focused ? 8.5 : opts.flying ? 7.5 : opts.hovered ? 7.5 : 5.5;
      orbHits.push({ x: pt.x, y: pt.y, r: r + 8, story: s, label: opts.statusWord });

      // Comet tail for flying orbs
      if (opts.flying && !st.reduced) {
        const trail = trailsRef.current.get(s.id) ?? [];
        trail.push({ x: pt.x, y: pt.y });
        if (trail.length > 14) trail.shift();
        trailsRef.current.set(s.id, trail);
        for (let j = 1; j < trail.length; j++) {
          const frac = j / trail.length;
          ctx.beginPath();
          ctx.moveTo(trail[j - 1]!.x, trail[j - 1]!.y);
          ctx.lineTo(trail[j]!.x, trail[j]!.y);
          ctx.strokeStyle = `${color}${Math.round(frac * 145).toString(16).padStart(2, '0')}`;
          ctx.lineWidth = frac * 6.5;
          ctx.lineCap = 'round';
          ctx.stroke();
        }
      }

      if (opts.focused || opts.hovered) {
        const pulse = st.reduced ? 0.5 : (Math.sin(nowPerf * 0.0065) + 1) * 0.5;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, r + 5 + pulse * 4, 0, Math.PI * 2);
        ctx.strokeStyle = opts.focused ? 'rgba(255, 255, 255, 0.85)' : 'rgba(255, 255, 255, 0.55)';
        ctx.lineWidth = 1.8;
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.shadowColor = color;
      ctx.shadowBlur = opts.focused || opts.flying ? 16 : 8;
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = '#060e1a';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      if (opts.showPill) {
        const sym = `${s.side === 'BUY' ? '▲' : '▼'} ${shortName(s)}`;
        const extra = s.trade ? ` ${money(s.trade.pnl)}` : '';
        const text = opts.focused || opts.flying ? `${sym}${extra}` : sym;
        ctx.font = `700 ${compact ? 11 : 12}px system-ui, -apple-system, sans-serif`;
        const tw = ctx.measureText(text).width + 16;
        const ph = 22;
        const bx = clamp(pt.x - tw / 2, 8, w - tw - 8);
        const above = pt.y > 54;
        const by = above ? pt.y - r - ph - 7 : pt.y + r + 8;

        ctx.fillStyle = opts.focused || opts.flying ? '#f8fafc' : 'rgba(11, 22, 40, 0.94)';
        ctx.strokeStyle = opts.focused || opts.flying ? color : 'rgba(148, 179, 214, 0.4)';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.roundRect(bx, by, tw, ph, 7);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = opts.focused || opts.flying ? '#071120' : '#f1f5f9';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, bx + tw / 2, by + ph / 2 + 0.5);
        ctx.textBaseline = 'alphabetic';
      }
    };

    // Draw docked refusal orbs along the collector bases
    for (const d of dropSpecs) {
      const bucket = dropBuckets[d.station].slice(-5);
      const baseX = xs[d.idx]! + d.dx;
      bucket.forEach((s, idx) => {
        const offset = (idx - (bucket.length - 1) / 2) * 16;
        const pt = { x: clamp(baseX + offset, 16, w - 16), y: yDrop - 2 };
        const focused = s.id === st.focusId;
        const hovered = s.id === hoveredOrbIdRef.current;
        drawOrb(s, pt, '#fb7185', {
          flying: false,
          focused,
          hovered,
          showPill: focused || hovered,
          statusWord: stopWords(s),
        });
      });
    }

    // Draw docked waiting orders orbiting gently near Order
    waitingOrders.slice(-4).forEach((s, idx) => {
      const ang = -Math.PI * 0.7 + idx * 0.55 + (st.reduced ? 0 : Math.sin(nowPerf * 0.002 + idx) * 0.12);
      const pt = { x: xs[3]! + Math.cos(ang) * 38, y: yMain + Math.sin(ang) * 34 };
      const focused = s.id === st.focusId;
      const hovered = s.id === hoveredOrbIdRef.current;
      drawOrb(s, pt, '#fbbf24', {
        flying: false,
        focused,
        hovered,
        showPill: focused || hovered || idx === waitingOrders.length - 1,
        statusWord: `Waiting at ${price(s.entry)}`,
      });
    });

    // Draw docked trades clustered around Trade node
    tradedStories.slice(-5).forEach((s, idx) => {
      const ang = -Math.PI * 0.5 + (idx - (Math.min(5, tradedStories.length) - 1) / 2) * 0.55;
      // Above the name of the stop, not on it.
      const dist = compact ? 50 : 58;
      const pt = { x: clamp(xs[4]! + Math.cos(ang) * dist * 0.72, 16, w - 16), y: clamp(yMain + Math.sin(ang) * dist, 38, yDrop - 16) };
      const focused = s.id === st.focusId;
      const hovered = s.id === hoveredOrbIdRef.current;
      const col = (s.trade?.pnl ?? 0) >= 0 ? '#34d399' : '#fb7185';
      drawOrb(s, pt, col, {
        flying: false,
        focused,
        hovered,
        showPill: focused || hovered || (st.flights.length === 0 && idx === Math.min(5, tradedStories.length) - 1),
        statusWord: s.trade ? `${s.trade.open ? 'Open' : 'Closed'} ${money(s.trade.pnl)}` : 'Trade',
      });
    });

    // 7. Actively Flying Tickets (smooth 60fps trajectory interpolation!)
    const activeIds = new Set<string>();
    for (const f of st.flights) {
      const s = st.by.get(f.id);
      if (!s) continue;
      activeIds.add(s.id);
      const all = phasesOf(s);
      const at = Math.min(f.phase, all.length - 1);
      const curPhase = all[at]!;
      const prevPhase = all[at - 1];
      const dur = Math.max(280, HOLD_MS[curPhase] * st.pace);
      const u = f.held || st.reduced ? 1 : clamp((nowEpoch - f.since) / dur, 0, 1);
      const travelT = easeOutCubic(clamp(u / 0.42, 0, 1));

      let pt: Pt;
      if (curPhase === 'out') {
        const stKey = s.stoppedAt ?? 'claude';
        const idx = STATIONS.indexOf(stKey);
        const sx = xs[idx]!;
        const dx = stKey === 'claude' ? (compact ? 22 : 44) : stKey === 'rules' ? (compact ? 18 : 34) : (compact ? 16 : 30);
        const ex = sx + dx;
        pt = cubicPt(
          { x: sx, y: yMain + 18 },
          { x: sx + dx * 0.3, y: yMain + (yDrop - yMain) * 0.45 },
          { x: ex - dx * 0.2, y: yDrop - 24 },
          { x: ex, y: yDrop - 2 },
          easeOutCubic(clamp(u / 0.72, 0, 1)),
        );
      } else if (curPhase === 'order' && prevPhase === 'claude' && (s.review?.replanned || s.rule?.retry)) {
        // Golden Pullback Re-Plan Upper Arc!
        pt = cubicPt(
          { x: xs[2]!, y: yMain - 24 },
          { x: (xs[2]! + xs[3]!) * 0.47, y: arcY },
          { x: (xs[2]! + xs[3]!) * 0.56, y: arcY },
          { x: xs[3]!, y: yMain },
          travelT,
        );
      } else if (curPhase === 'claude' && !f.told && u >= 0.36 && !st.reduced) {
        // Orbiting Claude AI Neural Core while thinking!
        const orbitAng = ((u - 0.36) / 0.64) * Math.PI * 2.4 - Math.PI / 2;
        const rOrbit = (compact ? 23 : 29) + 10;
        pt = { x: xs[2]! + Math.cos(orbitAng) * rOrbit, y: yMain + Math.sin(orbitAng) * rOrbit };
      } else {
        const toIdx = STATIONS.indexOf(curPhase);
        const fromX = prevPhase === undefined ? 10 : xs[STATIONS.indexOf(prevPhase as Station)]!;
        const toX = xs[toIdx]!;
        const bob = curPhase === 'order' && s.order.step === 'WAITING' && u > 0.42 && !st.reduced
          ? Math.sin(nowPerf * 0.005) * 5
          : 0;
        pt = { x: fromX + (toX - fromX) * travelT, y: yMain + bob };
      }

      const endStops = resultsOf(s, at, st.reduced || f.told, { time: clock(s.at), pnl: s.trade ? money(s.trade.pnl) : '' });
      const curColKey = curPhase === 'out' ? (s.stoppedAt ?? 'claude') : curPhase;
      const mark = endStops[curColKey].mark;
      const orbColor = curPhase === 'out' || (f.told && mark === 'no')
        ? '#fb7185'
        : curPhase === 'trade' || (f.told && mark === 'ok' && curPhase !== 'found')
          ? '#34d399'
          : curPhase === 'claude' && !f.told
            ? '#c084fc'
            : '#fbbf24';

      const focused = s.id === st.focusId;
      const hovered = s.id === hoveredOrbIdRef.current;
      const statusWord = nowWords(s, curPhase, st.reduced || f.told) || endStops[curColKey].word;
      drawOrb(s, pt, orbColor, {
        flying: true,
        focused,
        hovered,
        showPill: true,
        statusWord,
      });
    }

    // Prune stale comet trails
    for (const k of trailsRef.current.keys()) {
      if (!activeIds.has(k)) trailsRef.current.delete(k);
    }

    hitOrbsRef.current = orbHits;
  }, []);

  // Animation loop + ResizeObserver
  useEffect(() => {
    if (list) return;
    let raf = 0;
    const loop = (t: number) => {
      drawFrame(t);
      if (visible && !reduced) raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    const wrap = canvasWrap.current;
    const ro = wrap && 'ResizeObserver' in window ? new ResizeObserver(() => drawFrame(performance.now())) : null;
    if (ro && wrap) ro.observe(wrap);

    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
    };
  }, [drawFrame, visible, reduced, list, stories, done, p.flights, story?.id]);

  // Interactive canvas pointer handlers
  const handleCanvasMove = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    // Check orbs top-down (last drawn = top-most)
    let hitOrb: HitOrb | null = null;
    for (let i = hitOrbsRef.current.length - 1; i >= 0; i--) {
      const o = hitOrbsRef.current[i]!;
      if (Math.hypot(o.x - mx, o.y - my) <= o.r) { hitOrb = o; break; }
    }

    if (hitOrb) {
      hoveredOrbIdRef.current = hitOrb.story.id;
      hoveredStationRef.current = null;
      setCanvasCursor('pointer');
      const s = hitOrb.story;
      setHoverTip({
        x: clamp(mx + 14, 10, Math.max(10, rect.width - 210)),
        y: clamp(my - 46, 8, Math.max(8, rect.height - 54)),
        title: `${s.side === 'BUY' ? '▲' : '▼'} ${s.symbol} · ${clock(s.at)}`,
        sub: hitOrb.label || s.strategy,
        tone: s.trade ? (s.trade.pnl >= 0 ? 'ok' : 'no') : s.stoppedAt ? 'no' : 'wait',
      });
      if (reduced) drawFrame(performance.now());
      return;
    }

    hoveredOrbIdRef.current = null;
    const hitSt = hitStationsRef.current.find((stNode) => Math.hypot(stNode.x - mx, stNode.y - my) <= stNode.r) ?? null;
    if (hitSt) {
      hoveredStationRef.current = hitSt.station;
      setCanvasCursor('pointer');
      const out = hitSt.station === 'trade' ? board.closed.length : board.stopped[hitSt.station];
      setHoverTip({
        x: clamp(hitSt.x - 75, 10, Math.max(10, rect.width - 170)),
        y: clamp(hitSt.y + 34, 8, Math.max(8, rect.height - 54)),
        title: `${NAME[hitSt.station]} · ${board.reached[hitSt.station]}`,
        sub: out > 0 ? `Click to inspect ${out} ${hitSt.station === 'trade' ? 'closed' : 'out'}` : 'Click to inspect stage',
        tone: 'ai',
      });
      if (reduced) drawFrame(performance.now());
      return;
    }

    hoveredStationRef.current = null;
    setCanvasCursor('default');
    setHoverTip(null);
    if (reduced) drawFrame(performance.now());
  }, [board, drawFrame, reduced]);

  const handleCanvasLeave = useCallback(() => {
    hoveredOrbIdRef.current = null;
    hoveredStationRef.current = null;
    setCanvasCursor('default');
    setHoverTip(null);
  }, []);

  const handleCanvasClick = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    for (let i = hitOrbsRef.current.length - 1; i >= 0; i--) {
      const o = hitOrbsRef.current[i]!;
      if (Math.hypot(o.x - mx, o.y - my) <= o.r + 4) {
        show(o.story.id);
        return;
      }
    }
    const hitSt = hitStationsRef.current.find((stNode) => Math.hypot(stNode.x - mx, stNode.y - my) <= stNode.r + 4);
    if (hitSt) {
      setAsked(null);
      setList(list === hitSt.station ? null : hitSt.station);
    }
  }, [list, show]);

  // Price bar marker positions for the Hero Telemetry Deck
  const priceLadder = useMemo(() => {
    if (!activePrices) return null;
    const entryPct = onTrack(activePrices, activePrices.entry) * 100;
    const livePct = activePrices.livePrice !== null ? onTrack(activePrices, activePrices.livePrice) * 100 : null;
    return { entryPct, livePct };
  }, [activePrices]);

  return (
    <section
      ref={box}
      aria-label="Today's realtime trading river"
      className={`stage rv-stage ${wide ? 'is-wide' : ''} ${visible ? '' : 'is-paused'} ${reduced ? 'is-still' : ''} ${p.fast ? 'is-fast' : ''} tone-${focusBadge.tone}`}
      style={{ '--pace': pace } as React.CSSProperties}
    >
      <div className="stage-bg" aria-hidden />

      {/* Top Status & Quick Controls */}
      <div className="stage-top">
        <span className={`stage-pill ${live ? (market.open && !stale ? 'is-live' : '') : 'is-active'}`}>
          {tapped && story ? (
            <><i className="ln-live is-amber" />{flight.held ? 'Looking at' : 'Replay of'} <b>{story.symbol}</b></>
          ) : p.replay ? (
            <><i className="ln-live is-amber" />Replay of the day <b>{timeText}</b></>
          ) : stale ? <><i className="ln-live is-dim" />Not updating since {seconds(asOf)}</>
            : market.open ? <><i className="ln-live" />Live <b>{seconds(asOf)}</b></> : <><i className="ln-live is-dim" />{market.label}</>}
        </span>
        <div className="stage-top-right">
          {!list && total > 0 && <span className="stage-hint">Click any orb or node to inspect</span>}
          <button ref={expand} type="button" className="stage-expand" onClick={() => setWide(!wide)} aria-label={wide ? 'Close full screen' : 'Full screen'}>
            <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
              <path d={wide ? 'M8 3v5H3M12 3v5h5M8 17v-5H3M12 17v-5h5' : 'M3 8V3h5M17 8V3h-5M3 12v5h5M17 12v5h-5'} />
            </svg>
          </button>
        </div>
      </div>

      {/* Compact Accessible Station Bar (tap any station to drill down) */}
      <div className="rv-stations" role="group" aria-label="Pipeline stages">
        {STATIONS.map((x) => {
          const out = x === 'trade' ? board.closed.length : board.stopped[x];
          const isBusy = p.flights.some((f) => {
            const s = by.get(f.id);
            return s && phasesOf(s)[Math.min(f.phase, phasesOf(s).length - 1)] === x;
          });
          return (
            <button
              key={x}
              type="button"
              aria-expanded={list === x}
              onClick={() => { setAsked(null); setList(list === x ? null : x); }}
              className={`rv-st st-${x} ${isBusy ? 'is-busy' : ''} ${list === x ? 'is-open' : ''}`}
            >
              <span className="rv-st-head">
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={ICON[x]} /></svg>
                <strong>{NAME[x]}</strong>
                {here[x] > 0 && <i className="rv-st-live" aria-label={`${here[x]} active now`}>{here[x]}</i>}
              </span>
              <span className="rv-st-nums">
                <b>{board.reached[x]}</b>
                {out > 0 && <em className={x === 'trade' ? tone(closedPnl) : 'out'}>{out} {x === 'trade' ? 'closed' : 'out'}</em>}
              </span>
            </button>
          );
        })}
      </div>

      {/* Main View: Either Station Drill-Down Drawer OR 60fps Neural Flow River + Interactive Stock Ribbon */}
      {list ? (
        <div className="ln-list">
          <div>
            <h2>{LIST_TITLE[list]}</h2>
            <button type="button" onClick={() => setList(null)}>Back to river</button>
          </div>
          {rows.length + nowCands.length === 0 ? <p>None so far.</p> : (
            <ul>
              {nowCands.map((c) => (
                <li key={c.id}>
                  <button type="button" onClick={() => { setList(null); setAsked(c); }}>
                    <time>Now</time>
                    <span><strong>{c.symbol}</strong><small>{c.why ?? 'Ready for Claude'}</small></span>
                  </button>
                </li>
              ))}
              {rows.map((s) => (
                <li key={s.id}>
                  <button type="button" onClick={() => show(s.id)}>
                    <time>{clock(s.at)}</time>
                    <span><strong>{s.symbol}</strong><small>{s.trade ? s.trade.reason ?? 'Open now' : stopWords(s)}</small></span>
                    {s.trade && <em className={resultOf(s).tone}>{resultOf(s).text}</em>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <>
          {/* 60fps Interactive Neural Flow River Canvas */}
          <div ref={canvasWrap} className="rv-canvas-wrap">
            <canvas
              ref={canvasRef}
              className="rv-canvas"
              style={{ cursor: canvasCursor }}
              onPointerMove={handleCanvasMove}
              onPointerLeave={handleCanvasLeave}
              onClick={handleCanvasClick}
            />
            {hoverTip && (
              <div className={`rv-tooltip is-${hoverTip.tone}`} style={{ left: hoverTip.x, top: hoverTip.y }}>
                <strong>{hoverTip.title}</strong>
                <span>{hoverTip.sub}</span>
              </div>
            )}
          </div>

          {/* Interactive Stock Ribbon: tap a recent stock to see where it stands, filtered by outcome */}
          {launchedStories.length > 0 && (
            <div className="rv-ribbon-bar">
              <div className="rv-filters" role="group" aria-label="Filter recent stocks">
                {([
                  ['all', 'All'],
                  ['trades', 'Trades'],
                  ['replans', 'Re-Plans'],
                  ['refused', 'Refused'],
                ] as const).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={ribbonFilter === key}
                    onClick={() => setRibbonFilter(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="rv-chips" aria-label="Tap a stock to see where it stands">
                {ribbonStories.length === 0 ? (
                  <span className="rv-chips-empty">No stocks in this filter yet.</span>
                ) : ribbonStories.map((s) => {
                  const res = resultOf(s);
                  const active = s.id === story?.id && !asked;
                  const isReplan = Boolean(s.review?.replanned || s.rule?.retry);
                  return (
                    <button
                      key={s.id}
                      type="button"
                      className={`rv-chip ${active ? 'is-active' : ''} tone-${res.tone}`}
                      onClick={() => show(s.id)}
                    >
                      <i className={s.side === 'BUY' ? 'up' : 'down'} aria-hidden>{s.side === 'BUY' ? '▲' : '▼'}</i>
                      <span>{shortName(s)}</span>
                      {isReplan && <b className="rv-replan-tag" title="Claude Re-Plan">↺</b>}
                      <em className={res.tone}>{res.text}</em>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Hero Telemetry Deck */}
          <div className={`stage-caption tone-${focusBadge.tone}`} aria-live="off">
            <div className="stage-cap-meta">
              <em className={`stage-badge is-${focusBadge.tone}`}>{focusBadge.label}</em>
              {activePrices && (
                <span className="stage-cap-who">
                  <i className={activePrices.side === 'BUY' ? 'up' : 'down'} aria-hidden>{activePrices.side === 'BUY' ? '▲' : '▼'}</i>
                  <b>{activePrices.symbol}</b>
                  {activePrices.at !== null && <time>{clock(activePrices.at)}</time>}
                  {activePrices.strategy && <small>{activePrices.strategy}</small>}
                  {activePrices.replanned && <small className="is-gold">↺ Claude Re-Plan</small>}
                </span>
              )}
            </div>

            <div className="stage-cap-body" key={`${beat}:${told}:${asked?.id ?? ''}`}>
              <div className="stage-cap-copy">
                <h2>{caption.title}</h2>
                <p>{caption.line}</p>

                {/* Visual Stop -> Entry -> Target Price Bar */}
                {activePrices && priceLadder && (
                  <div className="rv-ladder" role="img" aria-label={`Stop ${price(activePrices.stop)}, Entry ${price(activePrices.entry)}, Target ${price(activePrices.target)}`}>
                    <span className="rv-ladder-lbl is-sl">SL {price(activePrices.stop)}</span>
                    <div className="rv-ladder-track">
                      <i className="rv-ladder-entry" style={{ left: `${priceLadder.entryPct}%` }} title={`Entry ${price(activePrices.entry)}`} />
                      {priceLadder.livePct !== null && (
                        <>
                          <s
                            className={`rv-ladder-fill ${(activePrices.pnl ?? 0) >= 0 ? 'up' : 'down'}`}
                            style={{
                              left: `${Math.min(priceLadder.entryPct, priceLadder.livePct)}%`,
                              width: `${Math.abs(priceLadder.livePct - priceLadder.entryPct)}%`,
                            }}
                          />
                          <b className={`rv-ladder-now ${(activePrices.pnl ?? 0) >= 0 ? 'up' : 'down'}`} style={{ left: `${priceLadder.livePct}%` }} />
                        </>
                      )}
                    </div>
                    <span className="rv-ladder-lbl is-tg">TG {price(activePrices.target)}</span>
                  </div>
                )}
              </div>

              {activePrices && (
                <div className="stage-levels" aria-label="Trade levels">
                  <span><small>Entry</small><b>{price(activePrices.entry)}</b></span>
                  {activeRR && <span><small>R:R</small><b>1:{activeRR}</b></span>}
                  {activePrices.pnl !== null && (
                    <span className={`is-pnl ${tone(activePrices.pnl)}`}><small>P&amp;L</small><b>{money(activePrices.pnl)}</b></span>
                  )}
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* Live: only the way into a replay. In a replay: its controls and the way back. */}
      {!p.replay && (total > 0 || watching > 0) && (
        <div className="ln-day is-live">
          <span className="ln-speed is-text">{watching > 0 && <><i className="ln-watch-dot" aria-hidden />{watching} stocks watched</>}</span>
          {tapped && flight && <button type="button" className="ln-speed" onClick={() => replayStock(flight.id)}>Replay this stock</button>}
          {live && total > 0 && <button type="button" className="ln-speed" onClick={() => { setList(null); setAsked(null); act({ do: 'replay' }); }}>Replay the day</button>}
          {(tapped || asked) && <button type="button" className="ln-speed is-now" onClick={goLive}>Back to live</button>}
        </div>
      )}
      {p.replay && (
        <div className="ln-day">
          <button
            type="button"
            className="stage-step"
            onClick={() => act({ do: 'play', on: !p.playing || tapped, now: Date.now() })}
            aria-label={p.playing && !tapped ? 'Pause' : 'Play'}
          >
            <svg viewBox="0 0 20 20" width="16" height="16" fill="currentColor" aria-hidden>
              <path d={p.playing && !tapped ? 'M5 3.5h3.5v13H5zM11.5 3.5H15v13h-3.5z' : 'M6 3.5l11 6.5-11 6.5z'} />
            </svg>
          </button>
          <span className="ln-clock">{timeText}</span>
          <div className="ln-time" style={{ '--gone': (nowMin - DAY_START_MIN) / (DAY_END_MIN - DAY_START_MIN) } as React.CSSProperties}>
            <div className="ln-ticks" aria-hidden>
              {timelineTicks.map((t) => (
                <s key={t.key} className={`is-${t.kind}`} style={{ left: `${t.pos * 100}%` }} />
              ))}
            </div>
            <i />
            <input
              type="range"
              min={DAY_START_MIN}
              max={DAY_END_MIN}
              value={nowMin}
              aria-label="Time of the day"
              aria-valuetext={timeText}
              onChange={(e) => {
                const min = Number(e.target.value);
                setList(null);
                setAsked(null);
                const midnight = Math.floor((stories[0]!.at + 330 * 60_000) / 86_400_000) * 86_400_000 - 330 * 60_000;
                act({ do: 'seek', launched: doneBy(stories, midnight + (min + 1) * 60_000 - 1) });
              }}
            />
          </div>
          <button type="button" className="ln-speed" aria-pressed={p.fast} aria-label="Five times faster" onClick={() => act({ do: 'speed' })}>
            {p.fast ? '5×' : '1×'}
          </button>
          <button type="button" className="ln-speed is-now" onClick={goLive}>Back to live</button>
        </div>
      )}
    </section>
  );
}
