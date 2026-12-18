# TradeForger — System Architecture & Living Context (2-Engine Edition)

> Last updated: 2026-12-02 · Scope: **Two simultaneous, isolated trading engines (`Equity` + `F&O`)** — **No Commodities/MCX**. Zero monolith modules removed.

---

## 1. High-Level Topology

TradeForger runs a **single-process, dual-engine trading daemon** (`apps/engine`) paired with a **2-Tab Institutional Web Terminal** (`apps/web`) and PostgreSQL durable journal (`packages/db`).

```
                      ┌──────────────────────────────────────────┐
                      │         Upstox V2/V3 Broker Plane        │
                      │  1× TokenStore · 1× UpstoxClient (8 OPS) │
                      │  1× MarketFeed WS · 1× PortfolioFeed WS  │
                      │  TransportGuard (WS ↔ HTTP 429 Fallback) │
                      └─────────────────────┬────────────────────┘
                                            │ ticks + candles + order fills
                   ┌────────────────────────┴────────────────────────┐
                   ▼                                                 ▼
┌────────────────────────────────────┐            ┌────────────────────────────────────┐
│    EngineUnit('equity') [NSE_EQ]   │            │     EngineUnit('fno') [NSE_FO]     │
│  • Intraday (MIS) & Swing (CNC)    │            │  • Index & Stock Options / Futures │
│  • Independent PAPER / LIVE arm    │  parallel  │  • Independent PAPER / LIVE arm    │
│  • Independent AutoConfig & Rules  │ ◄────────► │  • Live-Editable FnoEngineConfig   │
│  • Independent Sizing & Limits     │  zero lock │  • Independent Sizing & Limits     │
│  • Equity LiveAnalyzer + Shadow    │            │  • F&O LiveAnalyzer + Shadow       │
│  • PaperBroker + UpstoxBroker(EQ)  │            │  • PaperBroker + UpstoxBroker(FO)  │
│  • Isolated Trader + Breakers      │            │  • Isolated Trader + Breakers      │
└──────────────────┬─────────────────┘            └──────────────────┬─────────────────┘
                   └────────────────────────┬────────────────────────┘
                                            ▼
             ┌─────────────────────────────────────────────────────────────┐
             │ Shared Institutional Modules (100% Preserved from Monolith) │
             │  StrategyRegistry · ResearchLab · AiReviewer (3 local+LLM)  │
             │  TradeMemory · MarketScanner · FnoDesk · PositionStore      │
             │  SHA-256 Hash-Chained audit_log (PostgreSQL)                │
             └─────────────────────────────────────────────────────────────┘
```

---

## 2. Core Isolation Guarantees

1. **True Simultaneous Mixed-Mode Operation:**
   - `Equity LIVE + F&O PAPER`, `Equity PAPER + F&O LIVE`, `Both PAPER`, or `Both LIVE`.
   - `liveCycle()` executes `Promise.allSettled([runEngineCycle(equity), runEngineCycle(fno)])` every `TF_ANALYSIS_INTERVAL_MS`.
   - Each engine owns its own `ArmState`, `AutoConfig`, `EngineSizingConfig`, `EngineLimitsConfig`, `PaperBroker`, segment-scoped `UpstoxBroker` (`NSE_EQ` vs `NSE_FO`), `Trader`, `LiveAnalyzer`, shadow `LiveAnalyzer`, `manualHalt`, `acting` mutex, entry tallies, exit cooldowns, decision logs, and AI review logs.
2. **Segment-Scoped Execution & Exits:**
   - Equity `UpstoxBroker` calls `exitAllPositions({ segment: 'NSE_EQ' })`.
   - F&O `UpstoxBroker` calls `exitAllPositions({ segment: 'NSE_FO' })` and defaults `slice: true` on `NSE_FO` exits for exchange freeze-quantity slicing.
   - Engine-scoped kill (`POST /engines/equity/kill` or `/engines/fno/kill`) halts and flattens ONLY that engine.
   - Global kill (`POST /kill`) supports `scope: 'LIVE_ONLY'` (flattens/disarms ONLY `UPSTOX` positions/engines, keeping `PAPER` engines running) or `scope: 'ALL'`.
