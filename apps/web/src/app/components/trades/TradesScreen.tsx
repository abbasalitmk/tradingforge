'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { exitWords, prettyStrategy } from '@/lib/home/view';
import { dayName, heldFor, istDay, tradeDays, type ClosedTrade, type EnginePick, type LedgerPick } from '@/lib/home/trades';
import type { BlotterPosition } from '../TradeBlotter.tsx';
import { clock, money, onTrack, price, rupees, tone } from '../home/format.ts';
import { api } from '../ui.tsx';
import './trades.css';

const ASKED = 500;
const DAYS_FIRST = 5;
const OPEN_STATES = new Set(['ENTRY_SENT', 'ENTRY_ACKED', 'ENTRY_FILLED', 'BRACKET_ARMED', 'MANAGING', 'EXIT_TRIGGERED', 'ORPHANED']);
const LEDGERS = [['PAPER', 'Paper'], ['LIVE', 'Live'], ['ALL', 'Both']] as const;

type Engine = 'equity' | 'fno';
type Held = BlotterPosition & { from: Engine };

const Tags = ({ live, fno, showLedger }: { live: boolean; fno: boolean; showLedger: boolean }) => (
  <>
    {showLedger && <i className={`tr-tag ${live ? 'is-live' : ''}`} style={{ fontStyle: 'normal' }}>{live ? 'Live' : 'Paper'}</i>}
    {fno && <i className="tr-tag" style={{ fontStyle: 'normal' }}>F&amp;O</i>}
  </>
);

function OpenRow({ p, now, showLedger, onExit, onResolve }: { p: Held; now: number; showLedger: boolean; onExit: () => void; onResolve: () => void }) {
  const [sure, setSure] = useState(false);
  useEffect(() => {
    if (!sure) return;
    const t = setTimeout(() => setSure(false), 4_000);
    return () => clearTimeout(t);
  }, [sure]);
  const waiting = p.filledQuantity === 0;
  const lost = p.state === 'ORPHANED';
  const entry = p.avgEntry ?? p.entry;
  const stop = p.trailingStop ?? p.stopLoss;
  const target = p.plannedTarget ?? p.target;
  const at = onTrack({ stop, target }, p.ltp) * 100;
  const from = onTrack({ stop, target }, entry) * 100;
  const t = tone(p.pnlRupees);
  const pct = !waiting && entry > 0 ? (p.pnlRupees / (entry * p.filledQuantity)) * 100 : null;
  return (
    <li className={`trade ${lost ? 'is-alert' : ''}`}>
      <div className="trade-head">
        <div>
          <strong>{p.contract?.tradingSymbol ?? p.symbol}<Tags live={p.broker === 'UPSTOX'} fno={p.from === 'fno'} showLedger={showLedger} /></strong>
          <span>{waiting ? (p.side === 'BUY' ? 'Buy' : 'Sell') : p.side === 'BUY' ? 'Bought' : 'Sold'} {(waiting ? p.quantity : p.filledQuantity).toLocaleString('en-IN')} at {price(entry)}</span>
        </div>
        {waiting ? <em className="wait">Waiting</em> : <em className={t}>{money(p.pnlRupees)}{pct !== null && <small style={{ display: 'block', fontSize: 13, fontWeight: 600, textAlign: 'right' }}>{pct > 0 ? '+' : pct < 0 ? '−' : ''}{Math.abs(pct).toFixed(2)}%</small>}</em>}
      </div>
      {!waiting && (
        <div className="trade-track" role="img" aria-label={`Price ${price(p.ltp)}, stop ${price(stop)}, target ${price(target)}`}>
          <i className={t} style={{ left: `${Math.min(at, from)}%`, width: `${Math.abs(at - from)}%` }} />
          <b className={t} style={{ left: `${at}%` }} />
        </div>
      )}
      <div className="trade-foot"><span>{p.trailingStop ? 'Moving stop' : 'Stop'} {price(stop)}</span><span>Now {price(p.ltp)}</span><span>Target {price(target)}</span></div>
      <div className="trade-foot" style={{ marginTop: 8 }}>
        <span>{lost ? 'Its stop is not confirmed. Check it at Upstox.' : `${prettyStrategy(p.strategyId)} · ${clock(p.openedAt)}${waiting ? '' : ` · ${heldFor(p.filledAt ?? p.openedAt, now)}`}`}</span>
        {lost ? <button type="button" className="is-sure" onClick={onResolve}>Resolve</button>
          : (p.state === 'MANAGING' || p.state === 'ENTRY_ACKED')
            ? <button type="button" className={sure ? 'is-sure' : ''} onClick={() => { if (sure) { setSure(false); onExit(); } else setSure(true); }}>{sure ? (waiting ? 'Tap to cancel' : 'Tap to close') : waiting ? 'Cancel' : 'Close'}</button>
            : p.state === 'EXIT_TRIGGERED' ? <em>Closing…</em> : null}
      </div>
    </li>
  );
}

