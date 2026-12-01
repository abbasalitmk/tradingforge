import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import {
  SystemClock,
  istHHMM,
  istDateKey,
  isAnyIndianMarketOpen,
  type EngineId,
  type EngineMode,
  type Candle,
} from '@tradeforger/core';
import { db, runMigrations, audit, verifyChain } from '@tradeforger/db';
import { UpstoxClient } from '@tradeforger/upstox';
import { fetchMasterRows, parseMaster, parseEquities, FnoDesk, DEFAULT_OPTION_PLAN, type EquityInstrument } from '@tradeforger/fno';
import {
  TokenAuthority,
  RestRateLimiter,
  OrderRateLimiter,
  MarketDataHub,
  PortfolioStreamManager,
  PostgresSettingsStore,
  PartitionedLedgerRepository,
  UpstoxLiveBrokerAdapter,
  EngineManager,
  type EngineSettingsPatch,
} from '@tradeforger/platform';
import { EquityEngine } from '@tradeforger/engine-equity';
import { FnoEngine } from '@tradeforger/engine-fno';
import {
  CommoditiesEngine,
  McxContractMaster,
  McxMarketHours,
  UpstoxMcxLiveExecutor,
} from '@tradeforger/engine-commodities';
import { loadConfig } from './config.ts';

const cfg = loadConfig();
const clock = SystemClock;

// ───────────────────── 1. Shared Auth, Limiters & Upstox Client ─────────────────────
// Strictly ONE TokenAuthority, ONE UpstoxClient, ONE RestRateLimiter, ONE OrderRateLimiter
// shared across Equity, F&O, and Commodities — zero duplicate OAuth or rate-limit leaks.

const tokenAuthority = new TokenAuthority({
  apiKey: cfg.UPSTOX_API_KEY,
  apiSecret: cfg.UPSTOX_API_SECRET,
  redirectUri: cfg.UPSTOX_REDIRECT_URI,
  analyticsToken: cfg.UPSTOX_ANALYTICS_TOKEN,
  envAccessToken: cfg.UPSTOX_ACCESS_TOKEN,
  clock,
});

const restLimiter = new RestRateLimiter(clock);
const orderLimiter = new OrderRateLimiter(clock);

const client = new UpstoxClient(tokenAuthority.store, {
  clock,
  standardLimiter: restLimiter.inner,
  orderLimiter: orderLimiter.inner,
  onRateLimit: (_err, delayMs) => restLimiter.onRateLimited(delayMs),
  onHalt: (e) => {
    console.error(`[upstox] halting alert: ${e.kind} ${e.code ?? ''} — ${e.message}`);
  },
});

// ───────────────────── 2. Database, 3 Settings Stores & 6 Ledgers ─────────────────────

const sql = db(cfg.DATABASE_URL);
await runMigrations(sql);
const chain = await verifyChain(sql);
console.log(`[db] migrations up to date · audit_chain ${chain.checked} rows (${chain.ok ? 'verified' : `BROKEN at ${chain.brokenAt}`})`);

const settingsStore = new PostgresSettingsStore(sql);
const ledgerRepo = new PartitionedLedgerRepository(sql);

// ───────────────────── 3. Shared Hybrid Transport (1 WS + Auto HTTP Fallback) ─────────

const mcxMaster = new McxContractMaster();
const mcxHours = new McxMarketHours();

const manager = new EngineManager({ settingsStore, ledgerRepo, clock });

const hub = new MarketDataHub({
  client,
  restLimiter,
  clock,
  plan: 'STANDARD',
  isMarketActive: () => isAnyIndianMarketOpen(clock.now(), mcxHours.sessionFor(clock.now()).close),
  hasRunningEngine: () => manager.hasRunningEngine(),
});

const portfolioStream = new PortfolioStreamManager({
  client,
  restLimiter,
  clock,
  hasPendingLiveOrders: () => manager.hasOpenLivePositions(),
});

// ───────────────────── 4. Three Independent Concurrent Engines ────────────────────────

