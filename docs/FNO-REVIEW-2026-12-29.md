# F&O review: every trade, why it lost, why there are so few entries

29 December 2026. All 97 F&O paper trades from 2 to 29 December, every setup and refusal kept since 28 December, the settings and the entry code. There has been no real-money F&O trade.

"R" is the money risked on a trade: with ₹2,000 at risk, `+1R` is ₹2,000 profit and `-1R` is ₹2,000 loss. "Premium" is the price paid for the option.

## In short

- **Result: 97 trades, `-₹1,948`, 39% winners, `-0.03R` a trade.** One NIFTY put on 29 December made `+₹22,237`. Without it: `-₹24,186`.
- **Real trading would have been worse.** Paper fills ignore the gap between the buying and the selling price. At 1% of the premium that is another `-₹18,800`.
- **Why it loses:** the share usually does not move enough, soon enough, to pay for the option. Of 59 losers, 40 never got even half of their risk in profit.
- **Why few entries:** about 8 trades a day until 18 December, about 2 since 21 December. Since then F&O obeys the LIVE rules. Most of what disappeared was losing trades.
- **More entries would not help.** Over 115 past days the F&O rules would have found about 22 trades a day on 163 stocks, at a loss.
- **Advice: keep F&O on paper.** One lot risks about ₹2,376, which is 12% of today's ₹20,333 capital. Your rule for shares is 1.5%.

## Results by group

| Period | Trades | Average | Net |
|---|---|---|---|
| 2 – 14 December | 77 | `-0.05R` | `-₹17,078` |
| 15 – 22 December | 14 | `-0.01R` | `+₹931` |
| 23 – 29 December | 6 | `+0.19R` | `+₹14,199` |

| What was traded | Trades | Average | Net |
|---|---|---|---|
| Index options | 24 | `+0.21R` | `+₹27,398` (₹22,237 from one trade) |
| Six fixed big stocks (RELIANCE, HDFCBANK, ICICIBANK, SBIN, INFY, TCS) | 33 | `+0.01R` | `-₹833` |
| Stocks picked by the scan | 40 | `-0.21R` | `-₹28,514` |

| Strategy (3 trades or more) | Trades | Average | Net | Today |
|---|---|---|---|---|
| OI_WALL_REVERSAL | 37 | `-0.20R` | `-₹21,802` | Off the list |
| SUPERTREND_MOMENTUM | 18 | `+0.22R` | `+₹20,538` | On |
| ORB_SUPERTREND | 8 | `+0.19R` | `+₹1,552` | On |
| VWAP_OI_TREND_FNO | 7 | `-0.23R` | `-₹4,286` | Off the list |
| GAP_PULLBACK_15M | 5 | `+0.27R` | `+₹4,041` | On |
| VWAP_PULLBACK | 4 | `-0.35R` | `-₹1,630` | Switched off |
| BB_SQUEEZE_BREAKOUT | 3 | `+0.43R` | `+₹2,184` | On |
| INSIDE_BAR_15M | 3 | `+0.09R` | `+₹545` | On |
| PDH_PDL_CPR | 3 | `-0.48R` | `-₹3,115` | On (approved by hand) |
| SMC_STRUCTURE | 3 | `-0.18R` | `+₹488` | Off the list |

SUPERTREND_MOMENTUM without the one big NIFTY trade: 17 trades, `+0.09R`, `-₹1,700`. So no strategy has shown a dependable profit yet.

## Why the trades failed

| How the trade ended | Trades | Average | Net |
|---|---|---|---|
| Target reached | 7 | `+1.78R` | `+₹44,812` |
| Moving stop kept part of the profit | 28 | `+0.57R` | `+₹38,843` |
| Other closes in profit (end of day, by hand) | 3 | `+0.52R` | `+₹2,773` |
| **Never went our way** (less than 0.25R profit at best) | 23 | `-0.72R` | **`-₹47,249`** |
| **Barely went our way** (0.25R to 0.5R) | 17 | `-0.47R` | **`-₹18,382`** |
| Went our way, then turned | 19 | `-0.43R` | `-₹22,747` |

**1. Wrong direction or no move.** This is the largest loss. The signal comes from the share's chart, by the same strategies that only break even on shares. An option needs more than a right direction: the move must also be large and quick.

