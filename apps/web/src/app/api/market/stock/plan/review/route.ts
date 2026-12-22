import { respond, MarketError } from '@/lib/market';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 90;

/** Claude's final review of the stock's trade plan and its pick of the best entry. Read-only. */
export function GET(req: Request) {
  const symbol = new URL(req.url).searchParams.get('symbol') ?? '';
  return respond(async (m) => {
    if (!symbol) throw new MarketError(400, 'bad_request', 'symbol is required');
    return m.stockPlanReview(symbol);
  });
}
