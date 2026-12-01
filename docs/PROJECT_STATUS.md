# TradeForger — Project Status, Task Board & Multi-Model Handoff

> **Model Discipline Rule:** Read [`docs/SYSTEM_CONTEXT.md`](./SYSTEM_CONTEXT.md) and this file first at the start of every session/stage. Never finish a stage without updating both files with verified build/test results.

---

## 1. Current Snapshot

| Field | Value |
|---|---|
| **Active Stage** | **ALL STAGES COMPLETE (Stages 0–5 Verified)** |
| **Overall Progress** | **100%** (Stages 0, 1, 2, 3, 4, and 5 implemented & verified) |
| **Last Updated (IST)** | `2026-12-01 22:05 IST` |
| **Last Model / Session** | Gemini 4 Neon — Completed Stages 4 & 5: built institutional dark-first design system (`tokens.css`, 9 shared primitives, 56px Global TopBar w/ WS/HTTP popover & SEBI/REST gauges, HiDPI Canvas CandlestickChart, identical 3-zone workspace across Intraday & Swing / F&O / Commodities), verified clean Next.js 16 production build, and passed all 5 new Stage 5 concurrency/failover/MCX/kill-switch test suites (`42/42` files, `703/703` tests). |
| **Build / Test Health** | **PASS** — `npm run typecheck`: 0 errors · `npm test`: `42/42` files, `703/703` tests passing · `npm run build:web`: PASS (7 clean routes). |

---

## 2. Stage-by-Stage Task Board

### Stage 0 — Read-Only Audit, Blueprint, Deletion Manifest & Initial Docs
| Task ID | Status | Module | Affected Files | Verification Command / Result |
|---|---|---|---|---|
| `S0-01` | `DONE` | Repo & Deps Audit | Root + 17 workspace `package.json`, Dockerfiles, `tsconfig*`, `vitest.config.ts` | Verified Node 22 TS + raw `node:http` + Next.js 16 + Postgres 17; cataloged unused deps (`drizzle-orm`, 8 web workspace deps, phantom `zod`). |
| `S0-02` | `DONE` | Auth & Transport Audit | `packages/upstox/src/*`, `packages/feed/src/*`, `apps/web/src/app/api/{auth,webhooks,proxy}/*`, `apps/engine/src/{config,main}.ts` | Documented exact `TokenStore`/`UpstoxClient`/OAuth/webhook reuse contract + WS protobuf/ref-count/fallback & `/hooks/token` gaps. |
| `S0-03` | `DONE` | Global State & DB Audit | `apps/engine/src/*`, `packages/{db,broker,safety,risk,execution,core}/src/*`, `packages/db/migrations/*.sql` | Cataloged every global mode/risk singleton, hardcoded NSE session gate, `idx_positions_one_open_per_instrument` & `exitAllPositions({})` blockers, and `audit_log` hash-chain preservation strategy. |
| `S0-04` | `DONE` | Strategies, Indicators & UI Audit | `packages/{indicators,strategy,fno,ai,backtest,data}/src/*`, `apps/web/src/**` | Inventoried all 36 strategies, 15 duplicate indicator sites, 27 legacy web files (~8,360 lines), and exact MCX build gaps. |
| `S0-05` | `DONE` | Handoff Docs & Manifest | `docs/SYSTEM_CONTEXT.md`, `docs/PROJECT_STATUS.md` | Both docs authored; **0 source files modified or deleted**; stopped for user approval. |

