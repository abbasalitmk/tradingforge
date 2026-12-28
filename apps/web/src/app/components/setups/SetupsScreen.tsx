'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { ClaudeDecisionView, LiveSetupView, SetupsView } from '@/lib/home/setups';
import type { Verdict } from '@/lib/home/view';
import { clock, price } from '../home/format.ts';
import './setups.css';

const REFRESH_MS = 3_000;
const SIDE = { BUY: 'Buy', SELL: 'Sell' } as const;
const ACCOUNT = { PAPER: 'Paper', LIVE: 'Real' } as const;
const STATUS: Record<LiveSetupView['status'], readonly [string, string]> = { READY: ['Ready', 'up'], ASKS_CLAUDE: ['Asks Claude', 'wait'], BLOCKED: ['Blocked', 'flat'] };
const VERDICT: Record<Verdict, readonly [string, string]> = { CONFIRM: ['Yes', 'up'], CAUTION: ['Not sure', 'wait'], REJECT: ['No', 'down'] };
const verdictOf = (v: Verdict | null): readonly [string, string] => (v ? VERDICT[v] : ['No answer', 'flat']);
const GRADE: Record<string, string> = { OK: 'good', LATE: 'late', TIGHT: 'too close', NEAR: 'too close', WIDE: 'too far', FAR: 'too far', BAD: 'bad' };
const NIFTY = { up: 'NIFTY is going up', down: 'NIFTY is going down', flat: 'NIFTY has no direction' } as const;
const seconds = (ms: number): string => new Date(ms).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata' });

function Levels({ x, grades, was }: { x: { entry: number; stop: number; target: number; rewardRisk: number }; grades?: ClaudeDecisionView['grades']; was?: ClaudeDecisionView['was'] }) {
  const note = (now: number, old: number | undefined, grade: string | null | undefined): string => (
    old !== undefined && old !== now ? `was ${price(old)}` : grade ? GRADE[grade] ?? grade.toLowerCase() : '');
  const cells: Array<readonly [string, string, string]> = [
    ['Entry', price(x.entry), note(x.entry, was?.entry, grades?.entry)],
    ['Stop', price(x.stop), note(x.stop, was?.stop, grades?.stop)],
    ['Target', price(x.target), note(x.target, was?.target, grades?.target)],
    ['Profit for ₹1 risk', `₹${x.rewardRisk.toFixed(2)}`, was ? `was ₹${was.rewardRisk.toFixed(2)}` : ''],
  ];
  return (
    <dl className="su-levels">
      {cells.map(([name, value, small]) => <div key={name}><dt>{name}</dt><dd>{value}{small && <small>{small}</small>}</dd></div>)}
    </dl>
  );
}

function LiveRow({ s, open, onToggle, onClaude }: { s: LiveSetupView; open: boolean; onToggle: () => void; onClaude: (id: string) => void }) {
  const [word, tone] = STATUS[s.status];
  return (
    <li className="su-row" data-open={open}>
      <button type="button" className="su-head" aria-expanded={open} onClick={onToggle}>
        <span className="su-name"><strong>{s.symbol}</strong><i className={s.side === 'BUY' ? 'up' : 'down'}>{SIDE[s.side]}</i>{s.engine === 'fno' && <i>F&amp;O</i>}{s.swing && <i>Swing</i>}{s.open.length > 0 && <i className="up">Open now</i>}</span>
        <em className={tone}>{word}</em>
        <span className="su-line">{s.status === 'BLOCKED' ? `${s.rules.map((r) => r.name).join('. ')}.` : s.status === 'ASKS_CLAUDE' ? `Claude must say yes first: ${s.confirm.join(' and ')}.` : 'Every rule says yes.'}</span>
      </button>
      {open && (
        <div className="su-more">
          <Levels x={s} />
          <p>{s.strategy}. Quality {s.quality}. On the board since {clock(s.since)}.{s.volume && ` ${s.volume}.`}</p>
          {s.rules.length > 0 && (
            <>
              <h3>What stops it</h3>
              <ul className="su-rules">{s.rules.map((r) => <li key={r.name}>{r.name}{r.detail && <small>{r.detail}</small>}</li>)}</ul>
            </>
          )}
          {s.claude && (
            <button type="button" className="su-link" onClick={() => onClaude(s.claude!.id)}>
              Claude at {clock(s.claude.at)}: {verdictOf(s.claude.verdict)[0].toLowerCase()}. See why
            </button>
          )}
        </div>
      )}
    </li>
  );
}

