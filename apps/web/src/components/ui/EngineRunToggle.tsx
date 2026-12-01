'use client';

import type { EngineStatus } from '../../lib/types';

export function EngineRunToggle({
  status,
  pending = false,
  onToggle,
}: {
  status: EngineStatus;
  pending?: boolean;
  onToggle: () => void;
}) {
  const running = status === 'RUNNING';
  const halted = status === 'HALTED_DRAWDOWN';

  return (
    <button
      type="button"
      className={`tf-btn ${running ? 'tf-btn-amber' : 'tf-btn-primary'}`}
      disabled={pending || halted}
      onClick={onToggle}
      title={halted ? 'Engine halted by daily drawdown limit' : undefined}
    >
      <span
        style={{
          width: 6,
          height: 6,
          borderRadius: 999,
          background: halted ? 'var(--signal-sell)' : running ? 'var(--mode-paper)' : 'var(--signal-buy)',
        }}
      />
      {pending ? '...' : halted ? 'Halted (Drawdown)' : running ? 'Pause' : 'Start'}
    </button>
  );
}
