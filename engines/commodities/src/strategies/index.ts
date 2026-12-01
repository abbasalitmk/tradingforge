import {
  type Candle,
  type Side,
  type Product,
  HHMM,
  istMinutes,
  isUsDst,
} from '@tradeforger/core';
import {
  adx,
  atr,
  avgVolume,
  bollinger,
  donchian,
  ema,
  keltner,
  openingRange,
  rsi,
  supertrend,
  vwap,
} from '@tradeforger/indicators';
import type { McxStrategyStyle } from '../risk.ts';

export type McxStrategyId =
  | 'MCX_US_SESSION_ORB'
  | 'MCX_VWAP_SUPERTREND_PULLBACK'
  | 'MCX_ASIAN_RANGE_MEAN_REVERSION'
  | 'MCX_VOLATILITY_SQUEEZE_BREAKOUT'
  | 'MCX_SWING_DONCHIAN_ATR'
  | 'MCX_OPTIONS_MOMENTUM_SCALPER';

export interface McxStrategyMeta {
  readonly id: McxStrategyId;
  readonly name: string;
  readonly timeframe: '5m' | '15m' | '1h' | '1d';
  readonly product: Product;
  readonly style: McxStrategyStyle;
  readonly summary: string;
}

export const MCX_STRATEGIES: readonly McxStrategyMeta[] = [
  {
    id: 'MCX_US_SESSION_ORB',
    name: 'US Session ORB',
    timeframe: '5m',
    product: 'I',
    style: 'BREAKOUT',
    summary: 'US open range (17:30/18:00 IST) 5m breakout + 1.5x vol + ADX>22 + 15m EMA-50; 1.5x ATR SL / 2.5x ATR TP.',
  },
  {
    id: 'MCX_VWAP_SUPERTREND_PULLBACK',
    name: 'VWAP + Supertrend Pullback',
    timeframe: '5m',
    product: 'I',
    style: 'TREND',
    summary: '15m Supertrend(10,3) + 09:00 IST VWAP + 5m pullback to VWAP/EMA-20 with RSI(14) crossing 50.',
  },
  {
    id: 'MCX_ASIAN_RANGE_MEAN_REVERSION',
    name: 'Asian Range Mean Reversion',
    timeframe: '5m',
    product: 'I',
    style: 'MEAN_REVERSION',
    summary: '09:30–15:30 IST ADX<20 fade of BB(20,2.2) + RSI<28/>72 back to Session VWAP (1.2x ATR SL).',
  },
  {
    id: 'MCX_VOLATILITY_SQUEEZE_BREAKOUT',
    name: 'Volatility Squeeze Breakout',
    timeframe: '5m',
    product: 'I',
    style: 'BREAKOUT',
    summary: 'BB inside Keltner (>=6 bars) compression breakout + momentum expansion (EIA-blocked).',
  },
  {
    id: 'MCX_SWING_DONCHIAN_ATR',
    name: 'Swing Donchian ATR',
    timeframe: '1h',
    product: 'D',
    style: 'SWING',
    summary: 'Positional 1H/1D 20-period Donchian breakout + EMA-50>EMA-200 + 2.5x ATR trail, T-5 exit.',
  },
  {
    id: 'MCX_OPTIONS_MOMENTUM_SCALPER',
    name: 'Options Momentum Scalper',
    timeframe: '5m',
    product: 'I',
    style: 'OPTIONS',
    summary: 'Liquid ATM/1-ITM MCX option on underlying futures VWAP + Supertrend breakout with margin & time-stop.',
  },
];

export interface McxStrategySignal {
  readonly strategyId: McxStrategyId;
  readonly side: Side;
  readonly product: Product;
  readonly style: McxStrategyStyle;
  readonly entryRs: number;
  readonly stopLossRs: number;
  readonly targetRs: number;
  readonly atrRs: number;
  readonly slAtrMult: number;
  readonly trailAtOneR: boolean;
  readonly confidence: number;
  readonly reason: string;
}

