'use client';

import React, { useId, useState } from 'react';
import ThemeToggle from './ThemeToggle.tsx';
import { api } from './ui.tsx';

export type EngineTabId = 'equity' | 'fno';
/** Top-level tabs: the two Indian engines plus the separate US stocks engine. */
export type TopTabId = EngineTabId | 'us';

export interface EnginePowerView {
  equity: 'ON' | 'DRAINING' | 'OFF';
  fno: 'ON' | 'DRAINING' | 'OFF';
  us: 'ON' | 'DRAINING' | 'OFF';
}

export interface TopBarEngineSummary {
  mode: 'PAPER' | 'LIVE' | string;
  autoTrading: boolean;
  openCount: number;
  liveOpenCount?: number;
  paperOpenCount?: number;
  pnlTotal: number;
  hasTrip: boolean;
  /** Defaults to INR. */
  currency?: 'INR' | 'USD';
}

export interface TransportDiagnostics {
  mode: 'WS_LIVE' | 'WS_CONNECTING' | 'HTTP_POLLING';
  wsConnected: boolean;
  portfolioWsConnected: boolean;
  forcedHttp: boolean;
  consecutiveWsDrops: number;
  wsSubscribedKeys: number;
  wsByMode: Record<'ltpc' | 'full' | 'option_greeks', number>;
  pollIntervalMs: number;
  lastTickAgeMs: number | null;
  httpPollCount: number;
  http429Count: number;
  failoverCount: number;
  recoveryCount: number;
  failoverReason: string | null;
  restBudget: {
    used1s: number;
    limit1s: number;
    used1m: number;
    limit1m: number;
    used30m: number;
    limit30m: number;
    utilizationPct30m: number;
    inCooldown: boolean;
  };
  orderRate: {
    opsCurrent: number;
    opsThrottle: number;
    opsRegulatoryLimit: number;
    perMinute: number;
    limitPerMinute: number;
    per30Min: number;
    limitPer30Min: number;
  };
}

