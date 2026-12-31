# Every stock the system found on 31 December 2026, checked against real prices

Prices: Upstox 1-minute candles. "R" is the money risked on a trade: with ₹500 at risk, `+1R` is ₹500 profit and `-1R` is ₹500 loss. Results are after charges, with the setup's own levels and the moving stop.

## In short

- **Real account: 6 trades, 2 winners, `-₹1,936`.** Paper shares: 15 trades, 4 clear winners and 1 level, `-₹19,396`. Paper F&O: 2 trades, both lost, `-₹12,263`.
- **Selling was wrong, buying was not.** All sell setups of the day averaged `-0.59R` (131), all buy setups `+0.06R` (180). The NIFTY was a little below its opening price until 12:45, so the system read "falling"; then it rose to the close.
- **Three trades outside the top 10 lost `-₹1,994`. The other three together made `+₹58`.**
- **The loss looks big mainly because the trades were bigger.** One trade risked about ₹146 on 30 December and about ₹540 today, because there was more money in the account.
- **Yesterday's ranking did not cause the loss, and today does not prove it right.** Places 1 – 5 had no real trade. What did cost money was switching two weak strategies on again: LODHA and URBANCO, `-₹1,000`.
- **Refusals were right on average:** 141 refused setups would have lost, 117 would have won, 47 were level; together `-0.21R` a setup.

## The market

| Time | Stocks above their average price of the day |
|---|---|
| 09:33 | 42% |
| 10:07 | 58% |
| 10:35 | 38% |
| 11:30 | 33% |
| 13:15 | 83% |
| 14:17 | 76% |

NIFTY: open 25,113, low 25,045, close about 25,260. It changed direction three times. Entries that follow a move lose on such a day.

## The real trades

| Trade | Strategy | Result | What went wrong or right | The stock afterwards |
|---|---|---|---|---|
| PPLPHARMA sell, 09:33 | GMMA_TREND, outside the top 10 | `-₹994`, `-1.43R` | No direction in the NIFTY; Claude said yes. The price jumped through the stop: filled at 263.89 instead of 262.62 | Closed 4.6% higher |
| HBLENGINE sell, 09:35 | ORB_SUPERTREND, place 6 | `+₹226`, `+0.52R` | Moving stop | 0.6% lower |
| BHARATFORG buy, 09:59 | ORB_SUPERTREND | `+₹292`, `+0.68R` | Against the NIFTY, Claude said yes, right | Reached the target at 15:05 |
| OBEROIRLTY sell, 10:07 | ORB_SUPERTREND, Claude's own price | `-₹459`, `-0.96R` | **System fault.** The planned price lay back inside the opening range, where the engine itself calls the setup failed. It said so two seconds before the order filled | 1.4% higher |
| LODHA sell, 10:35 | VWAP_PULLBACK, outside | `-₹703`, `-1.15R` | Weak strategy, switched on again the evening before | Closed 4.9% higher |
| URBANCO sell, 14:17 | VWAP_SD_REVERSION_15M, outside, Claude's own price | `-₹297`, `-1.24R` | **System fault.** Sold while the NIFTY was rising. Reversal strategies were exempt from that rule, also at a re-planned price. Claude was only 50% sure, Gemini and Groq said no | 1.9% higher |

**Why were rising stocks sold?** At the time of entry they were falling: price under the day's average, 15-minute trend down. The turn came afterwards (PPLPHARMA, LODHA). Only two could have been known before: OBEROIRLTY (most stocks were already rising) and URBANCO (the NIFTY was already rising).

**The daily loss limit** is 3%, about ₹1,540. The day ended at about 3.8%, because the limit looks at the present loss of open trades, not at what they can still lose at their stops, and leaves out the charges of closed trades. (Corrected the same evening.)

## Claude's decisions

| Claude said, on setups that passed every rule | Buy | Sell |
|---|---|---|
| Yes | `+0.57R` (3: BHARATFORG, BBOX, TATACONSUM) | `-0.40R` (4) |
| Not sure, so refused | `-0.91R` (2) | `-0.34R` (6: UNIONBANK and BLSPOLY would have won, four would have lost) |
| Its own better price, yes | `-1.2R` (1) | `-0.60R` (5) |
| Its own better price, no | `-0.21R` (5) | `-0.29R` (22) |

Its refusals were right. Its yes to sells was wrong today, as was the whole system's. Three confirmed setups got no order: BBOX (profit for the risk had slipped to 1.65; it would have made about `+0.6R`), TATACONSUM (no money left, `+0.45R`), DRREDDY (no money left).

## Stopped by a rule before Claude

Buys `+0.06R` (149: 70 would have won, 36 lost), sells `-0.68R` (89: 19 won, 61 lost).

| Rule | Average today (setups) | Today | One year or 115 days |
|---|---|---|---|
| Profit too small for the risk | `-0.15R` (226) | Right | Right |
| Stop too close | `-0.32R` (162) | Right | Right |
| Stop inside the day's noise | `-0.47R` (36) | Right | Right |
| Buy against the daily trend | `-0.10R` (73) | Right | Right |
| Sell against the daily trend | `-0.50R` (34) | Right | Right |
| Entered too late | `+0.17R` (35) | **Wrong** | Right |
| Quality too low | `-0.45R` (28) | Right | Right |
| Day's move used up | `-0.27R` (24) | Right | Right |
| After 14:30 | `-0.36R` (20) | Right | – |
| Sell above the day's average price | `-0.85R` (14) | Right | Right |
| NIFTY falling, no buys | `+0.34R` (12) | **Wrong** | Right for weak setups; strong ones go to Claude |
| NIFTY rising, no sells | `-0.80R` (9) | Right | Right |
| NIFTY flat, no buys / no sells | `-0.12R` (15) / `-0.79R` (7) | Right | Right |

Largest misses: KFINTECH sell `+3.4R`, M&MFIN buy `+2.5R`, WAAREEENER sell and HCG sell `+2.4R`, AUROPHARMA sell `+2.2R`, ENCUBE and HSCL buy `+2.1R`. Most had a stop that was too close. Over a year such setups lose, so the rules stay.

## Was the ranking wrong?

| Places, all setups found today | Average |
|---|---|
| 1 – 5 | `-0.43R` (34) |
| 6 – 10 | `-0.08R` (76) |
| Outside | `-0.23R` (201) |