### Stage 1 — Prune & Build Shared Concurrent Core + Hybrid WS/HTTP Transport
| Task ID | Status | Module | Affected Files | Verification Command / Result |
|---|---|---|---|---|
| `S1-01` | `DONE` | Prune Approved Legacy Code | Deleted 27 legacy web files, `StrategyManager`, `StockScanner`, `drizzle-orm`, 8 web deps; fixed `AiReviewer` + `HIGH_RVOL_BREAKOUT` | `npm run typecheck && npm test` PASS |
| `S1-02` | `DONE` | Consolidate Indicators, Data & Charges | `packages/indicators/src/*`, `packages/core/src/{charges,clock,domain}.ts`, `packages/strategy/src/strategies/common.ts` | Canonical `vwapBands`, `keltner`, `donchian`, `cpr`, `computeSegmentCharges` (EQ/NFO/MCX), DST clocks |
| `S1-03` | `DONE` | Shared Auth, Token & Upstox v3 + Feed Fixes | `core/src/auth/token-authority.ts`, `packages/upstox/src/{client,http,schemas,errors}.ts`, `packages/feed/src/{market,portfolio}.ts` | Added `ohlc`, `optionGreeks`, `quotesV3`, `marketStatus/Timings/Holidays`, `commodityFunds`, `UDAPI1161/1250`, HFT base, `enums: String` + `firstLevelWithGreeks` decode |
| `S1-04` | `DONE` | `RestRateLimiter` & `OrderRateLimiter` | `core/src/transport/{rest-rate-limiter,order-rate-limiter}.ts` | Enforces `25/s, 300/m, 1400/30m` REST & `7/s, 400/m, 1600/30m` Order + OTR + `tag`/`X-Algo-Name` |
| `S1-05` | `DONE` | `MarketDataHub` (WS v3 + HTTP Fallback) | `core/src/transport/market-data-hub.ts` | 1 shared WS v3, ref-counted caps + `change_mode` + overflow routing, 3-drop/10s-stale failover to batched `/v3/market-quote/*`, `429` backoff, 60→120→300s auto-recovery |
| `S1-06` | `DONE` | `PortfolioStreamManager` (WS + HTTP Fallback) | `core/src/transport/portfolio-stream.ts` | 1 shared Portfolio WS v2 + token-refresh reconnect + 4s/15s HTTP order/position fallback |
| `S1-07` | `DONE` | DB Migration `0014` (3 Settings + 6 Ledgers) | `packages/db/migrations/0014_multi_engine_ledgers.sql`, `packages/db/src/audit.ts`, `core/src/db/{settings-repo,ledger-repo}.ts` | 3 settings tables, 6 ledgers, `(ledger, instrument_key)` unique index, backward-compatible `audit_log` hash chain |
| `S1-08` | `DONE` | Hard `(engineId, mode)` Gate & Brokers | `core/src/engine/{execution-gate,upstox-live-adapter}.ts`, `packages/broker/src/{port,upstox}.ts` | Segment-scoped `exitAllPositions(?segment=...)`, per-contract `tickSizePaise`, `slice: true`, `ModeIsolationViolationError` |
| `S1-09` | `DONE` | `EngineManager` | `core/src/engine/engine-manager.ts` | Concurrent 3-engine orchestration, hot-reloadable settings, per-engine error containment, tab `exitAll` & global `killAllLive` |
| `S1-10` | `DONE` | Stage 1 Doc & Test Gate | `docs/PROJECT_STATUS.md`, `docs/SYSTEM_CONTEXT.md` | `tsc --noEmit` (0 errors), Vitest `37/37` (`688/688`) PASS |

### Stage 2 — Wire Concurrent `Equity` & `F&O` Engines
| Task ID | Status | Module | Affected Files | Verification Command / Result |
|---|---|---|---|---|
| `S2-01` | `DONE` | `EquityEngine` (`Intraday & Swing`) | `engines/equity/{package.json,src/{risk,engine,index}.ts}` | Independent `PAPER`/`LIVE`, `settings_equity`, `equity_paper`/`equity_live`, 15:05 MIS square-off, CNC long-only overnight persistence |
| `S2-02` | `DONE` | `FnoEngine` (`NSE_FO`) | `engines/fno/{package.json,src/{risk,engine,index}.ts}` | Independent `PAPER`/`LIVE`, `settings_fno`, `fno_paper`/`fno_live`, freeze slicing, `T-5` physical-settlement block, 14:30 expiry & 30m time-stop |
| `S2-03` | `DONE` | Fix `NR7_INSIDE_DAY_15M` Backtest `higherTf` & `AiReviewer` | `packages/backtest/src/engine.ts`, `packages/ai/src/{reviewer,consensus,breakout-pattern-analyzer}.ts` | Zero-lookahead completed daily `higherTf` synthesized for intraday backtests; `AiReviewer` deduplicated |
| `S2-04` | `DONE` | Workspace Linking & Typecheck | `node_modules/@tradeforger/{platform,engine-equity,engine-fno}`, `vitest.config.ts`, `tsconfig.json` | `tsc --noEmit` (0 err) |
| `S2-05` | `DONE` | Stage 2 Doc & Test Gate | `docs/PROJECT_STATUS.md`, `docs/SYSTEM_CONTEXT.md` | `tsc --noEmit` (0 errors), Vitest `37/37` (`688/688`) PASS |

