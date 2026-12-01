'use client';

import { useEffect, useState } from 'react';
import {
  type ChartCandle,
  type EngineMode,
  type EngineSettingsView,
  type EngineSnapshotView,
  type LedgerPositionView,
  type WatchlistQuoteView,
  fmtInr,
  fmtTimeIst,
  proxyApi,
} from '../../lib/types';
import { ConfirmModal } from '../ui/ConfirmModal';
import { DataTable } from '../ui/DataTable';
import { EngineRunToggle } from '../ui/EngineRunToggle';
import { KpiStrip } from '../ui/KpiStrip';
import { ModeSwitch } from '../ui/ModeSwitch';
import { SettingsSlideOver } from '../ui/SettingsSlideOver';
import { StatusPill } from '../ui/StatusPill';
import { StrategyRow } from '../ui/StrategyRow';
import { CandlestickChart, type ChartTimeframe } from './CandlestickChart';

type ActivityTab = 'positions' | 'orders' | 'rejections' | 'trades';

const LABELS: Record<EngineSnapshotView['engine'], { name: string; exitLabel: string }> = {
  equity: { name: 'Intraday & Swing', exitLabel: 'Exit All Equity' },
  fno: { name: 'F&O', exitLabel: 'Exit All F&O' },
  commodities: { name: 'Commodities (MCX)', exitLabel: 'Exit All MCX' },
};