3. **Shadow PAPER While LIVE:**
   - Migration `0014_two_engine_isolation.sql` scopes the open-position unique index to `(broker, instrument_key)` (`idx_positions_one_open_per_broker_instrument`).
   - When an engine is `LIVE` with `paperShadowWhenLive: true`, a parallel shadow pass runs on `PaperBroker` across all 36 strategies using `trader.open(intent, { broker: 'PAPER' })`, keeping strategy rankings learning without touching `UPSTOX` funds, brackets, or LIVE risk counters.
4. **AI Review Policy:**
   - `AiReviewer` runs 3 zero-cost local quantitative models (`FreeRealtimeAnalyzer`, `BreakoutPatternAnalyzer`, `MlExpectancyAnalyzer`) + configured remote LLMs (Gemini, Grok, Groq).
   - `LIVE`: runs `{ remote: true }` and enforces `REJECT`/`CAUTION`.
   - `PAPER`: defaults to `{ remote: false }` (zero API spend) and records verdicts in `engine.aiReviewLog` and `trade_log.metadata.ai` (`aiEnforcePaper` & `aiLlmInPaper` toggleable live per engine).
   - **Claude Haiku 5.5 entry verification (equity only, `packages/ai/src/claude.ts`):** `claudeMode: OFF | PAPER | LIVE | BOTH` (default `OFF`). After the consensus and the post-AI live-price re-check, Claude checks entry, stop and target against the last 12 five-min bars and the setup's context (VWAP stretch, day range, NIFTY/sector, daily/15-min trend, strategy record) and returns `CONFIRM`/`CAUTION`/`REJECT` plus `entry`/`sl`/`tg` grades and reason codes via structured outputs. Any `BAD` level forces `REJECT`; `REJECT` blocks, `CAUTION` caps size at `0.5×`; it never raises size or moves a level. The consensus still runs alongside; Claude is not a consensus voter. `claudeEnforcePaper: false` (default since 2026-12-18) lets PAPER trade a Claude reject tagged `CLAUDE_REJECT` for `filterStudy`; each trade stores Claude's verdict in `metadata.ai.claude`, and `/engines/equity/analysis` → `claudeStudy` (also in the Claude panel) shows closed trades' net R by verdict (CONFIRM / CAUTION / REJECT) — the answer to "does following Claude pay?". The prompt tells Claude not to REJECT on tags, R:R, record or time alone (the engine measures those); it must point to a concrete problem in the levels or bars; `claudeOnError: BLOCK | ALLOW` decides when Claude gives no answer. Env: `ANTHROPIC_API_KEY` (in `/opt/tradeforger/.env` on the VPS), `CLAUDE_EFFORT=low`, `CLAUDE_THINKING=adaptive`, `CLAUDE_TIMEOUT_MS=10000`, `CLAUDE_MAX_CALLS_PER_DAY=600`. Token savings: cached system prompt (~2K tokens, read at 10%), compact short-key payload (~450 tokens), 5-min answer reuse per setup, no call once the live-price re-check fails. Measured 2026-12-18: ~₹0.04 and 2.6–6 s a call. The Message Batches API is not used: it answers in minutes to 24 h. Usage and spend: `/state` → `ai.claude`, and the equity AutoPilot panel.
5. **Transport Failover & SEBI Compliance:**
   - `TransportGuard` wraps the single shared `MarketFeed` WS + `PortfolioFeed` WS + `UpstoxHttp.limiterStats()`.
   - Automatically fails over to batched HTTP quote polling after 3 WS drops or stale ticks, backs off on `429` (`UDAPI10005`), probes WS recovery (`60s → 120s → 300s`), supports manual `Force HTTP` / `Retry WS`, and exposes live SEBI OPS (`<10 req/s`, throttled at `8`) and 30-min REST budget (`1,400` internal ceiling) in `/state` and `/health`.
