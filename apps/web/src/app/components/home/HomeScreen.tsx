'use client';

import React, { useMemo, useState } from 'react';
import type { EngineId, HomePosition, HomeView, Ledger, Story } from '@/lib/home/view';
import Line from './Line.tsx';
import { clock, money, onTrack, price, resultOf, stopWords, tone } from './format.ts';

const ENGINE_NAME: Record<EngineId, string> = { equity: 'Stocks', fno: 'F&O' };
const LIST_SHORT = 5;

function OpenTrade({ p, onExit, onResolve }: { p: HomePosition; onExit: () => void; onResolve: () => void }) {
  const [sure, setSure] = useState(false);
  const at = onTrack(p, p.ltp) * 100;
  const from = onTrack(p, p.entry) * 100;
  const t = tone(p.pnl);
  return (
    <li className="trade">
      <div className="trade-head">
        <div>
          <strong>{p.symbol}</strong>
          <span>{p.waiting ? (p.side === 'BUY' ? 'Buy' : 'Sell') : p.side === 'BUY' ? 'Bought' : 'Sold'} {p.quantity.toLocaleString('en-IN')} at {price(p.entry)}</span>
        </div>
        {p.waiting ? <em className="wait">Waiting for the price</em> : <em className={t}>{money(p.pnl)}</em>}
      </div>
      {!p.waiting && (
        <div className="trade-track" role="img" aria-label={`Price ${price(p.ltp)}, stop ${price(p.stop)}, target ${price(p.target)}`}>
          <i className={t} style={{ left: `${Math.min(at, from)}%`, width: `${Math.abs(at - from)}%` }} />
          <b className={t} style={{ left: `${at}%` }} />
        </div>
      )}
      <div className="trade-foot">
        <span>Stop {price(p.stop)}</span>
        {p.orphaned
          ? <button type="button" className="is-sure" onClick={onResolve}>Needs you: check it</button>
          : !p.canExit ? <em>{p.waiting ? 'Placing…' : 'Working…'}</em> : (
            <button type="button" className={sure ? 'is-sure' : ''} onBlur={() => setSure(false)} onClick={() => { if (sure) { setSure(false); onExit(); } else setSure(true); }}>
              {sure ? (p.waiting ? 'Tap again to cancel' : 'Tap again to exit') : p.waiting ? 'Cancel order' : 'Exit'}
            </button>
          )}
        <span>Target {price(p.target)}</span>
      </div>
    </li>
  );
}

