'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  cash, ENGINE_WORDS, eventWords, GROUPS, levelOf, lineOf, outcomeOf, plainRule, signed, strategyWords, toCsv,
  type HistoryAudit, type HistoryDay, type HistoryEvent, type HistoryRule, type HistorySetup, type HistoryStatus, type HistoryMissed, type HistoryScanFailure, type HistoryStock,
} from '@/lib/home/history';
import './history.css';

const PAGE = 60;
const EXPORT_PAGE = 1_000;
const REFRESH_MS = 15_000;

async function get<T>(path: string, params: Record<string, string>, signal?: AbortSignal): Promise<T> {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== ''));
  const r = await fetch(`/api/proxy/history/${path}?${q}`, { cache: 'no-store', ...(signal ? { signal } : {}) });
  const body = await r.json().catch(() => null) as (T & { error?: string }) | null;
  if (!r.ok || !body) throw new Error(body?.error === 'engine_offline' ? 'The engine is not reachable.' : 'The history could not be loaded.');
  return body;
}

const zone = (engine: string): string => (engine === 'us' ? 'America/New_York' : 'Asia/Kolkata');
const timeOf = (iso: string, engine: string, seconds = false): string =>
  new Date(iso).toLocaleTimeString('en-GB', { timeZone: zone(engine), hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}) });
