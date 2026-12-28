import { NextResponse } from 'next/server';
import { readEngine as read } from '@/lib/home/engine';
import { buildHome, type HomeView, type RawAnalysis, type RawState, type RawTrade } from '@/lib/home/view';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Everything the Home screen shows, in a few KB. The engine's state is read fresh
 * (shared for a second between open tabs); the heavier analysis and the trade log
 * change slowly and are kept a little longer. Read only: it never sends an order.
 */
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
