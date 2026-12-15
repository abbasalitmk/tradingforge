# TradeForger — Daily Trading Improvement Playbook & Ledger

> **Purpose:** Single shared source of truth for **any AI model or human** (Gemini, Claude, Codex, Antigravity, Cursor) performing TradeForger's daily post-market trade study.
>
> **Core Philosophy — Incremental Kaizen:** Build a consistently profitable trading system through **small, disciplined, data-verified daily improvements** based on real previous-day failures — **never reckless major rewrites**. Every change must have a falsifiable hypothesis and be graded on subsequent sessions.

---

## 1. Non-Negotiable System Guardrails (Read Before Changing Anything)

1. **Small Daily Changes Only (Max 1–3 per Day):**
   - Fix **verified failure causes** from `trade_log`, `positions`, `audit_log`, and engine logs.
   - Never rewrite multiple subsystems at once; if 5 things change simultaneously, you cannot tell which one helped or hurt.
   - Give strategy/filter tweaks **3–5 trading sessions** of forward data before tuning the same knob again (unless fixing a clear bug).
2. **Hard User & Data Policy Rules:**
   - **`marketFilter: false` (No hard NIFTY block):** Do **not** enable hard index-direction blocking (`MARKET` tag). Individual high-momentum NSE stocks regularly trend cleanly against NIFTY.
   - **`relativeStrength: false`:** Empirically rated **`HURTS`** across 360 EQ trades (`blocked: -0.110R` vs `passed: -0.202R`) and starves LIVE strategy rankings. Do not re-enable without multi-week positive proof.
   - **Keep PAPER Aggressive, Make Both Profitable:** PAPER (`paperAggressive: true`, `paperShadowWhenLive: true`) must scan all 100 stocks and run **all strategies** so LIVE's automatic Top-10 ranking (`liveTopStrategies: 10`) always has fresh forward evidence. Only enforce proven structural loss-trap guards in PAPER (`MIN_VIABLE_STOP_PCT = 0.75%`, `paperRespectFilters: ['DAILY_TREND', 'ENTRY_LOCATION', 'LATE_ENTRY']`).
   - **Respect Small-Account LIVE Economics (~₹6,000–₹20,000):** Keep LIVE `minStopPct >= 0.85%`, `maxCostPctOfRisk: 30–35%`, `minNetRewardRisk: 1.15`, and `liveEvidenceSizing: false` (while capital is small) so Upstox round-trip charges (~₹20–₹35) never crush net R:R or drop order tickets below ₹2,000.
3. **Technical Safety Rules:**
   - **Persisted VPS Settings Override Code Defaults:** Editing `DEFAULT_AUTO` in `apps/engine/src/live.ts` alone does **NOT** update the running VPS because PostgreSQL `engine_state` (`settings:equity`, `settings:fno`) takes precedence. Always update BOTH code defaults AND live VPS config via `POST /engines/equity/auto/config` / `POST /engines/fno/auto/config`.
   - **Never `UPDATE` or `DELETE` `audit_log`:** It is an immutable SHA-256 hash chain. Always verify integrity with `SELECT * FROM verify_audit_chain();`.
   - **Always Keep Four Ledgers Strictly Isolated:** `equity_live`, `equity_paper`, `fno_live`, `fno_paper` across `trade_log`, `positions`, and `audit_log`.
   - **Pre-Deploy Verification Gate:** Always run `npx tsc --noEmit && npx tsc --noEmit -p apps/web/tsconfig.json && npx vitest run` (must be `0` errors, `100%` passing). Only deploy pre-market (`< 09:15 IST`) or post-market (`> 15:35 IST`), never while LIVE positions are open.

---

## 2. Standard 5-Step Daily Post-Market Audit Protocol

Run this after **15:35 IST** (or pre-market before **09:15 IST**) each trading day:

