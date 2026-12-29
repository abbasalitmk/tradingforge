# Every stock the system found on 29 December 2026, checked against real prices

Prices: Upstox 1-minute candles. "R" is the money risked on a trade: with ₹200 at risk, `+1R` is ₹200 profit and `-1R` is ₹200 loss. Setup results are after charges.

## In short

- **Trades:** real account 3 trades, **`+₹498`**. Paper shares 9 trades, `+₹2,206`; paper F&O 2 trades, `+₹20,305` (one NIFTY put made `+₹22,237`).
- **Setups found:** 362 on 204 stocks. If every one had been traded, the average would have been `-0.22R` each. Refusing them was right on average.
- **Decisions on the 359 not traded:** 205 refusals right, 132 wrong (the setup would have made `+0.3R` or more), 22 about even. The missed winners add up to `+139R`, the avoided losers to `-222R`.
- **The market fell** (NIFTY 25,401 at the open, about 25,160 at 15:00). Sell setups averaged `+0.11R`, buy setups `-0.54R`.

## The trades

| Trade | Real | Paper | What happened |
|---|---|---|---|
| BANDHANBNK sell, 09:30 | `+₹449` | `+₹4,506` | Target reached at 12:43 |
| SONACOMS buy, 09:35 | `-₹72` | `-₹742` | Went nowhere; closed at 15:05 |
| APOLLOPIPE buy, 10:52 | `+₹121` | `+₹1,548` | Moving stop closed it after 3 minutes; the stock then fell below the entry |
| GODREJPROP sell, 10:20 | no money left | `+₹1,651` | Claude said yes; closed at 15:05 |
| BDL sell, 09:30 | refused | `+₹1,842` | Claude not sure |
| GROWW buy, 10:15 | refused | `+₹1,239` | Claude not sure; the target was reached later |
| EDELWEISS sell, 10:15 | refused | `-₹2,067` | Claude not sure; stop hit |
| IIFL sell, 11:35 | refused | `-₹2,627` | Claude not sure; stop hit |
| MILEGEARS buy, 10:15 | refused | `-₹3,145` | Claude not sure; stop hit |

## Claude's decisions on setups that passed every rule

| Claude said | Setups | Result of the setups |
|---|---|---|
| Yes (CONFIRM) | BANDHANBNK `+1.8R`, GODREJPROP `+1.1R`, 360ONE `+0.7R`, SONACOMS `-0.3R`, APOLLOPIPE `-0.6R`, TMCV `-0.8R` | **`+0.3R` average** |
| Not sure (CAUTION) | GROWW `+1.8R`, BDL `+1.2R`, MILEGEARS `-1.0R`, IIFL `-1.1R`, HDFCLIFE `-1.1R`, EDELWEISS `-1.1R` | **`-0.2R` average** |

APOLLOPIPE is shown without the moving stop, which turned it into a profit. Claude was wrong on GROWW and BDL and right on four. Paper trades without Claude and took five of these six; together they lost ₹4,757.

Claude also looked at 40 setups to find a better price. It refused 39; they would have made `-0.39R` on average. Its one plan, IRFC, was right (`+1.2R`), but the price missed the order.

## Refused by a rule, and the stock then moved a lot

| Stock | Found | Side | Moved our way afterwards | Result | Why refused |
|---|---|---|---|---|---|
| BAJAJHCARE | 14:15 | Buy | +6.0% | `+2.0R` | Against the NIFTY, too jumpy, day's move used up, low quality |
| ONESOURCE | 09:29 | Buy | +3.5% | `+1.4R` | Against the daily and 15-minute trend, entered too late |
| ASHOKLEY | 10:45 | Sell | +3.0% | `+1.5R` | NIFTY flat, low quality, profit too small for the risk |
| HUBTOWN | 13:30 | Buy | +2.9% | `+1.9R` | Against the NIFTY, too jumpy, day's move used up |
| JYOTHYLAB | 12:20 | Sell | +2.9% | `+1.0R` | Entered too late, too jumpy |
| INDIANB | 09:35 | Sell | +2.7% | `+0.9R` | Stop too close |
| MOTILALOFS | 13:25 | Buy | +2.7% | `+1.3R` | Against the 15-minute trend, stop too close |
| FRACTAL | 12:45 | Buy | +2.4% | `+1.9R` | Day's move used up, profit too small for the risk |
| V2RETAIL | 12:05 | Sell | +2.4% | `+1.7R` | `VWAP_PULLBACK` is switched off |

## Should a rule be loosened? Tested on 115 sessions: no

For every rule, the setups that **only this rule** stopped, after charges, before Claude. A rule is wrong only if its row is clearly positive in both periods. None is.

| Rule | June – September | October – December |
|---|---|---|
| Stop too close | `-0.28R` (2,431) | `-0.23R` (1,554) |
| Profit too small for the risk | `-0.14R` (2,463) | `-0.09R` (1,914) |
| Against the daily trend | `0.00R` (125) | `-0.35R` (50) |
| NIFTY, setup not strong enough for the exception | `-0.10R` (94) | `+0.17R` (75) |
| Quality too low | `-0.03R` (36) | `-0.38R` (42) |
| Against the 15-minute trend | `-0.37R` (60) | `+0.01R` (39) |
| *Passed every rule, for comparison* | `-0.19R` (1,005) | `-0.08R` (884) |

Also tested on the setups that passed: hour of entry, stop size, target size, quality, and the moving stop against a fixed target (`-0.18R` / `-0.10R` against `-0.19R` / `-0.08R`). No group made money clearly in both periods.

## The scan

69 liquid stocks moved 3% or more after 09:30; 68 of them were on the scan list. For 36 no strategy gave a signal at all, 3 had one only in the wrong direction, 30 had a right one. As on 28 December: the scan finds the stocks, the strategies are the weak part.

The new start at 09:15 worked: about 130 stocks had joined by 09:19 (on 28 December none before 09:20), and their first candles were complete by 09:22.

## What was changed

1. **A waiting order no longer blocks the money of a new trade (real account).** 360ONE waited from 10:00 to 10:45, never filled, and held a third of the money; GODREJPROP was refused at 10:20. Now, when a trade that passed everything finds less than half a share of the money free, the order that has waited longest (15 minutes or more, nothing filled) is cancelled for it. With money free, every order keeps its full wait. **It would not have earned more today:** GODREJPROP would have made about ₹135, but its money would then have been missing for APOLLOPIPE (`+₹121`).
2. **The dashboard says when the money is used up,** with the amounts, instead of "QTY_BELOW_ONE — bound by margin".

**Tested and not changed:** a shorter wait for all orders. In the replay, fills after 15 minutes lost (`-0.2R` to `-0.3R`), but the 4 real paper ones all won (`+1.1R`). The two disagree.

## Every stock

