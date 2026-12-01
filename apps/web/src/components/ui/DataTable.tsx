'use client';

import type { ReactNode } from 'react';
import { EmptyState } from './EmptyState';

export interface Column<T> {
  readonly key: string;
  readonly header: string;
  readonly align?: 'left' | 'right';
  readonly render: (row: T) => ReactNode;
}

export function DataTable<T>({
  columns,
  rows,
  rowKey,
  emptyTitle,
  emptySubtitle,
  onRowClick,
  selectedKey,
}: {
  columns: readonly Column<T>[];
  rows: readonly T[];
  rowKey: (row: T) => string;
  emptyTitle: string;
  emptySubtitle?: string;
  onRowClick?: (row: T) => void;
  selectedKey?: string | null;
}) {
  if (rows.length === 0) {
    return <EmptyState title={emptyTitle} subtitle={emptySubtitle} />;
  }

  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
        <thead>
          <tr style={{ borderBottom: '1px solid var(--border-hairline)', color: 'var(--text-muted)' }}>
            {columns.map((c) => (
              <th
                key={c.key}
                style={{
                  textAlign: c.align ?? 'left',
                  padding: '7px 10px',
                  fontWeight: 500,
                  fontSize: 11,
                  whiteSpace: 'nowrap',
                }}
              >
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const k = rowKey(r);
            const active = selectedKey === k;
            return (
              <tr
                key={k}
                onClick={onRowClick ? () => onRowClick(r) : undefined}
                style={{
                  borderBottom: '1px solid var(--border-hairline)',
                  background: active ? 'var(--bg-hover)' : 'transparent',
                  cursor: onRowClick ? 'pointer' : 'default',
                }}
              >
                {columns.map((c) => (
                  <td
                    key={c.key}
                    className={c.align === 'right' ? 'tabular' : undefined}
                    style={{
                      textAlign: c.align ?? 'left',
                      padding: '7px 10px',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {c.render(r)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
