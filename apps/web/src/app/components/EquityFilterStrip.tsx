'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Panel, Chip, inputStyle, buttonStyle, api } from './ui.tsx';

export type TradeSide = 'BUY' | 'SELL' | 'BOTH';

export interface EquityFilterSnapshot {
  targetMode: 'ALL_SCANNED' | 'SINGLE_STOCK';
  targetSymbol: string;
  minPrice: number;
  maxPrice: number;
  tradeSide: TradeSide;
  strategyMode: 'INTRADAY' | 'SWING' | 'BOTH';
  sizing: { mode: 'FIXED_BUDGET' | 'FIXED_QTY' | 'RISK_BASED'; budget: number; fixedQty: number; riskPct: number };
  limits: { maxSpendPerTrade: number; maxDeployed: number; dailyLossLimitPct: number };
}

/**
 * Compact Equity Engine Scope, Intraday/Swing Mode, Direction, Price Range,
 * Position Sizing, and Capital Limits control strip.
 */
export default function EquityFilterStrip({
  snapshot,
  onSaved,
  onToast,
}: {
  snapshot: EquityFilterSnapshot;
  onSaved?: () => void;
  onToast: (msg: string, kind?: 'ok' | 'error') => void;
}) {
  const [open, setOpen] = useState(false);
  const [targetMode, setTargetMode] = useState(snapshot.targetMode);
  const [targetSymbol, setTargetSymbol] = useState(snapshot.targetSymbol);
  const [minPrice, setMinPrice] = useState(snapshot.minPrice ? String(snapshot.minPrice) : '');
  const [maxPrice, setMaxPrice] = useState(snapshot.maxPrice && snapshot.maxPrice < 500000 ? String(snapshot.maxPrice) : '');
  const [tradeSide, setTradeSide] = useState<TradeSide>(snapshot.tradeSide);
  const [strategyMode, setStrategyMode] = useState(snapshot.strategyMode);
  const [sizingMode, setSizingMode] = useState(snapshot.sizing.mode);
  const [budget, setBudget] = useState(String(snapshot.sizing.budget));
  const [fixedQty, setFixedQty] = useState(String(snapshot.sizing.fixedQty));
  const [riskPct, setRiskPct] = useState(String(snapshot.sizing.riskPct));
  const [maxSpend, setMaxSpend] = useState(String(snapshot.limits.maxSpendPerTrade));
  const [maxDeployed, setMaxDeployed] = useState(String(snapshot.limits.maxDeployed));
  const [dailyLossPct, setDailyLossPct] = useState(String(snapshot.limits.dailyLossLimitPct));
  const [saving, setSaving] = useState(false);

  // NSE Symbol autocomplete
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<Array<{ symbol: string; name: string }>>([]);
  const [showDropdown, setShowDropdown] = useState(false);
  const syncedRef = useRef(false);

  useEffect(() => {
    if (!syncedRef.current || !open) {
      syncedRef.current = true;
      setTargetMode(snapshot.targetMode);
      setTargetSymbol(snapshot.targetSymbol);
      setMinPrice(snapshot.minPrice ? String(snapshot.minPrice) : '');
      setMaxPrice(snapshot.maxPrice && snapshot.maxPrice < 500000 ? String(snapshot.maxPrice) : '');
      setTradeSide(snapshot.tradeSide);
      setStrategyMode(snapshot.strategyMode);
      setSizingMode(snapshot.sizing.mode);
      setBudget(String(snapshot.sizing.budget));
      setFixedQty(String(snapshot.sizing.fixedQty));
      setRiskPct(String(snapshot.sizing.riskPct));
      setMaxSpend(String(snapshot.limits.maxSpendPerTrade));
      setMaxDeployed(String(snapshot.limits.maxDeployed));
      setDailyLossPct(String(snapshot.limits.dailyLossLimitPct));
    }
  }, [snapshot, open]);

  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchResults([]);
      setShowDropdown(false);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/market/search?q=${encodeURIComponent(q)}`, { cache: 'no-store' });
        if (!res.ok) return;
        const body = (await res.json()) as { results?: Array<{ symbol: string; name: string }> };
        if (Array.isArray(body.results)) {
          setSearchResults(body.results.slice(0, 8));
          setShowDropdown(true);
        }
      } catch {
        // silent
      }
    }, 200);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const apply = async () => {
    setSaving(true);
    try {
      const minP = minPrice.trim() ? Math.max(0, Number(minPrice)) : 0;
      const maxP = maxPrice.trim() ? Math.max(0, Number(maxPrice)) : 500000;
      const [fRes, lRes] = await Promise.all([
        api('/api/proxy/engines/equity/strategy/filters', {
          targetMode,
          targetSymbol: targetSymbol.trim().toUpperCase() || 'RELIANCE',
          minPrice: minP,
          maxPrice: maxP,
          tradeSide,
          strategyMode,
          sizingMode,
          budget: Math.max(500, Number(budget) || 10000),
          fixedQty: Math.max(1, Math.floor(Number(fixedQty) || 10)),
          riskPct: Math.min(5, Math.max(0.1, Number(riskPct) || 1)),
        }),
        api('/api/proxy/engines/equity/limits', {
          maxSpendPerTrade: Math.max(500, Number(maxSpend) || 10000),
          maxDeployed: Math.max(1000, Number(maxDeployed) || 50000),
          dailyLossLimitPct: Math.min(20, Math.max(0.25, Number(dailyLossPct) || 2)),
        }),
      ]);
      if (!fRes.ok) {
        onToast(`Equity filter update failed: ${fRes.error}`, 'error');
        return;
      }
      if (!lRes.ok) {
        onToast(`Equity limits update failed: ${lRes.error}`, 'error');
        return;
      }
      setOpen(false);
      onToast('✓ Equity scope, sizing & capital limits updated live', 'ok');
      onSaved?.();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Panel
      collapsible
      title="Equity Scope, Intraday/Swing Mode, Sizing & Limits"
      subtitle={`Scope: ${snapshot.targetMode === 'SINGLE_STOCK' ? `${snapshot.targetSymbol} only` : 'All watched NSE stocks'} · Mode: ${snapshot.strategyMode} · Direction: ${snapshot.tradeSide} · Sizing: ${snapshot.sizing.mode} (${snapshot.sizing.mode === 'FIXED_BUDGET' ? `₹${snapshot.sizing.budget.toLocaleString('en-IN')}` : snapshot.sizing.mode === 'FIXED_QTY' ? `${snapshot.sizing.fixedQty} sh` : `${snapshot.sizing.riskPct}% risk`}) · Max Spend ₹${snapshot.limits.maxSpendPerTrade.toLocaleString('en-IN')}`}
      right={
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          style={{
            ...buttonStyle,
            background: open ? 'var(--panel-subtle)' : 'var(--accent)',
            color: open ? 'var(--fg)' : '#ffffff',
            border: open ? '1px solid var(--line-strong)' : 'none',
            boxShadow: 'none',
            padding: '6px 12px',
            fontSize: 12,
          }}
        >
          {open ? 'Hide Editor' : 'Edit Equity Filters & Limits'}
        </button>
      }
    >
      {open && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
            <div style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
              <span style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600 }}>Segment:</span>
              {(['INTRADAY', 'SWING', 'BOTH'] as const).map((m) => (
                <Chip key={m} on={strategyMode === m} onClick={() => setStrategyMode(m)}>
                  {m === 'BOTH' ? 'Intraday + Swing' : m}
                </Chip>
              ))}
            </div>

            <div style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
              <span style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600 }}>Direction:</span>
              {(['BUY', 'SELL', 'BOTH'] as const).map((d) => (
                <Chip key={d} on={tradeSide === d} onClick={() => setTradeSide(d)}>
                  {d === 'BUY' ? 'Buy Only' : d === 'SELL' ? 'Short Only' : 'Buy + Short'}
                </Chip>
              ))}
            </div>

            <div style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
              <span style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600 }}>Scope:</span>
              <Chip on={targetMode === 'ALL_SCANNED'} onClick={() => setTargetMode('ALL_SCANNED')}>All Watched</Chip>
              <Chip on={targetMode === 'SINGLE_STOCK'} onClick={() => setTargetMode('SINGLE_STOCK')}>Single Stock</Chip>
            </div>
          </div>

          {targetMode === 'SINGLE_STOCK' && (
            <div style={{ position: 'relative', maxWidth: 340 }}>
              <input
                type="text"
                value={searchQuery || targetSymbol}
                onChange={(e) => {
                  const val = e.target.value.toUpperCase();
                  setSearchQuery(val);
                  setTargetSymbol(val);
                }}
                placeholder="Search NSE symbol (e.g. RELIANCE, HDFCBANK)"
                style={{ ...inputStyle, width: '100%', fontFamily: 'ui-monospace, monospace', fontWeight: 700 }}
              />
              {showDropdown && searchResults.length > 0 && (
                <div
                  className="tf-dropdown"
                  style={{
                    position: 'absolute',
                    top: '100%',
                    left: 0,
                    right: 0,
                    marginTop: 4,
                    background: 'var(--panel)',
                    border: '1px solid var(--line-strong)',
                    borderRadius: 8,
                    boxShadow: 'var(--card-shadow-lg)',
                    zIndex: 50,
                    maxHeight: 220,
                    overflowY: 'auto',
                  }}
                >
                  {searchResults.map((r) => (
                    <button
                      key={r.symbol}
                      type="button"
                      onClick={() => {
                        setTargetSymbol(r.symbol);
                        setSearchQuery('');
                        setShowDropdown(false);
                      }}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        width: '100%',
                        textAlign: 'left',
                        padding: '7px 10px',
                        border: 'none',
                        borderBottom: '1px solid var(--line-subtle)',
                        background: 'transparent',
                        cursor: 'pointer',
                        fontSize: 12,
                      }}
                    >
                      <strong>{r.symbol}</strong>
                      <span style={{ color: 'var(--muted)', fontSize: 11 }}>{r.name}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(155px, 1fr))', gap: 10 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>
              Min Stock Price (₹)
              <input type="number" min={0} value={minPrice} onChange={(e) => setMinPrice(e.target.value)} placeholder="Any" style={inputStyle} />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>
              Max Stock Price (₹)
              <input type="number" min={0} value={maxPrice} onChange={(e) => setMaxPrice(e.target.value)} placeholder="Any" style={inputStyle} />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>
              Sizing Mode
              <select
                value={sizingMode}
                onChange={(e) => setSizingMode(e.target.value as 'FIXED_BUDGET' | 'FIXED_QTY' | 'RISK_BASED')}
                style={inputStyle}
              >
                <option value="FIXED_BUDGET">Fixed Budget (₹)</option>
                <option value="FIXED_QTY">Fixed Quantity</option>
                <option value="RISK_BASED">Risk-Based (%)</option>
              </select>
            </label>
            {sizingMode === 'FIXED_BUDGET' && (
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>
                Budget / Trade (₹)
                <input type="number" min={500} step={500} value={budget} onChange={(e) => setBudget(e.target.value)} style={inputStyle} />
              </label>
            )}
            {sizingMode === 'FIXED_QTY' && (
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>
                Fixed Shares
                <input type="number" min={1} value={fixedQty} onChange={(e) => setFixedQty(e.target.value)} style={inputStyle} />
              </label>
            )}
            {sizingMode === 'RISK_BASED' && (
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>
                Risk / Trade (%)
                <input type="number" min={0.1} max={5} step={0.1} value={riskPct} onChange={(e) => setRiskPct(e.target.value)} style={inputStyle} />
              </label>
            )}
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>
              Max Spend / Trade (₹)
              <input type="number" min={500} step={1000} value={maxSpend} onChange={(e) => setMaxSpend(e.target.value)} style={inputStyle} />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>
              Max Deployed Capital (₹)
              <input type="number" min={1000} step={5000} value={maxDeployed} onChange={(e) => setMaxDeployed(e.target.value)} style={inputStyle} />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>
              Daily Loss Limit (%)
              <input type="number" min={0.25} max={20} step={0.25} value={dailyLossPct} onChange={(e) => setDailyLossPct(e.target.value)} style={inputStyle} />
            </label>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button
              type="button"
              onClick={() => setOpen(false)}
              style={{ ...buttonStyle, background: 'var(--panel-subtle)', color: 'var(--fg)', border: '1px solid var(--line)', boxShadow: 'none' }}
            >
              Cancel
            </button>
            <button type="button" disabled={saving} onClick={() => void apply()} style={buttonStyle}>
              {saving ? 'Applying…' : 'Apply Equity Filters & Limits'}
            </button>
          </div>
        </div>
      )}
    </Panel>
  );
}
