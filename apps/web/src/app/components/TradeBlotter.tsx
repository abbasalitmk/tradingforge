'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Panel, Pill, Stat, Note, api, rupees, num, sideColor, qualityColor, useNarrow, type Side } from './ui.tsx';

/** Per-broker ledger snapshot returned by GET /state (`liveLedger` / `paperLedger`). */
export interface LedgerSnapshot {
  openCount: number;
  entriesToday: number;
  deployed: number;
  pnl: { realised: number; unrealised: number; total: number };
}

/** One engine position as GET /state returns it. */
export interface BlotterPosition {
  id: string;
  symbol: string;
  side: Side;
  state: string;
  quantity: number;
  filledQuantity: number;
  entry: number;
  avgEntry: number | null;
  stopLoss: number;
  target: number;
  /** The strategy's target when `target` is only the trailing exit's far ceiling. */
  plannedTarget?: number;
  /** Ratcheted trailing stop, once active. */
  trailingStop?: number;
  /** Price at which the trailing stop starts following the move. */
  trailStartsAt?: number;
  ltp: number;
  pnlRupees: number;
  openedAt: number;
  filledAt?: number | null;
  closedAt?: number | null;
  exitPrice?: number | null;
  exitReason?: string | null;
  product?: string;
  broker?: 'PAPER' | 'UPSTOX';
  segment?: 'EQ' | 'FO';
  engine?: 'equity' | 'fno';
  style?: 'INTRADAY' | 'SWING';
  strategyId?: string | null;
  quality?: number | null;
  capitalRupees?: number;
  contract?: { tradingSymbol: string };
}

/** A closed trade from the persistent trade log (GET /memory/trades). */
interface TradeLogEntry {
  positionId: string;
  strategyId: string | null;
  mode: string;
  segment: 'EQ' | 'FO';
  style: string;
  symbol: string;
  side: Side;
  quantity: number;
  entryTime: number | null;
  entryPrice: number | null;
  plannedEntry: number;
  stopLoss: number;
  target: number;
  exitTime: number | null;
  exitPrice: number | null;
  exitReason: string | null;
  slippage: number | null;
  charges: number;
  grossPnl: number;
  netPnl: number;
  rMultiple: number | null;
  quality: number | null;
}

type LedgerTab = 'LIVE' | 'PAPER' | 'ALL';

const OPEN_STATES = new Set(['ENTRY_SENT', 'ENTRY_ACKED', 'ENTRY_FILLED', 'BRACKET_ARMED', 'MANAGING', 'EXIT_TRIGGERED', 'ORPHANED']);
const STATE_LABEL: Record<string, string> = {
  ENTRY_SENT: 'Order sent', ENTRY_ACKED: 'Awaiting fill', ENTRY_FILLED: 'Filled', BRACKET_ARMED: 'Bracket armed',
  MANAGING: 'Open · bracket live', EXIT_TRIGGERED: 'Exiting', ORPHANED: 'ORPHANED — resolve',
};

const istTime = (ms: number | null | undefined): string =>
  ms ? new Date(ms).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false }) : '—';
const istDay = (ms: number): string => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const held = (from: number | null | undefined, to: number): string => {
  if (!from) return '—';
  const m = Math.max(0, Math.round((to - from) / 60_000));
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
};
const signed = (n: number | null | undefined): string => (n === null || n === undefined ? '—' : `${n >= 0 ? '+' : ''}${rupees(n)}`);
const pnlColor = (n: number | null | undefined): string => (!n ? 'var(--muted)' : n > 0 ? 'var(--ok)' : 'var(--danger)');
/** Distance from the live price to a level, as % of price, in the direction a move must go to reach it. */
const away = (ltp: number, level: number): string => (ltp > 0 ? `${(Math.abs(level - ltp) / ltp * 100).toFixed(2)}%` : '—');

