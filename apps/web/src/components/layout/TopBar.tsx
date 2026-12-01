'use client';

import { useId, useState } from 'react';
import type { EngineId, PlatformStateResponse } from '../../lib/types';
import { ConfirmModal } from '../ui/ConfirmModal';
import { StatusPill } from '../ui/StatusPill';

const TABS: readonly { id: EngineId; label: string }[] = [
  { id: 'equity', label: 'Intraday & Swing' },
  { id: 'fno', label: 'F&O' },
  { id: 'commodities', label: 'Commodities' },
];

export function TopBar({
  activeTab,
  onSelectTab,
  state,
  offline,
  onRetryWs,
  onToggleForceHttp,
  onKillAllLive,
}: {
  activeTab: EngineId;
  onSelectTab: (tab: EngineId) => void;
  state: PlatformStateResponse | null;
  offline: boolean;
  onRetryWs: () => Promise<void>;
  onToggleForceHttp: (force: boolean) => Promise<void>;
  onKillAllLive: () => Promise<void>;
}) {
  const popoverId = useId();
  const [killOpen, setKillOpen] = useState(false);
  const [killing, setKilling] = useState(false);

  const transport = state?.transport;
  const isHttp = transport?.mode === 'HTTP_POLLING';
  const isWsLive = transport?.mode === 'WS_LIVE';
  const pollSec = transport ? (transport.pollIntervalMs / 1000).toFixed(1) : '2.5';
  const rest = state?.restBudget;
  const orderRate = state?.orderRate;
  const token = state?.token;

  return (
    <>
      <header className="tf-topbar">
        {/* Left: Brand + 3 Primary Tabs with live independent mode & run badges */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 18, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: 2,
                background: offline ? 'var(--signal-sell)' : 'var(--signal-buy)',
                display: 'inline-block',
              }}
            />
            <span style={{ fontWeight: 700, fontSize: 13.5, letterSpacing: '-0.02em' }}>TradeForger</span>
          </div>

          <nav aria-label="Trading engines" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {TABS.map((tab) => {
              const eng = state?.engines[tab.id];
              const isSelected = activeTab === tab.id;
              const isLive = eng?.mode === 'LIVE';
              const isOn = eng?.isRunning ?? false;
              const badgeTone = !eng ? 'neutral' : isLive ? 'live' : 'paper';

              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => onSelectTab(tab.id)}
                  style={{
                    height: 36,
                    padding: '0 12px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 8,
                    borderRadius: 5,
                    border: isSelected ? '1px solid var(--border-strong)' : '1px solid transparent',
                    background: isSelected ? 'var(--bg-elevated)' : 'transparent',
                    color: isSelected ? 'var(--text-primary)' : 'var(--text-secondary)',
                    fontWeight: isSelected ? 600 : 500,
                    fontSize: 12.5,
                  }}
                >
                  <span>{tab.label}</span>
                  <StatusPill tone={badgeTone} pulse={Boolean(isLive && isOn)}>
                    {eng ? `${eng.mode} · ${isOn ? 'ON' : 'OFF'}` : '—'}
                  </StatusPill>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Right: Token pill, WS/HTTP Transport pill + popover, SEBI OPS gauge, REST budget, Kill All Live */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          {/* Existing Upstox Token Status Pill */}
          {token?.hasTradingToken ? (
            <StatusPill tone="buy">Upstox Auth OK</StatusPill>
          ) : token?.loginUrl ? (
            <a
              href={token.loginUrl}
              className="tf-btn tf-btn-amber"
              style={{ height: 24, padding: '0 8px', fontSize: 11, textDecoration: 'none' }}
            >
              Connect Upstox
            </a>
          ) : (
            <StatusPill tone="sell">{offline ? 'Engine Offline' : 'No Token'}</StatusPill>
          )}

          {/* Data Transport Status Pill + Native Popover */}
          <button
            type="button"
            popoverTarget={popoverId}
            className="tf-btn tabular"
            style={{
              height: 26,
              padding: '0 9px',
              fontSize: 11,
              borderColor: isHttp ? 'var(--mode-paper-border)' : isWsLive ? 'var(--signal-buy-border)' : 'var(--border-hairline)',
              background: isHttp ? 'var(--mode-paper-bg)' : isWsLive ? 'var(--signal-buy-bg)' : 'var(--bg-elevated)',
              color: isHttp ? 'var(--mode-paper)' : isWsLive ? 'var(--signal-buy)' : 'var(--text-secondary)',
            }}
          >
            {isWsLive
              ? `WS Live (${transport?.wsSubscribedKeys ?? 0} keys)`
              : isHttp
                ? `HTTP Fallback (${pollSec}s)`
                : 'Connecting...'}
          </button>

          <div id={popoverId} popover="auto" className="tf-popover">
            <div style={{ fontWeight: 600, fontSize: 12, marginBottom: 8 }}>Market Data Transport</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '4px 8px', fontSize: 11.5, color: 'var(--text-secondary)', marginBottom: 10 }}>
              <span>Active Mode</span>
              <span className="mono" style={{ color: 'var(--text-primary)' }}>{transport?.mode ?? '—'}</span>
              <span>WS Subscribed</span>
              <span className="tabular">{transport?.wsSubscribedKeys ?? 0} keys</span>
              <span>HTTP Overflow</span>
              <span className="tabular">{transport?.httpOverflowKeys ?? 0} keys</span>
              <span>HTTP 429 Backoffs</span>
              <span className="tabular">{transport?.http429Count ?? 0}</span>
            </div>
            {transport?.failoverReason && (
              <div style={{ fontSize: 11, color: 'var(--mode-paper)', marginBottom: 10, padding: '6px 8px', background: 'var(--mode-paper-bg)', borderRadius: 4 }}>
                {transport.failoverReason}
              </div>
            )}
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className="tf-btn tf-btn-primary"
                style={{ flex: 1, height: 26, fontSize: 11 }}
                onClick={() => void onRetryWs()}
              >
                Retry WS
              </button>
              <button
                type="button"
                className={`tf-btn ${transport?.forcedHttp ? 'tf-btn-amber' : ''}`}
                style={{ flex: 1, height: 26, fontSize: 11 }}
                onClick={() => void onToggleForceHttp(!transport?.forcedHttp)}
              >
                {transport?.forcedHttp ? 'Unpin HTTP' : 'Force HTTP'}
              </button>
            </div>
          </div>

          {/* Combined SEBI Order-Rate Gauge */}
          <div
            className="tf-hide-md tabular"
            title="Combined SEBI live order rate across all 3 engines (strictly < 10 req/s)"
            style={{
              fontSize: 11,
              color: 'var(--text-secondary)',
              padding: '3px 7px',
              border: '1px solid var(--border-hairline)',
              borderRadius: 4,
              background: 'var(--bg-canvas)',
            }}
          >
            OPS <strong style={{ color: 'var(--text-primary)' }}>{orderRate?.opsCurrent ?? 0}/10</strong>
          </div>

          {/* REST 30-min Budget Meter */}
          <div
            className="tf-hide-md tabular"
            title="Shared Upstox REST 30-minute ceiling (1,400 safe internal cap vs 2,000 hard limit)"
            style={{
              fontSize: 11,
              color: 'var(--text-secondary)',
              padding: '3px 7px',
              border: '1px solid var(--border-hairline)',
              borderRadius: 4,
              background: 'var(--bg-canvas)',
            }}
          >
            REST <strong style={{ color: rest && rest.utilizationPct30m > 80 ? 'var(--mode-paper)' : 'var(--text-primary)' }}>
              {rest ? `${rest.used30m}/${rest.limit30m}` : '—'}
            </strong>
          </div>

          {/* Compact Red Kill All Live Button */}
          <button
            type="button"
            className="tf-btn tf-btn-danger"
            disabled={offline}
            onClick={() => setKillOpen(true)}
            style={{ height: 28, padding: '0 10px', fontWeight: 600 }}
          >
            Kill All Live
          </button>
        </div>
      </header>

      <ConfirmModal
        open={killOpen}
        title="Kill All LIVE Engines & Positions?"
        description="Immediately closes all open LIVE positions across Equity, F&O, and Commodities and pauses all LIVE engines. Running PAPER engines and PAPER ledgers will NOT be touched."
        confirmLabel="Execute Kill All Live"
        tone="danger"
        requirePhrase="KILL LIVE"
        pending={killing}
        onClose={() => setKillOpen(false)}
        onConfirm={async () => {
          setKilling(true);
          try {
            await onKillAllLive();
            setKillOpen(false);
          } finally {
            setKilling(false);
          }
        }}
      />
    </>
  );
}
