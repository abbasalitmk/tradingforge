# TradeForger — Shared Agent Instructions (All AI Models)

Any AI assistant working on this repository (Antigravity, Claude, Gemini, Codex, Cursor, etc.) MUST read and follow these shared project documents before analyzing trades or modifying trading logic:

## 1. Required Reading Order
1. **[`docs/DAILY-IMPROVEMENT-LOG.md`](docs/DAILY-IMPROVEMENT-LOG.md)** — **START HERE for every daily trade review.** Contains the non-negotiable guardrails, "Do Not Repeat" failed-experiment registry, 5-step post-market audit commands, KPI scoreboard, and chronological daily improvement entries. **Every daily review MUST grade yesterday's hypotheses and append a new dated entry.**
2. **[`docs/SYSTEM_CONTEXT.md`](docs/SYSTEM_CONTEXT.md)** — 2-Engine architecture (`Equity` + `F&O`), control-plane routes, shadow PAPER isolation, and persistence schema.
3. **[`docs/TRADE-STUDY-2026-12.md`](docs/TRADE-STUDY-2026-12.md)** — Historical multi-day quantitative trade studies.

## 2. Core Engineering Philosophy
- **Daily Incremental Kaizen:** Improve the system step-by-step from verified previous-day failures (**max 1–3 focused changes per day**). Avoid sweeping rewrites.
- **Data Over Intuition:** Back every parameter or strategy tweak with multi-day `trade_log` / `audit_log` evidence (and leave-one-day-out validation when possible).
- **Respect Hard Policy Rules:**
  - Equity LIVE `marketFilter: true` with `marketStrongExempt: false` (owner-approved 2026-12-15 on data: trades against or without the NIFTY direction lost −0.37R/trade on every leave-one-day-out split, and stocks leading NIFTY did no better). PAPER keeps taking them (tag `MARKET`) so the filter study keeps measuring it; F&O keeps `marketFilter: false`. Do not turn it off without new multi-week data and the owner's OK. **Flat NIFTY (owner, 2026-12-23):** blocked, PAPER and LIVE alike (`flatNiftyClaude: false`). It traded on Claude CONFIRM for a few hours that day; switched off when the owner asked for profitable rules only: a 14-session replay gave `-0.20R` over 63 trades before Claude, negative in both halves. **Against the NIFTY (owner, 2026-12-23):** a strong equity intraday setup (quality ≥ `againstNiftyMinQuality: 75`, no strategy against it) that passes every other rule trades only when BOTH the AI consensus and Claude answer CONFIRM (`againstNiftyClaude: true`, PAPER and LIVE alike, normal size); any other trade against the NIFTY stays blocked. Re-tested with the correct 09:15 open, the against-NIFTY gap is smaller than first recorded (with `-0.09R`, against `-0.23R`, 466 trades; not statistically certain).
  - Keep `relativeStrength: false` unless new multi-week data overturns its proven `HURTS` verdict.
  - **PAPER = LIVE rules (owner, 2026-12-21):** `paperMirrorLive: true` — PAPER trades by every LIVE filter, LIVE's strategy list and LIVE targets, with its own virtual capital and no entry/position limits (caps 1000), so PAPER profit forecasts LIVE. The LIVE top 10 (`liveTopStrategies: 10`) trade first; a strategy outside it trades an equity entry only on Claude CONFIRM (`claudeConfirmUnranked: true`), PAPER and LIVE alike. Trade-off: strategies outside the top 10 now get new trades only through Claude CONFIRM, so the ranking learns slowly; switch `paperMirrorLive` off (old aggressive PAPER) for a research week if it goes stale. Before 2026-12-21 the rule was "keep PAPER aggressive across all strategies". The top 10 sets priority only (`liveTopFill: true` keeps it full by performance); outside it, Claude CONFIRM clears every strategy block. **From 2026-12-21 every improvement must apply to PAPER and LIVE alike** — PAPER differs from LIVE only in capital and entry/position limits.
  - Keep LIVE `minStopPct >= 0.85%` to preserve net R:R after Indian statutory charges on small accounts.

## 3. Critical Operational Rules
- **Persisted VPS Config Overrides `DEFAULT_AUTO`:** Whenever changing `AutoConfig` defaults in `apps/engine/src/live.ts`, also apply the change to the running Hostinger VPS (`189.72.158.175`) via `POST /engines/equity/auto/config` and/or `POST /engines/fno/auto/config` so PostgreSQL `engine_state` stays in sync.
- **Immutable Audit Chain:** Never run `UPDATE` or `DELETE` on `audit_log`; verify integrity with `SELECT * FROM verify_audit_chain();`.
- **Mandatory Pre-Deploy Checks:** Always pass ALL three before committing or deploying:
  ```bash
  npx tsc --noEmit && npx tsc --noEmit -p apps/web/tsconfig.json && npx vitest run
  ```
- **Safe Deploy Windows:** Deploy only before `09:15 IST` or after `15:35 IST` (never restart containers while LIVE positions are open). When the US engine has LIVE positions, also avoid its session (`19:00–02:35 IST`): it has no broker-side stops, so a restart leaves them unprotected until the engine is back.