6. **Verified Token Promotion Webhook:**
   - `POST /hooks/token` validates any candidate `access_token` against Upstox `/v2/user/profile` before promoting it into `TokenStore`, persisting `0o600` to `trading_token.json`, and reconnecting feeds.

---

## 3. Control Plane API Routes

### Engine-Scoped Routes (`:engine` = `equity` | `fno`)
| Method | Path | Purpose |
|---|---|---|
| `GET` | `/engines/:engine/analysis` | Per-engine live setups, decision log, AI review log, strategy rankings, breakers |
| `GET` | `/engines/:engine/auto/config` | Current `AutoConfig` for that engine |
| `POST` | `/engines/:engine/mode/arm` | Arm LIVE until session end (requires `confirmation: "LIVE"` + preflight) |
| `POST` | `/engines/:engine/mode/disarm` | Disarm back to PAPER (open UPSTOX positions remain managed) |
| `POST` | `/engines/:engine/strategy/autotrade` | Start / Pause autonomous execution for that engine |
| `POST` | `/engines/:engine/strategy/filters` | Scope, price range, direction, Intraday/Swing mode, sizing |
| `POST` | `/engines/:engine/auto/config` | Full `AutoConfig` rules (including `paperShadowWhenLive`, `aiReview`, `aiEnforcePaper`, `aiLlmInPaper`) |
| `POST` | `/engines/:engine/sizing` | Independent sizing (`FIXED_BUDGET`, `FIXED_QTY`, `RISK_BASED`) |
| `POST` | `/engines/:engine/limits` | Independent capital ceilings (`maxSpendPerTrade`, `maxDeployed`, `dailyLossLimitPct`) |
| `POST` | `/engines/fno/settings` | Live hot-reload of all F&O desk & option plan settings (`symbols`, `instrument`, `minDte`, `targetDelta`, `maxSpreadPct`, `maxPremiumLossPct`, `minPremiumLossPct`, `maxIv`, `maxThetaPctPerDay`, `vetoBiasScore`, `maxLots`, `timeStopMin`, `chainRefreshSec`, `trail`) |
| `POST` | `/engines/:engine/positions/exit` | Exit a position on that engine |
| `POST` | `/engines/:engine/positions/resolve` | Resolve an ORPHANED position on that engine |
| `POST` | `/engines/:engine/kill` | Engine-scoped `SOFT` / `HARD` / `NUCLEAR` kill (segment-isolated) |
| `POST` | `/engines/:engine/halt/reset` | Clear `manualHalt` for that engine |

### Global & Legacy Routes (All Preserved)
- `GET /state` (returns `engines: { equity, fno }`, `transport`, `ai`, plus backward-compatible top-level fields)
- `GET /health`, `GET /stream`, `GET /auth/status`, `GET /watchlist`, `GET /fno/chain`, `GET /memory/trades?segment=EQ|FO`, `GET /research/strategies`, `GET /scan/status`
- `POST /kill` (supports `{ level, scope: 'LIVE_ONLY' | 'ALL' }`)
- `POST /transport/retry-ws`, `POST /transport/force-http`
- All existing Next.js `/api/market/*` routes (`overview`, `scan`, `search`, `stock`, `stock/edge`, `stock/ai`, `analyze`, `catalog`, `fno`, `fno/analyze`) remain intact and work even when the daemon is offline.

---

## 4. Persistence Schema

- `engine_state['settings:equity']` & `engine_state['settings:fno']`: persisted independently per engine (auto-migrates legacy `engine_state['settings']` row once on first boot).
- `positions`: indexed by `idx_positions_one_open_per_broker_instrument (broker, instrument_key)` where non-terminal, partitioned on restart recovery by `segment = 'FO' ? fno : equity`.
- `trade_log`: stores closed trades with `metadata.ai` and `metadata.analysis`, filterable by `segment = 'EQ' | 'FO'`.
- `audit_log`: append-only SHA-256 hash chain (untouched).