const equityMap = new Map<string, EquityInstrument>();
const fnoDesk = new FnoDesk({
  client,
  clock,
  settings: {
    symbols: ['NIFTY', 'BANKNIFTY', 'FINNIFTY'],
    instrument: 'OPTIONS',
    minDte: 1,
    plan: DEFAULT_OPTION_PLAN,
    refreshMs: 60_000,
  },
  ltpOf: (key) => hub.latestTick(key)?.ltp ?? null,
});

const equityLiveAdapter = new UpstoxLiveBrokerAdapter(client);
const fnoLiveAdapter = new UpstoxLiveBrokerAdapter(client);
const mcxLiveExecutor = new UpstoxMcxLiveExecutor(client);

const equityEngine = new EquityEngine({
  hub,
  ledgerRepo,
  orderLimiter,
  liveAdapter: equityLiveAdapter,
  clock,
  resolveKey: (sym) => equityMap.get(sym.toUpperCase())?.instrumentKey,
});

const fnoEngine = new FnoEngine({
  hub,
  ledgerRepo,
  orderLimiter,
  liveAdapter: fnoLiveAdapter,
  desk: fnoDesk,
  clock,
  resolveUnderlyingKey: (sym) => {
    const u = sym.toUpperCase();
    if (u === 'NIFTY') return 'NSE_INDEX|Nifty 50';
    if (u === 'BANKNIFTY') return 'NSE_INDEX|Nifty Bank';
    if (u === 'FINNIFTY') return 'NSE_INDEX|Nifty Fin Service';
    return equityMap.get(u)?.instrumentKey;
  },
});

const commoditiesEngine = new CommoditiesEngine({
  hub,
  ledgerRepo,
  orderLimiter,
  master: mcxMaster,
  marketHours: mcxHours,
  liveExecutor: mcxLiveExecutor,
  clock,
});

manager.register(equityEngine);
manager.register(fnoEngine);
manager.register(commoditiesEngine);

// Fan out every normalized tick (WS or HTTP_POLLING) concurrently to all 3 isolated engines
hub.on('tick', (tick) => manager.dispatchTick(tick));
hub.on('transport', (ev) => {
  console.log(`[transport] ${ev.prev} -> ${ev.next}${ev.reason ? ` (${ev.reason})` : ''}`);
});
hub.on('warning', (w) => {
  console.warn(`[transport:warn] ${w.kind} ${w.code ?? ''}: ${w.message}`);
});

// Reconnect both streams automatically whenever OAuth or /hooks/token refreshes the token
tokenAuthority.onRefresh(() => {
  void hub.retryWebSocket();
  void portfolioStream.reconnect();
});

// ───────────────────── 5. Daily NSE & MCX Instrument Masters ──────────────────────────

async function loadInstrumentMasters(): Promise<void> {
  try {
    const nseRows = await fetchMasterRows();
    const equities = parseEquities(nseRows);
    equityMap.clear();
    for (const eq of equities) equityMap.set(eq.symbol.toUpperCase(), eq);
    const fnoContracts = parseMaster(nseRows);
    await fnoDesk.init(fnoContracts);
    console.log(`[master:nse] loaded ${equities.length} NSE equities, ${fnoContracts.length} NFO contracts`);
  } catch (e) {
    console.warn(`[master:nse] load deferred: ${e instanceof Error ? e.message : String(e)}`);
  }

  try {
    const mcxCount = await mcxMaster.loadDailyMaster(clock.now());
    await mcxHours.syncFromUpstox(client, clock.now());
    console.log(`[master:mcx] loaded ${mcxCount} MCX contracts (close ${mcxHours.status(clock.now()).closeIst})`);
  } catch (e) {
    console.warn(`[master:mcx] load deferred: ${e instanceof Error ? e.message : String(e)}`);
  }
}

await loadInstrumentMasters();
await manager.initAll();
await hub.start();
if (tokenAuthority.store.trading()) {
  await portfolioStream.start();
}

