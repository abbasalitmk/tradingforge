import { NextResponse } from 'next/server';
import { respond } from '@/lib/market';
import { env } from '@/lib/env';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 30;

/**
 * Watchlist quotes and the ranked universe.
 *
 * Prefers the live engine's dynamic NSE quality universe (`/state` — already
 * auto-picked and candle-warmed across all NSE stocks without spending duplicate
 * Upstox API quota), and falls back seamlessly to `MarketService.overview()`
 * (`DEFAULT_UNIVERSE`) when the engine is unreachable or has no bars yet.
 */
export async function GET() {
  try {
    const { TF_ENGINE_URL, TF_ENGINE_TOKEN } = env();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    try {
      const res = await fetch(new URL('/state', TF_ENGINE_URL), {
        headers: { authorization: `Bearer ${TF_ENGINE_TOKEN}` },
        cache: 'no-store',
        signal: controller.signal,
      });
      if (res.ok) {
        const data = await res.json() as {
          watchlist?: unknown[];
          rankedStocks?: unknown[];
          topStock?: unknown;
        };
        if (Array.isArray(data.rankedStocks) && data.rankedStocks.length > 0 && Array.isArray(data.watchlist)) {
          return NextResponse.json({
            source: 'engine',
            asOf: Date.now(),
            session: { live: true, label: 'Live engine NSE quality universe' },
            watchlist: data.watchlist,
            rankedStocks: data.rankedStocks,
            topStock: data.topStock ?? data.rankedStocks[0] ?? null,
          });
        }
      }
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // Engine offline or unreachable — fall back to direct MarketService.overview().
  }
  return respond((m) => m.overview());
}