function ClosedRow({ t, showLedger }: { t: ClosedTrade; showLedger: boolean }) {
  const [open, setOpen] = useState(false);
  const did = `${t.side === 'BUY' ? 'Bought' : 'Sold'} ${t.quantity.toLocaleString('en-IN')}`;
  const why = exitWords(t.exitReason) ?? 'Closed';
  const path = `${t.entryPrice === null ? '' : price(t.entryPrice)} → ${t.exitPrice === null ? '' : price(t.exitPrice)}`;
  const r = t.rMultiple === null ? '' : `${t.rMultiple > 0 ? '+' : t.rMultiple < 0 ? '−' : ''}${Math.abs(t.rMultiple).toFixed(2)}R`;
  return (
    <li className="tr-row">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="n">{t.symbol}<Tags live={t.mode === 'LIVE'} fno={t.segment === 'FO'} showLedger={showLedger} /></span>
        <em className={`net ${tone(t.netPnl)}`}>{money(t.netPnl)}</em>
        <span className="slim">{did} · {path}</span>
        <em className="r">{r}</em>
        <span className="slim">{t.exitTime ? clock(t.exitTime) : ''} · {why}</span>
        <span className="wide when">{t.entryTime ? clock(t.entryTime) : ''} – {t.exitTime ? clock(t.exitTime) : ''}</span>
        <span className="wide">{did}</span>
        <span className="wide">{path}</span>
        <span className="wide">{why}</span>
        <span className="wide">{prettyStrategy(t.strategyId)}</span>
      </button>
      {open && (
        <dl className="tr-more">
          <div><dt>Before charges</dt><dd>{money(t.grossPnl)}</dd></div>
          <div><dt>Charges</dt><dd>{rupees(t.charges)}</dd></div>
          <div><dt>Stop</dt><dd>{price(t.stopLoss)}</dd></div>
          <div><dt>Target</dt><dd>{price(t.target)}</dd></div>
          <div><dt>Held</dt><dd>{t.exitTime ? heldFor(t.entryTime, t.exitTime) : ''}{t.style === 'SWING' ? ', swing' : ''}</dd></div>
          <div><dt>Strategy</dt><dd>{prettyStrategy(t.strategyId)}{t.quality === null ? '' : `, quality ${Math.round(t.quality)}`}</dd></div>
        </dl>
      )}
    </li>
  );
}