### Step 1 — Pull Previous Session's Real Data (VPS `189.72.158.175`)
```bash
# 1. Closed trades summary by ledger & strategy (last 1 day + rolling 7 days)
ssh root@189.72.158.175 "docker exec tradeforger-postgres-1 psql -U tradeforger -d tradeforger -c \"
SELECT ledger, count(*) AS n,
  round(100.0 * count(*) FILTER (WHERE net_pnl > 0) / NULLIF(count(*),0), 1) AS wr_pct,
  round(avg(r_multiple)::numeric, 3) AS avg_r,
  round(sum(r_multiple)::numeric, 2) AS sum_r,
  round(sum(net_pnl)::numeric, 0) AS net_inr
FROM trade_log
WHERE exit_time >= (now() AT TIME ZONE 'Asia/Kolkata')::date - INTERVAL '1 day'
GROUP BY ledger ORDER BY ledger;
\""

# 2. LIVE signal dispositions & rejections (audit_log)
ssh root@189.72.158.175 "docker exec tradeforger-postgres-1 psql -U tradeforger -d tradeforger -c \"
SELECT to_char(at AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD HH24:MI:SS') AS ist,
  kind, mode, ledger, payload->>'symbol' AS sym, payload->>'side' AS side,
  payload->>'strategyId' AS strat, coalesce(payload->>'detail', payload->>'aiVerdict', payload->>'reason') AS info
FROM audit_log
WHERE mode = 'LIVE' AND at >= now() - INTERVAL '24 hours'
  AND kind IN ('SIGNAL_GENERATED','RISK_REJECTED','ORDER_REJECT','POSITION_CLOSED')
ORDER BY seq DESC LIMIT 40;
\""

# 3. Current LIVE rankings, slotStudy & filterStudy
ssh root@189.72.158.175 "docker exec tradeforger-engine-1 node -e '
const hdr = { Authorization: \"Bearer \" + process.env.TF_ENGINE_TOKEN };
fetch(\"http://127.0.0.1:4000/analysis/live\", { headers: hdr }).then(r=>r.json()).then(d=>{
  console.log(\"LIVE EQ:\", (d.paperRanking||[]).filter(r=>r.live).map(r=>r.strategyId+\"(\"+r.trades+\"t,\"+r.expectancyR.toFixed(2)+\"R,PF\"+r.profitFactor+\")\").join(\", \"));
  console.log(\"LIVE FNO:\", (d.paperRankingFno||[]).filter(r=>r.live).map(r=>r.strategyId+\"(\"+r.trades+\"t,\"+r.expectancyR.toFixed(2)+\"R,PF\"+r.profitFactor+\")\").join(\", \"));
  console.log(\"WEAK SLOTS:\", (d.slotStudy||[]).filter(r=>r.weak).map(r=>r.label+\"(\"+r.trades+\"t,\"+r.expectancyR+\"R)\").join(\", \"));
  console.log(\"FILTERS:\", (d.filterStudy||[]).filter(r=>r.verdict).map(r=>r.filter+\"=\"+r.verdict+\"(\"+r.blockedExpectancyR+\"/\"+r.passedExpectancyR+\")\").join(\", \"));
});
'"
```

### Step 2 — Grade Yesterday's Hypotheses First
Before proposing anything new, check the previous entry's **Hypotheses to Verify** against yesterday's actual numbers. Mark each `[CONFIRMED]`, `[MIXED]`, or `[REVERT]`.

### Step 3 — Classify Every Loss & Missed Winner
Group yesterday's failures into concrete buckets:
- **Execution / Infra Bug** (ledger mismatch, silent drop, stale price, token/WS issue)
- **Stop / Risk Geometry** (tight stop `<0.85%`, oversized exhausted range, charge compression)
- **Entry Quality / Strategy Logic** (false breakout, poor candle close, wrong-side VWAP, chasing)
- **Exit / Trade Management** (target too far, premature trail, EOD giveback, stall exit)
- **Stock Selection** (illiquid/wide-spread, news whipsaw, exhausted ADR)
- **AI Consensus** (false reject on winner vs missed reject on loser)

### Step 4 — Multi-Day / Leave-One-Day-Out (LODO) Sanity Check
Never curve-fit to a single session. Any filter, stop floor, or strategy tweak must improve expectancy across **rolling multi-day history** (and ideally remain positive on leave-one-day-out splits).

### Step 5 — Apply Small Fix, Verify, Deploy & Log
1. Implement **1–3 focused improvements** + add/update unit tests.
2. Run `npx tsc --noEmit && npx tsc --noEmit -p apps/web/tsconfig.json && npx vitest run`.
3. Commit, push, deploy (`./scripts/deploy-hostinger.sh 189.72.158.175`), and update persisted VPS settings if `auto` config changed.
4. Append a new dated entry to **Section 5** below and add one row to the **KPI Scoreboard (Section 4)**.

---

## 3. "Do Not Repeat" Registry (Previously Tested Dead Ends)

