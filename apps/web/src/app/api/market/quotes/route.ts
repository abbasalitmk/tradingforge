import { respond, MarketError } from '@/lib/market';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 15;

/** Live prices for up to 60 NSE symbols: `?symbols=CUPID,RELIANCE`. Read-only. */
export function GET(req: Request) {
  const symbols = (new URL(req.url).searchParams.get('symbols') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return respond(async (m) => {
    if (symbols.length === 0) throw new MarketError(400, 'bad_request', 'symbols is required');
    return m.ltps(symbols);
  });
}