void audit(sql, {
  kind: 'ENGINE_BOOT',
  actor: 'engine',
  mode: 'MULTI_ENGINE',
  engine: 'system',
  payload: { ist: istHHMM(clock.now()), engines: ['equity', 'fno', 'commodities'] },
});

// Periodic daily master & MCX timings refresh (every 6 hours)
const masterRefreshTimer = setInterval(() => {
  if (mcxMaster.needsReload(clock.now())) void loadInstrumentMasters();
}, 6 * 60 * 60_000);

// ───────────────────── 6. Clean Engine-Scoped HTTP Control Server ─────────────────────

const EXPECTED_AUTH = Buffer.from(`Bearer ${cfg.TF_ENGINE_TOKEN}`);

function authorized(req: IncomingMessage): boolean {
  const hdr = req.headers.authorization;
  if (!hdr) return false;
  const provided = Buffer.from(hdr);
  return provided.length === EXPECTED_AUTH.length && timingSafeEqual(provided, EXPECTED_AUTH);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  return JSON.parse(text) as Record<string, unknown>;
}

function parseEngineId(raw: string | undefined): EngineId | null {
  if (raw === 'equity' || raw === 'fno' || raw === 'commodities') return raw;
  return null;
}

async function fetchCandlesForChart(engineId: EngineId, symbol: string, tf: string): Promise<Candle[]> {
  const local = engineId === 'equity'
    ? equityEngine.getCandles(symbol, tf === '1d' ? '1d' : '5m')
    : engineId === 'fno'
      ? fnoEngine.getCandles(symbol)
      : commoditiesEngine.getCandles(symbol, tf === '1h' ? '1h' : '5m');

  if (local.length >= 20) return local;

  // Fetch on-demand intraday/historical candles via shared UpstoxClient (rate-limited)
  const quotes = engineId === 'equity'
    ? equityEngine.getWatchlistQuotes()
    : engineId === 'fno'
      ? fnoEngine.getWatchlistQuotes()
      : commoditiesEngine.getWatchlistQuotes();
  const match = quotes.find((q) => q.symbol.toUpperCase() === symbol.toUpperCase() || q.instrumentKey === symbol);
  const key = match?.instrumentKey;
  if (!key) return local;

  const today = istDateKey(clock.now());
  const from = istDateKey(new Date(clock.ms() - (tf === '1d' ? 180 : 14) * 86_400_000));
  const unit = tf === '1d' ? 'days' : tf === '1h' ? 'hours' : 'minutes';
  const interval = tf === '1m' ? 1 : tf === '15m' ? 15 : tf === '1h' || tf === '1d' ? 1 : 5;

  const hist = await client.historicalCandles(key, unit, interval, today, from);
  const intra = tf === '1d' ? null : await client.intradayCandles(key, unit, interval);
  const merged = new Map<number, Candle>();
  if (hist.ok) for (const c of hist.value) merged.set(c.ts, c);
  if (intra?.ok) for (const c of intra.value) merged.set(c.ts, c);
  for (const c of local) merged.set(c.ts, c);
  return [...merged.values()].sort((a, b) => a.ts - b.ts).slice(-250);
}