| Failed Experiment | Date Tested | Why It Failed (Verified Data) | Current Guardrail |
|---|---|---|---|
| Lowering LIVE/PAPER `minStopPct` to `0.55%` | 2026-12-14 | Reopened `0.55–0.85%` losing band (`-0.32R` to `-0.33R`, `-₹80,768` across 72 trades) and caused ₹31 Upstox charges on ₹6k capital to crush `CYIENT` net R:R to `1.12 < 1.15`. | PAPER hard floor `0.75%`; LIVE floor `0.85%`. |
| Enabling `relativeStrength: true` (`0.5%`) | 2026-12-14 | Rated **`HURTS`** (`blocked: -0.110R` vs `passed: -0.202R` across 360 EQ trades); starved LIVE down to 1–2 strategies. | `relativeStrength: false`. |
| Hard `marketFilter: true` (NIFTY block) | 2026-12-04 | User explicitly excluded; strong individual stocks rally against NIFTY and hard block kills top movers. | `marketFilter: false`. |
| `retestEntry: true` on ALL strategies (incl. pullbacks) | 2026-12-11 | Pullback strategies (`VWAP_PULLBACK`, `HOLY_GRAIL_15M`, `GAP_PULLBACK_15M`) already enter on pullbacks; waiting for a second retest missed fills. | `retestEntry: true` with **`retestBreakoutsOnly: true`**. |
| `blockMiddayChop: true` (hard `11:30–13:30` pause) | 2026-12-11 | Rated **`HURTS`** (`11:30–12:30` is positive `+0.18R` to `+0.50R`, `PF 1.47+`). | `blockMiddayChop: false` (use data-driven `slotFilter: true`). |
| `liveEvidenceSizing: true` on ~₹6,000 LIVE capital | 2026-12-14 | `0.25×` / `0.5×` multiplier shrank small-account orders below ₹2,000 min ticket or inflated charge-to-risk ratio. | `liveEvidenceSizing: false` until LIVE capital grows ≥ ₹50,000. |
| Unbounded PAPER open positions (`50` max / `200` universe) | 2026-12-04 | Caused `-32.98R` (`-₹1,20,309`) tail-burst losses and 4-cycle scan lag. | `autoUniverseSize: 100`, `paperMaxOpenPositions: 40`, `paperMaxPerStrategy: 3`, `paperMaxPerSector: 8`. |

---

## 4. Rolling Daily KPI Scoreboard

| Date (IST) | Reviewed By | EQ LIVE (`n` / WR / SumR / Net ₹) | EQ PAPER (`n` / WR / AvgR / PF / Net ₹) | F&O PAPER (`n` / WR / AvgR / Net ₹) | Key Changes (Commit) | Outcome / Status |
|---|---|---|---|---|---|---|
| **Baseline (Nov 23 – Dec 14)** | Antigravity | `16` / `44%` / `+1.67R` / `+₹107` | `374` / `46%` / `-0.174R` / `0.69` / `-₹2,42,497` | `77` / `38%` / `-0.08R` / `-₹19,953` | Historical baseline before `1c18eca` | Baseline recorded |
| **2026-12-14** (audited 12-15 AM) | Antigravity | `1` / `0%` / `-0.27R` / `-₹32` (`AEROFLEX`) | `27` / `33%` / `-0.406R` / `0.38` / `-₹42,228` | `11` / `55%` / `+0.160R` / `+₹115` | Ledger isolation (`0016`), `RS=off`, `0.85%/0.75%` stops, breakout retest, 4 strategy fixes (`50a9ed0` + `1c18eca`) | **Pending Dec 15 live session** |

---

## 5. Daily Improvement Entries (Append Newest at Bottom)

### Entry Template (Copy for Each New Day)
```markdown
### YYYY-MM-DD — Post-Market Review (Model: <Model Name>)
- **Previous Session KPIs:** EQ LIVE: ... | EQ PAPER: ... | F&O PAPER: ...
- **Grading Yesterday's Hypotheses:**
  - [CONFIRMED / MIXED / REVERT] Hypothesis 1 — observed data
- **Top Verified Failures Yesterday (Max 3):**
  1. ...
- **Small Surgical Changes Applied (Commit `<hash>`):**
  1. ...
- **VPS Config & Verification:** `tsc` (engine + web) / `vitest` / VPS persisted config / DB check
- **Hypotheses to Verify Tomorrow:**
  1. ...
```

---

### 2026-12-15 (Pre-Market) — Dec 14 Audit & Baseline Lock (Model: Antigravity)
- **Previous Session KPIs (Dec 14):**
  - **EQ LIVE:** `1` trade (`AEROFLEX SELL`, EOD `-0.27R`, `-₹31.50`). 4 LIVE signals reached AI (`RBLBANK` won `+0.28R` in PAPER; `CROMPTON` lost `-1.36R`; `CYIENT` lost `-1.21R`; `AEROFLEX` `-0.27R`).
  - **EQ PAPER:** `27` trades (`9W / 18L`, `33%` WR, `-0.406R`, `-₹42,228`). Under `stop >= 0.75% + DAILY_TREND + ENTRY_LOCATION + LATE_ENTRY` over Dec 7–14 (`6` days), PAPER is **`71` trades (~12/day), `55%` WR, `+0.046R`, `PF 1.11`, `+₹16,598`**; under `>= 0.85%` (LIVE), **`58` trades, `55%` WR, `+0.093R`, `PF 1.22`, `+₹25,090`**.
  - **F&O PAPER:** `11` trades (`6W / 5L`, `55%` WR, `+0.160R`, `+₹115`).