const fmtPnl = (n: number, currency: 'INR' | 'USD' = 'INR'): string => currency === 'USD'
  ? `${n >= 0 ? '+' : '−'}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  : `${n >= 0 ? '+' : ''}₹${Math.round(n).toLocaleString('en-IN')}`;

/**
 * Institutional 56px Global Top Bar.
 *
 * Shows BOTH simultaneous engines (`Equity` and `F&O`) with their live mode,
 * autopilot dot, open count, and P&L right in the primary tab bar, plus a
 * compact native `[popover]` for WebSocket / HTTP fallback diagnostics and
 * SEBI OPS / 30-min REST budget telemetry.
 */
export default function TopBar({
  activeEngine,
  onSelectEngine,
  equitySummary,
  fnoSummary,
  usSummary,
  power,
  onPowerChanged,
  transport,
  auth,
  isOffline,
  onOpenGlobalKill,
  onToast,
}: {
  activeEngine: TopTabId;
  onSelectEngine: (tab: TopTabId) => void;
  equitySummary: TopBarEngineSummary | null;
  fnoSummary: TopBarEngineSummary | null;
  usSummary?: TopBarEngineSummary | null;
  power?: EnginePowerView | undefined;
  onPowerChanged?: () => void;
  transport: TransportDiagnostics | null;
  auth?: { hasTradingToken: boolean; tradingExpiresInMs: number | null; loginUrl: string };
  isOffline: boolean;
  onOpenGlobalKill: () => void;
  onToast: (msg: string, kind?: 'ok' | 'error') => void;
}) {
  const popoverId = useId();
  const [transportBusy, setTransportBusy] = useState(false);

  const anyLive = equitySummary?.mode === 'LIVE' || fnoSummary?.mode === 'LIVE' || usSummary?.mode === 'LIVE';
  const [powerBusy, setPowerBusy] = useState(false);
  const allOff = power ? power.equity !== 'ON' && power.fno !== 'ON' && power.us !== 'ON' : false;

  const toggleAllPower = async () => {
    const turnOn = allOff;
    if (!turnOn && !window.confirm('Turn ALL engines OFF (Equity, F&O, US)?\n\nAuto-trading stops, LIVE is disarmed, and no analysis, scans, AI or market data run. Open positions stay managed until they close.')) return;
    setPowerBusy(true);
    const r = await api('/api/proxy/engines/power', { power: turnOn ? 'ON' : 'OFF' });
    setPowerBusy(false);
    if (!r.ok) return onToast(`Power: ${r.error}`, 'error');
    onToast(turnOn ? 'All engines powered ON' : 'All engines powered OFF');
    onPowerChanged?.();
  };

  const triggerTransport = async (path: '/transport/retry-ws' | '/transport/force-http', body: Record<string, unknown>, msg: string) => {
    setTransportBusy(true);
    const r = await api(`/api/proxy${path}`, body);
    setTransportBusy(false);
    if (!r.ok) return onToast(`Transport action failed: ${r.error}`, 'error');
    onToast(msg, 'ok');
  };

  const renderEngineTab = (id: TopTabId, title: string, subtitle: string, sum: TopBarEngineSummary | null) => {
    const selected = activeEngine === id;
    const isLive = sum?.mode === 'LIVE';
    return (
      <button
        key={id}
        type="button"
        role="tab"
        aria-selected={selected}
        onClick={() => onSelectEngine(id)}
        className={`tf-engine-tab ${id === 'fno' ? 'tf-engine-tab--fno' : ''}`}
      >
        <span
          className={sum?.autoTrading ? 'pulse-dot' : undefined}
          style={{
            width: 7,
            height: 7,
            borderRadius: '50%',
            background: !sum ? 'var(--muted)' : sum.hasTrip ? 'var(--warn)' : sum.autoTrading ? 'var(--ok)' : 'var(--muted)',
          }}
        />
        <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', lineHeight: 1.15 }}>
          <span style={{ fontSize: 12.5, fontWeight: 750 }}>{title}</span>
          <span className="tf-hide-sm" style={{ fontSize: 10, color: 'var(--muted)', fontWeight: 500 }}>{subtitle}</span>
        </span>
        {sum && (
          <>
            <span
              style={{
                fontSize: 10,
                fontWeight: 800,
                padding: '2px 6px',
                borderRadius: 5,
                background: isLive ? 'var(--danger)' : 'var(--accent-subtle)',
                color: isLive ? '#ffffff' : 'var(--accent-fg)',
                border: isLive ? 'none' : '1px solid var(--accent)',
              }}
            >
              {isLive ? 'LIVE' : 'PAPER'}
            </span>
            <span
              className="tabular-nums tf-hide-sm"
              style={{
                fontSize: 11,
                fontWeight: 700,
                fontFamily: 'ui-monospace, monospace',
                color: sum.pnlTotal > 0 ? 'var(--ok)' : sum.pnlTotal < 0 ? 'var(--danger)' : 'var(--muted)',
              }}
              title={`${isLive ? `LIVE (Real ${sum.currency === 'USD' ? '$' : '₹'})` : 'PAPER (Simulated)'} total P&L today`}
            >
              {fmtPnl(sum.pnlTotal, sum.currency)}
            </span>
            {(sum.liveOpenCount ?? 0) > 0 && (
              <span
                className="tabular-nums"
                title={`${sum.liveOpenCount} open LIVE (Real ₹) position(s)`}
                style={{
                  fontSize: 10,
                  fontWeight: 800,
                  padding: '1px 5px',
                  borderRadius: 999,
                  background: 'var(--danger)',
                  color: '#ffffff',
                }}
              >
                {sum.liveOpenCount}L
              </span>
            )}
            {(sum.paperOpenCount ?? 0) > 0 && (
              <span
                className="tabular-nums"
                title={`${sum.paperOpenCount} open PAPER (Simulated) position(s)`}
                style={{
                  fontSize: 10,
                  fontWeight: 700,
                  padding: '1px 5px',
                  borderRadius: 999,
                  background: 'var(--accent-subtle)',
                  color: 'var(--accent-fg)',
                  border: '1px solid var(--accent)',
                }}
              >
                {sum.paperOpenCount}P
              </span>
            )}
            {sum.liveOpenCount === undefined && sum.paperOpenCount === undefined && sum.openCount > 0 && (
              <span
                className="tabular-nums"
                style={{
                  fontSize: 10,
                  fontWeight: 700,
                  padding: '1px 5px',
                  borderRadius: 999,
                  background: 'var(--accent-subtle)',
                  color: 'var(--accent-fg)',
                }}
              >
                {sum.openCount}
              </span>
            )}
          </>
        )}
      </button>
    );
  };

  const tMode = transport?.mode ?? (isOffline ? 'HTTP_POLLING' : 'WS_CONNECTING');
  const tColor = isOffline ? 'var(--danger)' : tMode === 'WS_LIVE' ? 'var(--ok)' : 'var(--warn)';
  const tLabel = isOffline ? 'OFFLINE' : tMode === 'WS_LIVE' ? 'WS LIVE' : tMode === 'HTTP_POLLING' ? 'HTTP POLL' : 'CONNECTING';
  const restPct = transport?.restBudget.utilizationPct30m ?? 0;
  const opsPct = transport ? Math.min(100, (transport.orderRate.opsCurrent / transport.orderRate.opsRegulatoryLimit) * 100) : 0;

  return (
    <header className="tf-topbar">
      <div className="tf-topbar-inner">
        {/* Left: Brand + 2 Primary Engine Tabs */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
            <div
              style={{
                width: 30,
                height: 30,
                borderRadius: 8,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: 'linear-gradient(135deg, var(--accent) 0%, var(--fno) 100%)',
                color: '#ffffff',
                fontWeight: 900,
                fontSize: 13,
                letterSpacing: '-0.03em',
              }}
            >
              TF
            </div>
            <div className="tf-hide-sm" style={{ lineHeight: 1.1 }}>
              <div style={{ fontWeight: 800, fontSize: 14, letterSpacing: '-0.02em' }}>TradeForger</div>
              <div style={{ fontSize: 10, color: 'var(--muted)' }}>2-Engine Terminal</div>
            </div>
          </div>

          <div role="tablist" aria-label="Trading engines" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {renderEngineTab('equity', 'Equity', 'Intraday & Swing', equitySummary)}
            {renderEngineTab('fno', 'F&O', 'Futures & Options', fnoSummary)}
            {renderEngineTab('us', 'US Stocks', power?.us === 'OFF' ? 'Powered off' : 'Upstox US', usSummary ?? null)}
          </div>
        </div>

        {/* Right: Transport Telemetry Popover + Auth + Kill All Live + Theme */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {power && (
            <button
              type="button"
              disabled={powerBusy}
              onClick={() => void toggleAllPower()}
              title="Power every engine ON or OFF. OFF engines use no data, API or AI resources."
              style={{
                padding: '5px 10px',
                borderRadius: 8,
                border: `1px solid ${allOff ? 'var(--muted)' : 'var(--line)'}`,
                background: 'var(--panel-subtle)',
                color: allOff ? 'var(--muted)' : 'var(--fg)',
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {allOff ? 'All engines ON' : 'All engines OFF'}
            </button>
          )}
          <button
            type="button"
            popoverTarget={popoverId}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '5px 10px',
              borderRadius: 8,
              border: `1px solid ${tColor}`,
              background: 'var(--panel-subtle)',
              color: tColor,
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
            }}
            title="Inspect WebSocket / HTTP fallback status, SEBI OPS, and 30-min Upstox REST budget"
          >
            <span style={{ width: 6, height: 6, borderRadius: '50%', background: tColor }} />
            <span>{tLabel}</span>
            {transport && (
              <span className="tabular-nums tf-hide-sm" style={{ color: 'var(--muted)', fontFamily: 'ui-monospace, monospace' }}>
                · {transport.orderRate.opsCurrent}/{transport.orderRate.opsRegulatoryLimit} OPS · {restPct.toFixed(0)}% REST
              </span>
            )}
          </button>

          {/* Native [popover] Transport & Rate-Limit Diagnostics */}
          <div id={popoverId} popover="auto" className="tf-popover">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <strong style={{ fontSize: 13 }}>Transport &amp; Upstox Rate Limits</strong>
              <span style={{ fontSize: 10.5, fontWeight: 700, color: tColor }}>{tLabel}</span>
            </div>

            {transport ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 11.5 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  <div style={{ padding: '6px 8px', borderRadius: 7, background: 'var(--panel-subtle)', border: '1px solid var(--line)' }}>
                    <div style={{ fontSize: 10, color: 'var(--muted)' }}>Market WS</div>
                    <div style={{ fontWeight: 700, color: transport.wsConnected ? 'var(--ok)' : 'var(--warn)' }}>
                      {transport.wsConnected ? `Connected (${transport.wsSubscribedKeys} keys)` : transport.forcedHttp ? 'Forced HTTP' : 'Polling HTTP'}
                    </div>
                  </div>
                  <div style={{ padding: '6px 8px', borderRadius: 7, background: 'var(--panel-subtle)', border: '1px solid var(--line)' }}>
                    <div style={{ fontSize: 10, color: 'var(--muted)' }}>Portfolio WS</div>
                    <div style={{ fontWeight: 700, color: transport.portfolioWsConnected ? 'var(--ok)' : 'var(--muted)' }}>
                      {transport.portfolioWsConnected ? 'Streaming' : 'Standby / Pull'}
                    </div>
                  </div>
                </div>

                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 3 }}>
                    <span style={{ color: 'var(--muted)' }}>SEBI Order Rate (OPS)</span>
                    <span className="mono" style={{ fontWeight: 700 }}>
                      {transport.orderRate.opsCurrent} / {transport.orderRate.opsRegulatoryLimit} req/s (throttle {transport.orderRate.opsThrottle})
                    </span>
                  </div>
                  <div className="tf-meter-track">
                    <div
                      className="tf-meter-fill"
                      style={{ width: `${opsPct}%`, background: opsPct >= 80 ? 'var(--danger)' : opsPct >= 50 ? 'var(--warn)' : 'var(--ok)' }}
                    />
                  </div>
                </div>

                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 3 }}>
                    <span style={{ color: 'var(--muted)' }}>Upstox REST 30-min Budget</span>
                    <span className="mono" style={{ fontWeight: 700 }}>
                      {transport.restBudget.used30m} / {transport.restBudget.limit30m} ({restPct.toFixed(1)}%)
                    </span>
                  </div>
                  <div className="tf-meter-track">
                    <div
                      className="tf-meter-fill"
                      style={{ width: `${restPct}%`, background: restPct >= 85 ? 'var(--danger)' : restPct >= 65 ? 'var(--warn)' : 'var(--accent)' }}
                    />
                  </div>
                </div>

                <div style={{ fontSize: 11, color: 'var(--muted)', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                  <span>HTTP polls: {transport.httpPollCount}</span>
                  <span>429s: {transport.http429Count}</span>
                  <span>Failovers: {transport.failoverCount}</span>
                  <span>Recoveries: {transport.recoveryCount}</span>
                </div>

                {transport.failoverReason && (
                  <div style={{ fontSize: 11, color: 'var(--warn-fg)', background: 'var(--warn-subtle)', padding: '6px 8px', borderRadius: 6 }}>
                    {transport.failoverReason}
                  </div>
                )}

                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    disabled={transportBusy}
                    onClick={() => void triggerTransport('/transport/retry-ws', {}, 'WebSocket reconnect triggered')}
                    style={{
                      flex: 1,
                      padding: '6px 10px',
                      borderRadius: 7,
                      border: '1px solid var(--accent)',
                      background: 'var(--accent-subtle)',
                      color: 'var(--accent-fg)',
                      fontWeight: 700,
                      fontSize: 11.5,
                      cursor: 'pointer',
                    }}
                  >
                    Retry WebSocket
                  </button>
                  <button
                    type="button"
                    disabled={transportBusy}
                    onClick={() =>
                      void triggerTransport(
                        '/transport/force-http',
                        { enabled: !transport.forcedHttp },
                        transport.forcedHttp ? 'Released HTTP pin — resuming WS' : 'Pinned to HTTP Fallback Polling',
                      )
                    }
                    style={{
                      flex: 1,
                      padding: '6px 10px',
                      borderRadius: 7,
                      border: '1px solid var(--line-strong)',
                      background: 'var(--panel-subtle)',
                      color: 'var(--fg)',
                      fontWeight: 700,
                      fontSize: 11.5,
                      cursor: 'pointer',
                    }}
                  >
                    {transport.forcedHttp ? 'Release HTTP Pin' : 'Force HTTP'}
                  </button>
                </div>
              </div>
            ) : (
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>Transport diagnostics unavailable while engine is offline.</div>
            )}
          </div>

          {/* Upstox Auth Status */}
          {auth && (
            auth.hasTradingToken ? (
              <span
                className="tf-hide-sm"
                title="Upstox trading session authenticated"
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  padding: '4px 9px',
                  borderRadius: 8,
                  background: 'var(--ok-subtle)',
                  color: 'var(--ok-fg)',
                  border: '1px solid var(--ok)',
                }}
              >
                Upstox Auth ✓
              </span>
            ) : (
              <a
                href={auth.loginUrl}
                style={{
                  fontSize: 11,
                  fontWeight: 750,
                  padding: '5px 10px',
                  borderRadius: 8,
                  background: 'var(--warn)',
                  color: '#ffffff',
                  textDecoration: 'none',
                }}
              >
                Login Upstox
              </a>
            )
          )}

          {/* Global Emergency Kill Switch */}
          <button
            type="button"
            onClick={onOpenGlobalKill}
            style={{
              padding: '5px 11px',
              borderRadius: 8,
              border: '1px solid var(--danger)',
              background: anyLive ? 'var(--danger)' : 'var(--danger-subtle)',
              color: anyLive ? '#ffffff' : 'var(--danger-fg)',
              fontWeight: 800,
              fontSize: 11.5,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            Kill Switch
          </button>

          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
