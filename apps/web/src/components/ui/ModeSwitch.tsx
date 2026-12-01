'use client';

import { useState } from 'react';
import type { EngineMode } from '../../lib/types';
import { ConfirmModal } from './ConfirmModal';

export function ModeSwitch({
  engineLabel,
  mode,
  openPositionsCount,
  disabled = false,
  onSwitch,
}: {
  engineLabel: string;
  mode: EngineMode;
  openPositionsCount: number;
  disabled?: boolean;
  onSwitch: (target: EngineMode, opts: { confirmLive: boolean; closePreviousOpen: boolean }) => Promise<void>;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pending, setPending] = useState(false);

  const handleSelect = async (target: EngineMode) => {
    if (target === mode || disabled || pending) return;
    if (target === 'LIVE') {
      setConfirmOpen(true);
      return;
    }
    setPending(true);
    try {
      await onSwitch('PAPER', { confirmLive: false, closePreviousOpen: false });
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <div
        role="group"
        aria-label={`${engineLabel} mode switch`}
        style={{
          display: 'inline-flex',
          padding: 2,
          borderRadius: 6,
          border: '1px solid var(--border-hairline)',
          background: 'var(--bg-canvas)',
        }}
      >
        <button
          type="button"
          disabled={disabled || pending}
          onClick={() => void handleSelect('PAPER')}
          style={{
            height: 26,
            padding: '0 10px',
            borderRadius: 4,
            border: mode === 'PAPER' ? '1px solid var(--mode-paper-border)' : '1px solid transparent',
            background: mode === 'PAPER' ? 'var(--mode-paper-bg)' : 'transparent',
            color: mode === 'PAPER' ? 'var(--mode-paper)' : 'var(--text-muted)',
            fontWeight: 600,
            fontSize: 11.5,
          }}
        >
          PAPER
        </button>
        <button
          type="button"
          disabled={disabled || pending}
          onClick={() => void handleSelect('LIVE')}
          style={{
            height: 26,
            padding: '0 10px',
            borderRadius: 4,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            border: mode === 'LIVE' ? '1px solid var(--mode-live-ring)' : '1px solid transparent',
            background: mode === 'LIVE' ? 'var(--mode-live-bg)' : 'transparent',
            color: mode === 'LIVE' ? 'var(--mode-live)' : 'var(--text-muted)',
            fontWeight: 600,
            fontSize: 11.5,
          }}
        >
          {mode === 'LIVE' && <span className="tf-live-dot" />}
          LIVE
        </button>
      </div>

      <ConfirmModal
        open={confirmOpen}
        title={`Switch ${engineLabel} to LIVE Execution?`}
        description={`Real capital orders for ${engineLabel} will route to Upstox under the shared SEBI <10 OPS rate limiter. The other two engines remain completely unaffected.`}
        confirmLabel={`Enable ${engineLabel} LIVE`}
        tone="live"
        requirePhrase="LIVE"
        checkboxLabel={
          openPositionsCount > 0
            ? `Close ${openPositionsCount} open PAPER position(s) before switching (otherwise they stay managed in the PAPER ledger)`
            : undefined
        }
        pending={pending}
        onClose={() => setConfirmOpen(false)}
        onConfirm={async (closePrev) => {
          setPending(true);
          try {
            await onSwitch('LIVE', { confirmLive: true, closePreviousOpen: closePrev });
            setConfirmOpen(false);
          } finally {
            setPending(false);
          }
        }}
      />
    </>
  );
}
