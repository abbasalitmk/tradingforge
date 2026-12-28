'use client';

import React, { useEffect, useState } from 'react';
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
  noAnswer?: string[];
}

/** An external model's last request, from the engine's `AiReviewer.health()`. */
export interface AiModelHealth {
  model: string;
  ok: boolean | null;
  at: number | null;
  reason: string | null;
}

type ModeFilter = 'LIVE' | 'PAPER' | 'ALL';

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

const ModeBadge = ({ mode }: { mode: 'PAPER' | 'LIVE' }) => (
  <span
    style={{
      display: 'inline-block',
      fontSize: 10,
      fontWeight: 800,
      padding: '2px 6px',
      borderRadius: 5,
      letterSpacing: '0.03em',
      background: mode === 'LIVE' ? 'var(--danger)' : 'var(--accent-subtle)',
      color: mode === 'LIVE' ? '#ffffff' : 'var(--accent-fg)',
      border: mode === 'LIVE' ? '1px solid var(--danger)' : '1px solid var(--accent)',
    }}
  >
    {mode}
  </span>
);

const tabStyle = (active: boolean, tone: 'live' | 'paper' | 'all'): React.CSSProperties => {
  const color = tone === 'live' ? 'var(--danger)' : tone === 'paper' ? 'var(--accent)' : 'var(--fg)';
  const bg = !active
    ? 'transparent'
    : tone === 'live'
      ? 'var(--danger)'
      : tone === 'paper'
        ? 'var(--accent)'
        : 'var(--panel-subtle)';
  return {
    fontSize: 11,
    fontWeight: 700,
    padding: '3px 9px',
    borderRadius: 999,
    cursor: 'pointer',
    border: `1px solid ${active ? color : 'var(--line)'}`,
    background: bg,
    color: active && tone !== 'all' ? '#ffffff' : active ? 'var(--fg)' : 'var(--muted)',
  };
};

export default function AiReviewPanel({
  engineLabel,
  engineMode,
  entries,
  remoteModels = [],
  health = [],
  paperAsLive = false,
}: {
  engineLabel: string;
  engineMode?: string;
  entries: AiReviewLogEntry[];
  remoteModels?: string[];
  /** Each external model's last request. */
  health?: AiModelHealth[];
  /** PAPER runs under LIVE's rules, so it asks the same models and obeys them. */
  paperAsLive?: boolean;
}) {
  const [filter, setFilter] = useState<ModeFilter>(engineMode === 'LIVE' ? 'LIVE' : 'PAPER');

  useEffect(() => {
    if (engineMode === 'LIVE') setFilter('LIVE');
    else if (engineMode) setFilter('PAPER');
  }, [engineMode]);

  const liveCount = entries.filter((e) => e.mode === 'LIVE').length;
  const paperCount = entries.filter((e) => e.mode === 'PAPER').length;
  const shown = filter === 'ALL' ? entries : entries.filter((e) => e.mode === filter);
  const confirmed = shown.filter((e) => e.verdict === 'CONFIRM').length;
  const blocked = shown.filter((e) => e.verdict === 'REJECT' && e.enforced).length;

  return (
    <Panel
      collapsible
      title={`${engineLabel} AI Consensus Reviews`}
      subtitle={`3 local models${remoteModels.length ? ` + ${remoteModels.join(', ')}` : ''}, asked before every entry. ${engineLabel === 'Equity' ? 'Where Claude decides, their objection halves the size but does not stop the trade: Claude gets their answers and has the last word' : `${paperAsLive ? 'PAPER and LIVE alike' : 'LIVE'}: REJECT or CAUTION stops a trade or cuts its size. Claude does not check F&O`}.${paperAsLive ? '' : ' PAPER only records the answers.'}`}
      right={
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <div style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
            <button type="button" onClick={() => setFilter('LIVE')} style={tabStyle(filter === 'LIVE', 'live')}>
              LIVE ({liveCount})
            </button>
            <button type="button" onClick={() => setFilter('PAPER')} style={tabStyle(filter === 'PAPER', 'paper')}>
              PAPER ({paperCount})
            </button>
            <button type="button" onClick={() => setFilter('ALL')} style={tabStyle(filter === 'ALL', 'all')}>
              All ({entries.length})
            </button>
          </div>
          <Pill color="var(--ok)">{confirmed} confirm</Pill>
          {blocked > 0 && <Pill color="var(--danger)">{blocked} blocked</Pill>}
        </div>
      }
    >
      {health.length > 0 && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--muted)' }}>Models:</span>
          {health.map((h) => (
            <Pill key={h.model} color={h.ok === null ? 'var(--muted)' : h.ok ? 'var(--ok)' : 'var(--danger)'}>
              {h.model}: {h.ok === null ? 'not asked yet' : h.ok ? 'answering' : `not answering (${h.reason ?? 'unknown'})`}
              {h.at !== null && ` · ${new Date(h.at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false, hour: '2-digit', minute: '2-digit' })}`}
            </Pill>
          ))}
        </div>
      )}
      {shown.length === 0 ? (
        <Note>
          No {filter === 'ALL' ? '' : `${filter} `}AI trade reviews for {engineLabel} today. The models are asked only after a setup passes every rule.
        </Note>
      ) : (
        <div style={{ overflowX: 'auto', maxHeight: 340 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 760 }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--line)' }}>
                <th style={th}>Time</th>
                <th style={th}>Symbol</th>
                <th style={th}>Ledger</th>
                <th style={th}>Verdict</th>
                <th style={th}>Scope</th>
                <th style={th}>Strategy</th>
                <th style={th}>Latency</th>
                <th style={th}>Rationale</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((e, i) => (
                <tr key={`${e.at}-${e.symbol}-${i}`} style={{ borderBottom: '1px solid var(--line-subtle)' }}>
                  <td style={{ ...td, fontFamily: 'ui-monospace, monospace', fontSize: 11, color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                    {new Date(e.at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false })}
                  </td>
                  <td style={{ ...td, whiteSpace: 'nowrap' }}>
                    <strong>{e.symbol}</strong>{' '}
                    <span style={{ color: sideColor(e.side), fontWeight: 700, fontSize: 11 }}>{e.side}</span>
                  </td>
                  <td style={td}>
                    <ModeBadge mode={e.mode} />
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
                  <td style={{ ...td, fontSize: 11.5, color: 'var(--fg-secondary)', maxWidth: 320 }}>
                    {e.rationale}
                    {e.noAnswer && e.noAnswer.length > 0 && (
                      <div style={{ fontSize: 10.5, color: 'var(--warn)', marginTop: 2 }}>No answer from {e.noAnswer.join(', ')}</div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
