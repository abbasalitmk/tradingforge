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
   - **Equity LIVE `marketFilter: true`, `marketStrongExempt: false` (owner-approved 2026-12-15):** LIVE skips trend entries against or without the NIFTY direction; aggressive PAPER still takes them tagged `MARKET`. Evidence: `MARKET`-tagged EQ trades `-0.37R` (152) vs `-0.08R` (243), worse on every leave-one-day-out split; stocks leading NIFTY inside that bucket did *worse* (`-0.37R`, 127), and quality ≥ 90 exemptions `-0.26R` (29). F&O keeps `marketFilter: false` (`MARKET`-tagged F&O `+0.02R`, 16). Do not switch off without multi-week data and the owner's OK. **Exception since 2026-12-28 (owner's decision; evidence mixed, see the entry of 28 Dec):** a strong entry (quality ≥ 75, no strategy against it, every other rule passed) in a flat NIFTY or against it trades when Claude answers CONFIRM.
   - **`relativeStrength: false`:** Empirically rated **`HURTS`** across 360 EQ trades (`blocked: -0.110R` vs `passed: -0.202R`) and starves LIVE strategy rankings. Do not re-enable without multi-week positive proof.
   - **Keep PAPER Aggressive, Make Both Profitable:** PAPER (`paperAggressive: true`, `paperShadowWhenLive: true`) must scan every liquid stock (`autoUniverseSize: 350`, ₹30 Cr turnover floor, owner request 2026-12-15; analysed 120 per 2 s cycle) and run **all strategies** so LIVE's automatic Top-10 ranking (`liveTopStrategies: 10`) always has fresh forward evidence. Only enforce proven structural loss-trap guards in PAPER (`MIN_VIABLE_STOP_PCT = 0.75%`, equity `paperRespectFilters: ['HTF_BIAS', 'DAILY_TREND', 'ENTRY_LOCATION', 'LATE_ENTRY', 'STOP_FLOOR']` — PAPER uses LIVE's 0.85% stop floor since 2026-12-16).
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

