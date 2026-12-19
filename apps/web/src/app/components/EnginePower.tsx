'use client';

import React, { useState } from 'react';
import { Pill, api, buttonStyle } from './ui.tsx';

export type PowerStatus = 'ON' | 'DRAINING' | 'OFF';

const LABEL: Record<'equity' | 'fno', string> = { equity: 'Equity', fno: 'F&O' };

/**
 * Power switch for one Indian engine. OFF stops its analysis, scans, option
 * chains, AI calls and feed subscriptions; open positions stay managed until
 * they close (DRAINING).
 */
export default function EnginePower({ engine, status, onDone, onToast }: {
  engine: 'equity' | 'fno';
  status: PowerStatus | undefined;
  onDone: () => void;
  onToast: (msg: string, kind?: 'ok' | 'error') => void;
}) {
  const [busy, setBusy] = useState(false);
  const s = status ?? 'ON';
  const on = s === 'ON';

  const toggle = async () => {
    if (on && !window.confirm(`Turn the ${LABEL[engine]} engine OFF?\n\nIt stops auto-trading, disarms LIVE and stops all analysis, scans, AI calls and market subscriptions. Open positions stay managed until they close.`)) return;
    setBusy(true);
    const r = await api(`/api/proxy/engines/${engine}/power`, { power: on ? 'OFF' : 'ON' });
    setBusy(false);
    if (!r.ok) return onToast(`${LABEL[engine]} power: ${r.error}`, 'error');
    onToast(`${LABEL[engine]} engine ${on ? 'powered OFF' : 'powered ON'}`);
    onDone();
  };

  const color = s === 'ON' ? 'var(--ok)' : s === 'DRAINING' ? 'var(--warn)' : 'var(--muted)';
  return (
    <div
      style={{
        display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
        padding: '8px 12px', border: '1px solid var(--line)', borderRadius: 10, background: 'var(--panel)', fontSize: 12,
      }}
    >
      <Pill color={color}>POWER {s}</Pill>
      <span style={{ color: 'var(--muted)', flex: 1, minWidth: 180 }}>
        {s === 'ON' && `${LABEL[engine]} engine is running.`}
        {s === 'DRAINING' && 'Powered OFF — still managing open positions until they close.'}
        {s === 'OFF' && 'Powered OFF — no analysis, scans, AI or market data for this engine.'}
      </span>
      <button
        type="button"
        disabled={busy}
        onClick={() => void toggle()}
        style={on
          ? { ...buttonStyle, background: 'var(--panel-subtle)', color: 'var(--fg)', border: '1px solid var(--line)', boxShadow: 'none', padding: '5px 12px' }
          : { ...buttonStyle, padding: '5px 12px' }}
      >
        {on ? 'Turn OFF' : 'Turn ON'}
      </button>
    </div>
  );
}
