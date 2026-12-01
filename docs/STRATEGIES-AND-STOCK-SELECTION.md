# TradeForger — Strategies, Stock Selection and Trading Rules

The current reference for how the engine picks stocks, finds setups, decides
to enter, sizes, exits and protects capital. Numbers are the code's, and the
"production" values are what the server runs (AutoPilot settings, 26 Nov 2026).
Research history and backtest tables live in [05-TRADING-SYSTEM.md](05-TRADING-SYSTEM.md).

> **Status, 30 Nov 2026.** The server runs in **PAPER** with **AutoPilot on**
> (it stays on across restarts). LIVE is armed only from the dashboard.
> **PAPER trades every strategy in the chosen strategy mode, failed ones included, aggressively**
> (market-context filters skipped, §5). **LIVE trades the approved strategies
> (today `PDH_PDL_CPR`) plus the top 5 of the paper ranking, with no minimum
> trades or average** (the owner's choice, 30 Nov). The ranking is profit per trade
> after charges, blended with the 12-month study until the paper record is deep
> enough to stand alone (§5). **Over 20 months of data no intraday rule set is profitable
> after charges** (§11); paper trading is collecting forward results.

---

## 1. The pipeline

```
every 5 min  STOCK SELECTION   today's liquid movers from the whole NSE market + default list
every 2 s    ANALYSIS          every strategy evaluates every watched stock on CLOSED bars
             RANKING           the strongest tradeable vote leads; ensemble quality 0–100
             ENTRY RULES       ~30 checks; any one failing blocks the trade (dashboard shows which)
             AI REVIEW         can block or halve the size, never adds a trade
             SIZING & ORDER    risk-based quantity, charges check, margin check, GTT bracket
every 1 s    EXITS             stop/target at the broker, optional exits, 15:05 square-off
always       CIRCUIT BREAKERS  daily loss, losing streak, stale feed... stop new entries
```

At most **one entry per 2-second cycle**: the highest-quality setup that passes every rule.

---

## 2. Stock selection

### 2.1 Where the watchlist comes from
| Source | What |
|---|---|
| Default universe | 11 liquid large caps: RELIANCE, TCS, INFY, HDFCBANK, ICICIBANK, SBIN, BHARTIARTL, LT, ITC, KOTAKBANK, TATAMOTORS |
| Manual watchlist | Up to 40 stocks you add from the dashboard |
| **Auto-pick "today's movers"** | Re-picked every **5 minutes, 09:20–14:45 IST**, from **every NSE EQ-series company share** (~2,400); the top **200** are watched (since 30 Nov; up to 300). The engine analyses them in turns, 60 per 2-second cycle, so each stock is re-checked every ~7 s and the 1-CPU server keeps up; each new pick costs 3 history requests of Upstox's 2,000 per 30 minutes |

The auto-pick is **not limited to the Nifty 50**. On real data its picks were
about 25–33% Nifty 50, 28–31% Midcap 150, 19–22% Smallcap 250 and the rest
other NSE stocks.

### 2.2 Auto-pick rules (in order)
1. **Company shares only** — ISIN starts with `INE`; ETFs and fund units (`INF…`) are excluded. EQ series only (no BE/T2T).
2. **One quote pass** over all of them, 500 instruments per request (no candles needed).
3. **Filters** — a stock must pass all of these:

| Filter | Production value |
|---|---|
| Price band | **₹50 – ₹3,000**, and never above what one trade can buy (₹10,000 per-trade cap) |
| Day turnover | **≥ ₹25 crore**; before 12:15 IST the floor is scaled with time since the open (20% at the open → 100% by 12:15), so morning mid/small-cap movers qualify |
| Day move | **0.4% to 5.0%** from the previous close (a smaller move isn't moving; a bigger one is usually exhausted) |
| Holding the move | Buys: up on the day, at/above today's open, in the upper half of the day's range. Shorts: the mirror. |
| Direction | **Buy only** (production) — or short only / both |
| **Bid-ask spread** | **≤ 0.15%** of price (judged when both sides are quoted) |
| **Price band (circuit)** | 2% / 5% circuit-band stocks excluded (NSE puts surveillance-listed, illiquid and T2T stocks on these) |
| **Near the circuit** | Excluded within 1.5% of the circuit the move is heading for (it can freeze with no exit) |

4. **Ranking:** `log10(turnover) × move score × (0.5 + range strength)`. The move
   score peaks at 0.5–3.5% and is cut steeply above 3.5%, so a liquid stock
   early in its move beats an over-extended spike.
5. **Top 30** are kept. A current pick that still ranks in the top 60 keeps its
   place, so the list doesn't churn (every change resets a setup's clock).
6. New picks immediately load candles (prior sessions, today, 1 year daily),
   get a REST quote and subscribe to the live WebSocket feed. Any stock without
   a tick for 3 s is polled by REST.

If the instrument master fails to download at boot, the engine retries every
5 minutes instead of trading only the 11 default stocks all day.

---

## 3. The strategies

24 strategies: 19 intraday, 5 swing. Each one scores its own checks into a
**confidence 0–100** and only votes above its minimum. All intraday strategies
read **closed bars only** — a signal can never come from a candle still forming.

**Trend** strategies join a move; **fade** (counter-trend) strategies bet
against an overstretched one and are exempt from the trend and NIFTY filters
(they are blocked only by a 15-minute trend running against them).

**Status** combines two things — the production registry and the AutoPilot strategy list:
- **Enabled** — on AutoPilot's strategy list; may lead entries.
- **Stopped** — taken off AutoPilot's strategy list; AutoPilot then does not run it at all (no entries, no votes). None is stopped today: all strategies were re-enabled on 27 Nov 2026 at the owner's request. Choose under AutoPilot → strategies.
- **LIVE** — has a human-APPROVED version; may lead LIVE trades.
- **Paper** — not validated or not approved; trades in PAPER only.
- **Failed** — its parameters failed validation (walk-forward, out-of-sample, cost stress); blocked in every mode while "Skip failed strategies" is on.

Results quoted are per trade after charges, 20 months (Mar 2025 – Nov 2026), 40 NSE stocks, production rules. The full list with reasons is in §3.4.

### 3.1 Intraday, 5-minute bars
| Strategy | Type | Entry | Stop | Status |
|---|---|---|---|---|
| `ORB_SUPERTREND` | trend | Close beyond the 09:15–09:30 opening range, confirmed by Supertrend, EMA9/21, ADX, RVOL ≥ 1.5×, VWAP side, RSI room | 1.5 ATR | ✅ **Enabled** · Paper (−0.476R, 85 trades) |
| `VWAP_PULLBACK` | trend | Trend day pulls back to session VWAP and resumes with a rejection bar | 0.5–2.5 ATR | **Failed** |
| `SUPERTREND_MOMENTUM` | trend | Fresh Supertrend flip with EMA21 slope, RVOL expansion, rising ADX | ≥ 0.5 ATR, ≤ 1.5 ATR | **Failed** |
| `BB_SQUEEZE_BREAKOUT` | trend | Bollinger bandwidth at a lookback low, then a close outside the band on volume | ≥ 0.5 ATR, ≤ 1.5 ATR | **Failed** |
| `GMMA_TREND` | trend | Guppy short (3–15) and long (30–60) EMA ribbons separate cleanly; long ribbon sloping; 15-min trend agrees | 0.75–2.5 ATR | ✅ **Enabled** · Paper (−0.267R, 449 trades) |
| `SMC_STRUCTURE` | trend | First close beyond the last confirmed swing (break of structure / change of character), weighted by a fair-value gap | beyond the opposite swing | ✅ **Enabled** · Paper (−0.277R, 128 trades) |
| `TECHNICAL_COMPOSITE` | trend | EMA12/26 trend and OBV first align, weighted by ADX, RSI, Bollinger room, VWAP | ≥ 1 ATR | **Failed** |
| `GAP_AND_GO` | trend | 1–4.5% opening gap on 1.6× opening volume (same-time baseline); close beyond the first 15-min candle | 0.5–3 ATR | ✅ **Enabled** · Paper (+0.003R, 75 trades) |
| `EMA_CROSS_9_21` | trend | EMA9/21 cross with the 15-min EMA20/50 trend agreeing and ADX > 22 | beyond the recent swing, 0.5–2.5 ATR | ✅ **Enabled** · Paper (−0.424R, 77 trades) |
| `PDH_PDL_CPR` | trend | Narrow central-pivot-range day, first close beyond the previous day's high/low on 1.3× volume | 1–3 ATR | ✅ **Enabled** · **LIVE** (−0.005R, 22 trades; approved v2 uses a 0.9% CPR width, the code default is 0.3%) |
| `BB_RSI_REVERSION` | fade | ADX < 18; pierce of the 2-SD band with RSI < 25 / > 75 that closes back inside; target session VWAP | 0.5–2.5 ATR | ✅ **Enabled** · Paper (1 trade in 20 months, −1.25R) |
| `FAILED_BREAKOUT_TRAP` | fade | Thin-volume (< 1.2×) break of the opening range or previous day high/low that closes back inside within 2 bars | beyond the failed extreme | ✅ **Enabled** · Paper (−0.247R, 211 trades) |
| `OI_WALL_REVERSAL` | fade | Bounce off the peak put-OI strike (or rejection at peak call-OI) while writers add OI | beyond the wall | ✅ **Enabled** · Paper (needs the F&O desk, which is off — never trades) |

### 3.2 Intraday, 15-minute bars (wider stops, lower charge drag)
| Strategy | Type | Entry | Stop | Status |
|---|---|---|---|---|
| `ORB_SUPERTREND_15M` | trend | 30-min opening range, first 15-min breakout bar only; Supertrend, EMA9/21, ADX ≥ 25, RVOL ≥ 1.5×, VWAP, RSI room, 0.75% volatility floor | 2 ATR | **Failed** |
| `PDH_PDL_CPR_15M` | trend | Narrow CPR (≤ 0.3%) breakout beyond PDH/PDL on 1.5× volume | 0.75–2.5 ATR | ✅ **Enabled** · Paper (−0.089R, 260 trades) |
| `EMA_CROSS_9_21_15M` | trend | 15-min EMA9/21 cross with EMA20/50 trend, ADX > 22, RVOL ≥ 1.2× | 0.75–2.5 ATR | ✅ **Enabled** · Paper (−0.209R, 113 trades; failed Strategy Lab validation) |
| `SMC_STRUCTURE_15M` | trend | 15-min break of structure + fair-value gap on ≥ 1.2× volume | ≥ 0.75 ATR | ✅ **Enabled** · Paper (−0.225R, 326 trades; failed Strategy Lab validation) |
| `HOLY_GRAIL_15M` | trend | Linda Raschke: ADX ≥ 30 trend, pullback to the 20-EMA, enter when a bar breaks the pullback bar | beyond the pullback swing, 0.75–2.5 ATR | **Failed** (20 months: −0.258R, 606 trades) |
| `INSIDE_BAR_15M` | trend | Inside bar near PDH, PDL or VWAP, then a close beyond the mother bar on 1.2× volume | mother bar's other end, 0.75–2.5 ATR | **Failed** (20 months: −0.127R, 278 trades) |

### 3.3 Swing, daily bars (swing segment is **off** in production)
| Strategy | Entry | Status |
|---|---|---|
| `EMA_TREND_SWING` | Daily EMA20/50 trend with MACD and an RSI pullback | LIVE |
| `RSI_MEAN_REVERSION` | Short-period RSI deeply oversold above the long-term trend | LIVE |
| `DONCHIAN_BREAKOUT` | First close beyond the N-day high on volume, ADX filter | LIVE |
| `ICHIMOKU_CLOUD` | Tenkan/Kijun cross confirmed by the cloud and Chikou span | LIVE |
| `CANDLESTICK_PATTERNS` | 15 classic patterns, only at a pullback inside the EMA50 trend | LIVE |

A swing SELL is never automated — on a delivery product it would sell shares out of your demat account.

### 3.4 Enabled, stopped and failed strategies — and why

**Best 20-month records (3)** — these were the only ones enabled from 26–27 Nov:
| Strategy | 20 months | Why it is kept |
|---|---|---|
| `GAP_AND_GO` | +0.003R, 75 trades | the only strategy at break-even or better; trades the opening gap with volume |
| `PDH_PDL_CPR` | −0.005R, 22 trades | about break-even; the one strategy approved for LIVE |
| `PDH_PDL_CPR_15M` | −0.089R, 260 trades | the smallest loss of the rest, and enough signals to keep trades coming |

**Re-enabled on 27 Nov (9)** — trade in PAPER again, although they lost money over 20 months:
| Strategy | 20 months | Why it loses |
|---|---|---|
| `ORB_SUPERTREND` (5m) | −0.476R, 85 trades | the biggest loser: needs Supertrend, EMA and ADX to agree *after* the breakout, so it enters late, near the top of the move |
| `EMA_CROSS_9_21` (5m) | −0.424R, 77 trades | moving-average crosses on 5-minute bars lag; they fire after the move and whipsaw in chop |
| `SMC_STRUCTURE` (5m) | −0.277R, 128 trades | buys the break-of-structure close, the most stretched point, and gets caught in the normal pullback |
| `GMMA_TREND` | −0.267R, 449 trades | lagging EMA-ribbon signal that fires often; the most trades of all, the largest total loss (≈ −120R) |
| `FAILED_BREAKOUT_TRAP` (fade) | −0.247R, 211 trades | fading failed breakouts lost money; under buy-only it also rarely gets a stock to fade |
| `SMC_STRUCTURE_15M` | −0.225R, 326 trades | same late-entry problem on 15-minute bars; failed Strategy Lab validation (out-of-sample −0.123R) |
| `EMA_CROSS_9_21_15M` | −0.209R, 113 trades | same lag on 15-minute bars; failed Strategy Lab validation (out-of-sample −0.270R) |
| `BB_RSI_REVERSION` (fade) | 1 trade, −1.25R | its conditions (ADX < 18, RSI < 25 on a stock the buy-only scanner picked for rising) almost never occur |
| `OI_WALL_REVERSAL` (fade) | no trades | needs the F&O option chain; the F&O desk is off |

At about ₹100 of risk per trade, these cost roughly ₹20–48 a trade on average,
and they compete with the three best strategies for the 5 daily entries. To trade
only the best three again, set AutoPilot → strategies to `GAP_AND_GO`,
`PDH_PDL_CPR`, `PDH_PDL_CPR_15M`.

**Failed (7)** — failed validation. Since 27 Nov they trade in PAPER again (Skip failed strategies off) so the paper ranking can judge them; they reach LIVE only through it:
| Strategy | Result | Why it failed |
|---|---|---|
| `VWAP_PULLBACK` | out-of-sample −0.62R | failed Strategy Lab validation (walk-forward, out-of-sample, cost stress) |
| `SUPERTREND_MOMENTUM` | out-of-sample −0.49R | failed Strategy Lab validation |
| `BB_SQUEEZE_BREAKOUT` | out-of-sample −0.42R | failed Strategy Lab validation |
| `TECHNICAL_COMPOSITE` | out-of-sample −0.32R | failed Strategy Lab validation |
| `ORB_SUPERTREND_15M` | out-of-sample +0.48R | positive out-of-sample but failed other gates (walk-forward / stability / cost stress) |
| `HOLY_GRAIL_15M` | −0.258R, 606 trades | 20-month backtest (migration 0012) — a 3-month test had looked fine |
| `INSIDE_BAR_15M` | −0.127R, 278 trades | 20-month backtest (migration 0012) — a 3-month test had shown +0.19R |

Why most intraday strategies lose: over half of the stop-outs never moved more
than +0.25R in profit (the breakout or cross simply fades), and charges take
about 18% of the risk on a ₹10,000 trade with a 1% stop (₹17.6 of ₹100). Stops are not the problem — only
1–2% of stopped trades reached their target later that day.

### 3.5 Targets
Strategies propose a target (mostly 2R). For **trend** strategies the engine
restates it at **1.8× the risk** (production `targetR`), then caps it at
**today's open ± 1.25 × the 14-day daily ATR**. A setup whose cap is already
behind the price, with less than **0.4 daily ATR** of room left, or whose capped
target falls under the minimum R:R (1.5), is skipped.
Fade strategies keep their own level targets (VWAP, the far OI wall).

**Target methods compared (30 Nov 2026).** 12 months of 5-minute bars
(Dec 2025 – Nov 2026), the 30-stock research universe, every intraday strategy,
production filters and staged trail. With the entries held the same (no R:R or
room filter), the target method barely matters — the entries carry no edge:

| Target | Target hit | Win rate | Per trade |
|---|---|---|---|
| fixed 1.0R | 33% | 45% | −0.130R |
| fixed 1.5R | 19% | 42% | −0.133R |
| fixed 1.8R | 14% | 41% | −0.123R |
| fixed 2.5R | 6% | 41% | −0.120R |
| 1.8R, cap 0.75 daily ATR | 37% | 48% | −0.113R |
| 1.8R, cap 1.25 daily ATR | 19% | 42% | −0.124R |
| 1.8R in front of the first chart level (`structureTarget`) | 23% | 45% | −0.126R |

With the production R:R ≥ 1.5 and room filters on, cap 1.25 averaged −0.080R
(1,263 trades) and cap 0.75 −0.135R (464), worse in both halves of the year;
adding chart-level targets to cap 1.25 gave −0.070R but was worse than plain
1.25 in the second half. A target that looks more realistic hits more often
without making more money: improving results needs better entries.

A 31-trade live sample on 30 Nov had suggested the 0.75 cap (+0.27R on 8
trades); the 12-month test did not confirm it, and the cap went back to 1.25
the same day.

**Time-aware "realistic" targets — tested, not adopted (30 Nov 2026).** How far
a stock still moves before 15:05 shrinks steadily through the day: from the
open, half of days give another ~0.30 daily ATR; by 12:15 ~0.16; by 14:15 ~0.08
(`remainingMoveAtr`, `packages/strategy/src/remainingMove.ts`; the table is
the same within 0.01–0.03 ATR built from either half of the year). Pulling each
target in to that move and skipping setups below the minimum R:R raised the
target hit rate (16% → 24–29%) but lost more per trade, out of sample (table
from one half of the year, tested on the other):

| Target | Jan–May | Jun–Nov | Overall |
|---|---|---|---|
| 1.8R, cap 1.25 (production) | −0.052R | −0.116R | −0.080R |
| reached on 30% of days | −0.043R | −0.215R | −0.099R |
| reached on 40% of days | −0.084R | −0.306R | −0.150R |
| 40%, min R:R 1.0 | −0.106R | −0.230R | −0.150R |
| 50%, min R:R 1.0 | −0.140R | −0.213R | −0.165R |

It stays a backtester option (`realisticTarget`), off in live trading.

---

## 4. Ranking: the ensemble quality score

For each stock, the strongest vote that is **allowed to trade** leads — a vote
a rule would block (wrong direction, unapproved in LIVE, against the trend,
stop under the minimum) cannot hide a tradeable one. Then:

```
quality = lead confidence
        + 8 per agreeing strategy (max +24)
        − 20 × (opposing confidence ÷ lead confidence), per opposing strategy
        + 5 per unit of reward:risk above 2 (max ±10)
```
- Strategies that **failed validation do not vote** — neither as agreement nor as conflict. (They used to add +8 to other strategies' quality.)
- Capped at **40** if an opposing vote is within 10 points of the lead (a coin flip).
- Capped at **30** if the stop is closer than 0.2% of price.
- Every setup is re-priced at the live LTP; one already past its stop or target is invalid.

---

## 5. Entry rules — every one must pass

All checked in `decide()` (`apps/engine/src/live.ts`). The dashboard lists
every rule blocking each setup. Production values:

### Timing
| Rule | Value |
|---|---|
| Entry windows | **09:30–11:30** and **13:30–14:45** IST. Between them (09:20–09:29 and 11:30–13:29) LIVE takes **only high-quality setups**: quality ≥ **90**, at least **1** other strategy agreeing, none disagreeing (since 30 Nov; AutoPilot → "LIVE off-window", switch off to block the gaps again). Before 09:20 and after 14:45 nothing is entered |
| Setup must hold unchanged | **2 s** (bars are closed already; a longer hold only delays the order) |
| Setup freshness | entered only within **10 min** of first signalling |
| Re-entry cooldown | **5 min** after a position in the same stock closes |

### Direction, trend and market
| Rule | Value |
|---|---|
| Direction | **Buy only** |
| 15-min trend | price on the trade's side of 15-min VWAP, and the 15-min trend (EMA20/50 + ADX ≥ 20) not against it |
| **With the NIFTY** | **off in production since 1 Dec 2026** (owner's choice: a stock beating the market should not be blocked by the index). Relative strength and the stock's own 15-min trend still apply, so longs are only in stocks ahead of the NIFTY today. When on: longs only while the NIFTY's 15-min EMA20 > EMA50 and it trades above today's open; shorts on the mirror. Over 20 months the open condition did better in 3 of 4 periods (−0.196R vs −0.226R a trade). A softer setting lets strong stocks through instead: *Strong stock, flat NIFTY* / *NIFTY against* (% ahead of the index; 0 = off) |
| Relative strength | buy only stocks up more than the NIFTY today (short only weaker ones) |
| No chasing (VWAP) | trend entries ≤ **5 ATR** from session VWAP |
| No chasing (entry) | live price ≤ **0.5 ATR** past the signal bar's close, ≤ 0.75 ATR past the breakout trigger |

### Trade quality
| Rule | Value |
|---|---|
| Quality | **≥ 70** |
| Reward:risk at strategy levels | **≥ 1.5** |
| Reward:risk after all charges | **≥ 1.25** (checked at the real quantity) |
| Minimum intraday stop | **0.65%** of price (charges are a near-fixed share of the money traded) |
| Charges vs risk | round-trip charges ≤ **20%** of the actual 1R risk at the real quantity — at ₹10,000 per trade (₹17.6 of charges) that rejects stops tighter than about 0.88% |
| Stop-hunt guard | a stop sitting on a stop cluster (PDH/PDL, opening range, equal highs/lows, round number) is moved just beyond the sweep zone, if that is a small move |

### Strategy gating
| Rule | Value |
|---|---|
| **Enabled strategies** | **all** (AutoPilot's list is empty = every strategy), re-enabled 27 Nov 2026 at the owner's request. The 7 failed ones stay blocked by "Skip failed strategies". The best three 20-month records are `GAP_AND_GO`, `PDH_PDL_CPR`, `PDH_PDL_CPR_15M`; the rest lost 0.2–0.5R a trade (§3.4) |
| **LIVE** | the lead must have a human-**APPROVED** version **or be in the top 5 of the paper ranking** — strategies ranked by profitability (average net R, then profit factor, then total R) over their own last 50 paper trades after charges. **No minimum trades or average** (LIVE top N: no conditions, 30 Nov); with it off, each needs 30+ paper trades averaging ≥ +0.10R. The average is **blended with the 12-month study** (`STUDY_PRIOR` in `live.ts`) as if the study were 30 extra trades: on 30 Nov the top 5 had 1–3 paper trades each, and all five were among the year's worst (−0.13 to −0.29R), while the year's best (`PDH_PDL_CPR_15M`, +0.21R over 63 trades) sat near the bottom after two losses. Paper takes over as it builds up (equal weight at 30 trades). Setting: Ranking: 12-month study weight (0 = paper only). **Intraday and swing rank separately** (1 Dec): each has its own top 5, and a strategy that trades both styles can be in both. **Strong setups skip the ranking** (1 Dec, owner's choice): quality ≥ 95, at least 1 other strategy agreeing and none disagreeing trades LIVE even outside the top 5; every other LIVE rule still applies (settings: LIVE strong setups, min quality, strategies agreeing). Re-ranked every minute; a strategy that drops out of the top or below the bar stops trading LIVE. Settings: AutoPilot → LIVE from paper ranking, top N, min trades, min average. The ranking is on the AutoPilot page |
| Failed validation | **traded in PAPER** (Skip failed strategies: off), so every strategy builds a paper record; in LIVE a failed strategy needs a paper-ranking place like any other |
| Losing strategy | paused after **20+** of its own trades in this mode with negative expectancy (Pause losing strategies: on) |

### Portfolio limits
PAPER builds the strategy ranking, so it trades far more freely than LIVE.

| Rule | LIVE | PAPER |
|---|---|---|
| Entries per day | **5** (morning **5**, afternoon **3**) | **100**, no session caps |
| Open positions | **5** total, **2** per strategy, **3** per direction | **20** (also the per-strategy, per-side and per-sector cap) |
| Per sector | **2** open positions per NSE industry | 20 |
| Losing-strategy pause | after 20+ of its own live trades at negative expectancy | off — every strategy keeps trading to reach the ranking's 30-trade sample |
| Per stock | one position at a time | one position at a time |
| Market-context filters | NIFTY direction, relative strength, 15-min trend, VWAP stretch, price range | **skipped** (Aggressive PAPER, on by default); each trade is tagged with the ones it failed |

**Learning from paper trades.** Two things are re-learned every minute from the
closed PAPER trades (operator exits excluded):

- **LIVE target.** For each strategy with 20+ intraday paper trades, the target
  (in R, between the minimum R:R and `targetR`) that would have banked the most:
  a trade whose peak reached it books it less charges, the rest keep their real
  result. Strategies with fewer use the pooled figure from all paper trades (30+).
  PAPER keeps `targetR`, so its trades keep showing how far moves really run.
  Why: of 32 intraday trades to 30 Nov, none planned at 2.2R or more reached its
  target (median peak +0.59R), while 8 went +0.5R or more in profit and closed at
  or below zero.
- **Filter study.** For each market-context filter, the paper trades it would
  have blocked against the rest. After 20 trades on each side the AutoPilot page
  says whether the filter HELPS (keep it in LIVE) or HURTS (it only costs trades).

---

## 6. AI review

Runs only on a setup that already passed every rule.
- **Three built-in checks:** geometry and timing, candle/breakout pattern (including RSI exhaustion > 75 / < 25), and an estimated win-rate score.
- **Language models:** Google Gemini and Groq (qwen), 1.5–4 s each; a model that fails or times out does not vote.
- **Verdict:** any REJECT, ≥ 2 CAUTION votes, or CAUTION with exhaustion / thin volume **blocks**; a single CAUTION or no CONFIRM **halves the size**; otherwise full size.
- AI never picks stocks and never adds a trade.

---

## 7. Sizing and order placement

| Step | Production |
|---|---|
| Capital | ₹50,000 risk capital (in LIVE: the smaller of that ceiling and the real Upstox balance, refreshed every minute) |
| Size | **risk-based: 1.5% of capital at the stop** → `quantity = ₹750 ÷ |entry − stop|` (risk % hard-capped at 2%) |
| In practice | the **₹10,000 per-trade cap binds on almost every intraday trade**, so the real risk is about ₹65–150 (1R ≈ ₹100 at a 1% stop). Raising the cap was tested and did worse (see 05-TRADING-SYSTEM §12) |
| Caps (smallest wins) | ₹10,000 per trade · intraday exposure ≤ **3×** capital · deployed-capital ceiling · 1% of the stock's daily volume · ₹2,000 minimum ticket |
| AI multiplier | 1× or 0.5× |
| Charges check | Upstox's real schedule at the real quantity — brokerage 0.06% per order capped at ₹20, STT 0.025% on the sell, exchange 0.00307%, SEBI fee, stamp duty 0.003% on the buy, GST 18% (checked against Upstox's brokerage API: ₹17.6 round trip on ₹10,000); net R:R must clear 1.25 |
| Margin check (LIVE) | Upstox quotes the exact margin; the order shrinks to fit free funds (5% kept back) or is skipped |
| Order | one Upstox **GTT bracket** (entry + target + stop in one order, stop held at the broker), market price protection on every leg |
| Rate limit | 8 orders/s, under SEBI's 10/s retail-algo threshold |

---

## 8. Exits and trade management

| Exit | When | Production |
|---|---|---|
| Target / stop-loss | at the broker, via the GTT bracket | always |
| Staged profit trail | at **+1.0R** the stop locks **+0.4R** (or charges + 0.1R); at **+1.4R** it locks **+0.75R** and trails **0.85 ATR** behind the best tick | **on**. 12 months, 1,222 trades in the entry windows: −0.086R with this trail, −0.081R with the older 1.2R/1.6R/1.25-ATR one, −0.084R with none — the trail does not change the result; breakeven at 0.8R is worse (−0.093R, both halves). The best price and trailed stop are saved every 5 s, so a restart keeps them (before 30 Nov a restart reset them: PINELABS reached +1.08R, two deploys wiped it, and it stopped out at −1R) |
| Retest entry | rest the entry 0.25 ATR back toward the breakout, cancelled after 3 bars unfilled | **off** (20 months: no better than buying the close, −0.226R both) |
| No-follow-through exit | close a flat/losing trade that hasn't gone +0.25R within 4 strategy bars | **off** (cut stop-outs 32% → 18% with expectancy unchanged) |
| Exchange trailing GTT | trails at the initial risk distance from entry | off |
| Pending entries cancelled | **15:00** | always |
| Intraday square-off | **15:05**, on a 1-second timer independent of the price feed | always |
| Per-trade backstop | a loss running 15% past the planned risk (a stop that failed or gapped) | always |
| Kill switch | dashboard: flattens everything | manual |

---

## 9. Circuit breakers — block new entries (exits still allowed)

These are LIVE's. In PAPER the losing-streak and daily-loss breakers do not stop
the day (paper money; the records are what matter), the position cap is 20 and
the order caps scale with the 100 daily entries. Feed, mismatch, maintenance and
entry-window breakers apply to both.

| Breaker | Trips at |
|---|---|
| Open positions (LIVE) | the dashboard's **LIVE: max open positions** (5); before 1 Dec a hidden cap of 3 tripped first |
| Daily loss | **2%** of capital (₹1,000 on ₹50,000), realised + open |
| Losing streak | **3** losses in a row |
| Orders | 40 per day, 6 per minute |
| Rejections | 3 in 5 minutes |
| Price feed stale | no tick for 10 s during market hours |
| Margin used | ≥ 80% of capital |
| Engine/broker mismatch | an orphaned position (also blocks discretionary exits; the 15:05 square-off still runs) |
| Outside entry windows | see §5 |
| Upstox maintenance | 00:00–05:30 IST (blocks exits too) |

---

## 10. Modes, restarts and deployment

- **PAPER vs LIVE is chosen on the dashboard.** Arming LIVE needs the confirmation phrase, a valid Upstox login and a passing preflight; it lasts until the session ends. Open paper positions stay on paper.
- **After any restart the engine comes back in PAPER** (LIVE must be re-armed by hand — deliberate). AutoPilot comes back **on** (`TF_AUTO_ENABLED=true`).
- **Deploys are refused during market hours** (Mon–Fri 09:00–15:35 IST) unless `FORCE_DEPLOY=1`: on 26 Nov, five mid-session deploys left the engine re-arming instead of trading.
- Trades are filed as LIVE or PAPER by the broker that held them, not by the dashboard mode at exit.

---

## 11. How good is it? (honest summary)

- On **20 months** of real 5-minute data (Mar 2025 – Nov 2026, 40 large/mid/small caps), the strategies allowed in paper lose about **0.2R per trade** after charges (2,631 trades, −0.226R; −0.196R with the NIFTY open rule). Every variation tested — stops, targets, trails, retest entries, VWAP limits, trade size — moves that by a few hundredths of an R; none makes it positive. A 3-month test (Aug–Nov 2026) looked far better and did not hold up.
- Per strategy, only `GAP_AND_GO` (+0.003R, 75 trades) and `PDH_PDL_CPR` (−0.005R, 22 trades; +0.21R over 14 trades at a 0.35% CPR width) are near break-even. All others lose 0.09–0.48R a trade.
- The audit of stop-outs: **52–56% never went above +0.25R** — the losses come from entries without follow-through, not from stops that are too tight (only 1–2% hit the target after being stopped).
- **30 Nov paper day** (15 intraday trades, +4.28R, ₹17,104 on ₹2 lakh paper capital, 9 wins): the best day so far, not evidence of an edge — the 12 months above average −0.086R, and a day of 15 trades has a ±0.3R/trade error. What it showed: entries from 14:00 went 1 for 4 (12 months: 14:15–14:45 entries −0.13R, 32% wins, 81% end at the 15:05 square-off with +0.41R average best — no runway, but only 65 trades, so not cut yet); `ORB_SUPERTREND` won 3 of 3 although it is −0.21R over the year; `PDH_PDL_CPR_15M` lost 2 of 2 although it is the year's best.
- Real Upstox trades so far: **12 trades, −₹71, −0.09R** average.
- Approve a strategy for LIVE only after it is positive in paper and passes Strategy Lab validation; more capital does not create an edge.

---

## 12. Where it lives in the code

| Part | File |
|---|---|
| Auto-pick movers | `packages/strategy/src/screener.ts` (`pickUniverse`, `executionBlocker`), `apps/engine/src/main.ts` (`refreshAutoUniverse`) |
| Strategies | `packages/strategy/src/strategies/*.ts`, `intraday.ts` (ORB), `swing.ts`; registry in `catalog.ts` |
| Ensemble / quality | `packages/strategy/src/ensemble.ts` |
| 15-min trend, NIFTY direction, relative strength | `packages/strategy/src/bias.ts` |
| Stop clusters, structure targets | `packages/strategy/src/liquidity.ts` |
| Entry rules, live analysis | `apps/engine/src/live.ts` (`decide`, `canLead`, `LiveAnalyzer`) |
| AI review | `packages/ai/src/reviewer.ts`, `consensus.ts` |
| Sizing, orders | `packages/risk/src/sizing.ts`, `apps/engine/src/main.ts` (`enterEquity`), `packages/broker/src/upstox.ts` |
| Exits, square-off | `apps/engine/src/trader.ts` (`manage`) |
| Circuit breakers, session times | `packages/safety/src/breakers.ts`, `packages/core/src/clock.ts` |
| Strategy versions and approvals | `apps/engine/src/registry.ts` |
| Backtester | `packages/backtest/src/engine.ts` |
| Production-settings filter test | `apps/engine/src/filters.test.ts` |
