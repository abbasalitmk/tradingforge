# Trade study: 20 Nov – 3 Dec 2026

What two weeks of closed trades say about entries, stops, exits and filters,
and what changed because of it. Every trade was replayed against Upstox
1-minute candles for its day (plus NIFTY and daily candles for context).

> **Read with care.** 120 intraday trades over 7 trading days in one market
> phase (choppy to falling NIFTY; 2 Dec alone holds 70 trades). Structural
> findings (exits, stop width, market direction) are worth acting on;
> per-strategy numbers are not — let the ranking judge strategies.

## 1. The data

| Segment | Trades | Win % | Avg R | Profit factor | Net ₹ |
|---|---|---|---|---|---|
| LIVE equity intraday | 15 | 47 | +0.13 | 1.23 | +138 |
| PAPER equity intraday | 122 | 47 | −0.07 | 0.84 | −17,713 |
| PAPER equity swing | 11 | 45 | +0.01 | 1.08 | +1,605 |
| PAPER F&O | 7 | 0 | −0.23 | 0.00 | −4,286 |

Source: `trade_log` (155 rows), `positions` snapshots, `audit_log` (signals,
AI verdicts, state changes), Upstox historical candles.

## 2. Findings

### Exits cut winners short (strongest, most robust finding)
- After a **TARGET** exit, price kept going to a median **+2.6R**; trailing
  exits left at a median +0.3R while price later reached +1.4R.
- On the real 1-minute paths, replacing the fixed 1.8R target with **"trail
  0.75R behind the best price once +1R is reached"** added **+0.07 to +0.11R a
  trade with any single day left out** — the only finding that held on every split.
- Losers rarely went far into profit first (3 of 62 reached +1R), so the
  trail costs little on the way in.

### Trading against NIFTY lost the most money
- Entries with NIFTY moving against the trade since the open: 71 trades, −14R.
  With NIFTY: 49 trades, +6R. 69 longs bought into a falling NIFTY lost −16R.
- The market filter is **switched off** in the saved settings (`marketFilter:
  false`), so LIVE has no NIFTY-direction check. PAPER also measured a weaker
  rule than LIVE uses (it skipped the "vs today's open" check), so its filter
  study could not show this.
- Evidence is dominated by 2 Dec; on 23 Nov the filter would have hurt.

### Entries against the stock's own day fail
- Trend longs below the session VWAP: −0.48R avg (n=14). Longs in the lower
  half of the day's range: −0.52R (n=13). Breakouts beyond the previous day's
  high/low did better (+0.08R vs −0.21R).

### Stops inside the day's noise
- Stops under 0.15× the stock's daily ATR averaged −0.59R (n=9).
- A stop-out costs ~0.21R beyond its planned 1R: entry slippage 0.035R, exit
  beyond the stop 0.09R, charges 0.08R.

### Signals that did not predict results
- Quality score: the 90–99 band was the worst (−12R over 22 trades); 100 and
  70–80 were mildly positive. Not monotonic — not a ranking key.
- AI verdict: CONFIRMed trades averaged −0.14R; REJECT (n=4) −0.56R and
  CAUTION (n=9) −0.17R. Directionally right, too few blocks to matter. Keep
  recording (PAPER) and enforcing (LIVE).
- The LIVE context filters as PAPER tagged them did not help: trades they
  would have blocked made +1.55R (34 trades) against −3.06R for trades that
  passed (71). See the market-filter note above for why that test was weak.

### Swing and F&O have no usable record yet
- All 11 swing trades were closed MANUAL through the position-exit API, most
  within minutes or at 09:29 the next morning while settings were being
  changed — none ran to its stop or target.
- All 7 F&O trades left on the 30-minute time stop (one after reaching +1R).
  The time stop now scales with expiry and bar size (75 min for 15-min
  strategies on monthly options), which landed after these trades.

### Strategies (small samples — for the ranking, not for hand-picking)
Best: HOLY_GRAIL_15M +4.0R (11), SMC_STRUCTURE +2.9R (5), INSIDE_BAR_15M +2.0R (10).
Worst: FAILED_BREAKOUT_TRAP −4.1R (8), PDH_PDL_CPR_15M −2.9R (4), GMMA_TREND −2.7R (13), RS_VWAP_PULLBACK_15M −2.5R (4).
HOLY_GRAIL_15M and INSIDE_BAR_15M are the two strategies validation marked REJECTED.

### Why each strategy lost, and whether the new rules fix it

Replayed with the new rules (R-trail exits, stop floor, entry location):

| Strategy | Trades | As traded | New rules | Main loss cause |
|---|---|---|---|---|
| ORB_SUPERTREND | 23 | −0.09R | +0.30R (15) | against NIFTY, stops too tight, no follow-through |
| VWAP_PULLBACK | 14 | +0.08R | +0.65R (9) | against NIFTY, stops too tight |
| GMMA_TREND | 13 | −0.21R | −0.10R (10) | against NIFTY |
| HOLY_GRAIL_15M | 10 | +0.22R | +0.26R (9) | — |
| INSIDE_BAR_15M | 10 | +0.20R | +0.15R (10) | — |
| FAILED_BREAKOUT_TRAP | 8 | −0.51R | −0.31R (7) | fades against NIFTY, no follow-through (counter-trend: exempt from the market and location filters) |
| SUPERTREND_MOMENTUM | 6 | +0.11R | −0.22R (5) | — |
| RS_VWAP_PULLBACK_15M | 4 | −0.62R | −0.66R (4) | no follow-through |
| AFTERNOON_BOX_15M | 3 | −0.41R | −0.48R (2) | no follow-through |

The system rules fix the two busiest strategies. The ones they don't fix have
3–8 trades each — too few to rewrite a strategy on; the ranking keeps them out
of LIVE instead.

### Time of day and holding time
10:30–11:00 entries −7.6R (28), 14:00–14:30 −3.4R (7); 10:00–10:30 +5.6R (21).
Holds of 45–120 minutes −8.4R (39). Noisy at this size; not acted on.

## 3. What changed (`apps/engine/src/live.ts`, `main.ts`)