const th: React.CSSProperties = { padding: '8px 10px', textAlign: 'left', fontSize: 10.5, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.04em', whiteSpace: 'nowrap' };
const td: React.CSSProperties = { padding: '8px 10px', fontSize: 12, verticalAlign: 'top', whiteSpace: 'nowrap' };
const sub: React.CSSProperties = { fontSize: 10.5, color: 'var(--muted)', marginTop: 2 };

const LedgerBadge = ({ isLive }: { isLive: boolean }) => (
  <span
    style={{
      display: 'inline-block',
      fontSize: 9.5,
      fontWeight: 800,
      padding: '1px 6px',
      borderRadius: 4,
      letterSpacing: '0.03em',
      verticalAlign: 'middle',
      background: isLive ? 'var(--danger)' : 'var(--accent-subtle)',
      color: isLive ? '#ffffff' : 'var(--accent-fg)',
      border: isLive ? '1px solid var(--danger)' : '1px solid var(--accent)',
    }}
  >
    {isLive ? 'LIVE' : 'PAPER'}
  </span>
);

const ledgerTabBtn = (active: boolean, kind: LedgerTab): React.CSSProperties => {
  const accent = kind === 'LIVE' ? 'var(--danger)' : kind === 'PAPER' ? 'var(--accent)' : 'var(--fg)';
  const bg = !active
    ? 'var(--panel-subtle)'
    : kind === 'LIVE'
      ? 'var(--danger)'
      : kind === 'PAPER'
        ? 'var(--accent)'
        : 'var(--fg)';
  const fg = active ? (kind === 'ALL' ? 'var(--panel)' : '#ffffff') : 'var(--fg-secondary)';
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    padding: '6px 12px',
    borderRadius: 8,
    fontSize: 12,
    fontWeight: 750,
    cursor: 'pointer',
    border: `1px solid ${active ? accent : 'var(--line)'}`,
    background: bg,
    color: fg,
    transition: 'all 0.12s ease',
  };
};

/**
 * Separated LIVE vs PAPER Trade Blotter.
 *
 * Keeps Real-Money (Upstox) positions, P&L, capital deployed, and closed trades
 * cleanly isolated from Simulated (PAPER / Shadow PAPER) activity via segmented
 * ledger tabs, color-coded banners, and grouped All-mode views.
 */