```bash
# 4. Every setup of the last session: what blocked it, and what it would have made (setup_history)
ssh root@189.72.158.175 "docker exec tradeforger-postgres-1 psql -U tradeforger -d tradeforger -c \"
SELECT engine, ledger, status, gate, count(*) AS n, count(would_r) AS graded, round(avg(would_r)::numeric, 2) AS would_r,
  round(avg(result_r)::numeric, 2) AS result_r, round(sum(net_pnl)::numeric, 0) AS net
FROM setup_history WHERE day = (SELECT max(day) FROM setup_history) GROUP BY 1,2,3,4 ORDER BY 1,2,3,4;
\""
# One stock step by step: replace UPL
ssh root@189.72.158.175 "docker exec tradeforger-postgres-1 psql -U tradeforger -d tradeforger -c \"
SELECT to_char(at AT TIME ZONE 'Asia/Kolkata','HH24:MI:SS') AS ist, ledger, kind, left(text, 150) AS what
FROM history_events WHERE symbol = 'UPL' AND day = (SELECT max(day) FROM history_events) ORDER BY at, length(uid), uid;
\""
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
| Keeping `marketFilter: false` in equity LIVE | 2026-12-04 → 2026-12-15 | Off by owner's choice from Dec 4; by Dec 15 the `MARKET` bucket was `-46.5R` of the `-50.4R` EQ PAPER loss since Dec 7 (0/7 days positive). Owner re-enabled it for equity LIVE on the data. | Equity LIVE `marketFilter: true`, `marketStrongExempt: false`; PAPER tags only; F&O off. |
| `retestEntry: true` on ALL strategies (incl. pullbacks) | 2026-12-11 | Pullback strategies (`VWAP_PULLBACK`, `HOLY_GRAIL_15M`, `GAP_PULLBACK_15M`) already enter on pullbacks; waiting for a second retest missed fills. | `retestEntry: true` with **`retestBreakoutsOnly: true`**. |
| `blockMiddayChop: true` (hard `11:30–13:30` pause) | 2026-12-11 | Rated **`HURTS`** (`11:30–12:30` is positive `+0.18R` to `+0.50R`, `PF 1.47+`). | `blockMiddayChop: false` (use data-driven `slotFilter: true`). |
| `liveEvidenceSizing: true` on ~₹6,000 LIVE capital | 2026-12-14 | `0.25×` / `0.5×` multiplier shrank small-account orders below ₹2,000 min ticket or inflated charge-to-risk ratio. | `liveEvidenceSizing: false` until LIVE capital grows ≥ ₹50,000. |
| Unbounded PAPER open positions (`50` max / `200` universe) | 2026-12-04 | Caused `-32.98R` (`-₹1,20,309`) tail-burst losses and 4-cycle scan lag. | `paperMaxOpenPositions: 40`, `paperMaxPerStrategy: 3`, `paperMaxPerSector: 8`. Universe raised to `350` on 2026-12-15 (owner) with `ANALYZE_PER_CYCLE = 120` rotation: engine CPU ~13%, 170 MB at 316 stocks — keep checking for scan lag. |
| Book trailing stops (Gujral & Vaidya): 8-EMA / 20-EMA close trail, "two forward, one back", each with and without target | 2026-12-16 | Replay of 385 EQ trades on 5-min candles, net of charges: engine `-0.116R`; best variant (8-EMA after +1R) `-0.103R`, better on 7 days / worse on 9 — noise; 20-EMA worse after Dec 7 (`1/5` days). | Keep `TRAIL_R` 1.0/0.4 (without stall exit). |
| `stallExit: true` (`NO_FOLLOW_THROUGH` at `6 bars / 0.30R`, i.e., 30m on 5m strategies) | 2026-12-17 | 1-min Upstox counterfactual across all 9 live `NO_FOLLOW_THROUGH` exits (Dec 15–17): actual `-3.78R` (`-0.420R/t`) vs **`-0.96R` (`-0.107R/t`) held** (`+2.82R` better; better on **3/3 days**). Killed **5/5 (`100%`)** `SUPERTREND_MOMENTUM` winners right at pullback lows (`-1.54R → +3.24R`, incl. `KPITTECH` exiting at `₹539.38` min-30 low before rallying to `₹547.15`). Also slightly worse in the 387-trade replay (`-0.097R` with vs `-0.091R` without); 60m (`-3.74R`) and 90m (`-3.84R`) still hurt. | `stallExit: false` default (`DEFAULT_AUTO` + VPS `engine_state`), wired live via `stallEnabled` in `Trader` so open/recovered positions obey config immediately. |
| Waiting for a better entry on setups that pass every rule | 2026-12-24 | 241 eligible setups, 55 sessions, 143 stocks, net of charges: enter now `-0.16R`; pullback of 0.1 / 0.2 / 0.3 / 0.5R: `-0.22R` / `-0.13R` / `-0.20R` / `-0.26R`; after one bar in our favour `-0.35R`. In the 65 top-list trades with the NIFTY: now `+0.12R`, best pullback `+0.13R` (half the trades). | Keep the present entry (breakout retest 0.2 ATR, 3 bars). |
| Choosing setups by a higher quality score | 2026-12-24 | 3,213 setups (eligible or blocked only on levels), stop ≥ 0.85%, target 1.8R: quality 70–75 `-0.12R` (491), 100 `-0.12R` (899), 90–95 `-0.28R` (97). It does not rank winners. A second agreeing strategy does a little: `-0.02R` (357) against `-0.14R` (2,816), in both halves. | Do not raise `minQuality` to "get better stocks". |
| Opening-range breakout of the busiest stocks (first 30 min, stop at the other end, engine trail) | 2026-12-28 | Rule fixed on 46 sessions (19 Oct – 28 Dec): 10 busiest by volume against their own usual `+0.10R` (327). Unseen 19 Jun – 25 Sep: `-0.03R` (533), 5 busiest `+0.01R` (258). | Not a strategy. Only the order held: busy stocks do better than quiet ones. |
| Following or fading a big move late in the day | 2026-12-28 | Following it: about `-0.1R` from 12:00 (recent), `-0.15R` to `-0.18R` from 11:00 (June – Sep). Fading it: `-0.15R` to `-0.23R`. | Keep the late-entry and used-up-move rules. |
| Widening the stop of setups stopped only by stop or R:R (0.9% or 0.25 daily ATR, target 1.8R) | 2026-12-28 | 5,720 setups, 46 sessions: `-0.09R`, both halves negative. | Keep `minStopPct` 0.85% and `minRewardRisk` 1.7. |
| Blocking quiet stocks (volume under 0.7 of usual) after every rule passed | 2026-12-28 | Passed setups, June – Sep / Oct – Dec: quiet `-0.20R` / `-0.12R`, busy (1.5+) `-0.16R` / `-0.14R`: no real difference. | `relVolume` is recorded and shown only. |
| Restarting the engine during market hours | 2026-12-15 | 4 restarts (12:38–13:45, 3 at owner request): LIVE came back disarmed each time; each restart re-fetched ~300 stocks' candles, the 30-min REST budget peaked at **167%** and the F&O option-chain sweep was deferred **~90 min**. | Engine deploys only `< 09:15` / `> 15:35`. Web-only changes: `docker compose up -d --build --no-deps web` (engine untouched). Warm-up is budget-capped since `335e944`. |

---

## 4. Rolling Daily KPI Scoreboard

| Date (IST) | Reviewed By | EQ LIVE (`n` / WR / SumR / Net ₹) | EQ PAPER (`n` / WR / AvgR / PF / Net ₹) | F&O PAPER (`n` / WR / AvgR / Net ₹) | Key Changes (Commit) | Outcome / Status |
|---|---|---|---|---|---|---|
| **Baseline (Nov 23 – Dec 14)** | Antigravity | `16` / `44%` / `+1.67R` / `+₹107` | `374` / `46%` / `-0.174R` / `0.69` / `-₹2,42,497` | `77` / `38%` / `-0.08R` / `-₹19,953` | Historical baseline before `1c18eca` | Baseline recorded |
| **2026-12-14** (audited 12-15 AM) | Antigravity | `1` / `0%` / `-0.27R` / `-₹32` (`AEROFLEX`) | `27` / `33%` / `-0.406R` / `0.38` / `-₹42,228` | `11` / `55%` / `+0.160R` / `+₹115` | Ledger isolation (`0016`), `RS=off`, `0.85%/0.75%` stops, breakout retest, 4 strategy fixes (`50a9ed0` + `1c18eca`) | Graded 12-15 midday (see entry) |
| **2026-12-15** (full day, audited 12-16 AM) | Claude | `1` / `100%` / `+0.37R` / `+₹42` (`MINDACORP`, trail) | `10` / `20%` / `-0.455R` / `0.27` / `-₹18,197` (all 10 `MARKET`) | `1` / `100%` / `+0.96R` / `+₹2,112` | `84ca7a0` NIFTY filter + PAPER `HTF_BIAS`; `24e2500`/`d1f7f1a` universe 350 + `JUMPY_DAY`; `45c7c0b` LIVE breaker fix | Losses already blocked by Dec 15 rules (replay: `5` / `+0.03R`); graded 12-16 |
| **2026-12-16** (pre-market) | Claude | — | — | — | `335e944` budget-capped candle warm-up | Pending Dec 16 session |
| **2026-12-16** | Claude (audited 12-18) | `0` (not armed) | `13` / `23%` / `-0.165R` / — / `-₹8,571` | `0` (option-chain gate bug) | `c22d32a`, `375061d`, PAPER `STOP_FLOOR` | WS 403 all day; F&O starved by budget bug (fixed) |
| **2026-12-17** | Claude (audited 12-18) | `0` (not armed) | `22` / `36%` / `-0.317R` / — / `-₹27,289` | `2` / `50%` / `-0.36R` / `-₹447` | `d64ea8b`, `4df3ef4`, `e2afd3d` stall exit off | Stall exit cut 5 Supertrend winners (fixed `e2afd3d`); other losses = entries with no follow-through |
| **2026-12-18** (post-market) | Claude | `0` (not armed) | `23` / `48%` / `-0.141R` / — / `-₹9,679` | `6` / `67%` / `+0.223R` / `+₹225` | `b92bb61` Claude Haiku (PAPER, enforced from 12:46); this entry: LIVE `minRewardRisk 1.7`, Claude PAPER tag-only + `claudeStudy` | Trail exits +3.7R vs hold; Claude 2/3 right (see entry) |
| **2026-12-21** (post-market) | Claude | `0` (not armed) | `16` / `38%` / `-0.347R` / — / `-₹20,942` (first count `12` missed early closes — date-filter bug in the review query, fixed 12-22) | `3` / `33%` / `+0.204R` / `+₹2,394` | Claude prompt: with-NIFTY day-extreme entries not a chase; `claudeStudyLive` (LIVE-decidable trades only) | LIVE-like trades `2` / `+1.28R`; all 9 against-NIFTY longs `-4.85R` (see entry) |
| **2026-12-22** (post-market) | Claude | `0` (not armed) | `5` / `80%` / `+0.661R` / — / `+₹12,257` (first day PAPER = LIVE rules) | `2` / `0%` / `-1.161R` / `-₹3,354` | `refused_entries` (0018): every refused entry graded on real bars, PAPER + LIVE | Claude CONFIRM `+0.87R` (4 traded); its CAUTION blocks `-0.15R` (5) — right |
| **2026-12-23** (pre-market, F&O review) | Claude | — | — | — | F&O option trail `1.2R / 0.8R`; F&O PAPER sized by risk on ₹10L virtual capital, up to 10 lots | Pending Dec 23 session |
| **2026-12-24** (post-market) | Claude (Gemini's audit checked) | `1` / `100%` / `+0.80R` / `+₹347` (`VIKRAMSOLR`) | `5` / `60%` / `+0.095R` / `1.20` / `+₹1,749` | `3` / `33%` / `-0.100R` / `-₹3,048` | `dac8a86` price step; `156bae9` re-plan cap and retry; Claude's no stands; Axis Bank and TMPV names | Refusals right on average (see entry) |
| **2026-12-28** (post-market) | Claude | `2` / `50%` / `-0.26R` / `-₹157` | `4` / `25%` / `-0.397R` / `0.72` / `-₹951` | `0` | NIFTY exceptions for strong setups; `claudeCautionBlocks`; `relVolume` recorded | No strategy profitable over 115 replayed sessions before Claude (see entry) |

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

---

### 2026-12-15 (Midday, 12:05 IST) — Dec 7–15 Study & NIFTY-Direction Decision (Model: Claude)
- **Session KPIs so far (Dec 15, to 12:05 IST):** EQ LIVE: armed 09:07–10:44 and 11:31+; `0` closed, `1` open (`MINDACORP BUY`, `BB_SQUEEZE_BREAKOUT`). EQ PAPER: `6` trades, `0` wins, `-4.90R`, `-₹19,590` — **all 6 tagged `MARKET`, 5 of 6 `HTF_BIAS`**. F&O PAPER: `0` closed.
- **Grading the Dec 15 pre-market hypotheses (partial session):**
  - [MIXED] LIVE fill rate 2–5 — 1 so far. Not a fault: every shadow PAPER entry during 09:07–10:44 was a non-promoted strategy or tagged `HTF_BIAS`/`STOP_FLOOR`, and all of them lost. LIVE refusing them was correct.
  - [REVERT-WATCH] PAPER ≥ 50% WR / positive — 0/6, all against or without the NIFTY direction.
  - [CONFIRMED] Ledger isolation — `MINDACORP` audit rows carry `equity_live`; PAPER rows `equity_paper`.
  - [TOO EARLY] Hardened strategies — `ORB_SUPERTREND` 2 trades today, both lost (both `HTF_BIAS`, now blocked in PAPER).
- **Top verified failures (EQ intraday, Dec 7–15, 188 PAPER trades, `-50.4R`, 0/7 days positive):**
  1. **Trading against or without the NIFTY direction (`MARKET` tag):** `120` trades, `-0.388R`, `-46.5R` (92% of the loss), lost on all 7 days; untagged `68` trades `-0.057R`. Full history: `-0.37R` (152) vs `-0.08R` (243), and the gap holds on every leave-one-day-out split (`-0.34`…`-0.42R` vs `-0.04`…`-0.10R`). Stocks *leading* NIFTY in that bucket: `-0.37R` (127) — the "strong stocks run against NIFTY" exemption does not show up in this data. Quality ≥ 90 exemptions after the structural guards: `-0.26R` (29).
  2. **`HTF_BIAS` (against the stock's own 15-min trend):** after `STOP_FLOOR`/`DAILY_TREND`/`ENTRY_LOCATION`/`LATE_ENTRY`, `-0.306R` (43) vs `-0.073R` (217); F&O `-0.364R` (15). LIVE already enforced it; PAPER did not.
  3. **10:30–11:00 entries:** `-0.40R` (87) vs `-0.12R` elsewhere, bad in both halves (`-0.32R` before Dec 7, `-0.48R` after). Not changed: the learned `slotFilter` is at 19/20 LIVE-eligible trades (`-0.242R`, PF 0.55) and should pause it on its own.
  - Also seen, not acted on: stop-outs cost `-1.34R` avg (entry slip `0.08R` + `0.15R` past the stop + `0.07R` charges; worst under 0.75% stops, already floored today). Stops `1.10–1.50%` lose (`-0.33R`, 99, both periods, `-0.22R` without `ORB_SUPERTREND`) while `0.85–1.10%` and `> 1.50%` win — a middle band losing looks like a strategy-mix effect; watch, don't fit.
- **Small changes applied:**
  1. **Equity LIVE `marketFilter: true`, `marketStrongExempt: false`** (owner chose "LIVE skips" on the data above). `marketFlatRsPct`/`marketAgainstRsPct` stay `0`. PAPER keeps taking these trades tagged `MARKET`. F&O pinned to `marketFilter: false` in `engine-unit.ts`. Simulated LIVE ranking under the new eligibility still promotes 9 profitable strategies (`BB_SQUEEZE_BREAKOUT` out on 1 trade, `SMC_STRUCTURE` in).
  2. **PAPER respects `HTF_BIAS`** (EQ + F&O): `paperRespectFilters: ['HTF_BIAS', 'DAILY_TREND', 'ENTRY_LOCATION', 'LATE_ENTRY']`.
- **VPS config & verification:** `tsc` (engine + web) clean; `838/838` tests pass; both persisted configs updated via `POST /engines/{equity,fno}/auto/config` at 12:05 IST (no restart) and verified in `engine_state`. Code defaults match; deploy at the next safe window.
- **Expected trade-off (told to owner):** on choppy NIFTY days LIVE may take **0–1** trades. Since Dec 4 the rule would have improved 6 of 7 days (`-11.9R` → `+1.6R` on guarded trades) and cost Dec 11 (`+3.33R` given up).
- **Hypotheses to verify (Dec 16–18):**
  1. LIVE: no entries tagged `MARKET`; LIVE trade count 0–3/day; LIVE-eligible shadow trades ≥ 0R average.
  2. EQ PAPER: `HTF_BIAS` blocked → ~15% fewer PAPER trades, PAPER avg R improves by ≥ 0.05R vs the Dec 7–15 baseline (`-0.268R`).
  3. `slotFilter` marks 10:30–11:00 weak within 1–2 sessions; if not by Dec 18, re-check its 20-trade minimum.
  4. F&O PAPER: no `HTF_BIAS` trades; F&O avg R stays ≥ 0.


#### 2026-12-15 (13:00 IST addendum) — Exit / Stop / Target Replay (Model: Claude)
Replayed 387 of 398 EQ intraday trades on Upstox 5-min candles (validated: 140/140 real stop-outs and 52/56 real targets reproduced; the 4 misses are same-bar SL+target touches, scored as SL). Net of charges:
- **Exits are not the leak.** Engine now (SL + target + `TRAIL_R` 1.0/0.4 + stall exit) `-0.097R`; plain SL+target `-0.142R`; trail adds ~`+0.05R`. Stall exit (`NO_FOLLOW_THROUGH`) is neutral (`-0.091R` without it; it helps on 9 days, hurts on 6). On Dec 15 the 4 stall exits booked `-1.62R` vs `~-2.35R` if held (none reached target; PNB would have hit its full stop). **Keep.**
- **Targets are not the leak.** Fixed 1.0R `-0.103R`, 1.5R `-0.144R`, 2.0R `-0.161R`, 2.5R `-0.175R` vs current `-0.097R`.
- **Stops are not the leak.** 1.25×/1.5× wider (same ₹ risk) flip sign between periods (1.5×: `-0.013R` before Dec 7, `-0.174R` after). Only 17 of 176 stopped trades later reached target (no stop-hunting); 69 of 176 (39%) never went `+0.1R` — the entry was wrong from the start.
- **Entries are the leak, and only with NIFTY context.** Entries at the day's extreme (≥ 90% of range in trade direction): with NIFTY `+0.134R` (58, PF 1.43) vs against/without `-0.269R` (51). Wrong half of range: `-0.268R` (46, positive 1/10 days) — `ENTRY_LOCATION` already covers it for trend strategies (misses were pre-Dec 3, counter-trend fades by design, or 0.46–0.50 borderline). Under today's full LIVE rules history is `+0.007R` (157); inside that, extreme-with-NIFTY entries `+0.283R` (39, PF 2.08, 7/12 days) vs the rest `-0.084R` (118).
- **No change made** (2 changes already today; Kaizen limit). **Hypothesis to test Dec 18+:** with-NIFTY trend entries below 90% of the day's range are the remaining drag — check on forward LIVE-eligible shadow trades before adding any rule.

#### 2026-12-15 (13:15 IST addendum) — Wider Equity Universe (owner request; Model: Claude)
Owner asked the engine to consider every intraday opportunity, not 100 stocks (CUPID's 8% spike at 10:35 was never analysed: its day range was already 8.3%).
Live count at 13:00: 255 stocks over ₹60 Cr turnover, 416 over ₹25 Cr; the universe held 100. 49 liquid stocks were excluded only for moving > 5% or ranging > 7.5% (SWIGGY ₹1,843 Cr, CUPID ₹1,355 Cr, SJVN, GAIL, GOLDIAM…).
- **Config (applied on VPS 13:12, no restart):** `autoUniverseSize` 100 → 250 → 350 (schema max 300 → 500; 316 stocks passed the new rules at 13:30), `autoUniverseMinTurnoverCr` 60 → 30 (DEFAULT_AUTO synced).
- **Code (deploys after 15:35; LIVE MINDACORP was open):** `pickUniverse` takes `maxRangePct` and `fillLiquid`; the engine now admits moves/ranges up to 20% (circuit-room and narrow-band guards unchanged) and fills spare slots with every other liquid stock by turnover.
- **LIVE guard `JUMPY_DAY`:** LIVE still refuses cash-intraday entries on stocks past ±5% or a 7.5% range (no LIVE record there; CUPID PAPER: 3 of 4 trades −1.2R). Aggressive PAPER trades them and tags `JUMPY_DAY`, so the filter study measures whether LIVE should open up. **Grade from Dec 22:** JUMPY_DAY-tagged PAPER expectancy vs untagged, LOO by day.

#### 2026-12-15 (13:45 IST addendum) — LIVE per-trade breaker matched to risk sizing (bug fix; Model: Claude)
LIVE froze all entries from ~13:30: `PER_TRADE_LOSS (open loss 5985 breached 5941)` paise. The breaker used `DEFAULT_LIMITS.perTradeLossPct` 1% (₹59 on ₹5,941 capital) while `RISK_BASED` sizing risks `riskPct` 2% — MINDACORP (19 × 801.90, SL 795.81) planned ₹116 risk and tripped it at −₹60, halfway to its own stop. The open-position backstop already used `max(perTradeLossPct, riskPct)`; `limitsNow` (LIVE) now does too. A trade beyond its planned risk (failed stop / gap) still trips it.

---

### 2026-12-16 (Pre-Market) — Dec 15 Audit (Model: Claude)
- **Previous Session KPIs (Dec 15, full day):** EQ LIVE: `1` trade, `MINDACORP BUY` (`BB_SQUEEZE_BREAKOUT`), `TRAILING_STOP` `+0.37R`, `+₹42` net (₹69 gross − ₹27 charges; MFE `+1.10R`, price later 811 then 801.8 — target 813.34 never hit). EQ PAPER: `10` trades, `20%` WR, `-0.455R`, PF `0.27`, `-₹18,197` — **all 10 tagged `MARKET`**, 6 `HTF_BIAS`, 4 `STOP_FLOOR`; no PAPER entry after 11:30. F&O PAPER: `1` trade, `+0.96R`, `+₹2,112`.
- **Grading previous hypotheses:**
  - [MIXED] (Dec 15 AM #1) LIVE 2–5 trades → `1`. NIFTY filter from 12:05 (owner choice), `PER_TRADE_LOSS` breaker bug 13:30–13:45 (fixed `45c7c0b`), and LIVE disarmed by 4 mid-session restarts.
  - [MIXED] (Dec 15 AM #2) PAPER 10–25/day, ≥ 50% WR → `10` trades but `20%` WR. Replayed through today's PAPER rules (`HTF_BIAS`/`DAILY_TREND`/`ENTRY_LOCATION`/`LATE_ENTRY` + stop ≥ 0.75%) Dec 15 is `5` trades `+0.032R`; Dec 7–15 under the same rules: `5–13` trades/day, positive on 4 of 6 days. Afternoons give `0–5` trades — Dec 15's empty afternoon is normal for these rules, not a fault.
  - [CONFIRMED] (Dec 15 AM #3) Ledger isolation — `MINDACORP` in `equity_live`, PAPER in `equity_paper`, F&O in `fno_paper`.
  - [ON TRACK] (Dec 15 AM #4) Hardened strategies — `ORB_SUPERTREND` 2 trades `-2.33R`, both `HTF_BIAS` (now blocked in PAPER); `FAILED_BREAKOUT_TRAP`, `AFTERNOON_BOX_15M`, `OI_WALL_REVERSAL` 0 trades.
  - [ON TRACK, 1 session] (Dec 15 midday #1) No LIVE entry tagged `MARKET` after 12:05.
  - [TOO EARLY] (midday #2) PAPER avg R +0.05R vs `-0.268R` — needs Dec 16–18.
  - [PENDING → Dec 18] (midday #3) `slotFilter` 10:30–11:00: `14` LIVE-eligible trades `-0.192R`, below the 20-trade minimum.
  - [ON TRACK] (midday #4) F&O PAPER: no `HTF_BIAS` trade, `+0.96R`.
- **Top verified failures (Dec 15):**
  1. **Infra — REST budget exhaustion after mid-session restarts:** each restart re-fetched ~300 stocks' candles (~1,000 calls); budget peaked at `167%` and stayed > `100%` ~14:00–15:00; the F&O option-chain sweep (runs only < 85%) was deferred **~90 min**. The market-data WebSocket stayed up all session (connected 13:44, first drop 05:00 IST Dec 16 = Upstox nightly maintenance / token expiry), so equity bars were unaffected. A key that kept coming back empty was re-fetched every sweep (`warmed 1/1` × 89 in 110 min).
  2. **Entry quality — against/without NIFTY:** 10/10 PAPER trades `MARKET`-tagged, 8 losers. Already handled by `84ca7a0` (LIVE refuses; PAPER keeps measuring). `filterStudy` verdicts: `MARKET` HELPS (`-0.324` vs `-0.097`, 156t), `HTF_BIAS` HELPS, `DAILY_TREND` HELPS, `STOP_FLOOR` HELPS.
  3. **Risk bug — `PER_TRADE_LOSS` at 1% vs 2% risk sizing:** froze LIVE 13:30–13:45; fixed and deployed `45c7c0b` (Dec 15).
  - Checked, not changed: `LOW_RR` rated HURTS overall, but inside LIVE-eligible trades only `5` carry it (`+0.514R`, 2 days) — too thin, and `minRewardRisk 1.55` is 1 session old (3–5 session rule).
- **Small surgical change applied (`335e944`):**
  1. **Budget-capped candle warm-up** (`apps/engine/src/warmup.ts`): boot / 09:05 re-seed and the 30 s sweep load NIFTY, F&O underlyings, open positions and the focus stock first; other stocks stop at `WARM_BUDGET_PCT = 70%` of the 30-min budget (later sweeps finish them; re-seed drops their stale bars so yesterday's never pass for today's); a key that stays empty is retried at most every `5 min`.
  - No trading-rule change today: Dec 15's losers are already blocked by Dec 15's rules, and those rules need 3–5 sessions of forward data.
- **VPS Config & Verification:** `tsc` (engine + web) clean; `844/844` tests pass (3 new); engine deployed 07:2x IST pre-market (build, then engine-only swap; no positions open); boot warm-up clean. No `auto` config change. Upstox trading token expired overnight (daily) — owner must log in before 09:15 and re-arm LIVE.
- **Hypotheses to verify (Dec 16):**
  1. REST budget stays `< 85%` all session including the 09:05 re-seed of ~350 stocks; `[fno] deferring option-chain sweep` appears **0** times 09:15–15:30. Check `transport.restBudget` and logs.
  2. Universe 350 runs without scan lag: engine CPU `< 40%`; PAPER entries under current rules `5–13`/day (Dec 7–15 replay range).
  3. LIVE: no `PER_TRADE_LOSS` trip unless a trade's loss exceeds its planned risk; no LIVE entry tagged `MARKET`.

#### 2026-12-16 (13:15 IST addendum) — No F&O trades: market WebSocket refused + budget gate bug (Model: Claude)
- **Market-data WebSocket refused all day (HTTP 403):** from 05:20 IST Upstox refused the feed ("2 WebSocket connections per account"); still 403 after the 07:27 login (re-tested by hand from the VPS at 13:10). The VPS holds only one Upstox socket (portfolio feed), so the other slot is held outside this server (another app/script/device on the same Upstox account). The engine fell back to REST quote polling every 2 s.
- **Bug:** `restBudgetPct()` added the quotes bucket and the candle/option-chain bucket and divided by 1,400. Quote polling alone held it at 85–93%, so the F&O option-chain sweep (needs < 85%) was deferred all morning — although option chains draw from the separate candle/chain bucket (1,200/30 min), which was nearly empty. → **0 F&O trades.**
- **Fix:** F&O sweep and candle warm-up now gate on the candle/chain bucket only (`heavyBudgetPct`). Deploy after 15:35 (no mid-session restart).
- **Also:** equity LIVE was never armed today (no arm event in `audit_log`); EQ PAPER working (5 closed, 7 open by 13:07).

#### 2026-12-16 (14:00 IST addendum) — Book review: *How to Make Money in Intraday Trading* (owner brief `intraday-trading-engine-review.md`; Model: Claude)
Mapped the brief to the engine and replayed the testable rules on 385 EQ intraday trades (Nov 20 – Dec 14, Upstox 5-min candles, net of charges; baseline reproduces the Dec 15 replay: same sign 374/385; 2 KOTAKBANK trades dropped for a price-scale mismatch).
- **Already in the engine:** CPR/PDH-PDL (`PDH_PDL_CPR`; formula `PP=(H+L+C)/3`, `BC=(H+L)/2`, `TC=2PP−BC`, prior completed session only — verified correct), 15-min trend (`HTF_BIAS`), daily EMA20/50 (`DAILY_TREND`), entry location vs VWAP/day range, gap/opening-range strategies, failed-breakout trap, structural stops, ATR trail, stall exit, daily loss / per-trade / consecutive-loss breakers, kill switch, reconciliation, reason codes (`blockers`, `paperSkipped`), filter study.
- **Trailing variants: no gain** (Do-Not-Repeat row added).
- **Context features (PAPER-eligible 217 / LIVE-eligible 157):** EMA 20/50/200 stack, CPR width, open inside/outside prior range, side of PP, rejection wick, giant/tiny prior bar, distance from 20-EMA — differences small or flip between halves; not acted on. Rejection-wick entries `+0.183R` (29) but `-0.31R` after Dec 7 (4) — watch.
- **Morning range (book §6) — implemented as a measured filter:** entries after 10:15 when the 09:15–10:15 range < 0.6× prior daily ATR: `-0.191R` (56) vs `+0.008R` kept; 9 days helped / 3 hurt; same sign at 0.4–0.8× ATR and both halves. LIVE-eligible `-0.155R` (41) vs `+0.020R`, mostly pre-Dec 7. Opposite of the book's "narrow morning → expansion": here a quiet first hour means our setups lack follow-through. New `narrowMorningFilter` (default **off** for LIVE, `narrowMorningAtr 0.6`), PAPER tags `NARROW_MORNING`, dashboard chip "Quiet first hour". **Grade from Dec 23:** `NARROW_MORNING` in `filterStudy` — switch LIVE on only if blocked < passed by ≥ 0.1R over ≥ 30 forward trades.
- Not implemented (no reliable data or not testable yet): news/event catalysts, sector/peer alignment, pyramiding (stays disabled), range-fade module.

#### 2026-12-16 (14:30 IST addendum) — Why today's entries failed (Model: Claude)
Engine deployed 13:36 IST at the owner's request (no LIVE position open; equity + F&O in PAPER): `c22d32a` + `375061d`. After restart: 0 F&O sweep deferrals; warm-up held at the 70% candle/chain cap (~50 of 301 new stocks waited, then filled).
EQ PAPER closed by 14:00: 8 trades, 2 winners (`HUBTOWN +1.47R`, `INA +1.83R`), 6 losers. Replayed each loser on 1-min candles:
- **Stops were not the problem:** after the exit none of the 6 reached its target; 3 later hit the full stop or beyond. The 4 `NO_FOLLOW_THROUGH` exits saved money (HINDALCO would have been `-1.23R`, NATIONALUM `-0.59R`).
- **The entries were late:** all 6 entered 0.6–1.5R beyond VWAP; 4 at 89–101% of the day's range in trade direction, 2 right after a 0.9–1.1R 15-min spike; NIFTY flat (`-0.30%`…`+0.02%` over 30 min); 4 of 6 between 12:05 and 12:45. Historically (385 trades) VWAP distance and run-up do **not** separate losers (1–1.5R beyond VWAP was the best guarded bucket, `+0.31R`), so no new filter from that.
- **What they share is a guard LIVE already enforces:** 5 of 6 tagged `STOP_FLOOR` (0.71–0.85% stops), 3 `MARKET`, 2 `JUMPY_DAY`. LIVE would have taken 1 of the 6 (NATIONALUM `-0.27R`).
- **Change (config, no restart; VPS persisted 14:2x):** equity PAPER now respects `STOP_FLOOR` (LIVE's 0.85% / 0.12× daily-ATR stop floor). Guarded EQ PAPER since Dec 3: 0.75–0.85% stops `-0.269R` (19) vs `+0.045R` (117), worse on 4 of 6 days; `filterStudy` STOP_FLOOR = HELPS (`-0.305` vs `-0.128`, 135t); LIVE ranking already excludes them. Expect ~15% fewer PAPER trades. **Grade Dec 17–19:** PAPER avg R ≥ Dec 7–15 guarded baseline; no drop in LIVE-eligible shadow trades (they never had these stops).


---

### 2026-12-17 (Mid-Morning, 10:05 IST) — WS/Budget Fix + Book Ideas Tested & Implemented (Model: Antigravity)
- **Infra Fixes Deployed (`d64ea8b`, zero open LIVE positions):**
  - Market-hours WS lifecycle (`08:55–15:40 IST` clean code-1000 close overnight so Upstox's `00:00–05:30 IST` maintenance stops leaking both account WS slots), `10s` abnormal-drop backoff, `seedingWarmup` concurrency mutex (fixed 4× overlapping 09:05 warm-up bursts), immediate `HTTP_POLLING` failover on `403`, and adaptive HTTP polling (`5s` default, `3.5s` with LIVE open positions, `8s/12s` above `65%/85%` budget). Live REST budget dropped from `100%` (`1,795/1,400`) to `13.5%` on boot / `65%` after warming 231 stocks with `0` 429s.
- **Book Ideas Tested (`intraday-trading-engine-review.md`, Gujral & Vaidya 2018):**
  1. **Cost-Inclusive Risk-Per-Unit Sizing (§K) — PROVEN & ENABLED:** Across `413` EQ intraday trades (`148` SL exits, avg `-1.273R`; `61` guarded SL exits, avg `-1.174R`; LIVE `charges = 0.203R`), simulating `₹6,000` LIVE (`riskPct = 2%`) across all `204` guarded trades showed raw price-only sizing actually risked **`2.44%`** per stop-out vs **`1.91%`** with cost-inclusive sizing (`extraRiskPerUnit = 6 bps`, `fixedCostPaise = ₹25`, capped at `25%` of risk budget), with **`204/204`** still clearing the `₹2,000` min ticket. Implemented in `packages/risk/src/sizing.ts` + `apps/engine/src/main.ts`.
  2. **Two-Sided Chop (`TWO_SIDED_CHOP`, §1/§11/§13) — PAPER-MEASURED, LIVE OFF:** Implemented `twoSidedChopReason()` (≥4 VWAP crosses in last 12 bars or both 15m ORH and ORL closed beyond today), `chopFilter` (default `false`), PAPER tag `TWO_SIDED_CHOP` in `filterStudy`, and dashboard chip.
  3. **Live NSE Sector Peer Breadth (`SECTOR_AGAINST`, §2/§14) — PAPER-MEASURED, LIVE OFF:** `sectorOf()` covers `66%` (`263/398`) of traded symbols. Implemented zero-extra-API `computeSectorBreadth()` directly on `refreshAutoUniverse()`'s 2,440 batch quotes, `sectorBreadthFilter` (default `false`, `minSectorBreadthPct = 35`), PAPER tag `SECTOR_AGAINST` in `filterStudy`, and dashboard chip.
- **Deploy Timing:** Committed & pushed to `origin/main` — **deploy after 15:35 IST** (safe deploy window; no mid-session restart).
- **Hypotheses to Verify (Dec 18–24):**
  1. Actual realized stop-out loss on `RISK_BASED` trades drops from `-1.17R / -1.27R` toward `-1.00R` with zero increase in `<₹2,000` ticket rejections.
  2. `TWO_SIDED_CHOP` and `SECTOR_AGAINST` accumulate ≥20–30 tagged PAPER trades in `filterStudy` — enable in LIVE only if `blocked < passed` by ≥0.10R across leave-one-day-out splits.

#### 2026-12-17 (10:45 IST addendum) — `NO_FOLLOW_THROUGH` (`stallExit`) Killed 5/5 Supertrend Winners (Model: Antigravity)
- **Trigger:** Owner flagged `KPITTECH BUY` (`SUPERTREND_MOMENTUM`, `09:40:13 @ ₹542.07`, SL `₹533.10`) exiting via `NO_FOLLOW_THROUGH` at `10:10:45 @ ₹539.38 (-0.34R)` right before rallying to `₹547.15 (+0.57R MFE)`.
- **Real Data Verification (Upstox 1-min candles across all 9 live `NO_FOLLOW_THROUGH` exits, Dec 15–17):**
  - Actual (`stallExit: true`, 30m / 0.30R): **`-3.78R`** (`-0.420R/t`).
  - Counterfactual held (`stallExit: false`, full SL/target/TRAIL_R/EOD): **`-0.96R`** (`-0.107R/t`) → **`+2.82R` better**, improving **3/3 sessions** (Dec 15: `-1.62R → -0.89R`, Dec 16: `-1.81R → -0.38R`, Dec 17: `-0.34R → +0.31R`).
  - **5/5 (`100%`) `SUPERTREND_MOMENTUM` stall exits were winners cut at normal consolidation lows:** `KPITTECH` (`-0.34R → +0.31R`), `RRKABEL` (`-0.38R → +0.61R`, MFE `0.99R`), `NATIONALUM` (`-0.27R → +1.11R`, MFE `1.27R`), `POLICYBZR` (`-0.36R → +0.39R`), `ADANIENT` (`-0.19R → +0.82R`) — `-1.54R` actual vs **`+3.24R`** held (`+4.78R` destroyed). Note: Dec 16 14:30 mid-day check predated `NATIONALUM`'s 14:00–15:05 selloff to `₹290.90` / `₹292.05`.
  - Wider windows `60m/0.25R` (`-3.74R`) and `90m/0.20R` (`-3.84R`) still killed the trend winners; matches Dec 15 387-trade replay (`-0.097R` with stall vs `-0.091R` without).
- **Fix:** Default `stallExit: false` in `apps/engine/src/live.ts`, wire live `stallEnabled: () => this.auto.stallExit` into `Trader` (`apps/engine/src/trader.ts`, `apps/engine/src/engine-unit.ts`) so open/recovered positions respect config immediately, sync VPS `engine_state` (`POST /engines/{equity,fno}/auto/config` with `{"stallExit":false}`), and deploy.
- **Hypothesis to Verify (Dec 18–22):** `SUPERTREND_MOMENTUM` and overall EQ PAPER/LIVE expectancy improve with zero `NO_FOLLOW_THROUGH` cuts at pullback troughs, without full stop-out rate spiking above baseline.

#### 2026-12-18 (12:35 IST addendum) — Claude Haiku 5.5 equity entry verification added, OFF by default (owner request; Model: Claude)
- **What:** new equity-only gate `claudeMode` (`OFF`/`PAPER`/`LIVE`/`BOTH`, default `OFF`) verifies each entry's entry price, stop and target with `claude-haiku-5-5` after the consensus; consensus models unchanged. Details in `SYSTEM_CONTEXT.md` §4.
- **Live API check (3 fixtures, real key):** thinking `adaptive` at effort `low` REJECTed a stop above a long entry (`SL BAD`) and a stop-in-noise trade against NIFTY (`SL TIGHT`, `AGAINST_MARKET`); thinking `off` was faster (2.9 s vs 4.5 s) but called the inverted stop merely `TIGHT`, so `adaptive` is the default. ~650 output tokens, ~$0.0005 a call.
- **Not yet evidence of edge:** no trade outcomes yet. To measure before trusting it in LIVE, run `claudeMode: PAPER` with `claudeEnforcePaper: false` for 3–5 sessions and read `filterStudy` → `CLAUDE_REJECT` (HELPS / HURTS), leave-one-day-out.

---

### 2026-12-18 (Post-Market, 18:10 IST) — Dec 16–18 Audit, Claude Haiku's First Session, LIVE R:R Floor (Model: Claude)
- **Previous Sessions' KPIs:** EQ LIVE: **not armed Dec 16, 17, 18** (no arm event in `audit_log` since Dec 15) — 0 trades. EQ PAPER: Dec 16 `13` / `-0.165R`, Dec 17 `22` / `-0.317R`, Dec 18 `23` / `48%` WR / `-0.141R` / `-₹9,679`. F&O PAPER Dec 18: `6` / `67%` / `+0.223R` / `+₹225`.
- **Dec 18 trade-by-trade replay (Upstox 1-min candles, all 23 EQ PAPER trades):**
  - **Exits worked:** actual `-3.24R` vs `-6.96R` (gross) if every trade had been held to stop / target / EOD. The trail banked POLICYBZR `+0.95R` (held: full stop `-1R`, it ended `-2.1R`), HEGRAPHITE `+0.97R` (held: `-1R`), HEGAM `+0.56R` (held: `-1R`). It gave up some on TECHM / FRACTAL / VBL (`+0.3R` each left).
  - **Entries failed:** 12 losers; 9 never got beyond `+0.4R`. 8 kept losing after the stop (GMRAIRPORT, IVALUE, LAURUSLABS, LENSKART, ACE, SHIPROCKET — `-5.2R` past its stop — TMCV, SWIGGY). Only 3 were "stopped then ran": UNIONBANK (`+1.85R` by EOD), NYKAA (`+1.05R`), HUBTOWN (`+0.91R`) — no stop-width fix in that.
  - 17 of 23 were `MARKET`-tagged (bought while NIFTY was `-0.5%` on the day at 09:30–10:30).
- **Claude Haiku 5.5 — first session (PAPER, enforced from 12:46, 4 calls, $0.003):**
  - `PARAGMILK BUY` (INSIDE_BAR_15M, 13:30 + 13:38) **REJECT** (`POOR_RR`, `JUMPY_STOCK`, `WEAK_STRATEGY`) → stock hit the target at 13:53 (`+1.30R`) and ran to ₹399.5. **Wrong** — every reason was an engine tag/record, not something in the bars.
  - `PARADEEP BUY` **CAUTION** (`TARGET_PAST_RESISTANCE`) → retest order expired unfilled; had it filled (14:26) it hit the stop at 14:54 (`-1R`). **Right.**
  - `SWIGGY BUY` (VWAP_PULLBACK, 14:00) **CAUTION** (`LATE_CHASE`: entry after a 1.7× ATR spike to the day high) → half size, stopped `-1.19R` (`-₹2,207`, saved ≈ ₹2,200). **Right.**
  - Verdict: too few calls to judge. Its two right calls read the bars; its wrong call repeated tags. With PAPER enforced, a rejected trade leaves no outcome, so Claude could never be graded.
- **Multi-day checks (EQ intraday, 458 trades; "guarded" = current PAPER structural rules):**
  - **R:R band:** guarded with-NIFTY (LIVE-like) R:R `1.55–1.7`: `-0.170R` (35), negative on 9 of 10 days, `-0.728R` (9) since Dec 7; `1.7–1.9`: `+0.395R` (30); all guarded `1.55–1.7` `-0.257R` (60) vs `1.7–1.9` `+0.319R` (41). Rule "R:R ≥ 1.7" beats "≥ 1.55" on **16/16** leave-one-day-out splits (~`+0.13R`/trade). Mechanism: below 1.7 the target was capped by a nearby level or the fill chased.
  - **Watch, not acted on (4 days only):** since Dec 15, guarded trades *with* NIFTY `-0.532R` (14, 0/3 days positive) vs `MARKET`-tagged `+0.016R` (36). Opposite of the Dec 7–15 study; `filterStudy` still MARKET = HELPS (`-0.271` vs `-0.131`, 198t). Do not flip without multi-week data and the owner.
  - `TWO_SIDED_CHOP` `-0.285R` (10), `SECTOR_AGAINST` `-0.767R` (4) — still below the 20–30 trade bar.
- **Changes applied:**
  1. **Equity LIVE `minRewardRisk` 1.55 → 1.7** (`DEFAULT_AUTO` + VPS). PAPER still trades 1.55–1.7, tagged `LOW_RR`. F&O unchanged.
  2. **Claude measured, not obeyed, in PAPER:** `claudeEnforcePaper` default and VPS → `false` (PAPER trades a reject tagged `CLAUDE_REJECT`). New `claudeStudy` (`/engines/equity/analysis` + Claude panel): closed trades' net R by Claude verdict, read from `trade_log.metadata.ai.claude.verdict`.
  3. **Claude prompt:** evidence numbers refreshed from today's data; Claude must not REJECT on tags / R:R / record / time alone — it must name a concrete problem in the levels or bars.
- **VPS Config & Verification:** `tsc` (engine + web) clean; `865/865` tests pass (2 new); deployed post-market; equity config persisted (`minRewardRisk 1.7`, `claudeEnforcePaper false`).
- **Owner action:** LIVE was not armed Dec 16–18 — log in to Upstox and arm LIVE before 09:15 if LIVE trading is wanted.
- **Hypotheses to verify (Dec 19–24):**
  1. `claudeStudy`: after ≥ 20 Claude-verified PAPER trades, REJECT avg R < CONFIRM avg R by ≥ 0.2R on leave-one-day-out → then consider `claudeMode: BOTH` for LIVE. If REJECT ≥ CONFIRM, Claude adds nothing; keep it PAPER-only or off.
  2. LIVE-eligible shadow trades (R:R ≥ 1.7, with NIFTY) average ≥ 0R; `LOW_RR`-tagged PAPER trades (1.55–1.7) keep averaging below untagged.
  3. With-NIFTY vs `MARKET`-tagged guarded PAPER: re-check the Dec 15–18 reversal on Dec 19–24 data before any filter talk.

---

### 2026-12-21 (Post-Market, 19:45 IST) — Every trade replayed on Upstox 1-min candles; Claude graded on all 25 calls (Model: Claude)
- **KPIs:** EQ LIVE: **not armed** (no `ARM` in `audit_log`). EQ PAPER `12` / `33%` WR / `-0.389R` / `-₹17,699`. F&O PAPER `3` / `+0.204R` / `+₹2,394`. NIFTY `-0.65%`, high at 09:15, low 14:29 — a one-way down day.
- **Grading Dec 18 hypotheses:**
  - [OPEN — measure was flawed, fixed today] Claude ≥ 20 trades, REJECT < CONFIRM: 17 trades (REJECT `-0.50R` 9, CAUTION `-0.42R` 7, CONFIRM `+0.73R` 1), but **all 9 REJECTs were on `MARKET`-tagged trades** LIVE never takes. See below.
  - [CONFIRMED] `LOW_RR` below untagged: EQ today `-0.57R` (7) vs `-0.14R` (5).
  - [REVERT the Dec 15–18 "reversal" watch] With-NIFTY vs `MARKET`: today `+0.06R` (3) vs `-0.44R` (13); Dec 1–14 `-0.07R` (203) vs `-0.36R` (140). The NIFTY filter stays; `filterStudy` MARKET = HELPS (`-0.281` vs `-0.128`, 444t).
- **Trade-by-trade (1-min candles):**
  - All **9 equity longs bought against the falling NIFTY** (`MARKET`): `-4.85R`; 7 lost, 6 full stops. They entered at 73–98% of the day's range after a 0.5–3.7R run-up. After the stop, none came back to entry (best after-stop move `+0.27R`, POLICYBZR) — stops were right, entries were wrong *for the market*.
  - The 3 shorts (with the NIFTY): UJJIVANSFB `+0.73R`, IRFC `+0.55R`, REDINGTON `-1.10R` (filled at the day low, never went `+0.04R`).
  - **LIVE rules would have taken 2 trades, `+1.28R`** (UJJIVANSFB, IRFC; IRFC's strategy is not in the LIVE top 10, so LIVE ranking: 1 trade, `+0.73R`). LIVE was not armed.
  - Exits: actual `-4.67R` vs held-to-stop/target/EOD `≈ -4.74R` gross — not the problem. ENCUBE trailed out at 12:02 (`+0.57R`) two minutes before its target (`+1.74R`); DRREDDY PE `+0.88R` vs `+1.54R` held; INFY CE time stop saved `0.8R`. Trail variants are in the Do-Not-Repeat registry; no change.
  - Strategies: `SUPERTREND_MOMENTUM` 4 longs `-2.43R`, `VWAP_PULLBACK` 3 longs `-1.84R`, all against the NIFTY. `VWAP_PULLBACK` fills 0.5–0.9R above VWAP are its resume-bar trigger working as coded, not a bug. Since Dec 7 both lose even with the NIFTY (`-0.20R` 20, `-0.35R` 16); neither is in the LIVE top 10.
- **Claude — all 25 calls graded on candles (entry at the call, to stop / target / 15:05), not only the 12 that traded:**
  - Against the NIFTY (LIVE never sees these): REJECT mostly right, but `AGAINST_MARKET` is the market filter LIVE already applies.
  - **With the NIFTY (what LIVE would ask it): REJECT `+0.31R` (4: JIOFIN `+1.52R` and VAML `+0.86R` rejected winners), CAUTION `+0.34R` (6), CONFIRM `+0.82R` (1).** Following Claude's REJECTs in LIVE today would have given up ~`+1.2R`.
  - Its main with-NIFTY reasons were `LATE_CHASE` / `STOP_IN_NOISE`. Multi-day test of "late entry" (425 EQ intraday trades Dec 1–21, 1-min candles): over the **129 LIVE-like trades, fills in the top 15% of the day's range earned `+0.109R` (52) vs `-0.153R` (77); top 5% `+0.313R` (20)** — filtering them hurts on 13/13 leave-one-day-out splits. Chasing strength only loses against the NIFTY. 30-min run-up ≥ 0.75R: `-0.108R` vs `-0.006R` but not monotonic (≥ 1.5R `+0.198R`) — watch only.
  - Latency: median ~6.1 s, 2 of 25 calls timed out at 10 s (NTPC, INDHOTEL). Cost `$0.015` for the day.
  - Consensus AI (3 local + LLMs) on LIVE-like trades: CONFIRM `-0.046R` (97), CAUTION `-0.474R` (13), REJECT `-0.314R` (4) — it separates; grade A+ vs A does not (`-0.217R` vs `-0.162R` overall). No change.
- **Ranking:** LIVE top set = SMC_STRUCTURE, INSIDE_BAR_15M, EMA_CROSS_9_21, PDH_PDL_CPR, HOLY_GRAIL_15M, GAP_PULLBACK_15M; two of them on 2 LIVE-eligible trades (owner policy: promote from 1 trade). No change.
- **Changes applied:**
  1. **Claude prompt:** a with-NIFTY entry at the day's high/low is strength, not a chase; LATE needs the bars to show the move turning, or a trade against the NIFTY after a spike. Evidence numbers added. Claude stays PAPER-only (`claudeMode` unchanged).
  2. **`claudeStudyLive`** (`/engines/equity/analysis` + Claude panel): Claude's study over trades LIVE's other filters would have taken (`claudeDecidesInLive`), the only trades its verdict could decide in LIVE. Judge Claude for LIVE on this row only.
- **VPS Config & Verification:** `tsc` (engine + web) clean; `897/897` tests (2 new); no `AutoConfig` default changed (no VPS config sync needed); deployed 19:5x IST, no position open on any engine, before the US 20:00 open.
- **Owner action:** LIVE was not armed again. Log in to Upstox and arm equity LIVE before 09:15 if LIVE trading is wanted.
- **Hypotheses to verify (Dec 22–26):**
  1. With the prompt change, Claude's with-NIFTY `LATE_CHASE` share falls and `claudeStudyLive` REJECT averages below CONFIRM by ≥ 0.2R over ≥ 20 LIVE-decidable trades, leave-one-day-out. If not, keep Claude PAPER-only or turn it off.
  2. LIVE-like fills in the top 15% of the day's range keep beating the rest (re-run the 1-min study on Dec 22–26).
  3. Claude timeouts stay ≤ 1 in 20 calls at the 10 s limit; if not, raise `CLAUDE_TIMEOUT_MS` before any LIVE use.

#### 2026-12-21 (20:15 IST addendum) — PAPER = LIVE rules, unlimited; top 10 first, others only on Claude CONFIRM (owner request; Model: Claude)
- **Owner request:** PAPER must follow LIVE's settings, without LIVE's capital and trade limits, so both can be judged on the same rules; the LIVE top 10 strategies trade first, and another strategy may trade a strong entry — "Claude confirmation or score more than 75" — in PAPER and LIVE.
- **Data behind it (EQ intraday Dec 1–21, LIVE-like = passes today's LIVE filters, 129 trades, net R):** today's LIVE top set `+0.251R` (47) vs other strategies `-0.218R` (82) — in-sample (the ranking was built on these trades), but the gap is large, so PAPER should trade LIVE's strategy list.
- **"Score > 75" not adopted, data against it:** outside the top set, quality > 75 `-0.270R` (66, `-17.8R`) vs ≤ 75 `-0.002R` (16); both halves negative (`-0.22R` Dec 1–10, `-0.67R` Dec 11–21); quality 86–100 `-0.31R` (47), so the existing strong-setup override (`liveStrongOverride`, quality ≥ 88) is in the losing bucket too. Left as the owner set it (on, 88); owner to decide whether to turn it off.
- **Rejected idea:** "only buy near the day's high" (fills in the top 15% of the range, LIVE-like trend strategies `+0.115R` vs `-0.116R`) — the gain is all Dec 1–4; from Dec 7 `-0.29R`, non-monotonic across thresholds. Noise; not a filter.
- **Changes:** `paperMirrorLive` (on) and `claudeConfirmUnranked` (on), see `SYSTEM_CONTEXT.md` §7; PAPER caps default 1000 (entries/day, open, per strategy/side/sector). Dashboard: "PAPER = LIVE rules" and "Outside top 10: Claude CONFIRM" chips. VPS equity + F&O config persisted.
- **Trade-off:** strategies outside the top 10 now trade only on Claude CONFIRM (1 in 23 calls today), so their records change slowly and the ranking learns slowly. If the LIVE set goes stale, switch `paperMirrorLive` off for a research week.
- **Hypotheses (Dec 22–31):** (1) PAPER avg R ≥ the Dec 1–21 LIVE-like `-0.047R` and positive over 10 sessions; (2) Claude-CONFIRMed outsider trades (`metadata.ai.claude.unranked`) average ≥ 0R over ≥ 15 trades, else turn `claudeConfirmUnranked` off; (3) PAPER trades/day ≈ LIVE-eligible setups (2–10), no runaway bursts with the caps lifted.
- **Follow-up (20:2x IST, owner):** "top ten just for priority, not block; outside top trade with confirmation; fill the list to 10 by performance; PAPER and LIVE same settings from now on, PAPER unlimited; every improvement applies to both." → Claude CONFIRM now also clears the losing-record pause and failed-validation block for outsiders (only the enabled-strategy list and F&O still block); `liveTopFill` (on) fills the top 10 by ranking score after the net-profitable ones. VPS equity + F&O persisted.
- **Why only 1 Claude CONFIRM in 23 answers (20:4x IST):** (1) 12 of 23 calls were aggressive-PAPER longs against the falling NIFTY — no longer sent under `paperMirrorLive`. (2) On the 11 with-NIFTY calls Claude found a problem in 10, because its prompt flagged normal trend trades: target beyond today's high/low = FAR (3 with-NIFTY flags, all winners, `+0.97R`), "stop inside swing noise" = TIGHT (3, `+0.74R`), rr under 1.3 = NEAR/POOR_RR (5, `+0.10R`); one concern = CAUTION, two = REJECT, so CONFIRM was nearly impossible. Multi-day (372 EQ intraday trades, 1-min candles): targets beyond the day's high/low are 77% of all trades and 89% of LIVE-eligible ones and did no worse (`-0.24R` vs `-0.31R`); stops under 1.5× 5-min ATR no worse (`-0.02R` vs `-0.31R`); the engine re-checks rr at the live price after Claude anyway.
  - **Prompt recalibrated:** a target beyond today's extreme is normal (FAR only past > 1 daily ATR or a level the bars just rejected); TIGHT only by the numbers (< 1× a5, rk < 0.85, < 0.15× daily ATR); never NEAR/POOR_RR for rr alone; a note the rules call normal does not withhold CONFIRM.
  - **A/B on 7 of today's with-NIFTY setups (inputs rebuilt from 1-min candles, real model):** old prompt 0 CONFIRM / 5 CAUTION / 2 REJECT; new 2 / 5 / 0. New CONFIRMs: IIFL (`+1.25R`, right), FEDERALBNK (`-1.00R`, wrong). No more REJECTs of winners for target/noise reasons.
  - **Risk:** a CONFIRM now lets an outside-top-10 strategy trade, and those strategies averaged `-0.22R` LIVE-like. Grade with `metadata.ai.claude.unranked` (≥ 15 trades ≥ 0R, else turn `claudeConfirmUnranked` off).

#### 2026-12-21 (21:00 IST addendum) — Best LIVE = PAPER settings from all trades (owner request; Model: Claude)
Base = EQ intraday PAPER trades Dec 1–21 that pass every current LIVE filter and R:R ≥ 1.7 at the fill: **`+0.180R` a trade (42, 11 days)**; per day positive Dec 1–15, slightly negative Dec 16–21 (`-0.27`, `-1.04`, `-0.20`, `-0.38`R) — small sample, watch.
- **Kept (each tested inside that base, leave-one-day-out):** NIFTY filter on (`filterStudy` HELPS), `relativeStrength` off (HURTS), `htfBias`/`dailyTrendFilter`/`entryLocationFilter` on (HELPS), stop floor 0.85% / 0.12× daily ATR, `minRewardRisk` 1.7 (1.7–2.0 `+0.23R` 36; ≥ 2.0 `-0.14R` 6 — too few for a cap), `minQuality` 70 (quality non-monotonic: <80 `+0.37R`, 80–96 `-0.18R`, ≥96 `+0.36R`), both sides (BUY `+0.19R` / SELL `+0.17R`), `slotFilter` on (learning: 10:00–11:00 base `-0.16R` 17 vs `+0.41R` rest, but the slot study has 16 + 8 trades there — it pauses a slot at 20 trades ≤ −0.15R by itself; a hard time block is in the Do-Not-Repeat registry).
- **Not switched on, too little data inside the base:** `chopFilter`, `sectorBreadthFilter`, `narrowMorningFilter` (1 tagged trade each).
- **Changed:** equity `liveStrongOverride` → **off** (default + VPS): outside the top list, quality ≥ 86 lost `-0.31R` (47 LIVE-like); outsiders now trade only on Claude CONFIRM (`claudeConfirmUnranked`).
- **F&O (89 trades, `-0.018R`):** already has `htfBias` (tagged `-0.12R` vs `+0.01R`) and `entryLocationFilter` (`-0.29R` vs `+0.01R`) on; `marketFilter` stays off (MARKET-tagged `+0.11R`, 29); `minRewardRisk` stays 1.55 (1.55–1.7 `-0.22R` 19, but halves disagree: Dec 1–10 worse, Dec 11–21 better). Worst strategy `OI_WALL_REVERSAL` (`-0.20R`, 37) is outside the F&O top list and now blocked. F&O `liveStrongOverride` left on (no F&O evidence either way). `TIME_STOP` exits `-0.275R` (34) — counterfactual needs option candles; next study.

---

### 2026-12-22 (Post-Market, 16:45 IST) — First session with PAPER = LIVE rules; what the refused stocks did (Model: Claude)
- **Query fix first:** the review filter `exit_time >= 'YYYY-MM-DD'::date AT TIME ZONE 'Asia/Kolkata'` drops early closes. Use `exit_time >= timestamptz 'YYYY-MM-DD 00:00+05:30'`. Dec 21 was really EQ `16` / `-0.347R` / `-₹20,942` (not 12); the Dec 1–21 studies used entry-date exports and are unaffected.
- **KPIs:** EQ LIVE not armed (no `ARM`). EQ PAPER `5` / `80%` / `+0.661R` / `+₹12,257` — all 5 SELLs on a NIFTY `-0.41%` day (09:15 high, 12:41 low). F&O PAPER `2` / both full stops / `-1.161R` (DATAPATTNS CE stopped in 5 min; RELIANCE PE stopped, then ran `+1.39R`).
- **Grading Dec 21 hypotheses:** (1) PAPER ≥ `-0.047R`: **+0.661R** day 1 [ON TRACK]; (2) Claude-CONFIRMed outsider trades: none yet — every outsider got CAUTION [OPEN]; (3) PAPER trades/day 2–10, no bursts: 5 EQ [CONFIRMED]. Claude prompt (Dec 21): 12 calls, 5 CONFIRM / 7 CAUTION / 0 REJECT (was 1 / 8 / 14).
- **Trades on 1-min candles (actual vs held to stop/target/15:05):** CGPOWER `+0.53` (held `+0.80`), APOLLO `+1.18` (held `-1.00` — the trail saved `2.2R`), APLAPOLLO `+0.50` (`+0.24`), ANANTRAJ `+1.48` (held `+3.20`: target at 11:51, an hour after the trail exit), LALBABA `-0.40` (`-0.46`). Trail net `+0.5R` vs holding. Trail variants stay in the Do-Not-Repeat registry.
- **Claude, graded from each call at its own levels:** CONFIRM 4 traded `+0.87R` avg (ANANTRAJ `+2.79R`, CGPOWER `+0.90R`) + HCLTECH confirmed but R:R-refused `+0.40R`. CAUTION blocks of outside-top-10 strategies (ORB_SUPERTREND ×3, SUPERTREND_MOMENTUM ×2): UNIONBANK `-0.30`, VBL `-0.24`, NAUKRI `-0.15`, FIVESTAR `-1.00`, NAM-INDIA `+0.92` → `-0.15R` avg, 4 of 5 losers/flat — the blocks were right. TATAMOTORS: no NSE instrument key (renamed after the demerger), not graded. Two days with the NIFTY: CONFIRM `+0.78R` (6) vs CAUTION `+0.02R` (12).
- **R:R refusals (6 setups, 1.61–1.69 at the live price, IIFL 1.41):** consensus AI answers in 1–3 ms, so this is not AI latency — setups sit right at the 1.7 line and a few paise flip them. Afterwards in the signal direction: IIFL best `+6.9%`, BANDHANBNK `+2.75%` (closed `-0.2%`), HCLTECH `+1.44%` (`+0.40R`), NAM-INDIA `+1.40%` (`+0.92R`), LENSKART went against (`-1.3%`). The 1.7 floor rests on 16/16 leave-one-day-out splits; 2 graded outcomes do not overturn it — measure instead (below).
- **Change (`refused_entries`, migration 0018; PAPER and LIVE):** every entry that passed all rules and was then refused (Claude, consensus AI, R:R at the live price, sizing/funds) is saved with its levels, first per stock/side/strategy/day, and graded every minute on the engine's 5-min bars to stop (first when a bar spans both), target or 15:05. `/engines/:engine/analysis` → `refusedStudy` (30 days, per reason) + `refusedToday`; dashboard panel "Refused entries — what happened". Today's Claude-checked refusals backfilled from the 1-min replay.
- **Hypotheses (Dec 23–31):** (1) `refusedStudy` CLAUDE `wouldHaveR` stays < 0 (blocks save money) over ≥ 15 rows; (2) RR refusals at 1.6–1.7: if `wouldHaveR` ≥ +0.2R over ≥ 20 rows on most days, test a small post-AI tolerance (re-check at 1.6) — not before; (3) PAPER avg R stays > 0 over 5 sessions.
- **Per-stock follow-up (17:30 IST):** every refused/questioned short peaked 12:06–13:40, at the NIFTY's 12:41 low, then gave back as the NIFTY rallied `+0.77%` into the close. Claude's 6 blocks: 5 right by outcome (TATAMOTORS `-0.02R`, UNIONBANK `-0.30R`, VBL `-0.24R`, NAUKRI `-0.15R`, FIVESTAR `-1.00R`), 1 wrong (NAM-INDIA `+0.92R`, cautioned `AGAINST_MARKET` although the NIFTY was down `0.76%` and the engine's market filter had passed — a misread of its own input). Only VBL and NAUKRI were right for the stated reason. **Watch (not acted on):** gains given back after an intraday NIFTY reversal (APOLLO `+1.73R` → stop, FIVESTAR `+1.2R` → stop) — test a NIFTY-reversal stop tighten over multi-week data before any change.
- **Change 2 (Claude, PAPER and LIVE):** `contradictedCodes` drops `AGAINST_MARKET` / `AGAINST_HTF` / `AGAINST_DAILY_TREND` when Claude's own input (mkt / htf / dt) is the trade's side, recorded as `contradicted` (verdict unchanged); prompt states the same rule; every Claude call now logs the exact payload it saw (`input`, dashboard "what Claude saw").

### 2026-12-23 (Pre-Market, 08:00 IST) — F&O review: why it loses, why PAPER trades one lot (Model: Claude)
- **Record (all 91 F&O PAPER trades, Dec 2–22):** 40% wins, `-0.043R` avg, `-₹16,148`. Recent: Dec 18 `6` / `+0.223R`, Dec 21 `3` / `+0.204R`, Dec 22 `2` / `-1.161R` (both full stops).
- **By exit:** TIME_STOP `34` / `-0.275R`, STOPLOSS `20` / `-1.08R`, TRAILING_STOP `27` / `+0.58R`, TARGET `6` / `+1.69R`. **By strategy:** `OI_WALL_REVERSAL` `37` / `-0.20R` / `-₹21,802` — more than the whole net loss.
- **Replay on 1-min option candles (73 of 91 trades have them; reproduces actual `-0.117R` as `-0.123R`):** the time stop helps (`-0.296R` vs `-0.656R` held, holding better on 0/10 days) — kept. The trail was too tight (22 trail exits `+0.555R` vs `+1.104R` held).

| Exit rule | Avg R | Days better / worse than current |
|---|---|---|
| Trail 0.9 / 0.55 (current) | `-0.123` | — |
| **Trail 1.2 / 0.8 (chosen)** | `-0.050` | **7 / 3**, better in both halves |
| Trail 1.5 / 1.0 | `-0.018` | 5 / 5 |
| No trail | `-0.028` | 4 / 6 |
| No trail, no time stop | `-0.091` | — |

- **Change 1 (PAPER and LIVE):** `optionTrailStartR` `0.9 → 1.2`, `optionTrailGapR` `0.55 → 0.8`. Caveat: best of six variants on 73 trades, and still slightly negative — it cuts the loss, it does not prove an edge.
- **Change 2 (PAPER size only):** 88 of 91 trades were one lot. PAPER F&O now sizes by risk (1% of its virtual capital, max `paperMaxLots` 10), with F&O `paperCapital` `₹2L → ₹10L` on the VPS. At ₹2L this alone gives 1.03 lots avg (one lot already risks ₹1,000–3,800); at ₹10L 4.45 lots avg, ₹69k avg cost, ₹1.02L max. It also stops an AI CAUTION (half size) rounding one lot down to zero and dropping the trade. On the same past trades the bigger size would have lost about `-₹29,900` instead of `-₹15,100`: **read F&O PAPER in R, not ₹, across this date.** Flat ₹20 brokerage weighs less on more lots, so PAPER R reads slightly better than one-lot LIVE.
- **Fewer trades:** `OI_WALL_REVERSAL` (~40% of F&O trades) is outside the F&O top list since PAPER = LIVE rules, so it leads only through `liveStrongOverride` (quality ≥ 88). Dec 22: 8 AI-confirmed signals on 6 stocks, 2 trades. The exact refusal reasons were in memory only and lost in the 22 Dec restart; `refused_entries` keeps them for F&O from today.
- **Not changed (watch):** stock options `-0.10R` (69) vs index `+0.14R` (22); PE `-0.15R` (38) vs CE `+0.035R` (53); after 14:00 `-0.67R` (5); F&O top-list seats filled by losing records (`PDH_PDL_CPR`, `ORB_STRADDLE_OPT_FNO`, `VWAP_OI_TREND_FNO`) with no Claude check in F&O.
- **Hypotheses (Dec 23–31):** (1) F&O trail exits average ≥ `+0.7R` over ≥ 10; (2) F&O PAPER median size ≥ 3 lots; (3) F&O PAPER avg ≥ `-0.05R` over ≥ 20 trades — if not, restrict stock options next.

### 2026-12-23 (Mid-Morning, 10:15 IST) — No entries by 10:08 with equity LIVE armed: why, and three fixes (Model: Claude)
- **What happened:** 2 equity setups passed every rule (NATIONALUM, CGPOWER; both `SUPERTREND_MOMENTUM`, outside the top 10) and got Claude CAUTION for a wide stop; the rest were blocked by engine rules, mostly the NIFTY direction. F&O: 0 setups. Equity rules were the same as on Dec 22 (Claude blocked 6 that day too).
- **Bug 1 — NIFTY "open" was yesterday's close:** the feed connects at 08:55 (since `d64ea8b`, Dec 17) and its pre-open quote became the day's first 5-min bar. Worked back from two Claude payloads: engine open `25,465.1–25,466.6`, yesterday's close `25,465.2`, real open `25,409.6`. A flat market read as "falling". `isSessionTick` keeps ticks outside 09:15–15:30 today out of session candles. `MARKET` tags and relative strength from Dec 17–23 used the wrong open.
- **Bug 2 — Claude vs our stop floor:** the prompt called stops over 3x the 5-min ATR WIDE, but the 0.85% floor is already about 3x on calm stocks. Now never WIDE up to 1.2% of price; the code drops `STOP_TOO_WIDE` there too. Old vs new prompt on 9 real setups: NATIONALUM CAUTION → CONFIRM (2/2 runs), CGPOWER CAUTION → 1 CONFIRM / 1 CAUTION, VAML and REDINGTON stay CAUTION. Answers vary run to run.
- **NIFTY filter re-tested with the correct open (466 trend trades, Nov 23 – Dec 22):** with `-0.094R` (140), flat `-0.175R` (164), against `-0.234R` (162). Passing every other rule: with `-0.041R` (70), flat `+0.083R` (74, leave-one-day-out `+0.015` to `+0.196`), against `-0.187R` (90). Since Dec 15 flat was `-0.284R` (29), so the picture is mixed. **Filter unchanged** (needs the owner's OK).
- **Change 3 — Claude reviews blocked setups (`claudeReviewBlocked`, PAPER and LIVE):** a cash intraday setup blocked only by `MARKET` / `HTF_BIAS` / `DAILY_TREND` / `LOW_RR` (R:R 1.25–1.7) gets a Claude verdict, once per stock/side/strategy a day, max 150 a day apart from the entry budget. Never traded or reused for an entry; saved as `REVIEW_CONFIRM` / `REVIEW_OTHER` in `refused_entries` (migration 0019) and graded on real bars.
- **Deployed in market hours at the owner's request** (LIVE comes back disarmed). The second deploy checked for open LIVE positions, but a WIPRO LIVE order went in at 10:22:46, before the restart; it was re-adopted with its Upstox bracket. `deploy-hostinger.sh` now checks right before the restart and refuses while one is open (`ALLOW_LIVE_RESTART=1` overrides).
- **Hypotheses (Dec 23–31):** (1) `REVIEW_CONFIRM` beats `REVIEW_OTHER` over ≥ 20 graded rows; (2) if flat-NIFTY `REVIEW_CONFIRM` averages ≥ `+0.2R` over ≥ 20 rows on most days, propose trading them on CONFIRM; (3) trades Claude newly CONFIRMs with 0.85–1.2% stops average > 0R over ≥ 10.
- **Change 4 — flat NIFTY trades on Claude CONFIRM (`flatNiftyClaude`, PAPER and LIVE; owner approved 10:20 IST):** among trades with no other rule tag, stop ≥ 0.85% and R:R ≥ 1.68: with the NIFTY `+0.217R` (30), flat `+0.232R` (28), against `+0.020R` (30). Flat setups that pass every other rule now go to Claude and trade only on CONFIRM; against-NIFTY stays blocked and is reviewed only. **Caveats:** 28 trades (90% range `-0.07R` to `+0.53R`), and all flat-NIFTY trades since Dec 15 averaged `-0.284R` (29). The with/against gap is `0.14R` over all 466 trades (90% range `-0.08R` to `+0.33R`; with was better on 6 of 11 days).
- **Hypothesis (Dec 23–31):** withdrawn the same day; see Change 6.
- **Change 5 — strong entries against the NIFTY trade when the AI consensus and Claude both CONFIRM (`againstNiftyClaude`, `againstNiftyMinQuality` 75, PAPER and LIVE; owner decision 10:57 IST):** all other rules still block. Normal size, because half size fails the charges limit (`maxCostPctOfRisk` 35%) on the ₹10k account. The Claude prompt no longer treats "against the NIFTY" alone as a reason to withhold CONFIRM; it must see the stock moving on its own. Old vs new prompt on today's 4 against-NIFTY setups (new run twice): CYIENT CAUTION → 1 CONFIRM / 1 CAUTION; GODREJPROP stays CAUTION; IFCI and FEDERALBNK REJECT → CAUTION. **Caveats:** the evidence is thin (against, passing the main rules: `+0.020R` over 30 trades; at quality 90+ `+0.08R` over 16 trades on 5 days), and the consensus said CONFIRM on about 97% of recent equity entries, so Claude is the real gate.
- **Hypothesis (Dec 23–31):** `ai.claude.againstNifty` trades average > 0R over ≥ 15; if below `-0.2R` over 10, turn `againstNiftyClaude` off.
- **Why only one stock traded by 11:30 — replay of 15 sessions (Dec 3–23) through `LiveAnalyzer` on Yahoo 5-min bars, 267 stocks:** the same number of setups fired as on other days. Under the morning's rules about 3 stocks should have passed by 11:25; the engine found 3. The new rules would give about 7 before AI and Claude. Results before Claude, net of 0.1% costs: with the NIFTY `+0.166R` (63; older half `+0.41R`, recent `-0.12R`), flat `-0.200R` (63; `-0.33R` / `-0.08R`, every leave-one-day-out split negative), against `+0.060R` (43; `-0.14R` / `+0.31R`). Limits: today's stock list and strategy ranking were used for every day, and entries were sampled three times a bar.
- **Reward floor kept at 1.7:** min 1.25 gives `-0.011R` (242) against `+0.001R` (158): more trades, no more profit. The recent half looked good (`+0.16R` to `+0.18R` between 1.25 and 1.7) but the older half did not (`-0.02R` to `-0.06R`). Stop floor (`-0.27R`, 687) and daily trend (`-0.25R`, 68) rules are right to block.
- **Restarts cost coverage:** the 10:15 and 10:25 deploys wiped the candle cache and used up the Upstox REST budget; 27–37 of about 260 stocks had no candles until 10:56.
- **Change 6 (owner: "best only profitable, both live and paper"):** `flatNiftyClaude` off, PAPER and LIVE. `claudeEnforcePaper` on, so PAPER obeys Claude's REJECT and CAUTION as LIVE does (side effect: `claudeStudy` gets no new traded REJECTs; `refused_entries` still grades them).
- **Bug found and fixed — stocks without their morning:** after the 11:45 restart 43 of 275 stocks held only bars built from live ticks. The warm-up treated any bar as "loaded" and never fetched their morning, so they had no opening range and a wrong VWAP and day range. `needsTodayBars` now asks for a full fetch once a day. A replay on full data found no eligible setup in 11:45–12:39, so no trade is known to be lost. SHAKTIPUMP (+4.7% in the 11:40 bar, +6.8% by 11:50) was one of the 43; on full data no strategy fired on the rise, and it was past the ±5% jumpy-day limit within ten minutes.
- **Change 7 (owner: Claude decides against or without the NIFTY, and re-plans levels):** `flatNiftyClaude` on again; against-NIFTY no longer needs the consensus to CONFIRM; new `claudeReplan`. Tests before deploy (Claude Haiku on replayed setups, Dec 14–23, fixed stop/target, net of 0.1%): first prompt, 420 setups: plans entering at once `-0.55R` (10), pullback plans `+0.02R` (26). So pullback only. Final prompt, 666 setups: 30 pullback plans filled, `+0.05R` a trade (standard error 0.19, so not proven; older days `-0.23R` over 17, recent days `+0.40R` over 13), against `-0.13R` for the original levels. Direction trades: 74 replayed setups that passed every other rule: Claude CONFIRM gave `-0.20R` over 16 in a flat NIFTY and `-0.29R` over 9 against it, no better than the setups it answered CAUTION; small samples, but Claude's CONFIRM is not shown to pick winners here. On because the owner asked for it. LIVE is capped at 2 re-planned orders a day (`claudeReplanMaxLive: 2`); PAPER has no cap.
- **Change 8 (external review by Gemini, each point checked):** fixed: `liveTopFill` off (three unprofitable strategies held LIVE slots); the retest order could shrink the stop to 0.40% (`retestLevel` keeps `minStopPct`); Claude got a seconds-old forming bar; a CAUTION resting only on a false reason is now a CONFIRM; Gemini/Groq asked for ~450 tokens of beginner text on the order path; LIVE and PAPER asked the models twice; F&O chain polling every 60 s starved the equity warm-up (now 120 s); PAPER notes `TWO_SIDED_CHOP`, `SECTOR_AGAINST`, `NARROW_MORNING` again. Not a fault: the plan's furthest target (measured from the day's low/high, stricter than from the open). Real but left for a replay test: a lead strategy hiding another on the same stock (`selectHybridBest` picks before re-pricing), and two local models that CONFIRM 98–99% of trades. Owner's own setting, unchanged: price range ₹50–3,000.
- **Other AI fixes:** Grok off (`GROK_ENABLED=false`; the xAI account has no credits, it never voted); one retry on a 5xx from Gemini/Groq; panels show which model did not answer; the day's reviews survive a restart.
- **Hypotheses (Dec 24–31):** `aiMeta.claude.replanned` trades average > 0R over ≥ 15, else `claudeReplan` off at `-0.2R` over 10.
- **Change 9 (13:30–14:00 IST; second Gemini report, each point checked; owner: "fix all, only the better approach"):**
  - `flatNiftyClaude` and `againstNiftyClaude` off (defaults + VPS). F&O `liveTopFill` and `liveStrongOverride` off on the VPS: missed in Change 8.
  - **Restarts no longer leave stocks without prices:** prior-session and daily bars are saved to `/app/data/prior-bars.json.gz` (`bar-cache.ts`) and restored the same day, so a restart fetches one series per stock instead of three. After the 13:07 restart 43–50 of 278 stocks waited half an hour for the candle budget.
  - **No entries on a stock whose morning is not loaded** (`pricesIncomplete`), PAPER and LIVE.
  - `refusedStudy` counts a trade refused in LIVE and PAPER once (`uniqueRefusals`).
- **Change 10 (14:00–14:30 IST; owner: "full audit … trading issues and bugs, no-entry blockings and non-profit trades"):**
  - **Exits the broker refuses are retried** (`trader.ts`). Before, one refused bracket cancel left the position in `EXIT_TRIGGERED` for good: no square-off, no stop from the engine. Now it stays `MANAGING`, the broker is asked why (`bracketState`), and the exit is tried every 5 s; with the bracket gone it is sold at market, never more than the account holds (`heldQuantity`).
  - **A pending entry that fills while being cancelled** is sold at once (it had no stop). **A part-filled exit** keeps the position open and sells the rest; both fills are booked together. A refused exit-all reports the error and sells each position by itself. Expired retest orders no longer count as broker rejects.
  - **Reconcile:** a mismatch needs two passes, clears itself, and holds back LIVE exits only when the quantity is in doubt (before: any mismatch stopped PAPER and LIVE exits until 15:05). A lost bracket is replaced by a software stop and target (`bracketLost`).
  - **Prices:** a stock dropped and picked again is fetched again (its missing bars and one bar with an hour's volume gave false breakouts); prior sessions kept from an earlier day no longer pass for today's; a bar half seen after a restart keeps the fetched range; no equity entries until the NIFTY's own morning is loaded.
  - LIVE re-plan cap also counts positions; a plan sent as a market order is dropped when the price has left the pullback; refused plans that never filled are graded `0R`, not as wins; engine NUCLEAR kill reaches the right Upstox segment, in the documented list format; a failed web request can no longer end the engine.
- **Why few entries (8-day replay, ~224 setups a day, ~7 pass every rule):** a setup usually breaks several rules at once: stop too close 72%, R:R 53%, NIFTY flat 39%, daily trend 27%, chased 20%. Setups stopped by one rule only, had they been taken: stop too close `-0.23R` (241), range spent `-0.61R` (13), daily trend `-0.28R` (16), NIFTY flat `-0.17R` (30), 15-min trend `-0.06R` (10), R:R `+0.03R` (94). No single rule is worth removing. The 58 that pass all: `+0.01R`.
- **Why trades lose (equity PAPER, 129 trades that fit today's rules, `-0.105R`):** 38 stop-outs cost ₹1.54 lakh, 17 of them never moved 0.2R our way. `ORB_SUPERTREND` `-0.40R` (18), 10:00 hour `-0.25R` (68), BUY `-0.21R` (90) against SELL `+0.13R` (39). Not acted on: small samples cut after the fact; grade on new trades first.
- **Correction:** the first replay today graded winners with R:R 0 as ₹0 (272 cases). Corrected in the figures above.
- **Known, left alone:** `SUPERTREND_MOMENTUM` uses the SuperTrend line as its trigger, so 530 of 1,779 setups read as chased; only 4 were blocked by that alone (`-0.61R`).
- **Change 11 (deployed after the close; owner: "improve the strategies and the auto, Claude and AI decisions, don't miss better entries"): `marketTrend: '5M'`.**
  - *Why:* NIFTY rose from 12:30 to its day high, yet the 15-min EMA20/50 stayed down all day, so the rule said "no clear direction" and blocked every long. 13 of the day's 20 refused ideas were NIFTY blocks; they were worth about `+3.5R` gross by 14:39.
  - *Test:* 58 sessions (29 Sep – 23 Dec), 270 stocks, today's rules, 5-min bars, net of 0.1% charges, trailing exits. 12 direction rules compared.

    | Top-list entries | n | Avg R | First 29 days | Last 29 days |
    |---|---|---|---|---|
    | 15-min EMA20/50 + open (old) | 76 | `+0.105` | `+0.14` | `+0.06` |
    | **5-min EMA20/50 + open (new)** | 82 | `+0.260` | `+0.14` | `+0.38` |
    | 15-min EMA9/21 + open | 84 | `+0.238` | `+0.16` | `+0.32` |
    | No NIFTY rule | 209 | `+0.048` | `-0.02` | `+0.12` |

    Added trades `+0.47R` (19), dropped trades `-0.31R` (13); better on 13 days, worse on 6; `+5.3R` better without its best 3 days. Over all strategies the gain is smaller and not certain (`+0.026R` to `+0.073R`).
  - *Whole policy (top list, plus others on Claude CONFIRM):* 132 trades, 2.3 a day, `+0.20R` (se 0.10), 9 days without a trade. Optimistic: the stocks and the top list are today's, so expect less.
  - *Hypothesis to grade:* top-list entries stay above `+0.10R` over the next 30 trades. Going back is one switch (`15M`).
- **Claude graded on 459 past setups (USD 0.24):** with the NIFTY and outside the top list, CONFIRM `+0.10R` (55), CAUTION `-0.15R` (47): the CONFIRM requirement stays. Flat NIFTY CONFIRM `-0.02R` (60), against it `-0.15R` (62): `flatNiftyClaude` and `againstNiftyClaude` stay off. Re-plans, 511 setups: 24 filled at `+0.03R`, the same setups at their own levels `-0.50R`: break-even, kept at 2 LIVE a day.
- **Rules re-checked on the 58 sessions, setups blocked by one rule alone:** stop too close `-0.11R` (1,073), R:R `-0.02R` (466), chased `-0.21R` (18), daily trend `+0.06R` (88, last half `-0.16R`), 15-min trend `+0.11R` (58, last half `-0.09R`). None is worth removing.
- **Tested and NOT adopted:**
  - *Block when Gemini and Groq both REJECT:* 82 replayed setups asked live: both REJECT `+0.53R` (12, se 0.35), all others `-0.23R` (70); Gemini CONFIRM `-0.24R` (59). It would have blocked winners. INTEGRIS got three different answer pairs in ten minutes. Groq also allows only ~100 requests a day.
  - *Overshoot limit on Claude's pullback entries:* the stop must still be ≥ 0.85% away at the live price and the planned stops are 0.90–0.96% (median 0.93%), so an overshoot past ~0.1% already drops the plan.
  - *Bounce entry (wait for a 5-min close back above the pullback level):* `+0.13R` over 7 with the 1.7 R:R rule, `+0.25R` over 15 at R:R 1.2, against `+0.05R` over 30 for the resting order. Promising, too few; re-test with ≥ 40 fills.
  - *A lead strategy hiding another:* 3 cases in 8 days, none in the top 10. Left alone.

### 2026-12-24 (Pre-Market, 07:30 IST) — Two Gemini reviews checked against the code and data; two settings changed (Model: Claude)
- **Changes (equity, PAPER and LIVE; applied on the VPS at 07:27, no restart):**
  1. `lastIntradayEntryMin` `875 → 840` (last new entry 14:00, was 14:35). Entries 14:00–14:35: 15 trades on 9 days, 20% wins, `-0.54R` (se 0.19); before 13:30 `-0.15R` (447). Most of the 15 were taken under older rules. Code default changed too.
  2. `claudeOnError` `ALLOW → BLOCK` (the code default already was): with no answer from Claude, no strategy trades, top 10 included.
- **Owner decisions:** do not cap the size of one LIVE trade (`maxSpendPerTrade` stays ₹1,00,000: a cap also cuts the profit). No phone alerts.
- **Claimed, checked, not real:**
  - *"Morning picks lock out later movers" (`refreshAutoUniverse`):* `pickUniverse` replayed every 5 min, 09:20–14:30, on 9–23 Dec (Upstox 5-min bars; no spread or circuit data): about 340 stocks qualified at most for 350 slots, no top-50 mover was missed. **With `maxPrice` 15,000 up to 392 qualify and movers are missed after about 13:00, so raise `autoUniverseSize` together with `maxPrice`.**
  - *"The top-7 rules earn `+0.377R`":* the strategies were picked on the same trades. Picked on earlier trades only (stop ≥ 0.85%, R:R ≥ 1.7; simpler than the live ranking): `-0.05R` (84, se 0.12).
  - *"APOLLO went from `+1.73R` to `-1.0R`":* it closed at `+1.18R`; `-1.0R` is the held-without-trail figure from the 22 Dec review.
- **Do not use as proposed:** `autoFromCapital: true` caps a trade at about ₹2,000 on ₹20,000 capital. F&O `autoUniverse: false` still leaves six stocks in `fnoConfig.symbols`.
- **Left open:** index-only F&O (index `+0.14R`, 22, but two trades made ₹7,951 of ₹7,977; the 23 Dec test decides). The Upstox stop does not follow the engine's trailing stop: needs a 1-share test, since the docs do not say a stop can be modified after the entry fills.
- **Hypotheses:** (1) setups refused only as `LATE_ENTRY` between 14:00 and 14:35 stay below `0R` over 10; (2) `claudeOnError: BLOCK` costs at most one entry a week.
- **Change 3 (09:41 IST, owner's decision, equity PAPER and LIVE, no restart): `againstNiftyClaude` `false → true`.** A strong setup against the NIFTY (quality ≥ 75, no strategy against it) that passes every other rule trades when Claude answers CONFIRM, at normal size. Past Claude CONFIRMs against the NIFTY: `-0.15R` (62) and `-0.29R` (9). *Hypothesis:* these trades average > `0R` over 15; if below `-0.2R` over 10, turn it off.
- **Change 4 (about 09:45 IST, owner's decision, equity PAPER and LIVE, no restart): `flatNiftyClaude` `false → true`.** The NIFTY direction alone no longer blocks an entry: in a flat NIFTY too, a setup that passes every other rule trades on Claude CONFIRM. Past Claude CONFIRMs in a flat NIFTY: `-0.02R` (60) and `-0.20R` (16). *Hypothesis:* these trades average > `0R` over 15; if below `-0.2R` over 10, turn it off.
- **Noticed, not changed:** four equity settings were saved at 07:46–07:47: `claudeMode` `BOTH → LIVE`, `claudeEnforcePaper` `true → false`, `maxSameSide` and `maxPerStrategy` `3 → 5`. With the first two, PAPER's top-10 trades skip Claude, so PAPER no longer follows LIVE's rules.
- **Bug found 10:00 IST, fixed and deployed mid-session the same morning on the owner's order, with no LIVE position open: LIVE orders ignored the stock's price step.** The LIVE ASTRAMICRO entry (09:55, `ORB_SUPERTREND`) was refused by Upstox as an "invalid order price": every price was rounded to ₹0.05, so it went out at ₹1,826.45 on a ₹0.10 step. PAPER does not check the step and filled at ₹1,827.31. 436 of the 2,458 company shares have a step above ₹0.05. Now the step comes from the instrument master (reloaded daily), and entry, stop and target are put on it before sizing and the R:R checks, PAPER and LIVE alike (`levelsOnTick`). The Claude panel now shows what became of the order (waiting, bought or sold, expired, refused with the reason) instead of "Placed". *Hypothesis:* no more "invalid order price" refusals.
- **Two re-plan fixes, deployed mid-session the same day on the owner's order:**
  - **LIVE's 2 re-planned orders a day (LIVE only; PAPER has no such cap):** an order that expired without filling used up a place. INFY (placed 10:00, expired unfilled 10:30) and VIKRAMSOLR (filled) closed LIVE to re-plans for the rest of the day. Now only orders filled or still waiting count, read from the saved positions so a restart does not change it. The limit stays 2.
  - **Claude gave no answer (PAPER and LIVE):** a timeout was treated like a "no", so the setup waited 10 minutes. LIVE missed SUPREMEIND this way at 10:00:22 while PAPER got its plan. Now it asks again after 30 seconds, at most twice, then waits 10 minutes; an outage costs at most 12 calls per setup a day, inside the same 300 plans / 600 calls daily limits.
  - Not backtested: both correct order handling, neither changes a trading rule. Grade: re-planned LIVE entries a day (filled ≤ 2), and whether plans that arrive on a retry pass `checkClaudePlan`.
- **Post-market review, 24 Dec (every decision graded on real 1-minute prices, engine exits, charges included, out by 15:15):**
  - **Trades:** both PAPER equity losses (MEESHO `-1.18R`, UPL `-1.16R`) were setups Claude had refused 4 and 10 minutes earlier and approved when asked again. The other 10 Claude-approved trades on record had no earlier refusal of the same setup: 9 won, `+0.68R` on average.
  - **Claude's entry checks and reviews:** CONFIRM `+0.19R` (9), CAUTION `-0.42R` (15), REJECT `-0.22R` (2). Refused re-plans `-0.19R` on their own levels (81), `-0.09R` with a 0.85% stop. Missed: ENCUBE `+0.73R`.
  - **Engine rules (setups rebuilt with the engine's code, entries before 14:00):** passed every rule `+0.37R` (11, not all of them seen live), all 325 rebuilt `-0.25R`. BLUESTARCO, LGEINDIA and TFCILTD passed in the rebuild and never came up live: not explained.
- **Change (equity PAPER and LIVE): Claude's refusal of a re-plan stands for the day** for the same stock, side and strategy. It is not asked for a plan again (it was asked up to 4 times; the tests behind `claudeReplan` asked once), and a trade that needs Claude's CONFIRM is refused. Trades that do not need it are left alone: top-list setups with the NIFTY made `+0.29R` (12) after an earlier level refusal. Evidence is two trades plus the untested re-asking, so grade it. *Hypothesis:* setups refused as "Claude refused this setup at …" average below `0R` over 10; if above `+0.2R`, undo it.
- **Bug fixed: two default stocks had the wrong name.** Axis Bank (`INE238A01034`) ran as KOTAKBANK and `TMPV` as TATAMOTORS, so records and the one-trade-a-day rule mixed two companies, and Kotak options, had they been on, would have used Axis Bank's chart. 8 closed trades carry a wrong name; the shares traded were the ones charted. Names now follow the exchange list, checked at each daily load.
- **55 sessions (5 Oct – 23 Dec, 143 liquid stocks, before Claude's answer; the top 10 is today's list, so its figure flatters):** top list with the NIFTY `+0.12R` (65, se 0.12); outside the top 10 `-0.27R` (132); flat NIFTY `-0.36R` (57, se 0.13); against it `-0.31R` (53, se 0.13); both halves agree. Past Claude CONFIRMs in the last two groups were `-0.02R` (60) and `-0.15R` (62). **Recommendation for the owner: `flatNiftyClaude` and `againstNiftyClaude` off.** The owner agreed the same evening.
- **Gemini's audit, checked.** Right: the trades, the price-step and re-plan-cap bugs (both already live since 10:52 and 13:07), Claude's CONFIRM against CAUTION. Not right: LIVE missed SUPREMEIND because Claude timed out at 10:00:22, not because INFY held the place; INTEGRIS made `+1.1R` before its stop, about `+0.5R` with our trail, not a save; not every top mover was on the list all day (TRUALT and INDOCO were not at 12:58); the step is not ₹0.10 for every share above ₹1,000 (3 of 105 watched have ₹0.05), so it is read per stock. `claudeReplanMinConfidence` 60 would also have dropped SUPREMEIND (`+0.97R`, 55). The ₹45,000 cap per trade was declined by the owner this morning.
- **Change (16:04 IST, owner's OK, equity PAPER and LIVE, no restart): `flatNiftyClaude` and `againstNiftyClaude` `true → false`.** Ends changes 3 and 4 of this morning after one session: flat NIFTY 2 PAPER trades `+1.85R` in all (ASTRAMICRO, VIKRAMSOLR), against it 1 trade `-1.18R` (MEESHO). Claude still reviews these setups without trading them (`claudeReviewBlocked`), so the block keeps being graded. *Hypothesis:* reviewed setups that Claude CONFIRMs but only the NIFTY blocks average below `+0.1R` over 15; if above `+0.2R` over 20, show the owner.
- **Correction to the 55-session table above:** it set the top list with the NIFTY (`+0.12R`, 65) against groups that hold every strategy. Like for like, with the NIFTY is `-0.01R` (131), flat `-0.36R` (57), against `-0.31R` (53); with is better in 99.8% of day resamples, though the 5-minute direction was picked on mostly the same days. All 487 real trades since 20 Nov (direction recomputed at entry): `-0.12R` (168) / `-0.15R` (156) / `-0.25R` (163), better in 72% of resamples. LIVE's own 19 trades point the other way (with `-0.55R`, 7). The filter cuts losses; it does not make a profit by itself.
- **Gemini's second review, checked; fixed the same evening (owner's order):**
  1. **PAPER skipped Claude on top-10 trades (valid).** With `claudeMode: LIVE` and `claudeEnforcePaper: false`, saved at 07:46, PAPER could take trades LIVE refuses and count them for LIVE's top list. No trade was affected: all 5 PAPER equity trades today had Claude's CONFIRM. PAPER that mirrors LIVE now follows Claude as LIVE does whatever those two settings say (`claudeRules`); the server is set to `BOTH` / `true` to match.
  2. **Today's bars lost in a restart (valid gap, wrong cause).** Reloading took about 4 to 5 minutes, not 20–45, and it does not explain BLUESTARCO (09:51), LGEINDIA and TFCILTD (10:30): the first restart in the session was 10:51. Saved bars now bridge it, but only when complete, and only until the bar cut by the restart closes; using them longer, as proposed, would have traded on a bar with part of its range and volume. A setup skipped for missing prices now leaves an audit row, so the next unexplained miss can be checked.
  3. **Claude's no for the whole day:** not changed, by Gemini's advice too; the hypothesis above grades it.
  4. The deploy script counted cancelled and refused LIVE orders as open trades and would have refused to deploy; fixed.
- **Evening health check (server, today's data):** stock list 2,458 scanned every 5 minutes, 242 growing to 298 picked, 2–9 swapped each time; every PAPER and LIVE equity order had a stop of at least 0.85%, planned R:R of at least 1.7 and entry before 14:00; Claude answered 144 of 149 checks (5 timeouts at 10 s, all on re-plans, none on an entry), median 6 s. Two gaps found and fixed:
  1. **NSE holidays were unknown to the engine** (25 Dec is one). On a closed day the quote poller stamps the last price "now", so `FEED_STALE` never trips and flat bars build up. No entry ever came of it (24 Nov, four weekends), but nothing forbade one. `NseCalendar` reads Upstox's holiday list daily; the `MARKET_CLOSED` breaker blocks every entry (PAPER, LIVE, F&O, manual), exits stay allowed, and the feed, stock sweep and Claude reviews rest as at a weekend. If the list cannot be read, weekdays count as open, as before.
  2. **A restart reset Claude's daily count to 0**, so the 600-a-day cap could be passed and the panel showed too little. Usage is now saved with the review log and restored the same day.
- **25 Dec 2026 (NSE holiday), Gemini's review of the above, checked and valid:**
  1. The `audit_log` rules never allowed `us` / `us_paper` / `us_live`, so every US engine audit row was refused (seen when the restart closed an old US PAPER trade, GOOGL, `-$25.92`). Migration `0020` allows them and changes no row; the refused events are lost, the trades themselves are in `us_positions` / `us_trades`.
  2. The holiday block stopped entries but not the timers: quote poller, F&O universe and option chains, account balance and refusal grading still ran, spending Upstox calls and building flat bars. They now rest on closed days, and so does the morning price reload, which asked for NIFTY every minute (not in Gemini's list). No trade, no Claude call came of it on 25 Dec.

- **25 Dec 2026, Gemini's third review: 14 claims checked, 4 fixed (equity PAPER and LIVE alike).** Data: 627 closed trades, the 55-session replay, the server's logs.
  - **Change 1: Gemini and Groq no longer stop an equity trade; Claude decides.** This rule was agreed on 23 Dec but the vote still broke it: with one local CAUTION, their REJECT blocked IDFCFIRSTB (`+0.65R`) and TATASTEEL (`+0.59R`) before Claude was asked. If only they object, the trade goes to Claude at half size (`remoteVeto: false`, `AiReviewer`). The local models still block; F&O has no Claude check, so nothing changes there. *Hypothesis:* trades where only Gemini/Groq objected and Claude agreed average above `0R` over 10; below `-0.2R`, undo it.
  - **Change 2: `SUPERTREND_MOMENTUM` and `EMA_CROSS_9_21` no longer name their moving line as the breakout level.** The chase check took the Supertrend line (which is the stop) for the level that was broken, so a setup accepted at the bar close was refused one tick later (ENCUBE, `+1.80R`). The limit of 0.5 ATR past the bar close stays. Small effect: it was the only blocker for 12 setups in 55 sessions, `+0.06R` (se 0.29). The strategy itself loses (`-0.23R`, 71 trades), is outside the top 10 and still needs Claude's CONFIRM. *Hypothesis:* at most one more entry a week.
  - **Fix 3:** LIVE and PAPER each asked Gemini and Groq about the same setup, because the shared answer was stored under an id each of them makes anew. It is now stored under stock, side, stop and target.
  - **Fix 4:** the saved earlier sessions no longer shrink to the 12 default stocks after a restart.
  - **Right, but no change:**
    - *Stock options on OI-wall strategies lose* (`-0.34R`, 32, se 0.13; stock options on chart strategies `+0.09R`, 40). The ranking already keeps them out: the last one was on 18 Dec, before PAPER took LIVE's rules.
    - *F&O LIVE at ₹10,000 a trade:* true, 35 of the 51 options bought since 10 Dec cost more for one lot (median ₹13,552). Owner's money decision before F&O goes LIVE.
    - *One-trade strategies in the top list, the Upstox stop not following the trail, loose US PAPER rules:* the first is the owner's choice, the second needs the 1-share test, the US engine is off.
    - *Prices polled once when the engine starts on a holiday:* harmless (no entries, bars dropped the same day) and it fills the screens.
  - **Not supported by the data:**
    - *The local model's CAUTION is a false alarm:* trades it marked CAUTION made `-0.35R` (49), CONFIRM `-0.16R` (124). Kept.
    - *BLUESTARCO, LGEINDIA and TFCILTD were never on the list because of the 0.10% spread limit:* all three were on it at 12:58 and 15:36; whether they were at 10:30 was not recorded. The 60-stock priority limit delays a stock by about 10 seconds, it does not skip it.
    - *Lower the 1.7 R:R floor after Claude:* two cases, `+0.40R` and `-1.00R`. Setups blocked by R:R alone: `-0.02R` (466).
    - *Raise `minDte` for stock options:* 3 trades at 3–6 days (`-0.10R`), none closer.
    - *Claude's re-plan skips its own check:* by design (owner, 23 Dec); its plan is its CONFIRM, and its refusal of a plan stands for the day since 24 Dec.
- **25 Dec 2026, dashboard redesign (owner's request; design only, no trading rule changed):** phone-first Home with the day's profit, `/api/home` (about 13–21 KB vs `/state` ~350 KB), and the redesigned **Neural Flow River + Hero Telemetry Deck** (`Line.tsx` + `home.css`): a 60fps interactive `<canvas>` Sankey funnel (`Found → Rules → Claude AI → Order → Trade`) with ambient scanner flow, rotating Claude AI neural core, golden upper pullback re-plan arc, downward refusal collector streams, clickable orbs/station nodes, filterable 1-tap stock replay ribbon (`All / Trades / Re-Plans / Refused`), visual Stop→Entry→Target price ladder, and day event scrubber. Auto on/off, PAPER/LIVE and Stop are in the top bar; bottom bar holds Home, Trades, Stocks, More; all legacy panels and `#` routes remain intact. The status bar no longer shows a made-up "38ms" and "50" when it has no value.
- **25 Dec 2026, permanent history of every stock, setup and trade (owner's request; no trading rule changed):** until now Claude's and the AI models' answers were kept for one day, setups stopped by a rule were not kept at all, and nothing recorded when a stock was on the list (why BLUESTARCO, LGEINDIA and TFCILTD at 10:30 could not be explained). Migration 0021 adds `setup_history` (one row per setup: rules against it, market around it, how it ended, what it would have made if not traded) and `history_events` (each step with its time). Equity, F&O and US write the same shape, PAPER and LIVE alike. The past 649 trades and 147 refusals are filled in. Screen: More → History, with a table of what each rule blocked and a spreadsheet download. Commands: Step 1, no. 4. **To check on the first session (28 Dec):** rows for both engines, no `[history]` warning in the engine log, `would_r` filled after 15:35, and the size of a day.
- **25 Dec 2026, Trades page (owner's request; screen only, no trading rule changed):** one list for stocks and F&O with a small Paper / Live / Both switch, open trades on top and closed trades by day (before: today only, one block per engine). Paper trades no longer say "Simulated". Closing a trade there takes two taps.
- **25 Dec 2026, review of what keeps the system from being professional (owner's request), and fixes:**
  - **Change (23:38 IST, owner's decision, equity PAPER and LIVE, no restart): `sizing.riskPct` `2 → 1.5`.** The daily loss limit stays 3%. One trade's full loss is about 1.7% of capital with charges and slippage, so two still end the day. 0.5% was looked at and dropped: LIVE tickets are small (WIPRO ₹7,482), and a quarter of that is under the ₹2,000 minimum. F&O (1%) and US unchanged. Size does not change a trade's R, so R figures before and after compare directly; rupee figures do not.
  - **Security:** the dashboard ran Next.js 16.3.5, with known remote-takeover flaws. `next` 16.5.3, `ws` 8.23.4, `sharp`, `semver` and `source-map-js` updated. Left: `zod` 3 (memory exhaustion from oversized input; the fix is version 4, a breaking change).
  - **`POST /sizing` left no audit row**, so a change of risk could not be traced (tonight's has none: this entry is its record). It now writes `MODE_CHANGE` with the full sizing, and so does the autopilot form.
  - **Database backup:** `scripts/backup-db.sh`, daily at 16:30 IST, checks each dump and keeps 30 in `/root/tf-backups`. It is on the same server; Hostinger also copies the whole server about weekly, off it (last: 24 Dec), so losing the server can cost up to a week of records.
  - **Stop-outs past 1R are mostly history:** `-1.37R` on average in the week of 7 Dec, `-1.20R` in the next, `-1.16R` this week (about 0.05R of it charges). No change.
  - **Not changed, owner's earlier decisions:** no phone alerts; a strategy can enter the LIVE top list after one trade (`liveTopMinTrades: 1`; today's seven have 2 to 17).
  - **Port 3000** answered the internet without encryption. All three addresses in the Upstox app use https (owner's screenshot), so it now listens on the server only.
  - **Open:** the Upstox stop does not follow the trail (1-share test).
- **26 Dec 2026, "many stocks rise a lot and we never trade them" (owner), checked on 29 sessions, 13 Nov – 24 Dec (NSE daily files, Upstox 5-minute bars); nothing changed:**
  - **2,661 stock-days closed up 5% or more, 819 (31%) of them inside our limits.** Outside: turnover under ₹30 Cr 678, SME 609, price under ₹50 449, over ₹3,000 76, no intraday allowed 30.
  - **Inside them (601 replayed):** 301 met the price and turnover limits while still under +5%; 94 of those had a BUY setup, 2 passed every rule. Most common blocks: R:R, NIFTY falling or flat, stop under 0.85%. Spread and circuit limits could not be replayed.
  - **`JUMPY_DAY` is right.** Buying at the bar after the first close above +5%: `-0.05R` (790, se 0.04), above +7% `-0.12R` (489, se 0.05), above +10% `-0.17R` (225, se 0.08); stop 0.85%, target 1.9R, our trail, charges in. Our strategies on such stocks: `-0.08R` (376, se 0.05); the rule alone blocked 1 setup.
  - **Buying earlier loses too** (330 random stocks, chosen without looking at the result): first close above +2% `-0.18R` (955), +3% `-0.13R` (561), +4% `-0.18R` (303). Near the day's high with twice the usual volume: `-0.23R` (50), `-0.09R` (62), `-0.03R` (71); adding "NIFTY up" did not help.
  - **Trap:** daily bars with a fill at exactly +3% show `+0.41%` a trade. It disappears once the entry waits for the 5-minute close. Do not use daily bars to prove a momentum entry.
- **26 Dec 2026, what if the stock finder itself fails (owner's question); no trading rule changed:** on 24 Dec it worked: 28 stocks inside our limits closed up 5% or more, 20 were on the list at 12:57, 23 at 14:42, 25 at one of the two (not CARLINDIA, TPLPLASTEH, LINCOLN). Three gaps fixed:
  1. A failed search waited 5 minutes for the next try; now 1 minute, and the download of the stock list stops after 60 seconds.
  2. Nobody was told. Home now says so after 10 minutes without a new list during its hours, and `/health` has `stockFinder`.
  3. Nothing recorded why a big mover was not on the list. The history now keeps `STOCK_LEFT_OUT` (stocks past 5%, each reason once a day, with price, spread and circuit data) and `SCAN_FAILED`; screen: More → History → Missed (`/history/missed`). *Use it:* after two weeks, check how many movers only the 0.1% spread limit keeps out, and what they did next.

### 2026-12-28 (13:30 IST, market open) — Audit of the day so far; nothing changed (Model: Claude)
- **Full report:** `TRADE-AUDIT-2026-12-28-CLAUDE.md`. Gemini's: `TRADE-AUDIT-2026-12-28.md`. The scoreboard row waits for the close.
- **Trades:** four shorts opened 09:32–09:56, before NIFTY's 10:05 low. LIVE: AUBANK `-1.15R`, CDSL open. PAPER: AUBANK `-1.22R`, NATIONALUM `-1.19R`, CDSL and APLAPOLLO open. None since: of 185 setups blocked from 10:00, 176 had a stop too close or R:R under 1.7; 3 were blocked by NIFTY alone.
- **Blocked setups:** 212 graded on 1-minute prices, `-0.12R` before charges, about `-0.33R` after. No rule to loosen.
- **Earlier hypotheses:**
  - 25 Dec Change 1 (`remoteVeto: false`): 1 of 10 trades, NATIONALUM `-1.19R`. `[OPEN]`
  - 25 Dec Change 2 (moving line no longer the breakout level): no new entry from it. `[OPEN]`
  - 25 Dec history: rows for both engines, no `[history]` warning, `would_r` filled (113 of 114 end the same as an independent grading). `[CONFIRMED]`
- **Found, not yet fixed:**
  1. LIVE AUBANK traded on a CONFIRM given two minutes earlier (`reused: true`), although Claude had rejected a plan for the same setup in between. Fix: delete the saved CONFIRM when Claude rejects a plan, then ask again.
  2. `COUNTER_VWAP_BIAS` judges a waiting pullback order by its limit price, not the live price (SWIGGY; never filled, cost ₹0).
- **To test:** `chaseBlocker` skips the trigger limit when the price is at all better than the bar close; AUBANK was 1.36 ATR past its trigger and 20 paise better. Replay with a minimum pullback, for example 0.25 ATR.

### 2026-12-28 (changes after the audit, live since 14:06 IST) (Model: Claude)
Both audits were compared first. Gemini's record and ours agree on the AUBANK and SWIGGY faults; where they differ, the engine's own records decided.
- **Change 1 (owner's decision, equity PAPER and LIVE): `flatNiftyClaude` and `againstNiftyClaude` `false → true`, for strong entries only.** The NIFTY direction alone no longer blocks a setup with quality ≥ 75, no strategy against it and every other rule passed, if Claude answers CONFIRM. New against the version of 23–24 Dec: a flat NIFTY needs "strong" too, and Claude does not re-plan the levels of such a setup.
  - *Evidence: neither side is proven.* Strong setups that passed every other rule, 55 sessions, before Claude's answer:

    | Set | With NIFTY | Flat | Against |
    |---|---|---|---|
    | 143 liquid stocks, run of 24 Dec | `-0.03R` (113) | `-0.36R` (53) | `-0.31R` (53) |
    | The same stocks, run again today | `-0.12R` (109) | `-0.30R` (54) | `-0.25R` (58) |
    | 86 further stocks, today | `-0.19R` (72) | `-0.06R` (53) | `+0.08R` (55) |
    | All 229, today | `-0.15R` (181) | `-0.18R` (107) | `-0.09R` (113) |

    95% range over all 229, resampled by day: flat minus with `-0.31R` to `+0.23R`, against minus with `-0.20R` to `+0.33R`. Past Claude CONFIRMs, strong or not: flat `-0.02R` (60), against `-0.15R` (62). Higher quality did not pick winners in either direction.
  - *Today it would have added one trade:* SHILPAMED BUY 10:01, `+0.57R`.
  - *Hypothesis:* `ai.claude.flatNifty` and `againstNifty` trades average above 0R over 10 each. Below `-0.2R` over 10: show the owner and propose switching that one off.
- **Change 2 (fault): a CONFIRM is no longer reused after Claude refused to re-plan the same setup** (`ClaudeVerifier.forget`). The entry is not blocked; Claude is asked again. *Check:* no `reused: true` CONFIRM after a `CLAUDE_PLAN` REJECT of the same setup in `history_events`.
- **Change 3 (fault): a waiting pullback order is judged where the stock trades, not at its lower limit price** (VWAP, SuperTrend, opening range in `breakout-pattern-analyzer.ts`). SWIGGY would have gone on at half size. *Check:* no `COUNTER_VWAP_BIAS` on a re-planned entry whose live price is on the right side of VWAP.
- **Tested, not changed: the gap in `chaseBlocker`** (the trigger limit is skipped when the price is at all better than the bar close; AUBANK). 429 setups that passed every rule: the 44 let through by the gap made `-0.16R`, the other 385 `-0.13R`. A minimum pullback of 0.1, 0.25 or 0.5 ATR leaves the rest at `-0.13R` every time. One bad trade, not a pattern; do not test it again without new data.
- **Not taken from Gemini's audit:** a ₹45,000 cap on one LIVE trade (the owner decided against a cap on 24 Dec); a ban on morning shorts (shorts opened 09:30–09:45 made `+0.29R` over 26); EMA9/21 for the NIFTY and a narrower `remoteVeto` (no multi-day data yet).
- **Gemini's review of these changes (28 Dec): no further change.** It asks for the live price in what Gemini and Groq are sent, so that they do not halve a waiting pullback order. They already get it (`indicators.livePrice`, since 14:06), and on SWIGGY it would not matter: with thin volume the local volume model alone gives half size, and two CONFIRMs from Gemini and Groq leave it at half (run with SWIGGY's votes). Its rule "switch it off below `-0.2R`" is not ours: show the owner and propose it.
- **Open trades on Home and Trades (no trading rule changed):** price now, the moving stop once it is on, the profit it keeps, or the price at which it starts. The bar runs from the first stop to the target, so it no longer jumps when the stop moves.
- **Deployed at 14:06 IST at the owner's request, with a real trade open (CDSL short, 42).** An exception to the deploy window, not a new rule. Checked first: the stop and target were at Upstox (`SCHEDULED`), an open real trade is adopted again at boot, and its exits are sent in any mode (`exitPosition` has no LIVE gate). After the restart: CDSL `ADOPT → MANAGING`, bracket unchanged, only the two NIFTY settings changed, audit chain valid. The engine came back in PAPER, as after every restart: LIVE must be armed again from the dashboard. New entries had already stopped at 14:00, so the new rules first act on 29 Dec.
- **Dashboard (no trading rule changed):** the river on Home is live by default and replays only on a button. "Setups" replaces "Stocks" in the menu: setups on the board now, what stops each one, and every Claude answer today with its reasons, prices and result (`/api/setups`). The stock tools open from More.

### 2026-12-28 (Post-Market) — Every stock found today; 115 sessions through the real engine (Model: Claude)
- **Full report, one line per stock:** `STOCK-REVIEW-2026-12-28.md`.
- **Day:** LIVE `2` / `-0.26R` / `-₹157`; PAPER `4` / `-₹951`; F&O none. 300 setups on 181 stocks, `-0.31R` average on 1-minute prices after charges: 187 refusals right, 80 wrong (`+0.3R` or more), 31 even.
- **Why no entry after 09:56:** stop too close on 274 of 300, R:R on 216. NIFTY alone stopped 4, all winners (`+0.5R` to `+2.1R`).
- **CUPID:** on the list from 09:20. Its one setup (SELL 09:35) would have hit the stop at once; the big fall came after 14:15. Of 68 stocks that moved 3% or more after 09:30, 67 were on the list, 33 had no signal, 31 had a right one that was refused. The scan finds them; the strategies are the weak part.
- **115 sessions, 330 stocks, 41,296 setups, before Claude (1 June – 25 Sep / 19 Oct – 28 Dec; today's most traded stocks, so a look-ahead that favours longs):** passed every rule `-0.20R` (1,005) / `-0.08R` (884). With NIFTY `-0.33R` / `-0.14R`, strong and flat `-0.10R` / `+0.02R`, strong and against `-0.13R` / `-0.07R`. No strategy with 30 or more trades in each period made money in both. `INSIDE_BAR_15M` is the best (`-0.07R` / `+0.17R`), `VWAP_PULLBACK` the worst (`-0.30R` / `-0.24R`; over all its setups `-0.39R` / `-0.32R`).
- **Change 1: `claudeCautionBlocks` (new, on; equity PAPER and LIVE).** Claude's CAUTION is no trade for a top-list strategy too; until now half size. Traded CAUTION `-0.27R` (11), CONFIRM `+0.24R` (16); 24 Dec replay `-0.15R` (47) against `+0.10R` (55). Both CAUTION trades of today lost (AUBANK and APLAPOLLO, PAPER). *Hypothesis:* the CAUTION refusals in `refused_entries` average below `0R` over 20; above `+0.1R`, switch it off.
- **Change 2 (recorded only): `relVolume`,** today's volume against the stock's own average by the same time, on every setup, in the history and on the Setups screen. All setups under 0.7 `-0.32R` / `-0.27R`, over 2.5 `-0.15R` / `-0.13R`, in steps. Claude is not told, because its tested prompt would change.
- **Change 3 (dashboard wording):** the AI review was never off (20 checks today by all five models, one Groq timeout). "Enforce AI in PAPER" and "Remote LLMs in PAPER" are hidden while `paperMirrorLive` overrides them.
- **For the owner to decide:** stop `VWAP_PULLBACK` from trading even on Claude CONFIRM. It loses in every sample: 58 PAPER trades in 30 days `-0.25R`, 177 replayed setups that passed every rule `-0.27R`, one CONFIRMed trade `-0.40R`.
- **Plan, not built: Claude for F&O.** Record its opinion on every F&O entry, compare after 20 graded trades, let it decide only if CONFIRM is clearly better.
- **Deployed 28 Dec, 20:55 IST (engine and web), no real trade open.** `claudeCautionBlocks: true` saved on the server, other settings unchanged, audit chain valid. The engine is in PAPER until LIVE is armed on the dashboard. The new rules first act on 29 Dec.
- **Do not run `scripts/deploy-hostinger.sh` as it is:** the server's `Caddyfile` also serves another site (`medkerala`) that the repo's copy lacks, and the script would overwrite it. Until that is fixed, send only the changed files.
- **Change 4 (owner's decision, 28 Dec evening; equity PAPER and LIVE): `lastIntradayEntryMin` `840 → 870`,** last new entry 14:30 instead of 14:00. The data is against it: 15 trades entered 14:00–14:35 made `-0.54R` (se 0.19, mostly older rules); the 37 setups found 14:00–14:29 today `-0.46R`, and none of them was stopped by the cutoff alone, so today it would have added no trade. *Hypothesis:* trades entered from 14:00 average above `0R` over 10; below `-0.2R`, show the owner and propose 14:00 again.
- **Change 5 (owner's decision, 28 Dec evening; equity PAPER and LIVE): `secondEntryClaude` (new, on).** A stock may be traded a second time in a day: first trade closed, wait over (5 minutes, 30 after a loss), quality ≥ 75, no strategy against it, every other rule passed at its own levels, and Claude CONFIRM. Never a third, never a re-planned one. Claude gets the first trade (side, prices, result, minutes since) and extra instructions, only on these checks. *Evidence is thin and against it:* second PAPER trades `-0.24R` (19) against `-0.18R` (453); after a win on the same side `+0.69R`, but that is 3 trades. None of them had this gate. *Hypothesis:* `ai.claude.secondEntry` trades average above `0R` over 10; below `-0.2R`, show the owner and propose switching it off. *Known:* Claude's main prompt still says CAUTION halves the size; it now means no trade (Change 1). Left as tested.
- **Changes 4 and 5 deployed 28 Dec, 21:08 IST (engine and web), no position open.** Change 4 was already on in the server's settings; `secondEntryClaude: true` saved there too. 1,085 tests pass, audit chain valid, no errors in the engine log. Claude check on the new version, 4 made-up setups: the same short again after a stop got REJECT; no CONFIRM was seen, so an approved second trade is still unproven in production.
- **Check of the strategy ranking (28 Dec, owner's request).** The order is right: recalculated from the raw trades, the same strategies are in profit. The LIVE list holds 6, not 10: only 6 are in profit (`liveTopFill: false`). In order: `SMC_STRUCTURE` (6 trades), `PDH_PDL_CPR` (4), `INSIDE_BAR_15M` (17), `EMA_CROSS_9_21` (2), `HOLY_GRAIL_15M` (13), `GAP_PULLBACK_15M` (11). Most have few trades, so the list can still change quickly.
- **Change 6 (fault, equity PAPER and LIVE): the top list goes first also when its setup needs Claude's CONFIRM** (`compareEntries`). A top-list setup in a flat NIFTY, against it, or as a second trade was sorted together with strategies outside the list, and could lose its turn to one of them. Also for the order in which Claude re-plans setups. No rule on what may trade changed. Live since 21:28 IST, 28 Dec; 1,088 tests pass.
- **Delays, measured on 28 Dec:** from passing every rule to the answer 5 – 9 s (Gemini and Groq 2 – 4 s, then Claude 5 – 6 s); 4 checks were refused because the price had moved meanwhile. Not changed: the refused ones since 22 Dec average `+0.07R` (6), and asking Claude at the same time would take the other models' vote out of its tested question. In LIVE the money is the limit: AUBANK and CDSL used all of the buying power, and NATIONALUM, confirmed by Claude, was refused at 09:55 with ₹859 left.
- **Change 7 (owner's decision, 28 Dec evening; equity PAPER and LIVE): `equalShares: 3` (new).** One cash intraday trade uses at most a third of the buying power (capital × 3, LIVE also within `maxDeployed`); the 1.5% risk rule still applies and the smaller size wins. The order's history line says when the share decided the size. At ₹40,000 and a 0.85% stop: ₹40,000 in one stock instead of ₹63,000, about ₹340 at risk instead of ₹540, three trades at once instead of two; charges rise from 18% to 23% of the risk. On 28 Dec it would have been slightly worse (about -₹280 instead of -₹156, estimate), because NATIONALUM would have traded and lost. *Check:* no LIVE entry refused with `BELOW_MIN_TICKET` while fewer than three trades are open. Live since 21:36 IST, 28 Dec, saved in the server's settings; 1,088 tests pass, audit chain valid.
- **Scan check, 28 Dec:** 312 stocks came on the scan list, no failed scan; 81% of 342 setups were found within 10 s of the 5-minute bar's close. Left out, each with its reason: too little traded (122 stocks), price under ₹50 (89), wide spread (19).
- **Server and dashboard, 28 Dec, 22:05 IST (no trading rule changed):** old build files cleared (disk 88% to 15%). The dashboard shows the build number and the time of the deploy under the name; `scripts/release.sh` on the server puts a build live and counts the number up.
- **Change 8 (owner's decision, 28 Dec evening; equity where Claude decides): only Claude refuses, and it sees more.** Order: strategy finds the entry, rules, the other five models vote, Claude decides. No other model blocks before Claude, the local ones included; an objection halves the size. Claude now gets the finding strategy's reason and each model's vote with its reason, also when it re-plans levels. *Evidence:* the other models stopped 3 trades since 24 Dec (SWIGGY, TATASTEEL, IDFCFIRSTB); all would have won, about `+0.85R`. *Hypothesis:* trades placed although another model objected average above `0R` over 10; below `-0.2R`, show the owner.
- **Change 9 (owner's decision, 28 Dec evening; equity): Claude does not refuse a strong setup because of the NIFTY or the sector.** An extra instruction, sent only with strong setups without or against the NIFTY; the main prompt is unchanged. Tested on questions of 28 Dec, about 97 Claude calls: the NIFTY is no longer given as a reason. BLUESTARCO (`+2.2R`) went from CAUTION to CONFIRM in 4 of 4 with this text alone, but was CAUTION again (a wick just above the entry) with Change 8 added; PAISALO (`+1.4R`) stays CONFIRM. Some losers are now confirmed too (UJJIVANSFB, NYKAA, both `-1R`). With the votes, NATIONALUM (a loser) went from CONFIRM to CAUTION; AUBANK (a loser) and CDSL (a winner) stayed CONFIRM. Answers differ between runs. One day: not a proof of profit. Judge it on `ai.claude.flatNifty` / `againstNifty`, as in Change 1 of the afternoon.
- **Change 10 (owner's decision, 28 Dec evening; equity PAPER): PAPER trades without Claude while `claudeMode` is `LIVE`.** Until now `paperMirrorLive` overrode the setting and PAPER asked Claude too. PAPER keeps every other LIVE rule. NIFTY exceptions are tagged `MARKET` and second entries `REENTRY`, and stay out of LIVE's ranking. *Expect worse PAPER results:* setups that pass every rule lose before Claude (`-0.20R` / `-0.08R`), and paused strategies such as `VWAP_PULLBACK` trade in PAPER again. PAPER is now the comparison without Claude, not a forecast of LIVE. *Check:* no `mode: PAPER` row in the Claude log from 29 Dec.
- **Changes 8, 9 and 10 live since 22:30 IST, 28 Dec (build 209, engine and web), no real trade open.** No setting changed (`claudeMode: LIVE` was already saved), 1,094 tests pass, audit chain valid, no errors in the engine log. No market since: the first real setups through the new order come on 29 Dec.
- **Change 11 (owner's decision, 28 Dec, 22:35 IST; equity and F&O, PAPER and LIVE): `VWAP_PULLBACK` switched off (`offStrategies`, new).** It never leads an entry, not even on Claude CONFIRM; it still votes, so the quality of other setups does not change. *Evidence:* equity PAPER 58 trades `-0.25R` (about -₹41,000), F&O PAPER 4 at `-0.35R`, LIVE 1 at `+1.47R`; replayed setups that passed every rule `-0.30R` (June – Sep) / `-0.24R` (Oct – Dec). *Check:* no `VWAP_PULLBACK` trade from 29 Dec; its blocked setups go on being graded in the history, so it can be judged again.
- **Independent review of the evening's changes (a second Claude, code of `9e20056`): no path trades LIVE without a needed CONFIRM, PAPER makes no Claude call.** Small faults found, checked and fixed, no new rule: (1) `scripts/release.sh` counted open real trades in a list cut to 80 rows and without the US engine; it now reads `openReal` from `/state`, uncut, all three engines (`deploy-hostinger.sh` too). (2) A plan by Claude was judged on the NIFTY direction from before the plan; now on the direction at that moment (`marketSideNow`). (3) A trade closing in the middle of a pass could let its stock in again without the wait; the wait is checked again right before the entry. (4) The text "ignore the NIFTY" went to Claude for some setups that did not need it (swing, strategies exempt from the NIFTY rule); now only for `FLAT_NIFTY` / `AGAINST_NIFTY`. A half-size order can fail the charge check at R:R under about 1.6: no effect at the saved 1.7.
- **Change 11 and the review fixes live since 22:43 IST, 28 Dec (build 210, engine and web), no real trade open.** `offStrategies` saved for equity and F&O, other settings unchanged; 1,096 tests pass, audit chain valid, no errors in the log.
- **Haiku or Sonnet for the entry check (28 Dec, owner's question): Haiku stays, nothing changed.** The day's 40 real questions sent again to `claude-sonnet-5-6` and `claude-haiku-5-5` (same prompt, effort low, 80 calls, $0.20); 37 different ones, graded on what the stock did. Sonnet CONFIRMed 30 of 37 at `-0.07R`, against `-0.05R` for all 37: it hardly filters. Haiku live 13 at `-0.34R`, asked again 11 at `-0.19R`: a bad day for its CONFIRMs. Over all closed trades since 18 Dec Haiku does sort them: CONFIRM `+0.24R` (16), CAUTION `-0.27R` (11), REJECT `-0.50R` (9). Sonnet is faster (2.9 s against 5.1 s) and cost 8 times more per check ($0.0045 against $0.00055); its token price is 20 times higher. Limits: one day, a prompt tuned for Haiku. Test again only when Haiku's CONFIRM trades average below `0R` over 20 or more, with a prompt adjusted for Sonnet and the owner's OK.