export interface McxEvalContext {
  readonly candles5m: readonly Candle[];
  readonly candles15m: readonly Candle[];
  readonly candlesHigher?: readonly Candle[];
  readonly now: Date;
  readonly enabledStrategies: ReadonlySet<string>;
}

/** Resample closed 5m candles into complete 15m candles anchored to 09:00 IST. */
export function resampleMcx15m(candles5m: readonly Candle[]): Candle[] {
  const out: Candle[] = [];
  const BUCKET_MS = 15 * 60_000;
  for (const c of candles5m) {
    const b = Math.floor(c.ts / BUCKET_MS) * BUCKET_MS;
    const last = out[out.length - 1];
    if (!last || last.ts !== b) {
      out.push({ ts: b, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume });
    } else {
      out[out.length - 1] = {
        ts: last.ts,
        open: last.open,
        high: Math.max(last.high, c.high),
        low: Math.min(last.low, c.low),
        close: c.close,
        volume: last.volume + c.volume,
      };
    }
  }
  return out;
}

/**
 * Evaluate all enabled MCX strategies strictly on CLOSED candles.
 * Returns the highest-confidence valid signal (or null).
 */
export function evaluateMcxStrategies(ctx: McxEvalContext): McxStrategySignal | null {
  const signals: McxStrategySignal[] = [];

  if (ctx.enabledStrategies.has('MCX_US_SESSION_ORB')) {
    const s = evalUsSessionOrb(ctx.candles5m, ctx.candles15m, ctx.now);
    if (s) signals.push(s);
  }
  if (ctx.enabledStrategies.has('MCX_VWAP_SUPERTREND_PULLBACK')) {
    const s = evalVwapSupertrendPullback(ctx.candles5m, ctx.candles15m);
    if (s) signals.push(s);
  }
  if (ctx.enabledStrategies.has('MCX_ASIAN_RANGE_MEAN_REVERSION')) {
    const s = evalAsianRangeMeanReversion(ctx.candles5m, ctx.now);
    if (s) signals.push(s);
  }
  if (ctx.enabledStrategies.has('MCX_VOLATILITY_SQUEEZE_BREAKOUT')) {
    const s = evalVolatilitySqueeze(ctx.candles5m);
    if (s) signals.push(s);
  }
  if (ctx.enabledStrategies.has('MCX_SWING_DONCHIAN_ATR')) {
    const bars = ctx.candlesHigher && ctx.candlesHigher.length >= 210 ? ctx.candlesHigher : ctx.candles15m;
    const s = evalSwingDonchianAtr(bars);
    if (s) signals.push(s);
  }
  if (ctx.enabledStrategies.has('MCX_OPTIONS_MOMENTUM_SCALPER')) {
    const s = evalOptionsMomentumScalper(ctx.candles5m);
    if (s) signals.push(s);
  }

  if (signals.length === 0) return null;
  signals.sort((a, b) => b.confidence - a.confidence);
  return signals[0]!;
}