**2. The expected move was too small for an option.** The engine sets the option's stop from the share's stop, but never closer than 10% of the premium. When the share's stop is very near, the option's stop is stretched to that 10%. The 36 trades at this limit made `-0.39R`, `-₹32,648`; the other 61 `+0.19R`, `+₹30,700`. Of the 36, 23 were OI_WALL_REVERSAL. The other 13 also lost (`-0.37R`).

**3. Losing strategies were allowed to trade.** Until 18 December paper took every strategy. The 52 trades of strategies that are off the list today made `-₹28,102`.

**4. The time limit is not the problem.** 38 trades were closed by it at `-0.29R`. Replayed on real option prices (82 of the 97 trades), holding on would have been worse: `-₹23,657` for one lot each, against `-₹7,932` with the limit.

## Why there are so few entries

| Period | Trades | Trading days | Per day |
|---|---|---|---|
| 2 – 18 December | 86 | 11 | 7.8 |
| 21 – 29 December | 11 | 6 | 1.8 |

**What changed on 21 December:** paper started to obey the LIVE rules. Of the 86 earlier trades, today's rules would refuse 65:

| Today's decision on the 86 earlier trades | Trades | Average | Net |
|---|---|---|---|
| Refused: strategy off the list | 52 | `-0.17R` | `-₹28,102` |
| Refused: another rule (trend, option price, place in the day range) | 13 | `-0.04R` | `-₹1,232` |
| Still traded | 21 | `+0.34R` | `+₹14,146` |

The last line looks better than it is: the list was made from these same trades. Since 21 December the average is `-0.05R` (11).

**Where setups stop now (28 and 29 December, 98 setups, 2 trades):**

| Step | Setups |
|---|---|
| Found on the 25 watched names | 98 |
| Stopped by a rule | 81 |
| Passed, but the option did not fit: premium reward too small for the risk | 11 |
| Passed, but the AI models said no | 2 |
| Passed, but no usable option price | 1 |
| Passed, then no longer valid | 1 |
| **Traded** | **2** |

| Rule (a setup can have several) | Of the 81 |
|---|---|
| Profit too small for the risk (under 1.55) | 60 |
| Strategy not on the list | 42 |
| Day's move already used up | 28 |
| Against the trend | 20 |
| Too late | 16 |
| Wrong place in the day, or breakout failed | 13 |
| Quality too low | 8 |

**"Premium reward too small" really means point 2 above.** In the 115-day test, 93% of these refusals had a natural stop under 10% of the premium. RELIANCE on 29 December is an example: right direction, but its option offered only 0.28 for each 1 risked.

**Only 25 names are watched:** 10 fixed (4 indices, 6 big stocks) and up to 12 from the scan, plus any held.

## Would more entries make money? Tested on 115 past days: no

The real engine's signals on 163 F&O stocks, 1 June to 28 December, with calculated option prices, charges and a 1% buy/sell gap. In % of the premium.

| Setups | June – September | October – December |
|---|---|---|
| Pass the F&O rules and the option fits (about 22 a day) | `-1.8%` (1,549) | `-0.1%` (1,034) |
| Refused: premium reward too small | `-1.0%` (614) | `-0.5%` (429) |
| Refused only for profit under 1.55 | `-1.3%` (2,502) | `-0.2%` (1,650) |
| Traded, natural stop under 10% | `-2.0%` (214) | `-2.1%` (133) |
| Traded, natural stop 15% or more | `-2.4%` (823) | `+0.7%` (542) |
| INSIDE_BAR_15M | `+1.6%` (83) | `+3.4%` (61) |

- **No group is large and clearly profitable in both periods.** Loosening a rule brings more trades, not more profit.
- **INSIDE_BAR_15M is the only strategy with enough setups that is above zero in both.** The numbers are small and within chance. It is on the list already; let it collect trades.
- **A stop of 15% or more looked like the answer in the paper trades** (35 trades, `+0.32R`, against 62 at `-0.23R`). It does not hold in this test, so it is not proposed.

Also tested on the real option prices, no help: a wider stop on the weak trades, no moving stop, no time limit.

## Can F&O go to real money?

No, for three reasons:

1. **No proven profit,** on paper or in the test.
2. **Too large for the account.** One lot cost ₹16,434 in the middle case; 80 of 97 cost more than the ₹10,000 set as the most for one F&O trade. One stop costs about ₹2,376, almost four times today's daily loss limit of ₹610.
3. **Claude does not check F&O.** On shares Claude is the only filter that has picked better trades so far.