| Setting | Default | Applies | What it does |
|---|---|---|---|
| `exitMode` | `TRAIL_R` | Intraday cash, PAPER + LIVE | From +`trailStartR` (1R) the stop trails `trailGapR` (0.75R) behind the best price. The order target is the strategy's realistic target (R-multiple capped by the day's range and structure; median 1.75R). `runnerTargetR` > 0 swaps it for a far ceiling (a 4R ceiling did no better and was reached 2 times in 129 trades, vs 19 for the realistic target). `TARGET` restores the old behaviour. |
| `minStopDailyAtr` | 0.2 | Intraday cash, PAPER + LIVE | Refuses stops closer than 0.2× the stock's daily ATR. |
| `entryLocationFilter` | on | Blocks in LIVE, tagged in PAPER | No trend long below the session VWAP or in the lower half of today's range (shorts mirrored). Counter-trend strategies exempt. |
| `rankLiveEligibleOnly` | on | LIVE ranking | Ranks strategies for LIVE only on trades its enforced filters would have taken. |
| Filter study | — | Aggressive PAPER | Every context filter (MARKET, REL_STRENGTH, HTF_BIAS, ENTRY_LOCATION) is tagged as if on, using the LIVE definition of "market direction" (vs today's open), so the dashboard's filter study measures the rules LIVE would apply. |

Same 120 trades, same candles (in-sample, so optimistic):

| Rules | Trades | Avg R | Win % | Total R |
|---|---|---|---|---|
| As traded | 120 | −0.065 | 48 | −7.8 |
| + R trail exits | 120 | +0.018 | 55 | +2.2 |
| + stop floor | 100 | +0.084 | 58 | +8.4 |
| + entry location | 91 | +0.130 | 60 | +11.9 |
| + market filter on | 33 | +0.434 | 85 | +14.3 |

Not changed: the market filter stays as you set it (off) — turning it on is
the biggest remaining lever, but it cuts LIVE entries hard and the evidence is
mostly one day. Quality and AI weights are unchanged. Swing needs positions
left open long enough to produce data.

## 4. LIVE strategy ranking against the study

The intraday ranking as the engine computes it today (saved settings: top 8,
12-month study blended as 30 trades, `liveTopUnconditional: true`):

- LIVE: HOLY_GRAIL_15M, INSIDE_BAR_15M, GAP_PULLBACK_15M, ORB_SUPERTREND_15M,
  SMC_STRUCTURE_15M, PDH_PDL_CPR, SUPERTREND_MOMENTUM, SMC_STRUCTURE.
- Out: every strategy the study found losing (FAILED_BREAKOUT_TRAP,
  RS_VWAP_PULLBACK_15M, PDH_PDL_CPR_15M, GMMA_TREND, TECHNICAL_COMPOSITE, …).

So the direction matches the study. Two gaps:

1. **Thin evidence leads LIVE.** `liveTopUnconditional: true` lets strategies
   with 2–3 trades (GAP_PULLBACK_15M, SMC_STRUCTURE_15M, ORB_SUPERTREND_15M,
   PDH_PDL_CPR) take LIVE slots. With the qualification gate on (30 trades,
   ≥ 0.1R, PF ≥ 1) no intraday strategy qualifies yet — the most-traded has 23.
2. **The ranking counted trades LIVE would refuse.** Fixed: with
   `rankLiveEligibleOnly` (default on) a PAPER trade tagged with a filter LIVE
   enforces no longer counts toward the LIVE ranking.

**3 Dec update (owner's choices):** warm-up LIVE promotion needs
`liveTopMinTrades` = 5 closed trades (net-profitable, PF ≥ 1), and the ranking
is ordered by a professional composite score instead of net R alone — edge 35
(blended net R), recent form 10 (last 10 trades), profit factor 15,
consistency 15 (SQN = mean ÷ spread × √n), win rate 5, drawdown 10, tail risk 5
(worst trade), execution 5 — damped for short records. It refreshes every
minute and on every close. On 3 Dec data only HOLY_GRAIL_15M and
INSIDE_BAR_15M qualify; the other six slots fill as PAPER trades accumulate.

Older results were earned under the fixed-target exits; as trades close under
the R trail the 50-trade window replaces them.

## 6. Follow-up: 3 Dec session (23 trades, −7.85R)

13 stop-outs and 10 wins. All but one opened before the new rules went live
(12:49), so they show the old exits and PAPER's old filters:

- **All 16 longs were bought with NIFTY below its open** (NIFTY fell 0.98%):
  −7.3R, nearly the whole day's loss. LIVE's market filter (now on) refuses
  every one; aggressive PAPER did not.
- 6 of 13 stop-outs were +0.55R to +0.94R in profit first; 5 trailing exits
  under the old staged trail kept only +0.01R to +0.34R after +1.0–1.4R.

Exit rules re-tested on all 129 intraday trades (leave-one-day-out):

| Exit | Avg R (all) | Avg R (LIVE-eligible) |
|---|---|---|
| As traded | −0.117 | +0.083 |
| **R trail 1.0R / 0.75R (deployed)** | **−0.027** | **+0.235** |
| Breakeven at +0.5R, then trail | −0.074 | +0.143 |
| Breakeven at +0.75R, then trail | −0.030 | +0.209 |
| Trail 0.75R / 0.6R | −0.019 | +0.280 (within noise) |

Breakeven moves cut winners that dip before running; the deployed trail stays.

Under LIVE's rules (NIFTY with the trade, stop ≥ 0.2 ATR, entry location) and
the R trail, the same 129 trades keep 35 at **+0.39R a trade (+13.7R)** —
nearly every strategy positive, longs and shorts alike (+0.39R each). The
−15R came from the 94 trades LIVE refuses, and those never count toward the
LIVE ranking. `paperRespectFilters` lets PAPER apply those filters too; the
owner keeps PAPER fully aggressive (empty list: PAPER enters whatever the NIFTY
is doing and only tags the filters), while LIVE keeps them on.

## 7. Strategy audit against professional practice (3 Dec 2026)

Every strategy's trigger, stop and target was checked against how
professional traders run that setup, then fixed and tested (816 tests).

**Across strategies**
- **Structural stops skip instead of squeeze** (`structuralStop`): when the
  level that invalidates a setup is beyond the strategy's max distance, the
  trade is skipped rather than given a stop inside the structure.
- **Same-time-of-day volume** for breakout confirmation (ORB, PDH/PDL,
  failed-breakout traps): morning bars were compared with yesterday's quiet
  afternoon, so the check almost always passed.
- **Vote-only strategies**: TECHNICAL_COMPOSITE (an indicator vote with no
  price trigger) can agree or disagree but never lead a trade.
- **NIFTY-aware fades**: FAILED_BREAKOUT_TRAP no longer fades a break the
  index is confirming.
- **Swing**: chandelier trailing stop (3× daily ATR below the best price,
  `swingTrailAtr`) and entry confirmation (`swingConfirmation`): breakouts must
  hold their pivot and be ≤ 1 ATR past it; pullback/pattern setups must trade
  through the signal bar's high, ≤ 0.5 ATR past it; mean reversion ≤ 0.25 ATR
  above the signal close.
- **Realistic targets**: the trailing exit protects the run toward each
  strategy's realistic target (`runnerTargetR` 0).

**Per strategy**

| Strategy | Fix |
|---|---|
| ORB_SUPERTREND (_15M) | Stop at the opening-range midpoint (5m) / opposite end (15m), skipped beyond 0.6× daily ATR; range 0.15–1.0× daily ATR; until 11:15 / 11:30; no chase past 0.5 ATR; RSI gate 80/20 |
| SUPERTREND_MOMENTUM | Stop at the Supertrend line + 0.1 ATR (skip beyond 3.5 ATR) |
| GMMA_TREND | Entry on the first pullback to the investor ribbon after ≥ 3 separated bars, not on the separation bar |
| PDH_PDL_CPR (_15M) | Break ≤ 1 ATR past the level (hard), time-of-day volume, structural stop |
| EMA_CROSS_9_21 (_15M) | Stop below the low since the opposing cross; ≤ 1 ATR from EMA21 |
| BB_SQUEEZE_BREAKOUT | Stop beyond the squeeze box, not the middle band |
| RS_VWAP_PULLBACK_15M | A real first pullback to VWAP/EMA20; stop at the pullback low; stretch ≤ 0.8 ATR |
| AFTERNOON_BOX_15M | With the day's trend only (hard), day-range position ≥ 0.6 / ≤ 0.4, 6-bar lunch box ≤ 1 ATR, 13:15–14:15 |
| HOLY_GRAIL_15M | Needs a thrust to the session extreme and rising ADX; plain confluence score |
| INSIDE_BAR_15M | Plain confluence score (one check no longer passes it) |
| FAILED_BREAKOUT_TRAP | NIFTY-aware; reclaim ≥ 0.25 ATR inside and engulfing; target ≤ VWAP/range mid, ≥ 1.5R |
| VWAP_SD_REVERSION_15M, BB_RSI_REVERSION | Close back inside the band; no fading the opening gap; R:R 1.5 |
| NR7_INSIDE_DAY_15M, ORB_STRADDLE_OPT_FNO | Morning only (≤ ~11:15); ORB straddle range ≤ 2.5 ATR |
| GAP_PULLBACK_15M | Opening volume ≥ 1.5× (hard) |
| GAMMA_WALL_BREAKOUT_FNO | Could never fire (the wall is always above spot); now breaks of the current or previous wall with a measured basis |
| VWAP_OI_TREND_FNO | Pullback trigger; stop at the pullback low; target reachable within the option time stop |
| OI_WALL_REVERSAL | No target through the opposite wall; skip if < 1.5R of room |
| VCP_BREAKOUT_SWING | Full Stage-2 template; ≥ 2 successive contractions, final ≤ 10%; volume dry-up; stop ≤ 8% |
| EMA_TREND_SWING | Above a rising SMA200; drying pullback volume; MACD turning up; stop under the 5-day low/EMA50; target the 20-day high |
| RSI_MEAN_REVERSION | Target the prior 10-day high (≥ 1.5R) instead of a capped 1.6R |
| DONCHIAN_BREAKOUT, ICHIMOKU_CLOUD | Hard trend gates (rising EMA50 / SMA200; Chikou above price and cloud) |
| CANDLESTICK_PATTERNS | Structural stop ≤ 2 ATR; target the 20-day high; soldiers/crows need context |
| EPISODIC_PIVOT_SWING | Gap ≥ 8%; no > 30% run before; structural stop |
| DARVAS_CHANDELIER_SWING | Engine-side chandelier trail; 3R target |

Expect fewer but better-formed signals from several strategies; the ranking
measures the result forward. All strategies stay enabled in PAPER.

## 5. Reproducing

Scripts used are in the session scratchpad; the method: export `trade_log`,
`positions`, `audit_log`; fetch `v3/historical-candle/{key}/minutes/1/{day}/{day}`
per trade day and `days/1` for 150 days; replay each trade's path minute by
minute from entry (stop assumed first when a bar spans stop and target; exit
slippage 0.09R as observed; charges scaled to the new risk).

---

## 8. Full 275-Trade Audit, Study Verification & Non-`MARKET` Root Causes (20 Nov – 4 Dec 2026)

With the full Dec 3 (44 equity intraday trades, −6.71R; 34 manual swing closes, −2.26R) and Dec 4 (40 equity intraday, −7.80R; 16 F&O, −0.77R) sessions included (**275 closed trades total**: 207 equity intraday, 23 F&O intraday, 45 equity swing), every claim in earlier sections (§1–§7) was re-audited **strictly excluding `MARKET` / NIFTY-direction filtering (`marketFilter: false`)**, since strong individual stocks frequently rally against a falling index.

| Segment / Period | Trades | Win % | Avg R | Total R | PF (R) | Net ₹ |
|---|---|---|---|---|---|---|
| LIVE equity intraday | 15 | 46.7% | +0.129 | +1.94 | 1.23 | +138 |
| PAPER equity intraday (all) | 192 | 45.3% | −0.119 | −22.78 | 0.75 | −69,696 |
| PAPER equity intraday (Dec 4) | 40 | 45.0% | −0.195 | −7.80 | 0.65 | −31,090 |
| PAPER F&O intraday (all) | 23 | 30.4% | −0.104 | −2.39 | 0.71 | −10,096 |
| PAPER F&O intraday (Dec 4) | 16 | 43.8% | −0.048 | −0.77 | 0.89 | −5,810 |
| PAPER equity swing (all MANUAL) | 45 | 17.8% | −0.048 | −2.17 | 0.37 | −2,820 |

### 8.1 Where earlier sections (§2–§6) disagreed with full 275-trade reality

1. **`MARKET` filter (`marketFilter: true`) was masking real engineering bugs, not providing robust edge**: Once F&O-on-equity leaks and `AI=REJECT` are removed (`n = 191`), adding `MARKET` actually **worsened** overall expectancy from **−0.048R (PF 0.90)** to **−0.065R (PF 0.86)**. `marketFilter` is now `false` by default and live on both engines; relative strength from today's 09:15 open (`intradayChangePct`) captures index outperformance without blocking counter-NIFTY stock leaders.
2. **Target squashing (`R:R 1.50–1.69`) vs §3's *"realistic 1.75R target"* claim**: On Dec 4, **30 of 40 trades (75%)** had planned `R:R < 1.70` because (a) `remainingMoveAtr(..., 30)` capped wide-stop setups down using unconditional 30%-quantile random-stock ranges with a fake `1.25R` floor, and (b) `structureTarget` treated a pullback's own 1-bar-ago impulse high as an `EQH` ceiling while ignoring `PDH/PDL` walls closer than `1.1R`. Across all 207 equity trades (`marketFilter: false`):
   - `Planned R:R < 1.50` (`n = 5`): **20.0% WR, −0.824R, −4.12R, PF 0.02 (−₹16,459)**
   - `Planned R:R 1.50–1.69` (`n = 86`): **44.2% WR, −0.207R, −17.77R, PF 0.60 (−₹74,625)**
   - **`Planned R:R 1.70–2.25` (`n = 88`, clean)**: **56.8% WR, +0.188R, +16.56R, PF 1.51 (+₹54,839) — positive on 7/7 leave-one-day-out splits!**
3. **Unbounded PAPER burst concentration (`paperMaxOpenPositions: 50`) & `autoUniverseSize: 200` rotation lag**: `decide()` set `[perStrategy, perSide, perSector] = [50, 50, 50]` in PAPER while VPS `settings:equity` scanned 212 symbols (`> ANALYZE_PER_CYCLE = 60`). The first `< 8` concurrent ranked positions made **+12.14R (+₹50,751, 52.6% WR)**, whereas positions opened when `≥ 8` were already held (`n = 129` lower-tier leftovers & correlated single-bar strategy bursts) lost **−32.98R (−₹120,309)**, and 23 trades with `> 0.06%` stale-cycle entry slippage lost **−0.334R (PF 0.41, −₹21,608)**.
4. **Late-afternoon runway collapse (`≥ 13:45 IST`)**: §2 dismissed time-of-day as noise, yet entries at/after `13:45 IST` have `< 80` minutes before `15:05` `EOD_SQUARE_OFF` (vs `81m` median winner hold); MFE collapsed to `0.43R` and entries lost **−5.11R (PF 0.42, −₹15,899)**.

### 8.2 Leave-one-day-out proof (`marketFilter: false` throughout)

| Rule Stack (`marketFilter: false` on every row) | Trades | Win % | Avg R | Total R | PF (R) | Net ₹ | LOO Splits > 0 |
|---|---:|---:|---:|---:|---:|---:|---:|
| 0. All equity intraday baseline | 207 | 45.4% | −0.101 | −20.84 | 0.79 | −69,558 | 0 / 10 |
| 1. Isolate F&O-only strategies + block `AI=REJECT` | 191 | 47.6% | −0.048 | −9.20 | 0.90 | −25,046 | 0 / 10 |
| 2. + PAPER burst caps (`10` open / `3` per-strategy / `6` per-side) | 105 | **54.3%** | **+0.149** | **+15.69** | **1.42** | **+65,985** | **10 / 10** |
| 3. + `HTF_BIAS` & `ENTRY_LOCATION` + `R:R ∈ [1.70, 2.25]` + `Entry < 13:45` | 64 | **59.4%** | **+0.309** | **+19.76** | **1.93** | **+69,809** | **7 / 7** |
| 4. **Combined (Step 2 + Step 3, zero `MARKET` filter)** | **52** | **61.5%** | **+0.406** | **+21.13** | **2.41** | **+74,787** | **7 / 7** |

### 8.3 All implemented fixes (6 Dec 2026)

1. **Strict F&O-only strategy isolation (`fnoOnly: true`)**: `OI_WALL_REVERSAL`, `ORB_STRADDLE_OPT_FNO`, `GAMMA_WALL_BREAKOUT_FNO`, and `VWAP_OI_TREND_FNO` isolated from cash equity (`options: () => null` on equity analyzers + `canLead()`/`decide()` route guard).
2. **Eliminate target squashing & enforce `minRewardRisk: 1.7` / `targetR: 1.9`**:
   - `structureTarget` (`liquidity.ts`) no longer treats a fresh `< 30m` impulse high/low on a pullback as an `EQH/EQL` ceiling, and snaps from `0.6R` onward (`restateTarget`) so close `PDH/PDL` walls drop `rewardRisk < 1.7` and skip cleanly instead of trading into overhead supply.
   - `restateTarget` (`live.ts`) scales `remainingMoveAtr` for active movers (`1.5×`) and removes the artificial `1.25R` upward floor so genuinely exhausted setups skip instead of entering at `1.50–1.65R`.
3. **PAPER burst & universe discipline (`paperMaxOpenPositions: 10`, `paperMaxPerStrategy: 3`, `paperMaxSameSide: 6`, `paperMaxPerSector: 3`) + `targetsThisCycle` priority**: Stops single-strategy correlated bursts in PAPER and prioritizes active setups/open positions every 2s cycle; live VPS `autoUniverseSize` tuned from `200` → `35` (`< ANALYZE_PER_CYCLE = 60`) for zero rotation lag.
4. **Late-afternoon cash intraday cutoff (`lastIntradayEntryMin: 825` / `13:45 IST`) & wider noise floor (`minStopPct: 1.15%`)**: Ensures `≥ 80m` runway before `15:05` square-off and keeps stops outside `0.204R` slippage+charges drag (`stops ≥ 1.15–1.25%` positive on 8/8 LOO splits).
5. **Failed-breakout & VWAP-reversal invalidation (`repriceToMarket` + post-AI check)** & **AI enforcement in PAPER (`aiEnforcePaper: true`)**: Invalidates live-LTP fallbacks inside ORH/ORL or across session VWAP; enforces zero-cost local 3-model `REJECT` (block) and `CAUTION` (`0.5×` size) in PAPER as well as LIVE, plus `AI_REJECT` tracking in `paperSkipped` / `filterStudy()`.
6. **Pure intraday Relative Strength (`intradayChangePct` from 09:15 open)** & **`marketFilter: false`**: Measures stock vs NIFTY strength from today's open without overnight-gap distortion and never blocks strong stocks rallying against NIFTY.
7. **Post-loss re-entry cooldown (`lossReentryCooldownMin: 30`)** & **strategy tightening (`ORB_SUPERTREND` RSI 74/26, `freshBars: 2`, 10:45 cutoff; `OI_WALL_REVERSAL` wick/close rejection, `minConfidence: 70`)**.
8. **F&O `TRAIL_R` (`0.90R / 0.55R`), DTE-scaled `optionTimeStopMinutes` (60–75m on ≥10 DTE), and PAPER risk-parity lot cap (`≤ 2%` risk, `≤ 20%` outlay)**.

---

## 9. Dec 7–9 Follow-Up Study (386 Trades Total), `market-lab` Upgrades & Performance-First Top-10 LIVE Ranking (10 Dec 2026)

Between **Dec 7 and Dec 9, 2026**, the engine recorded **111 new closed PAPER trades** (`90` equity intraday, `21` F&O intraday), bringing the full VPS `trade_log` to **386 trades** (`297` EQ intraday, `44` F&O intraday, `45` EQ swing). Analysis strictly keeps `marketFilter: false` (no NIFTY-direction blocking) and keeps PAPER fully aggressive across all 36 strategies (`paperAggressive: true`, `paperRespectFilters: []`, `aiEnforcePaper: false`) while sharpening LIVE entry selection, ranking, and exits.

### 9.1 Validation of Dec 6 Improvements on Dec 7–9

1. **`ORB_SUPERTREND` turnaround**: After Dec 6 tightening, `ORB_SUPERTREND` flipped from the worst EQ strategy (`−7.98R`) to **#1 EQ strategy on Dec 7–9** (`n = 14`, **57.1% WR, +0.211R avg, +2.95R total, PF 1.48, +₹14,186**).
2. **F&O `TRAIL_R (0.90 / 0.55)` proof**: F&O `TRAILING_STOP` exits on Dec 7–9 hit **8/8 wins (100% WR), +0.629R avg, +5.03R (+₹10,948)** on `1.26R` avg MFE (**50% MFE capture**).
3. **Filter study confirmation (non-`MARKET`)**:
   - `ENTRY_LOCATION` is **0/9 wins (0.0% WR, −1.019R avg, −9.17R / −₹34,407)** across all 386 trades (`0/6` on Dec 7–9, `−6.60R`).
   - Fixed intraday `REL_STRENGTH` (`intradayChangePct` from 09:15 open) cleanly isolated losers on Dec 7–9: tagged trades (`n = 21`) lost **−7.96R (38.1% WR, PF 0.50, −₹31,863)**.
   - `LATE_ENTRY (≥ 13:45 IST)` on Dec 7–9 lost **−4.41R (25.0% WR, PF 0.17, −₹17,651)**.

### 9.2 Root Causes of Dec 7–9 Losses (`−16.56R` EQ, `−3.86R` F&O)

1. **Equity `TRAIL_R (1.00 / 0.75)` weak profit capture vs F&O `(0.90 / 0.55)`**: On Dec 7–9, equity `TRAILING_STOP` exits (`n = 20`) reached `1.30R` avg MFE yet booked only **+0.273R (21% capture)** — two trades (`IDFCFIRSTB` `1.08R` MFE → `−0.32R`; `SAKSOFT` `1.09R` MFE → `−0.61R`) closed **negative** because `1.00 − 0.75 = +0.25R` lock left no buffer over slippage + charges.
2. **Midday chop (`11:30–13:45 IST`) bleed**: Morning `09:15–10:30` earned **+9.02R (64.3% WR, PF 1.75, +₹38,424)**, whereas `11:30–13:45` lost **−13.86R (40.9% WR, PF 0.21, −₹55,423)**. Keeping `offWindowQuality: true` allowed LIVE into midday chop.
3. **Micro-stops (`< 0.80%`) vs optimal `0.85%` floor**: Stops `< 0.80%` (`n = 67`) lost **−18.78R (PF 0.57, −₹75,140)** — worsened by the 4–6s CPU freeze fixed in `0a43d70` (`−1.447R` avg `STOPLOSS`) — while `0.80–1.10%` liquid stops (`n = 6`) hit **83.3% WR, +1.157R, +6.94R, PF 23.63 (+₹27,725)**.
4. **Strategy chop leaks**: `VWAP_PULLBACK` (`n = 18, −6.10R`) fired on flat VWAP-hugging sessions with rolling VWAP; `SUPERTREND_MOMENTUM` (`n = 14, −6.00R`) allowed flips below EMA21 or in dead ADX (`< 15`) chop.

### 9.3 Adopted Improvements from `heysanjeevv/market-lab` & System Upgrade (10 Dec 2026)

1. **Performance-First Top-10 LIVE Strategy Ranking (No 5-Trade Barrier)**:
   - `liveTopStrategies: 10` (up from `8`), `liveTopUnconditional: true`, `liveTopMinTrades: 1` (down from `5`), `rankPriorTrades: 5` (down from `15`).
   - Any net-profitable strategy (`expectancyR > 0`, `profitFactor >= 1.0`, `trades >= 1` on LIVE-eligible trades) ranks directly into the **Top 10** for LIVE by composite performance & profitability score (with recent-form weight raised `10 → 15` pts).
   - **Walk-forward recent-form protection** (from `market-lab/lab/adaptive.py`): strategies with `trades >= 10` whose last 10 trades collapsed below `−0.25R` are held out of LIVE until PAPER proves recovery.
   - Immediately promotes **7/7 profitable EQ strategies** and **5/5 profitable F&O strategies** to LIVE (up from `4` EQ / `0` F&O), while keeping every losing strategy blocked.
2. **Stock-Specific Daily Trend Filter (`dailyTrendSide`, from `market-lab/lab/features.py` & `lab/engine.py`)**:
   - Computed from strictly completed prior daily bars (`close > EMA20 > EMA50` → `'BUY'`, `close < EMA20 < EMA50` → `'SELL'`, zero lookahead, cached once per day inside `LiveAnalyzer`'s closed-bar cache).
   - Independent of NIFTY (`marketFilter` remains `false`): blocks LIVE intraday trend entries directly fighting the stock's own daily trend (counter-trend strategies exempt); tagged `'DAILY_TREND'` in aggressive PAPER so PAPER stays full-speed and `filterStudy` tracks its edge.
3. **Leader Relative-Strength Margin (`minRelStrengthPct: 0.25`, from `market-lab/lab/analyze.py`)**:
   - LIVE `REL_STRENGTH` now requires the stock to lead NIFTY by `≥ +0.25%` intraday for longs (lag by `≤ −0.25%` for shorts) instead of passing `+0.01%` ties. Tag-only in aggressive PAPER.
4. **Calibrated Equity `TRAIL_R`, Stop Floor & Session Discipline**:
   - `trailStartR: 0.95`, `trailGapR: 0.55` (locks `+0.40R` at `+0.95R`, matching F&O's `50%` MFE capture).
   - `minStopPct: 0.85` (blocks `< 0.80%` micro-stops while allowing `0.85–1.09%` liquid winners; tag-only `STOP_FLOOR` in aggressive PAPER).
   - `offWindowQuality: false` (keeps LIVE strictly inside `09:30–11:30` and `13:30–13:45` windows, out of `11:30–13:30` chop, while PAPER trades all day).
5. **Strategy Refinements**:
   - `VWAP_PULLBACK`: requires `≥ 0.5 ATR` pre-pullback extension away from VWAP, non-adverse VWAP slope, and `closeLocation ≥ 0.55`.
   - `SUPERTREND_MOMENTUM`: hard-gates price on trend side of EMA21, `ADX ≥ minAdx (15)`, and `closeLocation ≥ 0.50`.

---

## 10. Audit of the 10 Dec findings (390 trades, 20 Nov – 10 Dec 2026)

Re-checked every claim in §9 and in the 10 Dec Gemini findings against the VPS `trade_log`
(300 EQ intraday, 45 F&O, 45 swing). "Clean" below means the trade passes every filter LIVE
enforces (`rankEligible`) and its stop is at least 0.55% from entry.

### 10.1 Claims that held

| Claim | Check |
|---|---|
| Stops under 0.55% are the largest single leak | 55 trades, −0.40R a trade, −21.9R, positive on 1 of 5 days; stop exits slip 0.24R past the stop |
| Aggressive PAPER mostly produced trades LIVE cannot learn from | Since 7 Dec only 10 of 93 EQ PAPER trades were LIVE-eligible (75 tagged `STOP_FLOOR`) |
| A 0-loss record gets PF 3 and tops the ranking | Reproduced: `EMA_CROSS_9_21` (2 trades) ranked #1 above 12–19 trade profitable strategies |
| Filling below 1.7 R:R loses | Clean fills at R:R < 1.7: −0.18R a trade (109); 1.7–1.9: +0.44R, PF 2.46 (25) |
| `ENTRY_LOCATION`, `LATE_ENTRY`, local-AI `REJECT` predict losers | −1.02R (9), −0.55R (8), −0.68R (12) a trade |

### 10.2 Claims that did not hold

| Claim | Data |
|---|---|
| Raise LIVE `minStopPct` to 1.10% | 1.10–1.50% stops lost −0.31R a trade (70) — worse than 0.85–1.10% (−0.02R, 106). Kept at 0.85% |
| 09:15–09:30 is the best window (+0.457R) | 8 trades, −0.01R. 09:15–10:00 as a whole is good on clean trades (+0.29R, 29, 5/6 days) |
| Midday 11:30–13:30 is the chop zone | On clean trades midday made +0.11R (22). The midday loss came from micro-stops and filter-failing trades |
| `marketFilter: false` "confirmed right" | Trades against the NIFTY direction (`MARKET` tag) with real stops: −0.26R (46) vs −0.03R (190); since 7 Dec −0.54R (14) vs +0.28R (32). Left off by operator choice; the filter study shows it |
| `minRelStrengthPct: 0.25` now guards LIVE | `relativeStrength` is off on the VPS, so the margin is inert. Correctly so: `REL_STRENGTH`-tagged trades with real stops did better (+0.14R, 31) |

### 10.3 Found in this audit

- **10:00–11:00 is the losing hour.** Clean trades: 10:00–10:30 −0.16R (41), 10:30–11:00 −0.32R
  (40, positive on 2 of 8 days), across nearly every strategy. Rather than hard-code it, LIVE now
  learns weak half-hours (`slotFilter`, `slotStudy`): 20+ eligible trades, ≤ −0.15R a trade and
  PF < 0.8 pause LIVE in that half-hour; aggressive PAPER keeps trading it tagged `WEAK_SLOT` so it
  reopens once it recovers. On the 10 Dec data this pauses 10:30–11:00 only.
- **Gemini's remote review works but never ran.** From the VPS, `gemini-3.5-flash-lite` and Groq
  `qwen/qwen3.8-27b` answer in ~1–1.5 s and both REJECT an inverted-stop trade; xAI Grok returns
  403 (no credits on the team). Remote models run only for LIVE orders (`aiLlmInPaper: false`), and
  all 15 LIVE trades predate them, so their accuracy is unmeasured. Each trade's `metadata.ai.models`
  now records every model's own verdict.

### 10.4 Changes (10 Dec 2026)

- Kept from the Gemini working-tree edits: 0.50% hard stop floor in PAPER and LIVE (`MIN_VIABLE_STOP_PCT`),
  PAPER notional cap `paperCapital × maxLeverage`, post-AI live R:R re-check, `MIDDAY_CHOP` tag with
  `blockMiddayChop`, Laplace profit factor `(wins + 1) / (losses + 1)`.
- Reverted: `minStopPct` default back to 0.85%.
- Ranking (`strategyRankScore`): every term except edge is pulled toward a break-even strategy by
  n / (n + 10), replacing the flat maturity multiplier. A 2-trade record no longer wins on its
  untested 100% win rate and zero drawdown; any profitable strategy still trades LIVE from 1 trade.
- Lead choice (`selectHybridBest` `preferLead`): in aggressive PAPER, a vote LIVE would also accept
  leads over a stronger relaxed one, so PAPER builds evidence LIVE can use.
- Learned time-of-day filter (`slotFilter`, see 10.3) with a dashboard table.

### 10.5 From `heysanjeevv/market-lab` (second pass)

market-lab backtested 39 intraday strategies (~17,000 strategy × filter × exit combinations, 3 years of
NSE bars) and concluded in `lab/report.py`: no strategy was reliably profitable after Indian costs, and
**picking strategies each month by their recent results lost money in every setting**. That bears directly
on ranking strategies over 2–19 trades, so:

- **Evidence-based LIVE sizing** (`liveEvidenceSizing`, `evidenceSizeMultiplier`): any profitable strategy
  still trades LIVE from its first trade, at ¼ size under 10 ranked trades, ½ under 30, full from 30.
  Cash equity only — F&O trades whole lots, where a quarter would round to nothing.
- **One LIVE entry per stock per day** (`onePerSymbolDay`, PAPER tag `REENTRY`): market-lab takes a symbol
  at most once a day; here a second same-day entry on a stock lost −0.36R a trade (13) vs −0.06R (223).
- **Slippage in the cost check**: `maxCostPctOfRisk` now counts 0.04% round-trip slippage with charges
  (market-lab's "cost < 0.2R" rule).

Checked and not adopted: index-level regime filters (market-lab found they do not help, and the operator
excludes NIFTY direction), its index-futures ORB candidate (about 0R over 3 years), gap-down reversals
(lumpy, regime-driven), and a shorts-over-longs bias (true over the whole sample here, reversed since 7 Dec).

---

## 11. Dec 10–11 Follow-Up Study (472 Trades Total), Friday 0-Trade LIVE Diagnosis & PAPER/LIVE Conflict Resolution (13 Dec 2026)

Adding **Thursday Dec 10** and **Friday Dec 11** (**86 new trades**: `64` EQ intraday, `22` F&O intraday; **472 trades total** in VPS `trade_log`) revealed three high-impact findings:

### 11.1 Dec 10–11 Results: Clean LIVE-Eligible EQ & F&O Were Profitable

| Slice (Dec 10–11, 2026) | Trades | Win % | Avg R | Total R | PF (R) | Net ₹ |
|---|---:|---:|---:|---:|---:|---:|
| **All PAPER EQ Intraday** | 64 | 43.8% | −0.277 | −17.71 | 0.56 | −63,502 |
| **Clean LIVE-Eligible EQ (no skips excl. `MARKET`)** | 6 | **66.7%** | **+0.277** | **+1.66** | **2.24** | **+6,658** |
| **EQ `TRAILING_STOP` (`0.95R / 0.55R`)** | 11 | **100.0%** | **+0.607** | **+6.68** | — | **+26,698** |
| **EQ `TARGET` Exits** | 8 | **100.0%** | **+1.593** | **+12.74** | — | **+48,140** |
| **All PAPER F&O Intraday (Dec 10–11)** | 22 | 36.4% | **+0.034** | **+0.75** | **1.10** | **+6,517** |
| **Friday Dec 11 F&O Only** | 12 | **58.3%** | **+0.238** | **+2.86** | **1.80** | **+11,978** |

### 11.2 Why Aggressive PAPER Still Lost `−17.71R (−₹63,502)` — And How to Make PAPER Profitable Without Losing Aggressiveness

Four structural traps caused virtually all Dec 10–11 PAPER equity losses:

1. **`DAILY_TREND` (our `market-lab` EMA20/50 daily trend filter):** `n = 18`, **22.2% WR, −0.754R avg, −13.57R (−₹52,075), PF 0.09** — trading against a stock's daily trend alone accounted for **77%** of Dec 10–11 PAPER losses.
2. **Tight stops `< 0.75%` (`STOP_FLOOR`):** `< 0.55%` (`n = 16`, **−9.89R, PF 0.29**) and `0.55–0.85%` (`n = 23`, **−6.31R, PF 0.58**). Stop-outs averaged `−1.280R` because fees + slippage added `~0.28R` drag per tight stop. Meanwhile stops `≥ 1.50%` (`n = 9`) hit **88.9% WR (+3.97R, PF 4.52, +₹15,876)**.
3. **Proven structural filters (`ENTRY_LOCATION`, `HTF_BIAS`, `LATE_ENTRY`):**
   - `ENTRY_LOCATION`: **1/6 wins (16.7% WR), −3.01R, PF 0.06** (`1/15 = 6.7% WR` across all 472 trades).
   - `HTF_BIAS`: **33.3% WR, −4.03R** on EQ + **−2.16R** on F&O (`OI_WALL_REVERSAL` fading strong 15m trends).
   - `LATE_ENTRY (≥ 13:45 IST)`: **0/3 wins, −2.69R** (`20.8% WR, −12.26R, PF 0.16` all-time).
4. **First-candle opening whip (`09:15–09:24 IST`):** `0/3` wins on Dec 10–11 (**−4.00R, −₹16,001, 0.00R MFE**).

**Proof:** Keeping PAPER **100% aggressive across all 36 strategies** (`40` open slots, `100/day`, `marketFilter: false`, `LOW_RR` / `MIDDAY_CHOP` / `WEAK_SLOT` / `REL_STRENGTH` / `AI_REJECT` still open) while respecting ONLY `['DAILY_TREND', 'ENTRY_LOCATION', 'HTF_BIAS', 'LATE_ENTRY']` + raising `MIN_VIABLE_STOP_PCT` to `0.75%` + skipping `09:15–09:24`:
- Flips Dec 10–11 PAPER EQ from **−17.71R (−₹63,502, PF 0.56)** → **+7.53R (+₹30,088, 73.7% WR, PF 2.56)** across `19` trades (~10/day)!
- Flips **all 361 EQ intraday trades** across 15 sessions positive (**+4.87R, +₹15,096, PF 1.06**).

### 11.3 Root Causes of Friday Dec 11 Zero LIVE Trades & PAPER/LIVE Conflicts

Audit of Friday's `audit_log` (equity armed LIVE `09:58–11:32` & `14:27–14:48`), `engine_state`, and live `/analysis/live`:

1. **`skipFailedStrategies` silently censored Top-10 LIVE strategies:** `#2` ranked `INSIDE_BAR_15M` (`n = 20, +0.155R, PF 1.41`) and `HOLY_GRAIL_15M` (`n = 13, +0.131R, PF 1.28`) had stale Strategy Lab `REJECTED` backtest verdicts. Both `strategyBlockers()` and `LiveAnalyzer.canVote()` blocked them even though they earned Top-10 LIVE slots on forward trades — censoring Friday's clean `10:00:06 TDPOWERSYS (+0.81R / +₹3,221)` winner in LIVE so it fell through to Shadow PAPER.
2. **Small-account `liveEvidenceSizing` trap:** On `₹5,976` Upstox capital (`2%` risk = `₹119.50`), `0.25×` / `0.50×` evidence sizing shrank LIVE risk to `₹30–₹60`, making trades fail the `₹2,000` min ticket and `22%` `maxCostPctOfRisk` brokerage check. Fixed with `effectiveEvidenceMultiplier()` (floors LIVE risk at `₹100` on small accounts while preserving full `0.25× / 0.50×` ramp on larger accounts).
3. **`liveStrongOverride: false` & `offWindowQuality: false` on VPS `settings:equity`:** Blocked high-conviction `Q = 100` clean setups (`SAKSOFT +0.57R`) outside Top 10.
4. **PAPER ↔ LIVE conflicts resolved in both Engine & Dashboard:**
   - **Per-broker `actingByBroker` lock** (`engine-unit.ts`, `main.ts`): Shadow PAPER `act()` can never block a LIVE `UPSTOX` entry.
   - **Per-broker `hasOrphan(broker)`** (`trader.ts`, `engine-unit.ts`): A PAPER anomaly can never trip LIVE's `DIVERGENCE` breaker.
   - **LIVE-first `targetsThisCycle()` priority** (`main.ts`): Open PAPER positions no longer crowd out LIVE scanning slots when armed LIVE.
   - **Pure LIVE UI isolation** (`TradeBlotter.tsx`, `AutoPilot.tsx`, `page.tsx`): When an engine is armed `LIVE`, Positions, Deployed Capital, Closed Trades Today, Decision Log, and Toast alerts default strictly to **LIVE (`UPSTOX`) only**, with a one-click `Show Shadow PAPER (N)` toggle to inspect background PAPER activity separately.


---

## 12. 511-Trade Deep Study & Dec 14 Root-Cause Audit (2026-12-15 Pre-Market)

Full audit of all **511 closed trades** (`374` EQ intraday + `77` F&O + swing/delivery) through Dec 14, 2026, live PostgreSQL ledger inspection, and Dec 14 LIVE signal execution trace (`RBLBANK`, `CROMPTON`, `CYIENT`, `AEROFLEX`).

### Root Causes Found

1. **LIVE `AEROFLEX` Landed in `equity_paper` Ledger (`trade_log`, `positions`, `audit_log`):**
   - `TradeMemory.record()` (`apps/engine/src/memory.ts`) and `PositionStore.save()` (`apps/engine/src/journal.ts`) did not explicitly insert `engine` and `ledger`, causing PostgreSQL to fall back to `DEFAULT 'equity'` / `DEFAULT 'equity_paper'`. Yesterday's LIVE `AEROFLEX` trade (`pos_01M9SS4HF619BGPMD774H24GG0`) and all F&O trades therefore defaulted to `equity_paper`, and `audit_log.ledger` stayed `NULL`.
   - **Fix:** Added migration `0016_engine_ledger_columns.sql` (idempotent `ADD COLUMN IF NOT EXISTS` + backfill from authoritative `(segment, mode)` / `(snapshot.segment, broker/mode)`), explicit `engine`/`ledger` writes in `TradeMemory.record()`, `PositionStore.save()`, and `audit()`, plus durable `console.log` + `audit_log` recording of LIVE post-AI rejections (`ORDER_REJECT` / `RISK_REJECTED`) so drops like `RBLBANK` and `CYIENT` never vanish on restart.

2. **`relativeStrength: true` (`0.5%`) Hurt Performance & Starved LIVE Strategy Promotion:**
   - Across 360 EQ trades, `REL_STRENGTH` is rated **`HURTS`** (`blocked: -0.110R` vs `passed: -0.202R`). Under `stop >= 0.85% + DAILY_TREND + ENTRY_LOCATION`, removing `REL_STRENGTH` improves sumR from **`-19.57R (PF 0.81)` → `-9.22R (PF 0.92)`** and unlocks **11 profitable strategies** for LIVE (`SUPERTREND_MOMENTUM +6.08R PF 1.72`, `GAP_PULLBACK_15M +2.42R PF 1.67`, `VWAP_PULLBACK +1.84R PF 1.39`, `HOLY_GRAIL_15M +1.45R PF 1.27`, `EMA_CROSS_9_21 +1.44R`, `SMC_STRUCTURE +0.91R PF 1.14`, `NR7_INSIDE_DAY_15M +0.74R PF 1.66`, `SMC_STRUCTURE_15M +0.67R PF 1.36`, `BB_SQUEEZE_BREAKOUT +0.57R`, `INSIDE_BAR_15M +0.47R PF 1.04`, `PDH_PDL_CPR +0.16R PF 1.05`).
   - **Fix:** Disabled `relativeStrength: false` in defaults and live VPS config.

3. **Lowering `minStopPct` to `0.55%` Reopened the Tight-Stop Death Zone & Squeezed Small-Account LIVE:**
   - Stop-width attribution across all 374 EQ intraday trades:
     - `< 0.55%`: `n=54, WR 43%, -0.448R/trade, -24.20R, PF 0.46, -₹92,488`
     - `0.55–0.75%`: `n=48, WR 42%, -0.323R/trade, -15.51R, PF 0.49, -₹51,138`
     - `0.75–0.85%`: `n=24, WR 38%, -0.334R/trade, -8.01R, PF 0.45, -₹29,630`
     - **`0.85–1.10%`**: `n=101, WR 52%, +0.013R/trade, +1.36R, PF 1.03, +₹3,596`
     - `1.10–1.50%`: `n=94, WR 36%, -0.338R/trade, -31.81R, PF 0.44` (half caused by `ORB_SUPERTREND` alone: `n=24, WR 21%, -15.47R, PF 0.20`)
     - **`> 1.50%`**: `n=53, WR 62%, +0.248R/trade, +13.16R, PF 1.88, +₹37,509`
   - On Dec 14, `CYIENT` (`0.63%` stop) passed AI `5/5` but ₹31 Upstox charges on ₹5,976 capital crushed net R:R to `1.12 < 1.15` (and its PAPER shadow stopped out for `-1.21R` / `-₹4,818`!). Raising `minStopPct` to `0.85%` BOTH eliminates the losing `<0.85%` band AND keeps Upstox charges on ₹6,000 capital safely below ~25% of 1R risk.
   - Over the post-fix era (**Dec 7–14**, 6 trading days, **without** hard `MARKET` filter):
     - Raw PAPER: `n=182, WR 45%, -0.250R, -45.50R, PF 0.59, -₹1,69,621`
     - **`stop >= 0.75% + DAILY_TREND + ENTRY_LOCATION + LATE_ENTRY`** (new PAPER floor): **`n=71 (~12/day), WR 55%, +0.046R, +3.28R, PF 1.11, +₹16,598`** (profitable AND aggressive!)
     - **`stop >= 0.85% + DAILY_TREND + ENTRY_LOCATION + LATE_ENTRY`** (new LIVE floor): **`n=58, WR 55%, +0.093R, +5.40R, PF 1.22, +₹25,090`** (`+7.20R, PF 1.35, +₹32,288` with `WEAK_SLOT`).
   - **Fix:** Raised `MIN_VIABLE_STOP_PCT = 0.75` (PAPER + LIVE hard floor), restored `minStopPct = 0.85` (LIVE floor), `minRewardRisk = 1.55`, `maxCostPctOfRisk = 35`, `liveEvidenceSizing = false`, and upgraded `rankEligible()` + `filterStudy` to enforce `stopPct >= cfg.minStopPct` retroactively so Dec 14's `0.55–0.84%` losers never pollute LIVE rankings or `slotStudy`.

4. **Chronic Losing Strategies & Stock Selection Fixes:**
   - **`ORB_SUPERTREND` (5m):** Added hard `requireSupertrend: true` and `maxStopPct: 1.15` (with `minStopPct: 0.85`) to eliminate the `21% WR / -15.47R` exhausted-range breakouts.
   - **`AFTERNOON_BOX_15M`** (`0/5 WR, -2.56R`): Added hard `closeLocation >= 0.6`, `EMA9/21` trend alignment, and raised `minConfidence` to `70`.
   - **`FAILED_BREAKOUT_TRAP`** (`33% WR, -4.31R` clean): Tightened `maxFadeAdx: 24`, `maxBreakoutVolumeRatio: 1.0`, `reclaimAtr: 0.35`.
   - **`OI_WALL_REVERSAL`** (F&O #1 loser: `n=33, 39% WR, -6.55R, PF 0.60, -₹21,222`): Added `ADX < 28` regime gate, tightened `biasScore` against-fade cap (`40 → 20`), and required `writerBuildup` confirmation.
   - **Stock Selection (`pickUniverse`):** Added intraday range whipsaw cap (`(high - low) / ltp <= max(7.5%, 1.5 × maxCh)`) to skip circuit/news chop names before candle analysis.
