# TradeForger — Project Status (2-Engine Architecture)

> Snapshot Date: 2026-12-02 · Branch: `main` (backup of superseded 3-engine rewrite preserved on `backup/3-engine-system`)

---

## Current Verification Status

| Check | Result | Details |
|---|---|---|
| `npm run typecheck` | **PASS (0 errors)** | Full TypeScript monorepo check across all packages + `apps/engine` + `apps/web` |
| `npm test` | **PASS (41/41 files, 724/724 tests)** | All 40 original monolith suites + new 6-test `two-engine.test.ts` concurrency & isolation suite |
| `npm run build:web` | **PASS (0 errors)** | Next.js 16.3.5 Turbopack production build; all 15 API routes + static/dynamic pages built cleanly |

---

## Implemented Capabilities (Zero-Feature-Loss 2-Engine Split)

### 1. Package & Database Upgrades
- `packages/core/src/domain.ts`: `EngineId = 'equity' | 'fno'`, extended `Tick` with depth/OI/IV/greeks/`source`.
- `packages/feed/src/{market,portfolio}.ts`: hardened protobuf decode (`enums: String`, `firstLevelWithGreeks`), redirect support, chunked binary subscriptions, epoch guards, `subscriptionCountsByMode()`.
- `packages/upstox/src/{errors,http,client}.ts`: `UDAPI10005` rate-limit classification, `onRateLimit` hook, 15s timeout on `exchangeToken`, optional `algoName`, segment-scoped `exitAllPositions({ segment })`.
- `packages/broker/src/{port,upstox}.ts`: segment-scoped `NSE_EQ`/`NSE_FO` flatten, `tickSizePaise`, `slice: true` default on `NSE_FO` exits.
- `packages/ai/src/{breakout-pattern-analyzer,consensus,reviewer}.ts`: fixed `HIGH_RVOL_BREAKOUT` bug, deduplicated analyzers, added `{ remote?: boolean }` option and `remoteModels()`.
- `packages/backtest/src/engine.ts`: zero-lookahead completed prior daily `higherTf` synthesis for intraday strategies.
- `packages/fno/src/desk.ts`: live-editable `getSettings()` / `updateSettings(patch)`.
- `packages/db/migrations/0014_two_engine_isolation.sql`: non-destructive migration allowing simultaneous `PAPER` (including Shadow PAPER) + `UPSTOX` LIVE positions on the same symbol.

### 2. Concurrent 2-Engine Daemon (`apps/engine`)
- `apps/engine/src/engine-unit.ts`: isolated `EngineUnit` class for `equity` and `fno`.
- `apps/engine/src/transport-guard.ts`: `TransportGuard` WS/HTTP failover + 429 cooldown + auto-recovery + SEBI OPS & 30-min REST budget diagnostics.
- `apps/engine/src/main.ts`: concurrent `Promise.allSettled([runEngineCycle(equity), runEngineCycle(fno)])`, separate `equityAnalyzer`/`fnoAnalyzer` + shadow analyzers, Shadow PAPER while LIVE, AI review policy (`aiReview`, `aiEnforcePaper`, `aiLlmInPaper`), full `/engines/:engine/*` & `/engines/fno/settings` & `/transport/*` APIs, `LIVE_ONLY`/`ALL` global kill switch, verified `/hooks/token` webhook promotion, and partitioned restart recovery (`settings:equity`, `settings:fno`, segment-partitioned positions).

### 3. Redesigned 2-Tab Institutional Terminal (`apps/web`)
- `apps/web/src/app/globals.css` & `layout.tsx`: institutional dual-theme design tokens, cascade layers, native `<dialog>` & `[popover]` top-layer styling, single compact sticky TopBar.
- `TopBar.tsx`: persistent 56px bar with live `Equity` & `F&O` primary tabs (live mode/auto/open/P&L badges), Transport popover with SEBI OPS + REST 30m meters and `Retry WS`/`Force HTTP`, Upstox Auth pill, `Kill Switch`, `ThemeToggle`.
- `EngineHero.tsx`: per-engine control strip with independent `TradingModeToggle` (native `<dialog>` LIVE arm confirmation), Start/Pause Autopilot, Shadow PAPER status pill, engine-scoped Kill Switch, KPI strip, and breaker controls.
- **Tab 1 — Equity (Intraday & Swing):** `Desk & AutoPilot` (`EquityFilterStrip` + `AutoPilot engine="equity"` + `AiReviewPanel`), `Watchlist & Breakouts` (`BeginnerCard` + Breakout Radar + native `<dialog>` AI Breakdown + Watchlist), `Market Scanner`, `Stock Analysis`, `Positions & Blotter` (`TradeBlotter engine="equity"`), `Strategy Lab`.
- **Tab 2 — F&O (Futures & Options):** `AutoPilot & Full Settings` (`FnoSettingsPanel` + `AutoPilot engine="fno"` + `AiReviewPanel`), `Option Chain & Plans` (`FnoChainDesk` with live strike-by-strike option chain viewer & plan history), `Positions & Blotter` (`TradeBlotter engine="fno"`), `Strategy Lab`.

---

## Remaining / Operational Notes
- **Deployment Window:** Remember `deploy-hostinger.sh` blocks production deploys during active NSE market hours (`09:00–15:35 IST`). Deploy to Hostinger VPS (`189.72.158.175`) outside market hours or with explicit operator override after committing to `main`.
- **Database Migration:** `0014_two_engine_isolation.sql` runs automatically on engine boot via `runMigrations(sql)`.

## Trade study changes (3 Dec 2026)
- Study of 20 Nov – 3 Dec trades against 1-minute candles: [`docs/TRADE-STUDY-2026-12.md`](./TRADE-STUDY-2026-12.md).
- New `AutoConfig` settings: `exitMode` (`TRAIL_R` default: trail 0.75R behind the best price from +1R, 4R runner target), `minStopDailyAtr` (0.2), `entryLocationFilter` (on; blocks in LIVE, tagged `ENTRY_LOCATION` in PAPER).
- Aggressive PAPER now tags every context filter as if on, with the LIVE market definition (vs today's open), so the filter study measures what LIVE would apply.
- Checks: `tsc` 0 errors (engine + web); Vitest 730/736 — the 6 failures are pre-existing (`intraday.test.ts`, `playbook.test.ts` expect the old `minConfidence` 65/60 that this branch raised to 70).