/** The whole day on one screen: the money, the line, and what is open. */
export default function HomeScreen({ home, passed, error, onExit, onStop, onResetHalt, onOpen }: {
  home: (HomeView & { partial?: boolean }) | null;
  /** Good setups a rule refused today, collected over the polls. */
  passed: Story[];
  error: string | null;
  onExit: (engine: EngineId, id: string) => void;
  onStop: () => void;
  onResetHalt: (engine: EngineId) => void;
  onOpen: (hash: string) => void;
}) {
  const [chosen, setChosen] = useState<Ledger | null>(null);
  const [pick, setPick] = useState<{ id: string; n: number } | null>(null);
  const [all, setAll] = useState(false);

  const anyLive = home ? home.engines.equity.mode === 'LIVE' || home.engines.fno.mode === 'LIVE' : false;
  const ledger: Ledger = chosen ?? (anyLive ? 'LIVE' : 'PAPER');
  const stories = useMemo(() => (home?.stories ?? []).filter((s) => s.ledger === ledger), [home?.stories, ledger]);
  // A refused setup was never in either account, so both show it.
  const line = useMemo(() => [...passed, ...stories].sort((a, b) => a.at - b.at), [passed, stories]);

  if (!home) {
    return (
      <div className="home-empty" role={error ? 'alert' : 'status'}>
        <h1>{error ? 'The trading engine is not answering' : 'Loading today'}</h1>
        {error && <p>Real-money trades keep the stop that is already at Upstox. This page tries again by itself.</p>}
        {error && <button type="button" className="btn-stop" onClick={onStop}>Stop trading</button>}
      </div>
    );
  }

  const sums = (['equity', 'fno'] as const).map((id) => ({ id, l: home.engines[id].ledgers[ledger] }));
  const net = sums.every((s) => s.l.afterCharges !== null || s.l.total === 0);
  const total = sums.reduce((a, s) => a + (s.l.afterCharges ?? s.l.total), 0);
  const positions = home.positions.filter((p) => p.ledger === ledger);
  const otherOpen = home.positions.length - positions.length;
  const halted = (['equity', 'fno'] as const).filter((id) => home.engines[id].halted);
  const shown = all ? stories : stories.slice(0, LIST_SHORT);
  const idle = home.market.open
    ? { title: `Watching ${home.watching} stocks`, line: 'No good setup yet. The first one runs through here.' }
    : { title: home.market.label, line: 'The next good stock runs through here by itself.' };

  return (
    <div className="home">
      <header className="home-money">
        <div className="seg" role="group" aria-label="Which account">
          {(['PAPER', 'LIVE'] as const).map((l) => (
            <button key={l} type="button" aria-pressed={ledger === l} onClick={() => { setChosen(l); setPick(null); }}>{l === 'PAPER' ? 'Paper' : 'Real'}</button>
          ))}
        </div>
        <h1 className={tone(total)}>{money(total)}</h1>
        <p>
          {net ? 'Today, after charges. ' : 'Today, before some charges. '}
          {sums.map((s, i) => <span key={s.id}>{i > 0 && ', '}{ENGINE_NAME[s.id]} <b>{money(s.l.afterCharges ?? s.l.total)}</b></span>)}
        </p>
      </header>

      {error && <div className="notice is-bad" role="alert">The engine stopped answering. These numbers are from {clock(home.asOf)}.</div>}
      {home.partial && !error && <div className="notice">Some of today&apos;s records did not load yet, so the list may be short.</div>}
      {!home.login.ok && (
        <div className="notice is-ask">
          <span>Log in to Upstox. Live prices and real orders need it, once a day.</span>
          {home.login.url && <a href={home.login.url}>Log in</a>}
        </div>
      )}
      {halted.map((id) => (
        <div key={id} className="notice is-bad">
          <span>{ENGINE_NAME[id]} trading is stopped by you.</span>
          <button type="button" onClick={() => onResetHalt(id)}>Start again</button>
        </div>
      ))}
      {home.finder && <div className="notice is-ask">{home.finder}. New stocks may be missed; the last list still trades.</div>}
      {home.blocked && halted.length === 0 && <div className="notice is-ask">No new trades now: {home.blocked}.</div>}

      <div className="home-main">
      <Line key={`${ledger}:${home.day}`} stories={line} candidates={home.candidates} pick={pick} idle={idle} watching={home.watching} market={home.market} asOf={home.asOf} stale={error !== null} />

      <section className="home-day">
        <h2>Today</h2>
        {stories.length === 0 ? <p className="quiet">No trade ideas yet today.</p> : (
          <ul>
            {shown.map((s) => {
              const r = resultOf(s);
              return (
                <li key={s.id}>
                  <button type="button" onClick={() => {
                    setPick((c) => ({ id: s.id, n: (c?.n ?? 0) + 1 }));
                    document.querySelector('.stage')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
                  }}>
                    <time>{clock(s.at)}</time>
                    <span><strong>{s.symbol}</strong><small>{s.trade ? s.trade.reason ?? 'Open now' : s.stoppedAt ? stopWords(s) : s.strategy}</small></span>
                    <em className={r.tone}>{r.text}</em>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {stories.length > LIST_SHORT && <button type="button" className="link" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${stories.length}`}</button>}
        {home.claudeChecks > 0 && <button type="button" className="link" onClick={() => onOpen('setups/claude')}>Claude looked at {home.claudeChecks} setups today</button>}
      </section>

      </div>

      <div className="home-side">
      <section className="home-open">
        <h2>Open trades</h2>
        {positions.length === 0 ? <p className="quiet">None right now.</p> : (
          <ul>{positions.map((p) => <OpenTrade key={p.id} p={p} onExit={() => onExit(p.engine, p.id)} onResolve={() => onOpen('trades')} />)}</ul>
        )}
        {otherOpen > 0 && <button type="button" className="link" onClick={() => setChosen(ledger === 'LIVE' ? 'PAPER' : 'LIVE')}>{otherOpen} more in {ledger === 'LIVE' ? 'Paper' : 'Real money'}</button>}
      </section>

      </div>
    </div>
  );
}
