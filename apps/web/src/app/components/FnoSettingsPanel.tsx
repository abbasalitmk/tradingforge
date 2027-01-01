'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Panel, Chip, Pill, Note, inputStyle, buttonStyle, api } from './ui.tsx';

export interface FnoEngineConfig {
  deskEnabled: boolean;
  symbols: string[];
  instrument: 'OPTIONS' | 'FUTURES';
  minDte: number;
  targetDelta: number;
  maxSpreadPct: number;
  maxPremiumLossPct: number;
  minPremiumLossPct: number;
  maxIv: number;
  maxThetaPctPerDay: number;
  vetoBiasScore: number;
  maxLots: number;
  /** PAPER lot ceiling (PAPER sizes by risk on its virtual capital). */
  paperMaxLots: number;
  optionTrailStartR: number;
  optionTrailGapR: number;
  timeStopMin: number;
  autoUniverse: boolean;
  autoUniverseSize: number;
  wideUniverse: boolean;
  chainRefreshSec: number;
  trail: boolean;
}

export interface FnoAutoPickItem {
  symbol: string;
  underlyingKey: string;
  changePct: number;
  turnoverCr: number;
  score: number;
}

export interface FnoAutoUniverseView {
  enabled: boolean;
  size: number;
  picks: FnoAutoPickItem[];
  refreshedAt: number | null;
  scanned: number;
  error: string | null;
  /** F&O stocks of the share scan that PAPER looks at besides these. */
  followed?: number;
}

interface FnoCatalogItem {
  symbol: string;
  underlyingKey: string;
  underlyingType: 'INDEX' | 'EQUITY';
  lotSize: number;
  nearestExpiry: string;
}

export interface EngineSizing {
  mode: 'FIXED_QTY' | 'FIXED_BUDGET' | 'RISK_BASED';
  budget: number;
  fixedQty: number;
  riskPct: number;
}

export interface EngineLimits {
  maxSpendPerTrade: number;
  maxDeployed: number;
  dailyLossLimitPct: number;
  /** Derive LIVE max spend / max deployed from the capital (5× risk, 25% of capital by default). */
  autoFromCapital?: boolean;
  autoSpendRiskMultiple?: number;
  autoDeployedPct?: number;
  /** What LIVE enforces right now (server-computed). */
  effective?: { maxSpendPerTrade: number; maxDeployed: number; auto: boolean };
  riskCapital?: number;
}

