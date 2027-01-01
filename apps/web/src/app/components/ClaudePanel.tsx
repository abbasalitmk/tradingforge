'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Panel, Pill, Chip, Note, buttonStyle, api, rupees, sideColor, type Side } from './ui.tsx';

export type ClaudeMode = 'OFF' | 'PAPER' | 'LIVE' | 'BOTH';

/** The equity engine's Claude settings (part of its AutoConfig). */
export interface ClaudeSettings {
  claudeMode: ClaudeMode;
  claudeEnforcePaper: boolean;
  claudeOnError: 'BLOCK' | 'ALLOW';
  /** CAUTION is no trade; off: it halves the size. */
  claudeCautionBlocks: boolean;
}

/** Today's Claude Haiku usage, from the engine's `ClaudeVerifier.stats()`. */
export interface ClaudeStatsView {
  configured: boolean;
  model: string;
  calls: number;
  reused: number;
  errors: number;
  maxCallsPerDay: number;
  verdicts: Record<'CONFIRM' | 'CAUTION' | 'REJECT', number>;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number;
  avgLatencyMs: number | null;
  lastError: string | null;
}

/** One verification, from the engine's `ClaudeLogEntry`. */
export interface ClaudeLogEntry {
  at: number;
  mode: 'PAPER' | 'LIVE';
  symbol: string;
  strategyId: string;
  side: Side;
  entry: number;
  stop: number;
  target: number;
  rewardRisk: number;
  verdict: 'CONFIRM' | 'CAUTION' | 'REJECT' | null;
  entryGrade: string | null;
  stopGrade: string | null;
  targetGrade: string | null;
  codes: string[];
  why: string;
  confidence: number;
  enforced: boolean;
  reused: boolean;
  latencyMs: number;
  /** REVIEW: a rule had already blocked it; Claude's opinion only, never traded. */
  outcome: 'PLACED' | 'AI_BLOCKED' | 'REJECTED' | 'REVIEW' | null;
  detail: string | null;
  /** What became of a PLACED entry's order at the broker. */
  order?: { status: 'WAITING' | 'FILLED' | 'EXPIRED' | 'FAILED'; reason: string | null };
  tagged: boolean;
  input?: string;
  contradicted?: string[];
  /** The second, deeper check of a confirmed setup; only two CONFIRMs trade. */
  second?: { verdict: 'CONFIRM' | 'CAUTION' | 'REJECT' | null; why: string; codes: string[]; confidence: number; latencyMs: number; input: string };
  /** Claude was asked for new levels; `was` is the setup's own. */
  plan?: { kind: 'NOW' | 'PULLBACK'; waitMin: number; problems: string[]; was: { entry: number; stop: number; target: number; rewardRisk: number } };
}

/** Closed equity trades by Claude's verdict at entry, from the engine's `claudeStudy`. */
export interface ClaudeStudyRow {
  verdict: 'CONFIRM' | 'CAUTION' | 'REJECT';
  trades: number;
  expectancyR: number | null;
  winRatePct: number | null;
  sumR: number;
}

type ModeFilter = 'LIVE' | 'PAPER' | 'REVIEW' | 'ALL';

const inFilter = (e: ClaudeLogEntry, f: ModeFilter): boolean =>
  f === 'ALL' || (f === 'REVIEW' ? e.outcome === 'REVIEW' : e.outcome !== 'REVIEW' && e.mode === f);

const FILTER_LABEL: Record<ModeFilter, string> = { LIVE: 'LIVE entries', PAPER: 'PAPER entries', REVIEW: 'Not traded', ALL: 'All' };

const VERDICT_COLOR: Record<NonNullable<ClaudeLogEntry['verdict']>, string> = {
  CONFIRM: 'var(--ok)',
  CAUTION: 'var(--warn)',
  REJECT: 'var(--danger)',
};

const gradeColor = (g: string | null): string =>
  g === null ? 'var(--muted)' : g === 'OK' ? 'var(--ok)' : g === 'BAD' ? 'var(--danger)' : 'var(--warn)';

const MODE_LABEL: Record<ClaudeMode, string> = { OFF: 'Off', PAPER: 'PAPER only', LIVE: 'LIVE only', BOTH: 'PAPER + LIVE' };

const th: React.CSSProperties = {
  padding: '7px 10px', textAlign: 'left', fontSize: 10.5, fontWeight: 700, color: 'var(--muted)',
  textTransform: 'uppercase', letterSpacing: '0.04em', whiteSpace: 'nowrap',
};
const td: React.CSSProperties = { padding: '7px 10px', fontSize: 12, verticalAlign: 'top' };
const mono: React.CSSProperties = { fontFamily: 'ui-monospace, monospace', fontSize: 11 };

