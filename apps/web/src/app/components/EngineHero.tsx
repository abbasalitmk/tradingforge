'use client';

import React from 'react';
import TradingModeToggle, { type EngineScope } from './TradingModeToggle.tsx';

export interface EngineUnitSnapshot {
  id: EngineScope;
  mode: 'PAPER' | 'LIVE' | 'LIVE_ARMED' | 'SANDBOX';
  isArmed: boolean;
  armedUntilMs: number | null;
  autoTrading: boolean;
  manualHalt: boolean;
  strategyMode: 'INTRADAY' | 'SWING' | 'BOTH';
  sizing: { mode: 'FIXED_QTY' | 'FIXED_BUDGET' | 'RISK_BASED'; budget: number; fixedQty: number; riskPct: number };
  limits: { maxSpendPerTrade: number; maxDeployed: number; dailyLossLimitPct: number; riskCapital?: number };
  account?: { riskCapital: number; fromBroker: boolean; available: number | null; marginUtilisationPct: number; maxExposure: number; deployed: number };
  pnl: { realised: number; unrealised: number; total: number };
  liveLedger?: {
    openCount: number;
    entriesToday: number;
    deployed: number;
    pnl: { realised: number; unrealised: number; total: number };
  };
  paperLedger?: {
    openCount: number;
    entriesToday: number;
    deployed: number;
    pnl: { realised: number; unrealised: number; total: number };
  };
  shadowPaper?: {
    enabled: boolean;
    active: boolean;
    openCount: number;
    entriesToday: number;
    pnl: { realised: number; unrealised: number; total: number };
  };
  entriesToday: number;
  entriesBySession?: { MORNING: number; AFTERNOON: number };
  ordersToday: number;
  signalsCount: number;
  breakers: {
    allowEntries: boolean;
    allowExits: boolean;
    trips: Array<{ id: string; detail: string; allowExits: boolean }>;
  };
}