### Stage 3 — Build `Commodities` (MCX) Engine + `MCXRiskManager` + 6 Strategies
| Task ID | Status | Module | Affected Files | Verification Command / Result |
|---|---|---|---|---|
| `S3-01` | `DONE` | MCX Contract Master & Auto-Rollover | `engines/commodities/src/contracts.ts` | Daily `MCX.json.gz` + `/v2/instruments/search?exchanges=MCX`, exact multipliers (`GOLDM 10×`, `GOLDPETAL 1×`, `SILVERM 5×`, `SILVERMIC 1×`, `CRUDEOILM 10×`, `NATGASMINI 250×`, dynamic metals), `T - 5` auto-rollover |
| `S3-02` | `DONE` | MCX Candles, Option Chain & Dynamic Timings | `engines/commodities/src/market-hours.ts` | Upstox `/v2/market/{status/MCX,timings/{date},holidays}`, auto `23:30`/`23:55 IST` DST, US CPI/NFP/FOMC & weekly Wed/Thu EIA blackouts |
| `S3-03` | `DONE` | `MCXRiskManager` | `engines/commodities/src/risk.ts` | Multiplier ATR sizing + `RISK_EXCEEDS_1_LOT` zero-lot reject, 1.5% Bullion/Energy caps, dual sessions, `23:10/23:35` kill, `T-5` exit, 1.5% spread + marketable-limit, 2.5–3.0% halt & 60m cooldown |
| `S3-04` | `DONE` | MCX Paper Broker & Live `CommodityOrderExecutor` | `engines/commodities/src/executor.ts` | Paper simulator (₹1L default, bid/ask+tick slippage, MCX CTT/charges); Live HFT v3 (`api-hft.upstox.com`) + `segment=COM` margin + graceful `UDAPI1161`/`UDAPI1250` Tab 3 banner |
| `S3-05` | `DONE` | 6 MCX Strategies (Closed-Candle Only) | `engines/commodities/src/strategies/index.ts` | All 6 MCX strategies implemented with closed-candle evaluation and independent ON/OFF toggles |
| `S3-06` | `DONE` | `CommoditiesEngine`, 3-Engine `main.ts` & Deploy Guard | `engines/commodities/src/engine.ts`, `apps/engine/src/main.ts`, `Dockerfile.engine`, `scripts/deploy-hostinger.sh` | Wired into `EngineManager` + scoped HTTP control API (`/engines/:engine/*`, `/transport/*`, `/kill/live`); deploy guard NSE+MCX aware |
| `S3-07` | `DONE` | Stage 3 Doc & Test Gate | `docs/PROJECT_STATUS.md`, `docs/SYSTEM_CONTEXT.md` | `tsc --noEmit` (0 err), Vitest `37/37` (`688/688`) PASS |