const server = createServer(async (req, res) => {
  if (!authorized(req)) return sendJson(res, 401, { error: 'unauthorized' });

  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const method = req.method ?? 'GET';
  const path = url.pathname;

  try {
    // ── Health & Auth ──
    if (method === 'GET' && path === '/health') {
      const engines = await manager.snapshotAll();
      return sendJson(res, 200, {
        ok: true,
        ist: istHHMM(clock.now()),
        token: tokenAuthority.status(),
        transport: hub.diagnostics(),
        portfolioStream: portfolioStream.status(),
        restBudget: restLimiter.snapshot(),
        orderRate: orderLimiter.snapshot(),
        badges: {
          equity: { mode: engines.equity.mode, status: engines.equity.status, running: engines.equity.isRunning },
          fno: { mode: engines.fno.mode, status: engines.fno.status, running: engines.fno.isRunning },
          commodities: { mode: engines.commodities.mode, status: engines.commodities.status, running: engines.commodities.isRunning },
        },
      });
    }

    if (method === 'GET' && path === '/auth/status') {
      return sendJson(res, 200, tokenAuthority.status());
    }

    if (method === 'POST' && path === '/auth/exchange') {
      const body = await readBody(req);
      const code = String(body['code'] ?? '');
      if (!code) return sendJson(res, 400, { error: 'missing OAuth code' });
      const r = await tokenAuthority.exchangeOAuthCode(client, {
        code,
        ...(typeof body['redirectUri'] === 'string' ? { redirectUri: body['redirectUri'] } : {}),
        ...(typeof body['state'] === 'string' ? { state: body['state'] } : {}),
      });
      if (!r.ok) return sendJson(res, 400, { error: r.error.message });
      void audit(sql, { kind: 'TOKEN_REFRESH', actor: 'user', mode: 'MULTI_ENGINE', engine: 'system', payload: { source: 'oauth' } });
      return sendJson(res, 200, { ok: true, status: tokenAuthority.status() });
    }

    // ── Webhooks (Order & Daily Token Notifier) ──
    if (method === 'POST' && path === '/hooks/token') {
      const body = await readBody(req);
      const payload = (body['payload'] as Record<string, unknown> | undefined) ?? body;
      const accessToken = typeof payload['access_token'] === 'string' ? payload['access_token'] : '';
      if (!accessToken) return sendJson(res, 200, { accepted: false, reason: 'no access_token in payload' });

      const r = await tokenAuthority.acceptWebhookToken(accessToken, async (tok) => {
        const probe = await fetch('https://api.upstox.com/v2/user/profile', {
          headers: { accept: 'application/json', authorization: `Bearer ${tok}` },
        });
        return probe.ok;
      });
      if (!r.ok) return sendJson(res, 400, { accepted: false, error: r.error.message });
      void audit(sql, { kind: 'TOKEN_REFRESH', actor: 'webhook', mode: 'MULTI_ENGINE', engine: 'system', payload: { source: 'upstox-notifier' } });
      return sendJson(res, 200, { accepted: true, status: tokenAuthority.status() });
    }

    if (method === 'POST' && path === '/hooks/order') {
      void portfolioStream.pollHttpOnce();
      void audit(sql, { kind: 'WEBHOOK_HINT', actor: 'webhook', mode: 'MULTI_ENGINE', engine: 'system', payload: { path } });
      return sendJson(res, 200, { accepted: true });
    }

    // ── Unified Multi-Engine State ──
    if (method === 'GET' && (path === '/engines/state' || path === '/state')) {
      const engines = await manager.snapshotAll();
      return sendJson(res, 200, {
        ts: clock.ms(),
        ist: istHHMM(clock.now()),
        token: tokenAuthority.status(),
        transport: hub.diagnostics(),
        portfolioStream: portfolioStream.status(),
        restBudget: restLimiter.snapshot(),
        orderRate: orderLimiter.snapshot(),
        engines,
      });
    }

    // ── Transport Diagnostics & Controls ──
    if (method === 'POST' && path === '/transport/retry-ws') {
      await hub.retryWebSocket();
      return sendJson(res, 200, { ok: true, transport: hub.diagnostics() });
    }

    if (method === 'POST' && path === '/transport/force-http') {
      const body = await readBody(req);
      hub.setForceHttpFallback(Boolean(body['force']));
      return sendJson(res, 200, { ok: true, transport: hub.diagnostics() });
    }

    // ── Global Emergency Kill All Live (Untouched Paper Ledgers!) ──
    if (method === 'POST' && (path === '/kill/live' || path === '/kill')) {
      const resKill = await manager.killAllLive('GLOBAL_KILL_ALL_LIVE');
      void audit(sql, {
        kind: 'KILL_SWITCH',
        actor: 'user',
        mode: 'LIVE',
        engine: 'system',
        payload: { scope: 'ALL_LIVE', ...resKill },
      });
      return sendJson(res, 200, { ok: true, ...resKill });
    }

    // ── Per-Engine Scoped Routes: /engines/:engine/:action ──
    const match = /^\/engines\/(equity|fno|commodities)\/([a-z0-9/-]+)$/.exec(path);
    if (match) {
      const engineId = parseEngineId(match[1]);
      const action = match[2];
      if (!engineId) return sendJson(res, 404, { error: 'unknown_engine' });

      if (method === 'GET' && action === 'candles') {
        const symbol = url.searchParams.get('symbol') ?? '';
        const tf = url.searchParams.get('tf') ?? '5m';
        const candles = await fetchCandlesForChart(engineId, symbol, tf);
        return sendJson(res, 200, { engine: engineId, symbol, tf, candles });
      }

      if (method === 'POST' && action === 'start') {
        const snap = await manager.startEngine(engineId);
        return sendJson(res, 200, snap);
      }

      if (method === 'POST' && action === 'pause') {
        const snap = await manager.pauseEngine(engineId);
        return sendJson(res, 200, snap);
      }

      if (method === 'POST' && action === 'stop') {
        const snap = await manager.stopEngine(engineId);
        return sendJson(res, 200, snap);
      }

      if (method === 'POST' && action === 'mode') {
        const body = await readBody(req);
        const mode: EngineMode = body['mode'] === 'LIVE' ? 'LIVE' : 'PAPER';
        const snap = await manager.switchMode(engineId, mode, {
          confirmLive: Boolean(body['confirmLive']),
          closePreviousOpen: Boolean(body['closePreviousOpen']),
          actor: 'user',
        });
        void audit(sql, {
          kind: 'MODE_CHANGE',
          actor: 'user',
          mode,
          engine: engineId,
          ledger: snap.activeLedger,
          payload: { mode, closePreviousOpen: Boolean(body['closePreviousOpen']) },
        });
        return sendJson(res, 200, snap);
      }

      if (method === 'POST' && action === 'settings') {
        const body = await readBody(req);
        const snap = await manager.updateSettings(engineId, body as EngineSettingsPatch);
        return sendJson(res, 200, snap);
      }

      if (method === 'POST' && action === 'exit-all') {
        const result = await manager.exitAllForEngine(engineId, `TAB_EXIT_ALL_${engineId.toUpperCase()}`);
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (method === 'POST' && action === 'positions/exit') {
        const body = await readBody(req);
        const positionId = String(body['positionId'] ?? '');
        if (!positionId) return sendJson(res, 400, { error: 'positionId required' });
        const result = await manager.exitPosition(engineId, positionId);
        return sendJson(res, result.ok ? 200 : 400, result);
      }

      if (method === 'POST' && action === 'positions/modify-sl') {
        const body = await readBody(req);
        const positionId = String(body['positionId'] ?? '');
        const stopLoss = Number(body['stopLoss']);
        if (!positionId || !Number.isFinite(stopLoss) || stopLoss <= 0) {
          return sendJson(res, 400, { error: 'valid positionId and stopLoss required' });
        }
        const result = await manager.modifyStopLoss(engineId, positionId, stopLoss);
        return sendJson(res, result.ok ? 200 : 400, result);
      }
    }

    return sendJson(res, 404, { error: 'not_found', path });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return sendJson(res, 400, { error: msg });
  }
});

server.listen(cfg.TF_ENGINE_PORT, cfg.TF_ENGINE_HOST, () => {
  console.log(`✓ TradeForger 3-Engine Control API listening on http://${cfg.TF_ENGINE_HOST}:${cfg.TF_ENGINE_PORT}`);
  console.log(`✓ Engines ready: Equity (MIS/CNC) · F&O (NFO) · Commodities (MCX) — isolated PAPER/LIVE execution`);
});

async function shutdown(sig: string): Promise<void> {
  console.log(`[engine] shutting down (${sig})...`);
  clearInterval(masterRefreshTimer);
  hub.stop();
  portfolioStream.stop();
  server.close();
  await sql.end({ timeout: 5 });
  process.exit(0);
}

process.on('SIGINT', () => { void shutdown('SIGINT'); });
process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
