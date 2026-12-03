'use client';

import React from 'react';
import { Panel, Pill, Note, sideColor, type Side } from './ui.tsx';

export interface AiReviewLogEntry {
  at: number;
  mode: 'PAPER' | 'LIVE';
  symbol: string;
  strategyId: string;
  side: Side;
  verdict: 'CONFIRM' | 'CAUTION' | 'REJECT';
  grade: string | null;
  sizeMultiplier: number;
  enforced: boolean;
  remote: boolean;
  rationale: string;
  latencyMs: number;
}

const VERDICT_COLOR: Record<AiReviewLogEntry['verdict'], string> = {
  CONFIRM: 'var(--ok)',
  CAUTION: 'var(--warn)',
  REJECT: 'var(--danger)',
};

const th: React.CSSProperties = {
  padding: '7px 10px',
  textAlign: 'left',
  fontSize: 10.5,
  fontWeight: 700,
  color: 'var(--muted)',
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
  whiteSpace: 'nowrap',
};

const td: React.CSSProperties = {
  padding: '7px 10px',
  fontSize: 12,
  verticalAlign: 'top',
};

export default function AiReviewPanel({
  engineLabel,
  entries,
  remoteModels = [],
}: {
  engineLabel: string;
  entries: AiReviewLogEntry[];
  remoteModels?: string[];
}) {
  const confirmed = entries.filter((e) => e.verdict === 'CONFIRM').length;
  const blocked = entries.filter((e) => e.verdict === 'REJECT' && e.enforced).length;

  return (
    <Panel
      title={`${engineLabel} AI Consensus Reviews`}
      subtitle={`3 local quantitative models${remoteModels.length ? ` + ${remoteModels.join(', ')}` : ''}. LIVE enforces REJECT/CAUTION; PAPER defaults to zero-cost local recording unless configured otherwise.`}
      right={
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <Pill color="var(--ok)">{confirmed} confirm</Pill>
          {blocked > 0 && <Pill color="var(--danger)">{blocked} blocked</Pill>}
        </div>
      }
    >
      {entries.length === 0 ? (
        <Note>No AI trade reviews recorded for {engineLabel} in this session yet.</Note>
      ) : (
        <div style={{ overflowX: 'auto', maxHeight: 340 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 760 }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--line)' }}>
                <th style={th}>Time</th>
                <th style={th}>Symbol</th>
                <th style={th}>Mode</th>
                <th style={th}>Verdict</th>
                <th style={th}>Scope</th>
                <th style={th}>Strategy</th>
                <th style={th}>Latency</th>
                <th style={th}>Rationale</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e, i) => (
                <tr key={`${e.at}-${e.symbol}-${i}`} style={{ borderBottom: '1px solid var(--line-subtle)' }}>
                  <td style={{ ...td, fontFamily: 'ui-monospace, monospace', fontSize: 11, color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                    {new Date(e.at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false })}
                  </td>
                  <td style={{ ...td, whiteSpace: 'nowrap' }}>
                    <strong>{e.symbol}</strong>{' '}
                    <span style={{ color: sideColor(e.side), fontWeight: 700, fontSize: 11 }}>{e.side}</span>
                  </td>
                  <td style={td}>
                    <Pill color={e.mode === 'LIVE' ? 'var(--danger)' : 'var(--ok)'}>{e.mode}</Pill>
                  </td>
                  <td style={td}>
                    <Pill color={VERDICT_COLOR[e.verdict]}>
                      {e.verdict}{e.grade ? ` · ${e.grade}` : ''}
                    </Pill>
                  </td>
                  <td style={{ ...td, fontSize: 11, color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                    {e.remote ? 'Local+LLM' : 'Local 3M'} · {e.enforced ? `Enforced (×${e.sizeMultiplier})` : 'Recorded'}
                  </td>
                  <td style={{ ...td, fontSize: 11.5 }}>{e.strategyId}</td>
                  <td style={{ ...td, fontFamily: 'ui-monospace, monospace', fontSize: 11, color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                    {e.latencyMs}ms
                  </td>
                  <td style={{ ...td, fontSize: 11.5, color: 'var(--fg-secondary)', maxWidth: 320 }}>{e.rationale}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
