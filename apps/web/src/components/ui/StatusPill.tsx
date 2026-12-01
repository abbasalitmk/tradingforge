'use client';

import type { ReactNode } from 'react';

export type PillTone = 'neutral' | 'buy' | 'sell' | 'paper' | 'live' | 'info';

const TONE_STYLES: Record<PillTone, { bg: string; border: string; fg: string }> = {
  neutral: { bg: 'rgba(156,163,175,0.08)', border: 'var(--border-hairline)', fg: 'var(--text-secondary)' },
  buy: { bg: 'var(--signal-buy-bg)', border: 'var(--signal-buy-border)', fg: 'var(--signal-buy)' },
  sell: { bg: 'var(--signal-sell-bg)', border: 'var(--signal-sell-border)', fg: 'var(--signal-sell)' },
  paper: { bg: 'var(--mode-paper-bg)', border: 'var(--mode-paper-border)', fg: 'var(--mode-paper)' },
  live: { bg: 'var(--mode-live-bg)', border: 'var(--mode-live-ring)', fg: 'var(--mode-live)' },
  info: { bg: 'rgba(96,165,250,0.12)', border: 'rgba(96,165,250,0.32)', fg: 'var(--accent-neutral)' },
};

export function StatusPill({
  tone = 'neutral',
  pulse = false,
  children,
}: {
  tone?: PillTone;
  pulse?: boolean;
  children: ReactNode;
}) {
  const s = TONE_STYLES[tone];
  return (
    <span
      className="tabular"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        padding: '2px 7px',
        borderRadius: 4,
        fontSize: 11,
        fontWeight: 600,
        letterSpacing: '0.02em',
        background: s.bg,
        border: `1px solid ${s.border}`,
        color: s.fg,
        whiteSpace: 'nowrap',
      }}
    >
      {pulse && <span className="tf-live-dot" />}
      {children}
    </span>
  );
}
