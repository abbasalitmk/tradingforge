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
   - **Claude Haiku 5.5 entry verification (equity only, `packages/ai/src/claude.ts`):** `claudeMode: OFF | PAPER | LIVE | BOTH` (default `OFF`). After the consensus and the post-AI live-price re-check, Claude checks entry, stop and target against the last 12 five-min bars and the setup's context (VWAP stretch, day range, NIFTY/sector, daily/15-min trend, strategy record) and returns `CONFIRM`/`CAUTION`/`REJECT` plus `entry`/`sl`/`tg` grades and reason codes via structured outputs. Any `BAD` level forces `REJECT`; `REJECT` blocks, `CAUTION` too (`claudeCautionBlocks`, on since 28 Dec 2026; off: size at `0.5×`); it never raises size or moves a level. The consensus runs first and its votes are part of Claude's input; Claude is not a consensus voter. `claudeEnforcePaper: false` (default since 2026-12-18) lets PAPER trade a Claude reject tagged `CLAUDE_REJECT` for `filterStudy`; each trade stores Claude's verdict in `metadata.ai.claude`, and `/engines/equity/analysis` → `claudeStudy` (also in the Claude panel) shows closed trades' net R by verdict (CONFIRM / CAUTION / REJECT) — the answer to "does following Claude pay?". The prompt tells Claude not to REJECT on tags, R:R, record or time alone (the engine measures those); it must point to a concrete problem in the levels or bars; `claudeOnError: BLOCK | ALLOW` decides when Claude gives no answer. Env: `ANTHROPIC_API_KEY` (in `/opt/tradeforger/.env` on the VPS), `CLAUDE_EFFORT=low`, `CLAUDE_THINKING=adaptive`, `CLAUDE_TIMEOUT_MS=10000`, `CLAUDE_MAX_CALLS_PER_DAY=600`. Token savings: cached system prompt (~2K tokens, read at 10%), compact short-key payload (~450 tokens), 5-min answer reuse per setup, no call once the live-price re-check fails. Measured 2026-12-18: ~₹0.04 and 2.6–6 s a call. The Message Batches API is not used: it answers in minutes to 24 h. Usage and spend: `/state` → `ai.claude`, and the equity AutoPilot panel.
5. **Transport Failover & SEBI Compliance:**
   - `TransportGuard` wraps the single shared `MarketFeed` WS + `PortfolioFeed` WS + `UpstoxHttp.limiterStats()`.
   - Automatically fails over to batched HTTP quote polling after 3 WS drops or stale ticks, backs off on `429` (`UDAPI10005`), probes WS recovery (`60s → 120s → 300s`), supports manual `Force HTTP` / `Retry WS`, and exposes live SEBI OPS (`<10 req/s`, throttled at `8`) and 30-min REST budget (`1,400` internal ceiling) in `/state` and `/health`.
6. **Verified Token Promotion Webhook:**
   - `POST /hooks/token` validates any candidate `access_token` against Upstox `/v2/user/profile` before promoting it into `TokenStore`, persisting `0o600` to `trading_token.json`, and reconnecting feeds.

   - **Claude re-plans levels (`claudeReplan`, 2026-12-23):** `replanWithClaude()` takes a setup that `decide()` marks `levelsBlocked` (only R:R, stop floor or chase block it) or that Claude refused, asks `ClaudeVerifier.plan()` for a pullback entry, stop and target, then runs `checkClaudePlan` (`apps/engine/src/claude-plan.ts`) and `decide()` again before `act()` rests the order until it expires (10–45 min, never past `lastIntradayEntryMin`). A missed limit drops the plan; nothing is adjusted to fit. LIVE orders a day: `claudeReplanMaxLive`, counting orders filled or still waiting (`liveReplansUsed`, from the journal), not expired or refused ones. No answer from Claude: asked again after 30 s, twice, then after 10 min. A REJECT stands for the day (`planRefusals`, from the saved review log): the same stock, side and strategy is not re-planned again, and does not trade where it needs Claude's CONFIRM.
   - Prior-session and daily bars are saved in `/app/data/prior-bars.json.gz` and restored on a same-day restart (`bar-cache.ts`); a stock whose morning is not loaded takes no entry (`pricesIncomplete`); a setup skipped for it is audited (`RISK_REJECTED`, once a day). Today's closed bars are saved every new bar and at shutdown (`today-bars.json.gz`): after a restart they serve until the bar cut by it closes, when they run from 09:15 without a gap (`savedBarsGoodUntil`), while the fetch goes on. On NSE holidays (Upstox's list, `nse-calendar.ts`) and weekends the `MARKET_CLOSED` breaker blocks every entry.
   - Review logs are saved in `engine_state` (`reviews:equity`, `reviews:fno`) and reloaded for the same day after a restart.