/** 1. MCX_US_SESSION_ORB: 17:30–18:00 (summer DST) / 18:00–18:30 (winter) ORB + 1.5x Vol + ADX>22 + 15m EMA50 */
export function evalUsSessionOrb(
  candles5m: readonly Candle[],
  candles15m: readonly Candle[],
  now: Date,
): McxStrategySignal | null {
  if (candles5m.length < 30 || candles15m.length < 52) return null;
  const last = candles5m[candles5m.length - 1]!;
  const prev = candles5m[candles5m.length - 2]!;
  const openMin = isUsDst(now) ? HHMM(17, 30) : HHMM(18, 0);
  const m = istMinutes(now);
  if (m < openMin + 30 || m > HHMM(22, 45)) return null;

  const orb = openingRange(candles5m, 30, openMin);
  if (!orb || !orb.complete) return null;

  const volAvg = avgVolume(candles5m, 20);
  if (volAvg <= 0 || last.volume < 1.5 * volAvg) return null;

  const adxNow = adx(candles5m, 14).adx[candles5m.length - 1];
  const atrNow = atr(candles5m, 14)[candles5m.length - 1];
  const ema50_15m = ema(candles15m.map((c) => c.close), 50)[candles15m.length - 1];
  if (!adxNow || adxNow <= 22 || !atrNow || atrNow <= 0 || !ema50_15m) return null;

  const bullBreak = last.close > orb.high && prev.close <= orb.high && last.close > ema50_15m;
  const bearBreak = last.close < orb.low && prev.close >= orb.low && last.close < ema50_15m;
  if (!bullBreak && !bearBreak) return null;

  const side: Side = bullBreak ? 'BUY' : 'SELL';
  const entryRs = last.close;
  const slDist = 1.5 * atrNow;
  const tpDist = 2.5 * atrNow;
  return {
    strategyId: 'MCX_US_SESSION_ORB',
    side,
    product: 'I',
    style: 'BREAKOUT',
    entryRs,
    stopLossRs: side === 'BUY' ? entryRs - slDist : entryRs + slDist,
    targetRs: side === 'BUY' ? entryRs + tpDist : entryRs - tpDist,
    atrRs: atrNow,
    slAtrMult: 1.5,
    trailAtOneR: true,
    confidence: 82,
    reason: `US Session ORB ${side} breakout (${orb.high.toFixed(1)}/${orb.low.toFixed(1)}), ADX=${adxNow.toFixed(1)}, Vol=${(last.volume / volAvg).toFixed(1)}x`,
  };
}

/** 2. MCX_VWAP_SUPERTREND_PULLBACK: 15m ST(10,3) + Session VWAP + 5m pullback to VWAP/EMA20 + RSI(14) cross 50 */
export function evalVwapSupertrendPullback(
  candles5m: readonly Candle[],
  candles15m: readonly Candle[],
): McxStrategySignal | null {
  if (candles5m.length < 25 || candles15m.length < 15) return null;
  const n = candles5m.length;
  const last = candles5m[n - 1]!;
  const prev = candles5m[n - 2]!;

  const st15 = supertrend(candles15m, 10, 3);
  const stDir = st15.direction[candles15m.length - 1];
  const vwapSeries = vwap(candles5m);
  const vwapNow = vwapSeries[n - 1];
  const ema20 = ema(candles5m.map((c) => c.close), 20)[n - 1];
  const rsiSeries = rsi(candles5m.map((c) => c.close), 14);
  const rsiNow = rsiSeries[n - 1];
  const rsiPrev = rsiSeries[n - 2];
  const atrNow = atr(candles5m, 14)[n - 1];

  if (!stDir || !vwapNow || !ema20 || rsiNow == null || rsiPrev == null || !atrNow || atrNow <= 0) return null;

  const anchor = stDir === 1 ? Math.max(vwapNow, ema20) : Math.min(vwapNow, ema20);
  const touchedAnchor = stDir === 1
    ? (prev.low <= anchor + 0.35 * atrNow || last.low <= anchor + 0.35 * atrNow)
    : (prev.high >= anchor - 0.35 * atrNow || last.high >= anchor - 0.35 * atrNow);

  const bull = stDir === 1 && last.close > vwapNow && touchedAnchor && rsiPrev <= 50 && rsiNow > 50;
  const bear = stDir === -1 && last.close < vwapNow && touchedAnchor && rsiPrev >= 50 && rsiNow < 50;
  if (!bull && !bear) return null;

  const side: Side = bull ? 'BUY' : 'SELL';
  const slDist = 1.4 * atrNow;
  return {
    strategyId: 'MCX_VWAP_SUPERTREND_PULLBACK',
    side,
    product: 'I',
    style: 'TREND',
    entryRs: last.close,
    stopLossRs: side === 'BUY' ? last.close - slDist : last.close + slDist,
    targetRs: side === 'BUY' ? last.close + 2.0 * slDist : last.close - 2.0 * slDist,
    atrRs: atrNow,
    slAtrMult: 1.4,
    trailAtOneR: true,
    confidence: 78,
    reason: `15m ST(${stDir > 0 ? 'UP' : 'DN'}) + VWAP/EMA20 pullback + RSI cross 50 (${rsiPrev.toFixed(1)}->${rsiNow.toFixed(1)})`,
  };
}