const tabStyle = (active: boolean): React.CSSProperties => ({
  fontSize: 11, fontWeight: 700, padding: '3px 9px', borderRadius: 999, cursor: 'pointer',
  border: `1px solid ${active ? 'var(--accent)' : 'var(--line)'}`,
  background: active ? 'var(--accent)' : 'transparent',
  color: active ? '#ffffff' : 'var(--muted)',
});

function Level({ price, grade }: { price: number; grade: string | null }) {
  return (
    <div style={{ whiteSpace: 'nowrap' }}>
      <span style={mono}>{rupees(price)}</span>{' '}
      <span style={{ fontSize: 10.5, fontWeight: 800, color: gradeColor(grade) }}>{grade ?? '—'}</span>
    </div>
  );
}

/** An accepted order is not a trade yet: say whether it filled. Rows from before order tracking keep the old label. */
function placedLabel(e: ClaudeLogEntry): [string, string] {
  const tag = e.tagged ? ' · tagged CLAUDE_REJECT' : '';
  switch (e.order?.status) {
    case 'FILLED': return [`${e.side === 'BUY' ? 'Bought' : 'Sold'}${tag}`, e.tagged ? 'var(--warn)' : 'var(--ok)'];
    case 'WAITING': return [`Waiting for the price · not filled yet${tag}`, 'var(--warn)'];
    case 'EXPIRED': return [e.order.reason ? 'Cancelled · the setup was gone' : 'Expired · the price never came', 'var(--muted)'];
    case 'FAILED': return ['Not filled · refused or cancelled', 'var(--danger)'];
    default: return e.plan?.kind === 'PULLBACK' ? ['Order waiting for the pullback', 'var(--ok)'] : [`Order sent${tag}`, e.tagged ? 'var(--warn)' : 'var(--ok)'];
  }
}

/** How the entry ended after Claude looked at it. */
function Result({ e }: { e: ClaudeLogEntry }) {
  const [label, color] = e.outcome === null
    ? ['Checking…', 'var(--muted)']
    : e.outcome === 'PLACED'
      ? placedLabel(e)
      : e.outcome === 'AI_BLOCKED'
        ? (e.verdict === null || e.second?.verdict === null ? ['Blocked · no answer', 'var(--danger)'] : [e.second ? 'Blocked by the second check' : 'Blocked by Claude', 'var(--danger)'])
        : e.outcome === 'REVIEW'
          ? [e.plan ? (e.verdict === null ? 'No answer · not traded' : 'No better plan · not traded') : 'Opinion only · a rule had already blocked it', 'var(--muted)']
          : [e.plan ? 'Plan not traded' : 'Rejected by a later check', 'var(--warn)'];
  return (
    <div title={e.detail ?? undefined}>
      <span style={{ fontSize: 11.5, fontWeight: 700, color }}>{label}</span>
      {e.order?.status === 'FAILED' && e.order.reason && (
        <div style={{ fontSize: 10.5, color: 'var(--muted)', maxWidth: 200 }}>{e.order.reason}</div>
      )}
      {(e.outcome === 'REJECTED' || e.outcome === 'REVIEW') && e.detail && (
        <div style={{ fontSize: 10.5, color: 'var(--muted)', maxWidth: 200 }}>{e.detail}</div>
      )}
    </div>
  );
}

const sameSettings = (a: ClaudeSettings, b: ClaudeSettings): boolean =>
  a.claudeMode === b.claudeMode && a.claudeEnforcePaper === b.claudeEnforcePaper && a.claudeOnError === b.claudeOnError
  && a.claudeCautionBlocks === b.claudeCautionBlocks;

/**
 * Claude Haiku 5.5 entry verification for the Equity engine: its own on/off
 * settings (saved on their own, apart from the entry rules) and every entry it
 * checked, with its verdict on the entry, stop and target and how the entry ended.
 */
