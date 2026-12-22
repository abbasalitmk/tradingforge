'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Panel, Pill, Stat, Note, inputStyle, buttonStyle, api, num, rupees, pct, sideColor, type Side } from './ui.tsx';

/** Mirrors `PlanCandidate` in apps/web/src/lib/market/plan.ts. */
interface PlanCandidate {
  style: 'INTRADAY' | 'SWING';
  kind: 'NOW' | 'NEXT_SESSION';
  side: Side;
  strategyId: string;
  strategyName: string;
  entry: number;
  stop: number;
  target: number;
  rewardRisk: number;
  riskPct: number;
  trigger: string | null;
  confidence: number;
  agreeing: number;
  conflicting: number;
  backtest: { trades: number; winRatePct: number | null; expectancyR: number | null; profitFactor: number | null; source: 'STRATEGY' | 'RULE'; days: number | null } | null;
  score: number;
  scoreParts: string[];
  reasons: string[];
}

interface Consensus { verdict: string; grade: string | null; agree: number | null; total: number | null; rationale: string }

interface StylePlan { best: PlanCandidate | null; alternatives: PlanCandidate[]; consensus: Consensus | null }

interface PlanView {
  symbol: string;
  name: string;
  asOf: number;
  marketOpen: boolean;
  ltp: number | null;
  changePct: number | null;
  context: { dailyTrend: Side | null; htf15m: Side | null; dailyAtr: number | null };
  intraday: StylePlan;
  swing: StylePlan;
  backtestWindow: { intradayDays: number | null; dailyBars: number };
  claudeConfigured: boolean;
}

interface StyleReview { v: 'CONFIRM' | 'CAUTION' | 'REJECT' | 'NO_PLAN'; entry: string; stop: string; target: string; conf: number; why: string }
interface ReviewView {
  ok: boolean;
  error?: string;
  review?: { intraday: StyleReview; swing: StyleReview; best: 'INTRADAY' | 'SWING' | 'NONE'; summary: string };
  model?: string;
  latencyMs?: number;
  costUsd?: number | null;
}

const VERDICT_COLOR: Record<string, string> = { CONFIRM: 'var(--ok)', CAUTION: 'var(--warn)', REJECT: 'var(--danger)', NO_PLAN: 'var(--muted)' };
const sideWord = (s: Side) => (s === 'BUY' ? 'BUY' : 'SELL');
const trendWord = (s: Side | null) => (s === 'BUY' ? 'up' : s === 'SELL' ? 'down' : 'mixed');

function Levels({ c }: { c: PlanCandidate }) {
  const box = (label: string, value: number, color: string) => (
    <div style={{ flex: 1, minWidth: 90, border: '1px solid var(--line)', borderRadius: 8, padding: '8px 10px', background: 'var(--panel-subtle)' }}>
      <div style={{ fontSize: 10, color: 'var(--muted)', textTransform: 'uppercase', fontWeight: 600 }}>{label}</div>
      <div style={{ fontSize: 17, fontWeight: 800, fontFamily: 'ui-monospace, monospace', color }}>{rupees(value)}</div>
    </div>
  );
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      {box('Entry', c.entry, 'var(--fg)')}
      {box('Stop loss', c.stop, 'var(--danger)')}
      {box('Target', c.target, 'var(--ok)')}
    </div>
  );
}