/** 3. MCX_ASIAN_RANGE_MEAN_REVERSION: Strictly 09:30–15:30 IST, ADX<20, fade BB(20,2.2) + RSI<28/>72 to VWAP */
export function evalAsianRangeMeanReversion(candles5m: readonly Candle[], now: Date): McxStrategySignal | null {
  const m = istMinutes(now);
  if (m < HHMM(9, 30) || m > HHMM(15, 30)) return null;
  if (candles5m.length < 30) return null;

  const n = candles5m.length;
  const last = candles5m[n - 1]!;
  const closes = candles5m.map((c) => c.close);
  const adxNow = adx(candles5m, 14).adx[n - 1];
  const bb = bollinger(closes, 20, 2.2);
  const upper = bb.upper[n - 1];
  const lower = bb.lower[n - 1];
  const rsiNow = rsi(closes, 14)[n - 1];
  const vwapNow = vwap(candles5m)[n - 1];
  const atrNow = atr(candles5m, 14)[n - 1];

  if (adxNow == null || adxNow >= 20 || !upper || !lower || rsiNow == null || !vwapNow || !atrNow || atrNow <= 0) {
    return null;
  }

  const oversoldFade = last.low <= lower && rsiNow < 28 && vwapNow > last.close + 0.8 * atrNow;
  const overboughtFade = last.high >= upper && rsiNow > 72 && vwapNow < last.close - 0.8 * atrNow;
  if (!oversoldFade && !overboughtFade) return null;

  const side: Side = oversoldFade ? 'BUY' : 'SELL';
  const slDist = 1.2 * atrNow;
  return {
    strategyId: 'MCX_ASIAN_RANGE_MEAN_REVERSION',
    side,
    product: 'I',
    style: 'MEAN_REVERSION',
    entryRs: last.close,
    stopLossRs: side === 'BUY' ? last.close - slDist : last.close + slDist,
    targetRs: vwapNow,
    atrRs: atrNow,
    slAtrMult: 1.2,
    trailAtOneR: false,
    confidence: 76,
    reason: `Asian range ADX=${adxNow.toFixed(1)}<20, BB(20,2.2) + RSI=${rsiNow.toFixed(1)} fade to VWAP ${vwapNow.toFixed(1)}`,
  };
}

/** 4. MCX_VOLATILITY_SQUEEZE_BREAKOUT: BB inside Keltner (>=6 bars) breakout + momentum expansion */
export function evalVolatilitySqueeze(candles5m: readonly Candle[]): McxStrategySignal | null {
  if (candles5m.length < 30) return null;
  const n = candles5m.length;
  const closes = candles5m.map((c) => c.close);
  const bb = bollinger(closes, 20, 2.0);
  const kc = keltner(candles5m, 20, 14, 1.5);
  const atrNow = atr(candles5m, 14)[n - 1];
  const last = candles5m[n - 1]!;
  if (!atrNow || atrNow <= 0) return null;

  // Require >= 6 consecutive compressed bars immediately prior to breakout bar
  let squeezedBars = 0;
  for (let i = n - 2; i >= Math.max(0, n - 12); i--) {
    const bu = bb.upper[i], bl = bb.lower[i], ku = kc.upper[i], kl = kc.lower[i];
    if (bu != null && bl != null && ku != null && kl != null && bu <= ku && bl >= kl) {
      squeezedBars += 1;
    } else {
      break;
    }
  }
  if (squeezedBars < 6) return null;

  const buNow = bb.upper[n - 1], blNow = bb.lower[n - 1];
  if (!buNow || !blNow) return null;

  const bull = last.close > buNow && last.close > last.open;
  const bear = last.close < blNow && last.close < last.open;
  if (!bull && !bear) return null;

  const side: Side = bull ? 'BUY' : 'SELL';
  const slDist = 1.5 * atrNow;
  return {
    strategyId: 'MCX_VOLATILITY_SQUEEZE_BREAKOUT',
    side,
    product: 'I',
    style: 'BREAKOUT',
    entryRs: last.close,
    stopLossRs: side === 'BUY' ? last.close - slDist : last.close + slDist,
    targetRs: side === 'BUY' ? last.close + 2.2 * slDist : last.close - 2.2 * slDist,
    atrRs: atrNow,
    slAtrMult: 1.5,
    trailAtOneR: true,
    confidence: 80,
    reason: `BB-inside-KC squeeze (${squeezedBars} bars) ${side} expansion breakout`,
  };
}