const PRESET_UNDERLYINGS = ['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'RELIANCE', 'HDFCBANK', 'ICICIBANK', 'SBIN', 'INFY', 'TCS'];

/**
 * Complete F&O Engine Settings Panel — editable live from Tab 2 without editing `.env`.
 * Persists to `engine_state['settings:fno']` and hot-reloads `FnoDesk` chains & subscriptions.
 */
export default function FnoSettingsPanel({
  config,
  sizing,
  limits,
  tradeSide,
  autoUniverseState,
  onSaved,
  onToast,
}: {
  config: FnoEngineConfig;
  sizing: EngineSizing;
  limits: EngineLimits;
  tradeSide: 'BUY' | 'SELL' | 'BOTH';
  autoUniverseState?: FnoAutoUniverseView | null;
  onSaved?: () => void;
  onToast: (msg: string, kind?: 'ok' | 'error') => void;
}) {
  const [draft, setDraft] = useState<FnoEngineConfig>(config);
  const [symbolsText, setSymbolsText] = useState<string>(config.symbols.join(', '));
  const [sizingDraft, setSizingDraft] = useState<EngineSizing>(sizing);
  const [limitsDraft, setLimitsDraft] = useState<EngineLimits>(limits);
  const [sideDraft, setSideDraft] = useState<'BUY' | 'SELL' | 'BOTH'>(tradeSide);
  const [saving, setSaving] = useState(false);

  // Full NSE F&O catalog (~180+ tradeable F&O stocks & indices) loaded from engine master
  const [catalog, setCatalog] = useState<FnoCatalogItem[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [showPicker, setShowPicker] = useState(false);

  useEffect(() => {
    let active = true;
    const loadCatalog = async () => {
      const r = await api<{ underlyings?: FnoCatalogItem[] }>('/api/proxy/fno/universe');
      if (active && r.ok && Array.isArray(r.data.underlyings)) {
        setCatalog(r.data.underlyings);
      }
    };
    void loadCatalog();
    return () => { active = false; };
  }, []);

  const currentSig = JSON.stringify({ config, sizing, limits, tradeSide });
  const lastServerSig = useRef<string>(currentSig);
  const pendingHydrate = useRef<boolean>(false);

  const parsedSymbols = [...new Set(symbolsText.split(/[\s,]+/).map((s) => s.trim().toUpperCase()).filter(Boolean))];
  const dirty =
    JSON.stringify({ ...draft, symbols: parsedSymbols }) !== JSON.stringify(config) ||
    JSON.stringify(sizingDraft) !== JSON.stringify(sizing) ||
    JSON.stringify(limitsDraft) !== JSON.stringify(limits) ||
    sideDraft !== tradeSide;
  const dirtyRef = useRef<boolean>(dirty);
  dirtyRef.current = dirty;

  // Follow engine state updates without ever clobbering unsaved user edits during 1.5s polling.
  useEffect(() => {
    if (currentSig === lastServerSig.current && !pendingHydrate.current) return;
    lastServerSig.current = currentSig;
    if (pendingHydrate.current || !dirtyRef.current) {
      pendingHydrate.current = false;
      setDraft(config);
      setSymbolsText(config.symbols.join(', '));
      setSizingDraft(sizing);
      setLimitsDraft(limits);
      setSideDraft(tradeSide);
    }
  }, [currentSig, config, sizing, limits, tradeSide]);

  const togglePresetSymbol = (sym: string) => {
    const next = parsedSymbols.includes(sym)
      ? parsedSymbols.filter((s) => s !== sym)
      : [...parsedSymbols, sym];
    if (next.length === 0) return;
    if (next.length > 25) {
      onToast('Maximum 25 pinned F&O underlyings allowed (to protect Upstox REST budget)', 'error');
      return;
    }
    setSymbolsText(next.join(', '));
    setDraft((d) => ({ ...d, symbols: next }));
  };

  const trimmedQuery = searchQuery.trim().toUpperCase();
  const filteredCatalog = catalog.filter((item) => {
    if (!trimmedQuery) return true;
    return item.symbol.includes(trimmedQuery);
  }).slice(0, 40);

  const handleSaveAll = async () => {
    if (parsedSymbols.length === 0) {
      onToast('Select at least one F&O underlying symbol (e.g. NIFTY)', 'error');
      return;
    }
    setSaving(true);
    try {
      const [fnoRes, szRes, limRes, sideRes] = await Promise.all([
        api('/api/proxy/engines/fno/settings', { ...draft, symbols: parsedSymbols }),
        api('/api/proxy/engines/fno/sizing', sizingDraft),
        api('/api/proxy/engines/fno/limits', limitsDraft),
        sideDraft !== tradeSide
          ? api('/api/proxy/engines/fno/strategy/filters', { tradeSide: sideDraft })
          : Promise.resolve({ ok: true as const, data: {} }),
      ]);
      if (!fnoRes.ok) {
        onToast(`F&O settings failed: ${fnoRes.error}`, 'error');
        return;
      }
      if (!szRes.ok) {
        onToast(`F&O sizing failed: ${szRes.error}`, 'error');
        return;
      }
      if (!limRes.ok) {
        onToast(`F&O limits failed: ${limRes.error}`, 'error');
        return;
      }
      if (!sideRes.ok) {
        onToast(`F&O direction update failed: ${sideRes.error}`, 'error');
        return;
      }
      pendingHydrate.current = true;
      onToast('✓ F&O settings, option plan & risk limits hot-reloaded live', 'ok');
      onSaved?.();
    } finally {
      setSaving(false);
    }
  };

  const numField = <K extends keyof FnoEngineConfig>(
    key: K,
    label: string,
    min: number,
    max: number,
    step: number,
    hint: string,
  ) => (
    <label key={String(key)} style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>
      {label}
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        value={Number(draft[key])}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (Number.isFinite(v)) setDraft((d) => ({ ...d, [key]: v }));
        }}
        style={inputStyle}
      />
      <span style={{ fontWeight: 400, fontSize: 10.5 }}>{hint}</span>
    </label>
  );

  return (
    <Panel
      collapsible
      title="F&O Engine Full Settings & Option Plan"
      subtitle="Live hot-reload for underlyings, OPTIONS/FUTURES mode, delta/spread/IV/theta gates, max lots, time stop, sizing, and F&O capital limits — no restart or .env edit needed."
      right={
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Pill color={draft.deskEnabled ? 'var(--ok)' : 'var(--warn)'}>
            {draft.deskEnabled ? 'DESK ACTIVE' : 'DESK OFF'}
          </Pill>
          <button
            type="button"
            onClick={() => void handleSaveAll()}
            disabled={!dirty || saving}
            style={{
              ...buttonStyle,
              background: 'var(--fno)',
              opacity: !dirty || saving ? 0.5 : 1,
              cursor: !dirty || saving ? 'default' : 'pointer',
            }}
          >
            {saving ? 'Applying…' : dirty ? 'Apply F&O Settings' : 'Saved'}
          </button>
        </div>
      }
    >
      {/* Row 1: Core Instrument, Direction, Desk & Trail toggles */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
        <Chip on={draft.deskEnabled} onClick={() => setDraft((d) => ({ ...d, deskEnabled: !d.deskEnabled }))}>
          F&amp;O Desk {draft.deskEnabled ? 'Enabled' : 'Disabled'}
        </Chip>

        <div style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
          <span style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600 }}>Instrument:</span>
          <Chip on={draft.instrument === 'OPTIONS'} onClick={() => setDraft((d) => ({ ...d, instrument: 'OPTIONS' }))}>
            OPTIONS (CE / PE)
          </Chip>
          <Chip on={draft.instrument === 'FUTURES'} onClick={() => setDraft((d) => ({ ...d, instrument: 'FUTURES' }))}>
            FUTURES
          </Chip>
        </div>

        <div style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
          <span style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600 }}>Direction:</span>
          {(['BOTH', 'BUY', 'SELL'] as const).map((side) => (
            <Chip key={side} on={sideDraft === side} onClick={() => setSideDraft(side)}>
              {side === 'BOTH' ? 'CE + PE (Both)' : side === 'BUY' ? 'Bullish (CE / Long)' : 'Bearish (PE / Short)'}
            </Chip>
          ))}
        </div>

        <Chip
          on={draft.trail}
          onClick={() => setDraft((d) => ({ ...d, trail: !d.trail }))}
          title="Enable exchange-side GTT trailing gap on option premium (off by default to avoid noisy tick-0 trails)"
        >
          Option GTT Trail {draft.trail ? 'ON' : 'OFF'}
        </Chip>
      </div>

      {/* Row 2: Pinned Underlyings + Searchable All-NSE F&O Catalog + Auto-Universe */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <label style={{ fontSize: 11.5, fontWeight: 650, color: 'var(--muted)' }}>
            Pinned F&amp;O Underlyings ({parsedSymbols.length} pinned{draft.autoUniverse && draft.autoUniverseSize > 0 ? ` + up to ${draft.autoUniverseSize} auto-picked` : ''} · max 25 active)
          </label>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Chip
              on={draft.autoUniverse}
              onClick={() => setDraft((d) => ({ ...d, autoUniverse: !d.autoUniverse }))}
              title="Every 10 minutes, scan all ~180 NSE F&O stocks in 1 batched quote call and watch the F&O stocks that trade the most money and have moved less than 3% today alongside your pinned symbols"
            >
              F&amp;O Auto-Pick {draft.autoUniverse ? 'ON' : 'OFF'}
            </Chip>
            <Chip
              on={draft.wideUniverse ?? true}
              onClick={() => setDraft((d) => ({ ...d, wideUniverse: !(d.wideUniverse ?? true) }))}
              title="PAPER only: also look for setups in every F&O stock the share scan follows, by the same rules. Three-year study: only 71 of 1,727 good setups were in the 12 busiest stocks. Needs the equity engine on; option prices are loaded when a setup passes"
            >
              PAPER: all followed F&amp;O stocks {(draft.wideUniverse ?? true) ? `ON${autoUniverseState?.followed ? ` (+${autoUniverseState.followed})` : ''}` : 'OFF'}
            </Chip>
            {catalog.length > 0 && (
              <span style={{ fontSize: 11, color: 'var(--muted)' }}>{catalog.length} NSE F&amp;O symbols available</span>
            )}
          </div>
        </div>

        {/* Searchable picker across ALL ~180+ NSE F&O underlyings */}
        <div style={{ position: 'relative' }}>
          <input
            type="text"
            value={searchQuery}
            onFocus={() => setShowPicker(true)}
            onBlur={() => setTimeout(() => setShowPicker(false), 180)}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setShowPicker(true);
            }}
            placeholder={
              catalog.length > 0
                ? `Search all ${catalog.length} NSE F&O stocks & indices (e.g. BAJFINANCE, AXISBANK, HAL, LT, TATASTEEL)…`
                : 'Search NSE F&O underlyings…'
            }
            style={{ ...inputStyle, width: '100%' }}
          />
          {showPicker && filteredCatalog.length > 0 && (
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
                zIndex: 60,
                maxHeight: 260,
                overflowY: 'auto',
              }}
            >
              {filteredCatalog.map((item) => {
                const selected = parsedSymbols.includes(item.symbol);
                return (
                  <button
                    key={item.symbol}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      togglePresetSymbol(item.symbol);
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      width: '100%',
                      textAlign: 'left',
                      padding: '7px 11px',
                      border: 'none',
                      borderBottom: '1px solid var(--line-subtle)',
                      background: selected ? 'var(--fno-subtle)' : 'transparent',
                      color: 'var(--fg)',
                      cursor: 'pointer',
                      fontSize: 12,
                      gap: 8,
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      <strong className="mono">{item.symbol}</strong>
                      <span
                        style={{
                          fontSize: 9.5,
                          fontWeight: 700,
                          padding: '1px 5px',
                          borderRadius: 4,
                          background: item.underlyingType === 'INDEX' ? 'var(--fno-subtle)' : 'var(--panel-subtle)',
                          color: item.underlyingType === 'INDEX' ? 'var(--fno-fg)' : 'var(--muted)',
                          border: '1px solid var(--line)',
                        }}
                      >
                        {item.underlyingType === 'INDEX' ? 'INDEX' : 'STOCK F&O'}
                      </span>
                      <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                        Lot {item.lotSize} · Exp {item.nearestExpiry}
                      </span>
                    </span>
                    <span style={{ fontSize: 11, fontWeight: 700, color: selected ? 'var(--ok)' : 'var(--fno-fg)' }}>
                      {selected ? '✓ Pinned' : '+ Add'}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <input
          type="text"
          value={symbolsText}
          onChange={(e) => setSymbolsText(e.target.value)}
          placeholder="NIFTY, BANKNIFTY, FINNIFTY"
          style={{ ...inputStyle, fontFamily: 'ui-monospace, monospace', fontWeight: 600 }}
        />

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
          <span style={{ fontSize: 10.5, color: 'var(--muted)', fontWeight: 600 }}>Quick presets:</span>
          {PRESET_UNDERLYINGS.map((sym) => (
            <Chip key={sym} on={parsedSymbols.includes(sym)} onClick={() => togglePresetSymbol(sym)}>
              {parsedSymbols.includes(sym) ? `✓ ${sym}` : `+ ${sym}`}
            </Chip>
          ))}
        </div>

        {/* Live F&O Auto-Picked Trending Stocks */}
        {draft.autoUniverse && (
          <div
            style={{
              background: 'var(--panel-subtle)',
              border: '1px solid var(--line)',
              borderRadius: 8,
              padding: '8px 11px',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6, fontSize: 11 }}>
              <strong style={{ color: 'var(--fno-fg)' }}>
                Auto-Picked F&amp;O Stocks ({autoUniverseState?.picks.length ?? 0} active)
              </strong>
              <span style={{ color: 'var(--muted)' }}>
                {autoUniverseState?.refreshedAt
                  ? `Scanned ${autoUniverseState.scanned} NSE F&O stocks at ${new Date(autoUniverseState.refreshedAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false })} (refreshes every 10m)`
                  : 'Scans all NSE F&O stocks every 10 min during market hours (1 batched REST call)'}
              </span>
            </div>
            {autoUniverseState?.error && <Note kind="warn">Last F&amp;O scan note: {autoUniverseState.error}</Note>}
            {autoUniverseState && autoUniverseState.picks.length > 0 ? (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {autoUniverseState.picks.map((p) => (
                  <Pill key={p.symbol} color={p.changePct >= 0 ? 'var(--ok)' : 'var(--danger)'}>
                    {p.symbol} {p.changePct >= 0 ? '+' : ''}{p.changePct.toFixed(1)}% · ₹{p.turnoverCr}Cr
                  </Pill>
                ))}
              </div>
            ) : (
              <span style={{ fontSize: 11, color: 'var(--muted)' }}>
                No auto-picked F&amp;O stocks yet — apply settings or wait for the next scan window (09:17–15:05 IST).
              </span>
            )}
          </div>
        )}
      </div>

      {/* Row 3: Option Contract Selection & Greeks/Risk Filters */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(165px, 1fr))', gap: 10 }}>
        {numField('autoUniverseSize', 'Auto-Pick F&O Count', 0, 15, 1, 'Extra F&O stocks: most money traded, moved less than 3% today (total cap 25)')}
        {numField('maxLots', 'Max Lots / Trade', 1, 50, 1, 'Hard ceiling on lots per position')}
        {numField('minDte', 'Min DTE (days)', 0, 30, 1, 'Skip 0-DTE expiry gamma when ≥ 1')}
        {numField('targetDelta', 'Target Delta', 0.2, 0.85, 0.05, '0.50 = ATM, 0.65 = ITM')}
        {numField('maxSpreadPct', 'Max Bid-Ask Spread (%)', 0.2, 15, 0.1, 'Reject illiquid strikes')}
        {numField('minPremiumLossPct', 'Min Premium Stop (%)', 2, 40, 1, 'Avoid noise stop-outs')}
        {numField('maxPremiumLossPct', 'Max Premium Stop (%)', 5, 80, 1, 'Cap max loss per contract')}
        {numField('maxIv', 'Max Implied Vol (IV%)', 10, 200, 1, 'Skip IV-crush spikes')}
        {numField('maxThetaPctPerDay', 'Max Theta / Day (%)', 1, 50, 1, 'Reject fast-decaying options')}
        {numField('vetoBiasScore', 'Chain Bias Veto Score', 10, 100, 5, 'Reject trades fighting strong OI bias')}
        {numField('timeStopMin', 'Option Time Stop (min)', 0, 360, 5, 'Exit stale long options; 0 = off')}
        {numField('paperMaxLots', 'PAPER Max Lots / Trade', 1, 100, 1, 'PAPER sizes by 1% risk on its virtual capital up to this, and always takes at least one lot; LIVE uses Max Lots and its budget')}
        {numField('optionTrailStartR', 'Option Trail Starts at (R)', 0.25, 5, 0.1, 'Trail begins once the option is this many R up (1.2 from the 23 Dec replay)')}
        {numField('optionTrailGapR', 'Option Trail Gap (R)', 0.1, 3, 0.05, 'How far the trail sits behind the best price (0.8 from the 23 Dec replay)')}
        {numField('chainRefreshSec', 'Chain Refresh (sec)', 15, 300, 5, 'Option chain polling cadence')}
      </div>

      {/* Row 4: F&O Independent Position Sizing & Capital Limits */}
      <div style={{ borderTop: '1px solid var(--line)', paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 12, fontWeight: 700 }}>F&amp;O Sizing &amp; Risk Limits (isolated from Equity)</span>
          {(['FIXED_BUDGET', 'FIXED_QTY', 'RISK_BASED'] as const).map((m) => (
            <Chip key={m} on={sizingDraft.mode === m} onClick={() => setSizingDraft((s) => ({ ...s, mode: m }))}>
              {m === 'FIXED_BUDGET' ? 'Fixed Budget (₹)' : m === 'FIXED_QTY' ? 'Fixed Max Lots' : 'Risk-Based (%)'}
            </Chip>
          ))}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(165px, 1fr))', gap: 10 }}>
          {sizingDraft.mode === 'FIXED_BUDGET' && (
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>
              F&amp;O Budget / Trade (₹)
              <input
                type="number" min={500} max={50_000_000} step={500}
                value={sizingDraft.budget}
                onChange={(e) => setSizingDraft((s) => ({ ...s, budget: Math.max(500, Number(e.target.value) || 500) }))}
                style={inputStyle}
              />
            </label>
          )}
          {sizingDraft.mode === 'RISK_BASED' && (
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>
              Risk / Trade (% capital)
              <input
                type="number" min={0.1} max={5} step={0.1}
                value={sizingDraft.riskPct}
                onChange={(e) => setSizingDraft((s) => ({ ...s, riskPct: Math.min(5, Math.max(0.1, Number(e.target.value) || 1)) }))}
                style={inputStyle}
              />
            </label>
          )}
          {limitsDraft.autoFromCapital ? (
            <>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}
                title="Max premium per trade = this × the risk per trade (risk % of capital). For bought options the most a trade can lose is the premium.">
                Max Spend = × Risk / Trade
                <input
                  type="number" min={1} max={20} step={0.5}
                  value={limitsDraft.autoSpendRiskMultiple ?? 5}
                  onChange={(e) => setLimitsDraft((l) => ({ ...l, autoSpendRiskMultiple: Math.min(20, Math.max(1, Number(e.target.value) || 5)) }))}
                  style={inputStyle}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>
                Max Deployed (% of capital)
                <input
                  type="number" min={1} max={100} step={1}
                  value={limitsDraft.autoDeployedPct ?? 25}
                  onChange={(e) => setLimitsDraft((l) => ({ ...l, autoDeployedPct: Math.min(100, Math.max(1, Number(e.target.value) || 25)) }))}
                  style={inputStyle}
                />
              </label>
            </>
          ) : (
            <>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>
                Max Spend / Trade (₹)
                <input
                  type="number" min={500} max={50_000_000} step={1000}
                  value={limitsDraft.maxSpendPerTrade}
                  onChange={(e) => setLimitsDraft((l) => ({ ...l, maxSpendPerTrade: Math.max(500, Number(e.target.value) || 500) }))}
                  style={inputStyle}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>
                Max Deployed F&amp;O Capital (₹)
                <input
                  type="number" min={1000} max={100_000_000} step={5000}
                  value={limitsDraft.maxDeployed}
                  onChange={(e) => setLimitsDraft((l) => ({ ...l, maxDeployed: Math.max(1000, Number(e.target.value) || 1000) }))}
                  style={inputStyle}
                />
              </label>
            </>
          )}
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>
            F&amp;O Daily Loss Breaker (%)
            <input
              type="number" min={0.25} max={20} step={0.25}
              value={limitsDraft.dailyLossLimitPct}
              onChange={(e) => setLimitsDraft((l) => ({ ...l, dailyLossLimitPct: Math.min(20, Math.max(0.25, Number(e.target.value) || 2)) }))}
              style={inputStyle}
            />
          </label>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <Chip on={Boolean(limitsDraft.autoFromCapital)} onClick={() => setLimitsDraft((l) => ({ ...l, autoFromCapital: !l.autoFromCapital }))}>
            Limits {limitsDraft.autoFromCapital ? 'auto from capital' : 'fixed ₹'}
          </Chip>
          {limits.effective && (
            <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>
              LIVE now: max spend ₹{limits.effective.maxSpendPerTrade.toLocaleString('en-IN')} · max deployed ₹{limits.effective.maxDeployed.toLocaleString('en-IN')}
              {limits.effective.auto && limits.riskCapital ? ` (from capital ₹${limits.riskCapital.toLocaleString('en-IN')})` : ''}
            </span>
          )}
        </div>
        <Note>
          NSE_FO freeze-quantity slicing (`slice: true`) is active automatically on exits, and F&amp;O LIVE kills flatten only NSE_FO without touching Equity positions.
        </Note>
      </div>
    </Panel>
  );
}