One line per stock: the setup that came closest to a trade. A number after the name means several setups. "Result" is what the setup made, or would have made, up to 15:05 with its own stop and target, after charges. "Wrong" means a refused setup that would have made `+0.3R` or more.

| Stock | Found | Side | Price then | Lowest – highest after | Price at 15:05 | Decision and reasons | Ended at | Result | Decision was |
|---|---|---|---|---|---|---|---|---|---|
| POWERGRID | 09:21 | SELL | 267.15 | 266.00 – 268.75 | 266.85 (-0.1%) | Refused: against the 15-min trend, against the daily trend, entered too late, profit too small for the risk, stop too close, before 09:25 | stop | -1.20R | Right |
| MOTHERSON (2) | 09:22 | BUY | 166.71 | 166.11 – 170.40 | 166.42 (-0.2%) | Refused: against the 15-min trend, entered too late, profit too small for the risk | target | +0.45R | **Wrong** |
| JIOFIN (2) | 09:25 | SELL | 202.50 | 200.38 – 203.75 | 200.91 (-0.8%) | Refused: against the 15-min trend, stop too close | stop | -1.16R | Right |
| MKJEWELS | 09:25 | BUY | 203.95 | 191.10 – 206.95 | 200.69 (-1.6%) | Refused: NIFTY flat, profit too small for the risk | stop | -1.02R | Right |
| CHENNPETRO | 09:29 | SELL | 1,130.30 | 1,122.10 – 1,149.90 | 1,123.50 (-0.6%) | Refused: against the 15-min trend, entered too late, NIFTY flat, quality too low, profit too small for the risk | stop | -1.10R | Right |
| BDL (3) | 09:30 | SELL | 1,089.40 | 1,071.00 – 1,098.00 | 1,071.90 (-1.6%) | Refused: price climbed back above the day average during the check; Claude: CAUTION | close | +1.21R | **Wrong** |
| BPCL (5) | 09:30 | SELL | 291.75 | 289.00 – 292.20 | 289.80 (-0.7%) | Refused: NIFTY flat, wrong side of the day average price, profit too small for the risk, stop too close | target | +0.69R | **Wrong** |
| BANDHANBNK (3) | 09:30 | SELL | 148.79 | 143.16 – 149.22 | 144.56 (-2.8%) | Traded | target | +1.75R | Right (profit) |
| VEDL (3) | 09:30 | BUY | 223.61 | 222.41 – 225.32 | 222.68 (-0.4%) | Refused: against the daily trend, price already past its target or stop, stop too close | target | +1.02R | **Wrong** |
| HDFCLIFE (2) | 09:35 | BUY | 591.70 | 581.35 – 592.75 | 584.20 (-1.3%) | Refused: Claude not sure; Claude: CAUTION | stop | -1.11R | Right |
| ETERNAL (2) | 09:35 | BUY | 412.95 | 407.00 – 413.50 | 409.85 (-0.8%) | Refused: against the 15-min trend, entered too late, stop too close | stop | -1.14R | Right |
| SONACOMS (2) | 09:35 | BUY | 1,007.55 | 1,001.50 – 1,016.45 | 1,007.50 (-0.0%) | Traded | close | -0.35R | **Wrong (loss)** |
| TIMETECHNO (2) | 09:35 | BUY | 209.67 | 207.75 – 214.19 | 208.22 (-0.7%) | Refused: against the 15-min trend; Claude: CONFIRM | close | -0.84R | Right |
| MFSL (2) | 09:35 | BUY | 1,429.10 | 1,406.00 – 1,436.70 | 1,409.50 (-1.4%) | Refused: against the 15-min trend, entered too late, profit too small for the risk | target | +2.05R | **Wrong** |
| INDIANB (2) | 09:35 | SELL | 862.85 | 839.45 – 867.15 | 842.50 (-2.4%) | Refused: stop too close | target | +0.89R | **Wrong** |
| ABCAPITAL | 09:35 | BUY | 406.45 | 400.95 – 406.80 | 401.05 (-1.3%) | Refused: entered too late, profit too small for the risk | stop | -1.09R | Right |
| SUNPHARMA (5) | 09:40 | BUY | 2,162.90 | 2,152.50 – 2,177.00 | 2,154.40 (-0.4%) | Refused: against the 15-min trend, stop too close | stop | -1.43R | Right |
| HDFCBANK (3) | 09:40 | BUY | 861.00 | 845.20 – 862.80 | 847.35 (-1.6%) | Refused: against the 15-min trend, stop too close | stop | -1.14R | Right |
| POLICYBZR (3) | 09:40 | BUY | 1,253.10 | 1,237.50 – 1,261.80 | 1,240.20 (-1.0%) | Refused: against the 15-min trend, stop too close | stop | -1.20R | Right |
| IOC (2) | 09:45 | BUY | 147.25 | 146.54 – 147.58 | 147.00 (-0.2%) | Refused: quality too low, stop too close | stop | -1.57R | Right |
| APPLCONTNR (3) | 09:45 | BUY | 923.85 | 871.00 – 924.80 | 876.00 (-5.2%) | Refused: NIFTY flat; Claude: CAUTION | stop | -1.02R | Right |
| AUROPHARMA (3) | 09:45 | BUY | 1,942.80 | 1,933.70 – 1,955.30 | 1,936.50 (-0.3%) | Refused: profit too small for the risk; Claude on a better price: REJECT | close | -0.44R | Right |
| MOTILALOFS (4) | 09:45 | BUY | 1,298.70 | 1,283.30 – 1,327.30 | 1,315.50 (+1.3%) | Refused: against the 15-min trend, NIFTY flat, stop too close | stop | -1.85R | Right |
| ITC (2) | 09:50 | BUY | 298.50 | 296.20 – 298.90 | 297.70 (-0.3%) | Refused: stop too close; Claude on a better price: REJECT | stop | -1.41R | Right |
| AUBANK (2) | 09:50 | BUY | 962.40 | 951.60 – 962.70 | 953.00 (-1.0%) | Refused: against the 15-min trend, breakout failed, profit too small for the risk; Claude: CONFIRM | stop | -1.10R | Right |
| PIDILITIND | 09:50 | BUY | 1,597.50 | 1,576.30 – 1,599.50 | 1,581.20 (-1.0%) | Refused: NIFTY flat, quality too low, profit too small for the risk, stop too close | target | +0.11R | About even |
| EXIDEIND (3) | 09:54 | BUY | 416.00 | 402.60 – 416.10 | 410.05 (-1.4%) | Refused: against the 15-min trend, profit too small for the risk, stop too close | stop | -1.28R | Right |
| INCRDFIN (2) | 09:55 | BUY | 151.12 | 141.50 – 153.00 | 143.37 (-5.1%) | Refused: against the 15-min trend, stop too close; Claude: CAUTION | stop | -1.09R | Right |
| JSWSTEEL (2) | 09:55 | BUY | 1,308.60 | 1,298.90 – 1,310.60 | 1,304.30 (-0.3%) | Refused: breakout failed, profit too small for the risk | stop | -1.11R | Right |
| TATAPOWER | 10:00 | BUY | 316.55 | 313.75 – 316.85 | 314.30 (-0.7%) | Refused: against the daily trend, profit too small for the risk; Claude: CAUTION | stop | -1.11R | Right |
| 360ONE (2) | 10:00 | BUY | 1,275.50 | 1,270.00 – 1,291.20 | 1,286.70 (+0.9%) | Order placed, price never came; Claude: CONFIRM | close | +0.74R | **Wrong** |
| TATACONSUM | 10:00 | SELL | 1,070.00 | 1,065.60 – 1,092.80 | 1,087.70 (+1.7%) | Refused: NIFTY flat, day move already used up, quality too low, profit too small for the risk, stale: signalling for 30 min (max 20) — waiti | stop | -1.10R | Right |
| TATASTEEL (2) | 10:00 | BUY | 158.41 | 156.85 – 159.06 | 157.07 (-0.8%) | Refused: against the daily trend, stop too close | stop | -1.17R | Right |
| CROMPTON (2) | 10:05 | BUY | 217.43 | 216.80 – 221.20 | 219.43 (+0.9%) | Refused: entered too late, profit too small for the risk, stop too close | target | +1.41R | **Wrong** |
| EDELWEISS | 10:10 | SELL | 111.03 | 108.60 – 111.88 | 108.61 (-2.2%) | Refused: Claude not sure; Claude: CAUTION | stop | -1.11R | Right |
| ASTERDM (3) | 10:15 | BUY | 881.25 | 865.45 – 893.90 | 869.25 (-1.4%) | Refused: entered too late, profit too small for the risk, stop too close | target | +1.45R | **Wrong** |
| GROWW (4) | 10:15 | BUY | 243.27 | 243.05 – 247.00 | 244.99 (+0.7%) | Refused: Claude not sure; Claude: CAUTION | target | +1.78R | **Wrong** |
| CARTRADE (3) | 10:15 | BUY | 2,338.50 | 2,316.10 – 2,380.00 | 2,325.80 (-0.5%) | Refused: against the daily trend, entered too late, profit too small for the risk | stop | -1.17R | Right |
| NYKAA (2) | 10:15 | SELL | 375.20 | 370.80 – 376.15 | 371.35 (-1.0%) | Refused: against the daily trend, NIFTY flat, stop too close; Claude: CAUTION | close | +1.05R | **Wrong** |
| MILEGEARS | 10:15 | BUY | 265.96 | 254.70 – 269.80 | 260.62 (-2.0%) | Refused: Claude not sure; Claude: CAUTION | stop | -1.04R | Right |
| AEGISLOG (3) | 10:15 | BUY | 1,584.60 | 1,566.00 – 1,598.00 | 1,568.00 (-1.0%) | Refused: stop too close | stop | -1.17R | Right |
| FEDERALBNK (4) | 10:20 | SELL | 338.55 | 334.50 – 338.90 | 334.75 (-1.1%) | Refused: entered too late, profit too small for the risk | target | +1.59R | **Wrong** |
| TENNIND | 10:20 | SELL | 509.35 | 509.00 – 519.40 | 514.20 (+1.0%) | Refused: against the daily trend, wrong side of the day average price, profit too small for the risk, strategy switched off | stop | -1.07R | Right |
| TEJASNET | 10:20 | SELL | 398.05 | 397.50 – 401.00 | 399.90 (+0.5%) | Refused: against the 15-min trend, breakout failed, profit too small for the risk | close | -0.46R | Right |
| GODREJPROP | 10:20 | SELL | 1,756.00 | 1,734.00 – 1,758.40 | 1,737.80 (-1.0%) | Refused: no money left (Claude had said yes); Claude: CONFIRM | close | +1.05R | **Wrong** |
| LICHSGFIN | 10:25 | SELL | 557.40 | 555.80 – 561.75 | 556.75 (-0.1%) | Refused: against the 15-min trend, entered too late, profit too small for the risk, stop too close | close | +0.12R | About even |
| VAML | 10:25 | SELL | 340.75 | 336.50 – 342.05 | 340.80 (+0.0%) | Refused: stop too close, strategy switched off, wrong side of the day average price | target | +1.84R | **Wrong** |
| KFINTECH (2) | 10:25 | BUY | 983.75 | 979.30 – 988.95 | 986.50 (+0.3%) | Refused: against the 15-min trend, breakout failed | close | +0.11R | About even |
| GODREJCP | 10:30 | SELL | 840.65 | 835.90 – 845.05 | 837.95 (-0.3%) | Refused: stop too close | close | +0.31R | **Wrong** |
| ENCUBE | 10:30 | BUY | 1,115.90 | 1,082.00 – 1,116.80 | 1,085.05 (-2.8%) | Refused: profit too small for the risk | stop | -1.04R | Right |
| NAUKRI | 10:30 | BUY | 1,153.50 | 1,127.10 – 1,157.00 | 1,128.20 (-2.2%) | Refused: stop too close, strategy switched off, wrong side of the day average price | stop | -1.16R | Right |
| MANAPPURAM | 10:30 | SELL | 250.05 | 245.10 – 253.90 | 245.90 (-1.7%) | Refused: NIFTY flat, wrong side of the day average price, profit too small for the risk, strategy switched off | stop | -1.09R | Right |
| KRISHANA (2) | 10:30 | BUY | 254.82 | 252.56 – 259.00 | 258.97 (+1.6%) | Refused: stop too close, strategy switched off, wrong side of the day average price | stop | -1.21R | Right |
| TCS | 10:30 | BUY | 2,488.00 | 2,444.90 – 2,496.00 | 2,450.50 (-1.5%) | Refused: profit too small for the risk, stop too close, strategy switched off, wrong side of the day average price | target | +0.08R | About even |
| INDUSTOWER (2) | 10:35 | SELL | 357.75 | 354.75 – 358.20 | 355.75 (-0.6%) | Refused: entered too late, profit too small for the risk | close | +0.79R | **Wrong** |
| TFCILTD (2) | 10:35 | SELL | 157.39 | 150.37 – 162.00 | 155.68 (-1.1%) | Refused: profit too small for the risk | stop | -1.04R | Right |
| SAILIFE (3) | 10:40 | BUY | 2,258.00 | 2,209.90 – 2,260.80 | 2,240.80 (-0.8%) | Refused: stop too close | stop | -1.20R | Right |
| ASHOKLEY | 10:45 | SELL | 138.43 | 134.27 – 138.43 | 134.56 (-2.8%) | Refused: NIFTY flat, quality too low, profit too small for the risk | target | +1.49R | **Wrong** |
| TMCV (2) | 10:45 | SELL | 390.45 | 390.30 – 393.30 | 393.20 (+0.7%) | Refused: no money left (Claude had said yes); Claude: CONFIRM | close | -0.75R | Right |
| PAISALO | 10:45 | BUY | 71.82 | 71.33 – 72.80 | 71.44 (-0.5%) | Refused: against the daily trend, NIFTY flat, profit too small for the risk; Claude: CAUTION | close | -0.24R | Right |
| CANBK | 10:45 | BUY | 122.30 | 120.62 – 122.33 | 120.65 (-1.3%) | Refused: price already past its target or stop, stop too close; Claude on a better price: REJECT | stop | -1.32R | Right |
| APOLLOPIPE (3) | 10:50 | BUY | 432.85 | 426.15 – 442.55 | 427.55 (-1.2%) | Traded | close | +0.46R | Right (profit) |
| BEML (3) | 10:55 | BUY | 2,422.60 | 2,393.80 – 2,427.00 | 2,423.30 (+0.0%) | Refused: profit too small for the risk | stop | -1.08R | Right |
| SBC (2) | 10:55 | BUY | 78.65 | 78.50 – 79.35 | 78.69 (+0.1%) | Refused: entered too late, profit too small for the risk, strategy switched off, wrong side of the day average price | target | +1.12R | **Wrong** |
| BHARATFORG | 10:55 | BUY | 1,867.50 | 1,830.70 – 1,867.90 | 1,834.30 (-1.8%) | Refused: against the 15-min trend, stop too close | stop | -1.38R | Right |
| CAMS | 10:55 | SELL | 700.90 | 694.40 – 701.05 | 697.90 (-0.4%) | Refused: NIFTY flat, profit too small for the risk, stop too close, strategy switched off, wrong side of the day average price | target | +0.51R | **Wrong** |
| TECHM (3) | 11:00 | SELL | 896.70 | 891.25 – 900.45 | 894.80 (-0.2%) | Refused: stop too close | close | -0.10R | Right |
| MAHACOAL | 11:00 | BUY | 131.42 | 130.92 – 131.50 | 131.05 (-0.3%) | Refused: stop too close | stop | -1.34R | Right |
| INDUSINDBK (3) | 11:00 | BUY | 1,001.10 | 989.15 – 1,001.45 | 991.00 (-1.0%) | Refused: quality too low, stop too close | stop | -1.32R | Right |
| HYUNDAI | 11:00 | SELL | 1,819.50 | 1,788.20 – 1,819.70 | 1,814.10 (-0.3%) | Refused: stop too close | target | +1.67R | **Wrong** |
| DLF | 11:05 | SELL | 781.55 | 776.30 – 783.10 | 779.70 (-0.2%) | Refused: profit too small for the risk, stop too close, strategy switched off, wrong side of the day average price | stop | -1.29R | Right |
| SUDEEPPHRM | 11:05 | SELL | 1,547.90 | 1,515.00 – 1,552.60 | 1,530.30 (-1.1%) | Refused: against the daily trend, profit too small for the risk; Claude: CAUTION | close | +0.54R | **Wrong** |
| RELIANCE (3) | 11:05 | SELL | 1,219.80 | 1,212.80 – 1,222.30 | 1,217.60 (-0.2%) | Refused: NIFTY flat, quality too low, stop too close | target | +1.50R | **Wrong** |
| AGARWALEYE | 11:05 | BUY | 599.30 | 591.20 – 603.10 | 593.20 (-1.0%) | Refused: no room left today, profit too small for the risk, stop too close, strategy switched off, wrong side of the day average price | stop | -1.13R | Right |
| ZYDUSLIFE (2) | 11:10 | BUY | 1,303.20 | 1,296.50 – 1,311.40 | 1,301.10 (-0.2%) | Refused: entered too late, profit too small for the risk | close | -0.38R | Right |
| HDFCAMC | 11:10 | BUY | 2,657.60 | 2,650.00 – 2,671.50 | 2,653.00 (-0.2%) | Refused: stop too close, strategy switched off, wrong side of the day average price | target | +0.83R | **Wrong** |
| KOTAKBANK (3) | 11:10 | BUY | 518.45 | 512.10 – 518.65 | 513.20 (-1.0%) | Refused: stop too close | stop | -1.36R | Right |
| ADANIPOWER | 11:10 | SELL | 186.90 | 185.50 – 187.44 | 185.70 (-0.6%) | Refused: stop too close | close | +0.74R | **Wrong** |
| CGCL (2) | 11:10 | SELL | 214.79 | 212.16 – 218.96 | 216.79 (+0.9%) | Refused: against the 15-min trend, entered too late, NIFTY flat, profit too small for the risk; Claude: REJECT | stop | -1.07R | Right |
| IRFC (2) | 11:15 | SELL | 76.06 | 75.10 – 76.14 | 75.26 (-1.1%) | Order placed, price never came; Claude: CONFIRM | target | +1.20R | **Wrong** |
| APLAPOLLO | 11:15 | SELL | 1,588.80 | 1,579.40 – 1,590.50 | 1,580.50 (-0.5%) | Refused: entered too late, NIFTY flat, quality too low, profit too small for the risk, stop too close | target | +0.90R | **Wrong** |
| PETRONET (3) | 11:15 | SELL | 339.50 | 338.15 – 340.75 | 340.50 (+0.3%) | Refused: against the daily trend, entered too late, profit too small for the risk, stop too close | stop | -1.28R | Right |
| WABAG | 11:20 | BUY | 1,831.60 | 1,822.00 – 1,840.00 | 1,828.10 (-0.2%) | Refused: against the daily trend, stop too close, strategy switched off, wrong side of the day average price | stop | -1.33R | Right |
| LAURUSLABS (3) | 11:25 | BUY | 2,864.70 | 2,850.10 – 2,872.80 | 2,858.00 (-0.2%) | Refused: stop too close | close | -0.59R | Right |
| VMM (2) | 11:25 | BUY | 84.70 | 84.30 – 85.79 | 85.72 (+1.2%) | Refused: against the daily trend, entered too late, profit too small for the risk | target | +0.88R | **Wrong** |
| AETHER (2) | 11:29 | BUY | 2,093.90 | 2,085.50 – 2,107.10 | 2,089.90 (-0.2%) | Refused: against NIFTY, quality too low | close | -0.27R | Right |
| NTPC (2) | 11:30 | SELL | 315.50 | 314.05 – 316.05 | 314.30 (-0.4%) | Refused: profit too small for the risk; Claude on a better price: REJECT | close | +0.34R | **Wrong** |
| FORTIS (2) | 11:30 | BUY | 925.85 | 916.35 – 927.50 | 922.15 (-0.4%) | Refused: profit too small for the risk, stop too close | stop | -1.12R | Right |
| SHRIRAMFIN (2) | 11:30 | SELL | 857.65 | 846.90 – 859.65 | 847.45 (-1.2%) | Refused: stop too close; Claude on a better price: REJECT | target | +1.80R | **Wrong** |
| IIFL | 11:35 | SELL | 480.20 | 475.35 – 492.60 | 489.00 (+1.8%) | Refused: Claude not sure; Claude: CAUTION; Claude on a better price: REJECT | stop | -1.10R | Right |
| ICICIGI | 11:35 | BUY | 1,685.00 | 1,680.80 – 1,689.00 | 1,682.10 (-0.2%) | Refused: stop too close | close | -0.57R | Right |
| ASIANPAINT (2) | 11:45 | SELL | 2,454.40 | 2,436.80 – 2,462.30 | 2,439.00 (-0.6%) | Refused: stop too close; Claude on a better price: REJECT | stop | -1.38R | Right |
| HUDCO (2) | 11:45 | BUY | 154.33 | 153.06 – 155.80 | 153.88 (-0.3%) | Refused: against the daily trend, too jumpy, day move already used up, profit too small for the risk | close | -0.29R | Right |
| SVATANTRA | 11:55 | SELL | 110.06 | 108.00 – 110.10 | 108.05 (-1.8%) | Refused: profit too small for the risk, stop too close | target | +1.67R | **Wrong** |
| MEESHO (2) | 11:55 | SELL | 267.60 | 264.20 – 267.85 | 264.85 (-1.0%) | Refused: against the daily trend, stop too close | target | +1.62R | **Wrong** |
| BANKBARODA (2) | 12:00 | BUY | 290.05 | 288.45 – 290.65 | 288.65 (-0.5%) | Refused: stop too close; Claude on a better price: REJECT | stop | -1.48R | Right |
| KAYNES (2) | 12:00 | BUY | 2,663.00 | 2,594.50 – 2,673.50 | 2,600.00 (-2.4%) | Refused: against the 15-min trend, stop too close | stop | -1.25R | Right |
| UPL (5) | 12:05 | SELL | 484.80 | 478.75 – 484.80 | 479.30 (-1.1%) | Refused: profit too small for the risk, stop too close; Claude on a better price: REJECT | target | +0.37R | **Wrong** |
| V2RETAIL (2) | 12:05 | SELL | 118.12 | 115.30 – 118.39 | 115.41 (-2.3%) | Refused: strategy switched off, wrong side of the day average price | target | +1.69R | **Wrong** |
| JSWENERGY (3) | 12:05 | BUY | 477.90 | 475.80 – 481.55 | 480.05 (+0.4%) | Refused: against the daily trend, stop too close | stop | -1.21R | Right |
| LT | 12:05 | SELL | 4,193.90 | 4,167.00 – 4,194.80 | 4,175.00 (-0.5%) | Refused: against the daily trend, entered too late, profit too small for the risk, stop too close, price above ₹3,000 | target | +1.43R | **Wrong** |
| WIPRO (2) | 12:10 | SELL | 181.79 | 181.50 – 182.47 | 182.22 (+0.2%) | Refused: against the 15-min trend, stop too close | stop | -1.29R | Right |
| BHEL (3) | 12:15 | BUY | 455.70 | 449.80 – 456.95 | 450.65 (-1.1%) | Refused: entered too late, profit too small for the risk, stop too close | target | +0.32R | **Wrong** |
| SBILIFE | 12:15 | BUY | 1,728.80 | 1,712.60 – 1,729.20 | 1,715.30 (-0.8%) | Refused: quality too low, stop too close | stop | -1.47R | Right |
| SHADOWFAX | 12:15 | BUY | 320.65 | 320.30 – 324.45 | 323.85 (+1.0%) | Refused: no room left today, profit too small for the risk | close | +0.62R | **Wrong** |
| JPL (3) | 12:15 | BUY | 1,373.60 | 1,370.80 – 1,376.90 | 1,372.60 (-0.1%) | Refused: entered too late, profit too small for the risk, stop too close | target | +0.26R | About even |
| HINDUNILVR (2) | 12:15 | BUY | 2,144.40 | 2,133.60 – 2,152.90 | 2,138.90 (-0.3%) | Refused: profit too small for the risk, stop too close | close | -0.58R | Right |
| JYOTHYLAB (2) | 12:20 | SELL | 203.70 | 197.80 – 204.00 | 199.00 (-2.3%) | Refused: wrong side of the day average price, too jumpy, profit too small for the risk | target | +1.03R | **Wrong** |
| OIL | 12:20 | BUY | 423.05 | 421.95 – 425.00 | 424.35 (+0.3%) | Refused: against the daily trend, entered too late, against NIFTY, profit too small for the risk, stop too close, strategy switched off, wrong side of the day average price | target | -0.04R | Right |
| ADANIENT | 12:25 | SELL | 2,253.30 | 2,237.90 – 2,255.10 | 2,240.30 (-0.6%) | Refused: profit too small for the risk, stop too close; Claude on a better price: REJECT | target | +0.65R | **Wrong** |
| CDSL | 12:25 | SELL | 1,331.70 | 1,324.00 – 1,332.60 | 1,325.40 (-0.5%) | Refused: stop too close; Claude on a better price: REJECT | close | +1.61R | **Wrong** |
| BHARTIARTL | 12:25 | SELL | 1,930.50 | 1,929.00 – 1,950.80 | 1,946.90 (+0.8%) | Refused: quality too low, profit too small for the risk, stop too close | stop | -1.62R | Right |
| AZAD | 12:25 | SELL | 2,648.10 | 2,601.80 – 2,651.00 | 2,601.80 (-1.7%) | Refused: entered too late, quality too low, profit too small for the risk | target | +1.19R | **Wrong** |
| HCLTECH | 12:25 | SELL | 1,393.20 | 1,384.90 – 1,401.90 | 1,390.40 (-0.2%) | Refused: entered too late, quality too low, profit too small for the risk, stop too close | stop | -1.20R | Right |
| CIPLA (3) | 12:30 | SELL | 1,523.30 | 1,509.50 – 1,524.00 | 1,510.70 (-0.8%) | Refused: against the daily trend, no room left today, quality too low, profit too small for the risk, stop too close | close | +0.91R | **Wrong** |
| LICI | 12:30 | SELL | 400.10 | 399.40 – 403.05 | 400.95 (+0.2%) | Refused: stop too close; Claude on a better price: REJECT | stop | -1.21R | Right |
| INFY (3) | 12:30 | SELL | 1,080.40 | 1,077.10 – 1,083.40 | 1,080.60 (+0.0%) | Refused: quality too low, stop too close | stop | -1.58R | Right |
| RENTOMOJO | 12:30 | BUY | 663.60 | 654.60 – 683.50 | 675.40 (+1.8%) | Refused: wrong side of the day average price, profit too small for the risk | target | +0.71R | **Wrong** |
| HINDALCO | 12:30 | BUY | 906.05 | 900.00 – 908.80 | 901.75 (-0.5%) | Refused: against the 15-min trend, entered too late, profit too small for the risk, stop too close | stop | -1.50R | Right |
| AMBUJACEM (3) | 12:30 | SELL | 328.35 | 325.05 – 330.00 | 326.45 (-0.6%) | Refused: quality too low, profit too small for the risk | target | +0.75R | **Wrong** |
| CYIENT | 12:30 | SELL | 1,382.50 | 1,381.00 – 1,395.00 | 1,390.10 (+0.5%) | Refused: stop too close, stale: signalling for 30 min (max 20) — waiti; Claude on a better price: REJECT | stop | -1.14R | Right |
| SHARDAMOTR | 12:30 | SELL | 1,190.80 | 1,156.90 – 1,203.80 | 1,172.00 (-1.6%) | Refused: against the daily trend, wrong side of the day average price, price already past its target or stop, profit too small for the risk, after 14:30; Claude: CAUTION | target | +0.55R | **Wrong** |
| AXISBANK (2) | 12:35 | SELL | 1,398.10 | 1,388.00 – 1,399.60 | 1,388.40 (-0.7%) | Refused: quality too low, profit too small for the risk, stop too close | target | +0.61R | **Wrong** |
| JAINREC (2) | 12:35 | BUY | 309.80 | 298.60 – 310.50 | 298.90 (-3.5%) | Refused: day move already used up, profit too small for the risk, stop too close | stop | -1.12R | Right |
| ENGINERSIN (3) | 12:40 | BUY | 344.35 | 341.85 – 344.50 | 343.85 (-0.1%) | Refused: profit too small for the risk, stop too close | stop | -1.28R | Right |
| PARAGMILK (2) | 12:40 | BUY | 360.25 | 351.80 – 361.00 | 352.65 (-2.1%) | Refused: no room left today, profit too small for the risk, stop too close | target | +1.74R | **Wrong** |
| ADANIPORTS | 12:40 | SELL | 1,821.90 | 1,815.20 – 1,822.80 | 1,816.50 (-0.3%) | Refused: quality too low, stop too close | target | +0.53R | **Wrong** |
| HINDZINC | 12:40 | BUY | 525.25 | 524.00 – 528.00 | 524.55 (-0.1%) | Refused: entered too late, quality too low, profit too small for the risk, stop too close | stop | -2.05R | Right |
| SHILPAMED (2) | 12:45 | SELL | 998.25 | 986.05 – 1,004.45 | 989.40 (-0.9%) | Refused: against the daily trend, wrong part of the day range, stop too close | close | +0.69R | **Wrong** |
| FRACTAL | 12:45 | BUY | 836.85 | 836.15 – 856.80 | 851.95 (+1.8%) | Refused: day move already used up, profit too small for the risk | target | +1.89R | **Wrong** |
| MPHASIS | 12:45 | BUY | 2,272.50 | 2,247.70 – 2,275.00 | 2,255.00 (-0.8%) | Refused: against the daily trend, against NIFTY, profit too small for the risk, stop too close | stop | -1.15R | Right |
| PATANJALI | 12:50 | SELL | 291.90 | 291.10 – 294.30 | 291.85 (-0.0%) | Refused: stop too close; Claude on a better price: REJECT | stop | -1.48R | Right |
| PHOENIXLTD (2) | 12:55 | BUY | 2,357.70 | 2,349.60 – 2,362.30 | 2,355.30 (-0.1%) | Refused: entered too late, profit too small for the risk | close | -0.04R | Right |
| ADANIENSOL (2) | 12:55 | SELL | 1,252.00 | 1,245.80 – 1,253.40 | 1,248.60 (-0.3%) | Refused: stop too close; Claude on a better price: REJECT | close | +0.32R | **Wrong** |
| TATACAP | 12:55 | BUY | 344.00 | 344.00 – 346.60 | 344.25 (+0.1%) | Refused: no room left today, profit too small for the risk, stop too close | target | +1.55R | **Wrong** |
| TDPOWERSYS (2) | 12:55 | SELL | 613.15 | 604.60 – 613.50 | 606.90 (-1.0%) | Refused: profit too small for the risk, stop too close; Claude on a better price: REJECT | target | +0.85R | **Wrong** |
| DIACABS | 12:59 | SELL | 399.95 | 398.85 – 402.55 | 400.30 (+0.1%) | Refused: against the daily trend, profit too small for the risk | close | -0.15R | Right |
| LODHA (3) | 13:00 | BUY | 1,186.30 | 1,181.00 – 1,193.50 | 1,192.30 (+0.5%) | Refused: stop too close; Claude on a better price: REJECT | stop | -1.24R | Right |
| DALBHARAT | 13:00 | SELL | 1,357.00 | 1,345.80 – 1,357.70 | 1,350.60 (-0.5%) | Refused: wrong part of the day range, profit too small for the risk | close | +0.39R | **Wrong** |
| BANKINDIA (3) | 13:05 | SELL | 157.88 | 157.54 – 159.03 | 157.84 (-0.0%) | Refused: profit too small for the risk, stop too close; Claude on a better price: REJECT | stop | -1.18R | Right |
| WAAREEENER | 13:05 | SELL | 1,919.90 | 1,912.10 – 1,925.50 | 1,914.50 (-0.3%) | Refused: wrong side of the day average price, no room left today, quality too low, profit too small for the risk, stop too close | stop | -1.66R | Right |
| LENSKART | 13:10 | BUY | 720.05 | 714.30 – 721.25 | 715.55 (-0.6%) | Refused: against NIFTY, quality too low, profit too small for the risk, stop too close | stop | -2.06R | Right |
| COALINDIA (2) | 13:15 | SELL | 381.00 | 379.95 – 381.30 | 380.15 (-0.2%) | Refused: quality too low, stop too close | close | +0.09R | About even |
| PREMIERENE (3) | 13:15 | BUY | 700.05 | 697.55 – 701.25 | 698.45 (-0.2%) | Refused: stop too close; Claude on a better price: REJECT | stop | -1.40R | Right |
| DABUR (2) | 13:15 | SELL | 379.85 | 374.30 – 379.95 | 376.30 (-0.9%) | Refused: wrong part of the day range, profit too small for the risk, stop too close | target | +0.69R | **Wrong** |
| HUBTOWN (2) | 13:15 | BUY | 142.89 | 137.50 – 149.40 | 138.40 (-3.1%) | Refused: wrong side of the day average price, against NIFTY, too jumpy, day move already used up, profit too small for the risk | stop | -1.03R | Right |
| SYRMA | 13:15 | BUY | 1,607.00 | 1,602.20 – 1,619.00 | 1,612.00 (+0.3%) | Refused: against the 15-min trend, quality too low, stop too close | close | +0.49R | **Wrong** |
| KIRLFER (3) | 13:20 | SELL | 352.95 | 342.70 – 354.95 | 343.20 (-2.8%) | Refused: too jumpy, profit too small for the risk | target | +0.35R | **Wrong** |
| GRSE | 13:20 | BUY | 2,154.60 | 2,135.20 – 2,155.50 | 2,147.00 (-0.4%) | Refused: against the daily trend, wrong side of the day average price, no room left today, profit too small for the risk, stop too close | stop | -1.44R | Right |
| SPMLINFRA | 13:25 | SELL | 140.53 | 138.00 – 141.44 | 138.52 (-1.4%) | Refused: wrong side of the day average price, no room left today, profit too small for the risk | close | +1.01R | **Wrong** |
| SCPL | 13:25 | BUY | 903.40 | 888.00 – 915.00 | 902.00 (-0.2%) | Refused: against NIFTY, too jumpy, day move already used up, profit too small for the risk, strategy switched off, wrong side of the day average price | close | -0.18R | Right |
| INDHOTEL | 13:25 | BUY | 909.70 | 905.05 – 910.85 | 906.50 (-0.4%) | Refused: no room left today, profit too small for the risk, stop too close, strategy switched off, wrong side of the day average price | stop | -1.33R | Right |
| BBOX | 13:25 | SELL | 983.10 | 982.80 – 998.00 | 986.10 (+0.3%) | Refused: against the 15-min trend, stop too close | stop | -1.13R | Right |
| PRICOLLTD | 13:30 | SELL | 586.10 | 586.05 – 591.00 | 586.65 (+0.1%) | Refused: wrong side of the day average price, day move already used up, quality too low, profit too small for the risk, stop too close | stop | -1.26R | Right |
| BELRISE | 13:30 | SELL | 291.07 | 287.70 – 291.35 | 288.88 (-0.8%) | Refused: against the daily trend, wrong side of the day average price, entered too late, profit too small for the risk | target | +1.29R | **Wrong** |
| MARICO | 13:30 | SELL | 944.10 | 939.95 – 946.55 | 942.35 (-0.2%) | Refused: against the daily trend, no room left today, quality too low, profit too small for the risk, stop too close | close | +0.10R | About even |
| TMPV (2) | 13:30 | BUY | 245.85 | 245.25 – 246.60 | 245.95 (+0.0%) | Refused: stop too close; Claude on a better price: REJECT | close | -0.12R | Right |
| BLS (2) | 13:30 | SELL | 276.00 | 275.80 – 278.41 | 277.06 (+0.4%) | Refused: against the daily trend, wrong part of the day range, quality too low, stop too close | stop | -1.23R | Right |
| BAJFINANCE | 13:30 | BUY | 1,091.30 | 1,080.00 – 1,091.30 | 1,081.70 (-0.9%) | Refused: stop too close | stop | -1.44R | Right |
| GRANULES | 13:30 | BUY | 848.10 | 843.60 – 860.00 | 856.40 (+1.0%) | Refused: wrong side of the day average price, profit too small for the risk, stop too close | target | +0.01R | About even |
| AEROFLEX | 13:30 | SELL | 506.35 | 505.15 – 511.00 | 508.20 (+0.4%) | Refused: no room left today, profit too small for the risk, stop too close | stop | -1.17R | Right |
| PGIL | 13:35 | BUY | 1,785.90 | 1,773.00 – 1,798.20 | 1,776.10 (-0.5%) | Refused: against the 15-min trend, wrong side of the day average price, day move already used up, profit too small for the risk, stop too close | stop | -1.19R | Right |
| COLPAL | 13:39 | BUY | 1,591.40 | 1,579.70 – 1,600.60 | 1,600.00 (+0.5%) | Refused: against the daily trend, wrong part of the day range, stop too close | stop | -1.33R | Right |
| COFORGE (3) | 13:40 | BUY | 2,240.00 | 2,228.00 – 2,245.00 | 2,229.90 (-0.5%) | Refused: stop too close | stop | -1.21R | Right |
| INDGN | 13:44 | BUY | 730.50 | 717.05 – 732.80 | 724.30 (-0.8%) | Refused: day move already used up, profit too small for the risk, stop too close | stop | -1.21R | Right |
| UNIONBANK (2) | 13:45 | BUY | 194.42 | 192.98 – 194.60 | 193.52 (-0.5%) | Refused: stop too close, stale: signalling for 30 min (max 20) — waiti; Claude on a better price: REJECT | stop | -1.43R | Right |
| AMAGI | 13:45 | SELL | 588.15 | 584.85 – 589.85 | 586.70 (-0.2%) | Refused: against the daily trend, wrong part of the day range, profit too small for the risk, stop too close | close | +0.19R | About even |
| SBCL | 13:45 | BUY | 408.90 | 406.00 – 412.50 | 407.60 (-0.3%) | Refused: against the daily trend, too jumpy, profit too small for the risk, stop too close | close | -0.15R | Right |
| PVRINOX (2) | 13:45 | BUY | 1,599.20 | 1,573.30 – 1,600.10 | 1,579.80 (-1.2%) | Refused: stop too close | stop | -1.24R | Right |
| ZENTEC | 13:49 | SELL | 1,833.90 | 1,826.20 – 1,838.60 | 1,829.00 (-0.3%) | Refused: no room left today, profit too small for the risk, stop too close | stop | -1.31R | Right |
| CGPOWER (3) | 14:00 | BUY | 776.15 | 771.95 – 776.55 | 772.00 (-0.5%) | Refused: quality too low, stop too close | stop | -1.40R | Right |
| ANGELONE (3) | 14:00 | BUY | 387.85 | 384.65 – 388.15 | 385.75 (-0.5%) | Refused: no room left today, profit too small for the risk | close | -0.52R | Right |
| NAZARA | 14:00 | BUY | 371.35 | 371.25 – 373.85 | 373.50 (+0.6%) | Refused: against the daily trend, entered too late, profit too small for the risk | close | +0.33R | **Wrong** |
| RECLTD | 14:04 | BUY | 280.55 | 278.25 – 280.55 | 278.95 (-0.6%) | Refused: against the daily trend, profit too small for the risk, stop too close | stop | -1.20R | Right |
| ONGC (2) | 14:05 | SELL | 214.90 | 214.07 – 215.04 | 214.66 (-0.1%) | Refused: no room left today, quality too low, profit too small for the risk, stop too close | target | +1.14R | **Wrong** |
| ANJALILAB (3) | 14:05 | BUY | 820.50 | 818.45 – 828.75 | 824.25 (+0.5%) | Refused: profit too small for the risk, stop too close | target | +0.85R | **Wrong** |
| PNGSREVA | 14:05 | SELL | 542.95 | 531.60 – 548.30 | 532.70 (-1.9%) | Refused: wrong side of the day average price, entered too late, too jumpy, profit too small for the risk | target | +0.50R | **Wrong** |
| CARLINDIA (2) | 14:10 | SELL | 507.20 | 503.50 – 507.60 | 505.20 (-0.4%) | Refused: quality too low, stop too close | target | +2.07R | **Wrong** |
| REDINGTON (2) | 14:10 | BUY | 315.15 | 314.40 – 316.40 | 314.65 (-0.2%) | Refused: against the daily trend, no room left today, profit too small for the risk, stop too close | close | -0.80R | Right |
| NUVAMA | 14:10 | BUY | 1,797.60 | 1,782.00 – 1,797.90 | 1,787.90 (-0.5%) | Refused: against the daily trend, no room left today, profit too small for the risk, stop too close | stop | -1.15R | Right |
| WOCKPHARMA (3) | 14:15 | BUY | 2,243.20 | 2,232.10 – 2,255.00 | 2,234.10 (-0.4%) | Refused: stop too close; Claude on a better price: REJECT | stop | -1.27R | Right |
| BEL | 14:15 | SELL | 399.25 | 397.85 – 400.25 | 398.65 (-0.2%) | Refused: wrong side of the day average price, day move already used up, profit too small for the risk, stop too close | close | +0.11R | About even |
| UNITDSPR (3) | 14:15 | SELL | 1,308.80 | 1,305.30 – 1,310.70 | 1,305.40 (-0.3%) | Refused: no room left today, profit too small for the risk, stop too close | close | +0.73R | **Wrong** |
| BAJAJHCARE | 14:15 | BUY | 537.60 | 536.15 – 569.70 | 555.40 (+3.3%) | Refused: against NIFTY, too jumpy, day move already used up, quality too low, profit too small for the risk | target | +1.97R | **Wrong** |
| GMRAIRPORT | 14:15 | SELL | 92.52 | 92.00 – 92.64 | 92.63 (+0.1%) | Refused: price already past its target or stop, profit too small for the risk, stop too close; Claude on a better price: REJECT | target | +0.31R | **Wrong** |
| SBIN | 14:20 | SELL | 1,079.80 | 1,078.00 – 1,080.40 | 1,079.90 (+0.0%) | Refused: day move already used up, profit too small for the risk, stop too close | close | -0.33R | Right |
| ATHERENERG | 14:20 | SELL | 2,166.10 | 2,161.60 – 2,170.90 | 2,165.50 (-0.0%) | Refused: against the daily trend, wrong side of the day average price, quality too low, profit too small for the risk, stop too close | close | -0.11R | Right |
| SRF | 14:20 | BUY | 2,443.20 | 2,435.00 – 2,446.40 | 2,436.70 (-0.3%) | Refused: against NIFTY, wrong part of the day range, profit too small for the risk, stop too close | close | -0.46R | Right |
| ONESOURCE (2) | 14:25 | SELL | 1,369.10 | 1,355.60 – 1,370.10 | 1,363.60 (-0.4%) | Refused: profit too small for the risk, stop too close, after 14:30; Claude on a better price: REJECT | target | +0.89R | **Wrong** |
| BLSPOLY | 14:25 | SELL | 266.50 | 264.20 – 266.40 | 265.50 (-0.4%) | Refused: wrong side of the day average price, profit too small for the risk, after 14:30; Claude on a better price: REJECT | close | +0.13R | About even |
| GMMPFAUDLR | 14:25 | BUY | 1,513.10 | 1,506.70 – 1,515.00 | 1,510.10 (-0.2%) | Refused: wrong side of the day average price, day move already used up, profit too small for the risk, stop too close, after 14:30 | close | -0.49R | Right |
| SAMBHV | 14:25 | BUY | 179.19 | 179.16 – 182.41 | 181.98 (+1.6%) | Refused: profit too small for the risk, after 14:30 | target | +0.66R | **Wrong** |
| PINELABS (2) | 14:30 | SELL | 156.19 | 155.34 – 156.75 | 156.43 (+0.2%) | Refused: profit too small for the risk, stop too close, after 14:30 | stop | -1.34R | Right |
| MOLBIO | 14:30 | SELL | 1,464.00 | 1,457.00 – 1,470.00 | 1,462.00 (-0.1%) | Refused: against the daily trend, wrong side of the day average price, too jumpy, stop too close, after 14:30 | stop | -1.20R | Right |
| MANKIND | 14:30 | SELL | 2,832.70 | 2,813.00 – 2,833.20 | 2,819.20 (-0.5%) | Refused: against the daily trend, entered too late, quality too low, profit too small for the risk, stop too close, after 14:30 | target | +1.22R | **Wrong** |
| ZENSARTECH | 14:30 | BUY | 561.60 | 560.10 – 562.00 | 560.50 (-0.2%) | Refused: day move already used up, profit too small for the risk, stop too close, after 14:30 | close | -0.90R | Right |
| GOKEX | 14:30 | BUY | 925.10 | 924.30 – 927.35 | 925.50 (+0.0%) | Refused: wrong part of the day range, stop too close, after 14:30 | close | -0.23R | Right |
| SYMBIOTEC (2) | 14:35 | SELL | 1,774.40 | 1,767.00 – 1,779.30 | 1,769.50 (-0.3%) | Refused: against the daily trend, profit too small for the risk, after 14:30 | close | +0.24R | About even |
| APOLLO (3) | 14:35 | SELL | 410.10 | 409.20 – 410.70 | 410.15 (+0.0%) | Refused: stop too close, after 14:30 | close | -0.25R | Right |
| NMDC (2) | 14:35 | SELL | 64.35 | 64.34 – 64.54 | 64.41 (+0.1%) | Refused: day move already used up, profit too small for the risk, stop too close, after 14:30 | close | -0.44R | Right |
| BIOCON | 14:35 | SELL | 431.00 | 429.90 – 431.50 | 430.00 (-0.2%) | Refused: against the daily trend, profit too small for the risk, stop too close, after 14:30 | close | +0.62R | **Wrong** |
| TATACHEM | 14:35 | SELL | 643.65 | 629.75 – 643.50 | 631.95 (-1.8%) | Refused: entered too late, profit too small for the risk, stop too close, after 14:30 | target | +0.49R | **Wrong** |
| ASTRAL | 14:39 | SELL | 1,122.70 | 1,122.10 – 1,127.30 | 1,127.10 (+0.4%) | Refused: profit too small for the risk, stop too close, after 14:30 | close | -0.93R | Right |
| HEGAM | 14:40 | SELL | 337.15 | 337.00 – 339.95 | 339.80 (+0.8%) | Refused: against the daily trend, wrong side of the day average price, stop too close, after 14:30 | stop | -1.13R | Right |