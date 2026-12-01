'use client';

import { useEffect, useRef, useState } from 'react';
import type { ChartCandle, LedgerPositionView } from '../../lib/types';

export type ChartTimeframe = '1m' | '5m' | '15m' | '1h' | '1d';
const TIMEFRAMES: readonly ChartTimeframe[] = ['1m', '5m', '15m', '1h', '1d'];

/**
 * Institutional HiDPI Canvas Candlestick Chart.
 * Renders real OHLC bars, volume histogram, crosshair OHLC readout, and
 * active Entry / Stop-Loss / Target horizontal reference lines.
 */
export function CandlestickChart({
  symbol,
  candles,
  timeframe,
  onTimeframeChange,
  activePosition,
  loading = false,
}: {
  symbol: string;
  candles: readonly ChartCandle[];
  timeframe: ChartTimeframe;
  onTimeframeChange: (tf: ChartTimeframe) => void;
  activePosition?: LedgerPositionView | undefined;
  loading?: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const visible = candles.slice(-90);
  const inspected = hoverIdx !== null ? visible[hoverIdx] : visible[visible.length - 1];

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(300, Math.floor(rect.width));
    const h = Math.max(220, Math.floor(rect.height));
    canvas.width = w * dpr;
    canvas.height = h * dpr;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    // Canvas background
    ctx.fillStyle = '#0B0F14';
    ctx.fillRect(0, 0, w, h);

    const padRight = 64;
    const padTop = 14;
    const padBottom = 24;
    const plotW = w - padRight;
    const plotH = h - padTop - padBottom;
    const volH = Math.floor(plotH * 0.18);
    const priceH = plotH - volH - 8;

    if (visible.length === 0) {
      ctx.fillStyle = '#6B7280';
      ctx.font = '12px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(loading ? 'Loading candles...' : 'Waiting for live ticks / candles', plotW / 2, h / 2);
      return;
    }

    let minP = Infinity;
    let maxP = -Infinity;
    let maxVol = 1;
    for (const c of visible) {
      if (c.low < minP) minP = c.low;
      if (c.high > maxP) maxP = c.high;
      if (c.volume > maxVol) maxVol = c.volume;
    }
    if (activePosition) {
      minP = Math.min(minP, activePosition.stopLoss, activePosition.entryPrice, activePosition.target);
      maxP = Math.max(maxP, activePosition.stopLoss, activePosition.entryPrice, activePosition.target);
    }
    const span = Math.max(maxP - minP, minP * 0.002, 0.5);
    minP -= span * 0.08;
    maxP += span * 0.08;

    const yOf = (price: number) => padTop + ((maxP - price) / (maxP - minP)) * priceH;

    // Horizontal hairline gridlines & right price axis
    ctx.strokeStyle = '#1F2937';
    ctx.lineWidth = 1;
    ctx.fillStyle = '#6B7280';
    ctx.font = '10.5px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'left';
    for (let i = 0; i <= 4; i++) {
      const p = minP + ((maxP - minP) * i) / 4;
      const y = Math.round(yOf(p)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(plotW, y);
      ctx.stroke();
      ctx.fillText(p.toFixed(2), plotW + 6, y + 3);
    }

    // Candlesticks + volume bars
    const step = plotW / Math.max(visible.length, 20);
    const bodyW = Math.max(2, Math.floor(step * 0.65));

    visible.forEach((c, idx) => {
      const cx = Math.floor(idx * step + step * 0.5) + 0.5;
      const bull = c.close >= c.open;
      const color = bull ? '#10B981' : '#EF4444';

      // Volume bar
      const vh = Math.max(1, (c.volume / maxVol) * volH);
      ctx.fillStyle = bull ? 'rgba(16,185,129,0.22)' : 'rgba(239,68,68,0.22)';
      ctx.fillRect(cx - bodyW / 2, padTop + plotH - vh, bodyW, vh);

      // Wick
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, yOf(c.high));
      ctx.lineTo(cx, yOf(c.low));
      ctx.stroke();

      // Body
      const topY = yOf(Math.max(c.open, c.close));
      const botY = yOf(Math.min(c.open, c.close));
      ctx.fillStyle = color;
      ctx.fillRect(cx - bodyW / 2, topY, bodyW, Math.max(1.5, botY - topY));
    });

    // Active position Entry / SL / Target lines
    const drawLevel = (price: number, label: string, color: string) => {
      const y = Math.round(yOf(price)) + 0.5;
      if (y < padTop || y > padTop + priceH) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(plotW, y);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = color;
      ctx.fillRect(plotW + 2, y - 8, padRight - 4, 15);
      ctx.fillStyle = '#0B0F14';
      ctx.font = 'bold 10px ui-monospace, Menlo, monospace';
      ctx.fillText(`${label}`, plotW + 5, y + 3);
    };

    if (activePosition) {
      drawLevel(activePosition.entryPrice, 'ENTRY', '#60A5FA');
      drawLevel(activePosition.stopLoss, 'SL', '#EF4444');
      drawLevel(activePosition.target, 'TP', '#10B981');
    }

    // Crosshair vertical guide
    if (hoverIdx !== null && hoverIdx >= 0 && hoverIdx < visible.length) {
      const cx = Math.floor(hoverIdx * step + step * 0.5) + 0.5;
      ctx.save();
      ctx.strokeStyle = '#374151';
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.moveTo(cx, padTop);
      ctx.lineTo(cx, padTop + plotH);
      ctx.stroke();
      ctx.restore();
    }

    // Bottom timestamps
    ctx.fillStyle = '#6B7280';
    ctx.font = '10px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'center';
    const labelEvery = Math.max(1, Math.floor(visible.length / 5));
    for (let i = 0; i < visible.length; i += labelEvery) {
      const c = visible[i]!;
      const cx = Math.floor(i * step + step * 0.5);
      const t = new Date(c.ts).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
      ctx.fillText(t, cx, h - 7);
    }
  }, [visible, activePosition, hoverIdx, loading]);

  return (
    <div className="tf-card" style={{ overflow: 'hidden' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          padding: '8px 12px',
          borderBottom: '1px solid var(--border-hairline)',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <strong style={{ fontSize: 13 }}>{symbol || 'Select Symbol'}</strong>
          {inspected && (
            <div className="mono" style={{ display: 'flex', gap: 10, fontSize: 11, color: 'var(--text-secondary)' }}>
              <span>O <strong style={{ color: 'var(--text-primary)' }}>{inspected.open.toFixed(2)}</strong></span>
              <span>H <strong style={{ color: 'var(--signal-buy)' }}>{inspected.high.toFixed(2)}</strong></span>
              <span>L <strong style={{ color: 'var(--signal-sell)' }}>{inspected.low.toFixed(2)}</strong></span>
              <span>C <strong style={{ color: 'var(--text-primary)' }}>{inspected.close.toFixed(2)}</strong></span>
              <span>V <strong>{inspected.volume.toLocaleString('en-IN')}</strong></span>
            </div>
          )}
        </div>

        <div style={{ display: 'flex', gap: 3 }}>
          {TIMEFRAMES.map((tf) => (
            <button
              key={tf}
              type="button"
              onClick={() => onTimeframeChange(tf)}
              style={{
                height: 24,
                padding: '0 8px',
                borderRadius: 4,
                fontSize: 11,
                fontWeight: timeframe === tf ? 600 : 400,
                border: `1px solid ${timeframe === tf ? 'var(--border-strong)' : 'transparent'}`,
                background: timeframe === tf ? 'var(--bg-elevated)' : 'transparent',
                color: timeframe === tf ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
            >
              {tf.toUpperCase()}
            </button>
          ))}
        </div>
      </div>

      <div style={{ position: 'relative', height: 270, width: '100%' }}>
        <canvas
          ref={canvasRef}
          style={{ width: '100%', height: '100%', display: 'block' }}
          onMouseMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const plotW = Math.max(1, rect.width - 64);
            const x = e.clientX - rect.left;
            if (x < 0 || x > plotW || visible.length === 0) {
              setHoverIdx(null);
              return;
            }
            const step = plotW / Math.max(visible.length, 20);
            const idx = Math.min(visible.length - 1, Math.max(0, Math.floor(x / step)));
            setHoverIdx(idx);
          }}
          onMouseLeave={() => setHoverIdx(null)}
        />
      </div>
    </div>
  );
}