/** Every open trade and the closed ones by day, stocks and F&O in one list. */
export default function TradesScreen({ positions, isLive, now, onExit, onResolve, onOpen }: {
  positions: Record<Engine, BlotterPosition[]>;
  isLive: boolean;
  now: number;
  onExit: (engine: Engine, id: string) => void;
  onResolve: (p: BlotterPosition) => void;
  onOpen: (hash: string) => void;
}) {
  const [picked, setPicked] = useState<LedgerPick | null>(null);
  const [engine, setEngine] = useState<EnginePick>('ALL');
  const [trades, setTrades] = useState<ClosedTrade[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [daysShown, setDaysShown] = useState(DAYS_FIRST);
  // Follows the engine's mode until the person chooses.
  const ledger = picked ?? (isLive ? 'LIVE' : 'PAPER');

  const held = useMemo(() => (['equity', 'fno'] as const).flatMap((from) => positions[from].map((p): Held => ({ ...p, from })))
    .filter((p) => (ledger === 'ALL' || (p.broker === 'UPSTOX') === (ledger === 'LIVE')) && (engine === 'ALL' || p.from === engine)), [positions, ledger, engine]);
  const open = held.filter((p) => OPEN_STATES.has(p.state)).sort((a, b) => Number(b.state === 'ORPHANED') - Number(a.state === 'ORPHANED') || b.openedAt - a.openedAt);
  const openIds = positions.equity.concat(positions.fno).filter((p) => OPEN_STATES.has(p.state)).length;

  const load = useCallback(async () => {
    const r = await api<{ trades: ClosedTrade[] }>(`/api/proxy/memory/trades?limit=${ASKED}`);
    if (!r.ok) return setError(r.error);
    setError(null);
    setTrades(r.data.trades);
  }, []);
  // Again as soon as a trade opens or closes, and every 15 s while the page is seen.
  useEffect(() => {
    void load();
    const t = setInterval(() => { if (!document.hidden) void load(); }, 15_000);
    return () => clearInterval(t);
  }, [load, openIds]);

  const today = istDay(now);
  const days = useMemo(() => tradeDays(trades ?? [], ledger, engine, ASKED), [trades, ledger, engine]);
  const closedToday = days.find((d) => d.day === today);
  const running = open.reduce((n, p) => n + (p.filledQuantity > 0 ? p.pnlRupees : 0), 0);
  const unfilled = held.filter((p) => (p.state === 'REJECTED' || p.state === 'CANCELLED') && istDay(p.openedAt) === today);
  const showLedger = ledger === 'ALL';
  const elsewhere = ledger === 'PAPER' ? positions.equity.concat(positions.fno).filter((p) => p.broker === 'UPSTOX' && OPEN_STATES.has(p.state)).length : 0;

  return (
    <div className="tr">
      <div className="tr-top">
        <h1>Trades</h1>
        <div className="seg" role="group" aria-label="Paper or live trades">
          {LEDGERS.map(([id, name]) => (
            <button key={id} type="button" className={id === 'LIVE' ? 'is-live' : ''} aria-pressed={ledger === id} onClick={() => { setPicked(id); setDaysShown(DAYS_FIRST); }}>{name}</button>
          ))}
        </div>
      </div>
      <div className="tr-sum">
        <p>
          Today {closedToday ? <><b className={tone(closedToday.net)}>{money(closedToday.net)}</b>, {closedToday.won} of {closedToday.trades.length} won</> : 'no closed trades'}
          {open.some((p) => p.filledQuantity > 0) && <>. Open <b className={tone(running)}>{money(running)}</b></>}
        </p>
        <select aria-label="Stocks or F&O" value={engine} onChange={(e) => { setEngine(e.target.value as EnginePick); setDaysShown(DAYS_FIRST); }}>
          <option value="ALL">All</option><option value="equity">Stocks</option><option value="fno">F&amp;O</option>
        </select>
      </div>
      {elsewhere > 0 && <div className="notice is-ask"><span>{elsewhere} real-money trade{elsewhere === 1 ? ' is' : 's are'} open.</span><button type="button" onClick={() => setPicked('LIVE')}>Show</button></div>}

      {open.length > 0 && (
        <section>
          <h2>Open now</h2>
          <ul className="tr-open">
            {open.map((p) => <OpenRow key={p.id} p={p} now={now} showLedger={showLedger} onExit={() => onExit(p.from, p.id)} onResolve={() => onResolve(p)} />)}
          </ul>
        </section>
      )}

      {unfilled.length > 0 && (
        <details className="fold">
          <summary>{unfilled.length} order{unfilled.length === 1 ? '' : 's'} not filled today</summary>
          <ul>{unfilled.map((p) => <li key={p.id} className="tr-row"><span style={{ display: 'block', padding: '8px 0' }}><b style={{ color: 'var(--fg)' }}>{p.symbol}</b> {clock(p.openedAt)}. {exitWords(p.exitReason) ?? (p.state === 'REJECTED' ? 'Not accepted' : 'Cancelled')}</span></li>)}</ul>
        </details>
      )}

      <section aria-label="Closed trades">
        {error && <div className="notice is-bad" role="alert">Closed trades could not be loaded: {error}</div>}
        {!error && trades === null && <p className="panel-loading" role="status">Opening…</p>}
        {trades !== null && days.length === 0 && <p className="quiet">No closed {ledger === 'LIVE' ? 'live ' : ledger === 'PAPER' ? 'paper ' : ''}trades yet.</p>}
        {days.slice(0, daysShown).map((d) => (
          <div key={d.day}>
            <h2 className="tr-day"><span>{dayName(d.day, today)}<small>{d.won} of {d.trades.length} won</small></span><em className={tone(d.net)}>{money(d.net)}</em></h2>
            <ul>{d.trades.map((t) => <ClosedRow key={t.positionId} t={t} showLedger={showLedger} />)}</ul>
          </div>
        ))}
      </section>
      <div className="tr-foot">
        {days.length > daysShown && <button type="button" className="link" onClick={() => setDaysShown((n) => n + 10)}>Show older days</button>}
        <button type="button" className="link" onClick={() => onOpen('history')}>See every step in History</button>
      </div>
    </div>
  );
}