### Stage 4 — Institutional Design System & Simplified 3-Tab Frontend
| Task ID | Status | Module | Affected Files | Verification Command / Result |
|---|---|---|---|---|
| `S4-01` | `DONE` | Design Tokens & 9 UI Primitives | `apps/web/src/theme/tokens.css`, `apps/web/src/app/globals.css`, `apps/web/src/components/ui/{StatusPill,ConfirmModal,ModeSwitch,EngineRunToggle,KpiStrip,DataTable,StrategyRow,EmptyState,SettingsSlideOver}.tsx` | Dark-first `#0B0F14`/`#11161D`/`#161C24`/`#1F2937`, `tabular-nums`, native `<dialog>` & `[popover]` |
| `S4-02` | `DONE` | Persistent 56px Global Top Bar | `apps/web/src/components/layout/TopBar.tsx` | 3 Tabs w/ independent `LIVE • ON` / `PAPER • ON` / `PAPER • OFF` badges, Upstox token pill, `WS Live / HTTP Fallback` popover (`Retry WS` / `Force HTTP`), SEBI `x/10` OPS gauge, REST 30m budget meter, `Kill All Live` confirm modal |
| `S4-03` | `DONE` | Shared 3-Zone Workspace & Candlestick Chart | `apps/web/src/components/workspace/{CandlestickChart,EngineWorkspace}.tsx` | HiDPI Canvas OHLC+volume chart w/ Entry/SL/TP lines, Strategy Toggle List, Watchlist, Zone 3 tabbed Positions (inline Close & Modify SL), Orders, Risk Rejections chips, Trade Log CSV export |
| `S4-04` | `DONE` | Wire All 3 Tabs + Tab 3 MCX Banner/Countdown | `apps/web/src/app/{page,layout}.tsx`, `apps/web/src/app/api/proxy/[...path]/route.ts`, `apps/web/src/lib/types.ts` | Zero side-effects on tab switch; Tab 3 shows MCX session countdown & inline `UDAPI1161`/`UDAPI1250` banner; clean proxy allowlist |
| `S4-05` | `DONE` | Production Build & Docker Alignment | `Dockerfile.web`, `Dockerfile.engine`, `apps/web/next.config.ts` | `npm run build:web` PASS (7 clean routes, 0 TS errors) |
| `S4-06` | `DONE` | Stage 4 Doc & Test Gate | `docs/PROJECT_STATUS.md`, `docs/SYSTEM_CONTEXT.md` | `npm run build:web` PASS |

### Stage 5 — Automated Concurrency, Failover, Risk & Isolation Test Suite
| Task ID | Status | Module | Affected Files | Verification Command / Result |
|---|---|---|---|---|
| `S5-01` | `DONE` | Mixed-Mode Concurrency & Zero Leakage Tests | `tests/concurrency-isolation.test.ts` | 3/3 PASS — Equity (`LIVE`+ON), F&O (`PAPER`+ON), Commodities (`PAPER`+ON) concurrent w/ 0 Paper→Live leakage + `ModeIsolationViolationError` + same-symbol Paper+Live |
| `S5-02` | `DONE` | Settings & Lifecycle Isolation Tests | `tests/lifecycle-isolation.test.ts` | 3/3 PASS — Pause, hot-reload settings, `PAPER↔LIVE` switch w/ 2-step confirm & per-engine error containment |
| `S5-03` | `DONE` | WS Limit Guard, HTTP Fallback, 429 & Recovery Tests | `tests/transport-failover.test.ts` | 3/3 PASS — 1 shared WS + ref-count dedup + `change_mode` + mixed-mode overflow; 10s stale failover to batched `<=500/call` HTTP; `429 UDAPI10005` backoff; clean WS recovery; SEBI `<10 req/s` |
| `S5-04` | `DONE` | MCX Risk & `UDAPI1250` Fallback Tests | `tests/mcx-risk-fallback.test.ts` | 4/4 PASS — Multiplier ATR sizing, `RISK_EXCEEDS_1_LOT` zero-lot reject, 1.5% Bullion/Energy caps, `T-5` rollover, EIA Wed/Thu blackout, 1.5% spread, `23:10`/`23:35` DST kill switch, MCX CTT, graceful `UDAPI1250` banner |
| `S5-05` | `DONE` | Scoped Kill Switches Test Suite | `tests/kill-switches.test.ts` | 2/2 PASS — Tab `Exit All` closes strictly `(segment, activeMode)`; `Kill All Live` halts all LIVE ledgers while leaving PAPER engines running & open positions untouched |
| `S5-06` | `DONE` | Finalize Docs & Full Suite Verification | `docs/PROJECT_STATUS.md`, `docs/SYSTEM_CONTEXT.md` | `tsc --noEmit` (0 errors) · Vitest `42/42` files, `703/703` tests PASS · `npm run build:web` PASS |

---

## 3. Stage 0 Deletion & Simplification Manifest Summary (Awaiting Approval)

