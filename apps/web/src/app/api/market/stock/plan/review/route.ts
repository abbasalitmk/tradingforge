import { respond, MarketError } from '@/lib/market';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 90;

/** Claude's final review of the stock's trade plan and its pick of the best entry. Read-only. */
export function GET(req: Request) {
  const u = new URL(req.url);
  const symbol = u.searchParams.get('symbol') ?? '';
  // ?fresh=1: the Refresh button — new prices and a new analysis instead of the cached one.
  const fresh = u.searchParams.get('fresh') === '1';
  return respond(async (m) => {
    if (!symbol) throw new MarketError(400, 'bad_request', 'symbol is required');
    return m.stockPlanReview(symbol, fresh);
  });
}