## What was changed (paper trading; 29 December, evening)

| # | Change | Why | Expected effect |
|---|---|---|---|
| 1 | **Paper buys at the asking price and sells at the bid.** Without a recent quote it charges half of a 1% gap each way | Paper left out the buy/sell gap | Honest numbers. Results will look worse |
| 2 | **A move too small for an option is refused at once,** with that reason. It can no longer hide a wider setup on the same stock | Such trades lost in the paper trades and in both test periods | Fewer pointless checks. Some wider setups now get their turn |
| 3 | **Paper tries strategies outside the F&O list,** until 5 trades show a loss. OI_WALL_REVERSAL and VWAP_OI_TREND_FNO have had their chance and stay out | Only listed strategies could trade, so no other could ever earn a place | More paper entries. Real money: no change |
| 4 | **A strategy approved on shares is no longer approved for options** | PDH_PDL_CPR traded options this way: `-0.48R` | Real money only; paper may still try it (change 3) |
| 5 | **Claude gives an opinion on every F&O setup that passes the rules, recorded only** | It has helped on shares and is untested here | No trade changes. After 20 graded setups we know. Well under ₹10 a day |

These changes do not make F&O profitable. They make the paper results honest and collect what is needed to decide.

**Gemini's audit (`FNO-AUDIT-2026-12-29.md`) agrees on the causes.** Changes 3 and 4 and the "hides a wider setup" part of change 2 come from it. Three of its proposals were not taken, because the trades say the opposite or too little:

- *Block stock options that go against the NIFTY:* those trades made `+0.10R` (29), the others `-0.08R` (68).
- *Drop the six big stocks for more scan picks:* the big six `+0.01R` (33), the scan picks `-0.21R` (40).
- *Prefer index options:* `+0.21R` (24), but one trade made ₹22,237 of the ₹27,398.

**Not done either:** loosening the profit rule, a 15% minimum stop, removing the time limit.

**When to look again:** after 20 more paper trades. Consider real money only if they average above `+0.1R`, and only with an account large enough for one lot at your risk rule: about ₹1.6 lakh at 1.5%.

## Limits of this review

- 97 trades in one month are few, and one trade decides the total.
- Setups stopped by a rule are kept only since 28 December. The funnel covers two days.
- The 115-day test uses calculated option prices with steady volatility, stocks only (no index), entries up to 13:55, and today's most traded stocks.
- Real 1-minute prices were available for 82 of the 97 options; expired weekly NIFTY contracts are gone.

## Every trade

"Stop" is the distance of the stop from the entry, in % of the premium.

