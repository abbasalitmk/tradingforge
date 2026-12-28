'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { NavId } from '@/lib/home/route';
import type { EngineId, HomeView } from '@/lib/home/view';
import { buildLabel } from '@/lib/home/build';
import ThemeToggle from '../ThemeToggle.tsx';
import TradingModeToggle from '../TradingModeToggle.tsx';


const ICONS: Record<NavId, string> = {
  home: 'M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z',
  trades: 'M5 7h14M5 12h14M5 17h9',
  setups: 'M12 4a8 8 0 1 0 8 8M12 8a4 4 0 1 0 4 4M12 12l7-7',
  more: 'M5 7h9M18 7h1M5 17h1M10 17h9M16 5v4M8 15v4',
};
const MORE_ICON = 'M5 6h5v5H5zM14 6h5v5h-5zM5 15h5v5H5zM14 15h5v5h-5z';
const NAV: ReadonlyArray<readonly [NavId, string]> = [['home', 'Home'], ['setups', 'Setups'], ['trades', 'Trades'], ['more', 'More']];

interface SwitchProps {
  home: HomeView | null;
  offline: boolean;
  onToggleAuto: (engine: EngineId, enabled: boolean) => void;
  onModeChanged: () => void;
  onOpen: (hash: string) => void;
  onToast: (msg: string, kind?: 'ok' | 'error') => void;
}

const ENGINES: ReadonlyArray<readonly [EngineId, string]> = [['equity', 'Stocks'], ['fno', 'F&O']];

/** The switches that are used now and then: automatic trading, paper or live, the look. */
function Switches({ home, offline, onToggleAuto, onModeChanged, onOpen, onToast }: SwitchProps) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    // The "type LIVE" window opens from inside this panel: leave the panel alone while it is up.
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node) && !document.querySelector('dialog[open]')) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('dialog[open]')) setOpen(false); };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', key); };
  }, [open]);

  const live = home ? ENGINES.some(([id]) => home.engines[id].mode === 'LIVE') : false;
  const auto = home ? ENGINES.some(([id]) => home.engines[id].auto && home.engines[id].power === 'ON') : false;
  return (
    <div className="sw" ref={box}>
      <button type="button" className={`sw-open ${live ? 'is-live' : ''}`} aria-expanded={open} aria-label="Trading switches" onClick={() => setOpen(!open)}>
        <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d={ICONS.more} /></svg>
        {offline || !home ? 'Offline' : `${live ? 'LIVE' : 'Auto'} ${auto ? 'on' : 'off'}`}
      </button>
      {open && (
        <div className="sw-panel">
          {home ? ENGINES.map(([id, name]) => {
            const e = home.engines[id];
            return (
              <div className="run-row" key={id}>
                <strong>{name}</strong>
                {e.power === 'ON' ? (
                  <>
                    <button type="button" role="switch" aria-checked={e.auto} className="switch" onClick={() => onToggleAuto(id, !e.auto)}><i />{e.auto ? 'Auto on' : 'Auto off'}</button>
                    <div className="run-mode">
                      <TradingModeToggle engine={id} modeOverride={offline ? null : e.mode} hasTradingToken={home.login.ok} {...(home.login.url ? { loginUrl: home.login.url } : {})} onChange={onModeChanged} onFeedback={onToast} />
                    </div>
                  </>
                ) : <button type="button" className="link" onClick={() => { setOpen(false); onOpen('system'); }}>Switched off</button>}
              </div>
            );
          }) : <p className="quiet">The engine is not answering.</p>}
          {home?.us && <button type="button" className="link" onClick={() => { setOpen(false); onOpen('us'); }}>US stocks: {home.us.open} open</button>}
          <div className="run-row sw-look"><strong>Look</strong><div className="more-theme"><ThemeToggle /></div></div>
        </div>
      )}
    </div>
  );
}

/** The deploy that is running, asked again when the page comes back into view, so an open page shows a new one too. */
function BuildLine() {
  const [label, setLabel] = useState<string | null>(null);
  useEffect(() => {
    const ask = () => {
      if (document.visibilityState !== 'visible') return;
      void fetch('/api/build').then((r) => (r.ok ? r.json() : null)).then((b) => { const l = buildLabel(b); if (l) setLabel(l); }).catch(() => undefined);
    };
    ask();
    document.addEventListener('visibilitychange', ask);
    return () => document.removeEventListener('visibilitychange', ask);
  }, []);
  return label ? <small>{label}</small> : null;
}

/** Everyday buttons at the thumb on a phone (at the top on a computer); the occasional ones always on top. */
export function AppNav({ active, onGo, status, news, onStop, ...switches }: SwitchProps & {
  active: NavId; onGo: (id: NavId) => void; news: boolean; onStop: () => void; status: { open: boolean; label: string; bad: boolean };
}) {
  return (
    <header className="app-bar">
      <span className="app-name">TradeForger<BuildLine /></span>
      <nav className="app-nav" aria-label="Main">
        {NAV.map(([id, label]) => (
          <button key={id} type="button" aria-current={active === id ? 'page' : undefined} onClick={() => onGo(id)}>
            <svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={id === 'more' ? MORE_ICON : ICONS[id]} /></svg>
            {label}
            {id === 'home' && news && <i className="app-news"><span>New trade event</span></i>}
          </button>
        ))}
      </nav>
      <div className="app-tools">
        <span className={`app-status ${status.bad ? 'is-bad' : ''}`}><i className={status.open ? 'is-on' : ''} />{status.label}</span>
        <Switches {...switches} />
        <button type="button" className="app-stop" onClick={onStop}>Stop</button>
      </div>
    </header>
  );
}

const GROUPS: ReadonlyArray<readonly [string, ReadonlyArray<readonly [string, string, string]>]> = [
  ['Records', [
    ['history', 'History', 'Every stock, every setup and every trade, step by step'],
  ]],
  ['Find stocks', [
    ['equity/breakouts', 'Watchlist and breakouts', 'The stocks watched today, best first'],
    ['equity/scanner', 'Market scanner', 'Search more than 500 NSE stocks'],
    ['equity/analysis', 'One stock', 'Chart, levels and strategies for a stock you choose'],
  ]],
  ['Autopilot', [
    ['equity/desk', 'Stock trading rules', 'Rules, limits, Claude settings and studies'],
    ['fno/settings', 'F&O trading rules', 'Options and futures settings'],
    ['us', 'US stocks', 'Power, rules and trades'],
  ]],
  ['Options', [
    ['fno/chain', 'Option chain', 'Prices, plans and analysis'],
    ['fno/positions', 'F&O signals and safety', 'Positions, signals and limits'],
  ]],
  ['Strategies', [
    ['equity/lab', 'Strategy lab: stocks', 'Test, approve and compare strategies'],
    ['fno/lab', 'Strategy lab: F&O', 'The same for options and futures'],
  ]],
  ['System', [
    ['system', 'Connection and power', 'Upstox login, live feed, limits, engines on or off'],
  ]],
];

/** Everything that is not needed every day, one tap away. */
export function MoreScreen({ onOpen }: { onOpen: (hash: string) => void }) {
  return (
    <div className="more">
      <h1>More</h1>
      {GROUPS.map(([title, items]) => (
        <section key={title}>
          <h2>{title}</h2>
          <ul>
            {items.map(([hash, name, what]) => (
              <li key={hash}><button type="button" onClick={() => onOpen(hash)}><span><strong>{name}</strong><small>{what}</small></span>
                <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M8 4l6 6-6 6" /></svg>
              </button></li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