const kindWords = (d: ClaudeDecisionView): string => {
  const problems = d.problems.join('. ');
  if (d.kind === 'entry') return 'Every rule had said yes. Claude checked it before the order.';
  if (d.kind === 'plan') return `Claude was asked for a better price${problems ? `, because: ${problems}` : ''}.`;
  return `A rule had already refused it${problems ? `: ${problems}` : ''}. Claude was asked only for its opinion.`;
};

function DecisionRow({ d, open, onToggle }: { d: ClaudeDecisionView; open: boolean; onToggle: () => void }) {
  const [word, tone] = d.verdict === 'CONFIRM' && d.was ? ['New price', 'up'] as const : verdictOf(d.verdict);
  return (
    <li className="su-row" data-open={open} id={`d-${d.id}`}>
      <button type="button" className="su-head" aria-expanded={open} onClick={onToggle}>
        <span className="su-name"><time>{clock(d.at)}</time><strong>{d.symbol}</strong><i className={d.side === 'BUY' ? 'up' : 'down'}>{SIDE[d.side]}</i></span>
        <em className={tone}>{word}</em>
        <span className="su-line">{d.why}</span>
        <span className="su-out">
          {d.outcomes.map((o, i) => <span key={i} className={o.tone}>{o.ledger ? `${ACCOUNT[o.ledger]}: ` : ''}{o.text}</span>)}
        </span>
      </button>
      {open && (
        <div className="su-more">
          <p>{kindWords(d)}</p>
          <Levels x={d} grades={d.grades} was={d.was} />
          {d.waitMin !== null && <p>The order waits up to {d.waitMin} minutes for {price(d.entry)}.</p>}
          {d.reasons.length > 0 && <><h3>Claude&apos;s reasons</h3><ul className="su-chips">{d.reasons.map((r) => <li key={r}>{r}</li>)}</ul></>}
          {d.saw.length > 0 && (
            <>
              <h3>What Claude was told</h3>
              <dl className="su-saw">{d.saw.map((x) => <div key={x.name}><dt>{x.name}</dt><dd>{x.value}</dd></div>)}</dl>
            </>
          )}
          <p>{d.strategy}.{d.verdict !== null && ` Claude was ${d.confidence}% sure.`}{d.seconds > 0 ? ` It took ${d.seconds} seconds.` : ''}</p>
        </div>
      )}
    </li>
  );
}

type Filter = 'all' | Verdict | 'traded';
const FILTERS: ReadonlyArray<readonly [Filter, string]> = [['all', 'All'], ['CONFIRM', 'Yes'], ['CAUTION', 'Not sure'], ['REJECT', 'No'], ['traded', 'Ordered']];
const ordered = (d: ClaudeDecisionView): boolean => d.outcomes.some((o) => ['Bought', 'Sold', 'Order sent', 'Order waits for the price', 'The price never came'].includes(o.text));
const fits = (d: ClaudeDecisionView, f: Filter): boolean => f === 'all' || (f === 'traded' ? ordered(d) : d.verdict === f);

