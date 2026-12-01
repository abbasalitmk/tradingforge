'use client';

import { fmtInr } from '../../lib/types';

export function KpiStrip({
  capitalRs,
  availableMarginRs,
  netPnlRs,
  realisedPnlRs,
  unrealisedPnlRs,
  chargesRs,
  dailyLossLimitPct,
}: {
  capitalRs: number;
  availableMarginRs: number;
  netPnlRs: number;
  realisedPnlRs: number;
  unrealisedPnlRs: number;
  chargesRs: number;
  dailyLossLimitPct: number;
}) {
  const maxLossRs = (capitalRs * dailyLossLimitPct) / 100;
  const usedLossRs = netPnlRs < 0 ? Math.abs(netPnlRs) : 0;
  const ddPct = maxLossRs > 0 ? Math.min(100, (usedLossRs / maxLossRs) * 100) : 0;
  const pnlColor = netPnlRs > 0 ? 'var(--signal-buy)' : netPnlRs < 0 ? 'var(--signal-sell)' : 'var(--text-primary)';
  const ddColor = ddPct >= 80 ? 'var(--signal-sell)' : ddPct >= 50 ? 'var(--mode-paper)' : 'var(--signal-buy)';

  return (
    <div className="tf-kpi-grid">
      <div className="tf-card" style={{ padding: '10px 12px' }}>
        <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>Margin / Capital</div>
        <div className="tabular" style={{ fontSize: 15, fontWeight: 600 }}>{fmtInr(availableMarginRs)}</div>
        <div className="tabular" style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
          Pool {fmtInr(capitalRs)}
        </div>
      </div>

      <div className="tf-card" style={{ padding: '10px 12px' }}>
        <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>Net PnL (Day)</div>
        <div className="tabular" style={{ fontSize: 15, fontWeight: 600, color: pnlColor }}>
          {fmtInr(netPnlRs, true)}
        </div>
        <div className="tabular" style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
          {capitalRs > 0 ? `${((netPnlRs / capitalRs) * 100).toFixed(2)}%` : '0.00%'} of pool
        </div>
      </div>

      <div className="tf-card" style={{ padding: '10px 12px' }}>
        <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>Realized / Unrealized</div>
        <div className="tabular" style={{ fontSize: 13.5, fontWeight: 600 }}>
          <span style={{ color: realisedPnlRs >= 0 ? 'var(--signal-buy)' : 'var(--signal-sell)' }}>
            {fmtInr(realisedPnlRs, true)}
          </span>
        </div>
        <div className="tabular" style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
          Open: {fmtInr(unrealisedPnlRs, true)}
        </div>
      </div>

      <div className="tf-card" style={{ padding: '10px 12px' }}>
        <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>Statutory Charges</div>
        <div className="tabular" style={{ fontSize: 15, fontWeight: 600 }}>{fmtInr(chargesRs)}</div>
        <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>Brok + STT/CTT + GST</div>
      </div>

      <div className="tf-card" style={{ padding: '10px 12px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-muted)', marginBottom: 6 }}>
          <span>Daily Drawdown</span>
          <span className="tabular" style={{ color: ddColor, fontWeight: 600 }}>{ddPct.toFixed(0)}%</span>
        </div>
        <div style={{ height: 6, borderRadius: 3, background: 'var(--bg-canvas)', overflow: 'hidden', border: '1px solid var(--border-hairline)' }}>
          <div style={{ width: `${ddPct}%`, height: '100%', background: ddColor, transition: 'width 0.2s ease' }} />
        </div>
        <div className="tabular" style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 4 }}>
          Cap -{dailyLossLimitPct.toFixed(1)}% ({fmtInr(maxLossRs)})
        </div>
      </div>
    </div>
  );
}