One day says little: in the year, 142 of 216 days with five or more trades lost before Claude, and today ranks 65th from the worst. The year test stands: places 1 – 5 `-0.07R`, top 10 `-0.12R`, the rest `-0.17R`. The two strategies that were switched on again made `-0.17R` over the year (196) and `-0.34R` in its last third.

## What was changed the same evening

1. **No sells while most stocks are rising** (`sellBreadthFilter`). When more than 50% of the scanned stocks are above their average price of the day, a trend sell in shares is refused, paper and real. One year: such sells `-0.33R` (270), other sells `-0.10R` (1,023); worse in every third of the year and in 10 of 12 months. December was the exception (`+0.51R` over 12). About a dozen ideas were tested, so this is good evidence, not proof. Today it stops OBEROIRLTY, not PPLPHARMA or LODHA. On 30 December it would also have stopped two winners, CUB and PGEL (`+₹251`).
2. **Claude's own price must keep the setup alive.** A planned entry back inside the opening range, or on the wrong side of the day's average price, is dropped. Stops OBEROIRLTY a second way. Of the four earlier re-planned entries, one winner (SUPREMEIND, paper) was filled ₹1.80 past the average price, so it might have been dropped too.
3. **A re-planned entry needs the NIFTY on its side, reversal strategies too.** Stops URBANCO. The written rule already said so; the code had a gap.

With all three, OBEROIRLTY and URBANCO would not have been traded: `-₹1,180` instead of `-₹1,936`. PPLPHARMA and LODHA would still have been lost.

**Tested on the year and not built, because they did not help:** a minimum distance of the NIFTY from its open, a small NIFTY range, the last 30 minutes, yesterday's direction, no entries 09:30 – 09:35, quality under 75, place in the day's range, the stock's own move, recent results of the strategy, profit for the risk of 1.6.

## Every stock

One line per stock: the setup that came closest to a trade. A number after the name means several setups. "Wrong" means a refused setup that would have made `+0.3R` or more, "Even" one between `-0.1R` and `+0.3R`.