/** Every setup on the board this moment beside every answer Claude gave today. */
export default function SetupsScreen({ claudeFirst, onOpen }: { claudeFirst: boolean; onOpen: (hash: string) => void }) {
  const [view, setView] = useState<(SetupsView & { partial?: boolean }) | null>(null);
  const [error, setError] = useState(false);
  const [tab, setTab] = useState<'live' | 'claude'>(claudeFirst ? 'claude' : 'live');
  const [filter, setFilter] = useState<Filter>('all');
  const [find, setFind] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const goTo = useRef<string | null>(null);

  useEffect(() => {
    const stop = new AbortController();
    let busy = false;
    const load = async (): Promise<void> => {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const r = await fetch('/api/setups', { cache: 'no-store', signal: AbortSignal.any([stop.signal, AbortSignal.timeout(8_000)]) });
        const body = await r.json() as SetupsView;
        if (stop.signal.aborted) return;
        if (r.ok && Array.isArray(body.live)) { setView(body); setError(false); } else setError(true);
      } catch { if (!stop.signal.aborted) setError(true); } finally { busy = false; }
    };
    const now = (): void => void load();
    now();
    const timer = setInterval(now, REFRESH_MS);
    document.addEventListener('visibilitychange', now);
    return () => { stop.abort(); clearInterval(timer); document.removeEventListener('visibilitychange', now); };
  }, []);

  // From a live setup to Claude's answer on it.
  useEffect(() => {
    if (!goTo.current) return;
    document.getElementById(`d-${goTo.current}`)?.scrollIntoView({ block: 'center' });
    goTo.current = null;
  }, [open, tab]);
  const toClaude = useCallback((id: string) => { setFilter('all'); setTab('claude'); setOpen(id); goTo.current = id; }, []);
  const toggle = (id: string) => (): void => setOpen((o) => (o === id ? null : id));

  if (!view) {
    return <div className="su"><h1>Setups</h1><p role={error ? 'alert' : 'status'}>{error ? 'The trading engine is not answering. This page tries again by itself.' : 'Loading the setups'}</p></div>;
  }
  const name = find.trim().toUpperCase();
  const live = view.live.filter((s) => s.symbol.includes(name));
  const decisions = view.decisions.filter((d) => d.symbol.includes(name));
  const shown = decisions.filter((d) => fits(d, filter));
  const c = view.claude;
  return (
    <div className="su" data-tab={tab}>
      <header>
        <h1>Setups</h1>
        <span className={`su-live ${view.open && !error ? 'is-on' : ''}`}><i />{error ? `Not updating since ${seconds(view.asOf)}` : view.open ? `Live ${seconds(view.asOf)}` : 'Market closed'}</span>
      </header>
      <p>{view.nifty && `${NIFTY[view.nifty]}. `}{c && `Claude today: ${c.yes} yes, ${c.unsure} not sure, ${c.no} no.`}</p>
      {view.partial && <div className="notice">The F&amp;O setups did not load yet.</div>}
      <div className="su-bar">
        <div className="seg" role="group" aria-label="What to show">
          <button type="button" aria-pressed={tab === 'live'} onClick={() => setTab('live')}>Live now {live.length}</button>
          <button type="button" aria-pressed={tab === 'claude'} onClick={() => setTab('claude')}>Claude {decisions.length}</button>
        </div>
        <input type="search" aria-label="Find a stock" placeholder="Find a stock" value={find} onChange={(e) => setFind(e.target.value)} />
      </div>
      <div className="su-panes">
        <section className="su-pane is-live" aria-label="Setups live now">
          <h2>Live now <b>{live.length}</b></h2>
          {live.length === 0 ? <p>{name ? 'No live setup for this stock.' : view.open ? 'No setup on the board this moment.' : 'Setups appear here while the market is open.'}</p>
            : <ul>{live.map((s) => <LiveRow key={s.id} s={s} open={open === s.id} onToggle={toggle(s.id)} onClaude={toClaude} />)}</ul>}
        </section>
        <section className="su-pane is-claude" aria-label="Claude's decisions today">
          <h2>Claude&apos;s decisions today <b>{decisions.length}</b></h2>
          <div className="su-filters" role="group" aria-label="Which answers">
            {FILTERS.map(([id, label]) => <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}<b>{decisions.filter((d) => fits(d, id)).length}</b></button>)}
          </div>
          {shown.length === 0 ? <p>{decisions.length === 0 ? 'Claude has not been asked yet today.' : 'None of these.'}</p>
            : <ul>{shown.map((d) => <DecisionRow key={d.id} d={d} open={open === d.id} onToggle={toggle(d.id)} />)}</ul>}
          <button type="button" className="su-link" onClick={() => onOpen('history')}>Earlier days are in History</button>
        </section>
      </div>
    </div>
  );
}