- **Top Verified Failures Found:**
  1. **Ledger bug:** `TradeMemory.record()`, `PositionStore.save()`, and `audit()` omitted `engine`/`ledger`, landing LIVE `AEROFLEX` and all F&O trades in `equity_paper`; LIVE post-AI rejections (`RBLBANK`, `CYIENT`) had no durable log or audit record.
  2. **Filter & stop-floor regression:** `relativeStrength: true` (`HURTS`, blocked `-0.110R` vs passed `-0.202R`) starved LIVE down to 1–2 strategies; `minStopPct: 0.55%` reopened the losing `<0.85%` band and let `CYIENT` (`0.63%` stop) hit small-account brokerage squeeze (`netRR 1.12 < 1.15`). Also `rankEligible()` did not retroactively filter historical `<0.85%` stops that lacked a stored `STOP_FLOOR` tag.
  3. **Chronic losing strategy leaks:** 5m `ORB_SUPERTREND` lost `-15.47R` (`21%` WR) in `1.10–1.50%` stops without Supertrend hard gate; `AFTERNOON_BOX_15M` went `0/5` WR; `FAILED_BREAKOUT_TRAP` faded high-ADX trends (`-4.31R`); `OI_WALL_REVERSAL` led F&O losses (`-6.55R`) fading trend breakouts.
- **Small Surgical Changes Applied (`50a9ed0` + `1c18eca`):**
  1. **Ledger & Audit Fix:** Added `0016_engine_ledger_columns.sql` (backfilled `AEROFLEX` → `equity_live` and F&O → `fno_paper`), explicit `engine`/`ledger` writes in `memory.ts`, `journal.ts`, `audit.ts`, and durable LIVE `ORDER_REJECT` / `RISK_REJECTED` logging in `main.ts`.
  2. **Stop Floors, RS Removal & Ranking Fix:** Raised `MIN_VIABLE_STOP_PCT = 0.75%` (PAPER+LIVE), restored `minStopPct = 0.85%` (LIVE), set `relativeStrength = false`, `retestEntry = true` (`retestBreakoutsOnly = true`), `minRewardRisk = 1.55`, `maxCostPctOfRisk = 35` (EQ) / `30` (F&O), `liveEvidenceSizing = false`, and added stop-width check to `rankEligible()` & `filterStudy`.
  3. **Strategy & Universe Hardening:** `ORB_SUPERTREND` (`requireSupertrend: true`, `0.85–1.15%` stop bounds), `AFTERNOON_BOX_15M` (`EMA9/21` + `closeLocation >= 0.6` + `minConfidence: 70`), `FAILED_BREAKOUT_TRAP` (`maxFadeAdx: 24`, `maxBreakoutVolumeRatio: 1.0`, `reclaimAtr: 0.35`), `OI_WALL_REVERSAL` (`ADX < 28`, `biasScore < 20`, `writerBuildup`), `pickUniverse()` `>7.5%` whipsaw filter, and `slotStudy` scoped to LIVE-promoted/approved strategies (reopening the profitable `10:00–10:30` `+0.159R` morning window previously dragged down by unpromoted `ORB_SUPERTREND`).
- **VPS Config & Verification:** `tsc` (engine + web) clean; `838/838` tests pass; deployed to `189.72.158.175`; migration `0016` verified (`verify_audit_chain` = `7,210` OK); persisted VPS Equity & F&O configs updated; **9 LIVE Equity strategies** and **7 LIVE F&O strategies** promoted automatically.
- **Hypotheses to Verify After Dec 15 Session:**
  1. **LIVE fill rate:** With `relativeStrength: false`, `minStopPct: 0.85%`, and 9 promoted strategies, LIVE should generate and place **2–5 clean Equity trades** (up from 1) without brokerage-squeeze drops (`netRR < 1.15`).
  2. **PAPER profitability + volume:** With `MIN_VIABLE_STOP_PCT = 0.75%` + `DAILY_TREND`/`ENTRY_LOCATION`/`LATE_ENTRY` + breakout-only retest, PAPER should stay aggressive (**10–25 trades/day**) while improving toward **≥ 50% WR and positive Avg R**.
  3. **Ledger & rejection auditability:** Every Dec 15 LIVE trade lands strictly in `equity_live` (or `fno_live`), and any post-AI LIVE skip is recorded cleanly in `audit_log`.
  4. **Hardened strategies:** Check whether `ORB_SUPERTREND`, `FAILED_BREAKOUT_TRAP`, `AFTERNOON_BOX_15M`, and `OI_WALL_REVERSAL` stop bleeding in PAPER (target `≥ 0R` or sharply reduced stop-outs).
