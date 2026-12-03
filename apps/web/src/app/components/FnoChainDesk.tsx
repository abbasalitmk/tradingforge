'use client';

import React, { useState } from 'react';
import { Panel, Pill, Note, api } from './ui.tsx';
import Hint from './Hint.tsx';

export type Buildup = 'LONG_BUILDUP' | 'SHORT_BUILDUP' | 'SHORT_COVERING' | 'LONG_UNWINDING' | 'NEUTRAL';

export interface FnoAnalytics {
  spot: number;
  atmStrike: number;
  pcrOi: number;
  pcrVolume: number;
  maxPain: number;
  callWall: number;
  putWall: number;
  atmIv: number | null;
  ivSkew: number | null;
  straddle: number | null;
  expectedMovePct: number | null;
  callBuildup: Buildup;
  putBuildup: Buildup;
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  biasScore: number;
  notes: string[];
  updatedAt: number;
}

export interface FnoUnderlying {
  symbol: string;
  underlyingKey: string;
  signalKey: string;
  spot: number | null;
  expiry: string | null;
  lotSize: number | null;
  error: string | null;
  analytics: FnoAnalytics | null;
}

export interface FnoPlanView {
  id: string;
  symbol: string;
  contract: {
    instrumentKey: string;
    tradingSymbol: string;
    instrumentType: 'CE' | 'PE' | 'FUT';
    strike: number | null;
    expiry: string;
    lotSize: number;
  } | null;
  side: 'BUY' | 'SELL';
  lots: number;
  quantity: number;
  premium: { entry: number; stopLoss: number; target: number; trailingGap: number | null } | null;
  underlying: { side: 'BUY' | 'SELL'; entry: number; stopLoss: number; target: number };
  delta: number | null;
  iv: number | null;
  spreadPct: number | null;
  costRupees: number;
  maxLossRupees: number;
  rewardRupees: number;
  confidence: number;
  reasons: string[];
  flags: string[];
  status: 'ANALYSIS' | 'PLANNED' | 'PLACED' | 'REJECTED';
  rejectReason: string | null;
  createdAt: number;
}

export interface FnoAnalyzeResult {
  loading: boolean;
  error: string | null;
  analytics: FnoAnalytics | null;
  plan: FnoPlanView | null;
  rejected: string[];
}

interface ChainRow {
  strike: number;
  call?: { ltp: number; oi: number; volume: number; iv?: number | null; delta?: number | null; bid?: number; ask?: number };
  put?: { ltp: number; oi: number; volume: number; iv?: number | null; delta?: number | null; bid?: number; ask?: number };
}

interface ChainResponse {
  symbol: string;
  expiry: string | null;
  error: string | null;
  analytics: FnoAnalytics | null;
  rows: ChainRow[];
}

const fmt = (n: number | null | undefined, d = 2): string =>
  n === null || n === undefined || !Number.isFinite(n) ? '—' : n.toFixed(d);
