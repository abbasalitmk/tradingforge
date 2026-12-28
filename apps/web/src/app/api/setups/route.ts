import { NextResponse } from 'next/server';
import { readEngine } from '@/lib/home/engine';
import { buildSetups, type RawSetups } from '@/lib/home/setups';
import type { RawState } from '@/lib/home/view';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** The setups on the board now and Claude's answers today, in a few KB. Read only. */
export async function GET(): Promise<NextResponse> {
  const headers = { 'cache-control': 'no-store, max-age=0' };
  const [equity, fno, state] = await Promise.allSettled([
    readEngine<RawSetups>('/engines/equity/analysis', 2_000),
    readEngine<RawSetups>('/engines/fno/analysis', 3_000),
    readEngine<RawState>('/state', 2_000),
  ]);
  if (equity.status === 'rejected' || state.status === 'rejected') return NextResponse.json({ error: 'engine_offline' }, { status: 503, headers });
  return NextResponse.json({
    ...buildSetups(equity.value, fno.status === 'fulfilled' ? fno.value : {}, state.value, Date.now()),
    // Without it the F&O setups are missing; the screen says so.
    partial: fno.status === 'rejected',
  }, { headers });
}