export function EngineWorkspace({
  snapshot,
  onRefresh,
}: {
  snapshot: EngineSnapshotView;
  onRefresh: () => Promise<void>;
}) {
  const meta = LABELS[snapshot.engine];
  const [selectedSymbol, setSelectedSymbol] = useState<string>(snapshot.watchlistQuotes[0]?.symbol ?? '');
  const [timeframe, setTimeframe] = useState<ChartTimeframe>('5m');
  const [candles, setCandles] = useState<ChartCandle[]>([]);
  const [chartLoading, setChartLoading] = useState(false);

  const [activityTab, setActivityTab] = useState<ActivityTab>('positions');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [exitAllOpen, setExitAllOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editingSlId, setEditingSlId] = useState<string | null>(null);
  const [slInput, setSlInput] = useState('');
  const [toast, setToast] = useState<string | null>(null);

  // Sync default selected symbol when watchlist loads or tab changes
  useEffect(() => {
    if (!selectedSymbol || !snapshot.watchlistQuotes.some((q) => q.symbol === selectedSymbol)) {
      const first = snapshot.watchlistQuotes[0]?.symbol ?? '';
      if (first) setSelectedSymbol(first);
    }
  }, [snapshot.engine, snapshot.watchlistQuotes, selectedSymbol]);

  // Fetch real candles for the selected symbol & timeframe
  useEffect(() => {
    if (!selectedSymbol) return;
    let alive = true;
    setChartLoading(true);
    void proxyApi<{ candles: ChartCandle[] }>(
      `/engines/${snapshot.engine}/candles?symbol=${encodeURIComponent(selectedSymbol)}&tf=${timeframe}`,
    ).then((r) => {
      if (!alive) return;
      if (r.ok) setCandles(r.data.candles ?? []);
      setChartLoading(false);
    });
    return () => { alive = false; };
  }, [snapshot.engine, selectedSymbol, timeframe]);

  const showNotice = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((prev) => (prev === msg ? null : prev)), 4000);
  };

  const handleToggleRun = async () => {
    setBusy(true);
    try {
      const action = snapshot.isRunning ? 'pause' : 'start';
      const r = await proxyApi(`/engines/${snapshot.engine}/${action}`, {});
      if (!r.ok) showNotice(r.error);
      await onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const handleModeSwitch = async (
    target: EngineMode,
    opts: { confirmLive: boolean; closePreviousOpen: boolean },
  ) => {
    const r = await proxyApi(`/engines/${snapshot.engine}/mode`, { mode: target, ...opts });
    if (!r.ok) showNotice(r.error);
    await onRefresh();
  };

  const handleSaveSettings = async (patch: Partial<EngineSettingsView>) => {
    const r = await proxyApi(`/engines/${snapshot.engine}/settings`, patch);
    if (!r.ok) showNotice(r.error);
    else showNotice(`${meta.name} settings hot-reloaded`);
    await onRefresh();
  };

  const handleToggleStrategy = async (strategyId: string, enabled: boolean) => {
    const nextStrategies = {
      ...snapshot.settings.strategies,
      [strategyId]: {
        ...(snapshot.settings.strategies[strategyId] ?? {}),
        enabled,
      },
    };
    await handleSaveSettings({ strategies: nextStrategies });
  };

  const handleExitAll = async () => {
    setBusy(true);
    try {
      const r = await proxyApi<{ closedCount: number }>(`/engines/${snapshot.engine}/exit-all`, {});
      if (!r.ok) showNotice(r.error);
      else showNotice(`Closed ${r.data.closedCount} position(s) in ${snapshot.activeLedger}`);
      setExitAllOpen(false);
      await onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const handleClosePosition = async (positionId: string) => {
    const r = await proxyApi(`/engines/${snapshot.engine}/positions/exit`, { positionId });
    if (!r.ok) showNotice(r.error);
    await onRefresh();
  };

  const handleSaveSl = async (positionId: string) => {
    const val = Number(slInput);
    if (!Number.isFinite(val) || val <= 0) return;
    const r = await proxyApi(`/engines/${snapshot.engine}/positions/modify-sl`, { positionId, stopLoss: val });
    if (!r.ok) showNotice(r.error);
    setEditingSlId(null);
    await onRefresh();
  };

  const exportTradesCsv = () => {
    const header = ['Time', 'Symbol', 'Strategy', 'Side', 'Product', 'Qty', 'Mult', 'Entry', 'Exit', 'Gross', 'Charges', 'NetPnL', 'Reason'];
    const lines = snapshot.recentTrades.map((t) => [
      new Date(t.closedAt).toISOString(),
      t.symbol,
      t.strategyId,
      t.side,
      t.product,
      t.quantity,
      t.qtyMultiplier,
      t.entryPrice,
      t.exitPrice,
      t.grossPnlRs,
      t.chargesRs,
      t.netPnlRs,
      t.exitReason,
    ].join(','));
    const blob = new Blob([[header.join(','), ...lines].join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tradeforger-${snapshot.activeLedger}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const isPaper = snapshot.mode === 'PAPER';
  const activePosForChart = snapshot.openPositions.find(
    (p) => p.symbol.toUpperCase() === selectedSymbol.toUpperCase(),
  );
  const mcxSession = snapshot.extra?.session;
  const mcxBanner = snapshot.extra?.apiDisabledBanner;
  const strategies = snapshot.extra?.strategies ?? [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column' }}>
      {/* Thin mode accent bar strictly on active tab */}
      <div
        style={{
          height: 2,
          width: '100%',
          background: isPaper ? 'var(--mode-paper)' : 'var(--mode-live)',
        }}
      />

      <div style={{ maxWidth: 1520, width: '100%', margin: '0 auto', padding: '12px 16px 24px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        {/* Tab 3 (Commodities) Inline Warning Banner on UDAPI1161 / UDAPI1250 ONLY */}
        {snapshot.engine === 'commodities' && mcxBanner && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              padding: '9px 12px',
              borderRadius: 6,
              border: '1px solid var(--mode-paper-border)',
              background: 'var(--mode-paper-bg)',
              color: 'var(--mode-paper)',
              fontSize: 12,
            }}
          >
            <div>
              <strong>{mcxBanner.code} · MCX Live API Restricted:</strong> {mcxBanner.message}
            </div>
            <StatusPill tone="paper">Live Data & Paper Unaffected</StatusPill>
          </div>
        )}

        {toast && (
          <div style={{ padding: '7px 12px', borderRadius: 5, border: '1px solid var(--border-strong)', background: 'var(--bg-elevated)', fontSize: 12 }}>
            {toast}
          </div>
        )}

        {/* ─────────── ZONE 1: Independent Control & KPI Row ─────────── */}
        <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <ModeSwitch
                engineLabel={meta.name}
                mode={snapshot.mode}
                openPositionsCount={snapshot.openPositions.length}
                onSwitch={handleModeSwitch}
              />
              <EngineRunToggle
                status={snapshot.status}
                pending={busy}
                onToggle={() => void handleToggleRun()}
              />
              <StatusPill tone="neutral">{snapshot.activeLedger}</StatusPill>
              {snapshot.otherModeOpenPositionsCount > 0 && (
                <StatusPill tone="info">
                  {snapshot.otherModeOpenPositionsCount} open in {isPaper ? 'LIVE' : 'PAPER'} ledger
                </StatusPill>
              )}

              {/* Tab 3 MCX Session Countdown Badge */}
              {snapshot.engine === 'commodities' && mcxSession && (
                <StatusPill tone={mcxSession.activeBlackout ? 'sell' : 'info'}>
                  {mcxSession.activeBlackout
                    ? `News Blackout: ${mcxSession.activeBlackout.name}`
                    : `${mcxSession.phase.replace('_', ' ')} · Auto Square-Off ${mcxSession.squareOffIst} (${mcxSession.minutesToSquareOff}m)`}
                </StatusPill>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                className="tf-btn tf-btn-danger"
                disabled={busy || snapshot.openPositions.length === 0}
                onClick={() => setExitAllOpen(true)}
              >
                {meta.exitLabel} ({snapshot.openPositions.length})
              </button>
              <button
                type="button"
                className="tf-btn"
                onClick={() => setSettingsOpen(true)}
              >
                Settings
              </button>
            </div>
          </div>

          <KpiStrip
            capitalRs={snapshot.capitalRs}
            availableMarginRs={snapshot.availableMarginRs}
            netPnlRs={snapshot.daily.netPnlRs}
            realisedPnlRs={snapshot.daily.realisedPnlRs}
            unrealisedPnlRs={snapshot.daily.unrealisedPnlRs}
            chargesRs={snapshot.daily.chargesRs}
            dailyLossLimitPct={snapshot.settings.dailyLossLimitPct}
          />
        </section>

        {/* ─────────── ZONE 2: Focused 2-Column Workspace (65% / 35%) ─────────── */}
        <section className="tf-workspace-grid">
          {/* Left 65%: Candlestick Chart + Compact Strategy Toggle List */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
            <CandlestickChart
              symbol={selectedSymbol}
              candles={candles}
              timeframe={timeframe}
              onTimeframeChange={setTimeframe}
              activePosition={activePosForChart}
              loading={chartLoading}
            />

            <div className="tf-card" style={{ overflow: 'hidden' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 12px', borderBottom: '1px solid var(--border-hairline)' }}>
                <span style={{ fontWeight: 600, fontSize: 12 }}>Strategies ({strategies.filter((s) => s.enabled).length}/{strategies.length} Active)</span>
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Closed-candle evaluation · Independent toggles</span>
              </div>
              <div style={{ maxHeight: 240, overflowY: 'auto' }}>
                {strategies.map((s) => (
                  <StrategyRow key={s.id} strategy={s} onToggle={(id, next) => void handleToggleStrategy(id, next)} />
                ))}
              </div>
            </div>
          </div>

          {/* Right 35%: Compact Segment Watchlist */}
          <div className="tf-card" style={{ overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 12px', borderBottom: '1px solid var(--border-hairline)' }}>
              <span style={{ fontWeight: 600, fontSize: 12 }}>Watchlist ({snapshot.watchlistQuotes.length})</span>
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Click row to chart</span>
            </div>
            <div style={{ flex: 1, overflowY: 'auto' }}>
              <DataTable<WatchlistQuoteView>
                rows={snapshot.watchlistQuotes}
                rowKey={(q) => q.symbol}
                selectedKey={selectedSymbol}
                onRowClick={(q) => setSelectedSymbol(q.symbol)}
                emptyTitle="No symbols in watchlist"
                emptySubtitle="Open Settings to add instruments."
                columns={[
                  {
                    key: 'sym',
                    header: 'Instrument',
                    render: (q) => (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <span style={{ fontWeight: 600 }}>{q.symbol}</span>
                        <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>{q.badge}</span>
                      </div>
                    ),
                  },
                  {
                    key: 'ltp',
                    header: 'LTP',
                    align: 'right',
                    render: (q) => (q.ltp > 0 ? q.ltp.toFixed(2) : '—'),
                  },
                  {
                    key: 'chg',
                    header: '% Chg',
                    align: 'right',
                    render: (q) => (
                      <span style={{ color: q.changePct > 0 ? 'var(--signal-buy)' : q.changePct < 0 ? 'var(--signal-sell)' : 'var(--text-secondary)' }}>
                        {q.ltp > 0 ? `${q.changePct >= 0 ? '+' : ''}${q.changePct.toFixed(2)}%` : '—'}
                      </span>
                    ),
                  },
                  {
                    key: 'spr',
                    header: 'Spread',
                    align: 'right',
                    render: (q) => (q.spreadPct !== null ? `${q.spreadPct.toFixed(2)}%` : '—'),
                  },
                ]}
              />
            </div>
          </div>
        </section>

        {/* ─────────── ZONE 3: Bottom Tabbed Activity Panel ─────────── */}
        <section className="tf-card" style={{ overflow: 'hidden' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '6px 12px',
              borderBottom: '1px solid var(--border-hairline)',
              flexWrap: 'wrap',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', gap: 4 }}>
              {([
                ['positions', `Positions (${snapshot.openPositions.length})`],
                ['orders', `Orders (${snapshot.recentOrders.length})`],
                ['rejections', `Risk Rejections (${snapshot.recentRejections.length})`],
                ['trades', `Trade Log (${snapshot.recentTrades.length})`],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setActivityTab(key)}
                  style={{
                    height: 28,
                    padding: '0 10px',
                    borderRadius: 4,
                    fontSize: 12,
                    fontWeight: activityTab === key ? 600 : 400,
                    border: `1px solid ${activityTab === key ? 'var(--border-strong)' : 'transparent'}`,
                    background: activityTab === key ? 'var(--bg-elevated)' : 'transparent',
                    color: activityTab === key ? 'var(--text-primary)' : 'var(--text-secondary)',
                  }}
                >
                  {label}
                </button>
              ))}
            </div>

            {activityTab === 'trades' && snapshot.recentTrades.length > 0 && (
              <button type="button" className="tf-btn" style={{ height: 26, fontSize: 11 }} onClick={exportTradesCsv}>
                Export CSV
              </button>
            )}
          </div>

          {activityTab === 'positions' && (
            <DataTable<LedgerPositionView>
              rows={snapshot.openPositions}
              rowKey={(p) => p.id}
              emptyTitle={`No open positions in ${snapshot.activeLedger}`}
              emptySubtitle="Active trades for this engine and mode appear here with inline SL & close controls."
              columns={[
                { key: 'sym', header: 'Symbol', render: (p) => <strong style={{ cursor: 'pointer' }} onClick={() => setSelectedSymbol(p.symbol)}>{p.symbol}</strong> },
                { key: 'strat', header: 'Strategy', render: (p) => <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{p.strategyId}</span> },
                { key: 'side', header: 'Side', render: (p) => <StatusPill tone={p.side === 'BUY' ? 'buy' : 'sell'}>{p.side} · {p.product}</StatusPill> },
                { key: 'qty', header: 'Qty / Mult', align: 'right', render: (p) => `${p.quantity}${p.qtyMultiplier > 1 ? ` × ${p.qtyMultiplier}` : ''}` },
                { key: 'entry', header: 'Entry', align: 'right', render: (p) => p.entryPrice.toFixed(2) },
                { key: 'ltp', header: 'LTP', align: 'right', render: (p) => p.currentPrice.toFixed(2) },
                {
                  key: 'sl',
                  header: 'Stop Loss',
                  align: 'right',
                  render: (p) => editingSlId === p.id ? (
                    <div style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                      <input
                        className="tf-input tabular"
                        style={{ width: 78, height: 24, padding: '0 6px', fontSize: 11.5 }}
                        type="number"
                        step="0.05"
                        value={slInput}
                        onChange={(e) => setSlInput(e.target.value)}
                      />
                      <button type="button" className="tf-btn tf-btn-primary" style={{ height: 24, padding: '0 6px', fontSize: 11 }} onClick={() => void handleSaveSl(p.id)}>
                        OK
                      </button>
                      <button type="button" className="tf-btn" style={{ height: 24, padding: '0 6px', fontSize: 11 }} onClick={() => setEditingSlId(null)}>
                        ×
                      </button>
                    </div>
                  ) : (
                    <span style={{ color: 'var(--signal-sell)' }}>{p.stopLoss.toFixed(2)}</span>
                  ),
                },
                { key: 'tp', header: 'Target', align: 'right', render: (p) => <span style={{ color: 'var(--signal-buy)' }}>{p.target.toFixed(2)}</span> },
                {
                  key: 'pnl',
                  header: 'Unrealized',
                  align: 'right',
                  render: (p) => (
                    <strong style={{ color: p.unrealisedPnlRs >= 0 ? 'var(--signal-buy)' : 'var(--signal-sell)' }}>
                      {fmtInr(p.unrealisedPnlRs, true)}
                    </strong>
                  ),
                },
                {
                  key: 'act',
                  header: 'Actions',
                  align: 'right',
                  render: (p) => (
                    <div style={{ display: 'inline-flex', gap: 6 }}>
                      <button
                        type="button"
                        className="tf-btn"
                        style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                        onClick={() => {
                          setEditingSlId(p.id);
                          setSlInput(String(p.stopLoss));
                        }}
                      >
                        Modify SL
                      </button>
                      <button
                        type="button"
                        className="tf-btn tf-btn-danger"
                        style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                        onClick={() => void handleClosePosition(p.id)}
                      >
                        Close
                      </button>
                    </div>
                  ),
                },
              ]}
            />
          )}

          {activityTab === 'orders' && (
            <DataTable
              rows={snapshot.recentOrders}
              rowKey={(o) => o.id}
              emptyTitle="No orders recorded yet"
              columns={[
                { key: 't', header: 'Time (IST)', render: (o) => <span className="mono">{fmtTimeIst(o.createdAt)}</span> },
                { key: 'sym', header: 'Symbol', render: (o) => <strong>{o.symbol}</strong> },
                { key: 'side', header: 'Side', render: (o) => <StatusPill tone={o.side === 'BUY' ? 'buy' : 'sell'}>{o.side}</StatusPill> },
                { key: 'type', header: 'Type', render: (o) => `${o.orderType} (${o.product})` },
                { key: 'qty', header: 'Qty', align: 'right', render: (o) => `${o.quantity}${o.qtyMultiplier > 1 ? ` × ${o.qtyMultiplier}` : ''}` },
                { key: 'px', header: 'Price / Fill', align: 'right', render: (o) => `${o.priceRs.toFixed(2)} / ${(o.fillPriceRs ?? o.priceRs).toFixed(2)}` },
                { key: 'st', header: 'Status', render: (o) => <StatusPill tone={o.status === 'FILLED' ? 'buy' : o.status === 'REJECTED' ? 'sell' : 'neutral'}>{o.status}</StatusPill> },
                { key: 'tag', header: 'Tag / Detail', render: (o) => <span style={{ color: 'var(--text-secondary)', fontSize: 11.5 }}>{o.detail ?? o.tag ?? '—'}</span> },
              ]}
            />
          )}

          {activityTab === 'rejections' && (
            <DataTable
              rows={snapshot.recentRejections}
              rowKey={(r) => r.id}
              emptyTitle="Zero risk rejections"
              emptySubtitle="Blocked signals (e.g. RISK_EXCEEDS_1_LOT, CORR_BUCKET_CAP, SPREAD_WIDE, EIA_BLACKOUT) appear here."
              columns={[
                { key: 't', header: 'Time (IST)', render: (r) => <span className="mono">{fmtTimeIst(r.createdAt)}</span> },
                { key: 'sym', header: 'Symbol', render: (r) => <strong>{r.symbol}</strong> },
                { key: 'strat', header: 'Strategy', render: (r) => <span className="mono" style={{ fontSize: 11 }}>{r.strategyId ?? '—'}</span> },
                { key: 'code', header: 'Reason Chip', render: (r) => <StatusPill tone="paper">{r.reasonCode}</StatusPill> },
                { key: 'det', header: 'Detail', render: (r) => <span style={{ color: 'var(--text-secondary)' }}>{r.detail}</span> },
              ]}
            />
          )}

          {activityTab === 'trades' && (
            <DataTable
              rows={snapshot.recentTrades}
              rowKey={(t) => t.id}
              emptyTitle="No closed trades in this ledger"
              columns={[
                { key: 't', header: 'Closed (IST)', render: (t) => <span className="mono">{fmtTimeIst(t.closedAt)}</span> },
                { key: 'sym', header: 'Symbol', render: (t) => <strong>{t.symbol}</strong> },
                { key: 'strat', header: 'Strategy', render: (t) => <span className="mono" style={{ fontSize: 11 }}>{t.strategyId}</span> },
                { key: 'side', header: 'Side', render: (t) => <StatusPill tone={t.side === 'BUY' ? 'buy' : 'sell'}>{t.side}</StatusPill> },
                { key: 'qty', header: 'Qty', align: 'right', render: (t) => `${t.quantity}${t.qtyMultiplier > 1 ? ` × ${t.qtyMultiplier}` : ''}` },
                { key: 'entry', header: 'Entry', align: 'right', render: (t) => t.entryPrice.toFixed(2) },
                { key: 'exit', header: 'Exit', align: 'right', render: (t) => t.exitPrice.toFixed(2) },
                { key: 'chg', header: 'Charges', align: 'right', render: (t) => fmtInr(t.chargesRs) },
                {
                  key: 'net',
                  header: 'Net PnL',
                  align: 'right',
                  render: (t) => (
                    <strong style={{ color: t.netPnlRs >= 0 ? 'var(--signal-buy)' : 'var(--signal-sell)' }}>
                      {fmtInr(t.netPnlRs, true)}
                    </strong>
                  ),
                },
                { key: 'rsn', header: 'Exit Reason', render: (t) => <StatusPill tone="neutral">{t.exitReason}</StatusPill> },
              ]}
            />
          )}
        </section>
      </div>

      <SettingsSlideOver
        open={settingsOpen}
        engineLabel={meta.name}
        settings={snapshot.settings}
        onSave={handleSaveSettings}
        onClose={() => setSettingsOpen(false)}
      />

      <ConfirmModal
        open={exitAllOpen}
        title={`${meta.exitLabel} (${snapshot.mode})?`}
        description={`Closes all ${snapshot.openPositions.length} open position(s) strictly in ledger "${snapshot.activeLedger}". Positions in other engines and the opposite mode ledger are NOT touched.`}
        confirmLabel={meta.exitLabel}
        tone="danger"
        pending={busy}
        onClose={() => setExitAllOpen(false)}
        onConfirm={() => void handleExitAll()}
      />
    </div>
  );
}