| Entry | Option | Strategy | Lots | Bought → sold | Stop | Net | Result | What happened |
|---|---|---|---|---|---|---|---|---|
| 02 Dec 10:30 | TCS 2560 PE 29 DEC 26 | VWAP_OI_TREND_FNO | 1 | 89.19 → 89.01 | 14% | -₹135 | -0.05R | went our way, then turned, time limit |
| 02 Dec 10:45 | ICICIBANK 1640 PE 29 DEC 26 | VWAP_OI_TREND_FNO | 1 | 34.62 → 34.03 | 10% | -₹517 | -0.21R | barely went our way, time limit |
| 02 Dec 10:45 | INFY 1160 PE 29 DEC 26 | VWAP_OI_TREND_FNO | 2 | 39.82 → 39.78 | 10% | -₹154 | -0.05R | barely went our way, time limit |
| 02 Dec 10:45 | HDFCBANK 860 PE 29 DEC 26 | VWAP_OI_TREND_FNO | 2 | 24.81 → 24.44 | 11% | -₹603 | -0.17R | barely went our way, time limit |
| 02 Dec 12:00 | NIFTY 25600 PE 08 DEC 26 | VWAP_OI_TREND_FNO | 1 | 218.21 → 211.64 | 20% | -₹507 | -0.18R | barely went our way, time limit |
| 02 Dec 12:10 | SBIN 1130 PE 29 DEC 26 | VWAP_OI_TREND_FNO | 1 | 29.11 → 27.14 | 10% | -₹1,573 | -0.71R | never went our way, time limit |
| 02 Dec 12:14 | HDFCBANK 860 PE 29 DEC 26 | VWAP_OI_TREND_FNO | 2 | 24.41 → 23.89 | 10% | -₹797 | -0.25R | barely went our way, time limit |
| 04 Dec 09:58 | NIFTY 25650 CE 08 DEC 26 | OI_WALL_REVERSAL | 1 | 181.79 → 157.07 | 13% | -₹1,679 | -1.09R | went our way, then turned, stop hit |
| 04 Dec 10:16 | SBIN 1130 CE 29 DEC 26 | ORB_SUPERTREND | 1 | 24.91 → 30.00 | 13% | +₹3,719 | +1.50R | Target reached |
| 04 Dec 10:20 | TCS 2580 CE 29 DEC 26 | ORB_SUPERTREND | 1 | 79.69 → 67.87 | 15% | -₹2,744 | -1.04R | never went our way, stop hit |
| 04 Dec 10:22 | PAYTM 1720 PE 29 DEC 26 | ORB_STRADDLE_OPT_FNO | 1 | 72.94 → 63.77 | 12% | -₹6,807 | -1.07R | went our way, then turned, stop hit |
| 04 Dec 10:25 | HDFCBANK 870 CE 29 DEC 26 | ORB_SUPERTREND | 1 | 17.91 → 22.95 | 18% | +₹3,195 | +1.56R | Target reached |
| 04 Dec 10:30 | NIFTY 25700 CE 08 DEC 26 | SUPERTREND_MOMENTUM | 1 | 162.98 → 182.76 | 35% | +₹1,211 | +0.33R | Moving stop kept part of the profit |
| 04 Dec 10:40 | BANKNIFTY 64400 CE 29 DEC 26 | PDH_PDL_CPR | 1 | 1,082.69 → 1,119.44 | 10% | +₹977 | +0.30R | Moving stop kept part of the profit |
| 04 Dec 10:44 | KAYNES 2800 CE 29 DEC 26 | OI_WALL_REVERSAL | 1 | 137.12 → 125.94 | 10% | -₹1,770 | -0.85R | never went our way, time limit |
| 04 Dec 10:50 | RELIANCE 1350 CE 29 DEC 26 | ORB_SUPERTREND | 1 | 32.92 → 32.88 | 12% | -₹106 | -0.05R | went our way, then turned, time limit |
| 04 Dec 11:15 | BANKNIFTY 64600 PE 29 DEC 26 | VWAP_SD_REVERSION_15M | 1 | 1,175.29 → 1,215.59 | 10% | +₹1,076 | +0.31R | Moving stop kept part of the profit |
| 04 Dec 11:25 | AXISBANK 1470 PE 29 DEC 26 | OI_WALL_REVERSAL | 1 | 40.27 → 39.98 | 10% | -₹287 | -0.11R | barely went our way, time limit |
| 04 Dec 11:32 | BANDHANBNK 157.5 CE 29 DEC 26 | OI_WALL_REVERSAL | 1 | 5.82 → 5.40 | 11% | -₹1,606 | -0.68R | barely went our way, time limit |
| 04 Dec 12:59 | BANDHANBNK 157.5 CE 29 DEC 26 | OI_WALL_REVERSAL | 1 | 5.55 → 6.61 | 10% | +₹3,714 | +1.81R | Target reached |
| 04 Dec 13:25 | RBLBANK 405 PE 29 DEC 26 | OI_WALL_REVERSAL | 1 | 12.91 → 11.89 | 11% | -₹3,376 | -0.79R | never went our way, time limit |
| 04 Dec 13:59 | NIFTY 25750 CE 08 DEC 26 | OI_WALL_REVERSAL | 1 | 163.83 → 141.83 | 13% | -₹1,500 | -1.07R | never went our way, stop hit |
| 04 Dec 14:57 | NIFTY 25750 CE 08 DEC 26 | OI_WALL_REVERSAL | 1 | 151.53 → 155.27 | 10% | +₹172 | +0.17R | Closed at end of day in profit |
| 07 Dec 09:20 | ICICIBANK 1670 PE 29 DEC 26 | SUPERTREND_MOMENTUM | 1 | 34.22 → 34.13 | 13% | -₹167 | -0.05R | went our way, then turned, time limit |
| 07 Dec 09:30 | COFORGE 2200 PE 29 DEC 26 | OI_WALL_REVERSAL | 1 | 74.99 → 66.97 | 10% | -₹3,933 | -1.10R | went our way, then turned, stop hit |
| 07 Dec 09:40 | SBIN 1140 CE 29 DEC 26 | SUPERTREND_MOMENTUM | 1 | 24.16 → 19.54 | 19% | -₹3,548 | -1.04R | never went our way, stop hit |
| 07 Dec 10:00 | HCLTECH 1480 CE 29 DEC 26 | GAP_PULLBACK_15M | 1 | 46.52 → 53.62 | 14% | +₹2,743 | +1.06R | Moving stop kept part of the profit |
| 07 Dec 10:30 | TECHM 950 PE 29 DEC 26 | OI_WALL_REVERSAL | 1 | 27.51 → 24.79 | 10% | -₹3,383 | -1.01R | went our way, then turned, stop hit |
| 07 Dec 11:15 | MIDCPNIFTY 14500 CE 29 DEC 26 | SUPERTREND_MOMENTUM | 1 | 252.13 → 247.33 | 12% | -₹693 | -0.20R | barely went our way, time limit |
| 07 Dec 12:20 | PERSISTENT 6400 PE 29 DEC 26 | OI_WALL_REVERSAL | 1 | 197.75 → 183.31 | 10% | -₹1,907 | -0.77R | never went our way, time limit |
| 07 Dec 12:34 | KPITTECH 550 PE 29 DEC 26 | OI_WALL_REVERSAL | 1 | 21.71 → 23.84 | 12% | +₹1,561 | +0.81R | Moving stop kept part of the profit |
| 08 Dec 09:35 | INFY 1234 CE 29 DEC 26 | ORB_SUPERTREND | 1 | 30.62 → 33.33 | 16% | +₹1,006 | +0.51R | Moving stop kept part of the profit |
| 08 Dec 10:10 | BHARATFORG 2000 PE 29 DEC 26 | OI_WALL_REVERSAL | 1 | 65.48 → 58.62 | 10% | -₹3,548 | -1.08R | barely went our way, stop hit |
| 08 Dec 11:30 | TATAELXSI 4000 CE 29 DEC 26 | SUPERTREND_MOMENTUM | 1 | 138.82 → 137.83 | 15% | -₹212 | -0.08R | never went our way, time limit |
| 08 Dec 11:35 | INFY 1260 PE 29 DEC 26 | OI_WALL_REVERSAL | 1 | 36.92 → 38.78 | 10% | +₹661 | +0.44R | Moving stop kept part of the profit |
| 08 Dec 11:55 | SBIN 1140 PE 29 DEC 26 | SUPERTREND_MOMENTUM | 1 | 25.66 → 25.39 | 13% | -₹295 | -0.12R | went our way, then turned, time limit |
| 08 Dec 12:05 | BHARATFORG 2000 PE 29 DEC 26 | OI_WALL_REVERSAL | 1 | 61.48 → 64.52 | 10% | +₹1,397 | +0.45R | Moving stop kept part of the profit |
| 09 Dec 09:35 | TCS 2700 CE 29 DEC 26 | SUPERTREND_MOMENTUM | 1 | 74.39 → 78.51 | 15% | +₹839 | +0.33R | Moving stop kept part of the profit |
| 09 Dec 09:50 | INFY 1254 CE 29 DEC 26 | ORB_SUPERTREND | 1 | 33.17 → 32.28 | 14% | -₹434 | -0.23R | went our way, then turned, time limit |
| 09 Dec 10:10 | NIFTY 26000 PE 15 DEC 26 | OI_WALL_REVERSAL | 1 | 191.10 → 210.69 | 16% | +₹1,194 | +0.60R | Moving stop kept part of the profit |
| 09 Dec 11:45 | ADANIENSOL 1320 CE 29 DEC 26 | OI_WALL_REVERSAL | 1 | 38.52 → 34.48 | 10% | -₹2,830 | -1.08R | never went our way, stop hit |
| 09 Dec 12:10 | TCS 2720 CE 29 DEC 26 | SUPERTREND_MOMENTUM | 1 | 73.04 → 80.31 | 11% | +₹1,547 | +0.83R | Moving stop kept part of the profit |
| 09 Dec 12:55 | HDFCBANK 870 CE 29 DEC 26 | SUPERTREND_MOMENTUM | 1 | 16.26 → 14.59 | 10% | -₹1,156 | -1.08R | never went our way, stop hit |
| 09 Dec 14:25 | NAUKRI 1300 PE 29 DEC 26 | OI_WALL_REVERSAL | 1 | 41.77 → 37.48 | 10% | -₹2,456 | -1.06R | barely went our way, stop hit |
| 10 Dec 09:27 | NIFTY 26000 PE 15 DEC 26 | OI_WALL_REVERSAL | 1 | 168.63 → 151.02 | 10% | -₹1,216 | -1.09R | never went our way, stop hit |
| 10 Dec 10:00 | NIFTY 25900 PE 15 DEC 26 | SMC_STRUCTURE_15M | 1 | 166.58 → 157.97 | 35% | -₹631 | -0.17R | never went our way, time limit |
| 10 Dec 10:30 | MPHASIS 2450 PE 29 DEC 26 | GAP_PULLBACK_15M | 1 | 92.55 → 84.51 | 10% | -₹2,314 | -0.91R | never went our way, time limit |
| 10 Dec 11:40 | TCS 2700 CE 29 DEC 26 | SUPERTREND_MOMENTUM | 1 | 67.53 → 66.92 | 15% | -₹220 | -0.10R | went our way, then turned, time limit |
| 10 Dec 11:45 | PIDILITIND 1620 CE 29 DEC 26 | OI_WALL_REVERSAL | 1 | 35.47 → 35.18 | 15% | -₹234 | -0.09R | never went our way, time limit |
| 10 Dec 12:14 | MIDCPNIFTY 14600 CE 29 DEC 26 | OI_WALL_REVERSAL | 1 | 216.61 → 200.15 | 10% | -₹2,080 | -0.80R | never went our way, time limit |
| 10 Dec 12:35 | MPHASIS 2450 CE 29 DEC 26 | SMC_STRUCTURE | 1 | 70.19 → 68.52 | 14% | -₹551 | -0.21R | went our way, then turned, time limit |
| 10 Dec 12:50 | NIFTY 25850 PE 15 DEC 26 | BB_SQUEEZE_BREAKOUT | 1 | 143.07 → 186.70 | 18% | +₹2,761 | +1.69R | Target reached |
| 10 Dec 12:55 | KPITTECH 580 CE 29 DEC 26 | BB_SQUEEZE_BREAKOUT | 1 | 20.01 → 19.84 | 11% | -₹215 | -0.13R | barely went our way, time limit |
| 10 Dec 14:20 | MIDCPNIFTY 14500 PE 29 DEC 26 | OI_WALL_REVERSAL | 1 | 210.96 → 205.50 | 10% | -₹761 | -0.30R | never went our way, end of day |
| 11 Dec 09:35 | SWIGGY 200 CE 29 DEC 26 | GMMA_TREND | 1 | 7.74 → 9.40 | 22% | +₹2,943 | +0.96R | Moving stop kept part of the profit |
| 11 Dec 10:05 | ADANIGREEN 1180 CE 29 DEC 26 | OI_WALL_REVERSAL | 1 | 35.52 → 31.53 | 10% | -₹2,487 | -1.15R | never went our way, stop hit |
| 11 Dec 10:06 | FEDERALBNK 345 PE 29 DEC 26 | INSIDE_BAR_15M | 1 | 8.45 → 8.80 | 15% | +₹776 | +0.25R | Moving stop kept part of the profit |
| 11 Dec 10:15 | GVT&D 4200 PE 29 DEC 26 | GAP_PULLBACK_15M | 1 | 181.09 → 189.95 | 11% | +₹1,005 | +0.40R | Moving stop kept part of the profit |
| 11 Dec 10:15 | BANKNIFTY 64000 PE 29 DEC 26 | VWAP_PULLBACK | 1 | 1,028.11 → 1,027.54 | 11% | -₹137 | -0.04R | barely went our way, time limit |
| 11 Dec 10:46 | NTPC 322.5 CE 29 DEC 26 | OI_WALL_REVERSAL | 1 | 5.60 → 5.00 | 11% | -₹965 | -1.07R | barely went our way, stop hit |
| 11 Dec 12:20 | NIFTY 25750 CE 15 DEC 26 | OI_WALL_REVERSAL | 1 | 165.38 → 246.50 | 25% | +₹5,190 | +1.97R | Target reached |
| 11 Dec 12:25 | MUTHOOTFIN 2500 CE 29 DEC 26 | SMC_STRUCTURE | 1 | 67.03 → 75.81 | 17% | +₹2,319 | +0.75R | Moving stop kept part of the profit |
| 11 Dec 12:25 | ICICIBANK 1670 CE 29 DEC 26 | SUPERTREND_MOMENTUM | 1 | 23.06 → 28.90 | 16% | +₹3,995 | +1.59R | Target reached |
| 11 Dec 12:30 | ADANIGREEN 1160 CE 29 DEC 26 | SUPERTREND_MOMENTUM | 1 | 41.67 → 40.78 | 12% | -₹639 | -0.22R | went our way, then turned, time limit |
| 11 Dec 13:44 | KARURVYSYA 320 CE 29 DEC 26 | OI_WALL_REVERSAL | 1 | 15.41 → 16.29 | 10% | +₹1,258 | +0.51R | Moving stop kept part of the profit |
| 11 Dec 14:10 | INFY 1220 CE 29 DEC 26 | SMC_STRUCTURE | 1 | 29.06 → 26.04 | 10% | -₹1,280 | -1.08R | barely went our way, stop hit |
| 14 Dec 09:35 | MIDCPNIFTY 14500 PE 29 DEC 26 | SUPERTREND_MOMENTUM | 1 | 199.80 → 209.00 | 15% | +₹998 | +0.28R | Moving stop kept part of the profit |
| 14 Dec 09:35 | NIFTY 25900 CE 15 DEC 26 | OI_WALL_REVERSAL | 1 | 112.41 → 131.48 | 11% | +₹1,173 | +1.40R | Moving stop kept part of the profit |
| 14 Dec 10:20 | PATANJALI 355 CE 29 DEC 26 | OI_WALL_REVERSAL | 1 | 14.71 → 14.99 | 10% | +₹216 | +0.13R | Moving stop kept part of the profit |
| 14 Dec 10:25 | NIFTY 25900 PE 15 DEC 26 | VWAP_PULLBACK | 1 | 96.75 → 96.70 | 30% | -₹65 | -0.03R | went our way, then turned, time limit |
| 14 Dec 10:55 | INFY 1200 PE 29 DEC 26 | OI_WALL_REVERSAL | 1 | 30.42 → 32.53 | 10% | +₹766 | +0.63R | Moving stop kept part of the profit |
| 14 Dec 10:55 | PATANJALI 355 CE 29 DEC 26 | OI_WALL_REVERSAL | 1 | 14.06 → 14.79 | 12% | +₹700 | +0.38R | Moving stop kept part of the profit |
| 14 Dec 11:28 | GODREJPROP 1940 CE 29 DEC 26 | OI_WALL_REVERSAL | 1 | 57.53 → 45.38 | 20% | -₹4,032 | -1.06R | never went our way, stop hit |
| 14 Dec 11:35 | TCS 2620 PE 29 DEC 26 | BB_SQUEEZE_BREAKOUT | 1 | 60.23 → 58.97 | 10% | -₹362 | -0.26R | barely went our way, time limit |
| 14 Dec 11:50 | SUNPHARMA 2000 CE 29 DEC 26 | GAP_PULLBACK_15M | 1 | 30.12 → 30.03 | 11% | -₹104 | -0.09R | went our way, then turned, time limit |
| 14 Dec 12:35 | NIFTY 25850 CE 15 DEC 26 | OI_WALL_REVERSAL | 1 | 101.85 → 120.39 | 31% | +₹1,140 | +0.56R | Moving stop kept part of the profit |
| 14 Dec 13:05 | HEROMOTOCO 5250 CE 29 DEC 26 | OI_WALL_REVERSAL | 1 | 113.56 → 112.04 | 10% | -₹315 | -0.18R | went our way, then turned, time limit |
| 15 Dec 11:10 | BSE 4050 CE 29 DEC 26 | BB_RSI_REVERSION | 1 | 110.61 → 121.69 | 10% | +₹2,112 | +0.96R | Moving stop kept part of the profit |
| 17 Dec 09:50 | RELIANCE 1240 PE 29 DEC 26 | ORB_SUPERTREND | 1 | 19.81 → 21.94 | 30% | +₹992 | +0.34R | Closed by hand in profit |
| 17 Dec 14:10 | TATAELXSI 3800 CE 29 DEC 26 | OI_WALL_REVERSAL | 1 | 108.05 → 97.15 | 10% | -₹1,439 | -1.06R | went our way, then turned, stop hit |
| 18 Dec 09:50 | UNIONBANK 202.5 CE 29 DEC 26 | ORB_SUPERTREND | 1 | 5.18 → 4.28 | 17% | -₹4,076 | -1.06R | never went our way, stop hit |
| 18 Dec 10:10 | NIFTY 25700 CE 22 DEC 26 | OI_WALL_REVERSAL | 1 | 122.31 → 145.48 | 31% | +₹1,437 | +0.58R | Moving stop kept part of the profit |
| 18 Dec 11:10 | TCS 2520 CE 29 DEC 26 | OI_WALL_REVERSAL | 1 | 42.52 → 40.63 | 19% | -₹494 | -0.27R | never went our way, time limit |
| 18 Dec 11:15 | SBIN 1100 CE 29 DEC 26 | PDH_PDL_CPR_15M | 1 | 16.56 → 17.79 | 18% | +₹844 | +0.38R | Moving stop kept part of the profit |
| 18 Dec 12:10 | HDFCBANK 880 CE 29 DEC 26 | SUPERTREND_MOMENTUM | 1 | 9.25 → 10.74 | 23% | +₹905 | +0.66R | Moving stop kept part of the profit |
| 18 Dec 13:35 | TATAELXSI 3700 CE 29 DEC 26 | SUPERTREND_MOMENTUM | 1 | 78.69 → 92.15 | 16% | +₹1,609 | +1.05R | Closed at end of day in profit |
| 21 Dec 10:30 | INFY 1120 CE 29 DEC 26 | VWAP_PULLBACK | 1 | 18.31 → 17.89 | 16% | -₹232 | -0.20R | went our way, then turned, time limit |
| 21 Dec 10:47 | DRREDDY 1340 PE 29 DEC 26 | GAP_PULLBACK_15M | 1 | 25.31 → 29.79 | 19% | +₹2,710 | +0.88R | Moving stop kept part of the profit |
| 21 Dec 11:30 | NIFTY 25600 PE 22 DEC 26 | OI_WALL_REVERSAL | 1 | 79.79 → 79.41 | 21% | -₹84 | -0.08R | went our way, then turned, time limit |
| 22 Dec 10:20 | RELIANCE 1230 PE 29 DEC 26 | VWAP_PULLBACK | 1 | 13.11 → 10.84 | 16% | -₹1,195 | -1.14R | barely went our way, stop hit |
| 22 Dec 10:37 | DATAPATTNS 5300 CE 29 DEC 26 | PDH_PDL_CPR | 1 | 145.67 → 129.09 | 10% | -₹2,159 | -1.18R | went our way, then turned, stop hit |
| 23 Dec 12:45 | SBIN 1090 CE 29 DEC 26 | SUPERTREND_MOMENTUM | 6 | 8.55 → 7.90 | 26% | -₹3,057 | -0.31R | barely went our way, time limit |
| 24 Dec 10:20 | BANKNIFTY 62900 PE 29 DEC 26 | SUPERTREND_MOMENTUM | 2 | 419.31 → 374.06 | 34% | -₹2,816 | -0.33R | never went our way, time limit |
| 24 Dec 11:47 | TCS 2480 PE 29 DEC 26 | INSIDE_BAR_15M | 4 | 26.76 → 30.58 | 34% | +₹3,327 | +0.40R | Moving stop kept part of the profit |
| 24 Dec 12:49 | SBIN 1090 CE 29 DEC 26 | INSIDE_BAR_15M | 4 | 9.65 → 8.50 | 33% | -₹3,559 | -0.38R | never went our way, time limit |
| 29 Dec 10:10 | BOSCHLTD 2860 CE 25 JAN 27 | PDH_PDL_CPR | 1 | 104.70 → 98.65 | 11% | -₹1,933 | -0.57R | never went our way, time limit |
| 29 Dec 10:45 | NIFTY 25400 PE 05 JAN 27 | SUPERTREND_MOMENTUM | 4 | 167.38 → 253.65 | 22% | +₹22,237 | +2.34R | Target reached |
