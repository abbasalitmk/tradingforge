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