export default function ClaudePanel({
  settings,
  stats,
  entries,
  study = [],
  studyLive = [],
  engineMode,
  paperAsLive = false,
  onSaved,
  onToast,
}: {
  settings: ClaudeSettings | null;
  stats?: ClaudeStatsView;
  entries: ClaudeLogEntry[];
  study?: ClaudeStudyRow[];
  /** Only trades LIVE's other filters would have taken: what Claude would actually decide in LIVE. */
  studyLive?: ClaudeStudyRow[];
  engineMode?: string;
  /** PAPER runs under LIVE's rules: where Claude checks both, its answer binds PAPER as it does LIVE. */
  paperAsLive?: boolean;
  onSaved: () => void;
  onToast: (msg: string, kind?: 'ok' | 'error') => void;
}) {
  const [form, setForm] = useState<ClaudeSettings | null>(settings);
  const server = useRef<ClaudeSettings | null>(settings);
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState<ModeFilter>(engineMode === 'LIVE' ? 'LIVE' : 'ALL');

  // Follow the engine until the user starts editing; never clobber an unsaved edit.
  useEffect(() => {
    if (!settings) return;
    setForm((f) => (f === null || (server.current && sameSettings(f, server.current)) ? settings : f));
    server.current = settings;
  }, [settings?.claudeMode, settings?.claudeEnforcePaper, settings?.claudeOnError, settings?.claudeCautionBlocks]);

  const dirty = form !== null && server.current !== null && !sameSettings(form, server.current);

  const save = async () => {
    if (!form) return;
    setSaving(true);
    const r = await api<ClaudeSettings>('/api/proxy/engines/equity/auto/config', {
      claudeMode: form.claudeMode,
      claudeEnforcePaper: form.claudeEnforcePaper,
      claudeOnError: form.claudeOnError,
      claudeCautionBlocks: form.claudeCautionBlocks,
    });
    setSaving(false);
    if (!r.ok) return onToast(`Claude settings NOT saved: ${r.error}`, 'error');
    server.current = { claudeMode: r.data.claudeMode, claudeEnforcePaper: r.data.claudeEnforcePaper, claudeOnError: r.data.claudeOnError, claudeCautionBlocks: r.data.claudeCautionBlocks };
    setForm(server.current);
    onSaved();
    onToast(`✓ Claude verification: ${MODE_LABEL[r.data.claudeMode]} — applied from the next entry`);
  };

  const shown = entries.filter((e) => inFilter(e, filter));
  const count = (v: ClaudeLogEntry['verdict']) => shown.filter((e) => e.verdict === v).length;
  const active = server.current?.claudeMode ?? 'OFF';

  return (
    <Panel
      collapsible
      defaultOpen
      collapseKey="equity:claude-top"
      title="Claude Haiku 5.5 Verification"
      subtitle="Checks every equity entry's entry price, stop loss and target against the last hour of 5-min bars and the market before the order. Only CONFIRM trades: REJECT blocks, and CAUTION too while that switch is on. When only the price levels block a setup, Claude may plan a new entry, stop and target, which must pass every rule again. The consensus models keep running alongside. F&O is never checked."
      right={
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          {(['LIVE', 'PAPER', 'REVIEW', 'ALL'] as const).map((m) => (
            <button key={m} type="button" onClick={() => setFilter(m)} style={tabStyle(filter === m)}>
              {FILTER_LABEL[m]} ({entries.filter((e) => inFilter(e, m)).length})
            </button>
          ))}
        </div>
      }
    >
      {form && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--muted)' }}>Verify entries:</span>
          {(['OFF', 'PAPER', 'LIVE', 'BOTH'] as const).map((m) => (
            <Chip key={m} on={form.claudeMode === m} onClick={() => setForm({ ...form, claudeMode: m })}
              title={m === 'OFF' ? 'Claude is never called' : `Claude verifies every ${m === 'BOTH' ? 'PAPER and LIVE' : m} equity entry before the order`}>
              {MODE_LABEL[m]}
            </Chip>
          ))}
          {!(paperAsLive && form.claudeMode === 'BOTH') && form.claudeMode !== 'LIVE' && (
            <Chip on={form.claudeEnforcePaper} onClick={() => setForm({ ...form, claudeEnforcePaper: !form.claudeEnforcePaper })}
              title="On: Claude's REJECT/CAUTION blocks or halves PAPER trades too. Off: PAPER trades anyway, tagged CLAUDE_REJECT, so the filter study measures whether Claude's rejects really lose. LIVE always obeys Claude">
              Enforce in PAPER {form.claudeEnforcePaper ? 'on' : 'off'}
            </Chip>
          )}
          <Chip on={form.claudeCautionBlocks} onClick={() => setForm({ ...form, claudeCautionBlocks: !form.claudeCautionBlocks })}
            title="On: when Claude is not sure (CAUTION), there is no trade. Off: a strategy in the top list trades at half size on CAUTION. Up to 28 Dec CAUTION trades lost 0.27R each (11), CONFIRM trades made 0.24R (16)">
            Claude not sure: {form.claudeCautionBlocks ? 'no trade' : 'half size'}
          </Chip>
          <Chip on={form.claudeOnError === 'BLOCK'} onClick={() => setForm({ ...form, claudeOnError: form.claudeOnError === 'BLOCK' ? 'ALLOW' : 'BLOCK' })}
            title="When Claude cannot answer (timeout, outage, daily call cap). Block: no verification, no trade. Allow: trade on the other models">
            If Claude unavailable: {form.claudeOnError === 'BLOCK' ? 'block' : 'allow'}
          </Chip>
          <button type="button" disabled={!dirty || saving} onClick={() => void save()}
            style={{ ...buttonStyle, padding: '6px 14px', opacity: !dirty || saving ? 0.5 : 1, cursor: !dirty || saving ? 'default' : 'pointer' }}>
            {saving ? 'Saving…' : dirty ? 'Save Claude settings' : 'Saved'}
          </button>
        </div>
      )}

      {stats && !stats.configured ? (
        <Note kind="danger">ANTHROPIC_API_KEY is not set on the engine, so Claude cannot verify entries.</Note>
      ) : (
        <Note kind={stats?.errors ? 'warn' : 'muted'}>
          {active === 'OFF' ? 'Off — no entries are sent to Claude.' : `Claude decides last on every ${active === 'BOTH' ? 'PAPER and LIVE' : active} equity entry.${active === 'LIVE' ? ' PAPER trades without Claude.' : ''}`}
          {stats && ` Today: ${stats.calls}/${stats.maxCallsPerDay} calls${stats.reused ? ` (+${stats.reused} reused)` : ''} · $${stats.costUsd.toFixed(4)}${stats.avgLatencyMs !== null ? ` · avg ${(stats.avgLatencyMs / 1000).toFixed(1)}s` : ''}${stats.errors ? ` · ${stats.errors} without an answer (last: ${stats.lastError})` : ''}`}
        </Note>
      )}

      {study.some((r) => r.trades > 0) && (
        <div>
          <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--muted)', marginBottom: 4 }}>
            Does following Claude pay? Closed trades by Claude's verdict at entry (net R after charges; REJECT rows exist only while PAPER trades Claude's rejects)
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {study.map((r) => (
              <Pill key={r.verdict} color={VERDICT_COLOR[r.verdict]}>
                {r.verdict}: {r.trades} trades{r.expectancyR !== null ? ` · ${r.expectancyR >= 0 ? '+' : ''}${r.expectancyR.toFixed(2)}R avg · ${r.winRatePct}% win` : ''}
              </Pill>
            ))}
          </div>
          <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--muted)', margin: '8px 0 4px' }}>
            LIVE-eligible trades only — the trades Claude would decide in LIVE (aggressive PAPER's against-NIFTY trades left out; judge Claude on this row)
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {studyLive.some((r) => r.trades > 0)
              ? studyLive.map((r) => (
                <Pill key={r.verdict} color={VERDICT_COLOR[r.verdict]}>
                  {r.verdict}: {r.trades} trades{r.expectancyR !== null ? ` · ${r.expectancyR >= 0 ? '+' : ''}${r.expectancyR.toFixed(2)}R avg · ${r.winRatePct}% win` : ''}
                </Pill>
              ))
              : <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>No LIVE-eligible trades with a Claude verdict yet.</span>}
          </div>
        </div>
      )}

      {shown.length > 0 && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <Pill color="var(--ok)">{count('CONFIRM')} confirm</Pill>
          <Pill color="var(--warn)">{count('CAUTION')} caution</Pill>
          <Pill color="var(--danger)">{count('REJECT')} reject</Pill>
          {count(null) > 0 && <Pill color="var(--muted)">{count(null)} no answer</Pill>}
        </div>
      )}

      {shown.length === 0 ? (
        <Note>{filter === 'REVIEW' ? 'No blocked setups checked by Claude' : `No ${filter === 'ALL' ? '' : `${filter} `}entries verified by Claude`} today.{filter !== 'REVIEW' && filter !== 'ALL' && entries.some((e) => e.outcome === 'REVIEW') ? ' Blocked setups Claude looked at are under "Not traded".' : ''}</Note>
      ) : (
        <div style={{ overflowX: 'auto', maxHeight: 420 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 980 }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--line)' }}>
                <th style={th}>Time</th>
                <th style={th}>Symbol</th>
                <th style={th}>Ledger</th>
                <th style={th}>Claude</th>
                <th style={th}>Entry</th>
                <th style={th}>Stop loss</th>
                <th style={th}>Target</th>
                <th style={th}>Reasons</th>
                <th style={th}>Result</th>
                <th style={th}>Time taken</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((e, i) => (
                <tr key={`${e.at}-${e.symbol}-${i}`} style={{ borderBottom: '1px solid var(--line-subtle)' }}>
                  <td style={{ ...td, ...mono, color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                    {new Date(e.at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false })}
                  </td>
                  <td style={{ ...td, whiteSpace: 'nowrap' }}>
                    <strong>{e.symbol}</strong>{' '}
                    <span style={{ color: sideColor(e.side), fontWeight: 700, fontSize: 11 }}>{e.side}</span>
                    <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>{e.strategyId}</div>
                  </td>
                  <td style={{ ...td, whiteSpace: 'nowrap' }}>
                    <Pill color={e.mode === 'LIVE' ? 'var(--danger)' : 'var(--accent)'}>{e.mode}</Pill>
                  </td>
                  <td style={{ ...td, whiteSpace: 'nowrap' }}>
                    {e.verdict
                      ? <Pill color={VERDICT_COLOR[e.verdict]}>{e.verdict}</Pill>
                      : <Pill color="var(--muted)">NO ANSWER</Pill>}
                    <div style={{ fontSize: 10.5, color: 'var(--muted)', marginTop: 2 }}>
                      {e.verdict ? `${e.confidence}% · ` : ''}{e.enforced ? 'enforced' : 'recorded'}{e.reused ? ' · reused' : ''}
                    </div>
                  </td>
                  <td style={td}><Level price={e.entry} grade={e.entryGrade} /></td>
                  <td style={td}><Level price={e.stop} grade={e.stopGrade} /></td>
                  <td style={td}>
                    <Level price={e.target} grade={e.targetGrade} />
                    <div style={{ ...mono, fontSize: 10.5, color: 'var(--muted)' }}>R:R {e.rewardRisk.toFixed(2)}</div>
                  </td>
                  <td style={{ ...td, fontSize: 11.5, color: 'var(--fg-secondary)', maxWidth: 300 }}>
                    {e.codes.length > 0 && (
                      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 3 }}>
                        {e.codes.map((c) => (
                          <span key={c} style={{ ...mono, fontSize: 10, padding: '1px 5px', borderRadius: 4, border: '1px solid var(--line)', color: 'var(--muted)' }}>{c}</span>
                        ))}
                      </div>
                    )}
                    {e.plan && e.verdict === 'CONFIRM' && (
                      <div style={{ fontWeight: 700, marginBottom: 2 }}>
                        New plan: {e.plan.kind === 'PULLBACK' ? `wait up to ${e.plan.waitMin} min for ${rupees(e.entry)}` : 'enter now'}
                        <span style={{ fontWeight: 400, color: 'var(--muted)' }}> (was SL {rupees(e.plan.was.stop)}, target {rupees(e.plan.was.target)}, R:R {e.plan.was.rewardRisk.toFixed(2)})</span>
                      </div>
                    )}
                    {e.why}
                    {e.second && (
                      <div style={{ marginTop: 4 }}>
                        <span style={{ fontWeight: 700, color: e.second.verdict ? VERDICT_COLOR[e.second.verdict] : 'var(--muted)' }}>
                          Second check: {e.second.verdict ?? 'NO ANSWER'}{e.second.verdict ? ` ${e.second.confidence}%` : ''}
                        </span>{' '}
                        {e.second.why}
                      </div>
                    )}
                    {e.contradicted && e.contradicted.length > 0 && (
                      <div style={{ fontSize: 10.5, color: 'var(--warn)', marginTop: 2 }}>
                        Dropped {e.contradicted.join(', ')}: Claude's own input said otherwise
                      </div>
                    )}
                    {e.input && (
                      <details style={{ marginTop: 2 }}>
                        <summary style={{ fontSize: 10.5, color: 'var(--muted)', cursor: 'pointer' }}>what Claude saw</summary>
                        <code style={{ ...mono, fontSize: 10, wordBreak: 'break-all', color: 'var(--muted)' }}>{e.input}</code>
                      </details>
                    )}
                  </td>
                  <td style={td}><Result e={e} /></td>
                  <td style={{ ...td, ...mono, color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                    {e.reused ? '—' : `${(e.latencyMs / 1000).toFixed(1)}s`}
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