export default function TradeBlotter({
  engine,
  engineMode,
  positions,
  realisedToday,
  unrealised,
  liveLedger,
  paperLedger,
  now,
  onExit,
  onResolve,
}: {
  engine?: 'equity' | 'fno';
  engineMode?: 'PAPER' | 'SANDBOX' | 'LIVE_ARMED' | 'LIVE';
  positions: BlotterPosition[];
  realisedToday: number;
  unrealised: number;
  liveLedger?: LedgerSnapshot;
  paperLedger?: LedgerSnapshot;
  now: number;
  onExit: (positionId: string) => void;
  onResolve: (p: BlotterPosition) => void;
}) {
  const narrow = useNarrow();
  const [trades, setTrades] = useState<TradeLogEntry[] | null>(null);
  const [tradesError, setTradesError] = useState<string | null>(null);
  const [ledgerTab, setLedgerTab] = useState<LedgerTab>(engineMode === 'LIVE' ? 'LIVE' : 'PAPER');
  const segmentQuery = engine === 'fno' ? '&segment=FO' : engine === 'equity' ? '&segment=EQ' : '';

  useEffect(() => {
    if (engineMode === 'LIVE') setLedgerTab('LIVE');
    else if (engineMode) setLedgerTab('PAPER');
  }, [engineMode]);

  const load = useCallback(async () => {
    const r = await api<{ trades: TradeLogEntry[] }>(`/api/proxy/memory/trades?limit=200${segmentQuery}`);
    if (!r.ok) { setTradesError(r.error); return; }
    setTradesError(null);
    setTrades(r.data.trades);
  }, [segmentQuery]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 5_000);
    return () => clearInterval(t);
  }, [load]);

  const today = istDay(now);

  // Split open positions cleanly by broker
  const allOpen = positions.filter((p) => OPEN_STATES.has(p.state)).sort((a, b) => b.openedAt - a.openedAt);
  const liveOpen = allOpen.filter((p) => p.broker === 'UPSTOX');
  const paperOpen = allOpen.filter((p) => p.broker !== 'UPSTOX');

  // Split closed trades today cleanly by mode
  const allClosedToday = (trades ?? []).filter((t) => t.exitTime !== null && istDay(t.exitTime) === today);
  const liveClosedToday = allClosedToday.filter((t) => t.mode === 'LIVE');
  const paperClosedToday = allClosedToday.filter((t) => t.mode !== 'LIVE');

  // Active tab collections
  const open = ledgerTab === 'LIVE' ? liveOpen : ledgerTab === 'PAPER' ? paperOpen : allOpen;
  const closedToday = ledgerTab === 'LIVE' ? liveClosedToday : ledgerTab === 'PAPER' ? paperClosedToday : allClosedToday;

  // Accurate per-ledger P&L and stats
  const liveUnrealised = liveLedger ? liveLedger.pnl.unrealised : liveOpen.reduce((a, p) => a + p.pnlRupees, 0);
  const paperUnrealised = paperLedger ? paperLedger.pnl.unrealised : paperOpen.reduce((a, p) => a + p.pnlRupees, 0);
  const liveRealised = liveLedger
    ? liveLedger.pnl.realised
    : trades
      ? liveClosedToday.reduce((a, t) => a + t.grossPnl, 0)
      : (engineMode === 'LIVE' ? realisedToday : 0);
  const paperRealised = paperLedger
    ? paperLedger.pnl.realised
    : trades
      ? paperClosedToday.reduce((a, t) => a + t.grossPnl, 0)
      : (engineMode !== 'LIVE' ? realisedToday : 0);

  const tabUnrealised = ledgerTab === 'LIVE'
    ? liveUnrealised
    : ledgerTab === 'PAPER'
      ? paperUnrealised
      : (liveLedger && paperLedger ? liveUnrealised + paperUnrealised : unrealised);
  const tabRealised = ledgerTab === 'LIVE'
    ? liveRealised
    : ledgerTab === 'PAPER'
      ? paperRealised
      : (liveLedger && paperLedger ? liveRealised + paperRealised : realisedToday);

  const wins = closedToday.filter((t) => t.netPnl > 0).length;
  const netToday = closedToday.reduce((a, t) => a + t.netPnl, 0);
  const chargesToday = closedToday.reduce((a, t) => a + t.charges, 0);
  const deployed = open.reduce((a, p) => a + (p.capitalRupees ?? 0), 0);

  const failedToday = positions.filter((p) => {
    if ((p.state !== 'REJECTED' && p.state !== 'CANCELLED') || istDay(p.openedAt) !== today) return false;
    if (ledgerTab === 'LIVE') return p.broker === 'UPSTOX';
    if (ledgerTab === 'PAPER') return p.broker !== 'UPSTOX';
    return true;
  });

  const renderOpenTable = (rows: BlotterPosition[], sectionTitle?: string, accentColor?: string) => {
    if (rows.length === 0) return null;
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {sectionTitle && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              fontSize: 11.5,
              fontWeight: 800,
              color: accentColor ?? 'var(--fg)',
              padding: '4px 8px',
              borderLeft: `3px solid ${accentColor ?? 'var(--line)'}`,
              background: 'var(--panel-subtle)',
              borderRadius: '0 6px 6px 0',
            }}
          >
            {sectionTitle}
          </div>
        )}
        {narrow ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {rows.map((p) => {
              const entry = p.avgEntry ?? p.entry;
              const pct = entry > 0 && p.filledQuantity > 0 ? (p.pnlRupees / (entry * p.filledQuantity)) * 100 : null;
              const isLivePos = p.broker === 'UPSTOX';
              return (
                <div key={p.id} style={card(p.state === 'ORPHANED' ? 'var(--danger)' : isLivePos ? 'var(--danger)' : 'var(--accent)')}>
                  <div style={row}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <LedgerBadge isLive={isLivePos} />
                      <strong>{p.contract?.tradingSymbol ?? p.symbol}</strong>
                      <span style={{ color: sideColor(p.side), fontWeight: 700, fontSize: 11 }}>{p.side === 'BUY' ? 'LONG' : 'SHORT'}</span>
                    </span>
                    <span style={{ fontFamily: 'ui-monospace, monospace', fontWeight: 700, color: pnlColor(p.pnlRupees) }}>
                      {signed(p.pnlRupees)}{pct !== null && <span style={{ fontSize: 10.5 }}> {pct >= 0 ? '+' : ''}{pct.toFixed(2)}%</span>}
                    </span>
                  </div>
                  <div style={{ ...row, ...mono }}>
                    <span>{p.filledQuantity} × {rupees(entry)} → {rupees(p.ltp)}</span>
                  </div>
                  <div style={{ ...row, ...mono, fontSize: 11 }}>
                    <span style={{ color: 'var(--danger)' }}>SL {rupees(p.stopLoss)}</span>
                    <span style={{ color: 'var(--ok)' }}>T {rupees(p.target)}</span>
                  </div>
                  <div style={{ ...row, fontSize: 10.5, color: 'var(--muted)' }}>
                    <span>{p.strategyId ?? '—'}{p.quality != null ? ` · Q${p.quality}` : ''} · {istTime(p.openedAt)} · {held(p.filledAt ?? p.openedAt, now)}</span>
                    {p.state === 'ORPHANED'
                      ? <button type="button" onClick={() => onResolve(p)} style={smallBtn('var(--danger)', true)}>Resolve</button>
                      : (p.state === 'MANAGING' || p.state === 'ENTRY_ACKED') && (
                        <button type="button" onClick={() => onExit(p.id)} style={smallBtn('var(--danger)', false)}>{p.state === 'ENTRY_ACKED' ? 'Cancel' : 'Exit'}</button>
                      )}
                  </div>
                  {p.state !== 'MANAGING' && <div style={{ fontSize: 10.5, color: p.state === 'ORPHANED' ? 'var(--danger)' : 'var(--muted)' }}>{STATE_LABEL[p.state] ?? p.state}{p.exitReason ? ` · ${p.exitReason}` : ''}</div>}
                </div>
              );
            })}
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 920 }}>
              <thead><tr style={{ borderBottom: '1px solid var(--line)' }}>
                {[engine === 'fno' ? 'Contract' : 'Stock', 'Position', 'Entry → LTP', 'P&L', 'Stop / Target', 'Strategy', 'Opened', 'Status', ''].map((h) => <th key={h} style={th}>{h}</th>)}
              </tr></thead>
              <tbody>
                {rows.map((p) => {
                  const entry = p.avgEntry ?? p.entry;
                  const pct = entry > 0 && p.filledQuantity > 0 ? (p.pnlRupees / (entry * p.filledQuantity)) * 100 : null;
                  const isLivePos = p.broker === 'UPSTOX';
                  return (
                    <tr
                      key={p.id}
                      style={{
                        borderBottom: '1px solid var(--line)',
                        borderLeft: `3px solid ${isLivePos ? 'var(--danger)' : 'var(--accent)'}`,
                      }}
                    >
                      <td style={td}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <LedgerBadge isLive={isLivePos} />
                          <strong>{p.contract?.tradingSymbol ?? p.symbol}</strong>
                        </span>
                        <div style={sub}>
                          {p.segment === 'FO' ? 'F&O · Derivative' : p.style === 'SWING' ? 'Swing · delivery' : 'Intraday · MIS'}{p.product ? ` (${p.product})` : ''}
                        </div>
                      </td>
                      <td style={td}>
                        <span style={{ color: sideColor(p.side), fontWeight: 700 }}>{p.side === 'BUY' ? 'BOUGHT' : 'SOLD SHORT'}</span>
                        <div style={sub}>{p.filledQuantity}/{p.quantity} qty · {rupees(p.capitalRupees ?? entry * p.quantity, 0)}</div>
                      </td>
                      <td style={{ ...td, fontFamily: 'ui-monospace, monospace' }}>
                        {rupees(entry)} → {rupees(p.ltp)}
                        {p.avgEntry !== null && Math.abs(p.avgEntry - p.entry) >= 0.01 && <div style={sub}>planned {rupees(p.entry)}</div>}
                      </td>
                      <td style={{ ...td, fontFamily: 'ui-monospace, monospace', fontWeight: 700, color: pnlColor(p.pnlRupees) }}>
                        {signed(p.pnlRupees)}
                        <div style={{ ...sub, color: pnlColor(p.pnlRupees) }}>{pct === null ? '' : `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`}</div>
                      </td>
                      <td style={{ ...td, fontFamily: 'ui-monospace, monospace' }}>
                        <span style={{ color: 'var(--danger)' }}>{rupees(p.trailingStop ?? p.stopLoss)}</span> / <span style={{ color: 'var(--ok)' }}>{rupees(p.plannedTarget ?? p.target)}</span>
                        <div style={sub}>{away(p.ltp, p.trailingStop ?? p.stopLoss)} to {p.trailingStop ? 'trailing stop' : 'stop'} · {away(p.ltp, p.plannedTarget ?? p.target)} to target</div>
                        {p.plannedTarget !== undefined && (
                          <div style={sub} title="Exit is the trailing stop; the far level is only a ceiling in case the move runs">
                            {p.trailingStop ? 'trailing' : p.trailStartsAt !== undefined ? `trails from ${rupees(p.trailStartsAt)}` : 'trailing exit'} · ceiling {rupees(p.target)}
                          </div>
                        )}
                      </td>
                      <td style={td}>
                        {p.strategyId ?? '—'}
                        {p.quality !== null && p.quality !== undefined && <div style={{ ...sub, color: qualityColor(p.quality) }}>quality {p.quality}</div>}
                      </td>
                      <td style={td}>{istTime(p.openedAt)}<div style={sub}>held {held(p.filledAt ?? p.openedAt, now)}</div></td>
                      <td style={{ ...td, color: p.state === 'ORPHANED' ? 'var(--danger)' : undefined, fontWeight: p.state === 'ORPHANED' ? 700 : 400 }}>
                        {STATE_LABEL[p.state] ?? p.state}
                        {p.exitReason && <div style={{ ...sub, whiteSpace: 'normal', maxWidth: 220 }}>{p.exitReason}</div>}
                      </td>
                      <td style={td}>
                        {p.state === 'ORPHANED'
                          ? <button type="button" onClick={() => onResolve(p)} style={smallBtn('var(--danger)', true)}>Resolve</button>
                          : (p.state === 'MANAGING' || p.state === 'ENTRY_ACKED') && (
                            <button type="button" onClick={() => onExit(p.id)} style={smallBtn('var(--danger)', false)}>{p.state === 'ENTRY_ACKED' ? 'Cancel' : 'Exit'}</button>
                          )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  };

  const renderClosedTable = (rows: TradeLogEntry[], sectionTitle?: string, accentColor?: string) => {
    if (rows.length === 0) return null;
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {sectionTitle && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              fontSize: 11.5,
              fontWeight: 800,
              color: accentColor ?? 'var(--fg)',
              padding: '4px 8px',
              borderLeft: `3px solid ${accentColor ?? 'var(--line)'}`,
              background: 'var(--panel-subtle)',
              borderRadius: '0 6px 6px 0',
            }}
          >
            {sectionTitle}
          </div>
        )}
        {narrow ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {rows.map((t) => {
              const isLiveTrade = t.mode === 'LIVE';
              return (
                <div key={t.positionId} style={card(isLiveTrade ? 'var(--danger)' : 'var(--accent)')}>
                  <div style={row}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <LedgerBadge isLive={isLiveTrade} />
                      <strong>{t.symbol}</strong>
                      <span style={{ color: sideColor(t.side), fontWeight: 700, fontSize: 11 }}>{t.side} × {t.quantity}</span>
                    </span>
                    <span style={{ fontFamily: 'ui-monospace, monospace', fontWeight: 700, color: pnlColor(t.netPnl) }}>{signed(t.netPnl)}</span>
                  </div>
                  <div style={{ ...row, ...mono, fontSize: 11 }}>
                    <span>{rupees(t.entryPrice)} → {rupees(t.exitPrice)}</span>
                    <span style={{ color: 'var(--muted)' }}>{t.rMultiple === null ? '' : `${t.rMultiple >= 0 ? '+' : ''}${num(t.rMultiple)}R`} · chg {rupees(t.charges)}</span>
                  </div>
                  <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                    {istTime(t.entryTime)} → {istTime(t.exitTime)} · {t.exitReason ?? '—'} · {t.strategyId ?? '—'}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 920 }}>
              <thead><tr style={{ borderBottom: '1px solid var(--line)' }}>
                {['In → Out', 'Stock', 'Trade', 'Entry → Exit', 'Gross', 'Charges', 'Net', 'R', 'Exit reason', 'Strategy'].map((h) => <th key={h} style={th}>{h}</th>)}
              </tr></thead>
              <tbody>
                {rows.map((t) => {
                  const isLiveTrade = t.mode === 'LIVE';
                  return (
                    <tr
                      key={t.positionId}
                      style={{
                        borderBottom: '1px solid var(--line)',
                        borderLeft: `3px solid ${isLiveTrade ? 'var(--danger)' : 'var(--accent)'}`,
                      }}
                    >
                      <td style={td}>{istTime(t.entryTime)} → {istTime(t.exitTime)}<div style={sub}>held {held(t.entryTime, t.exitTime ?? now)}</div></td>
                      <td style={td}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <LedgerBadge isLive={isLiveTrade} />
                          <strong>{t.symbol}</strong>
                        </span>
                        <div style={sub}>{t.style === 'SWING' ? 'Swing' : 'Intraday'} · {t.segment}</div>
                      </td>
                      <td style={td}><span style={{ color: sideColor(t.side), fontWeight: 700 }}>{t.side}</span> × {t.quantity}</td>
                      <td style={{ ...td, fontFamily: 'ui-monospace, monospace' }}>
                        {rupees(t.entryPrice)} → {rupees(t.exitPrice)}
                        <div style={sub}>SL {rupees(t.stopLoss)} · T {rupees(t.target)}</div>
                      </td>
                      <td style={{ ...td, fontFamily: 'ui-monospace, monospace', color: pnlColor(t.grossPnl) }}>{signed(t.grossPnl)}</td>
                      <td style={{ ...td, fontFamily: 'ui-monospace, monospace', color: 'var(--muted)' }}>{rupees(t.charges)}</td>
                      <td style={{ ...td, fontFamily: 'ui-monospace, monospace', fontWeight: 700, color: pnlColor(t.netPnl) }}>{signed(t.netPnl)}</td>
                      <td style={{ ...td, fontFamily: 'ui-monospace, monospace' }}>{t.rMultiple === null ? '—' : `${t.rMultiple >= 0 ? '+' : ''}${num(t.rMultiple)}R`}</td>
                      <td style={{ ...td, whiteSpace: 'normal', maxWidth: 200 }}>{t.exitReason ?? '—'}</td>
                      <td style={td}>{t.strategyId ?? '—'}{t.quality !== null && <div style={{ ...sub, color: qualityColor(t.quality) }}>quality {t.quality}</div>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  };

  return (
    <Panel
      title={engine === 'fno' ? 'F&O Trade Blotter' : engine === 'equity' ? 'Equity Trade Blotter' : 'Trade blotter'}
      subtitle="Switch between LIVE (Real Money · Upstox) and PAPER (Simulated · Learning) ledgers — P&L, capital deployed, open positions, and closed trades are strictly isolated per ledger."
      right={
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <Pill color={ledgerTab === 'LIVE' ? 'var(--danger)' : ledgerTab === 'PAPER' ? 'var(--accent)' : 'var(--muted)'}>
            {open.length} open · {closedToday.length} closed today
          </Pill>
        </div>
      }
    >
      {/* Segmented LIVE vs PAPER Ledger Tabs */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }}>
        <div role="tablist" aria-label="Trade blotter ledger" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            role="tab"
            aria-selected={ledgerTab === 'LIVE'}
            onClick={() => setLedgerTab('LIVE')}
            style={ledgerTabBtn(ledgerTab === 'LIVE', 'LIVE')}
          >
            <span>LIVE · Real ₹</span>
            <span className="mono" style={{ fontSize: 11, opacity: 0.92 }}>
              ({liveOpen.length} open · {liveClosedToday.length} closed)
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={ledgerTab === 'PAPER'}
            onClick={() => setLedgerTab('PAPER')}
            style={ledgerTabBtn(ledgerTab === 'PAPER', 'PAPER')}
          >
            <span>PAPER · Simulated</span>
            <span className="mono" style={{ fontSize: 11, opacity: 0.92 }}>
              ({paperOpen.length} open · {paperClosedToday.length} closed)
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={ledgerTab === 'ALL'}
            onClick={() => setLedgerTab('ALL')}
            style={ledgerTabBtn(ledgerTab === 'ALL', 'ALL')}
          >
            <span>All Combined</span>
            <span className="mono" style={{ fontSize: 11, opacity: 0.85 }}>
              ({allOpen.length} open)
            </span>
          </button>
        </div>
      </div>

      {/* Clear Ledger Context Banner */}
      {ledgerTab === 'LIVE' ? (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 8,
            padding: '7px 11px',
            borderRadius: 8,
            background: 'var(--danger-subtle)',
            border: '1px solid var(--danger)',
            fontSize: 11.5,
          }}
        >
          <span>
            <strong style={{ color: 'var(--danger-fg)' }}>LIVE LEDGER · REAL MONEY (UPSTOX)</strong>{' '}
            <span style={{ color: 'var(--fg-secondary)' }}>— Real broker orders, real deployed ₹, and real P&amp;L only. Shadow PAPER trades are completely excluded.</span>
          </span>
          <span className="mono" style={{ fontWeight: 700, color: pnlColor(liveRealised + liveUnrealised) }}>
            LIVE Total {signed(liveRealised + liveUnrealised)}
          </span>
        </div>
      ) : ledgerTab === 'PAPER' ? (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 8,
            padding: '7px 11px',
            borderRadius: 8,
            background: 'var(--accent-subtle)',
            border: '1px solid var(--accent)',
            fontSize: 11.5,
          }}
        >
          <span>
            <strong style={{ color: 'var(--accent-fg)' }}>PAPER LEDGER · SIMULATED</strong>{' '}
            <span style={{ color: 'var(--fg-secondary)' }}>— Virtual learning trades &amp; simulated P&amp;L only (zero real capital at risk).</span>
          </span>
          <span className="mono" style={{ fontWeight: 700, color: pnlColor(paperRealised + paperUnrealised) }}>
            PAPER Total {signed(paperRealised + paperUnrealised)}
          </span>
        </div>
      ) : (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 10,
            padding: '7px 11px',
            borderRadius: 8,
            background: 'var(--panel-subtle)',
            border: '1px solid var(--line)',
            fontSize: 11.5,
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <LedgerBadge isLive />
            <span>{liveOpen.length} open ·</span>
            <strong className="mono" style={{ color: pnlColor(liveRealised + liveUnrealised) }}>
              {signed(liveRealised + liveUnrealised)}
            </strong>
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <LedgerBadge isLive={false} />
            <span>{paperOpen.length} open ·</span>
            <strong className="mono" style={{ color: pnlColor(paperRealised + paperUnrealised) }}>
              {signed(paperRealised + paperUnrealised)}
            </strong>
          </span>
        </div>
      )}

      {/* Strictly Ledger-Scoped KPI Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(125px, 1fr))', gap: 6 }}>
        <Stat
          label={ledgerTab === 'LIVE' ? 'LIVE Open' : ledgerTab === 'PAPER' ? 'PAPER Open' : 'Total Open'}
          value={open.length}
        />
        <Stat
          label={ledgerTab === 'LIVE' ? 'Real Deployed' : ledgerTab === 'PAPER' ? 'Virtual Deployed' : 'Total Deployed'}
          value={rupees(deployed, 0)}
        />
        <Stat label="Unrealised P&L" value={signed(tabUnrealised)} color={pnlColor(tabUnrealised)} />
        <Stat label="Realised today (gross)" value={signed(tabRealised)} color={pnlColor(tabRealised)} />
        <Stat label="Net today (after charges)" value={trades ? signed(netToday) : '—'} color={pnlColor(netToday)} />
        <Stat label="Win rate today" value={closedToday.length ? `${Math.round((wins / closedToday.length) * 100)}% (${wins}/${closedToday.length})` : '—'} />
      </div>

      {/* Open Positions */}
      <div style={{ fontSize: 12.5, fontWeight: 700 }}>
        {ledgerTab === 'LIVE' ? 'LIVE Open Positions (Real Money)' : ledgerTab === 'PAPER' ? 'PAPER Open Positions (Simulated)' : 'Open Positions (LIVE & PAPER)'}
      </div>
      {open.length === 0 ? (
        <Note>
          {ledgerTab === 'LIVE'
            ? 'No open LIVE (Upstox) positions right now.'
            : ledgerTab === 'PAPER'
              ? 'No open PAPER (simulated) positions right now.'
              : 'No open positions. When autonomous mode enters a trade it appears here within two seconds.'}
        </Note>
      ) : ledgerTab === 'ALL' && liveOpen.length > 0 && paperOpen.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {renderOpenTable(liveOpen, `LIVE · Real Money (${liveOpen.length} open)`, 'var(--danger)')}
          {renderOpenTable(paperOpen, `PAPER · Simulated (${paperOpen.length} open)`, 'var(--accent)')}
        </div>
      ) : (
        renderOpenTable(open)
      )}

      {/* Closed Today */}
      <div style={{ fontSize: 12.5, fontWeight: 700 }}>
        {ledgerTab === 'LIVE' ? 'LIVE Closed Today' : ledgerTab === 'PAPER' ? 'PAPER Closed Today' : 'Closed Today (LIVE & PAPER)'}{' '}
        {chargesToday > 0 && <span style={{ fontWeight: 400, color: 'var(--muted)', fontSize: 11 }}>· charges {rupees(chargesToday)}</span>}
      </div>
      {tradesError && <Note kind="danger">Trade log unavailable: {tradesError}</Note>}
      {!tradesError && closedToday.length === 0 && (
        <Note>
          No {ledgerTab === 'ALL' ? '' : `${ledgerTab} `}trades closed today yet.
        </Note>
      )}
      {closedToday.length > 0 && (
        ledgerTab === 'ALL' && liveClosedToday.length > 0 && paperClosedToday.length > 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {renderClosedTable(liveClosedToday, `LIVE Closed Today · Real Money (${liveClosedToday.length})`, 'var(--danger)')}
            {renderClosedTable(paperClosedToday, `PAPER Closed Today · Simulated (${paperClosedToday.length})`, 'var(--accent)')}
          </div>
        ) : (
          renderClosedTable(closedToday)
        )
      )}

      {failedToday.length > 0 && (
        <Note kind="warn">
          {failedToday.length} {ledgerTab === 'ALL' ? '' : `${ledgerTab} `}order(s) did not fill today: {failedToday.slice(0, 6).map((p) => `${p.symbol} (${p.exitReason ?? p.state.toLowerCase()})`).join(' · ')}
        </Note>
      )}
    </Panel>
  );
}

const card = (accent: string): React.CSSProperties => ({
  border: '1px solid var(--line)', borderLeft: `3px solid ${accent}`, borderRadius: 8,
  padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, background: 'var(--panel-subtle)',
});
const row: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' };
const mono: React.CSSProperties = { fontFamily: 'ui-monospace, monospace', fontSize: 11.5 };

const smallBtn = (color: string, solid: boolean): React.CSSProperties => ({
  background: solid ? color : 'transparent', color: solid ? '#ffffff' : color, border: `1px solid ${color}`,
  borderRadius: 4, padding: '3px 9px', fontSize: 10.5, fontWeight: 700, cursor: 'pointer',
});
