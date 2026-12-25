import { NextResponse } from 'next/server';
import { env } from '@/lib/env';
import { buildHome, type HomeView, type RawAnalysis, type RawState, type RawTrade } from '@/lib/home/view';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Everything the Home screen shows, in a few KB. The engine's state is read fresh
 * (shared for a second between open tabs); the heavier analysis and the trade log
 * change slowly and are kept a little longer. Read only: it never sends an order.
 */
const TIMEOUT_MS = 3_000;
const cache = new Map<string, { at: number; value: Promise<unknown> }>();

async function read<T>(path: string, maxAgeMs: number): Promise<T> {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < maxAgeMs) return hit.value as Promise<T>;
  const { TF_ENGINE_URL, TF_ENGINE_TOKEN } = env();
  const value = fetch(new URL(path, TF_ENGINE_URL), {
    headers: { authorization: `Bearer ${TF_ENGINE_TOKEN}`, accept: 'application/json' },
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).then((r) => {
    if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
    return r.json() as Promise<unknown>;
  });
  cache.set(path, { at: Date.now(), value });
  // A failed read is asked again at once.
  value.catch(() => { if (cache.get(path)?.value === value) cache.delete(path); });
  return value as Promise<T>;
}

export async function GET(req: Request): Promise<NextResponse> {
  // Right after a button is pressed the page asks for the state as it is now, not a second ago.
  const query = new URL(req.url).searchParams;
  const fresh = query.has('fresh');
  /** The newest refused setup the page already has. */
  const after = Number(query.get('after')) || 0;
  const headers = { 'cache-control': 'no-store, max-age=0' };
  const [state, analysis, trades] = await Promise.allSettled([
    read<RawState>('/state', fresh ? 0 : 1_000),
    read<RawAnalysis>('/engines/equity/analysis', 3_000),
    read<{ trades?: RawTrade[] }>('/memory/trades?limit=100', 5_000),
  ]);
  if (state.status === 'rejected') return NextResponse.json({ error: 'engine_offline', offline: true }, { status: 503, headers });
  const view: HomeView & { partial: boolean } = {
    ...buildHome(
      state.value,
      analysis.status === 'fulfilled' ? analysis.value : {},
      trades.status === 'fulfilled' ? trades.value.trades ?? [] : [],
      Date.now(),
      after,
    ),
    // Without them today's story is incomplete; the screen says so rather than showing "nothing happened".
    partial: analysis.status === 'rejected' || trades.status === 'rejected',
  };
  return NextResponse.json(view, { headers });
}
