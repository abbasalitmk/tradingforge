# TradeForger — Living System Context & Architecture Reference

> **Single Source of Truth** for any human engineer or AI model (Gemini 4 Neon/Carbon/Hydrogen, Claude Code, Cursor) working on TradeForger. Read this file and [`docs/PROJECT_STATUS.md`](./PROJECT_STATUS.md) at the start of every session before touching code.
>
> **Last Updated:** 2026-12-01 22:05 IST · **Active Stage:** All Stages 0–5 Complete & Verified (`tsc`: 0 errors · Vitest: `42/42` files, `703/703` tests · `build:web`: PASS)

---

## 1. Current Repository Reality vs. Clean Target Architecture

### 1.1 Verified Current Stack (As Audited 2026-12-01)
- **Runtime:** Node.js `>=22` (ESM, `--experimental-strip-types` native TypeScript execution, `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, `verbatimModuleSyntax: true`).
- **Backend Control Server:** Raw **`node:http`** (`apps/engine/src/main.ts:1,2345`, port `4000`, Bearer token auth via `TF_ENGINE_TOKEN`). **No Express dependency is installed anywhere in the repo.**
- **Frontend & Auth Control Plane:** **Next.js `16.3.5`** + **React `19.3.0`** App Router (`apps/web/`, `output: 'standalone'`, port `3000`, `src/proxy.ts` HTTP Basic Auth gate, plain CSS + inline styles, zero charting/icon libraries installed).
- **Database:** PostgreSQL `17-alpine` via raw `postgres` tagged templates (`packages/db/`, 13 SQL migrations, tamper-evident SHA-256 `audit_log` chain with 1,339 verified rows in production).
- **Deployment:** Docker Compose (`postgres`, `engine`, `web`, `caddy`) on Hostinger VPS (`189.72.158.175`) via `scripts/deploy-hostinger.sh`.
- **Current Test Baseline:** `npm run typecheck` (0 errors), `npm test` (`40/40` Vitest files, `718/718` tests passing), `npm run build:web` (passing).

### 1.2 Clean Target Repo Map (Post-Stage 1 Refactor)
Flattened npm-workspace monorepo preserving Node 22 TypeScript, Vitest, Next.js 16 standalone build, and Docker Compose deployment:

```text
tradeforger/
├── docs/
│   ├── PROJECT_STATUS.md              # Live stage/task tracker, blockers, changelog, NEXT_HANDOFF
│   └── SYSTEM_CONTEXT.md              # This file — architecture, schemas, registries, pruning log
├── core/                              # Shared zero-duplication infrastructure (@tradeforger/core)
│   ├── auth/                          # Reused Upstox OAuth + TokenStore + DB/disk persistence + /hooks/token
│   ├── upstox/                        # Single UpstoxHttp + UpstoxClient (v2/v3 REST + HFT base + MCX endpoints)
│   ├── transport/
│   │   ├── market-data-hub.ts         # 1 shared WS v3 + ref-counted cap manager + automatic batched HTTP fallback
│   │   ├── portfolio-stream.ts        # 1 shared Portfolio WS v2 + automatic HTTP order/position polling fallback
│   │   ├── rest-rate-limiter.ts       # Shared 25/s, 300/min, 1400/30m ceiling (under Upstox 50/500/2000)
│   │   └── order-rate-limiter.ts      # Shared SEBI 7/s, 400/min, 1600/30m token bucket + OTR + tag/X-Algo-Name
│   ├── engine/
│   │   ├── engine-manager.ts          # Orchestrates 3 independent concurrent engines with error isolation
│   │   ├── engine-runtime.ts          # Reusable lifecycle (STOPPED|RUNNING|PAUSED|HALTED_DRAWDOWN) + hot reload
│   │   ├── execution-gate.ts          # Hard (engineId, mode) isolation boundary + broker adapters (Paper/Upstox)
│   │   └── control-server.ts          # Engine-scoped HTTP control API (/engines/:engine/*, /transport/*, /kill/live)
│   ├── db/
│   │   ├── client.ts                  # Postgres pool + migrations runner
│   │   ├── settings-repo.ts           # Typed repositories for settings_equity, settings_fno, settings_commodities
│   │   ├── ledger-repo.ts             # Partitioned queries across 6 ledgers (equity/fno/mcx × paper/live)
│   │   ├── audit.ts                   # Backward-compatible SHA-256 hash-chained audit_log with engine+ledger
│   │   └── migrations/                # Append-only SQL migrations (0001..0013 preserved + 0014_multi_engine.sql)
│   ├── indicators/                    # Single canonical indicator library (EMA, SMA, ATR, ADX, RSI, ST, BB, KC,
│   │                                  # Donchian, Ichimoku, CPR, VWAP±SD, RVOL/ToD-RVOL, OBV, ORB, Swings, Gap%)
│   ├── charges/                       # Single canonical statutory charge calculator (EQ MIS/CNC, NFO FUT/OPT, MCX FUT/OPT)
│   ├── clock/                         # Exchange-aware session clocks (NSE 09:15–15:30, MCX 09:00–23:30/23:55 DST)
│   ├── risk/                          # Shared ATR/lot/freeze sizing primitives + per-ledger circuit breakers
│   ├── data/                          # Shared CandleAggregator, backfill, 5m→15m resampler, candle merger
│   └── ai/                            # Local 0ms quant consensus + optional LLM confirmation (deduplicated)
├── engines/
│   ├── equity/                        # Engine 1: NSE Equity Intraday (MIS) & Swing (CNC)
│   │   ├── engine.ts                  # Concurrent EquityEngine (independent mode, settings, ledger, watchlist)
│   │   ├── risk.ts                    # Equity risk rules, 15:05 MIS square-off, CNC overnight/gap persistence
│   │   ├── universe.ts                # NSE dynamic 3-bucket stock discovery (Fresh Movers / Coils / Pullbacks)
│   │   └── strategies/                # All NSE Intraday MIS & Swing CNC strategies + ensemble
│   ├── fno/                           # Engine 2: NSE Futures & Options (NFO)
│   │   ├── engine.ts                  # Concurrent FnoEngine (independent mode, settings, ledger, underlyings)
│   │   ├── contracts.ts               # Dynamic NSE.json.gz loader, lot sizes, monthly freeze quantities, T-5 stock block
│   │   ├── chain.ts                   # Live option chain analytics, 15m rolling delta ring buffer, BSM repricing
│   │   ├── risk.ts                    # F&O risk, slice:true exits, expiry cutoff, spread/OI/IV/theta guards
│   │   └── strategies/                # F&O strategies (OI_WALL, GAMMA_WALL, VWAP_OI, ORB_STRADDLE + index triggers)
│   └── commodities/                   # Engine 3: MCX Commodities (NEW)
│       ├── engine.ts                  # Concurrent CommoditiesEngine (independent mode, settings, ledger)
│       ├── contracts.ts               # Daily MCX.json.gz + /v2/instruments/search + multiplier & T-5 auto-rollover
│       ├── market-hours.ts            # Upstox /v2/market/status/MCX + timings/{date} + holidays + 23:30/23:55 DST
│       ├── executor.ts                # CommodityOrderExecutor interface + Upstox HFT v3 + UDAPI1161/1250 fallback
│       ├── paper-broker.ts            # Multiplier-aware MCX paper simulator (₹1L default, bid/ask+tick slippage, CTT)
│       ├── risk.ts                    # MCXRiskManager (zero-lot reject, 1.5% bucket caps, dual session, EIA/US news, 23:10 kill)
│       └── strategies/                # 6 closed-candle MCX strategies
├── web/                               # Clean Minimalist Institutional Frontend (Next.js 16 standalone)
│   ├── theme/tokens.css               # Institutional dark-first design tokens + tabular-nums rules
│   ├── src/proxy.ts                   # Kept: Next.js 16 HTTP Basic Auth gate (constant-time SHA-256)
│   ├── src/lib/{env,engine,secret,schemas}.ts  # Kept: thin control-plane relay & Zod validation
│   ├── src/components/ui/             # 9 shared primitives (ModeSwitch, EngineRunToggle, KpiStrip, DataTable, etc.)
│   ├── src/components/layout/         # 56px Global Top Bar (3 tabs + live badges + WS/HTTP pill + Kill All Live)
│   ├── src/components/workspace/      # Shared 3-zone tab skeleton (KPI strip, Chart+Strategies+Watchlist, Activity table)
│   └── src/app/
│       ├── api/auth/callback/route.ts # Kept: Upstox OAuth redirect relay to engine /auth/exchange
│       ├── api/webhooks/upstox/**     # Kept: Order & Token webhook receivers (timingSafeEqual path secret)
│       ├── api/proxy/[...path]/route.ts # Updated: clean allowlist for 3-engine control API
│       ├── api/health/route.ts        # Kept: web control-plane liveness
│       └── page.tsx                   # Clean 3-tab shell (Intraday & Swing | F&O | Commodities)
└── scripts/
    └── deploy-hostinger.sh            # Updated: aware of both NSE & MCX active trading hours
```

*(Note: Pending Stage 0 Decision D1, workspace package names `@tradeforger/*` can map directly to `core/`, `engines/*`, and `web/` in root `package.json` `workspaces`, `tsconfig.json`, `vitest.config.ts`, `Dockerfile.engine`, and `Dockerfile.web`.)*

---

## 2. Existing Upstox Auth & Token Layer Contract (STRICT REUSE)

**Rule:** Do NOT build duplicate OAuth or token-storage flows. All 3 engines (`equity`, `fno`, `commodities`) MUST consume one shared `TokenStore` + `UpstoxHttp` instance.

### 2.1 Existing Files & Exported Interfaces

| File | Exported Symbols / Handlers | Role & Exact Behavior |
|---|---|---|
| `packages/upstox/src/tokens.ts` | `TokenStore`, `TokenSet`, `nextTokenExpiry(from: Date)` | Two-plane token holder: `trading()` fails closed at next **03:30 IST** (`nextTokenExpiry`); `data()` holds long-lived `UPSTOX_ANALYTICS_TOKEN`; `setTrading(token)`, `clearTrading()`, `expiresWithin(ms)`. |
| `packages/upstox/src/http.ts` | `TokenSource`, `UpstoxHttp`, `HttpOptions`, `LIVE_BASE`, `HFT_BASE` | Injects `accept: application/json`, `authorization: Bearer <token>`, `content-type: application/json`. `plane: 'data'` resolves `tokens.data() ?? tokens.trading()`; `plane: 'trading'` requires `tokens.trading()` only. Classifies `UDAPI100016`/HTTP `401` as `TOKEN_INVALID` and `UDAPI1221` as `STATIC_IP_REQUIRED`. |
| `packages/upstox/src/client.ts` | `UpstoxClient` (`exchangeToken`, `profile`, `marketFeedUrl`, `portfolioFeedUrl`, `ltp`, `quotes`, `historicalCandles`, `intradayCandles`, `optionChain`, `searchInstruments`, `fundsSummary`, `positions`, `orderBook`, `margin`, `placeOrder`, `modifyOrder`, `cancelOrder`, `placeGtt`, `cancelGtt`, `getGtt`, `exitAllPositions`, `killSwitch`) | All Upstox v2/v3 REST endpoints. `exchangeToken` POSTs `application/x-www-form-urlencoded` to `/v2/login/authorization/token`. |
| `apps/engine/src/config.ts` | `loadConfig()`, `EngineConfig` (`:102-142`) | Loads `.env`, `.env.local`, `.secrets.local`, `process.env`; normalizes `UPSTOCK_*` typos into `UPSTOX_API_KEY`, `UPSTOX_API_SECRET`, `UPSTOX_ANALYTICS_TOKEN`, `UPSTOX_ACCESS_TOKEN`. |
| `apps/engine/src/main.ts` | `jwtExpiryMs()` (`:60-67`), `loadPersistedTradingToken()` / `persistTradingToken()` (`:69-93`), `loginUrl()` (`:2302-2303`), `POST /auth/exchange` (`:2582-2599`), `GET /auth/status` (`:2450-2457`) | Boot prefers unexpired `UPSTOX_ACCESS_TOKEN` JWT over disk `/app/data/trading_token.json`; `/auth/exchange` saves token to `TokenStore` + disk + `TOKEN_REFRESH` audit log and reconnects feeds. |
| `apps/web/src/app/api/auth/callback/route.ts` | `GET /api/auth/callback` (`:39-62`) | Receives Upstox OAuth `?code=&state=`, relays `{ code, state, redirectUri }` to engine `POST /auth/exchange` via `relayToEngine()`, redirects to `/?auth=ok\|error\|engine_unreachable`. |
| `apps/web/src/app/api/webhooks/upstox/token/[secret]/route.ts` | `POST /api/webhooks/upstox/token/[secret]` (`:25-56`) | Validates path secret via `secretMatches()` (`timingSafeEqual`), validates Zod `tokenNotification`, relays to engine `POST /hooks/token`. |
| `apps/web/src/app/api/webhooks/upstox/order/[secret]/route.ts` | `POST /api/webhooks/upstox/order/[secret]` (`:25-69`) | Constant-time path secret check, validates order/GTT webhook shape, relays untrusted hint to engine `POST /hooks/order`. |
| `apps/web/src/proxy.ts` | Next.js 16 `proxy()` (`:69-91`) | HTTP Basic Auth (`TF_DASHBOARD_USER` / `TF_DASHBOARD_PASSWORD`, SHA-256 constant-time, fail-closed `503` in prod). |

### 2.2 Auth & Token Bugs/Gaps Found in Stage 0 (To Fix in Stage 1 While Reusing)
1. **Unwired `/hooks/token` (`apps/engine/src/main.ts:3044-3050`):** Currently falls through to `/hooks/order` and discards `payload.access_token`. Stage 1 will validate incoming tokens against `client.profile()` before updating `TokenStore`, persisting (`0o600` + Postgres backup), and reconnecting streams.
2. **Stuck `portfolioFeedStarted` flag (`apps/engine/src/main.ts:672-681`):** Blocks `PortfolioFeed` from reconnecting after OAuth re-auth if started earlier with an expired token. Fixed by `PortfolioStreamManager.reconnect()`.
3. **Missing OAuth `state` CSRF token (`main.ts:2302`, `2582`) & `exchangeToken` timeout (`client.ts:84`):** Add short-lived nonce verification and `AbortController` timeout on token exchange.
4. **Eliminate competing web-tier `UpstoxClient` (`apps/web/src/lib/market/index.ts:28-68`):** Deleting `apps/web/src/lib/market/**` guarantees only ONE `UpstoxClient` + ONE `TokenStore` exists for the entire platform.

---

## 3. Global State & Hardcoded NSE Blocker Inventory (To Eliminate in Stage 1–2)

Every verified single-tenant variable that currently prevents simultaneous mixed-mode 3-engine execution:

| Category | Exact File & Lines | Current Global / Hardcoded Blocker | Stage 1–2 Isolated Replacement |
|---|---|---|---|
| **Global Mode & Arm** | `apps/engine/src/config.ts:8-9`, `main.ts:153,157-161,189` | Single `TF_MODE`, `state.arm`, `currentMode()` consulted in 20+ places. | Remove global mode; each engine owns `EngineModeState` (`mode: 'PAPER' \| 'LIVE'`, `armedUntilMs`, `armedBy`) persisted in `settings_{equity,fno,commodities}`. |
| **Global Settings & Sizing** | `config.ts:11-16,47-54`, `main.ts:163-181,285,369,2111` | Single `state.auto`, `state.sizingMode`, `budget`, `riskPct`, `settingsStore` key `'settings'`. | 3 dedicated settings stores (`settings_equity`, `settings_fno`, `settings_commodities`) with independent hot-reloadable config & sizing. |
| **Shared Broker & 2 Ledgers** | `main.ts:372-390`, `trader.ts:8,164-176,260-284` | Single `Trader`, single `active` broker, `Segment = 'EQ'\|'FO'`, only 2 ledgers (`PAPER`, `UPSTOX`). Equity losses trip F&O breakers; single `queue` mutex serializes all engines. | 3 independent `EngineRuntime` instances, each with its own `PaperBroker`, segment-scoped `UpstoxBroker`, dedicated `Ledger` (`equity_paper`..`mcx_live`), and independent execution queue. |
| **Global Halt, Orphan & Cooldown** | `main.ts:182,487,536,695-700,1709,2854,2880` | Single `state.manualHalt`, `reconcileDivergence`, `acting` mutex (blocks all engines during 4s AI review!), `lastExitAt`, `hasOrphan()`. | Scope `manualHalt`, `reconcileDivergence`, `acting`, `lastExitAt`, and `hasOrphan()` per `(engineId, mode)`. Global `Kill All Live` only halts LIVE engines. |
| **Global Capital Pool & Account** | `main.ts:399-451` | Single `account` (`capitalPaise`/`availablePaise`), single `exposureRoomPaise()`. | Split SEC (`NSE_EQ`/`NSE_FO`) vs COM (`MCX_FO`) margins via Upstox funds API + per-engine `capitalLimitPaise` budget allocation. |
| **Global Account Exit Blast** | `packages/broker/src/upstox.ts:417-436`, `client.ts:370-374` | `exitAllPositions()` sends `POST /v2/order/positions/exit` with `{}` — liquidates EVERY segment on the account! | Pass `?segment=NSE_EQ\|NSE_FO\|MCX_FO` (and engine-owned positions filter) so tab-level `Exit All [Segment]` NEVER touches other engines. |
| **Hardcoded ₹0.05 Tick Size** | `packages/broker/src/upstox.ts:177-181` | `Math.round(paiseVal / 5) * 5` breaks MCX (`₹1.00`, `₹0.10`) and sub-₹100 NSE (`₹0.01`). | Pass explicit `tickSizePaise` per contract from instrument master. |
| **Global Tick Staleness & Timers** | `main.ts:184-185,1948,1971-2036` | Single `state.lastTickMs` and NSE-only `09:15–15:30` timer gates (shuts off polling at `15:45`, blinding MCX evening session!). | Per-exchange (`NSE` / `MCX`) tick freshness tracking inside `MarketDataHub` + exchange-aware session clocks. |
| **Hardcoded NSE Session Clock** | `core/clock.ts:63-144`, `safety/mode.ts:35-44`, `safety/breakers.ts:129,155-179`, `trader.ts:606-610`, `live.ts:1360`, `killswitch.ts:44`, `scripts/deploy-hostinger.sh:29` | Hardcodes `09:15–15:30`, `15:05` square-off, `armUntilSessionEnd` at `15:30`, `killswitch` omits `MCX_FO`. | Abstract `ExchangeSession` (`NSE_SESSION`, `MCX_SESSION` with dynamic `23:30`/`23:55` DST) injected per engine; include `MCX_FO` in kill switch. |
| **Global DB Constraints** | `0001_foundation.sql:97-99`, `0004_research_registry.sql:39` | `idx_positions_one_open_per_instrument (instrument_key)` blocks same symbol in Paper+Live simultaneously; `trade_log.segment` rejects `'MCX'`. | Forward migration `0014`: replace unique index with `(ledger, instrument_key)` and expand `segment` to `('EQ','FO','MCX')`. |

---

## 4. Resilient Hybrid Transport & Rate-Limiter Contracts

### 4.1 `MarketDataHub` (`core/transport/market-data-hub.ts`)
- **Single Shared WebSocket v3 Connection:** Opens at most **1** Market Data Feed v3 socket across all 3 engines (Upstox Standard limit = 2 connections/user, leaving 1 slot spare). Before every connect/reconnect, fetches a fresh single-use `authorized_redirect_uri` via `GET /v3/feed/market-data-feed/authorize` with `ws` `followRedirects: true`.
- **Protobuf Decode Fixes (Fixing Stage 0 Bugs in `packages/feed/src/market.ts`):**
  - Pass `enums: String` to `FeedResponse.toObject()` so `msg.type` decodes cleanly (`'initial_feed' | 'live_feed' | 'market_info'`).
  - Decode `ltpc`, `fullFeed.marketFF`, `fullFeed.indexFF`, AND `firstLevelWithGreeks` (preserving `ltp`, `ltq`, `volume`, `close`, `bid`, `ask`, `bidQty`, `askQty`, `oi`, `iv`, `delta`, `gamma`, `theta`, `vega`, `atp`, `ts`).
- **Normalized Tick Event Schema (Identical Across WS and HTTP Fallback):**
  ```ts
  export interface NormalizedTick {
    instrumentKey: string;
    exchange: 'NSE' | 'NFO' | 'MCX';
    ltp: number;              // rupees
    ltq?: number;
    volume?: number;
    close?: number;           // previous close
    bid?: number;
    ask?: number;
    bidQty?: number;
    askQty?: number;
    oi?: number;
    iv?: number;
    delta?: number;
    gamma?: number;
    theta?: number;
    vega?: number;
    ts: number;               // epoch ms
    source: 'WS' | 'HTTP_POLLING';
  }
  ```
- **Ref-Counted Subscription Budget Manager:**
  - API: `subscribe(engineId, keys, mode: 'ltpc' | 'full' | 'option_greeks', priority: 'ACTIVE' | 'WATCHLIST')` and `unsubscribe(engineId, keys)`.
  - Deduplicates overlapping symbols across engines; arbitrates highest required mode (`full` > `option_greeks` > `ltpc`) and uses Upstox `change_mode` when upgrading/downgrading; unsubscribes when ref-count hits `0`.
  - **Configurable Plan Caps (`STANDARD` default vs `UPSTOX_PLUS`):**
    - `STANDARD` single-mode ceilings: `ltpc <= 4500`, `option_greeks <= 2500`, `full <= 1800`.
    - Mixed-mode safety ceiling: `<= 1500` per category when combining modes on one socket.
    - **Overflow Routing:** Keep `ACTIVE` (open positions + executing strategy symbols) pinned to WS; automatically route overflow `WATCHLIST` keys to batched HTTP polling.
- **Transport State Machine (`WS_CONNECTING` ↔ `WS_LIVE` ↔ `HTTP_POLLING`):**
  - **Failover Triggers (`WS` → `HTTP_POLLING`):**
    1. **3 consecutive WS connection failures/drops** (or HTTP `403` connection cap error).
    2. **Stale-Tick Watchdog:** Zero ticks received for `> 10 seconds` during active NSE or MCX market hours while active subscriptions exist.
    3. **Manual Override:** User toggles `Force HTTP Fallback Mode` from Diagnostics/Top Bar popover.
  - **Batched HTTP Poller (Merging All 3 Engines into Single Bulk Calls):**
    - Full quotes (`full` keys): `GET /v3/market-quote/quotes` (fallback `/v2/market-quote/quotes`), **max 500 keys/call**.
    - Lightweight LTP (`ltpc` keys): `GET /v3/market-quote/ltp`, **max 500 keys/call**.
    - OHLC sync: `GET /v3/market-quote/ohlc`, **max 500 keys/call**.
    - Option Greeks (`option_greeks` keys): `GET /v3/market-quote/option-greek`, **max 50 keys/call**.
    - **Adaptive Cadence:** `2.5s–3.0s` while any engine is `RUNNING` (~600–720 req/30 min for 1 batched call), slows to `10s` when all engines are paused/idle, and pauses outside active NSE+MCX market hours.
    - **`429 UDAPI10005` Backoff Guard:** Immediately halts non-critical polls, doubles poll interval with jitter (up to 30s), emits warning event, and recovers gradually only after the window clears.
  - **Automatic WS Recovery (`HTTP_POLLING` → `WS_LIVE`):**
    - Unless manually pinned, runs a background WS health probe with exponential backoff (`60s → 120s → 300s`).
    - Shadow-verifies fresh WS ticks for **10 continuous seconds** with deduplication by `(instrumentKey, ts, ltp)` before switching transport back to `WS_LIVE` and stopping HTTP polling (zero duplicate ticks or broken candles).

### 4.2 `PortfolioStreamManager` (`core/transport/portfolio-stream.ts`)
- Opens **1 shared Portfolio Stream WebSocket** (`GET /v2/feed/portfolio-stream-feed/authorize?update_types=order,gtt_order,position,holding`), hardened with epoch guards, `detachSocket`, `isConnected`, `reconnect()` on token refresh, and typed routing for `order`, `gtt_order`, `position`, and `holding` updates.
- **Automatic HTTP Fallback:** If WS is unavailable/disconnected or stale, automatically polls `GET /v2/order/retrieve-all` + `GET /v2/portfolio/short-term-positions` (and `GET /v3/order/gtt` when GTT brackets exist) every **3–5s** while any LIVE order is open/pending, relaxing to **15s** when idle. Routes updates strictly to the owning `(engineId, 'LIVE')` broker/ledger.

### 4.3 `RestRateLimiter`, `OrderRateLimiter` & Hard `(engineId, mode)` Gate
- **`RestRateLimiter` (`core/transport/rest-rate-limiter.ts`):** Shared across all 3 engines + HTTP fallback poller. Safe internal ceilings: **`25 req/sec` · `300 req/min` · `1,400 req/30 min`** (strictly under Upstox `50/s · 500/m · 2,000/30m`). Historical/chain sub-pool capped at `10/s · 200/m · 900/30m`.
- **`OrderRateLimiter` (`core/transport/order-rate-limiter.ts`):** Single shared token-bucket queue across all `LIVE` order mutations (`Place`, `Modify`, `Cancel`, `Multi-Order`, `GTT`, `Exit`) from all 3 engines:
  - Safe internal ceilings: **`7 req/sec` · `400 req/min` · `1,600 req/30 min`** (strictly under Upstox/SEBI `10/s · 500/m · 2,000/30m`).
  - Tracks live Order-to-Trade Ratio (**OTR**), exposes real-time gauge (`x/10 req/s`) to the Global Top Bar, and attaches mandatory strategy `tag` + `X-Algo-Name` header.
- **Hard Mode Isolation Gate (`core/engine/execution-gate.ts`):**
  - Every order payload MUST carry `{ engineId: 'equity' | 'fno' | 'commodities', mode: 'PAPER' | 'LIVE', strategyId: string, ledger: LedgerId }`.
  - The Live `UpstoxBroker` boundary executes an unconditional structural assertion:
    ```ts
    if (req.mode !== 'LIVE' || !req.ledger.endsWith('_live') || this.engineMode() !== 'LIVE') {
      throw new ModeIsolationViolationError(req.engineId, req.mode, req.ledger);
    }
    ```
  - Paper brokers hold **zero** Upstox HTTP/token references; Live brokers reject any non-`LIVE` payload — making Paper-to-Live leakage structurally impossible.
  - **Safe `PAPER ↔ LIVE` Switching:** Switching to `LIVE` requires a 2-step confirmation modal. If open positions exist in the previous mode, they remain tracked and exitable in their original ledger (or user chooses explicit "Close open positions before switching") while all new signals route exclusively to the new mode — zero side-effects on the other two engines.

---

## 5. Exact Database Schemas (3 Settings Stores + 6 Partitioned Ledgers)

### 5.1 Three Independent Settings Stores (`settings_equity`, `settings_fno`, `settings_commodities`)
Forward migration `0014_multi_engine_ledgers.sql` creates 3 single-row typed tables (strictly isolated; hot-reloadable per engine without touching the other two):

```sql
-- Identical isolation contract across settings_equity, settings_fno, settings_commodities
CREATE TABLE IF NOT EXISTS settings_equity (
  id                       SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  mode                     TEXT NOT NULL DEFAULT 'PAPER' CHECK (mode IN ('PAPER', 'LIVE')),
  is_running               BOOLEAN NOT NULL DEFAULT FALSE,
  status                   TEXT NOT NULL DEFAULT 'STOPPED'
                           CHECK (status IN ('STOPPED', 'RUNNING', 'PAUSED', 'HALTED_DRAWDOWN')),
  armed_until_ms           BIGINT,
  armed_by                 TEXT,
  paper_capital_paise      BIGINT NOT NULL DEFAULT 50000000,     -- ₹5,00,000
  live_capital_limit_paise BIGINT NOT NULL DEFAULT 10000000,     -- ₹1,00,000
  risk_per_trade_pct       DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  daily_loss_limit_pct     DOUBLE PRECISION NOT NULL DEFAULT 3.0,
  max_trades_per_day       INTEGER NOT NULL DEFAULT 10,
  max_concurrent_positions INTEGER NOT NULL DEFAULT 4,
  cooldown_after_loss_min  INTEGER NOT NULL DEFAULT 15,
  max_spread_pct           DOUBLE PRECISION NOT NULL DEFAULT 0.5,
  max_slippage_pct         DOUBLE PRECISION NOT NULL DEFAULT 0.3,
  order_type               TEXT NOT NULL DEFAULT 'MARKETABLE_LIMIT'
                           CHECK (order_type IN ('MARKETABLE_LIMIT', 'MARKET')),
  limit_tick_buffer        INTEGER NOT NULL DEFAULT 2,
  session_config           JSONB NOT NULL DEFAULT '{}'::jsonb,   -- entry windows, squareOffIst, news blackouts
  watchlist                JSONB NOT NULL DEFAULT '[]'::jsonb,   -- segment-scoped symbols/underlyings
  strategies               JSONB NOT NULL DEFAULT '{}'::jsonb,   -- { [strategyId]: { enabled, timeframe, params } }
  segment_config           JSONB NOT NULL DEFAULT '{}'::jsonb,   -- Equity: MIS/CNC toggles, autoUniverse, price bounds
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- settings_fno: identical columns, segment_config holds underlyings, minDte, maxLots, timeStopMin, stockExpiryBlock, freezeSlice
-- settings_commodities: identical columns, paper_capital_paise DEFAULT 10000000 (₹1,00,000), daily_loss_limit_pct DEFAULT 2.5,
--   max_concurrent_positions DEFAULT 3, max_trades_per_day DEFAULT 6, cooldown_after_loss_min DEFAULT 60,
--   max_spread_pct DEFAULT 1.5, segment_config holds bullish/energy 1.5% caps, rolloverDays=5, newsBlackouts, dstCloseOverride
```

### 5.2 Six Partitioned DB Ledgers (`equity_paper`, `equity_live`, `fno_paper`, `fno_live`, `mcx_paper`, `mcx_live`)

Canonical ledger domain:
`LedgerId = 'equity_paper' | 'equity_live' | 'fno_paper' | 'fno_live' | 'mcx_paper' | 'mcx_live'`

1. **`positions` table upgrade (zero-downtime migration):**
   - Add `engine TEXT CHECK (engine IN ('equity', 'fno', 'commodities'))` and `ledger TEXT CHECK (ledger IN (...6 ledgers...))`.
   - Backfill existing rows cleanly from `(snapshot->>'segment', broker)` (`EQ`/`PAPER`→`equity_paper`, `EQ`/`UPSTOX`→`equity_live`, `FO`/`PAPER`→`fno_paper`, `FO`/`UPSTOX`→`fno_live`), then apply `NOT NULL`.
   - **Drop global `idx_positions_one_open_per_instrument`** and replace with:
     ```sql
     CREATE UNIQUE INDEX idx_positions_one_open_per_ledger_instrument
       ON positions (ledger, instrument_key)
       WHERE state NOT IN ('CLOSED', 'REJECTED', 'CANCELLED');
     ```
   - Add `(ledger, state)` and `(ledger, opened_at DESC)` indexes.
2. **`trade_log` table upgrade:**
   - Widen `segment` CHECK to `('EQ', 'FO', 'MCX')`.
   - Add `engine` and `ledger` (`NOT NULL`, 6-ledger CHECK), backfilled from existing `(segment, mode)`.
   - Add `charges_breakdown JSONB`, `qty_multiplier DOUBLE PRECISION DEFAULT 1`, and indexes `(ledger, exit_time DESC)` and `(ledger, strategy_id, exit_time DESC)`.
3. **`ledger_orders` & `ledger_rejections` tables (new, ledger-partitioned):**
   - `ledger_orders (id, ledger, engine, position_id, strategy_id, broker_order_id, instrument_key, side, order_type, product, qty, lots, price_paise, fill_price_paise, status, tag, charges_paise, created_at, updated_at)` — powers Zone 3 **Orders** tab cleanly per `(engine, mode)`.
   - `ledger_rejections (id, ledger, engine, strategy_id, symbol, reason_code, detail, created_at)` — powers Zone 3 **Risk Rejections** tab with concise reason chips (`RISK_EXCEEDS_1_LOT`, `CORR_BUCKET_CAP`, `EIA_BLACKOUT`, `SPREAD_WIDE`, `T5_ROLLOVER`, etc.).
4. **`risk_days` table upgrade (repurposed from dead single-tenant table):**
   - Recreate PK as `(ledger, trade_date)` tracking `realised_pnl_paise`, `charges_paise`, `orders_count`, `trades_count`, `consecutive_losses`, `cooldown_until_ms`, `halted`, `halt_reason` — surviving engine restarts independently per ledger.
5. **`audit_log` backward-compatible hash-chain extension (ZERO mutation of existing 1,339 rows):**
   - `ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS ledger TEXT CHECK (ledger IS NULL OR ledger IN (...6 ledgers...));`
   - `ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS engine TEXT CHECK (engine IS NULL OR engine IN ('equity','fno','commodities','system'));`
   - Update `audit_log_chain()` and `verify_audit_chain()` to append `COALESCE(ledger, '') || COALESCE(engine, '')` to the SHA-256 preimage. For all historical rows (`NULL`), `COALESCE` emits `''`, keeping the hash byte-for-byte identical while cryptographically sealing `engine` + `ledger` on every new row.

---

## 6. Strategy, MCX Contract & Risk Registry

### 6.1 Engine 1 (`Equity`: NSE Intraday MIS & Swing CNC) — Preserved Strategies
*(All existing core trading math, session cutoffs, drawdown circuit breakers, and SEBI/NSE compliance rules preserved verbatim.)*

| Group | Strategy IDs | TF | Product | Core Risk & Exit Rules |
|---|---|---|---|---|
| **Intraday Breakout / Trend (5m)** | `ORB_SUPERTREND`, `VWAP_PULLBACK`, `SUPERTREND_MOMENTUM`, `BB_SQUEEZE_BREAKOUT`, `GMMA_TREND`, `SMC_STRUCTURE`, `TECHNICAL_COMPOSITE`, `GAP_AND_GO`, `EMA_CROSS_9_21`, `PDH_PDL_CPR` | `5m` | MIS (`I`) | IST entry window `09:20–14:45` (LIVE prime `09:30–11:30`, `13:30–14:45`); ATR-clamped stops (`minStopPct = 1%`), structure/remaining-move target restatement (`1.8R`–`2.0R`), cancel pending `15:00`, auto square-off `15:05 IST`. |
| **Intraday Reversion / Trap (5m)** | `BB_RSI_REVERSION`, `FAILED_BREAKOUT_TRAP` | `5m` | MIS (`I`) | Counter-trend (`CT`), VWAP / `2.0R` target, ADX range filter, `15:05 IST` auto square-off. |
| **Intraday Institutional (15m)** | `ORB_SUPERTREND_15M`, `PDH_PDL_CPR_15M`, `EMA_CROSS_9_21_15M`, `SMC_STRUCTURE_15M`, `RS_VWAP_PULLBACK_15M`, `NR7_INSIDE_DAY_15M`, `GAP_PULLBACK_15M`, `AFTERNOON_BOX_15M`, `VWAP_SD_REVERSION_15M` | `15m` | MIS (`I`) | Deduplicated vs 5m twins in ensemble; `AFTERNOON_BOX_15M` scoped `13:15–14:45`; `NR7_INSIDE_DAY_15M` daily `higherTf` wired in both live & backtest; `15:05 IST` square-off. |
| **Swing Positional (1d CNC)** | `EMA_TREND_SWING`, `RSI_MEAN_REVERSION`, `DONCHIAN_BREAKOUT`, `ICHIMOKU_CLOUD`, `CANDLESTICK_PATTERNS`, `VCP_BREAKOUT_SWING`, `POCKET_PIVOT_SWING`, `EPISODIC_PIVOT_SWING`, `DARVAS_CHANDELIER_SWING` | `1d` | CNC (`D`) | **Long-only** (`BUY`); `2.0–2.8×ATR` stop; `1.6R–3.5R` target; multi-day overnight/gap persistence; exempt from intraday session caps. |
| **Rejected / Disabled Default** | `HOLY_GRAIL_15M`, `INSIDE_BAR_15M` *(DB migrations 0012–0013)* | `15m` | MIS (`I`) | Disabled by default (or pruned pending Decision D5). |

### 6.2 Engine 2 (`F&O`: NSE Futures & Options) — Preserved Strategies & Guardrails
- **Native F&O Strategies (4):** `OI_WALL_REVERSAL` (`5m`, CT), `GAMMA_WALL_BREAKOUT_FNO` (`5m`), `VWAP_OI_TREND_FNO` (`15m`), `ORB_STRADDLE_OPT_FNO` (`15m`), plus optional index/stock F&O triggers from approved 5m/15m intraday setups.
- **Guardrails:** Dynamic `NSE.json.gz` loader (`lot_size`, `freeze_quantity`, `tick_size`), automatic `slice: true` on exits/slicing above freeze quantity, weekly/monthly expiry resolution (`minDte >= 1` index, `minDte >= 5` stock F&O physical-settlement week block), BSM option repricing with 2h theta + `-0.5%` IV crush stress, spread `<= 3%`, OI `>= 5%` local max, IV `<= 60%`, `|theta| <= 12%/day`, `30 min` losing/flat `TIME_STOP`, expiry-day auto-exit cutoff, and `15:05 IST` MIS square-off.

### 6.3 Engine 3 (`Commodities`: NEW MCX Module via Upstox v2/v3)

#### A. MCX Contract Multiplier & Spec Registry (Dynamic `MCX.json.gz` + Verified Defaults)
| Symbol | Bucket | Contract Multiplier (`qty_multiplier`) | Typical Tick Size | Rollover Cutoff |
|---|---|---:|---:|---|
| `GOLDM` | Bullion | **10×** (per 10g quote → 100g lot) | ₹1.00 | `T - 5` trading days |
| `GOLDPETAL` | Bullion | **1×** (1g lot) | ₹1.00 | `T - 5` trading days |
| `SILVERM` | Bullion | **5×** (5kg lot) | ₹1.00 | `T - 5` trading days |
| `SILVERMIC` | Bullion | **1×** (1kg lot) | ₹1.00 | `T - 5` trading days |
| `CRUDEOILM` | Energy | **10×** (10 bbl lot) | ₹1.00 | `T - 5` trading days |
| `NATGASMINI` | Energy | **250×** (250 mmBtu lot) | ₹0.10 | `T - 5` trading days |
| `COPPER` | Base Metal | Dynamic from `MCX.json.gz` (`2500×`) | ₹0.05 | `T - 5` trading days |
| `ZINCMINI` | Base Metal | Dynamic from `MCX.json.gz` (`1000×`) | ₹0.05 | `T - 5` trading days |
| `ALUMINI` | Base Metal | Dynamic from `MCX.json.gz` (`1000×`) | ₹0.05 | `T - 5` trading days |

#### B. `MCXRiskManager` Rules (Enforced Identically in Paper & Live)
1. **Multiplier-Aware ATR Sizing & Zero-Lot Rejection:** `allowedLots = Math.floor((mcxCapital * riskPct) / ((atr * slMult) * qtyMultiplier))`. If `allowedLots < 1` → reject with `RISK_EXCEEDS_1_LOT` (never force 1 lot).
2. **Correlated Bucket Exposure Cap:** Combined open risk across **Bullion** (`GOLDM`/`GOLDPETAL`/`SILVERM`/`SILVERMIC`) ≤ **1.5%** of MCX capital; combined **Energy** (`CRUDEOILM`/`NATGASMINI`) ≤ **1.5%**.
3. **Dual-Session Windows & DST Auto-Square-Off:**
   - `09:00–09:15 IST`: Entries blocked (opening volatility guard).
   - `09:15–16:45 IST` (Asian): Mean-reversion full size; breakout strategies capped at 50% sizing.
   - `17:15–22:45 IST` (London/US Overlap): Full sizing.
   - **Pre-Close Intraday Kill Switch:** `23:10 IST` on `23:30` close days (US summer DST) or `23:35 IST` on `23:55` close days (US winter standard time), dynamically detected via `GET /v2/market/timings/{date}` + `/v2/market/status/MCX` + `/v2/market/holidays`.
4. **US Macro News Blackout:** Configurable calendar blocking entries **20 min before → 10 min after** US CPI, NFP, FOMC (Bullion) and weekly EIA Crude (Wed) / EIA Natural Gas (Thu) releases (Energy).
5. **Pre-Expiry Tender Cutoff (`T - 5`):** Auto-roll contract selection when `days_to_expiry <= 5` trading days; block fresh entries and auto-exit positional futures at `T - 5`.
6. **Spread & Marketable-Limit Execution:** Reject if `(ask - bid) / ltp > 1.5%`; submit marketable `LIMIT` orders **2–3 ticks beyond LTP** (avoiding 0.5% MPP margin lock).
7. **Circuit Breakers:** Hard daily MCX drawdown halt at **2.5%–3.0%**; **60-minute cooldown** after 3 consecutive stop-outs; defaults: `maxConcurrentPositions = 3`, `maxTradesPerDay = 6`.
8. **Live `UDAPI1161`/`UDAPI1250` Graceful Fallback:** `CommodityOrderExecutor` catches Upstox `UDAPI1161`/`UDAPI1250`, stops retries immediately, surfaces a non-blocking banner inside Tab 3 only, and leaves live data, MCX Paper, Equity, and F&O untouched.

#### C. Six MCX Strategies (Closed-Candle Evaluation Only, Independent ON/OFF Toggles)
| # | Strategy ID | TF | Product | Entry / Filter Logic | Stop / Target / Exit |
|---|---|---|---|---|---|
| 1 | `MCX_US_SESSION_ORB` | `5m` + `15m` | Intraday (`I`) | US session ORB (`17:30–18:00` or `18:00–18:30 IST` per DST); 5m breakout + `Vol > 1.5× SMA(20)` + `ADX(14) > 22` + `15m EMA-50` aligned | SL `1.5×ATR`; TP `2.5×ATR`; trail at `+1.0R`; `23:10/23:35` kill |
| 2 | `MCX_VWAP_SUPERTREND_PULLBACK` | `5m` + `15m` | Intraday (`I`) | `15m Supertrend(10,3)` + Session VWAP (anchored `09:00 IST`); 5m pullback to VWAP/`EMA-20` + `RSI(14)` crossing `50` | ATR/VWAP stop; `2.0R` target; `23:10/23:35` kill |
| 3 | `MCX_ASIAN_RANGE_MEAN_REVERSION` | `5m` | Intraday (`I`) | Strictly `09:30–15:30 IST` when `ADX(14) < 20`; fade `BB(20, 2.2)` extremes + `RSI < 28 / > 72` | SL `1.2×ATR`; TP Session VWAP; exit by `16:45 IST` |
| 4 | `MCX_VOLATILITY_SQUEEZE_BREAKOUT` | `5m` / `15m` | Intraday (`I`) | BB-inside-Keltner squeeze (`>= 6` bars) breakout + momentum expansion (strictly blocked during EIA windows) | SL squeeze opposite / `1.5×ATR`; TP `2.2R`; `23:10/23:35` kill |
| 5 | `MCX_SWING_DONCHIAN_ATR` | `1H` / `1D` | Positional (`D`) | 20-period Donchian breakout + `EMA-50 > EMA-200` | `2.5×ATR` Chandelier trail (GTT-synced in Live); mandatory `T - 5` exit |
| 6 | `MCX_OPTIONS_MOMENTUM_SCALPER` | `5m` | Intraday (`I`) | Liquid ATM / 1-ITM option via `/v2/option/chain` (`spread <= 1.5%`, OI filter) on underlying futures VWAP + Supertrend breakout; `premium * qty_multiplier <= available_margin` | Option ATR/premium SL; TP `1.8–2.0R`; time-stop exit |

#### D. Unified Statutory Charge Schedule (`core/charges/`)
| Segment | Brokerage | STT / CTT | Exchange Txn | SEBI | Stamp (Buy) | GST |
|---|---|---|---|---|---|---|
| **NSE Equity Intraday (MIS)** | `min(₹20, 0.06%)`/order | `0.025%` sell | `0.00307%` | `0.0001%` | `0.003%` | `18%` on (brok+exch+SEBI) |
| **NSE Equity Delivery (CNC)** | `min(₹20, 0.06%)`/order | `0.1%` buy+sell | `0.00307%` | `0.0001%` | `0.015%` | `18%` on (brok+exch+SEBI) |
| **NFO Futures** | `₹20`/order | `0.05%` sell | `0.00173%` | `0.0001%` | `0.002%` | `18%` on (brok+exch+SEBI) |
| **NFO Options (Premium)** | `₹20`/order | `0.15%` sell | `0.03503%` | `0.0001%` | `0.003%` | `18%` on (brok+exch+SEBI) |
| **MCX Non-Agri Futures** | `min(₹20, 0.05%)`/order | **CTT `0.01%` sell** | `0.0021%` | `0.0001%` | `0.002%` | `18%` on (brok+exch+SEBI) |
| **MCX Non-Agri Options** | `₹20`/order | **CTT `0.05%` sell** | `0.0418%` | `0.0001%` | `0.003%` | `18%` on (brok+exch+SEBI) |

---

## 7. Institutional Design System Token Contract (`web/theme/tokens.css`)

- **Palette (Dark-First, Zero Gradients, Zero Heavy Shadows, Zero Neon Clutter):**
  - `--bg-canvas: #0B0F14` · `--bg-surface: #11161D` · `--bg-elevated: #161C24`
  - `--border-hairline: #1F2937` (`1px solid`)
  - `--text-primary: #F3F4F6` · `--text-secondary: #9CA3AF` · `--text-muted: #6B7280`
  - `--signal-buy: #10B981` (Profit/Buy) · `--signal-sell: #EF4444` (Loss/Sell/Danger)
  - `--mode-paper: #F59E0B` (Amber badge tint + 2px top accent bar on active Paper tab)
  - `--mode-live: #10B981` / `#EF4444` ring (Crisp `LIVE` pill with pulsing dot + mandatory 2-step confirmation modal)
- **Typography & Precision:** `Inter`, system-ui sans; mandatory `font-variant-numeric: tabular-nums` on every price, PnL, percentage, lot size, multiplier, gauge, and timestamp.
- **9 Reusable Primitives (`web/src/components/ui/`):** `ModeSwitch`, `EngineRunToggle`, `KpiStrip`, `DataTable`, `StatusPill`, `SettingsSlideOver`, `ConfirmModal`, `StrategyRow`, `EmptyState`.
- **Global Top Bar (`56px`):** Brand + 3 Tabs (`Intraday & Swing` | `F&O` | `Commodities`, each displaying independent `LIVE • ON` / `PAPER • ON` / `PAPER • OFF` badge) | Right: Upstox Token Status Pill, Data Transport Pill (`WS Live (N keys)` green vs `HTTP Fallback (2.5s)` amber with Retry/Force popover), SEBI Order-Rate Gauge (`x/10 req/s`), REST 30-min Budget Meter, and compact red `Kill All Live` button (with confirm modal).
- **Identical 3-Zone Workspace Across All 3 Tabs:**
  - **Zone 1:** Tab-scoped `PAPER / LIVE` switch, `Start / Pause`, `Exit All [Segment]`, 5 KPIs (`Capital/Margin`, `Net PnL`, `Realized / Unrealized`, `Charges`, `Daily Drawdown Meter`), and `Settings` slide-over trigger.
  - **Zone 2 (65% / 35%):** Left: Real Candlestick Chart (`1m/5m/15m/1h/1D`, Entry/SL/Target overlays) + compact Strategy Toggle List underneath. Right: Watchlist (`LTP`, `% Chg`, `Spread`, segment pill: `MIS/CNC` | `Expiry/Freeze` | `Multiplier / T-Days`).
  - **Zone 3:** Tabbed Activity Panel (`Positions` with inline Close & Modify SL | `Orders` | `Risk Rejections` with reason chips | `Trade Log` with CSV export).
  - **Tab 3 (`Commodities`) Additions Only:** Compact MCX Session Countdown Badge (`Asian` / `US Overlap` / `Auto Square-Off 23:10 IST`) + clean inline warning banner when `UDAPI1161`/`UDAPI1250` triggers in Live mode.

---

## 8. Stage 0 Deletion, Pruning & Consolidation Manifest (PENDING USER APPROVAL)

> **STRICT STAGE 0 GUARD:** ZERO files have been deleted or modified yet. Nothing below will be deleted until the user explicitly approves this manifest.

### 8.1 Legacy Web Frontend & Competing Web-Side Market Stack to DELETE (**27 files, ~8,360 lines**)
| Path(s) | Lines | Reason for Deletion |
|---|---:|---|
| `apps/web/src/app/api/market/` (**10 routes**: `overview`, `scan`, `analyze`, `stock`, `stock/ai`, `stock/edge`, `fno`, `fno/analyze`, `search`, `catalog`) | 196 | Instantiates a **second competing Upstox client** inside Next.js, burning Upstox 500 req/min quota and showing signals divergent from the live engine. All live market/strategy/chart data will flow through the unified engine control API + `/api/proxy`. |
| `apps/web/src/lib/market/` (**8 files**: `service.ts`, `indices-snapshot.ts`, `data.ts`, `indices.ts`, `index.ts`, `cache.ts`, `scan.test.ts`, `service.test.ts`) | 1,858 | Duplicate Upstox REST wrapper, duplicate `FnoDesk`, duplicate `StockScanner`, duplicate `sessionVwap` (`service.ts:60`), and static 536-line index snapshot. Removing drops **8 workspace dependencies** from `apps/web/package.json` & `transpilePackages`. |
| `apps/web/src/app/page.tsx` (replaced, not kept monolithic) | 4,235 | Monolithic 7-tab legacy SPA with hardcoded fake candlestick SVG (`L3614-3669`), fake offline AI banner (`L2990-3000`), duplicate positions table, and 12+ dead state/handler blocks. Replaced cleanly with 3-tab institutional workspace. |
| `apps/web/src/app/components/AutoPilot.tsx` | 1,068 | 60-knob monolithic rule wall replaced by per-engine `SettingsSlideOver` + Zone 1/2/3 components. |
| `apps/web/src/app/components/StockAnalysis.tsx` | 721 | Web-side duplicate stock analyzer with retail beginner copy & raw 18-line SVG sparkline. |
| `apps/web/src/app/components/MarketScanner.tsx` | 293 | Duplicate web-side scanner burning Upstox API quota. |
| `apps/web/src/app/components/BeginnerCard.tsx` | 198 | Retail beginner manual inappropriate for institutional control plane. |
| `apps/web/src/app/components/LiveStatusBar.tsx` | 174 | Fabricates fake offline metrics (`38ms`, `50` subs at `L134-136`) and NSE-only clock. Replaced by honest Global Top Bar. |
| `apps/web/src/app/components/Hint.tsx` | 162 | Retail glossary `?` tooltip clutter. |
| `scripts/update-index-snapshot.ts` | ~60 | Only wrote the deleted `apps/web/src/lib/market/indices-snapshot.ts`. |

*(Kept & Adapted from `apps/web/`: `src/proxy.ts`, `api/auth/callback/route.ts`, `api/health/route.ts`, `api/webhooks/upstox/order/[secret]/route.ts`, `api/webhooks/upstox/token/[secret]/route.ts`, `api/proxy/[...path]/route.ts`, `lib/{env,engine,secret,schemas}.ts`, plus safety logic salvaged from `TradingModeToggle.tsx`, `OrphanResolver.tsx`, `TradeBlotter.tsx`, and Kill Switch modal.)*

### 8.2 Dead / Redundant Backend Modules, Routes & Exports to DELETE / CONSOLIDATE
| Path / Symbol | Lines / Location | Action & Rationale |
|---|---|---|
| `packages/strategy/src/manager.ts` (`StrategyManager`) | 98 lines + 4 dead lines in `main.ts` | Never evaluated anywhere (`evaluate()`/`getMode()` have 0 callers). Move `AutoTradingStrategyMode` type to `profile.ts` and delete file. |
| `packages/strategy/src/scanner.ts` (`StockScanner`) | 334 lines + `scanner.test.ts` | Legacy 10-factor heuristic ranker duplicating candlestick detection (`L234-250`) and disagreeing with live strategies. Migrate remaining callers to `LiveAnalyzer`/`ensemble`. |
| `apps/engine/src/main.ts` (`fnoRoundTrip`, dead `let broker`, 7 overlapping config routes & 3 mode aliases) | `main.ts:373,1028-1041,2612-3001` | Delete buggy `fnoRoundTrip` (stale 0.1% option STT & equity charges on FUT) and dead `let broker`; replace 3,155-line monolith & 10 overlapping endpoints with modular `EngineManager` + engine-scoped REST routes. |
| `SANDBOX` dead mode & unused env vars (`UPSTOX_SANDBOX_TOKEN`, `REDIS_URL`, `GEMINI_PROJECT_ID`, `SANDBOX_BASE`) | `config.ts:8,24,27,32`, `http.ts:7`, `domain.ts:6,12` | Never wired; only logged warning and fell back to Paper. Prune cleanly. |
| Duplicate charge calculators (`packages/core/src/charges.ts` + `packages/backtest/src/costs.ts`) | 2 files | Consolidate into single canonical table-driven calculator in `core/charges/` covering NSE EQ (MIS/CNC), NFO (FUT/OPT), and MCX (FUT/OPT). |
| Duplicate indicator logic (15 locations across `strategy/`, `backtest/`, `web/`) | See Audit §2 | Consolidate `sessionVwap`, `sessionVwapBands`, `timeOfDayRvol`, `avgVolume`, `keltner`, `donchian`, `ichimoku`, `cpr`, `gapPct`, `openingRange`, and `confirmedSwings` into canonical `core/indicators/`. Move `resample15` & `mergeCandles` into `core/data/`. |
| Duplicate synthetic fixture generators (`packages/backtest/src/synthetic.ts` vs `packages/strategy/src/fixtures.ts`) | 2 files | Consolidate into a single shared test-only helper; remove from production barrel export. |
| Redundant `AiReviewer` duplicate analyzer instances & dead `HIGH_RVOL_BREAKOUT` check | `packages/ai/src/reviewer.ts:27-40`, `breakout-pattern-analyzer.ts:167,175`, `confirm.ts:151-169` | Remove duplicate instantiation inside `AiReviewer` (delegate cleanly to `consensusEngine`), fix dead `HIGH_RVOL_BREAKOUT` check, prune unused `DEFAULT_AI_CONFIG`. |
| Dead schemas/exports in `upstox`, `feed`, `core`, `execution`, `safety`, `broker` | `schemas.ts:34,44,48,56,186`, `portfolio.ts` unused `clock`, `core/money.ts:17-30`, `core/result.ts:16-31`, `execution/machine.ts:90-100`, `safety/mode.ts:59`, `broker.openOrders()` | Prune dead exports and collapse 4 synthetic pass-through `PositionState` hops (`AI_REVIEWED`, `RISK_APPROVED`, `BRACKET_ARMED`, `EXIT_FILLED`) cutting DB/audit-lock contention ~65% across 3 engines. |
| 4 Dead PostgreSQL Tables (`instruments`, `candles`, `signals`, `orders` from `0001_foundation.sql`) | 0 queries anywhere | Drop cleanly in forward migration `0014` (keeping `0001` file intact for `schema_migrations`), drop unused `positions.signal_id` FK, and repurpose `risk_days` with PK `(ledger, trade_date)`. |

### 8.3 Unused / Misconfigured `package.json` Dependencies to Prune / Fix
| Workspace `package.json` | Dependency | Action |
|---|---|---|
| `packages/db/package.json` | `drizzle-orm` (`^0.45.2`), `@tradeforger/core` | **DELETE** (0 imports in entire repo). |
| `packages/data/package.json` | `@tradeforger/db` | **DELETE** (0 imports). |
| `packages/execution/package.json` | `@tradeforger/db`, `@tradeforger/broker`, `@tradeforger/safety`, `@tradeforger/risk` | **DELETE** (all 4 unused). |
| `packages/feed/package.json` | `@tradeforger/upstox` (unused) + `zod` (missing phantom dep!) | **DELETE** `@tradeforger/upstox`; **ADD** `zod`. |
| `apps/web/package.json` | 8 `@tradeforger/*` workspace deps (`ai`, `backtest`, `core`, `data`, `fno`, `indicators`, `strategy`, `upstox`) | **DELETE** once `apps/web/src/lib/market/**` is removed. Align `typescript` & `@types/node` versions with root. |
| `web/package.json` *(Stage 4 addition)* | `lightweight-charts`, `lucide-react` | **ADD** (pending Decision D3) for real institutional candlestick charts + crisp minimal icons. |

---

## 9. Deletion & Pruning Execution Log (Append-Only)

| Date (IST) | Stage | Deleted / Consolidated Path | Rationale |
|---|---|---|---|
| 2026-12-01 | Stage 0 | *(None — read-only audit complete)* | Stage 0 approval gate enforced. |
| 2026-12-01 | Stage 1 | `apps/web/src/app/api/market/**` (10 routes), `apps/web/src/lib/market/**` (8 files), `apps/web/src/app/components/{AutoPilot,StockAnalysis,MarketScanner,BeginnerCard,LiveStatusBar,Hint}.tsx`, `scripts/update-index-snapshot.ts` | Eliminated competing Next.js Upstox client, 8 web workspace deps, and legacy retail clutter (~8.3k lines). |
| 2026-12-01 | Stage 1 | `packages/strategy/src/{manager,scanner,scanner.test}.ts`; `drizzle-orm` & unused deps in `packages/{db,data,execution,feed}/package.json` (+ added phantom `zod` dep to `feed`) | Pruned dead `StrategyManager`, divergent `StockScanner`, unused deps; fixed `AiReviewer` duplicate instantiation & dead `HIGH_RVOL_BREAKOUT`. |
| 2026-12-01 | Stage 1 | Consolidated `vwapBands`, `avgVolume`, `keltner`, `donchian`, `cpr`, parameterized `openingRange` into `packages/indicators`; unified NSE/NFO/MCX statutory charges in `packages/core/src/charges.ts`; added exchange-aware `NSE`/`MCX` DST session clocks in `packages/core/src/clock.ts`; created `core/` (`@tradeforger/platform`) + migration `0014_multi_engine_ledgers.sql`. | Single source of truth for indicators, charges, hybrid WS/HTTP transport, 3 settings stores, and 6 partitioned ledgers. |
| 2026-12-01 | Stage 2–3 | Replaced monolithic 3,155-line `apps/engine/src/main.ts` with modular concurrent 3-engine daemon (`EquityEngine`, `FnoEngine`, `CommoditiesEngine`, `EngineManager`, `MarketDataHub`, `PortfolioStreamManager`, `TokenAuthority`); added `engines/{equity,fno,commodities}/`. | Eliminated every global mode/risk/halt singleton; enabled true simultaneous mixed-mode NSE + NFO + MCX execution. |
| 2026-12-01 | Stage 4 | Removed legacy `apps/web/src/app/components/` (including `StrategyLab`, `ThemeToggle`, `TradeBlotter`, `TradingModeToggle`, `OrphanResolver`, `ui`); replaced 4,235-line `page.tsx` with clean institutional 3-tab UI (`apps/web/src/theme/tokens.css`, `components/{ui,layout,workspace}/`, real HiDPI Canvas `CandlestickChart`). | Minimal dark-first institutional interface (`#0B0F14`/`#11161D`/`#161C24`) with zero fake offline metrics and native `<dialog>`/`popover` accessibility. |
| 2026-12-01 | Stage 5 | Added 5 automated verification suites under `tests/{concurrency-isolation,lifecycle-isolation,transport-failover,mcx-risk-fallback,kill-switches}.test.ts`. | Verified mixed-mode concurrency, zero Paper→Live leakage, WS/HTTP failover + 429 backoff + recovery, SEBI <10 OPS, MCX risk/UDAPI1250, and scoped kill switches (`42/42` files, `703/703` tests PASS). |
