'use client';

import type { StrategyRowItem } from '../../lib/types';
import { StatusPill } from './StatusPill';

export function StrategyRow({
  strategy,
  pending = false,
  onToggle,
}: {
  strategy: StrategyRowItem;
  pending?: boolean;
  onToggle: (id: string, nextEnabled: boolean) => void;
}) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        padding: '7px 10px',
        borderBottom: '1px solid var(--border-hairline)',
      }}
    >
      <div style={{ minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontWeight: 500, fontSize: 12, color: 'var(--text-primary)' }}>{strategy.name}</span>
          <StatusPill tone="neutral">{strategy.timeframe}</StatusPill>
          {strategy.style && <StatusPill tone="info">{strategy.style}</StatusPill>}
        </div>
        {strategy.summary && (
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {strategy.summary}
          </div>
        )}
      </div>

      <button
        type="button"
        disabled={pending}
        aria-pressed={strategy.enabled}
        onClick={() => onToggle(strategy.id, !strategy.enabled)}
        style={{
          flexShrink: 0,
          width: 40,
          height: 22,
          borderRadius: 999,
          padding: 2,
          border: `1px solid ${strategy.enabled ? 'var(--signal-buy-border)' : 'var(--border-hairline)'}`,
          background: strategy.enabled ? 'var(--signal-buy-bg)' : 'var(--bg-canvas)',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: strategy.enabled ? 'flex-end' : 'flex-start',
        }}
        title={strategy.enabled ? `Disable ${strategy.name}` : `Enable ${strategy.name}`}
      >
        <span
          style={{
            width: 16,
            height: 16,
            borderRadius: 999,
            background: strategy.enabled ? 'var(--signal-buy)' : 'var(--text-muted)',
          }}
        />
      </button>
    </div>
  );
}