| Stock | Found | Side | Price then | Lowest – highest after | Price at 15:05 | Decision and reasons | Ended at | Result | Decision was |
|---|---|---|---|---|---|---|---|---|---|
| APOLLO (3) | 09:25 | SELL | 400.40 | 399.65 – 408.10 | 406.45 (+1.5%) | Refused: against the 15-min trend, stop too close | stop | -1.23R | Right |
| SAIL | 09:30 | BUY | 145.21 | 144.00 – 147.20 | 144.69 (-0.4%) | Refused: against the daily trend, profit too small for the risk | close | -0.15R | Right |
| PPLPHARMA (3) | 09:32 | SELL | 259.10 | 257.10 – 270.79 | 270.40 (+4.4%) | Traded (real) | stop | -1.43R | **Loss** |
| BLSPOLY (2) | 09:35 | SELL | 223.25 | 213.90 – 225.00 | 224.75 (+0.7%) | Refused: outside the top 10 and NIFTY flat, Claude not sure | moving stop | +0.67R | **Wrong** |
| HBLENGINE | 09:35 | SELL | 741.20 | 735.15 – 744.70 | 736.40 (-0.6%) | Traded (real) | trailing stop | +0.52R | Right (profit) |
| HCLTECH (3) | 09:35 | BUY | 1,413.10 | 1,407.10 – 1,428.40 | 1,428.00 (+1.1%) | Refused: against NIFTY, profit too small for the risk, stop too close | target | +0.45R | **Wrong** |
| LTF | 09:45 | BUY | 257.40 | 256.30 – 260.90 | 260.55 (+1.2%) | Refused: against the daily trend, breakout failed | moving stop | +0.78R | **Wrong** |
| UNIONBANK (5) | 09:45 | SELL | 196.24 | 193.83 – 197.49 | 197.05 (+0.4%) | Refused: NIFTY flat, Claude not sure | moving stop | +1.27R | **Wrong** |
| JIOFIN (2) | 09:55 | BUY | 197.55 | 196.99 – 199.44 | 199.19 (+0.8%) | Refused: against the daily trend, breakout failed, profit too small for the risk | close | +0.70R | **Wrong** |
| MARICO | 09:55 | BUY | 935.35 | 933.60 – 943.20 | 941.20 (+0.6%) | Refused: against NIFTY, profit too small for the risk | moving stop | +0.60R | **Wrong** |
| TATASTEEL (2) | 09:55 | BUY | 157.16 | 156.00 – 157.59 | 156.37 (-0.5%) | Refused: against the daily trend, profit too small for the risk | close | -0.57R | Right |
| BHARATFORG (2) | 09:59 | BUY | 1,797.40 | 1,795.20 – 1,826.50 | 1,826.40 (+1.6%) | Traded (real) | trailing stop | +0.68R | Right (profit) |
| ADANIENT | 10:00 | BUY | 2,241.20 | 2,224.00 – 2,244.90 | 2,238.30 (-0.1%) | Refused: against the daily trend, profit too small for the risk | close | -0.15R | Right |
| BHEL (2) | 10:00 | BUY | 441.95 | 435.85 – 444.10 | 439.80 (-0.5%) | Refused: NIFTY flat, entered too late, profit too small for the risk | close | -0.48R | Right |
| VEDL (2) | 10:00 | BUY | 228.45 | 226.10 – 231.30 | 227.35 (-0.5%) | Refused: against the daily trend, day move already used up, profit too small for the risk, stop too close, too jumpy | close | -0.52R | Right |
| INCRDFIN (3) | 10:04 | BUY | 151.07 | 146.60 – 151.80 | 147.60 (-2.3%) | Refused: NIFTY flat, Claude not sure | close | -0.71R | Right |
| OBEROIRLTY (2) | 10:05 | SELL | 1,694.70 | 1,688.00 – 1,714.90 | 1,713.90 (+1.1%) | Traded (real) | stop | -0.96R | **Loss** |
| HEROMOTORS | 10:10 | BUY | 94.99 | 94.10 – 96.75 | 95.43 (+0.5%) | Refused: against the daily trend, profit too small for the risk | close | +0.22R | Even |
| JPL (2) | 10:15 | SELL | 1,359.50 | 1,358.00 – 1,368.00 | 1,358.70 (-0.1%) | Refused: profit too small for the risk, stop too close | stop | -1.40R | Right |
| BBOX (3) | 10:17 | BUY | 995.55 | 986.25 – 1,021.50 | 1,019.20 (+2.4%) | Refused: NIFTY flat, Claude not sure | moving stop | +0.65R | **Wrong** |
| CARLINDIA (2) | 10:20 | SELL | 505.30 | 503.00 – 510.70 | 510.30 (+1.0%) | Refused: profit too small for the risk, stop too close | stop | -1.51R | Right |
| GMDCLTD | 10:20 | BUY | 419.60 | 415.55 – 436.90 | 431.75 (+2.9%) | Refused: against the daily trend, profit too small for the risk, stop too close, wrong side of the day average price | stop | -1.19R | Right |
| MAXHEALTH | 10:20 | SELL | 1,089.90 | 1,085.20 – 1,110.70 | 1,109.90 (+1.8%) | Refused: against the daily trend, stop too close | moving stop | +0.34R | **Wrong** |
| POLICYBZR (2) | 10:20 | SELL | 1,249.80 | 1,233.50 – 1,261.60 | 1,254.80 (+0.4%) | Refused: against the daily trend, entered too late, profit too small for the risk | target | +0.40R | **Wrong** |
| WAAREEENER | 10:20 | SELL | 1,836.90 | 1,808.00 – 1,839.50 | 1,833.90 (-0.2%) | Refused: stop too close | moving stop | +1.34R | **Wrong** |
| DABUR | 10:25 | BUY | 370.30 | 370.00 – 374.75 | 374.40 (+1.1%) | Refused: against the daily trend, profit too small for the risk | moving stop | +0.55R | **Wrong** |
| TATACONSUM | 10:25 | BUY | 1,080.70 | 1,074.80 – 1,088.00 | 1,086.00 (+0.5%) | Refused: no money left: 3 open trades and waiting orders use it, ₹1,514 is free | moving stop | +0.51R | **Wrong** |
| LGEINDIA (2) | 10:29 | BUY | 1,651.10 | 1,635.20 – 1,664.50 | 1,660.10 (+0.5%) | Refused: against the 15-min trend, against the daily trend, profit too small for the risk | stop | -1.16R | Right |
| HCG (3) | 10:30 | SELL | 632.85 | 623.00 – 635.80 | 631.15 (-0.3%) | Refused: against the daily trend, profit too small for the risk | target | +0.61R | **Wrong** |
| MAHABANK | 10:30 | SELL | 85.49 | 84.62 – 86.12 | 85.96 (+0.5%) | Refused: stop too close | moving stop | +0.43R | **Wrong** |
| MAZDOCK | 10:30 | SELL | 1,836.20 | 1,831.10 – 1,861.80 | 1,860.20 (+1.3%) | Refused: against the 15-min trend, profit too small for the risk, stop too close | stop | -1.23R | Right |
| PREMIERENE (2) | 10:30 | SELL | 681.85 | 675.00 – 688.75 | 688.55 (+1.0%) | Refused: after Claude, profit for the risk slipped to 1.69 (minimum 1.7) | close | -0.84R | Right |
| SKYGOLD | 10:30 | SELL | 884.80 | 861.35 – 894.00 | 892.75 (+0.9%) | Refused: against the daily trend, profit too small for the risk | moving stop | +0.56R | **Wrong** |
| SYRMA | 10:30 | SELL | 1,638.70 | 1,612.30 – 1,644.90 | 1,630.00 (-0.5%) | Refused: against the daily trend, profit too small for the risk | target | +1.14R | **Wrong** |
| TIMETECHNO | 10:30 | SELL | 199.55 | 199.00 – 201.39 | 201.12 (+0.8%) | Refused: profit too small for the risk, wrong side of the day average price | close | -0.75R | Right |
| JUBLFOOD (2) | 10:35 | BUY | 406.85 | 399.10 – 408.25 | 402.05 (-1.2%) | Refused: against the daily trend, profit too small for the risk | stop | -1.12R | Right |
| LODHA (2) | 10:35 | SELL | 1,196.90 | 1,196.40 – 1,251.40 | 1,248.00 (+4.3%) | Traded (real) | stop | -1.15R | **Loss** |
| PATANJALI (3) | 10:35 | BUY | 235.60 | 234.35 – 250.00 | 247.60 (+5.1%) | Refused: against the daily trend, entered too late, profit too small for the risk | moving stop | +0.87R | **Wrong** |
| PNB (4) | 10:35 | SELL | 142.21 | 141.03 – 143.11 | 142.80 (+0.4%) | Refused: breakout failed, profit too small for the risk | target | +0.84R | **Wrong** |
| SBIN (2) | 10:35 | SELL | 1,070.50 | 1,068.50 – 1,082.40 | 1,080.10 (+0.9%) | Refused: profit too small for the risk, stop too close | stop | -1.17R | Right |
| ASTERDM (2) | 10:39 | SELL | 849.55 | 845.00 – 860.90 | 858.75 (+1.1%) | Refused: against the daily trend, entered too late, profit too small for the risk | close | -0.89R | Right |
| TORNTPOWER | 10:39 | BUY | 1,228.00 | 1,225.20 – 1,260.00 | 1,259.30 (+2.5%) | Refused: against the 15-min trend, entered too late, profit too small for the risk, stop too close | target | -0.01R | Even |
| JINDALSTEL | 10:40 | SELL | 1,081.40 | 1,078.40 – 1,088.00 | 1,088.00 (+0.6%) | Refused: against the 15-min trend, profit too small for the risk | close | -0.56R | Right |
| ENCUBE (2) | 10:44 | SELL | 1,077.65 | 1,071.00 – 1,092.50 | 1,079.75 (+0.2%) | Refused: Claude not sure | stop | -1.14R | Right |
| BAJFINANCE | 10:45 | SELL | 1,084.70 | 1,080.50 – 1,099.90 | 1,097.60 (+1.2%) | Refused: against the daily trend, stop too close | stop | -1.11R | Right |
| BEL | 10:45 | BUY | 398.00 | 398.05 – 404.60 | 404.45 (+1.6%) | Refused: entered too late, profit too small for the risk, stop too close | target | +0.90R | **Wrong** |
| COALINDIA | 10:45 | BUY | 384.20 | 382.00 – 385.60 | 385.55 (+0.4%) | Refused: against the daily trend, entered too late, profit too small for the risk, stop too close | close | +0.23R | Even |
| DRREDDY (3) | 10:45 | SELL | 1,312.70 | 1,300.20 – 1,317.50 | 1,315.50 (+0.2%) | Refused: no money left: 3 open trades and waiting orders use it, ₹1,571 is free | close | -0.38R | Right |
| HINDALCO (2) | 10:45 | BUY | 917.35 | 902.60 – 918.50 | 909.00 (-0.9%) | Refused: against the daily trend, day move already used up, profit too small for the risk, stop too close | stop | -1.19R | Right |
| HINDZINC (2) | 10:45 | BUY | 534.10 | 521.40 – 535.45 | 525.50 (-1.6%) | Refused: against the daily trend, profit too small for the risk | stop | -1.14R | Right |
| OIL (2) | 10:45 | SELL | 420.95 | 417.85 – 427.00 | 426.50 (+1.3%) | Refused: profit too small for the risk, stop too close | stop | -1.16R | Right |
| PARAS | 10:45 | SELL | 1,451.50 | 1,442.00 – 1,486.30 | 1,480.60 (+2.0%) | Refused: profit too small for the risk | stop | -1.07R | Right |
| TONBO (2) | 10:45 | BUY | 1,721.40 | 1,717.10 – 1,766.90 | 1,762.00 (+2.4%) | Refused: profit too small for the risk | target | +0.42R | **Wrong** |
| AZAD (2) | 10:55 | BUY | 2,556.80 | 2,544.00 – 2,582.90 | 2,549.70 (-0.3%) | Refused: NIFTY flat, profit too small for the risk, stop too close | stop | -1.34R | Right |
| CGPOWER (2) | 10:55 | BUY | 752.25 | 751.10 – 762.00 | 761.80 (+1.3%) | Refused: against the daily trend, profit too small for the risk | target | +0.73R | **Wrong** |
| CUB (4) | 10:55 | SELL | 188.02 | 187.00 – 189.87 | 189.25 (+0.7%) | Refused: outside the top 10 and NIFTY flat, Claude not sure | close | -0.57R | Right |
| RELIANCE (5) | 10:55 | BUY | 1,223.70 | 1,213.20 – 1,228.90 | 1,224.70 (+0.1%) | Refused: against the daily trend, stop too close | stop | -1.37R | Right |
| SHRIRAMFIN | 10:55 | BUY | 834.40 | 833.60 – 842.75 | 836.45 (+0.2%) | Refused: NIFTY flat, against the daily trend, stop too close | target | +0.14R | Even |
| BPCL (2) | 11:00 | SELL | 291.70 | 291.00 – 294.30 | 294.10 (+0.8%) | Refused: profit too small for the risk, stop too close | stop | -1.41R | Right |
| HINDPETRO (2) | 11:00 | SELL | 392.80 | 391.25 – 395.25 | 394.55 (+0.4%) | Refused: against the daily trend, profit too small for the risk, stop too close | stop | -1.27R | Right |
| ICICIGI | 11:00 | BUY | 1,706.30 | 1,701.70 – 1,743.90 | 1,740.00 (+2.0%) | Refused: entered too late, profit too small for the risk, stop too close | target | +0.26R | Even |
| TECHNOCRAF (4) | 11:04 | SELL | 394.35 | 394.95 – 439.45 | 430.00 (+9.0%) | Refused: profit too small for the risk, too jumpy | stop | -1.03R | Right |
| SWIGGY | 11:05 | SELL | 196.35 | 195.58 – 204.90 | 201.46 (+2.6%) | Refused: Plan dropped: stop 0.51% from the entry (min 0.85%) | stop | -1.17R | Right |
| SUPREET (3) | 11:11 | SELL | 139.30 | 139.12 – 149.90 | 147.83 (+6.1%) | Refused: outside the top 10 and NIFTY flat, Claude not sure | stop | -1.11R | Right |
| AUROPHARMA | 11:15 | SELL | 1,915.50 | 1,900.10 – 1,925.00 | 1,924.50 (+0.5%) | Refused: against the daily trend, stop too close | moving stop | +0.45R | **Wrong** |
| BEML (3) | 11:15 | SELL | 2,345.10 | 2,304.40 – 2,386.70 | 2,381.70 (+1.6%) | Refused: against the daily trend, profit too small for the risk | moving stop | +0.58R | **Wrong** |
| TATAPOWER | 11:15 | BUY | 320.45 | 319.15 – 321.75 | 320.70 (+0.1%) | Refused: profit too small for the risk, stop too close | close | -0.05R | Even |
| GAIL | 11:20 | SELL | 178.99 | 178.60 – 180.45 | 180.15 (+0.6%) | Refused: entered too late, profit too small for the risk, stop too close | target | +0.17R | Even |
| EXIDEIND | 11:30 | SELL | 394.00 | 387.05 – 407.35 | 405.35 (+2.9%) | Order not filled | target | +0.89R | **Wrong** |
| GROWW (2) | 11:30 | SELL | 245.67 | 244.90 – 247.15 | 247.08 (+0.6%) | Refused: against the daily trend, outside the entry times, profit too small for the risk, quality too low, stop too close | close | -1.11R | Right |
| JSWSTEEL | 11:30 | SELL | 1,296.20 | 1,293.00 – 1,302.70 | 1,299.50 (+0.3%) | Refused: profit too small for the risk, stop too close | close | -0.53R | Right |
| ONGC | 11:30 | SELL | 215.61 | 214.29 – 216.45 | 216.21 (+0.3%) | Refused: profit too small for the risk, stale: signalling for 29 min (max 20) — waiting fo, stop too close | moving stop | +1.19R | **Wrong** |
| PFOCUS | 11:30 | SELL | 237.17 | 236.90 – 242.65 | 240.58 (+1.4%) | Refused: profit too small for the risk, stop too close | stop | -1.24R | Right |
| ADANIENSOL (2) | 11:33 | SELL | 1,205.50 | 1,202.20 – 1,238.10 | 1,221.30 (+1.3%) | Refused: after Claude, profit for the risk slipped to 1.61 (minimum 1.7) | stop | -1.12R | Right |
| RBLBANK (2) | 11:35 | SELL | 404.10 | 404.00 – 410.30 | 408.05 (+1.0%) | Refused: against the daily trend, profit too small for the risk, stop too close | stop | -1.25R | Right |
| LT (2) | 11:40 | SELL | 4,137.90 | 4,136.80 – 4,189.00 | 4,187.10 (+1.2%) | Refused: day move already used up, price above ₹3,000, profit too small for the risk, stop too close | stop | -1.29R | Right |
| VBL (3) | 11:40 | BUY | 414.50 | 411.30 – 415.35 | 413.90 (-0.1%) | Refused: against the daily trend, stop too close | stop | -1.29R | Right |
| AONESTEELS | 11:45 | BUY | 390.85 | 388.15 – 414.90 | 407.10 (+4.2%) | Refused: entered too late, profit too small for the risk, too jumpy | moving stop | +0.69R | **Wrong** |
| ENGINERSIN (2) | 11:45 | BUY | 342.35 | 336.00 – 342.40 | 336.70 (-1.7%) | Refused: against NIFTY | stop | -1.12R | Right |
| KOTAKBANK (2) | 11:45 | BUY | 513.20 | 511.10 – 518.75 | 518.70 (+1.1%) | Refused: profit too small for the risk, stop too close | stop | -1.42R | Right |
| PWL (2) | 11:45 | BUY | 142.86 | 141.25 – 143.39 | 141.91 (-0.7%) | Refused: profit too small for the risk | close | -0.60R | Right |
| RKFORGE (2) | 11:45 | BUY | 910.00 | 905.15 – 919.90 | 914.80 (+0.5%) | Refused: against NIFTY, profit too small for the risk, stop too close | target | +0.81R | **Wrong** |
| WOCKPHARMA | 11:45 | BUY | 2,200.00 | 2,194.00 – 2,269.00 | 2,235.00 (+1.6%) | Refused: profit too small for the risk, stop too close | target | +0.74R | **Wrong** |
| INFY (2) | 11:50 | SELL | 1,087.20 | 1,080.70 – 1,087.80 | 1,085.60 (-0.1%) | Refused: profit too small for the risk, stop too close | target | +0.47R | **Wrong** |
| ATGL (4) | 11:55 | SELL | 446.00 | 445.15 – 455.85 | 452.85 (+1.5%) | Order not filled | stop | -1.13R | Right |
| RVNL | 11:55 | SELL | 170.99 | 170.30 – 172.44 | 172.34 (+0.8%) | Refused: entered too late, profit too small for the risk, stop too close | stop | -1.17R | Right |
| APLAPOLLO (2) | 12:00 | BUY | 1,551.60 | 1,553.40 – 1,570.80 | 1,565.00 (+0.9%) | Refused: entered too late, outside the entry times, profit too small for the risk, quality too low | moving stop | +0.35R | **Wrong** |
| ANJALILAB | 12:05 | SELL | 819.25 | 819.40 – 832.40 | 826.40 (+0.9%) | Refused: profit too small for the risk, stop too close | stop | -1.17R | Right |
| INDUSTOWER (3) | 12:05 | BUY | 360.45 | 358.80 – 361.55 | 358.90 (-0.4%) | Refused: against the daily trend, stop too close | close | -1.18R | Right |
| KAYNES (2) | 12:05 | SELL | 2,315.50 | 2,301.00 – 2,339.00 | 2,313.00 (-0.1%) | Refused: no money left: 3 open trades and waiting orders use it, ₹1,617 is free | close | +0.02R | Even |
| NTPC (2) | 12:05 | SELL | 312.70 | 312.25 – 315.40 | 314.75 (+0.7%) | Refused: profit too small for the risk, stop too close | stop | -1.33R | Right |
| NYKAA (2) | 12:05 | BUY | 379.65 | 378.50 – 384.10 | 383.95 (+1.1%) | Refused: against the 15-min trend, stop too close | target | +1.14R | **Wrong** |
| CGCL | 12:10 | BUY | 216.62 | 214.80 – 228.85 | 228.22 (+5.4%) | Refused: against the daily trend | moving stop | +0.63R | **Wrong** |
| IVALUE (3) | 12:10 | BUY | 328.11 | 327.02 – 336.00 | 334.81 (+2.0%) | Refused: profit too small for the risk, stop too close | target | +0.89R | **Wrong** |
| AETHER | 12:15 | BUY | 2,111.70 | 2,090.00 – 2,134.30 | 2,111.00 (-0.0%) | Refused: against NIFTY, profit too small for the risk, stop too close | target | +1.16R | **Wrong** |
| BDL (2) | 12:15 | SELL | 1,054.70 | 1,053.00 – 1,068.00 | 1,067.00 (+1.2%) | Refused: profit too small for the risk, stop too close, wrong part of the day range | stop | -1.38R | Right |
| CANBK (2) | 12:15 | SELL | 119.99 | 119.79 – 121.05 | 121.04 (+0.9%) | Refused: profit too small for the risk, stop too close | stop | -1.60R | Right |
| RRKABEL | 12:20 | SELL | 1,531.50 | 1,526.90 – 1,579.00 | 1,577.60 (+3.0%) | Refused: entered too late, profit too small for the risk | stop | -1.12R | Right |
| KALYANKJIL | 12:25 | SELL | 684.90 | 684.60 – 694.00 | 685.30 (+0.1%) | Refused: against the 15-min trend, against the daily trend, day move already used up, profit too small for the risk, too jumpy, wrong side of the day average price | close | -0.05R | Even |
| BLS (2) | 12:30 | BUY | 276.44 | 276.10 – 279.50 | 278.98 (+0.9%) | Refused: against NIFTY, entered too late, profit too small for the risk, stop too close | moving stop | +0.45R | **Wrong** |
| ETERNAL (2) | 12:30 | BUY | 411.25 | 410.65 – 414.45 | 414.15 (+0.7%) | Refused: stop too close | target | +1.13R | **Wrong** |
| HEGAM (2) | 12:30 | SELL | 326.60 | 325.95 – 333.90 | 332.10 (+1.7%) | Refused: profit too small for the risk | stop | -1.16R | Right |
| MPHASIS (2) | 12:30 | SELL | 2,232.20 | 2,226.80 – 2,278.60 | 2,276.30 (+2.0%) | Refused: profit too small for the risk, stop too close | target | -0.13R | Right |
| MANKIND (2) | 12:34 | SELL | 2,770.00 | 2,768.70 – 2,839.60 | 2,830.80 (+2.2%) | Refused: profit too small for the risk, stop too close | stop | -1.23R | Right |
| AEGISLOG (2) | 12:35 | BUY | 1,616.00 | 1,614.40 – 1,668.00 | 1,661.00 (+2.8%) | Refused: profit too small for the risk | target | +0.35R | **Wrong** |
| IIFL | 12:35 | BUY | 456.40 | 455.50 – 465.00 | 463.50 (+1.6%) | Refused: against the daily trend, stop too close | moving stop | +0.43R | **Wrong** |
| LAURUSLABS | 12:35 | BUY | 2,639.00 | 2,630.70 – 2,662.40 | 2,656.20 (+0.7%) | Refused: against NIFTY, against the 15-min trend, outside the entry times, profit too small for the risk, quality too low, stop too close | moving stop | +0.56R | **Wrong** |
| PETRONET | 12:35 | BUY | 334.80 | 334.20 – 337.15 | 336.40 (+0.5%) | Refused: against the 15-min trend, profit too small for the risk, stop too close | target | +0.61R | **Wrong** |
| CROMPTON | 12:40 | BUY | 211.15 | 210.45 – 213.93 | 213.19 (+1.0%) | Refused: against the daily trend, entered too late, profit too small for the risk | target | +1.04R | **Wrong** |
| NATIONALUM (2) | 12:40 | SELL | 285.00 | 281.80 – 287.40 | 282.45 (-0.9%) | Refused: stop too close, too jumpy, wrong part of the day range | stop | -1.20R | Right |
| AXISBANK | 12:45 | BUY | 1,394.80 | 1,392.90 – 1,400.90 | 1,398.10 (+0.2%) | Refused: profit too small for the risk, stop too close | close | +0.19R | Even |
| FEDERALBNK | 12:45 | BUY | 340.20 | 338.75 – 341.40 | 340.95 (+0.2%) | Refused: against the daily trend, profit too small for the risk, stop too close | close | -0.01R | Even |
| INDUSINDBK (3) | 12:45 | BUY | 999.25 | 997.20 – 1,006.70 | 1,005.40 (+0.6%) | Refused: entered too late, profit too small for the risk, stop too close | target | +0.65R | **Wrong** |
| M&MFIN | 12:45 | BUY | 261.30 | 260.20 – 265.75 | 262.95 (+0.6%) | Refused: against the daily trend, stop too close, wrong side of the day average price | moving stop | +0.91R | **Wrong** |
| MPIMANIPAL (3) | 12:45 | BUY | 311.00 | 308.25 – 318.50 | 314.55 (+1.1%) | Refused: day move already used up, profit too small for the risk, too jumpy | moving stop | +0.81R | **Wrong** |
| SONACOMS | 12:45 | BUY | 1,014.45 | 1,015.30 – 1,026.70 | 1,022.70 (+0.8%) | Refused: NIFTY flat, profit too small for the risk, stop too close | target | +0.48R | **Wrong** |
| WELCORP (2) | 12:45 | BUY | 2,335.00 | 2,314.00 – 2,345.60 | 2,345.40 (+0.4%) | Refused: profit too small for the risk | close | +0.20R | Even |
| COFORGE | 12:50 | BUY | 2,246.70 | 2,245.40 – 2,278.50 | 2,276.80 (+1.3%) | Refused: against the 15-min trend, profit too small for the risk, stop too close, wrong part of the day range | moving stop | +0.61R | **Wrong** |
| DLF (2) | 12:50 | BUY | 774.40 | 774.00 – 784.75 | 784.75 (+1.3%) | Refused: profit too small for the risk, stop too close | target | +0.50R | **Wrong** |
| PGEL | 12:50 | BUY | 512.35 | 512.05 – 518.40 | 517.55 (+1.0%) | Refused: NIFTY flat, against the daily trend, profit too small for the risk | close | +0.62R | **Wrong** |
| CAMS (2) | 12:55 | BUY | 696.40 | 694.35 – 699.90 | 699.60 (+0.5%) | Refused: against the 15-min trend, day move already used up, profit too small for the risk, stop too close | close | +0.42R | **Wrong** |
| CHOLAFIN | 12:55 | BUY | 1,722.90 | 1,721.70 – 1,731.20 | 1,727.70 (+0.3%) | Refused: day move already used up, profit too small for the risk, stop too close | close | +0.22R | Even |
| COCHINSHIP | 12:55 | BUY | 1,040.30 | 1,040.00 – 1,045.50 | 1,043.60 (+0.3%) | Refused: NIFTY flat, against the 15-min trend, against the daily trend, outside the entry times, profit too small for the risk, quality too low, stop too close | close | +0.14R | Even |
| IOC | 12:55 | BUY | 145.99 | 145.80 – 146.70 | 146.67 (+0.5%) | Refused: NIFTY flat, day move already used up, profit too small for the risk, stop too close | close | +0.54R | **Wrong** |
| UJINPHARMA | 12:55 | SELL | 187.46 | 184.26 – 189.90 | 187.49 (+0.0%) | Refused: entered too late, profit too small for the risk, too jumpy | target | +0.62R | **Wrong** |
| AMBUJACEM | 13:00 | BUY | 318.35 | 317.55 – 320.00 | 318.55 (+0.1%) | Refused: against the daily trend, entered too late, profit too small for the risk | close | -0.13R | Right |
| BANKBARODA (2) | 13:00 | BUY | 287.95 | 287.40 – 288.75 | 288.70 (+0.3%) | Refused: profit too small for the risk, stop too close | close | +0.09R | Even |
| HSCL (2) | 13:00 | BUY | 542.75 | 542.10 – 563.30 | 562.55 (+3.6%) | Refused: against the daily trend, stop too close | moving stop | +0.85R | **Wrong** |
| NAUKRI (2) | 13:00 | BUY | 1,127.10 | 1,126.60 – 1,142.10 | 1,139.60 (+1.1%) | Refused: against the daily trend, profit too small for the risk, stop too close | target | +1.46R | **Wrong** |
| TMPV (4) | 13:00 | BUY | 244.45 | 243.50 – 245.00 | 244.65 (+0.1%) | Refused: against the daily trend, profit too small for the risk | close | -0.04R | Even |
| ADANIPOWER | 13:05 | BUY | 185.33 | 183.90 – 185.50 | 184.83 (-0.3%) | Refused: against the daily trend, day move already used up, profit too small for the risk, stop too close | stop | -1.35R | Right |
| AEROFLEX | 13:05 | BUY | 494.45 | 490.25 – 498.40 | 497.20 (+0.6%) | Refused: against the daily trend, profit too small for the risk, stop too close | stop | -1.19R | Right |
| JSWENERGY (2) | 13:05 | BUY | 486.25 | 482.05 – 486.65 | 486.40 (+0.0%) | Refused: against the daily trend, day move already used up, profit too small for the risk | close | -0.10R | Even |
| MANAPPURAM | 13:05 | BUY | 237.25 | 234.95 – 238.80 | 238.50 (+0.5%) | Refused: against the 15-min trend, against the daily trend, profit too small for the risk, wrong part of the day range | close | +0.30R | Even |
| NAM-INDIA (3) | 13:05 | BUY | 979.05 | 974.75 – 980.65 | 980.65 (+0.2%) | Refused: against the daily trend, profit too small for the risk, stop too close | close | +0.12R | Even |
| VOLTAS | 13:05 | BUY | 1,069.90 | 1,066.40 – 1,074.90 | 1,073.90 (+0.4%) | Refused: profit too small for the risk, wrong part of the day range | close | +0.21R | Even |
| 360ONE | 13:10 | BUY | 1,287.30 | 1,285.00 – 1,295.90 | 1,290.70 (+0.3%) | Refused: profit too small for the risk, stop too close | target | +0.67R | **Wrong** |
| CIPLA | 13:10 | BUY | 1,506.70 | 1,492.70 – 1,506.40 | 1,497.80 (-0.6%) | Refused: profit too small for the risk, stop too close | stop | -1.18R | Right |
| POWERGRID (2) | 13:10 | BUY | 270.35 | 268.40 – 272.00 | 271.90 (+0.6%) | Refused: stop too close | stop | -1.23R | Right |
| MEESHO (2) | 13:15 | BUY | 268.20 | 267.40 – 276.60 | 274.90 (+2.5%) | Refused: profit too small for the risk, stop too close, wrong part of the day range | moving stop | +0.39R | **Wrong** |
| TECHM (3) | 13:15 | SELL | 914.15 | 913.45 – 920.60 | 917.00 (+0.3%) | Refused: stop too close | stop | -1.72R | Right |
| ATHERENERG | 13:20 | BUY | 2,079.40 | 2,066.00 – 2,089.40 | 2,084.30 (+0.2%) | Order not filled | stop | -1.23R | Right |
| LUPIN (3) | 13:20 | BUY | 2,104.90 | 2,100.40 – 2,114.00 | 2,105.50 (+0.0%) | Refused: stop too close, wrong part of the day range | close | -0.26R | Right |
| ATOMBERG (4) | 13:25 | BUY | 171.60 | 170.75 – 174.23 | 173.03 (+0.8%) | Refused: profit too small for the risk, stop too close | target | +0.60R | **Wrong** |
| DHOOTTRANS | 13:25 | BUY | 1,852.50 | 1,849.00 – 1,863.90 | 1,853.50 (+0.1%) | Refused: profit too small for the risk, wrong part of the day range | close | +0.02R | Even |
| ASTRAMICRO | 13:30 | BUY | 1,871.00 | 1,860.30 – 1,872.50 | 1,869.50 (-0.1%) | Refused: profit too small for the risk | close | -0.05R | Even |
| KFINTECH (2) | 13:30 | SELL | 989.50 | 982.70 – 991.80 | 987.95 (-0.2%) | Refused: profit too small for the risk, stop too close | moving stop | +1.18R | **Wrong** |
| PAISALO | 13:30 | SELL | 70.73 | 70.50 – 71.39 | 70.51 (-0.3%) | Refused: profit too small for the risk, wrong side of the day average price | close | +0.63R | **Wrong** |
| PHOENIXLTD | 13:30 | SELL | 2,377.80 | 2,372.90 – 2,405.50 | 2,405.40 (+1.2%) | Refused: against NIFTY, against the daily trend, day move already used up, profit too small for the risk, quality too low, stop too close | stop | -1.27R | Right |
| SDE | 13:30 | SELL | 94.86 | 94.75 – 95.90 | 95.08 (+0.2%) | Refused: against NIFTY, entered too late, quality too low, stop too close | stop | -1.46R | Right |
| UNOMINDA | 13:30 | BUY | 1,401.70 | 1,397.70 – 1,410.00 | 1,408.10 (+0.5%) | Refused: profit too small for the risk, stop too close | close | +0.42R | **Wrong** |
| AUBANK (2) | 13:40 | BUY | 960.40 | 956.80 – 964.60 | 964.10 (+0.4%) | Refused: entered too late, profit too small for the risk, stop too close | target | +0.07R | Even |
| IDFCFIRSTB | 13:40 | SELL | 80.35 | 79.98 – 80.69 | 80.69 (+0.4%) | Refused: against the 15-min trend, entered too late, profit too small for the risk, stop too close | close | -0.89R | Right |
| INDIANB | 13:40 | BUY | 842.25 | 841.00 – 846.25 | 845.70 (+0.4%) | Refused: against the daily trend, day move already used up, profit too small for the risk, stop too close | target | +1.01R | **Wrong** |
| BANKINDIA | 13:45 | SELL | 159.30 | 158.70 – 159.67 | 159.61 (+0.2%) | Refused: profit too small for the risk, stop too close | close | -0.71R | Right |
| BHARTIARTL | 13:45 | BUY | 1,950.50 | 1,947.50 – 1,958.90 | 1,956.50 (+0.3%) | Refused: entered too late, profit too small for the risk, stop too close | target | +0.53R | **Wrong** |
| LUMAXTECH (2) | 13:45 | BUY | 2,804.80 | 2,798.80 – 2,880.00 | 2,868.00 (+2.3%) | Refused: profit too small for the risk | target | +0.34R | **Wrong** |
| TMCV | 13:45 | BUY | 384.05 | 383.95 – 388.70 | 388.10 (+1.1%) | Refused: against the daily trend, stop too close | moving stop | +0.89R | **Wrong** |
| V2RETAIL | 13:45 | SELL | 111.65 | 110.41 – 112.10 | 111.07 (-0.5%) | Refused: profit too small for the risk, quality too low | close | +0.07R | Even |
| PAYTM (2) | 13:50 | SELL | 1,678.50 | 1,678.30 – 1,699.80 | 1,698.90 (+1.2%) | Refused: stop too close | stop | -1.15R | Right |
| SBC | 13:50 | SELL | 65.57 | 65.25 – 66.55 | 65.93 (+0.5%) | Refused: against the 15-min trend, day move already used up, profit too small for the risk, stop too close, too jumpy, wrong part of the day range | stop | -1.17R | Right |
| CONCOR | 13:54 | SELL | 390.70 | 389.30 – 391.45 | 389.55 (-0.3%) | Refused: against NIFTY, profit too small for the risk, stop too close, wrong part of the day range | close | +0.18R | Even |
| MILEGEARS | 14:05 | BUY | 257.65 | 255.82 – 268.00 | 267.56 (+3.8%) | Refused: against the 15-min trend, too jumpy | target | +1.53R | **Wrong** |
| VAML | 14:05 | BUY | 347.55 | 346.20 – 348.00 | 347.55 (+0.0%) | Refused: against the daily trend, day move already used up, profit too small for the risk, stop too close | stop | -1.63R | Right |
| CARTRADE | 14:10 | BUY | 2,317.90 | 2,315.40 – 2,345.90 | 2,342.30 (+1.1%) | Refused: against the daily trend, entered too late, profit too small for the risk, quality too low | target | +1.89R | **Wrong** |
| NCC | 14:10 | SELL | 105.36 | 105.01 – 106.56 | 105.92 (+0.5%) | Refused: after 14:30, against NIFTY, day move already used up, profit too small for the risk, stop too close | moving stop | +0.36R | **Wrong** |
| PFC | 14:10 | BUY | 307.00 | 306.95 – 308.35 | 308.25 (+0.4%) | Refused: against the daily trend, day move already used up, profit too small for the risk, stop too close | close | +0.34R | **Wrong** |
| VMM | 14:10 | SELL | 83.42 | 83.38 – 84.23 | 84.18 (+0.9%) | Refused: after 14:30, stop too close | stop | -1.42R | Right |
| ZYDUSLIFE (4) | 14:10 | BUY | 1,290.30 | 1,290.00 – 1,296.00 | 1,294.50 (+0.3%) | Refused: profit too small for the risk, wrong part of the day range | close | +0.18R | Even |
| JYOTICNC | 14:15 | BUY | 1,229.00 | 1,208.60 – 1,234.70 | 1,231.00 (+0.2%) | Refused: after 14:30, price already past its target or stop, profit too small for the risk, stop too close | stop | -1.13R | Right |
| NH | 14:15 | BUY | 1,990.00 | 1,990.10 – 2,007.60 | 2,004.40 (+0.7%) | Refused: day move already used up, profit too small for the risk, stop too close | target | +1.07R | **Wrong** |
| SUNPHARMA (2) | 14:15 | BUY | 2,139.00 | 2,134.30 – 2,141.60 | 2,138.30 (-0.0%) | Refused: profit too small for the risk, stop too close | stop | -1.63R | Right |
| URBANCO | 14:15 | SELL | 201.89 | 201.59 – 205.90 | 205.82 (+1.9%) | Traded (real) | stop | -1.24R | **Loss** |
| DBL | 14:20 | BUY | 384.75 | 373.90 – 388.20 | 384.70 (-0.0%) | Refused: against the daily trend, day move already used up, profit too small for the risk, too jumpy | stop | -1.09R | Right |
| HONASA | 14:20 | SELL | 561.80 | 560.30 – 583.55 | 580.05 (+3.2%) | Refused: against NIFTY, against the daily trend, day move already used up, profit too small for the risk | stop | -1.13R | Right |
| JSWINFRA | 14:20 | BUY | 327.00 | 325.70 – 329.40 | 329.00 (+0.6%) | Refused: against the 15-min trend, stop too close, wrong part of the day range | stop | -1.40R | Right |
| KIRLOSENG | 14:20 | BUY | 1,575.00 | 1,563.00 – 1,575.00 | 1,569.40 (-0.4%) | Refused: against the daily trend, stop too close, wrong part of the day range | stop | -1.45R | Right |
| REDINGTON | 14:20 | BUY | 314.65 | 314.25 – 316.20 | 315.80 (+0.4%) | Refused: against the daily trend, day move already used up, entered too late, profit too small for the risk, stop too close | close | +0.50R | **Wrong** |
| LOTUSDEV | 14:25 | SELL | 177.08 | 175.00 – 179.00 | 175.08 (-1.1%) | Refused: price already past its target or stop, profit too small for the risk | target | +0.37R | **Wrong** |
| RUBICON | 14:25 | SELL | 2,102.50 | 2,090.50 – 2,138.30 | 2,126.70 (+1.2%) | Refused: after 14:30, against NIFTY, against the 15-min trend, against the daily trend, day move already used up, profit too small for the risk, too jumpy, wrong part of the day range | close | -0.72R | Right |
| ANANDRATHI | 14:30 | BUY | 2,483.70 | 2,482.00 – 2,489.00 | 2,485.90 (+0.1%) | Refused: after 14:30, profit too small for the risk, stop too close | close | -0.23R | Right |
| GRANULES | 14:30 | SELL | 809.70 | 808.50 – 811.40 | 811.00 (+0.2%) | Refused: after 14:30, profit too small for the risk, stop too close | close | -0.50R | Right |
| ICICIBANK | 14:30 | SELL | 1,622.70 | 1,618.80 – 1,624.00 | 1,623.50 (+0.0%) | Refused: after 14:30, against the daily trend, stop too close | target | +0.19R | Even |
| MFSL | 14:35 | SELL | 1,397.70 | 1,396.50 – 1,402.90 | 1,401.50 (+0.3%) | Refused: after 14:30, against the daily trend, day move already used up, profit too small for the risk, stop too close, wrong side of the day average price | close | -0.74R | Right |
| HDFCLIFE | 14:40 | BUY | 581.65 | 578.80 – 582.20 | 581.05 (-0.1%) | Refused: after 14:30, profit too small for the risk, quality too low, stop too close | close | -0.43R | Right |
| SAMMAANCAP | 14:40 | BUY | 117.84 | 117.50 – 118.08 | 117.90 (+0.1%) | Refused: after 14:30, stop too close | moving stop | +0.10R | Even |
