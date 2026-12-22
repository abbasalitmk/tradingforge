import { respond, MarketError } from '@/lib/market';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

/** Best intraday and swing entry for one stock: strategies, backtest on the stock, AI consensus. Read-only. */
export function GET(req: Request) {
  const symbol = new URL(req.url).searchParams.get('symbol') ?? '';
  return respond(async (m) => {
    if (!symbol) throw new MarketError(400, 'bad_request', 'symbol is required');
    return m.stockPlan(symbol);
  });
}
