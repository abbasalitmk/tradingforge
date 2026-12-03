import { istDateKey, istMinutes, SESSION, type Candle, type Side, type Signal, type TradingStyle } from '@tradeforger/core';
import { atr, closes, ema, latest, relativeVolume, rsi } from '@tradeforger/indicators';
import {
  type StrategyProfile, type StrategyContext, type Confluence, scoreConfluence,
} from '../profile.ts';
import { type StrategyDefinition, tagged, clampParams } from '../definition.ts';
import { intradayFrame, sessionVwap, structuralStop, riskGeometry, buildSignal, closeLocation, fmt } from './common.ts';

const SHORT = [3, 5, 8, 10, 12, 15];
const LONG = [30, 35, 40, 45, 50, 60];

export interface GmmaParams {
  readonly atrPeriod: number;
  /** The ribbons must have been cleanly separated for at least this many bars before the pullback. */
  readonly minSeparatedBars: number;
  /** The pullback to the investor ribbon must have happened within this many bars before the trigger. */
  readonly pullbackBars: number;
  /** "Pullback": the trader ribbon came within this many ATR of the investor ribbon (without crossing it). */
  readonly touchAtr: number;
  /** Bars back to measure long-ribbon slope. */
  readonly slopeBars: number;
  readonly stopBufferAtr: number;
  readonly minStopAtr: number;
  readonly maxStopAtr: number;
  readonly targetRR: number;
  readonly minRelativeVolume: number;
  readonly minConfidence: number;
}

export const DEFAULT_GMMA: GmmaParams = {
  atrPeriod: 14,
  minSeparatedBars: 3,
  pullbackBars: 6,
  touchAtr: 0.5,
  slopeBars: 5,
  stopBufferAtr: 0.25,
  minStopAtr: 0.75,
  maxStopAtr: 2.5,
  targetRR: 2,
  minRelativeVolume: 1.5,
  minConfidence: 60,
};

/** Aggregate 5-min bars into 15-min bars anchored to the 09:15 open. */
export function resample15(candles: readonly Candle[]): Candle[] {
  const out: Candle[] = [];
  let cur: Candle | null = null;
  let curKey = '';
  for (const c of candles) {
    const d = new Date(c.ts);
    const mins = istMinutes(d);
    if (mins < SESSION.OPEN) continue;
    const slot = Math.floor((mins - SESSION.OPEN) / 15);
    const key = `${istDateKey(d)}:${slot}`;
    if (key !== curKey || cur === null) {
      if (cur) out.push(cur);
      cur = { ...c };
      curKey = key;
    } else {
      cur = {
        ts: cur.ts, open: cur.open, close: c.close, volume: cur.volume + c.volume,
        high: Math.max(cur.high, c.high), low: Math.min(cur.low, c.low),
      };
    }
  }
  if (cur) out.push(cur);
  return out;
}

const computeRibbonSeries = (c: readonly number[]): { short: ReadonlyArray<ReadonlyArray<number | null>>; long: ReadonlyArray<ReadonlyArray<number | null>> } => ({
  short: SHORT.map((p) => ema(c, p)),
  long: LONG.map((p) => ema(c, p)),
});

const ribbonAt = (
  series: ReturnType<typeof computeRibbonSeries>, at: number,
): { short: number[]; long: number[] } | null => {
  const short: number[] = [];
  for (const s of series.short) {
    const v = s[at];
    if (v == null) return null;
    short.push(v);
  }
  const long: number[] = [];
  for (const s of series.long) {
    const v = s[at];
    if (v == null) return null;
    long.push(v);
  }
  return { short, long };
};

/** Signed gap between the ribbons: > 0 short fully above long, < 0 fully below, 0 tangled. */
function separation(r: { short: number[]; long: number[] }): number {
  const up = Math.min(...r.short) - Math.max(...r.long);
  if (up > 0) return up;
  const down = Math.max(...r.short) - Math.min(...r.long);
  return down < 0 ? down : 0;
}

/**
 * Guppy Multiple Moving Average (GMMA) trend entry — the pullback, not the split.
 *
 * Six fast EMAs are the traders, six slow EMAs the investors. A trend worth
 * trading has the two groups cleanly SEPARATED (no overlap) with the investor
 * ribbon sloping the same way. The bar on which they first separate is late —
 * the move that separated them is already paid for — so the entry waits for
 * the traders to pull back to the investors: the trader ribbon comes within
 * `touchAtr` of the investor ribbon WITHOUT crossing it (the investors hold),
 * and the trigger is the first bar after that pullback to close beyond the
 * previous bar's high (low).
 *
 * The 15-minute ribbon must agree, the multi-timeframe confirmation the GUPPY
 * screener in the reference Zerodha bots used (5/15-minute consensus).
 * The stop sits beyond the pullback extreme or the near edge of the investor
 * ribbon, whichever is further; if that is beyond `maxStopAtr` the trade is
 * skipped rather than given a stop inside the structure.
 */