7. **PAPER mirrors LIVE (2026-12-21, owner):** `paperMirrorLive` (default on): `decisionContext()` judges a PAPER entry with `mode: 'LIVE'` + `paperMirror: true` — LIVE filters, LIVE strategy list and LIVE strategy records, LIVE targets and entry sessions, AI consensus and post-AI R:R enforced — while `decide()` keeps PAPER's own caps (`paperMax*`, default 1000) and PAPER keeps its virtual capital and relaxed breakers. `claudeConfirmUnranked` (default on): the LIVE top N lead first (`preferLead`, and `maybeActOnRanked` sorts them first); a vote outside it may lead a cash-equity entry with `needsClaudeConfirm`, and in LIVE `act()` calls Claude for it whatever `claudeMode` says and trades only on `CONFIRM` (`metadata.ai.claude.unranked`). The top list only sets priority (owner, 21 Dec): Claude's CONFIRM also clears the losing-record pause and the failed-validation block; only the owner's enabled-strategy list and F&O (no Claude) still block. `flatNiftyClaude` and `againstNiftyClaude` (default on, owner 28 Dec): a STRONG equity intraday setup (quality ≥ `againstNiftyMinQuality` 75, none against, every other rule passed) in a flat NIFTY or against it needs Claude's CONFIRM instead of being blocked (`confirmFor: FLAT_NIFTY` / `AGAINST_NIFTY`, trade metadata `ai.claude.flatNifty` / `againstNifty`). Claude does not re-plan the levels of such a setup (`niftyException` in `main.ts`). A CONFIRM is reused for 5 minutes per setup, but not after Claude refused to re-plan it (`ClaudeVerifier.forget`). `claudeReviewBlocked` (default on) asks Claude about equity setups that only market-context rules block — review only, never traded, graded in `refused_entries` as `REVIEW_CONFIRM` / `REVIEW_OTHER`. `liveTopFill` (default on) fills the top `liveTopStrategies` by ranking score — qualified (net-profitable) first, then the next best with ≥ `liveTopMinTrades` trades. **Every rule change applies to PAPER and LIVE alike; PAPER differs only in capital, caps and Claude.** `claudeRules()`: `claudeMode` decides per ledger whether Claude is asked (28 Dec 2026). In mode `LIVE`, PAPER makes no Claude call; setups LIVE would send for a CONFIRM keep `confirmFor` but not `needsClaudeConfirm`, and trade on the rules alone (NIFTY exceptions tagged `MARKET`, second entries `REENTRY`). Where Claude decides an equity entry, none of the other five models can block it: an objection makes the consensus CAUTION at half size (`claudeDecides` in `reviewer.ts`), and Claude gets the finding strategy's reason (`sr`) and every vote (`ov`). Under `paperMirrorLive` PAPER also asks the remote LLMs for the consensus (as LIVE does; one shared answer per setup) and enforces the F&O plan-confidence floor and `minNetRewardRisk`.
8. **Engine Power Switch (2026-12-19):**
   - Every engine has `power: ON | OFF`, persisted in its `engine_state` settings (Equity/F&O default ON, US default OFF). `POST /engines/:engine/power` (`equity` | `fno` | `us`) or `POST /engines/power` for all three, body `{ power: "ON" | "OFF", flatten?: boolean }`.
   - OFF stops auto-trading, disarms LIVE and skips that engine's analysis cycle, AI/Claude calls, universe scans, candle warmup, option chains and feed subscriptions. Open positions stay managed until they close (`DRAINING`). With Equity and F&O both OFF and nothing open, the NSE WebSocket, quote polling and account refresh sleep. A powered-OFF US engine runs no timers at all.
9. **US Stocks Engine (`us`, 2026-12-19) — see [`US-ENGINE-PLAN.md`](US-ENGINE-PLAN.md):**
   - Self-contained module `apps/engine/src/us/` (not an `EngineUnit`): Upstox `/v2/us` orders/funds/holdings via `UpstoxUsClient` (`packages/upstox/src/us.ts`, own 3 req/s order limiter), prices from Yahoo (default) or Alpaca because Upstox US has no market data, own tables `us_positions` / `us_trades` (migration `0017`), settings `engine_state['settings:us']`, audit rows with `engine = 'us'`.
   - Long-only intraday, cash-only. Upstox US has no stop/bracket/GTT orders, so every exit is a software exit checked every 2 s; a LIVE position whose price goes stale > 60 s is exited. Entries are marketable LIMITs (LTP + 0.15 %). LIVE sizing uses settled cash only (no good-faith violations).
   - Strategies run unchanged on a session-aligned "virtual IST" timeline (09:30 New York = 09:15 IST). PAPER takes every structurally valid long and tags `MARKET`, `DAILY_TREND`, `OFF_WINDOW`, `UNRANKED`, `STOP_FLOOR`, `LOW_RR`, `LOW_QUALITY`; LIVE trades only the top `liveTopStrategies` by US PAPER expectancy and re-arms every US session.
   - US session = 20:00–02:30 IST (EST) / 19:00–01:30 IST (EDT).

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
| `POST` | `/engines/fno/settings` | Live hot-reload of all F&O desk & option plan settings (`symbols`, `instrument`, `minDte`, `targetDelta`, `maxSpreadPct`, `maxPremiumLossPct`, `minPremiumLossPct`, `maxIv`, `maxThetaPctPerDay`, `vetoBiasScore`, `maxLots` (LIVE), `paperMaxLots` (PAPER, sized at `riskPct` of the F&O `paperCapital`), `optionTrailStartR`, `optionTrailGapR`, `timeStopMin`, `chainRefreshSec`, `trail`) |
| `POST` | `/engines/:engine/positions/exit` | Exit a position on that engine |
| `POST` | `/engines/:engine/positions/resolve` | Resolve an ORPHANED position on that engine |
| `POST` | `/engines/:engine/kill` | Engine-scoped `SOFT` / `HARD` / `NUCLEAR` kill (segment-isolated) |
| `POST` | `/engines/:engine/halt/reset` | Clear `manualHalt` for that engine |