function PlanCard({ title, plan, review, reviewLoading }: { title: string; plan: StylePlan; review: StyleReview | null; reviewLoading: boolean }) {
  const c = plan.best;
  const bt = c?.backtest ?? null;
  return (
    <Panel
      title={title}
      subtitle={c ? (c.kind === 'NOW' ? 'Enter now at the live price' : 'Next-session trigger — wait for the price to reach the entry') : 'No plan'}
      right={c ? <Pill color={sideColor(c.side)}>{sideWord(c.side)}</Pill> : undefined}
    >
      {!c ? (
        <Note>No strategy has a valid {title.toLowerCase()} setup on this stock right now, and there is no realistic breakout trigger either (the daily trend is mixed, or the trigger is more than a day's average range from the price). Better to wait.</Note>
      ) : (
        <>
          {c.trigger && <Note kind="warn">{c.trigger}</Note>}
          <Levels c={c} />
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: 8 }}>
            <Stat label="Reward : risk" value={`${num(c.rewardRisk)} : 1`} color={c.rewardRisk >= 1.7 ? 'var(--ok)' : c.rewardRisk >= 1.5 ? 'var(--warn)' : 'var(--danger)'} />
            <Stat label="Stop distance" value={`${num(c.riskPct)}%`} />
            <Stat label="Strategy" value={<span title={c.strategyName}>{c.strategyName}</span>} />
            <Stat label="Agree / against" value={`${c.agreeing} / ${c.conflicting}`} />
          </div>

          <div style={{ border: '1px solid var(--line)', borderRadius: 8, padding: '8px 10px' }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>
              Backtest on this stock ({bt?.source === 'RULE' ? `this trigger rule, ${bt.days ?? '?'} sessions of 5-min bars` : c.style === 'SWING' ? 'this strategy, ~1.5 years of daily bars' : 'this strategy, ~45 days of 5-min bars'})
            </div>
            {bt && bt.trades > 0 ? (
              <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 12.5, fontFamily: 'ui-monospace, monospace' }}>
                <span>{bt.trades} trades</span>
                <span>win {bt.winRatePct !== null ? `${bt.winRatePct}%` : '—'}</span>
                <span style={{ color: (bt.expectancyR ?? 0) > 0 ? 'var(--ok)' : 'var(--danger)', fontWeight: 700 }}>
                  avg {bt.expectancyR !== null ? `${bt.expectancyR >= 0 ? '+' : ''}${bt.expectancyR.toFixed(2)}R` : '—'}
                </span>
                <span>PF {bt.profitFactor ?? '—'}</span>
                {bt.trades < 10 && <span style={{ color: 'var(--warn)' }}>small sample</span>}
              </div>
            ) : <Note>No past trades of this setup on this stock — no evidence either way.</Note>}
          </div>

          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <span style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600 }}>AI models:</span>
            {plan.consensus
              ? <Pill color={VERDICT_COLOR[plan.consensus.verdict] ?? 'var(--muted)'}>{plan.consensus.verdict}{plan.consensus.grade ? ` ${plan.consensus.grade}` : ''}{plan.consensus.agree !== null ? ` · ${plan.consensus.agree}/${plan.consensus.total} agree` : ''}</Pill>
              : <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>{c.kind === 'NEXT_SESSION' ? 'not asked for a trigger plan (they judge entries at the live price)' : '—'}</span>}
            <span style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600, marginLeft: 6 }}>Claude:</span>
            {review
              ? <Pill color={VERDICT_COLOR[review.v] ?? 'var(--muted)'}>{review.v} · {review.conf}%</Pill>
              : <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>{reviewLoading ? 'reviewing…' : '—'}</span>}
          </div>
          {review && review.v !== 'NO_PLAN' && (
            <Note kind={review.v === 'REJECT' ? 'danger' : review.v === 'CAUTION' ? 'warn' : 'muted'}>
              Claude: {review.why} <span style={{ color: 'var(--muted)' }}>(entry {review.entry} · stop {review.stop} · target {review.target})</span>
            </Note>
          )}

          <details>
            <summary style={{ fontSize: 11.5, color: 'var(--muted)', cursor: 'pointer' }}>Why this plan (score {c.score})</summary>
            <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 11.5, color: 'var(--muted)' }}>
              {c.scoreParts.map((p) => <li key={p}>{p}</li>)}
              {c.reasons.map((r) => <li key={r}>{r}</li>)}
            </ul>
          </details>
          {plan.alternatives.length > 0 && (
            <details>
              <summary style={{ fontSize: 11.5, color: 'var(--muted)', cursor: 'pointer' }}>{plan.alternatives.length} other {title.toLowerCase()} plan{plan.alternatives.length === 1 ? '' : 's'}</summary>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 6 }}>
                {plan.alternatives.map((a) => (
                  <div key={`${a.strategyId}-${a.side}`} style={{ fontSize: 11.5, fontFamily: 'ui-monospace, monospace' }}>
                    <strong style={{ color: sideColor(a.side) }}>{sideWord(a.side)}</strong> {num(a.entry)} / SL {num(a.stop)} / TG {num(a.target)} · R:R {a.rewardRisk} · {a.strategyName}
                    {a.backtest && a.backtest.expectancyR !== null ? ` · backtest ${a.backtest.expectancyR >= 0 ? '+' : ''}${a.backtest.expectancyR.toFixed(2)}R (${a.backtest.trades})` : ''} · score {a.score}
                  </div>
                ))}
              </div>
            </details>
          )}
        </>
      )}
    </Panel>
  );
}