export class GmmaProfile implements StrategyProfile {
  readonly style: TradingStyle = 'INTRADAY';
  readonly name = 'GMMA Ribbon Trend (Guppy)';
  readonly warmupBars: number;
  private readonly p: GmmaParams;

  constructor(params: GmmaParams = DEFAULT_GMMA) {
    this.p = params;
    this.warmupBars = 60 + params.slopeBars + params.pullbackBars + params.minSeparatedBars + 5;
  }

  evaluate(ctx: StrategyContext): Signal | null {
    const frame = intradayFrame(ctx, this.warmupBars);
    if (!frame) return null;
    const { candles, session, last } = frame;
    const p = this.p;
    const c = closes(candles);
    const n = c.length;
    if (n < 2) return null;

    const series = computeRibbonSeries(c);
    const now = ribbonAt(series, n - 1);
    const then = ribbonAt(series, n - 1 - p.slopeBars);
    if (!now || !then) return null;
    const sepNow = separation(now);
    if (sepNow === 0) return null;
    const side: Side = sepNow > 0 ? 'BUY' : 'SELL';
    const long = side === 'BUY';
    const dir = long ? 1 : -1;

    const atrNow = latest(atr(candles, p.atrPeriod));
    if (atrNow === null || atrNow <= 0) return null;

    // Trigger: the bar closed beyond the previous bar's high (low).
    const prevBar = candles[n - 2]!;
    const triggerPrice = long ? prevBar.high : prevBar.low;
    if ((last.close - triggerPrice) * dir <= 0) return null;

    // Pullback: the most recent bar (before the trigger, within pullbackBars)
    // where the trader ribbon came within touchAtr of the investor ribbon.
    const sepAt = (i: number): number | null => {
      const r = ribbonAt(series, i);
      return r ? separation(r) * dir : null;
    };
    let touchIdx = -1;
    for (let i = n - 2; i >= n - 1 - p.pullbackBars && i > 0; i--) {
      const g = sepAt(i);
      if (g === null || g <= 0) return null; // crossed or tangled: not a pullback, a reversal
      if (g <= p.touchAtr * atrNow) { touchIdx = i; break; }
    }
    if (touchIdx < 0) return null;
    // First trigger after that pullback only.
    for (let i = touchIdx + 1; i < n - 1; i++) {
      const b = candles[i]!, a = candles[i - 1]!;
      if ((b.close - (long ? a.high : a.low)) * dir > 0) return null;
    }
    // Before the pullback the ribbons were cleanly separated for minSeparatedBars
    // and the gap had opened beyond the pullback zone (a real trend leg, not the
    // fresh split itself).
    let widest = 0;
    for (let k = 0; k < p.minSeparatedBars; k++) {
      const g = sepAt(touchIdx - k);
      if (g === null || g <= 0) return null;
      widest = Math.max(widest, g);
    }
    for (let i = touchIdx - p.minSeparatedBars; i >= Math.max(1, touchIdx - 4 * p.pullbackBars - p.minSeparatedBars); i--) {
      const g = sepAt(i);
      if (g === null || g <= 0) break;
      widest = Math.max(widest, g);
    }
    if (widest <= p.touchAtr * atrNow) return null;
    const sepTouch = sepAt(touchIdx)!;

    const longNow = now.long.reduce((a, b) => a + b, 0) / LONG.length;
    const longThen = then.long.reduce((a, b) => a + b, 0) / LONG.length;

    // Completed 15-min bars only (as completeBars15, which imports this file):
    // a 15-min bar is done once its third 5-min bar (open at :10 past the slot) is in.
    const tf15 = resample15(candles);
    if ((istMinutes(new Date(last.ts)) - (9 * 60 + 15)) % 15 !== 10) tf15.pop();
    const c15 = closes(tf15);
    const e15f = latest(ema(c15, 5));
    const e15s = latest(ema(c15, 20));
    const rvol = latest(relativeVolume(candles, 20));
    const rsiNow = latest(rsi(c, 14));
    const price = last.close;
    const vw = sessionVwap(session);
    const vwNow = vw[vw.length - 1]!;
    const longSlopeOk = (longNow - longThen) * dir > 0;
    const mtf15Ok = e15f !== null && e15s !== null && (e15f - e15s) * dir > 0;
    const vwapOk = (price - vwNow) * dir > 0;

    // Hard gates: RVOL, RSI room, VWAP side, investor slope, and 15m agreement.
    if (!vwapOk || !longSlopeOk || !mtf15Ok) return null;
    if (p.minRelativeVolume > 0 && (rvol === null || rvol < p.minRelativeVolume)) return null;
    if (rsiNow === null || (long ? rsiNow >= 72 : rsiNow <= 28)) return null;

    const checks: Confluence[] = [
      { name: 'resuming', passed: sepNow * dir > sepTouch, weight: 3, detail: `Ribbon gap reopening after the pullback (${fmt(sepTouch / atrNow, 2)} → ${fmt(Math.abs(sepNow) / atrNow, 2)} ATR)` },
      {
        name: 'priceSide', weight: 2,
        passed: long ? price >= Math.max(...now.short) : price <= Math.min(...now.short),
        detail: `Price ${long ? 'above' : 'below'} the trader ribbon`,
      },
      { name: 'volumeSurge', passed: (rvol ?? 0) >= Math.max(p.minRelativeVolume * 1.15, 1.5), weight: 2, detail: `RVOL ${fmt(rvol)}x` },
      { name: 'rsiRoom', passed: long ? rsiNow >= 50 && rsiNow < 68 : rsiNow <= 50 && rsiNow > 32, weight: 2, detail: `RSI ${fmt(rsiNow, 1)}` },
      { name: 'closeStrong', passed: closeLocation(last, side) >= 0.6, weight: 2, detail: 'Trigger bar closed near its extreme' },
    ];
    const confidence = scoreConfluence(checks);
    if (confidence < p.minConfidence) return null;

    // Beyond the pullback extreme or the near edge of the investor ribbon, whichever is further.
    const pull = candles.slice(touchIdx, n);
    const pullExtreme = long ? Math.min(...pull.map((b) => b.low)) : Math.max(...pull.map((b) => b.high));
    const ribbonEdge = long ? Math.max(...now.long) : Math.min(...now.long);
    const anchor = long ? Math.min(pullExtreme, ribbonEdge) : Math.max(pullExtreme, ribbonEdge);
    const stopDistance = structuralStop((price - anchor) * dir + p.stopBufferAtr * atrNow, atrNow, p.minStopAtr, p.maxStopAtr);
    if (stopDistance === null) return null;
    const geometry = riskGeometry(side, price, stopDistance, stopDistance * p.targetRR);
    if (!geometry) return null;

    return buildSignal({
      ctx, style: this.style, side, geometry, atr: atrNow, confidence, checks,
      indicators: {
        atr: atrNow, separation: sepNow, longRibbon: longNow, ema15Fast: e15f ?? 0, ema15Slow: e15s ?? 0,
        rvol: rvol ?? 0, rsi: rsiNow, vwap: vwNow, triggerPrice, pullbackExtreme: pullExtreme, stopAnchor: anchor, barsSincePullback: n - 1 - touchIdx,
      },
    });
  }
}

