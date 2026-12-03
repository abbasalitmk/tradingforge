'use client';

import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { inputStyle } from './ui.tsx';

export type TradingMode = 'PAPER' | 'LIVE';
export type EngineScope = 'equity' | 'fno';

const ARM_PHRASE = 'LIVE';
const POLL_MS = 3_000;

/**
 * Engine-scoped PAPER / LIVE switch.
 *
 * Each engine (`equity` or `fno`) has its own independent execution mode and
 * session-end LIVE arm. Switching Equity to LIVE never touches F&O, and vice
 * versa. Uses a native modal `<dialog>` for real-money arm confirmation.
 */
export default function TradingModeToggle({
  engine = 'equity',
  modeOverride,
  hasTradingToken = true,
  loginUrl,
  onChange,
  onFeedback,
  compact = false,
}: {
  engine?: EngineScope;
  modeOverride?: TradingMode | null;
  hasTradingToken?: boolean;
  loginUrl?: string;
  onChange?: (mode: TradingMode) => void;
  onFeedback?: (msg: string, kind?: 'ok' | 'error') => void;
  compact?: boolean;
}) {
  const [polledMode, setPolledMode] = useState<TradingMode | null>(null);
  const [switching, setSwitching] = useState(false);
  const [phrase, setPhrase] = useState('');
  const [armError, setArmError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  const label = engine === 'fno' ? 'F&O Engine' : 'Equity Engine';

  const refresh = useCallback(async () => {
    if (modeOverride !== undefined) return;
    try {
      const res = await fetch('/api/proxy/health', { cache: 'no-store' });
      const data = (await res.json().catch(() => null)) as {
        mode?: string;
        engines?: { equity?: { mode?: string }; fno?: { mode?: string } };
      } | null;
      const raw = data?.engines?.[engine]?.mode ?? (engine === 'equity' ? data?.mode : undefined);
      if (!res.ok || !raw) throw new Error('offline');
      const next: TradingMode = raw === 'LIVE' ? 'LIVE' : 'PAPER';
      setPolledMode((prev) => {
        if (prev !== next) onChange?.(next);
        return next;
      });
    } catch {
      setPolledMode(null);
    }
  }, [engine, modeOverride, onChange]);

  useEffect(() => {
    if (modeOverride !== undefined) return;
    void refresh();
    const t = setInterval(() => void refresh(), POLL_MS);
    const handleSync = () => void refresh();
    window.addEventListener('tf:mode-change', handleSync);
    return () => {
      clearInterval(t);
      window.removeEventListener('tf:mode-change', handleSync);
    };
  }, [modeOverride, refresh]);

  const mode = modeOverride !== undefined ? modeOverride : polledMode;

  const openArmModal = () => {
    setPhrase('');
    setArmError(null);
    dialogRef.current?.showModal();
  };

  const closeArmModal = () => {
    dialogRef.current?.close();
    setPhrase('');
    setArmError(null);
  };

  const confirmArmLive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (switching) return;
    if (phrase.trim().toUpperCase() !== ARM_PHRASE) {
      setArmError(`Type ${ARM_PHRASE} exactly to arm real-money execution.`);
      return;
    }
    setSwitching(true);
    setArmError(null);
    try {
      const res = await fetch(`/api/proxy/engines/${engine}/mode/arm`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'LIVE', confirmation: ARM_PHRASE }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; mode?: string };
      if (!res.ok) {
        setArmError(data.error || `Engine refused (HTTP ${res.status})`);
        return;
      }
      closeArmModal();
      window.dispatchEvent(new CustomEvent('tf:mode-change', { detail: { engine, mode: 'LIVE' } }));
      onChange?.('LIVE');
      onFeedback?.(`${label} ARMED for LIVE trading until session end`, 'ok');
    } catch (err) {
      setArmError(err instanceof Error ? err.message : String(err));
    } finally {
      await refresh();
      setSwitching(false);
    }
  };

  const disarmToPaper = async () => {
    if (mode !== 'LIVE' || switching) return;
    setSwitching(true);
    try {
      const res = await fetch(`/api/proxy/engines/${engine}/mode/disarm`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'PAPER' }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; detail?: string };
      if (!res.ok) throw new Error(data.error || `Engine refused (HTTP ${res.status})`);
      window.dispatchEvent(new CustomEvent('tf:mode-change', { detail: { engine, mode: 'PAPER' } }));
      onChange?.('PAPER');
      onFeedback?.(data.detail ? `${label} disarmed to PAPER — ${data.detail}` : `${label} switched to PAPER`, 'ok');
    } catch (err) {
      onFeedback?.(`Could not disarm ${label}: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      await refresh();
      setSwitching(false);
    }
  };

  if (mode === null) {
    return (
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 5,
          padding: '3px 9px',
          borderRadius: 999,
          background: 'var(--warn-subtle)',
          border: '1px solid var(--warn)',
          fontSize: 10.5,
          color: 'var(--warn-fg)',
          fontWeight: 700,
        }}
      >
        OFFLINE
      </span>
    );
  }

  const isLive = mode === 'LIVE';

  return (
    <>
      <div
        role="group"
        aria-label={`${label} execution mode`}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          background: 'var(--bg-subtle)',
          border: `1px solid ${isLive ? 'var(--danger)' : 'var(--line-strong)'}`,
          borderRadius: compact ? 999 : 8,
          padding: 2,
          gap: 2,
        }}
      >
        <button
          type="button"
          onClick={() => void disarmToPaper()}
          disabled={switching}
          aria-pressed={!isLive}
          style={{
            border: 'none',
            background: !isLive ? 'var(--ok-subtle)' : 'transparent',
            color: !isLive ? 'var(--ok-fg)' : 'var(--muted)',
            fontWeight: 700,
            fontSize: compact ? 10.5 : 11.5,
            padding: compact ? '3px 9px' : '5px 11px',
            borderRadius: compact ? 999 : 6,
            cursor: switching ? 'wait' : 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
          }}
        >
          <span style={{ width: 6, height: 6, borderRadius: '50%', background: !isLive ? 'var(--ok)' : 'var(--muted)' }} />
          <span>PAPER</span>
        </button>

        <button
          type="button"
          onClick={openArmModal}
          disabled={switching || isLive}
          aria-pressed={isLive}
          style={{
            border: 'none',
            background: isLive ? 'var(--danger)' : 'transparent',
            color: isLive ? '#ffffff' : 'var(--muted)',
            fontWeight: 700,
            fontSize: compact ? 10.5 : 11.5,
            padding: compact ? '3px 9px' : '5px 11px',
            borderRadius: compact ? 999 : 6,
            cursor: isLive ? 'default' : switching ? 'wait' : 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
          }}
        >
          <span
            className={isLive ? 'pulse-dot' : undefined}
            style={{ width: 6, height: 6, borderRadius: '50%', background: isLive ? '#ffffff' : 'var(--danger)' }}
          />
          <span>LIVE</span>
        </button>
      </div>

      {/* Native modal <dialog> for LIVE real-money confirmation */}
      <dialog ref={dialogRef} className="tf-dialog tf-dialog--danger" aria-labelledby={titleId}>
        <form onSubmit={(e) => void confirmArmLive(e)} style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <h1 id={titleId} style={{ margin: 0, fontSize: 16, fontWeight: 800, color: 'var(--danger)', display: 'flex', alignItems: 'center', gap: 8 }}>
            <span>Arm {label} for LIVE Trading?</span>
          </h1>
          <div style={{ fontSize: 12.5, color: 'var(--fg-secondary)', lineHeight: 1.5 }}>
            <div>• Real orders for <strong>{label}</strong> ({engine === 'fno' ? 'NSE_FO' : 'NSE_EQ'}) will route directly to Upstox until session end.</div>
            <div>• The other engine ({engine === 'fno' ? 'Equity' : 'F&O'}) stays in its own independent mode untouched.</div>
            <div>• Open PAPER positions continue simulating on PaperBroker; Shadow PAPER remains available while LIVE.</div>
          </div>

          {!hasTradingToken && (
            <div style={{ padding: '10px 12px', borderRadius: 8, background: 'var(--warn-subtle)', border: '1px solid var(--warn)', color: 'var(--warn-fg)', fontSize: 12 }}>
              Upstox trading session is not authenticated today.{' '}
              {loginUrl && (
                <a href={loginUrl} style={{ fontWeight: 700, color: 'inherit', textDecoration: 'underline' }}>
                  Login with Upstox first →
                </a>
              )}
            </div>
          )}

          <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, fontWeight: 650 }}>
            <span>Type <code className="mono">{ARM_PHRASE}</code> to confirm real-money execution:</span>
            <input
              type="text"
              value={phrase}
              onChange={(e) => setPhrase(e.target.value)}
              placeholder={ARM_PHRASE}
              autoComplete="off"
              style={{ ...inputStyle, borderColor: 'var(--danger)', fontFamily: 'ui-monospace, monospace', fontWeight: 700 }}
            />
          </label>

          {armError && (
            <div role="alert" style={{ padding: '8px 10px', borderRadius: 7, background: 'var(--danger-subtle)', border: '1px solid var(--danger)', color: 'var(--danger-fg)', fontSize: 12, fontWeight: 600 }}>
              {armError}
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
            <button
              type="button"
              autoFocus
              onClick={closeArmModal}
              style={{
                background: 'var(--panel-subtle)',
                border: '1px solid var(--line-strong)',
                color: 'var(--fg)',
                borderRadius: 7,
                padding: '8px 14px',
                fontWeight: 650,
                cursor: 'pointer',
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={switching || !hasTradingToken}
              style={{
                background: 'var(--danger)',
                border: 'none',
                color: '#ffffff',
                borderRadius: 7,
                padding: '8px 16px',
                fontWeight: 750,
                cursor: switching || !hasTradingToken ? 'not-allowed' : 'pointer',
                opacity: switching || !hasTradingToken ? 0.55 : 1,
              }}
            >
              {switching ? 'Arming…' : `Arm ${label} LIVE`}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