/**
 * Stock Analysis: type a stock, press Enter, get the best intraday and swing
 * entry with stop and target — strategies, backtest on this stock, the AI
 * models and Claude's final review combined. Read-only and independent of the
 * trading engine.
 */
export default function StockPlan({ symbol, onSymbolChange }: { symbol: string; onSymbolChange: (s: string) => void }) {
  const [text, setText] = useState(symbol);
  /** Suggestions for what is being typed (symbol or company name), with the keyboard-highlighted row. */
  const [hits, setHits] = useState<Array<{ symbol: string; name: string }>>([]);
  const [showHits, setShowHits] = useState(false);
  const [hi, setHi] = useState(-1);
  const [plan, setPlan] = useState<PlanView | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [review, setReview] = useState<ReviewView | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);

  const run = useCallback(async (sym: string, fresh = false) => {
    const q = `symbol=${encodeURIComponent(sym)}${fresh ? '&fresh=1' : ''}`;
    setLoading(true);
    setPlanError(null);
    setReview(null);
    const r = await api<PlanView>(`/api/market/stock/plan?${q}`);
    setLoading(false);
    if (!r.ok) {
      setPlan(null);
      setPlanError(r.error);
      return;
    }
    setPlan(r.data);
    if (!r.data.claudeConfigured) return;
    setReviewLoading(true);
    const rv = await api<ReviewView>(`/api/market/stock/plan/review?${q}`);
    setReviewLoading(false);
    setReview(rv.ok ? rv.data : { ok: false, error: rv.error });
  }, []);

  useEffect(() => {
    setText(symbol);
    if (symbol) void run(symbol);
  }, [symbol, run]);

  useEffect(() => {
    const term = text.trim();
    if (!showHits || term.length < 1) {
      setHits([]);
      return;
    }
    const t = setTimeout(async () => {
      const r = await api<{ results: Array<{ symbol: string; name: string }> }>(`/api/market/search?q=${encodeURIComponent(term)}`);
      if (r.ok) {
        setHits(r.data.results.slice(0, 8));
        setHi(-1);
      }
    }, 180);
    return () => clearTimeout(t);
  }, [text, showHits]);

  const analyse = (sym: string) => {
    const s = sym.trim().toUpperCase();
    if (!s) return;
    setText(s);
    setShowHits(false);
    setHits([]);
    if (s === symbol) void run(s);
    else onSymbolChange(s);
  };

  // Enter: the highlighted suggestion, else an exact symbol match, else the top suggestion, else the text as typed.
  const submit = () => {
    const typed = text.trim().toUpperCase();
    const pickHit = hits[hi] ?? hits.find((h) => h.symbol === typed) ?? (hits.length > 0 && showHits ? hits[0] : undefined);
    analyse(pickHit ? pickHit.symbol : typed);
  };

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' && hits.length) { e.preventDefault(); setShowHits(true); setHi((h) => (h + 1) % hits.length); }
    else if (e.key === 'ArrowUp' && hits.length) { e.preventDefault(); setHi((h) => (h <= 0 ? hits.length - 1 : h - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); submit(); }
    else if (e.key === 'Escape') setShowHits(false);
  };

  const rv = review?.ok ? review.review ?? null : null;
  // The final pick: Claude's choice when it reviewed; otherwise the higher-scoring plan.
  const pick = (() => {
    if (!plan) return null;
    if (rv) {
      if (rv.best === 'NONE') return { none: true as const };
      const p = rv.best === 'INTRADAY' ? plan.intraday.best : plan.swing.best;
      const v = rv.best === 'INTRADAY' ? rv.intraday : rv.swing;
      if (p && v.v !== 'REJECT') return { none: false as const, plan: p, by: 'Claude' };
      return { none: true as const };
    }
    const both = [plan.intraday.best, plan.swing.best].filter((c): c is PlanCandidate => c !== null).sort((a, b) => b.score - a.score);
    return both[0] ? { none: false as const, plan: both[0], by: 'score' } : { none: true as const };
  })();

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Panel
        title="Stock Analysis"
        subtitle="Type an NSE stock and press Enter: the best intraday and swing entry with stop loss and target, from every strategy, a backtest on this stock, the AI models and Claude's final review. Read-only — nothing here places an order."
      >
        <div style={{ display: 'flex', gap: 8 }}>
          <div style={{ position: 'relative', flex: 1 }}>
            <input
              value={text}
              onChange={(e) => { setText(e.target.value); setShowHits(true); }}
              onFocus={() => { if (text.trim() && text.trim().toUpperCase() !== symbol) setShowHits(true); }}
              onBlur={() => setTimeout(() => setShowHits(false), 150)}
              onKeyDown={onKey}
              placeholder="Type a stock name or symbol, e.g. Reliance, CUPID, Tata Steel"
              aria-label="Stock name or symbol"
              aria-autocomplete="list"
              aria-expanded={showHits && hits.length > 0}
              role="combobox"
              autoComplete="off"
              style={{ ...inputStyle, width: '100%', boxSizing: 'border-box', fontSize: 14, fontWeight: 700 }}
            />
            {showHits && hits.length > 0 && (
              <ul
                role="listbox"
                style={{
                  position: 'absolute', zIndex: 20, top: '100%', left: 0, right: 0, margin: '4px 0 0', padding: 4, listStyle: 'none',
                  background: 'var(--panel)', border: '1px solid var(--line)', borderRadius: 8, boxShadow: 'var(--card-shadow)', maxHeight: 320, overflowY: 'auto',
                }}
              >
                {hits.map((h, i) => (
                  <li
                    key={h.symbol}
                    role="option"
                    aria-selected={i === hi}
                    // onMouseDown, not onClick: it fires before the input's blur closes the list.
                    onMouseDown={(e) => { e.preventDefault(); analyse(h.symbol); }}
                    onMouseEnter={() => setHi(i)}
                    style={{
                      display: 'flex', gap: 10, alignItems: 'baseline', padding: '7px 9px', borderRadius: 6, cursor: 'pointer',
                      background: i === hi ? 'var(--accent-subtle)' : 'transparent',
                    }}
                  >
                    <strong style={{ fontFamily: 'ui-monospace, monospace', minWidth: 96 }}>{h.symbol}</strong>
                    <span style={{ fontSize: 12, color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{h.name}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <button type="button" onClick={submit} disabled={loading} style={buttonStyle}>{loading ? 'Analysing…' : 'Analyse'}</button>
          {plan && (
            <button
              type="button"
              onClick={() => void run(plan.symbol, true)}
              disabled={loading || reviewLoading}
              title="Fetch the live price and today's bars again, rebuild the plan, and ask the AI models and Claude again"
              style={{ ...buttonStyle, background: 'var(--panel-subtle)', color: 'var(--fg)', border: '1px solid var(--line)', boxShadow: 'none' }}
            >
              ↻ Refresh
            </button>
          )}
        </div>
        {loading && <Note>Analysing {symbol}: strategies, backtest on ~45 days of 5-min and ~1.5 years of daily bars, AI models… (first run on a stock takes a few seconds)</Note>}
        {planError && <Note kind="danger">{planError}</Note>}

        {plan && (
          <>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 20, fontWeight: 800 }}>{plan.symbol}</span>
              <span style={{ color: 'var(--muted)', fontSize: 12 }}>{plan.name}</span>
              <span style={{ fontSize: 18, fontWeight: 700, fontFamily: 'ui-monospace, monospace' }}>{rupees(plan.ltp)}</span>
              {plan.changePct !== null && <span style={{ fontWeight: 700, color: plan.changePct >= 0 ? 'var(--ok)' : 'var(--danger)' }}>{pct(plan.changePct)}</span>}
              <Pill color={plan.marketOpen ? 'var(--ok)' : 'var(--muted)'}>{plan.marketOpen ? 'MARKET OPEN' : 'MARKET CLOSED'}</Pill>
              <span style={{ fontSize: 11, color: 'var(--muted)' }}>
                daily trend {trendWord(plan.context.dailyTrend)} · 15-min {trendWord(plan.context.htf15m)} · daily ATR {rupees(plan.context.dailyAtr)} · as of {new Date(plan.asOf).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false })}
              </span>
            </div>

            <div style={{ border: `2px solid ${pick && !pick.none ? sideColor(pick.plan.side) : 'var(--line)'}`, borderRadius: 10, padding: '10px 12px', background: 'var(--panel-subtle)' }}>
              {!pick || pick.none ? (
                <div style={{ fontWeight: 800, fontSize: 14 }}>No trade recommended right now</div>
              ) : (
                <div style={{ fontWeight: 800, fontSize: 14 }}>
                  Best entry: {pick.plan.style === 'INTRADAY' ? 'Intraday' : 'Swing'} <span style={{ color: sideColor(pick.plan.side) }}>{sideWord(pick.plan.side)}</span>
                  {' '}{pick.plan.kind === 'NOW' ? 'at' : 'above/below'} {rupees(pick.plan.entry)} · SL {rupees(pick.plan.stop)} · Target {rupees(pick.plan.target)} · R:R {pick.plan.rewardRisk}
                  <span style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 500 }}> — picked by {pick.by === 'Claude' ? 'Claude' : 'score (Claude review pending)'}</span>
                </div>
              )}
              {rv && <div style={{ fontSize: 12, marginTop: 4 }}>{rv.summary}</div>}
              {reviewLoading && <div style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 4 }}>Claude is reviewing both plans…</div>}
              {review && !review.ok && <div style={{ fontSize: 11.5, color: 'var(--warn)', marginTop: 4 }}>Claude review unavailable: {review.error}</div>}
              {!plan.claudeConfigured && <div style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 4 }}>Claude review is off (no ANTHROPIC_API_KEY on the dashboard).</div>}
              {review?.ok && review.model && (
                <div style={{ fontSize: 10.5, color: 'var(--muted)', marginTop: 4 }}>
                  {review.model} · {((review.latencyMs ?? 0) / 1000).toFixed(1)}s{review.costUsd !== null && review.costUsd !== undefined ? ` · $${review.costUsd.toFixed(4)}` : ''}
                </div>
              )}
            </div>
          </>
        )}
      </Panel>

      {plan && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 14 }}>
          <PlanCard title="Intraday" plan={plan.intraday} review={rv?.intraday ?? null} reviewLoading={reviewLoading} />
          <PlanCard title="Swing" plan={plan.swing} review={rv?.swing ?? null} reviewLoading={reviewLoading} />
        </div>
      )}
    </div>
  );
}