### Stock Analysis trade plan (dashboard only, read-only — 2026-12-22)
`GET /api/market/stock/plan?symbol=X` (Next.js, analytics token; never reaches the engine) builds the best **intraday** and **swing** plan: every strategy's signal priced at the LTP (`apps/web/src/lib/market/plan.ts`), ranked by that strategy's backtest on this stock (`stockEdge`: ~45 days of 5-min, ~1.5 years daily) plus confidence, agreement and R:R; when no intraday strategy fires (market closed), a next-session breakout trigger in the daily-trend direction, backtested as a rule on the stock; the AI consensus on each winner. `GET /api/market/stock/plan/review?symbol=X` sends both plans to Claude (`ClaudePlanReviewer`, `packages/ai/src/plan-review.ts`; `CLAUDE_PLAN_MODEL` default `claude-haiku-5-5` (owner: Haiku only), effort `medium`, structured output; server-side fallback only for models that have one) for CONFIRM / CAUTION / REJECT per plan and the best pick; cached 10 min per plan. The web container needs `ANTHROPIC_API_KEY` (docker-compose passes it). UI: `StockPlan.tsx`; the per-strategy realtime view is folded under "All strategies (advanced)".

### US Engine & Power Routes
`GET /engines/us/state` · `GET|POST /engines/us/config` · `GET /engines/us/trades` · `POST /engines/us/{power,autotrade,mode/arm,mode/disarm,positions/exit,positions/resolve,kill,halt/reset}` · `GET|POST /engines/power` · `POST /engines/{equity,fno}/power`.

### Setups screen (dashboard, read only — 2026-12-28)
`#setups` (`#setups/claude` opens on Claude's answers), fed by the web route `/api/setups` (`apps/web/src/lib/home/setups.ts`) from `/engines/{equity,fno}/analysis` and `/state`: every setup on the board with what stops it, and today's `claudeLog`, one line per question with the PAPER and LIVE result. Home's river (`Line.tsx`, `player.ts`) shows the present; `replay` starts only from a button.

### History Routes (read only, all engines)
`GET /history/{days,setups,stocks,missed,rules,timeline}`. Filters: `from`, `to` (YYYY-MM-DD, default today), `engine`, `ledger`, `status`, `symbol` (start of the name), `strategy`, `limit` (max 1000), `offset`; `timeline` takes `key`. Dashboard: More → History (`#history`), with a spreadsheet download.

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
- `setup_history` / `history_events` (since migration 0021): the permanent record for study, one shape for equity, F&O and US, PAPER and LIVE. **`setup_history`**: one row per setup per day, `key` = `day|engine|ledger|symbol|side|strategy|style` (a second trade of the same setup, or a manual trade, has its own row). `status`: `BRIEF` (gone before `confirmSeconds`), `BLOCKED` (a rule), `PASSED` (every rule, not ordered; `gate` `HELD` / `LATER` and `reason` say why), `REFUSED` (`gate` CLAUDE / AI / RR / OTHER), `ORDERED`, `UNFILLED`, `FAILED`, `OPEN`, `CLOSED`. Levels, `context` and `rules` are from `anchor_at`: when the signal held, taken again when it first passed every rule. Not traded (intraday): `would_r` / `would_end` from the real 5-minute bars, before charges. Traded: `result_r`, `net_pnl` (after charges), `mfe_r`, `mae_r` copied from `trade_log` / `us_trades`. **`history_events`**: every step in order (`STOCK_ADDED`, `STOCK_REMOVED`, `FOUND`, `BLOCKED`, `PASSED`, `HELD`, `AI` with each model's vote, `CLAUDE` / `CLAUDE_PLAN` with all it was shown, `REFUSED`, `PLACED`, `ORDER`, `FILLED`, `EXIT`, `RESULT`, `GRADED`). Written by `HistoryLog` (`apps/engine/src/history.ts`): it only listens, never throws, saves in batches every 5 s and keeps steps in memory while the database is away. **No trading decision may read it, and nothing prunes it.** Rows with `context.before_history` were filled in from the older tables. New engine code that finds, refuses or trades something must report it here (`setups`, `held`, `step`, `expect`, `trade`, `result`, `stocks`).
- `us_positions` / `us_trades`: US engine only (USD, fractional quantities); `engine_state['settings:us']` holds its config, power and auto-trade flag.