const inr = (n: number | null | undefined, d = 2): string =>
  n === null || n === undefined || !Number.isFinite(n) ? '—' : `₹${n.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
const agoSec = (ts: number, now: number): string => `${Math.max(0, Math.round((now - ts) / 1000))}s ago`;

const BUILDUP_COLOR: Record<Buildup, string> = {
  LONG_BUILDUP: 'var(--ok)',
  SHORT_COVERING: 'var(--ok)',
  SHORT_BUILDUP: 'var(--danger)',
  LONG_UNWINDING: 'var(--danger)',
  NEUTRAL: 'var(--muted)',
};

const PLAN_STATUS_STYLE: Record<FnoPlanView['status'], { bg: string; fg: string }> = {
  ANALYSIS: { bg: 'var(--panel-subtle)', fg: 'var(--muted)' },
  PLANNED: { bg: 'var(--accent-subtle)', fg: 'var(--accent-fg)' },
  PLACED: { bg: 'var(--ok-subtle)', fg: 'var(--ok-fg)' },
  REJECTED: { bg: 'var(--danger-subtle)', fg: 'var(--danger-fg)' },
};

function Metric({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <div style={{ background: 'var(--panel)', border: '1px solid var(--line)', padding: '6px 8px', borderRadius: 6 }}>
      <div style={{ fontSize: 9.5, color: 'var(--muted)', fontWeight: 700, textTransform: 'uppercase' }}>{label}</div>
      <div className="mono" style={{ fontSize: 12.5, fontWeight: 700, marginTop: 1, color: color ?? 'var(--fg)' }}>{value}</div>
    </div>
  );
}

function FnoPlanDetail({ plan }: { plan: FnoPlanView }) {
  const isLong = plan.side === 'BUY';
  return (
    <div style={{ background: 'var(--panel)', border: '1px solid var(--line-strong)', borderRadius: 8, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span className="mono" style={{ fontWeight: 800, fontSize: 13 }}>{plan.contract?.tradingSymbol ?? plan.symbol}</span>
        <Pill color={isLong ? 'var(--ok)' : 'var(--danger)'}>
          {plan.side} {plan.lots} lot{plan.lots === 1 ? '' : 's'} ({plan.quantity} qty)
        </Pill>
        <span style={{ padding: '2px 7px', borderRadius: 4, fontSize: 10, fontWeight: 700, background: PLAN_STATUS_STYLE[plan.status].bg, color: PLAN_STATUS_STYLE[plan.status].fg }}>
          {plan.status}
        </span>
        <span style={{ fontSize: 11, color: 'var(--muted)' }}>conf {plan.confidence}%</span>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(92px, 1fr))', gap: 6 }}>
        <Metric label="ENTRY (prem)" value={inr(plan.premium?.entry)} />
        <Metric label="STOP LOSS" value={inr(plan.premium?.stopLoss)} color="var(--danger)" />
        <Metric label="TARGET" value={inr(plan.premium?.target)} color="var(--ok)" />
        <Metric label="TRAIL GAP" value={inr(plan.premium?.trailingGap)} />
        <Metric label="COST" value={inr(plan.costRupees, 0)} />
        <Metric label="MAX LOSS" value={inr(plan.maxLossRupees, 0)} color="var(--danger)" />
        <Metric label="REWARD" value={inr(plan.rewardRupees, 0)} color="var(--ok)" />
        <Metric label="DELTA" value={fmt(plan.delta)} />
        <Metric label="IV" value={plan.iv === null ? '—' : `${fmt(plan.iv, 1)}%`} />
        <Metric label="SPREAD" value={plan.spreadPct === null ? '—' : `${fmt(plan.spreadPct, 2)}%`} />
      </div>
      <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
        Underlying {plan.underlying.side} @ {fmt(plan.underlying.entry)} · SL {fmt(plan.underlying.stopLoss)} · T {fmt(plan.underlying.target)}
      </div>
      {plan.reasons.length > 0 && (
        <div style={{ fontSize: 11.5, color: 'var(--fg-secondary)', lineHeight: 1.4 }}>
          {plan.reasons.map((r, i) => <div key={i}>• {r}</div>)}
        </div>
      )}
      {plan.flags.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {plan.flags.map((f, i) => <Pill key={i} color="var(--warn)">{f}</Pill>)}
        </div>
      )}
      {plan.rejectReason && <Note kind="danger">Rejected: {plan.rejectReason}</Note>}
    </div>
  );
}

export default function FnoChainDesk({
  instrument,
  underlyings,
  autoPickedSymbols = [],
  plans,
  marketAsOf,
  marketError,
  now,
  analyzeResults,
  onAnalyze,
}: {
  instrument: 'OPTIONS' | 'FUTURES';
  underlyings: FnoUnderlying[] | null;
  autoPickedSymbols?: string[];
  plans: FnoPlanView[];
  marketAsOf?: number | null;
  marketError?: string | null;
  now: number;
  analyzeResults: Record<string, FnoAnalyzeResult>;
  onAnalyze: (symbol: string) => void;
}) {
  const autoPickedSet = new Set(autoPickedSymbols);
  const [chainSymbol, setChainSymbol] = useState<string | null>(null);
  const [chainData, setChainData] = useState<ChainResponse | null>(null);
  const [chainLoading, setChainLoading] = useState(false);
  const [chainError, setChainError] = useState<string | null>(null);

  const loadOptionChain = async (symbol: string) => {
    setChainSymbol(symbol);
    setChainLoading(true);
    setChainError(null);
    const r = await api<ChainResponse>(`/api/proxy/fno/chain?underlying=${encodeURIComponent(symbol)}`);
    setChainLoading(false);
    if (!r.ok) {
      setChainError(r.error);
      setChainData(null);
      return;
    }
    setChainData(r.data);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Educational glossary strip */}
      <div
        style={{
          background: 'var(--panel)',
          border: '1px solid var(--line)',
          borderRadius: 10,
          padding: '10px 14px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ fontSize: 12, color: 'var(--fg-secondary)' }}>
          <strong>Option Chain Analytics &amp; Contract Selector:</strong> Evaluates PCR OI/Vol, Max Pain, Call/Put Walls, IV Skew, Straddle Expected Move, and Buildup across every configured F&amp;O underlying.
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <Hint term="PCR" explanation="Put-Call Ratio: PCR > 1.0 indicates bullish support (more put writing). PCR < 0.7 indicates bearish resistance (more call writing).">
            <span style={{ fontSize: 11, color: 'var(--accent)', fontWeight: 600 }}>PCR?</span>
          </Hint>
          <Hint term="Max Pain" explanation="The strike price where option buyers lose the most money at expiry, often acting as a price attractor.">
            <span style={{ fontSize: 11, color: 'var(--accent)', fontWeight: 600 }}>Max Pain?</span>
          </Hint>
          <Pill color="var(--fno)">{instrument}</Pill>
        </div>
      </div>

      {/* Underlyings Grid */}
      <Panel
        title="F&O Underlyings & Live Analytics"
        subtitle={
          marketAsOf
            ? marketError
              ? `Refresh failed (${marketError}) · snapshot from ${agoSec(marketAsOf, now)}`
              : `Option chain metrics updated ${agoSec(marketAsOf, now)}`
            : 'Live NSE_FO option-chain analytics from engine & market desk'
        }
      >
        {!underlyings ? (
          <Note kind={marketError ? 'danger' : 'muted'}>{marketError ? `Option-chain data unavailable: ${marketError}` : 'Loading option chains…'}</Note>
        ) : underlyings.length === 0 ? (
          <Note>No F&amp;O underlyings configured. Add symbols in the F&amp;O Settings tab.</Note>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(330px, 1fr))', gap: 12 }}>
            {underlyings.map((u) => {
              const result = analyzeResults[u.symbol];
              const a = u.analytics ?? result?.analytics ?? null;
              const biasColor = a?.bias === 'BULLISH' ? 'var(--ok)' : a?.bias === 'BEARISH' ? 'var(--danger)' : 'var(--muted)';
              return (
                <div
                  key={u.symbol}
                  style={{
                    background: 'var(--panel-subtle)',
                    border: '1px solid var(--line)',
                    borderRadius: 10,
                    padding: 12,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: 14.5 }}>{u.symbol}</strong>
                        {autoPickedSet.has(u.symbol) && <Pill color="var(--fno)">AUTO</Pill>}
                        <span className="mono" style={{ fontSize: 13, fontWeight: 700 }}>{fmt(u.spot ?? a?.spot ?? null)}</span>
                        {a && (
                          <Pill color={biasColor}>
                            {a.bias} {a.biasScore > 0 ? '+' : ''}{a.biasScore}
                          </Pill>
                        )}
                      </div>
                      <div style={{ fontSize: 10.5, color: 'var(--muted)', marginTop: 2 }}>
                        Exp {u.expiry ?? '—'} · Lot {u.lotSize ?? '—'} · <span className="mono" style={{ fontSize: 10.5 }}>{u.signalKey}</span>
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        onClick={() => void loadOptionChain(u.symbol)}
                        style={{
                          background: 'var(--panel)',
                          border: '1px solid var(--line-strong)',
                          color: 'var(--fg)',
                          borderRadius: 6,
                          padding: '4px 8px',
                          fontSize: 10.5,
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        Chain
                      </button>
                      <button
                        type="button"
                        onClick={() => onAnalyze(u.symbol)}
                        disabled={result?.loading}
                        style={{
                          background: 'var(--fno-subtle)',
                          border: '1px solid var(--fno)',
                          color: 'var(--fno-fg)',
                          borderRadius: 6,
                          padding: '4px 9px',
                          fontSize: 10.5,
                          fontWeight: 700,
                          cursor: result?.loading ? 'wait' : 'pointer',
                        }}
                      >
                        {result?.loading ? 'Analyzing…' : 'Analyze'}
                      </button>
                    </div>
                  </div>

                  {u.error && <Note kind="danger">{u.error}</Note>}

                  {a ? (
                    <>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
                        <Metric label="ATM" value={fmt(a.atmStrike, 0)} />
                        <Metric label="PCR OI/VOL" value={`${fmt(a.pcrOi)} / ${fmt(a.pcrVolume)}`} />
                        <Metric label="MAX PAIN" value={fmt(a.maxPain, 0)} />
                        <Metric label="CALL WALL" value={fmt(a.callWall, 0)} color="var(--danger)" />
                        <Metric label="PUT WALL" value={fmt(a.putWall, 0)} color="var(--ok)" />
                        <Metric label="ATM IV" value={a.atmIv === null ? '—' : `${fmt(a.atmIv, 1)}%`} />
                        <Metric label="IV SKEW" value={a.ivSkew === null ? '—' : fmt(a.ivSkew, 1)} />
                        <Metric label="STRADDLE" value={fmt(a.straddle)} />
                        <Metric label="EXP. MOVE" value={a.expectedMovePct === null ? '—' : `±${fmt(a.expectedMovePct)}%`} />
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', fontSize: 10 }}>
                        <Pill color={BUILDUP_COLOR[a.callBuildup]}>CE: {a.callBuildup.replace('_', ' ')}</Pill>
                        <Pill color={BUILDUP_COLOR[a.putBuildup]}>PE: {a.putBuildup.replace('_', ' ')}</Pill>
                        <span style={{ marginLeft: 'auto', color: 'var(--muted)' }}>updated {agoSec(a.updatedAt, now)}</span>
                      </div>
                      {a.notes.length > 0 && (
                        <div style={{ fontSize: 11, color: 'var(--fg-secondary)', lineHeight: 1.4 }}>
                          {a.notes.map((n, i) => <div key={i}>• {n}</div>)}
                        </div>
                      )}
                    </>
                  ) : (
                    !u.error && <Note>No option-chain analytics yet.</Note>
                  )}

                  {result && !result.loading && (
                    <div style={{ borderTop: '1px solid var(--line)', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--fno-fg)' }}>On-Demand Option Plan</div>
                      {result.error && <Note kind="danger">{result.error}</Note>}
                      {result.plan && <FnoPlanDetail plan={result.plan} />}
                      {result.rejected.length > 0 && (
                        <div style={{ fontSize: 11.5, color: 'var(--warn-fg)' }}>
                          <strong>Rejected:</strong> {result.rejected.join(' · ')}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Panel>

      {/* Live Strike-by-Strike Option Chain Viewer */}
      {chainSymbol && (
        <Panel
          title={`${chainSymbol} Option Chain (±3% around ATM)`}
          subtitle={chainData?.expiry ? `Expiry ${chainData.expiry} · ATM ${chainData.analytics?.atmStrike ?? '—'}` : 'Fetching live strikes…'}
          right={
            <button
              type="button"
              onClick={() => setChainSymbol(null)}
              style={{ border: '1px solid var(--line)', background: 'var(--panel-subtle)', borderRadius: 6, padding: '4px 9px', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}
            >
              Close Chain
            </button>
          }
        >
          {chainLoading ? (
            <Note>Refreshing {chainSymbol} option chain from engine…</Note>
          ) : chainError ? (
            <Note kind="danger">{chainError}</Note>
          ) : !chainData || chainData.rows.length === 0 ? (
            <Note>No strikes returned for {chainSymbol}.</Note>
          ) : (
            <div style={{ overflowX: 'auto', maxHeight: 380 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5, textAlign: 'right' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--line)', color: 'var(--muted)', fontSize: 10.5 }}>
                    <th style={{ padding: '6px 8px' }}>CE OI</th>
                    <th style={{ padding: '6px 8px' }}>CE IV%</th>
                    <th style={{ padding: '6px 8px' }}>CE Delta</th>
                    <th style={{ padding: '6px 8px' }}>CE LTP</th>
                    <th style={{ padding: '6px 10px', textAlign: 'center', background: 'var(--panel-subtle)' }}>STRIKE</th>
                    <th style={{ padding: '6px 8px' }}>PE LTP</th>
                    <th style={{ padding: '6px 8px' }}>PE Delta</th>
                    <th style={{ padding: '6px 8px' }}>PE IV%</th>
                    <th style={{ padding: '6px 8px' }}>PE OI</th>
                  </tr>
                </thead>
                <tbody>
                  {chainData.rows.map((row) => {
                    const isAtm = chainData.analytics?.atmStrike === row.strike;
                    return (
                      <tr
                        key={row.strike}
                        style={{
                          borderBottom: '1px solid var(--line-subtle)',
                          background: isAtm ? 'var(--fno-subtle)' : undefined,
                          fontWeight: isAtm ? 700 : 400,
                        }}
                      >
                        <td className="mono" style={{ padding: '6px 8px' }}>{row.call?.oi != null ? row.call.oi.toLocaleString('en-IN') : '—'}</td>
                        <td className="mono" style={{ padding: '6px 8px', color: 'var(--muted)' }}>{fmt(row.call?.iv, 1)}</td>
                        <td className="mono" style={{ padding: '6px 8px', color: 'var(--muted)' }}>{fmt(row.call?.delta, 2)}</td>
                        <td className="mono" style={{ padding: '6px 8px', color: 'var(--ok)', fontWeight: 700 }}>{fmt(row.call?.ltp)}</td>
                        <td className="mono" style={{ padding: '6px 10px', textAlign: 'center', background: 'var(--panel-subtle)', fontWeight: 800 }}>
                          {row.strike}{isAtm ? ' ATM' : ''}
                        </td>
                        <td className="mono" style={{ padding: '6px 8px', color: 'var(--danger)', fontWeight: 700 }}>{fmt(row.put?.ltp)}</td>
                        <td className="mono" style={{ padding: '6px 8px', color: 'var(--muted)' }}>{fmt(row.put?.delta, 2)}</td>
                        <td className="mono" style={{ padding: '6px 8px', color: 'var(--muted)' }}>{fmt(row.put?.iv, 1)}</td>
                        <td className="mono" style={{ padding: '6px 8px' }}>{row.put?.oi != null ? row.put.oi.toLocaleString('en-IN') : '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {/* Recent F&O Plans Table */}
      <Panel title="Recent F&O Option / Futures Plans" subtitle="Audit trail of every F&O contract planned, placed, or rejected by option-chain filters.">
        {plans.length === 0 ? (
          <Note>No F&amp;O plans generated yet this session.</Note>
        ) : (
          <div style={{ overflowX: 'auto', maxHeight: 360 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 12, minWidth: 760 }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--line)', color: 'var(--muted)', fontSize: 10.5, textTransform: 'uppercase' }}>
                  <th style={{ padding: '7px 10px' }}>Time</th>
                  <th style={{ padding: '7px 10px' }}>Contract</th>
                  <th style={{ padding: '7px 10px' }}>Side / Lots</th>
                  <th style={{ padding: '7px 10px' }}>Entry / SL / Target</th>
                  <th style={{ padding: '7px 10px' }}>Cost / Max Loss</th>
                  <th style={{ padding: '7px 10px' }}>Conf</th>
                  <th style={{ padding: '7px 10px' }}>Status</th>
                </tr>
              </thead>
              <tbody>
                {plans.map((p) => (
                  <tr key={p.id} style={{ borderBottom: '1px solid var(--line-subtle)' }}>
                    <td className="mono" style={{ padding: '7px 10px', fontSize: 11, color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                      {new Date(p.createdAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false })}
                    </td>
                    <td style={{ padding: '7px 10px', fontWeight: 650 }}>
                      <div className="mono">{p.contract?.tradingSymbol ?? p.symbol}</div>
                      <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                        {p.contract ? `${p.symbol} · exp ${p.contract.expiry}` : `${p.symbol} · pre-contract rejection`}
                      </div>
                    </td>
                    <td style={{ padding: '7px 10px' }}>
                      <span style={{ fontWeight: 700, color: p.side === 'BUY' ? 'var(--ok)' : 'var(--danger)' }}>{p.side}</span> {p.lots}L
                      <span style={{ fontSize: 10.5, color: 'var(--muted)' }}> ({p.quantity})</span>
                    </td>
                    <td className="mono" style={{ padding: '7px 10px', fontSize: 11.5 }}>
                      {p.premium ? (
                        <>
                          {fmt(p.premium.entry)} / <span style={{ color: 'var(--danger)' }}>{fmt(p.premium.stopLoss)}</span> / <span style={{ color: 'var(--ok)' }}>{fmt(p.premium.target)}</span>
                        </>
                      ) : (
                        <span style={{ color: 'var(--muted)' }}>—</span>
                      )}
                    </td>
                    <td className="mono" style={{ padding: '7px 10px', fontSize: 11.5 }}>
                      {inr(p.costRupees, 0)} / <span style={{ color: 'var(--danger)' }}>{inr(p.maxLossRupees, 0)}</span>
                    </td>
                    <td className="mono" style={{ padding: '7px 10px', fontSize: 11.5 }}>{p.confidence}%</td>
                    <td style={{ padding: '7px 10px' }}>
                      <span
                        style={{
                          padding: '2px 7px',
                          borderRadius: 4,
                          fontSize: 10,
                          fontWeight: 700,
                          background: PLAN_STATUS_STYLE[p.status].bg,
                          color: PLAN_STATUS_STYLE[p.status].fg,
                        }}
                      >
                        {p.status}
                      </span>
                      {p.rejectReason && <div style={{ fontSize: 10.5, color: 'var(--danger)', marginTop: 2 }}>{p.rejectReason}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
