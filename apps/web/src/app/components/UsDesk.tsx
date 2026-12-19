'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Panel, Pill, Stat, Note, inputStyle, buttonStyle, api, qualityColor } from './ui.tsx';

/** Mirrors `UsEngine.view()` in apps/engine/src/us/engine.ts. */
interface UsPositionView {
  id: string;
  broker: 'PAPER' | 'UPSTOX';
  symbol: string;
  strategyId: string;
  state: string;
  quantity: number;
  plannedQuantity: number;
  plannedEntry: number;
  entryPrice: number | null;
  initialStop: number;
  stop: number;
  target: number;
  openedAt: number;
  closedAt: number | null;
  exitPrice: number | null;
  exitReason: string | null;
  netPnl: number;
  rMultiple: number | null;
  charges: number;
  tags: string[];
  lastError: string | null;
  ltp?: number | null;
  priceAgeSec?: number | null;
  unrealised?: number;
}

interface UsSetupView {
  symbol: string;
  broker: 'PAPER' | 'UPSTOX';
  strategyId: string;
  quality: number;
  entry: number;
  stop: number;
  target: number;
  rewardRisk: number;
  agreeing: string[];
  reasons: string[];
  blockers: string[];
  tags: string[];
}

interface UsDecision {
  at: number;
  broker: 'PAPER' | 'UPSTOX';
  symbol: string;
  strategyId: string;
  outcome: string;
  detail: string;
}

type UsConfig = Record<string, unknown> & {
  universe: string[];
  entryWindows: Array<{ from: string; to: string }>;
};

interface UsState {
  power: 'ON' | 'OFF';
  status: 'ON' | 'DRAINING' | 'OFF';
  running: boolean;
  mode: 'PAPER' | 'LIVE';
  armedUntil: number | null;
  autoTrade: boolean;
  halt: string | null;
  clock: { ny: string; nyDate: string };
  session: { openMs: number | null; closeMs: number | null; source: string; open: boolean; squareOffMs: number | null; liveEntryBlock: string | null };
  data: { provider: string; error: string | null; barsAgeSec: number | null; symbols: number; calls: number; lastCycleMs: number; instrumentMaster: number | null };
  funds: { available_to_trade: number; cash: number; unsettled_cash: number; exchange_rate: number | null; at: number } | null;
  fundsError: string | null;
  today: { key: string; entries: Record<'PAPER' | 'UPSTOX', number>; realised: Record<'PAPER' | 'UPSTOX', number> };
  pnl: { paper: { realised: number; unrealised: number }; live: { realised: number; unrealised: number } };
  positions: UsPositionView[];
  closed: UsPositionView[];
  outsideHoldings: Array<{ symbol: string; quantity: number }>;
  setups: UsSetupView[];
  decisions: UsDecision[];
  ranking: { live: string[]; stats: Array<{ strategyId: string; trades: number; expectancyR: number; winRate: number; netPnl: number }>; at: number | null };
  config: UsConfig;
}

