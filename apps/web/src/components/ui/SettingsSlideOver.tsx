'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { EngineSettingsView } from '../../lib/types';

export function SettingsSlideOver({
  open,
  engineLabel,
  settings,
  onSave,
  onClose,
}: {
  open: boolean;
  engineLabel: string;
  settings: EngineSettingsView;
  onSave: (patch: Partial<EngineSettingsView>) => Promise<void>;
  onClose: () => void;
}) {
  const dlgRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const [saving, setSaving] = useState(false);

  const [paperCapitalRs, setPaperCapitalRs] = useState(String(settings.paperCapitalPaise / 100));
  const [liveCapitalRs, setLiveCapitalRs] = useState(String(settings.liveCapitalLimitPaise / 100));
  const [riskPct, setRiskPct] = useState(String(settings.riskPerTradePct));
  const [dailyLossPct, setDailyLossPct] = useState(String(settings.dailyLossLimitPct));
  const [maxTrades, setMaxTrades] = useState(String(settings.maxTradesPerDay));
  const [maxPositions, setMaxPositions] = useState(String(settings.maxConcurrentPositions));
  const [cooldownMin, setCooldownMin] = useState(String(settings.cooldownAfterLossMin));
  const [maxSpreadPct, setMaxSpreadPct] = useState(String(settings.maxSpreadPct));
  const [orderType, setOrderType] = useState<'MARKETABLE_LIMIT' | 'MARKET'>(settings.orderType);
  const [tickBuffer, setTickBuffer] = useState(String(settings.limitTickBuffer));
  const [watchlistText, setWatchlistText] = useState(settings.watchlist.join(', '));

  useEffect(() => {
    const dlg = dlgRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      setPaperCapitalRs(String(settings.paperCapitalPaise / 100));
      setLiveCapitalRs(String(settings.liveCapitalLimitPaise / 100));
      setRiskPct(String(settings.riskPerTradePct));
      setDailyLossPct(String(settings.dailyLossLimitPct));
      setMaxTrades(String(settings.maxTradesPerDay));
      setMaxPositions(String(settings.maxConcurrentPositions));
      setCooldownMin(String(settings.cooldownAfterLossMin));
      setMaxSpreadPct(String(settings.maxSpreadPct));
      setOrderType(settings.orderType);
      setTickBuffer(String(settings.limitTickBuffer));
      setWatchlistText(settings.watchlist.join(', '));
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open, settings]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const watchlist = watchlistText
        .split(/[,\n]+/)
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      await onSave({
        paperCapitalPaise: Math.max(100_000, Math.round(Number(paperCapitalRs) * 100)),
        liveCapitalLimitPaise: Math.max(100_000, Math.round(Number(liveCapitalRs) * 100)),
        riskPerTradePct: Math.max(0.1, Math.min(5, Number(riskPct))),
        dailyLossLimitPct: Math.max(0.5, Math.min(10, Number(dailyLossPct))),
        maxTradesPerDay: Math.max(1, Math.round(Number(maxTrades))),
        maxConcurrentPositions: Math.max(1, Math.round(Number(maxPositions))),
        cooldownAfterLossMin: Math.max(0, Math.round(Number(cooldownMin))),
        maxSpreadPct: Math.max(0.1, Math.min(10, Number(maxSpreadPct))),
        orderType,
        limitTickBuffer: Math.max(1, Math.min(10, Math.round(Number(tickBuffer)))),
        watchlist,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={dlgRef}
      className="tf-drawer"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        if (!saving) onClose();
      }}
      onClick={(e) => {
        if (saving) return;
        const dlg = dlgRef.current;
        if (!dlg) return;
        const r = dlg.getBoundingClientRect();
        if (e.clientX < r.left) onClose();
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 18px', borderBottom: '1px solid var(--border-hairline)' }}>
        <div>
          <h1 id={titleId} style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>{engineLabel} Settings</h1>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
            Hot-reloads strictly on this engine · zero effect on other tabs
          </div>
        </div>
        <button type="button" className="tf-btn" onClick={onClose} aria-label="Close settings">
          Close
        </button>
      </div>

      <form onSubmit={(e) => void handleSubmit(e)} style={{ flex: 1, overflowY: 'auto', padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <Field label="Paper Capital (₹)">
            <input className="tf-input tabular" type="number" value={paperCapitalRs} onChange={(e) => setPaperCapitalRs(e.target.value)} />
          </Field>
          <Field label="Live Capital Cap (₹)">
            <input className="tf-input tabular" type="number" value={liveCapitalRs} onChange={(e) => setLiveCapitalRs(e.target.value)} />
          </Field>
          <Field label="Risk / Trade (%)">
            <input className="tf-input tabular" type="number" step="0.1" value={riskPct} onChange={(e) => setRiskPct(e.target.value)} />
          </Field>
          <Field label="Daily Loss Limit (%)">
            <input className="tf-input tabular" type="number" step="0.1" value={dailyLossPct} onChange={(e) => setDailyLossPct(e.target.value)} />
          </Field>
          <Field label="Max Trades / Day">
            <input className="tf-input tabular" type="number" value={maxTrades} onChange={(e) => setMaxTrades(e.target.value)} />
          </Field>
          <Field label="Max Open Positions">
            <input className="tf-input tabular" type="number" value={maxPositions} onChange={(e) => setMaxPositions(e.target.value)} />
          </Field>
          <Field label="Cooldown (min)">
            <input className="tf-input tabular" type="number" value={cooldownMin} onChange={(e) => setCooldownMin(e.target.value)} />
          </Field>
          <Field label="Max Spread (%)">
            <input className="tf-input tabular" type="number" step="0.1" value={maxSpreadPct} onChange={(e) => setMaxSpreadPct(e.target.value)} />
          </Field>
          <Field label="Order Execution">
            <select className="tf-input" value={orderType} onChange={(e) => setOrderType(e.target.value as 'MARKETABLE_LIMIT' | 'MARKET')}>
              <option value="MARKETABLE_LIMIT">Marketable Limit</option>
              <option value="MARKET">Market (MPP)</option>
            </select>
          </Field>
          <Field label="Limit Tick Buffer">
            <input className="tf-input tabular" type="number" min={1} max={10} value={tickBuffer} onChange={(e) => setTickBuffer(e.target.value)} />
          </Field>
        </div>

        <Field label="Watchlist Symbols (comma-separated)">
          <textarea
            className="tf-input mono"
            rows={3}
            style={{ height: 'auto', padding: '8px 10px', resize: 'vertical' }}
            value={watchlistText}
            onChange={(e) => setWatchlistText(e.target.value)}
          />
        </Field>

        <div style={{ marginTop: 'auto', display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 12, borderTop: '1px solid var(--border-hairline)' }}>
          <button type="button" className="tf-btn" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="submit" className="tf-btn tf-btn-primary" disabled={saving}>
            {saving ? 'Applying...' : 'Save & Hot-Reload'}
          </button>
        </div>
      </form>
    </dialog>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{label}</span>
      {children}
    </label>
  );
}