const dayWords = (day: string): string => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
const minusDays = (day: string, n: number): string => new Date(Date.parse(`${day}T12:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

/** Numbers and lists of one step, as they were saved. */
function Details({ data }: { data: Record<string, unknown> }) {
  const rows = Object.entries(data).filter(([, v]) => v !== null && v !== '' && !(Array.isArray(v) && v.length === 0));
  if (rows.length === 0) return null;
  return (
    <details>
      <summary>Details</summary>
      <dl>
        {rows.map(([k, v]) => (
          <React.Fragment key={k}><dt>{k}</dt><dd>{typeof v === 'object' ? JSON.stringify(v, null, 1) : String(v)}</dd></React.Fragment>
        ))}
      </dl>
    </details>
  );
}

const toneOf = (e: HistoryEvent): string => (['BLOCKED', 'REFUSED', 'HELD'].includes(e.kind) ? 'down' : ['PASSED', 'PLACED', 'FILLED'].includes(e.kind) ? 'up' : '');

function Steps({ setup }: { setup: HistorySetup }) {
  const [state, setState] = useState<{ events: HistoryEvent[]; audit: HistoryAudit[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const stop = new AbortController();
    get<{ events: HistoryEvent[]; audit: HistoryAudit[] }>('timeline', { key: setup.key }, stop.signal)
      .then(setState, (e: Error) => { if (!stop.signal.aborted) setError(e.message); });
    return () => stop.abort();
  }, [setup.key, setup.status, setup.last_seen]);
  if (error) return <p role="alert">{error}</p>;
  if (!state) return <p role="status">Opening…</p>;
  const events = state.events.length > 0 ? state.events : state.audit.map((a): HistoryEvent => ({
    at: a.at, kind: 'ORDER', text: a.kind === 'STATE_TRANSITION' ? strategyWords(String(a.payload['to'] ?? '')) : strategyWords(a.kind), data: a.payload,
  }));
  return (
    <>
      {Boolean(setup.context['before_history']) && <p>From before the full history began: only the {setup.position_id ? 'trade and its result' : 'refusal and its result'} were saved.</p>}
      <ol className="hist-steps">
        {events.map((e, i) => {
          const w = eventWords(e);
          return (
            <li key={i} data-tone={toneOf(e)}>
              <div><b>{w.title}</b><time>{timeOf(e.at, setup.engine, true)}</time></div>
              {w.line && <p>{w.line}</p>}
              {e.data && <Details data={e.data} />}
            </li>
          );
        })}
      </ol>
    </>
  );
}

function Row({ s, manyDays, open, onToggle }: { s: HistorySetup; manyDays: boolean; open: boolean; onToggle: () => void }) {
  const out = outcomeOf(s);
  return (
    <li className="hist-row" data-open={open}>
      <button type="button" aria-expanded={open} onClick={onToggle}>
        <time>{timeOf(s.first_seen, s.engine)}{manyDays && <small>{s.day.slice(8)}/{s.day.slice(5, 7)}</small>}</time>
        <span>
          <strong>{s.symbol}</strong>
          <span className={`hist-tag ${s.ledger === 'LIVE' ? 'is-live' : ''}`}>{s.ledger === 'LIVE' ? 'Live' : 'Paper'}</span>
          <span className="hist-tag">{s.side === 'BUY' ? 'Buy' : 'Sell'} · {strategyWords(s.strategy_id)}</span>
          <p>{lineOf(s)}</p>
          {open && <p>Entry {levelOf(s.entry, s.engine)}, stop {levelOf(s.stop, s.engine)}, target {levelOf(s.target, s.engine)}{s.quality === null ? '' : `. Quality ${Math.round(s.quality)}`}.</p>}
        </span>
        <em className={out.tone}>{out.text}{out.note && <small>{out.note}</small>}</em>
      </button>
      {open && <Steps setup={s} />}
    </li>
  );
}

function Rules({ rows }: { rows: HistoryRule[] }) {
  if (rows.length === 0) return <p>No blocked setups in this period.</p>;
  return (
    <>
      <p>What blocked setups would have made on the real prices, before charges. Below zero: the rule saved money. 1R is the amount risked, so −0.30R on ₹1,000 of risk is ₹300 lost. Few cases prove nothing.</p>
      <ul>
        {rows.map((r) => {
          const best = r.alone_avg_r ?? r.avg_r;
          return (
            <li key={`${r.engine}${r.rule}`} className="hist-rule">
              <span>
                <strong>{plainRule(r.rule)}</strong><span className="hist-tag">{ENGINE_WORDS[r.engine]}</span>
                {plainRule(r.rule) !== r.rule && <p>{r.rule}</p>}
                <p>Blocked {r.blocked}, {r.alone} of them alone{r.avg_r === null ? '' : `. All: ${signed(r.avg_r)}R over ${r.graded}`}</p>
              </span>
              <em className={best === null ? 'flat' : best > 0 ? 'down' : 'up'}>
                {best === null ? '' : `${signed(best)}R`}<small>{best === null ? 'not known yet' : `${best > 0 ? 'cost money' : best < 0 ? 'saved money' : 'no difference'}, ${r.alone_avg_r === null ? r.graded : r.alone_graded}×`}</small>
              </em>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function Stocks({ rows, manyDays, onOpen }: { rows: HistoryStock[]; manyDays: boolean; onOpen: (symbol: string) => void }) {
  if (rows.length === 0) return <p>No stocks saved in this period.</p>;
  return (
    <ul>
      {rows.map((r) => (
        <li key={`${r.day}${r.engine}${r.symbol}`} className="hist-row">
          <button type="button" onClick={() => onOpen(r.symbol)}>
            <time>{r.added_at ? timeOf(r.added_at, r.engine) : ''}{manyDays && <small>{r.day.slice(8)}/{r.day.slice(5, 7)}</small>}</time>
            <span>
              <strong>{r.symbol}</strong><span className="hist-tag">{ENGINE_WORDS[r.engine]}</span>
              <p>{r.setups === 0 ? 'No setup found' : `${r.setups} setup${r.setups === 1 ? '' : 's'}`}{r.trades > 0 ? `, ${r.trades} trade${r.trades === 1 ? '' : 's'}` : ''}{r.left_at ? `. Left the list at ${timeOf(r.left_at, r.engine)}` : ''}</p>
            </span>
            <em className={(r.net ?? 0) > 0 ? 'up' : (r.net ?? 0) < 0 ? 'down' : 'flat'}>{r.net === null ? '' : cash(r.net, r.engine)}</em>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Missed({ rows, failed, manyDays }: { rows: HistoryMissed[]; failed: HistoryScanFailure[]; manyDays: boolean }) {
  return (
    <>
      <p>Stocks that moved 5% or more while they were not on our list, and why.</p>
      {failed.length > 0 && (
        <div className="notice is-ask">The search for stocks failed: {failed.slice(0, 3).map((x) => `${timeOf(x.at, x.engine)} ${x.text}`).join('; ')}{failed.length > 3 ? `, and ${failed.length - 3} more` : ''}.</div>
      )}
      {rows.length === 0 ? <p>None saved in this period.</p> : (
        <ul>
          {rows.map((r) => (
            <li key={`${r.day}${r.engine}${r.symbol}`} className="hist-row">
              <div className="hist-stock">
                <time>{timeOf(r.at, r.engine)}{manyDays && <small>{r.day.slice(8)}/{r.day.slice(5, 7)}</small>}</time>
                <span>
                  <strong>{r.symbol}</strong>
                  <p>{r.reason[0]!.toUpperCase() + r.reason.slice(1)}{r.added_at ? `. On the list from ${timeOf(r.added_at, r.engine)}` : ''}</p>
                </span>
                <em className={(r.change_pct ?? 0) > 0 ? 'up' : (r.change_pct ?? 0) < 0 ? 'down' : 'flat'}>{r.change_pct === null ? '' : `${signed(r.change_pct, 1)}%`}</em>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

type Tab = 'setups' | 'stocks' | 'missed' | 'rules';
type Group = (typeof GROUPS)[number]['id'];

/** Every stock, setup and trade the engines ever had, and each step of it. Read only. */
export default function HistoryScreen({ onBack }: { onBack: () => void }) {
  const [days, setDays] = useState<HistoryDay[]>([]);
  const [period, setPeriod] = useState('');
  const [engine, setEngine] = useState('');
  const [ledger, setLedger] = useState('');
  const [typed, setTyped] = useState('');
  const [symbol, setSymbol] = useState('');
  const [tab, setTab] = useState<Tab>('setups');
  const [group, setGroup] = useState<Group | null>(null);
  const [rows, setRows] = useState<HistorySetup[] | null>(null);
  const [counts, setCounts] = useState<Partial<Record<HistoryStatus, number>>>({});
  const [stocks, setStocks] = useState<HistoryStock[]>([]);
  const [missed, setMissed] = useState<{ rows: HistoryMissed[]; failed: HistoryScanFailure[] }>({ rows: [], failed: [] });
  const [rules, setRules] = useState<HistoryRule[]>([]);
  const [size, setSize] = useState(PAGE);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const loading = useRef(0);

  useEffect(() => {
    get<{ days: HistoryDay[] }>('days', {}).then((d) => {
      setDays(d.days);
      setPeriod((p) => p || d.days[0]?.day || new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10));
    }, (e: Error) => setError(e.message));
  }, []);
  useEffect(() => {
    const t = setTimeout(() => setSymbol(typed.trim()), 300);
    return () => clearTimeout(t);
  }, [typed]);

  const params = useMemo(() => {
    const last = days[0]?.day ?? period;
    const [from, to] = period === 'week' ? [minusDays(last, 6), last] : period === 'month' ? [minusDays(last, 29), last] : period === 'all' ? ['2020-01-01', last] : [period, period];
    return { from, to, engine, ledger, symbol };
  }, [period, days, engine, ledger, symbol]);
  const manyDays = params.from !== params.to;
  // The group with something in it that says most, until one is chosen.
  const count = useCallback((g: (typeof GROUPS)[number]): number => g.statuses.reduce((n, s) => n + (counts[s] ?? 0), 0), [counts]);

  const load = useCallback(async (signal?: AbortSignal) => {
    if (!params.from) return;
    const turn = ++loading.current;
    const fresh = (): boolean => turn === loading.current && !signal?.aborted;
    try {
      if (tab === 'stocks') {
        const r = await get<{ rows: HistoryStock[] }>('stocks', { ...params, limit: String(Math.max(size, 300)) }, signal);
        if (fresh()) setStocks(r.rows);
      } else if (tab === 'missed') {
        const r = await get<{ rows: HistoryMissed[]; failed: HistoryScanFailure[] }>('missed', { ...params, limit: '500' }, signal);
        if (fresh()) setMissed(r);
      } else if (tab === 'rules') {
        const r = await get<{ rows: HistoryRule[] }>('rules', params, signal);
        if (fresh()) setRules(r.rows);
      } else {
        const wanted: ReadonlyArray<string> = GROUPS.find((g) => g.id === group)?.statuses ?? [''];
        const parts = await Promise.all(wanted.map((status) => get<{ rows: HistorySetup[]; counts: Partial<Record<HistoryStatus, number>> }>('setups', { ...params, status, limit: String(size) }, signal)));
        if (!fresh()) return;
        setCounts(parts[0]!.counts);
        setRows(parts.flatMap((p) => p.rows).filter((r) => group !== null || r.status !== 'BRIEF').sort((a, b) => b.first_seen.localeCompare(a.first_seen)));
      }
      setError(null);
    } catch (e) {
      if (fresh()) setError(e instanceof Error ? e.message : 'The history could not be loaded.');
    }
  }, [params, tab, group, size]);

  useEffect(() => {
    const stop = new AbortController();
    void load(stop.signal);
    // Only the latest day can still change.
    const live = params.to === days[0]?.day ? setInterval(() => { if (!document.hidden) void load(stop.signal); }, REFRESH_MS) : null;
    return () => { stop.abort(); if (live) clearInterval(live); };
  }, [load, params.to, days]);

  const download = async (): Promise<void> => {
    setSaving(true);
    try {
      const all: HistorySetup[] = [];
      for (;;) {
        const r = await get<{ rows: HistorySetup[] }>('setups', { ...params, limit: String(EXPORT_PAGE), offset: String(all.length) });
        all.push(...r.rows);
        if (r.rows.length < EXPORT_PAGE) break;
      }
      const url = URL.createObjectURL(new Blob(['\ufeff', toCsv(all)], { type: 'text/csv' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: `history-${params.from}${manyDays ? `-to-${params.to}` : ''}.csv` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The file could not be made.');
    } finally {
      setSaving(false);
    }
  };

  const restart = (fn: () => void) => (): void => { fn(); setSize(PAGE); setOpen(null); };
  const total = group === null ? GROUPS.filter((g) => g.id !== 'brief').reduce((n, g) => n + count(g), 0) : count(GROUPS.find((g) => g.id === group)!);

  return (
    <div className="hist">
      <button type="button" className="back" onClick={onBack}>
        <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M12 4l-6 6 6 6" /></svg>
        More
      </button>
      <div className="hist-top">
        <h1>History</h1>
        <div className="seg" role="group" aria-label="What to show">
          {([['setups', 'Setups'], ['stocks', 'Stocks'], ['missed', 'Missed'], ['rules', 'Rules']] as const).map(([id, name]) => (
            <button key={id} type="button" aria-pressed={tab === id} onClick={restart(() => setTab(id))}>{name}</button>
          ))}
        </div>
      </div>
      <div className="hist-filters">
        <select aria-label="Day" value={period} onChange={(e) => restart(() => setPeriod(e.target.value))()}>
          <option value="week">Last 7 days</option><option value="month">Last 30 days</option><option value="all">All days</option>
          {days.length === 0 && period && !['week', 'month', 'all'].includes(period) && <option value={period}>{dayWords(period)}</option>}
          {days.map((d) => <option key={d.day} value={d.day}>{dayWords(d.day)} · {d.trades} trade{d.trades === 1 ? '' : 's'}</option>)}
        </select>
        <select aria-label="Engine" value={engine} onChange={(e) => restart(() => setEngine(e.target.value))()}>
          <option value="">All engines</option><option value="equity">Stocks</option><option value="fno">F&amp;O</option><option value="us">US stocks</option>
        </select>
        {tab !== 'rules' && tab !== 'missed' && (
          <select aria-label="Paper or live" value={ledger} onChange={(e) => restart(() => setLedger(e.target.value))()}>
            <option value="">Paper and live</option><option value="PAPER">Paper</option><option value="LIVE">Live</option>
          </select>
        )}
        <input type="search" aria-label="Stock" placeholder="Stock name" value={typed} onChange={(e) => { setTyped(e.target.value); setSize(PAGE); setOpen(null); }} />
      </div>
      {error && <div className="notice is-bad" role="alert">{error}</div>}

      {tab === 'rules' && <Rules rows={rules} />}
      {tab === 'missed' && <Missed {...missed} manyDays={manyDays} />}
      {tab === 'stocks' && <Stocks rows={stocks} manyDays={manyDays} onOpen={(s) => { setTyped(s); setSymbol(s); restart(() => { setGroup(null); setTab('setups'); })(); }} />}
      {tab === 'setups' && (
        <>
          <div className="hist-groups" role="group" aria-label="What became of it">
            <button type="button" aria-pressed={group === null} onClick={restart(() => setGroup(null))}>All</button>
            {GROUPS.filter((g) => count(g) > 0 || g.id === group).map((g) => (
              <button key={g.id} type="button" aria-pressed={group === g.id} onClick={restart(() => setGroup(g.id))}>{g.name}<b>{count(g).toLocaleString('en-IN')}</b></button>
            ))}
          </div>
          {rows === null ? !error && <p role="status">Opening…</p> : rows.length === 0 ? <p>Nothing here for this choice.</p> : (
            <ul>{rows.map((s) => <Row key={s.key} s={s} manyDays={manyDays} open={open === s.key} onToggle={() => setOpen(open === s.key ? null : s.key)} />)}</ul>
          )}
          <div className="hist-top">
            {rows !== null && rows.length < total ? <button type="button" className="hist-btn" disabled={size >= EXPORT_PAGE} onClick={() => setSize((n) => n + 200)}>Show more</button> : <span />}
            <button type="button" className="hist-btn" disabled={saving || total === 0} onClick={() => void download()}>{saving ? 'Preparing…' : 'Download as a spreadsheet'}</button>
          </div>
        </>
      )}
    </div>
  );
}