const signedInr = (n: number): string => `${n >= 0 ? '+' : ''}₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Per-Engine Hero Control Strip.
 *
 * Distinct visual framing for PAPER vs LIVE, giving the active engine
 * (Equity or F&O) independent PAPER/LIVE switching, Autopilot Start/Pause,
 * Shadow PAPER telemetry, Engine-scoped Kill Switch, KPI strip, and Breakers.
 */
export default function EngineHero({
  engine,
  snapshot,
  auth,
  aiRemoteModels = [],
  onToggleAuto,
  onEngineKill,
  onResetHalt,
  onModeChanged,
  onToast,
}: {
  engine: EngineScope;
  snapshot: EngineUnitSnapshot | null;
  auth?: { hasTradingToken: boolean; loginUrl: string };
  aiRemoteModels?: string[];
  onToggleAuto: () => void;
  onEngineKill: () => void;
  onResetHalt: () => void;
  onModeChanged: () => void;
  onToast: (msg: string, kind?: 'ok' | 'error') => void;
}) {
  const isFno = engine === 'fno';
  const isLive = snapshot?.mode === 'LIVE';
  const accent = isLive ? 'var(--danger)' : isFno ? 'var(--fno)' : 'var(--accent)';
  const label = isFno ? 'F&O Engine — Futures & Options (NSE_FO)' : 'Equity Engine — Intraday & Swing (NSE_EQ)';

  return (
    <section
      style={{
        background: 'var(--panel)',
        border: `1px solid ${isLive ? 'var(--danger)' : 'var(--line)'}`,
        borderTop: `3px solid ${accent}`,
        borderRadius: 12,
        padding: '14px 16px',
        boxShadow: 'var(--card-shadow)',
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}
    >
      {/* Top Row: Identity + Independent Controls */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <h2 style={{ margin: 0, fontSize: 15.5, fontWeight: 800, letterSpacing: '-0.015em' }}>{label}</h2>
          {snapshot?.shadowPaper?.active && (
            <span
              title="While LIVE runs real orders, Shadow PAPER simultaneously simulates all 36 strategies to keep rankings learning"
              style={{
                fontSize: 10.5,
                fontWeight: 700,
                padding: '2px 8px',
                borderRadius: 999,
                background: 'var(--accent-subtle)',
                border: '1px solid var(--accent)',
                color: 'var(--accent-fg)',
              }}
            >
              SHADOW PAPER ACTIVE · {snapshot.shadowPaper.openCount} open ({signedInr(snapshot.shadowPaper.pnl.total)})
            </span>
          )}
          {isLive && snapshot?.armedUntilMs && (
            <span style={{ fontSize: 11, color: 'var(--danger-fg)', fontWeight: 600 }}>
              Armed until {new Date(snapshot.armedUntilMs).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })} IST
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <TradingModeToggle
            engine={engine}
            modeOverride={snapshot ? (snapshot.mode === 'LIVE' ? 'LIVE' : 'PAPER') : null}
            hasTradingToken={auth?.hasTradingToken ?? false}
            loginUrl={auth?.loginUrl}
            onChange={() => onModeChanged()}
            onFeedback={onToast}
          />

          <button
            type="button"
            disabled={!snapshot}
            onClick={onToggleAuto}
            style={{
              padding: '6px 14px',
              borderRadius: 8,
              border: `1px solid ${snapshot?.autoTrading ? 'var(--ok)' : 'var(--line-strong)'}`,
              background: snapshot?.autoTrading ? 'var(--ok)' : 'var(--panel-subtle)',
              color: snapshot?.autoTrading ? '#ffffff' : 'var(--fg)',
              fontWeight: 750,
              fontSize: 12,
              cursor: snapshot ? 'pointer' : 'not-allowed',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <span style={{ width: 6, height: 6, borderRadius: '50%', background: snapshot?.autoTrading ? '#ffffff' : 'var(--muted)' }} />
            <span>{snapshot?.autoTrading ? 'AutoPilot RUNNING — Pause' : 'Start AutoPilot'}</span>
          </button>

          <button
            type="button"
            disabled={!snapshot}
            onClick={onEngineKill}
            style={{
              padding: '6px 11px',
              borderRadius: 8,
              border: '1px solid var(--danger)',
              background: 'var(--danger-subtle)',
              color: 'var(--danger-fg)',
              fontWeight: 750,
              fontSize: 11.5,
              cursor: snapshot ? 'pointer' : 'not-allowed',
            }}
            title={`Halt and flatten ONLY the ${isFno ? 'F&O' : 'Equity'} engine`}
          >
            Kill {isFno ? 'F&O' : 'Equity'}
          </button>
        </div>
      </div>

      {/* KPI Strip — Clearly Separated LIVE (Real Money) vs PAPER (Simulated) */}
      {snapshot && (() => {
        const livePnl = snapshot.liveLedger?.pnl ?? (isLive ? snapshot.pnl : { realised: 0, unrealised: 0, total: 0 });
        const liveOpen = snapshot.liveLedger?.openCount ?? 0;
        const liveEntries = snapshot.liveLedger?.entriesToday ?? (isLive ? snapshot.entriesToday : 0);
        const liveDeployed = snapshot.liveLedger?.deployed ?? (isLive ? (snapshot.account?.deployed ?? 0) : 0);
        const paperPnl = snapshot.paperLedger?.pnl ?? snapshot.shadowPaper?.pnl ?? (!isLive ? snapshot.pnl : { realised: 0, unrealised: 0, total: 0 });
        const paperOpen = snapshot.paperLedger?.openCount ?? snapshot.shadowPaper?.openCount ?? 0;
        const paperEntries = snapshot.paperLedger?.entriesToday ?? snapshot.shadowPaper?.entriesToday ?? (!isLive ? snapshot.entriesToday : 0);
        const paperDeployed = snapshot.paperLedger?.deployed ?? (!isLive ? (snapshot.account?.deployed ?? 0) : 0);
        const badgeStyle = (live: boolean): React.CSSProperties => ({
          fontSize: 9.5,
          fontWeight: 800,
          padding: '1px 6px',
          borderRadius: 999,
          letterSpacing: '0.04em',
          background: live ? 'var(--danger)' : 'var(--accent)',
          color: '#ffffff',
        });
        return (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(185px, 1fr))', gap: 8 }}>
            {/* Dedicated LIVE (Real Money) Ledger Card */}
            <div
              style={{
                background: isLive ? 'var(--danger-subtle)' : 'var(--panel-subtle)',
                border: `1.5px solid ${isLive ? 'var(--danger)' : 'var(--line)'}`,
                borderLeft: '4px solid var(--danger)',
                borderRadius: 8,
                padding: '8px 11px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <span style={badgeStyle(true)}>LIVE · REAL ₹</span>
                <span style={{ fontSize: 10, fontWeight: 700, color: isLive ? 'var(--danger-fg)' : 'var(--muted)' }}>
                  {isLive ? 'ACTIVE' : 'STANDBY'} · {liveOpen} open
                </span>
              </div>
              <div className="mono" style={{ fontSize: 15.5, fontWeight: 800, marginTop: 4, color: livePnl.total > 0 ? 'var(--ok)' : livePnl.total < 0 ? 'var(--danger)' : 'var(--fg)' }}>
                {signedInr(livePnl.total)}
              </div>
              <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                Real {signedInr(livePnl.realised)} · Open {signedInr(livePnl.unrealised)}
              </div>
              <div className="mono" style={{ fontSize: 10, color: 'var(--muted)', marginTop: 2 }}>
                Deployed ₹{Math.round(liveDeployed).toLocaleString('en-IN')} · {liveEntries} entries · Avail ₹{Math.round(snapshot.account?.available ?? 0).toLocaleString('en-IN')}
              </div>
            </div>

            {/* Dedicated PAPER (Simulated) Ledger Card */}
            <div
              style={{
                background: !isLive ? 'var(--accent-subtle)' : 'var(--panel-subtle)',
                border: `1.5px solid ${!isLive ? 'var(--accent)' : 'var(--line)'}`,
                borderLeft: '4px solid var(--accent)',
                borderRadius: 8,
                padding: '8px 11px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <span style={badgeStyle(false)}>PAPER · SIMULATED</span>
                <span style={{ fontSize: 10, fontWeight: 700, color: !isLive ? 'var(--accent-fg)' : 'var(--muted)' }}>
                  {!isLive ? 'ACTIVE' : snapshot.shadowPaper?.active ? 'SHADOW' : 'IDLE'} · {paperOpen} open
                </span>
              </div>
              <div className="mono" style={{ fontSize: 15.5, fontWeight: 800, marginTop: 4, color: paperPnl.total > 0 ? 'var(--ok)' : paperPnl.total < 0 ? 'var(--danger)' : 'var(--fg)' }}>
                {signedInr(paperPnl.total)}
              </div>
              <div className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                Real {signedInr(paperPnl.realised)} · Open {signedInr(paperPnl.unrealised)}
              </div>
              <div className="mono" style={{ fontSize: 10, color: 'var(--muted)', marginTop: 2 }}>
                Virtual ₹{Math.round(paperDeployed).toLocaleString('en-IN')} · {paperEntries} entries · Learning pool
              </div>
            </div>

            {/* Active Session Entries & Orders */}
            <div style={{ background: 'var(--panel-subtle)', border: '1px solid var(--line)', borderRadius: 8, padding: '8px 11px' }}>
              <div style={{ fontSize: 10, color: 'var(--muted)', fontWeight: 700, textTransform: 'uppercase' }}>
                {isLive ? 'LIVE' : 'PAPER'} Activity Today
              </div>
              <div className="mono" style={{ fontSize: 14, fontWeight: 800, marginTop: 4 }}>
                {snapshot.entriesToday} entries · {snapshot.ordersToday} orders
              </div>
              <div style={{ fontSize: 10.5, color: 'var(--muted)', marginTop: 2 }}>
                AM {snapshot.entriesBySession?.MORNING ?? 0} · PM {snapshot.entriesBySession?.AFTERNOON ?? 0} · {snapshot.signalsCount} signals
              </div>
              <div style={{ fontSize: 10, color: 'var(--muted)', marginTop: 2 }}>
                {snapshot.account?.fromBroker ? `Upstox margin ${snapshot.account.marginUtilisationPct}%` : `Sizing ${snapshot.sizing.mode}`}
              </div>
            </div>

            {/* Breakers & AI Gate */}
            <div style={{ background: 'var(--panel-subtle)', border: '1px solid var(--line)', borderRadius: 8, padding: '8px 11px' }}>
              <div style={{ fontSize: 10, color: 'var(--muted)', fontWeight: 700, textTransform: 'uppercase' }}>Breakers &amp; AI Gate</div>
              <div style={{ fontSize: 13.5, fontWeight: 800, marginTop: 4, color: snapshot.breakers.allowEntries ? 'var(--ok)' : 'var(--warn)' }}>
                {snapshot.breakers.allowEntries ? '✓ Entries Clear' : `${snapshot.breakers.trips.length} Trip(s)`}
              </div>
              <div style={{ fontSize: 10.5, color: 'var(--muted)', marginTop: 2 }}>
                3 Local Models{aiRemoteModels.length ? ` + ${aiRemoteModels.join(', ')}` : ''}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Engine-scoped Breaker Trip Bar */}
      {snapshot && snapshot.breakers.trips.length > 0 && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
            padding: '8px 12px',
            borderRadius: 8,
            background: 'var(--warn-subtle)',
            border: '1px solid var(--warn)',
            fontSize: 11.5,
          }}
        >
          <div>
            <strong style={{ color: 'var(--warn-fg)' }}>{isFno ? 'F&O' : 'Equity'} breakers:</strong>{' '}
            {snapshot.breakers.trips.map((t) => `${t.id} (${t.detail})`).join(' · ')}
          </div>
          {snapshot.manualHalt && (
            <button
              type="button"
              onClick={onResetHalt}
              style={{
                padding: '4px 10px',
                borderRadius: 6,
                border: '1px solid var(--warn)',
                background: 'var(--panel)',
                color: 'var(--warn-fg)',
                fontWeight: 700,
                fontSize: 11,
                cursor: 'pointer',
              }}
            >
              Clear {isFno ? 'F&O' : 'Equity'} Halt
            </button>
          )}
        </div>
      )}
    </section>
  );
}
