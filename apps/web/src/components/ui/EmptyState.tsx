'use client';

export function EmptyState({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div style={{ padding: '26px 16px', textAlign: 'center', color: 'var(--text-muted)' }}>
      <div style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--text-secondary)' }}>{title}</div>
      {subtitle && <div style={{ fontSize: 11.5, marginTop: 4 }}>{subtitle}</div>}
    </div>
  );
}