export const GMMA_TREND: StrategyDefinition = {
  id: 'GMMA_TREND',
  name: 'GMMA Ribbon Trend (Guppy)',
  style: 'INTRADAY',
  timeframe: '5m',
  description: 'Guppy short (3–15) and long (30–60) EMA ribbons separated for 3+ bars, long ribbon sloping, 15-min trend agreeing; enter when the trader ribbon pulls back to within 0.5 ATR of the investor ribbon without crossing and a bar closes beyond the prior bar. Stop beyond the pullback / investor ribbon (skip if > 2.5 ATR).',
  defaults: DEFAULT_GMMA as unknown as StrategyDefinition['defaults'],
  bounds: {
    minSeparatedBars: { min: 2, max: 10, step: 1 },
    pullbackBars: { min: 2, max: 12, step: 1 },
    touchAtr: { min: 0.25, max: 1.0, step: 0.05 },
    slopeBars: { min: 3, max: 10, step: 1 },
    stopBufferAtr: { min: 0, max: 1, step: 0.05 },
    minStopAtr: { min: 0.25, max: 1.5, step: 0.25 },
    maxStopAtr: { min: 1.5, max: 4, step: 0.25 },
    targetRR: { min: 1.2, max: 4, step: 0.25 },
    minRelativeVolume: { min: 0.8, max: 3, step: 0.1 },
    minConfidence: { min: 40, max: 90, step: 5 },
  },
  create(params) {
    return tagged('GMMA_TREND', new GmmaProfile(clampParams(GMMA_TREND, params) as unknown as GmmaParams));
  },
};