/** 5. MCX_SWING_DONCHIAN_ATR: Positional 1H/1D 20-period Donchian breakout + EMA50>EMA200 + 2.5x ATR trail */
export function evalSwingDonchianAtr(candles: readonly Candle[]): McxStrategySignal | null {
  if (candles.length < 205) return null;
  const n = candles.length;
  const last = candles[n - 1]!;
  const closes = candles.map((c) => c.close);
  const dc = donchian(candles, 20, true);
  const ema50 = ema(closes, 50)[n - 1];
  const ema200 = ema(closes, 200)[n - 1];
  const atrNow = atr(candles, 14)[n - 1];
  const upper = dc.upper[n - 1];
  const lower = dc.lower[n - 1];
  if (!ema50 || !ema200 || !atrNow || atrNow <= 0 || !upper || !lower) return null;

  const bull = ema50 > ema200 && last.close > upper;
  const bear = ema50 < ema200 && last.close < lower;
  if (!bull && !bear) return null;

  const side: Side = bull ? 'BUY' : 'SELL';
  const slDist = 2.5 * atrNow;
  return {
    strategyId: 'MCX_SWING_DONCHIAN_ATR',
    side,
    product: 'D',
    style: 'SWING',
    entryRs: last.close,
    stopLossRs: side === 'BUY' ? last.close - slDist : last.close + slDist,
    targetRs: side === 'BUY' ? last.close + 3.0 * slDist : last.close - 3.0 * slDist,
    atrRs: atrNow,
    slAtrMult: 2.5,
    trailAtOneR: true,
    confidence: 81,
    reason: `Positional 20-bar Donchian ${side} breakout aligned with EMA50/EMA200 (2.5x ATR trail)`,
  };
}

/** 6. MCX_OPTIONS_MOMENTUM_SCALPER: Underlying futures VWAP + Supertrend breakout triggering liquid ATM/1-ITM option */
export function evalOptionsMomentumScalper(candles5m: readonly Candle[]): McxStrategySignal | null {
  if (candles5m.length < 25) return null;
  const n = candles5m.length;
  const last = candles5m[n - 1]!;
  const st = supertrend(candles5m, 10, 3);
  const dirNow = st.direction[n - 1];
  const dirPrev = st.direction[n - 2];
  const vwapNow = vwap(candles5m)[n - 1];
  const atrNow = atr(candles5m, 14)[n - 1];
  const volAvg = avgVolume(candles5m, 20);
  if (!dirNow || !dirPrev || !vwapNow || !atrNow || atrNow <= 0 || volAvg <= 0) return null;

  const freshFlip = dirNow !== dirPrev;
  const volBurst = last.volume >= 1.35 * volAvg;
  const bull = dirNow === 1 && last.close > vwapNow && (freshFlip || volBurst);
  const bear = dirNow === -1 && last.close < vwapNow && (freshFlip || volBurst);
  if (!bull && !bear) return null;

  const side: Side = bull ? 'BUY' : 'SELL';
  const slDist = 1.2 * atrNow;
  return {
    strategyId: 'MCX_OPTIONS_MOMENTUM_SCALPER',
    side,
    product: 'I',
    style: 'OPTIONS',
    entryRs: last.close,
    stopLossRs: side === 'BUY' ? last.close - slDist : last.close + slDist,
    targetRs: side === 'BUY' ? last.close + 1.8 * slDist : last.close - 1.8 * slDist,
    atrRs: atrNow,
    slAtrMult: 1.2,
    trailAtOneR: false,
    confidence: 75,
    reason: `Underlying MCX futures VWAP + Supertrend ${side} momentum trigger for ATM/1-ITM option scalp`,
  };
}
