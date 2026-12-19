import type { UsEngine } from './engine.ts';
import type { UsStore } from './store.ts';

export type RouteResult = readonly [status: number, body: unknown];

/**
 * `/engines/us/*`. Returns null for any other path so the caller falls through
 * to the Equity / F&O routes. `readBody` is only called for POST.
 */
export async function usRoute(
  us: UsEngine,
  store: UsStore,
  method: string,
  path: string,
  readBody: () => Promise<Record<string, unknown> | null>,
): Promise<RouteResult | null> {
  if (!path.startsWith('/engines/us/')) return null;
  const action = path.slice('/engines/us'.length);

  if (method === 'GET') {
    switch (action) {
      case '/state':
      case '/analysis':
        return [200, us.view()];
      case '/config':
      case '/auto/config':
        return [200, us.cfg];
      case '/trades':
        return [200, { trades: await store.recentTrades(100).catch(() => []) }];
      default:
        return [404, { error: 'not found' }];
    }
  }
  if (method !== 'POST') return [404, { error: 'not found' }];

  const body = await readBody();
  if (body === null) return [400, { error: 'invalid JSON body' }];

  switch (action) {
    case '/power': {
      const on = typeof body['power'] === 'string' ? body['power'].toUpperCase() === 'ON' : Boolean(body['on']);
      return [200, { engine: 'us', ...(await us.setPower(on, { flatten: body['flatten'] === true })) }];
    }
    case '/config':
    case '/auto/config': {
      const r = await us.updateConfig(body);
      return r.ok ? [200, r.cfg] : [400, { error: r.error }];
    }
    case '/autotrade':
    case '/strategy/autotrade': {
      const enabled = typeof body['enabled'] === 'boolean' ? body['enabled'] : !us.autoTrade;
      try {
        await us.setAutoTrade(enabled);
      } catch (e) {
        return [409, { error: e instanceof Error ? e.message : String(e) }];
      }
      return [200, { engine: 'us', autoTrading: us.autoTrade }];
    }
    case '/mode/arm': {
      if (body['confirmation'] !== 'LIVE') return [400, { error: 'confirmation must be "LIVE"' }];
      const r = await us.armLive(typeof body['actor'] === 'string' ? body['actor'] : 'user');
      return r.ok ? [200, { engine: 'us', mode: 'LIVE', armedUntil: r.until }] : [409, { error: r.error }];
    }
    case '/mode/disarm':
      us.disarm();
      return [200, { engine: 'us', mode: us.mode(), openLive: us.openPositions('UPSTOX').length }];
    case '/positions/exit': {
      const r = await us.exitPosition(String(body['positionId'] ?? body['id'] ?? ''));
      return r.ok ? [200, { ok: true }] : [409, { error: r.error }];
    }
    case '/positions/resolve': {
      const as = body['as'] === 'OPEN' ? 'OPEN' : 'CLOSED';
      const r = us.resolve(String(body['positionId'] ?? ''), as, {
        ...(typeof body['quantity'] === 'number' ? { quantity: body['quantity'] } : {}),
        ...(typeof body['price'] === 'number' ? { price: body['price'] } : {}),
      });
      return r.ok ? [200, { ok: true }] : [409, { error: r.error }];
    }
    case '/kill':
      return [200, { engine: 'us', ...(await us.kill(typeof body['actor'] === 'string' ? body['actor'] : 'user')) }];
    case '/halt/reset':
      us.resetHalt();
      return [200, { engine: 'us', halt: us.halt }];
    default:
      return [404, { error: 'not found' }];
  }
}