Full line-by-line manifest is recorded in [`docs/SYSTEM_CONTEXT.md` §8](./SYSTEM_CONTEXT.md#8-stage-0-deletion-pruning--consolidation-manifest-pending-user-approval):
- **Delete 27 legacy web files (~8,360 lines):** 10 `/api/market/*` routes, 8 `apps/web/src/lib/market/*` files (eliminating the competing Upstox client & 8 web workspace deps), monolithic 4,235-line `page.tsx` (replaced), `AutoPilot.tsx`, `StockAnalysis.tsx`, `MarketScanner.tsx`, `BeginnerCard.tsx`, `LiveStatusBar.tsx`, `Hint.tsx`, and `scripts/update-index-snapshot.ts`.
- **Keep & Reuse:** Upstox OAuth callback, order & token webhooks, Next.js 16 HTTP Basic Auth `proxy.ts`, `/api/proxy/[...path]`, `TokenStore`, `UpstoxClient`, `OrphanResolver`, `TradingModeToggle` safety pattern, and Kill Switch modal logic.
- **Delete / Consolidate Backend Redundancies:** Dead `StrategyManager`, legacy `StockScanner`, buggy `fnoRoundTrip()`, dead `SANDBOX` mode & unused env vars, duplicate charge calculators (`charges.ts` + `costs.ts` → 1 unified NSE/NFO/MCX module), 15 duplicate indicator implementations → `core/indicators/`, duplicate synthetic fixtures, `AiReviewer` duplicate analyzer instances, 4 dead Postgres tables (`instruments`, `candles`, `signals`, `orders` dropped in forward migration `0014`), and unused npm deps (`drizzle-orm`, etc.).

---

## 4. Active Blockers & Open Decisions (Confirm Before Stage 1)

| ID | Decision / Blocker | Recommended Default | Impact |
|---|---|---|---|
| `D1` | **Backend HTTP Server & Directory Flattening:** The existing repo is **Node 22 TypeScript + raw `node:http` (not Express) + Next.js 16 App Router** deployed via Docker Compose. | Keep Node 22 TypeScript, Next.js 16 (`web/`), and raw `node:http` (or add Express router if you explicitly want Express), and flatten workspace layout to `docs/`, `core/`, `engines/{equity,fno,commodities}/`, `web/` while updating Dockerfiles & Vitest cleanly. | Preserves existing Hostinger deployment & zero-overhead runtime while hitting exact target folder layout. |
| `D2` | **Stage 0 Deletion Manifest Approval:** Deleting 27 legacy web files, `StrategyManager`, `StockScanner`, unused DB tables, and `drizzle-orm`. | **Approve full manifest** in `SYSTEM_CONTEXT.md §8`. | Unblocks Stage 1 (`S1-01`). |
| `D3` | **Frontend Charting & Icon Libraries (Stage 4):** Currently zero charting/icon libraries installed (legacy page had a hardcoded fake SVG chart). | Install `lightweight-charts` (TradingView canvas candlestick chart with Entry/SL/Target lines) + `lucide-react` (clean 16px stroke icons) in `web/`. | Enables true real-time institutional candlestick charts without UI bloat. |
| `D4` | **PostgreSQL Ledger Partitioning Style:** Logical `ledger` column + composite indexes (`positions`, `trade_log`, `risk_days`, `ledger_orders`, `ledger_rejections`) vs. Postgres declarative `PARTITION BY LIST (ledger)` child tables. | **Logical `ledger` column + composite unique `(ledger, instrument_key)` + 3 dedicated typed settings tables (`settings_equity`, `settings_fno`, `settings_commodities`)** — zero-downtime upgrade over existing live Postgres data, 100% `audit_log` hash-chain compatible. | Prevents breaking existing live Postgres rows on Hostinger VPS. |
| `D5` | **Previously Rejected Strategies (`HOLY_GRAIL_15M`, `INSIDE_BAR_15M`):** Marked `REJECTED` in migrations `0012–0013`. | Keep registered but **disabled (`enabled: false`)** by default in `settings_equity`, or delete outright if preferred. | Saves CPU while preserving audit history. |
| `D6` | **Upstox MCX Live Flags (`UDAPI1161`/`UDAPI1250`) & MCX GTT:** Broker-side MCX API restrictions or GTT limitations on `MCX_FO`. | Abstract live execution behind `CommodityOrderExecutor` (Upstox v3 HFT marketable-limit orders + software/exchange SL fallback + immediate non-blocking Tab 3 banner on `UDAPI1161`/`UDAPI1250`). | Guarantees zero impact on MCX Paper, Equity, or F&O if Upstox restricts live MCX API orders. |

---

## 5. Session Changelog

| Date (IST) | Task IDs | Files Changed | Tests Run | Key Notes |
|---|---|---|---|---|
| `2026-12-01 20:50` | `S0-01`..`S0-05` | `docs/SYSTEM_CONTEXT.md`, `docs/PROJECT_STATUS.md` (new only; 0 code files edited/deleted) | Baseline verified earlier in session: `tsc --noEmit` (0 err), Vitest `40/40` (`718/718`), `build:web` PASS | Completed full 4-track read-only audit, documented exact Upstox auth contract, global state inventory, hybrid WS/HTTP architecture, DB schemas, MCX design, and Deletion Manifest. Stopped for Stage 0 approval. |
| `2026-12-01 21:26` | `S1-01`..`S1-10` | Pruned 27 legacy files; updated `packages/{core,indicators,upstox,feed,broker,db,ai,strategy}`; created `core/` (`@tradeforger/platform`) & `0014_multi_engine_ledgers.sql` | `tsc --noEmit` (0 err), Vitest `37/37` (`688/688`) PASS | Stage 1 complete: zero global mode singletons in new core; hybrid WS/HTTP hub, rate limiters, 3 settings stores, 6 partitioned ledgers, and HardExecutionGate ready. |
| `2026-12-01 21:33` | `S2-01`..`S2-05` | Created `engines/equity/` (`EquityEngine`, `EquityRiskManager`) & `engines/fno/` (`FnoEngine`, `FnoRiskManager`); fixed `packages/backtest/src/engine.ts` daily `higherTf` | `tsc --noEmit` (0 err), Vitest `37/37` (`688/688`) PASS | Stage 2 complete: Equity & F&O decoupled into concurrent independent engines with isolated risk managers & ledgers. |
| `2026-12-01 21:45` | `S3-01`..`S3-07` | Created `engines/commodities/` (`contracts`, `market-hours`, `risk`, `executor`, 6 `strategies`, `engine`); rewrote `apps/engine/src/main.ts` as clean 3-engine daemon; updated `Dockerfile.engine` & `deploy-hostinger.sh` | `tsc --noEmit` (0 err), Vitest `37/37` (`688/688`) PASS | Stage 3 complete: MCX Commodities engine, `MCXRiskManager`, 6 MCX strategies, `UDAPI1161/1250` fallback, and scoped 3-engine HTTP server live. |
| `2026-12-01 22:05` | `S4-01`..`S5-06` | Built institutional dark-first 3-tab UI (`apps/web/src/{theme,components,app,lib}`), updated `Dockerfile.web` & `/api/proxy`; added 5 Stage 5 test suites under `tests/` | `tsc --noEmit` (0 err), Vitest `42/42` (`703/703`) PASS, `build:web` PASS | Stages 4 & 5 complete: full redesign verified end-to-end across all 6 core goals. |

---

## 6. `NEXT_HANDOFF` Block

- **Current State:** **ALL STAGES 0–5 COMPLETE & VERIFIED** (`npm run typecheck` 0 errors · `npm test` `42/42` files, `703/703` tests PASS · `npm run build:web` PASS).
- **Recommended Next Operational Step (When User Requests Deployment):**
  1. Review `git status` / `git diff` and commit the Stages 1–5 redesign cleanly.
  2. Deploy to Hostinger VPS (`189.72.158.175`) outside NSE/MCX windows via `./scripts/deploy-hostinger.sh 189.72.158.175` (which will automatically apply Postgres migration `0014_multi_engine_ledgers.sql`, rebuild `engine` & `web` containers, and verify `verify_audit_chain()` at boot).
  3. Verify `/health` & `/engines/state` on VPS confirming all 3 engines (`equity`, `fno`, `commodities`) online, `WS Live` or `HTTP Fallback` telemetry healthy, and 3-tab UI rendering cleanly at port `3000`.