const usd = (n: number | null | undefined, d = 2): string =>
  n === null || n === undefined || !Number.isFinite(n) ? '—' : `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
const pnlColor = (n: number): string => (n > 0 ? 'var(--ok)' : n < 0 ? 'var(--danger)' : 'var(--fg)');
const ist = (ms: number | null): string =>
  ms === null ? '—' : new Date(ms).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });

const th: React.CSSProperties = { textAlign: 'left', padding: '6px 8px', fontSize: 10.5, color: 'var(--muted)', fontWeight: 600, textTransform: 'uppercase', whiteSpace: 'nowrap' };
const td: React.CSSProperties = { padding: '6px 8px', fontSize: 12, borderTop: '1px solid var(--line)', whiteSpace: 'nowrap' };
const ghost: React.CSSProperties = { ...buttonStyle, background: 'var(--panel-subtle)', color: 'var(--fg)', border: '1px solid var(--line)', boxShadow: 'none' };
const danger: React.CSSProperties = { ...buttonStyle, background: 'var(--danger)' };

/** Numeric settings shown in the form: [key, label, step]. */
const NUMBER_FIELDS: ReadonlyArray<readonly [string, string, number]> = [
  ['riskPct', 'Risk per LIVE trade %', 0.1],
  ['budgetUsd', 'Fixed budget per trade $', 10],
  ['maxPositionUsd', 'LIVE max per position $', 50],
  ['maxDeployedUsd', 'LIVE max deployed $', 100],
  ['maxOpenPositions', 'LIVE max open positions', 1],
  ['maxEntriesPerDay', 'LIVE max entries / day', 1],
  ['dailyLossLimitPct', 'LIVE daily loss limit %', 0.25],
  ['minRewardRisk', 'LIVE min R:R', 0.1],
  ['minStopPct', 'LIVE min stop %', 0.05],
  ['minQuality', 'LIVE min quality', 1],
  ['minPriceUsd', 'Min share price $', 1],
  ['timeStopMin', 'Time stop (min, 0 = off)', 5],
  ['trailStartR', 'Trail starts at R', 0.25],
  ['trailGapR', 'Trail gap R', 0.1],
  ['reentryCooldownMin', 'Re-entry cooldown (min)', 5],
  ['liveTopStrategies', 'LIVE uses top N strategies', 1],
  ['liveMinTrades', 'Min PAPER trades to rank', 1],
  ['paperCapitalUsd', 'PAPER capital $', 500],
  ['paperMaxPositionUsd', 'PAPER max per position $', 100],
  ['paperMaxOpenPositions', 'PAPER max open positions', 1],
];
const BOOL_FIELDS: ReadonlyArray<readonly [string, string]> = [
  ['marketFilter', 'LIVE: longs only when SPY trends up'],
  ['dailyTrendFilter', 'LIVE: skip stocks in a daily downtrend'],
  ['allowFractional', 'Fractional shares'],
  ['trail', 'Trailing stop'],
  ['paperShadowWhenLive', 'Keep PAPER learning while LIVE'],
];

export default function UsDesk({ onToast }: { onToast: (msg: string, kind?: 'ok' | 'error') => void }) {
  const [s, setS] = useState<UsState | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Record<string, string | boolean> | null>(null);

  const load = useCallback(async () => {
    const r = await api<UsState>('/api/proxy/engines/us/state');
    if (r.ok) {
      setS(r.data);
      setErr(null);
    } else {
      setErr(r.error);
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 3_000);
    return () => clearInterval(t);
  }, [load]);

  const post = async (path: string, body: unknown, ok: string): Promise<boolean> => {
    setBusy(true);
    const r = await api(`/api/proxy/engines/us${path}`, body);
    setBusy(false);
    if (!r.ok) {
      onToast(`US: ${r.error}`, 'error');
      return false;
    }
    onToast(ok);
    void load();
    return true;
  };

  const startEdit = () => {
    if (!s) return;
    const c = s.config;
    const d: Record<string, string | boolean> = {
      universe: c.universe.join(', '),
      entryWindows: c.entryWindows.map((w) => `${w.from}-${w.to}`).join(', '),
      squareOffEt: String(c['squareOffEt'] ?? '15:45'),
      sizingMode: String(c['sizingMode'] ?? 'RISK_BASED'),
    };
    for (const [k] of NUMBER_FIELDS) d[k] = String(c[k] ?? '');
    for (const [k] of BOOL_FIELDS) d[k] = Boolean(c[k]);
    setDraft(d);
  };

  const saveConfig = async () => {
    if (!draft) return;
    const body: Record<string, unknown> = {
      universe: String(draft['universe']).split(/[\s,]+/).map((x) => x.trim().toUpperCase()).filter(Boolean),
      entryWindows: String(draft['entryWindows']).split(',').map((w) => w.trim()).filter(Boolean).map((w) => {
        const [from, to] = w.split('-').map((x) => x.trim());
        return { from, to };
      }),
      squareOffEt: draft['squareOffEt'],
      sizingMode: draft['sizingMode'],
    };
    for (const [k] of NUMBER_FIELDS) body[k] = Number(draft[k]);
    for (const [k] of BOOL_FIELDS) body[k] = draft[k] === true;
    if (await post('/config', body, 'US settings saved')) setDraft(null);
  };

  const arm = async () => {
    const typed = window.prompt('Real money on your Upstox US account.\nLIVE trades only the top-ranked PAPER strategies, long-only, and lasts until today\'s US close.\n\nType LIVE to arm:');
    if (typed !== 'LIVE') return;
    await post('/mode/arm', { confirmation: 'LIVE' }, 'US engine armed LIVE until the US close');
  };

  if (!s) {
    return (
      <Panel title="US Stocks" subtitle="Upstox US · PAPER & LIVE auto-trading">
        <Note kind={err ? 'danger' : 'muted'}>{err ? `US engine unavailable: ${err}` : 'Loading…'}</Note>
      </Panel>
    );
  }

  const live = s.mode === 'LIVE';
  const off = s.power === 'OFF';
  const statusColor = s.status === 'ON' ? 'var(--ok)' : s.status === 'DRAINING' ? 'var(--warn)' : 'var(--muted)';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Panel
        title="US Stocks Engine"
        subtitle={<>Upstox US · long-only intraday · prices from {s.data.provider} · exits are managed by the engine (Upstox US has no stop orders)</>}
        right={
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <Pill color={statusColor}>POWER {s.status}</Pill>
            <Pill color={live ? 'var(--danger)' : 'var(--accent)'}>{s.mode}</Pill>
            {s.autoTrade && <Pill color="var(--ok)">AUTO ON</Pill>}
          </div>
        }
      >
        {s.halt && <Note kind="danger">Halted: {s.halt}</Note>}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" disabled={busy} style={off ? buttonStyle : ghost}
            onClick={() => void post('/power', { power: off ? 'ON' : 'OFF' }, off ? 'US engine powered ON' : 'US engine powered OFF — no US data or API calls')}>
            {off ? 'Power ON' : 'Power OFF'}
          </button>
          {!off && (
            <button type="button" disabled={busy} style={s.autoTrade ? ghost : buttonStyle}
              onClick={() => void post('/autotrade', { enabled: !s.autoTrade }, s.autoTrade ? 'US auto-trading paused' : 'US auto-trading started')}>
              {s.autoTrade ? 'Pause auto-trading' : 'Start auto-trading'}
            </button>
          )}
          {!off && !live && <button type="button" disabled={busy} style={ghost} onClick={() => void arm()}>Arm LIVE…</button>}
          {live && <button type="button" disabled={busy} style={ghost} onClick={() => void post('/mode/disarm', {}, 'US engine back to PAPER')}>Disarm to PAPER</button>}
          {s.halt && <button type="button" disabled={busy} style={ghost} onClick={() => void post('/halt/reset', {}, 'US halt cleared')}>Clear halt</button>}
          <button type="button" disabled={busy} style={danger}
            onClick={() => { if (window.confirm('Exit every US position (PAPER and LIVE) and halt the US engine?')) void post('/kill', {}, 'US kill switch fired'); }}>
            Kill US
          </button>
        </div>
        {off && s.status === 'DRAINING' && <Note kind="warn">Powered OFF — still managing {s.positions.length} open position(s) until they close.</Note>}
        {off && s.status === 'OFF' && <Note>Powered OFF: no timers, no price data, no Upstox calls.</Note>}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 8 }}>
          <Stat label="New York" value={`${s.clock.ny} · ${s.session.open ? 'OPEN' : 'CLOSED'}`} color={s.session.open ? 'var(--ok)' : 'var(--muted)'} />
          <Stat label="Session (IST)" value={s.session.openMs ? `${ist(s.session.openMs)}–${ist(s.session.closeMs)}` : 'closed today'} />
          <Stat label="Square-off (IST)" value={ist(s.session.squareOffMs)} />
          <Stat label="PAPER today" value={usd(s.pnl.paper.realised + s.pnl.paper.unrealised)} color={pnlColor(s.pnl.paper.realised + s.pnl.paper.unrealised)} />
          <Stat label="LIVE today" value={usd(s.pnl.live.realised + s.pnl.live.unrealised)} color={pnlColor(s.pnl.live.realised + s.pnl.live.unrealised)} />
          <Stat label="Entries P / L" value={`${s.today.entries.PAPER} / ${s.today.entries.UPSTOX}`} />
          <Stat label="US cash (settled)" value={s.funds ? usd(s.funds.cash) : s.fundsError ? 'error' : '—'} />
          <Stat label="Data" value={s.data.error ? 'error' : s.data.barsAgeSec === null ? '—' : `${s.data.symbols} sym · ${s.data.barsAgeSec}s`} color={s.data.error ? 'var(--danger)' : undefined} />
        </div>
        {s.session.liveEntryBlock && s.session.open && <Note>LIVE entries paused now: {s.session.liveEntryBlock}</Note>}
        {s.data.error && <Note kind="warn">Price data: {s.data.error}</Note>}
        {s.fundsError && <Note kind="warn">Upstox US funds: {s.fundsError}</Note>}
        {live && s.armedUntil && <Note kind="warn">LIVE until {ist(s.armedUntil)} IST — re-arm each US session.</Note>}
      </Panel>

      <Panel title="Open US positions" subtitle="Stops, targets and trails are checked every 2 s against the latest price">
        {s.positions.length === 0 ? <Note>No open US positions.</Note> : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr>{['Where', 'Symbol', 'Qty', 'Entry', 'LTP', 'Stop', 'Target', 'P&L', 'Strategy', ''].map((h) => <th key={h} style={th}>{h}</th>)}</tr></thead>
              <tbody>
                {s.positions.map((p) => (
                  <tr key={p.id}>
                    <td style={td}><Pill color={p.broker === 'UPSTOX' ? 'var(--danger)' : 'var(--accent)'}>{p.broker === 'UPSTOX' ? 'LIVE' : 'PAPER'}</Pill></td>
                    <td style={{ ...td, fontWeight: 700 }}>{p.symbol}{p.state !== 'OPEN' && <span style={{ color: 'var(--warn)', fontSize: 10.5 }}> {p.state}</span>}</td>
                    <td style={td}>{p.quantity || p.plannedQuantity}</td>
                    <td style={td}>{usd(p.entryPrice ?? p.plannedEntry)}</td>
                    <td style={td}>{usd(p.ltp)}{p.priceAgeSec !== null && p.priceAgeSec !== undefined && p.priceAgeSec > 20 && <span style={{ color: 'var(--warn)', fontSize: 10.5 }}> {p.priceAgeSec}s</span>}</td>
                    <td style={td}>{usd(p.stop)}</td>
                    <td style={td}>{usd(p.target)}</td>
                    <td style={{ ...td, color: pnlColor(p.unrealised ?? 0), fontWeight: 700 }}>{usd(p.unrealised ?? 0)}</td>
                    <td style={td}>{p.strategyId}</td>
                    <td style={td}>
                      {p.state === 'OPEN' && <button type="button" style={{ ...ghost, padding: '4px 10px' }} disabled={busy}
                        onClick={() => void post('/positions/exit', { positionId: p.id }, `Exit sent: ${p.symbol}`)}>Exit</button>}
                      {p.state === 'ORPHANED' && (
                        <>
                          <button type="button" style={{ ...ghost, padding: '4px 10px' }} disabled={busy}
                            onClick={() => { if (window.confirm(`Upstox app shows ${p.symbol} still HELD? It will be managed again.`)) void post('/positions/resolve', { positionId: p.id, as: 'OPEN' }, 'Position re-opened'); }}>Held</button>{' '}
                          <button type="button" style={{ ...ghost, padding: '4px 10px' }} disabled={busy}
                            onClick={() => { if (window.confirm(`Upstox app shows ${p.symbol} NOT held (sold / never filled)?`)) void post('/positions/resolve', { positionId: p.id, as: 'CLOSED' }, 'Position closed'); }}>Not held</button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {s.outsideHoldings.length > 0 && (
          <Note>Other US holdings on the account (not touched by the engine): {s.outsideHoldings.map((h) => `${h.symbol} ×${h.quantity}`).join(', ')}</Note>
        )}
      </Panel>

      <Panel title="Live setups" subtitle={`Best long setup per stock for ${live ? 'LIVE' : 'PAPER'}; PAPER tags what LIVE would refuse`}>
        {s.setups.length === 0 ? <Note>{s.session.open ? 'No setups this cycle.' : 'US market closed — setups appear during the session.'}</Note> : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr>{['Symbol', 'Strategy', 'Q', 'Entry', 'Stop', 'Target', 'R:R', 'Status'].map((h) => <th key={h} style={th}>{h}</th>)}</tr></thead>
              <tbody>
                {s.setups.map((x) => (
                  <tr key={`${x.broker}-${x.symbol}`}>
                    <td style={{ ...td, fontWeight: 700 }}>{x.symbol}</td>
                    <td style={td}>{x.strategyId}{x.agreeing.length > 0 && <span style={{ color: 'var(--muted)' }}> +{x.agreeing.length}</span>}</td>
                    <td style={{ ...td, color: qualityColor(x.quality), fontWeight: 700 }}>{x.quality}</td>
                    <td style={td}>{usd(x.entry)}</td>
                    <td style={td}>{usd(x.stop)}</td>
                    <td style={td}>{usd(x.target)}</td>
                    <td style={td}>{x.rewardRisk.toFixed(2)}</td>
                    <td style={{ ...td, whiteSpace: 'normal', minWidth: 200, color: x.blockers.length ? 'var(--muted)' : 'var(--ok)' }}>
                      {x.blockers.length ? x.blockers.join('; ') : `tradeable${x.tags.length ? ` · tags ${x.tags.join(', ')}` : ''}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 14 }}>
        <Panel title="Decisions" subtitle="Entries, fills, exits and skips">
          {s.decisions.length === 0 ? <Note>Nothing yet.</Note> : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 360, overflowY: 'auto' }}>
              {s.decisions.map((d, i) => (
                <div key={i} style={{ fontSize: 11.5, display: 'flex', gap: 6, alignItems: 'baseline', flexWrap: 'wrap' }}>
                  <span style={{ color: 'var(--muted)', fontFamily: 'ui-monospace, monospace' }}>{ist(d.at)}</span>
                  <Pill color={d.broker === 'UPSTOX' ? 'var(--danger)' : 'var(--accent)'}>{d.broker === 'UPSTOX' ? 'LIVE' : 'PAPER'}</Pill>
                  <strong>{d.symbol}</strong>
                  <span style={{ color: d.outcome === 'ERROR' || d.outcome === 'REJECTED' ? 'var(--danger)' : 'var(--fg)' }}>{d.outcome}</span>
                  <span style={{ color: 'var(--muted)' }}>{d.detail}</span>
                </div>
              ))}
            </div>
          )}
        </Panel>

        <Panel collapsible collapseKey="us:ranking" title="Strategy ranking (US PAPER)" subtitle={`LIVE trades only the top ${String(s.config['liveTopStrategies'])} with ≥ ${String(s.config['liveMinTrades'])} trades and positive expectancy`}>
          {s.ranking.stats.length === 0 ? <Note>No closed US PAPER trades yet — LIVE has nothing to follow until PAPER builds a record.</Note> : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead><tr>{['Strategy', 'Trades', 'Exp R', 'Win %', 'Net', 'LIVE'].map((h) => <th key={h} style={th}>{h}</th>)}</tr></thead>
                <tbody>
                  {s.ranking.stats.map((r) => (
                    <tr key={r.strategyId}>
                      <td style={td}>{r.strategyId}</td>
                      <td style={td}>{r.trades}</td>
                      <td style={{ ...td, color: pnlColor(r.expectancyR) }}>{r.expectancyR.toFixed(2)}</td>
                      <td style={td}>{Math.round(r.winRate * 100)}%</td>
                      <td style={{ ...td, color: pnlColor(r.netPnl) }}>{usd(r.netPnl)}</td>
                      <td style={td}>{s.ranking.live.includes(r.strategyId) ? <Pill color="var(--ok)">YES</Pill> : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>

      {s.closed.length > 0 && (
        <Panel collapsible collapseKey="us:closed" title="Closed today and recently" subtitle="Net of charges">
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr>{['Where', 'Symbol', 'Qty', 'Entry', 'Exit', 'Why', 'Net', 'R', 'Tags'].map((h) => <th key={h} style={th}>{h}</th>)}</tr></thead>
              <tbody>
                {s.closed.map((p) => (
                  <tr key={p.id}>
                    <td style={td}>{p.broker === 'UPSTOX' ? 'LIVE' : 'PAPER'}</td>
                    <td style={{ ...td, fontWeight: 700 }}>{p.symbol}</td>
                    <td style={td}>{p.plannedQuantity}</td>
                    <td style={td}>{usd(p.entryPrice)}</td>
                    <td style={td}>{usd(p.exitPrice)}</td>
                    <td style={td}>{p.exitReason}</td>
                    <td style={{ ...td, color: pnlColor(p.netPnl), fontWeight: 700 }}>{usd(p.netPnl)}</td>
                    <td style={td}>{p.rMultiple === null ? '—' : p.rMultiple.toFixed(2)}</td>
                    <td style={td}>{p.tags.join(', ') || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      <Panel
        collapsible
        collapseKey="us:settings"
        title="US settings"
        subtitle="LIVE limits are the real-money rules; PAPER keeps looser floors so the ranking keeps learning"
        right={draft ? undefined : <button type="button" style={ghost} onClick={startEdit}>Edit</button>}
      >
        {!draft ? (
          <Note>
            Universe ({s.config.universe.length}): {s.config.universe.join(', ')} · windows {s.config.entryWindows.map((w) => `${w.from}–${w.to}`).join(', ')} NY ·
            square-off {String(s.config['squareOffEt'])} NY · risk {String(s.config['riskPct'])}% · max ${String(s.config['maxPositionUsd'])}/position
          </Note>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
              Universe (US symbols, comma-separated, max 60)
              <textarea style={{ ...inputStyle, minHeight: 60 }} value={String(draft['universe'])} onChange={(e) => setDraft({ ...draft, universe: e.target.value })} />
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
                LIVE entry windows (NY)
                <input style={inputStyle} value={String(draft['entryWindows'])} onChange={(e) => setDraft({ ...draft, entryWindows: e.target.value })} />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
                Square-off (NY)
                <input style={inputStyle} value={String(draft['squareOffEt'])} onChange={(e) => setDraft({ ...draft, squareOffEt: e.target.value })} />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
                Sizing
                <select style={inputStyle} value={String(draft['sizingMode'])} onChange={(e) => setDraft({ ...draft, sizingMode: e.target.value })}>
                  <option value="RISK_BASED">Risk-based</option>
                  <option value="FIXED_BUDGET">Fixed budget</option>
                </select>
              </label>
              {NUMBER_FIELDS.map(([k, label, step]) => (
                <label key={k} style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
                  {label}
                  <input type="number" step={step} style={inputStyle} value={String(draft[k])} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} />
                </label>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
              {BOOL_FIELDS.map(([k, label]) => (
                <label key={k} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
                  <input type="checkbox" checked={draft[k] === true} onChange={(e) => setDraft({ ...draft, [k]: e.target.checked })} />
                  {label}
                </label>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" style={buttonStyle} disabled={busy} onClick={() => void saveConfig()}>Save</button>
              <button type="button" style={ghost} onClick={() => setDraft(null)}>Cancel</button>
            </div>
          </div>
        )}
      </Panel>
    </div>
  );
}
