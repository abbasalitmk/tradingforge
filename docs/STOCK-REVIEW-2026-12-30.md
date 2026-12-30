# Every stock the system found on 30 December 2026, checked against real prices

Prices: Upstox 1-minute candles. "R" is the money risked on a trade: with ₹200 at risk, `+1R` is ₹200 profit and `-1R` is ₹200 loss. Setup results are after charges, with the setup's own stop and target, without the moving stop.

## In short

- **Real account: 4 trades, 4 winners, `+₹437` after charges** (`+₹562` before). 7 more orders never filled.
- **Paper shares: 9 trades, 4 winners, `+₹1,266`. Paper F&O: no trade.**
- **The market fell:** NIFTY 25,472 at 09:30, 25,027 at the lowest, about 25,080 at the close. Sell setups averaged `+0.33R`, buy setups `-0.39R`.
- **Claude had a very good day:** the 6 setups it confirmed averaged `+1.7R`, the 6 it was not sure about `-0.4R`.
- **Refusals were about even:** 177 right (`-193R` avoided), 153 wrong (`+189R` missed), 16 level. On the two days before, refusing was clearly right.
- **Two weak points found:** F&O watches the wrong stocks, and `VWAP_SD_REVERSION_15M` keeps losing. Both are described below and were fixed the same evening.

## The trades

| Trade | Real | Paper | What happened |
|---|---|---|---|
| PGEL sell, 09:35 | `+₹144` | `+₹2,360` | Moving stop. The target was reached at 13:26 |
| CUB sell, 09:45 | `+₹107` | `+₹1,090` | Moving stop. The stock fell further |
| BHARATFORG sell, 10:26 | `+₹120` | order not filled | Target reached |
| DALBHARAT sell, 12:18 | `+₹65` | – | Moving stop. Right: it never reached the target |
| INDHOTEL buy, 10:20 | refused | `+₹897` | Claude not sure |
| ANJALILAB buy, 13:53 | refused | `+₹4,442` | Claude said yes, but the profit for the risk had slipped to 1.62 (minimum 1.70) |
| IDFCFIRSTB buy, 10:31 | refused | `-₹2,044` | Claude not sure; stop hit |
| ENCUBE sell, 14:10 | refused | `-₹3,018` | Claude not sure; stop hit |
| TIMETECHNO buy, 11:28 | refused | `-₹1,030` | Claude not sure; stop hit |
| HSCL buy, 12:45 | not possible, limit reached | `-₹1,019` | Stop hit |
| KRISHANA buy, 14:15 | refused | `-₹411` | Claude not sure |

## Orders that never filled (real account)

| Order | What the stock did | Result if entered at once |
|---|---|---|
| UPL, TDPOWERSYS, MARINE, IIFL (sell) | Reached the target | `+1.5R` to `+1.7R` each |
| WIPRO (sell) | Little moved | `+0.2R` |
| MFSL, NYKAA (buy) | Hit the stop | `-1.1R`, `-1.2R` |

Entering at once was tested today with every rule on and does not help over more days (see the daily log, 13:50).

## Claude's decisions on setups that passed every rule

| Claude said | Setups | Average |
|---|---|---|
| Yes | PGEL `+1.8R`, TDPOWERSYS `+1.7R`, ANJALILAB `+1.7R`, BHARATFORG `+1.6R`, CUB `+1.6R`, UPL `+1.6R` | **`+1.7R`** |
| Not sure | INDHOTEL `+0.9R`, INCRDFIN `+0.5R`, KRISHANA `-0.4R`, ENCUBE `-1.1R`, IDFCFIRSTB `-1.1R`, TIMETECHNO `-1.1R` | **`-0.4R`** |
| Its own better price (6) | IIFL `+1.5R`, MARINE `+1.5R`, WIPRO `+0.2R`, DALBHARAT `+0.2R`, MFSL `-1.1R`, NYKAA `-1.2R` | `+0.2R` |

Five of the six yes answers were sells on a falling day, so part of this is the market.

## What the counting fault cost

Until 13:22 orders that never filled used up the entry limit. From 10:30 the morning limit was reached and from 12:05 the daily one. In that time 44 setups were stopped by their price levels and the limit only. Without the fault Claude would have been asked for a better price on them. At their own levels they averaged `+0.3R`. Claude refuses about three of four such requests and many of its orders do not fill, so the real loss is smaller and cannot be calculated. PATANJALI was one of them: found at 11:00 at ₹291, it fell to ₹220, but 30 minutes later and in one crash. Its own stop was only ₹1 away.

## Blocked before Claude saw it: right or wrong, rule by rule

332 share setups were stopped by a rule before Claude. "Would have won" means `+0.3R` or more after charges. A setup can have several reasons. The verdict rests on the 115 past days, not on today.

| Rule | Today: average (setups) | Would have won | 115 days: June – Sep / Oct – Dec | Verdict |
|---|---|---|---|---|
| Profit too small for the risk | `+0.15R` (248) | 124 | `-0.27R` / `-0.22R` | Right; wrong today |
| Stop too close | `-0.11R` (224) | 94 | `-0.36R` / `-0.32R` | Right |
| Stop inside the day's noise | `-0.48R` (77) | 24 | `-0.53R` / `-0.47R` | Right |
| Entered too late | `+0.53R` (94) | 60 | `-0.19R` / `-0.16R` | Right so far; **wrong today, watch it** |
| Against the daily trend | `-0.25R` (83) | 28 | `-0.25R` / `-0.28R` | Right |
| Day's move used up | `+0.04R` (70) | 27 | `-0.23R` / `-0.21R` | Right |
| Against the 15-minute trend | `-0.18R` (57) | 23 | `-0.31R` / `-0.29R` | Right |
| Quality too low | `+0.05R` (46) | 22 | `-0.44R` / `-0.39R` | Right |
| Strategy switched off | `-0.57R` (43) | 12 | `-0.39R` / `-0.32R` | Right |
| NIFTY flat or against | `+0.17R` (31) | 16 | `-0.30R` / `-0.27R` | Right for weak setups; strong ones go to Claude |
| Wrong place in the day | `-0.65R` (30) | 6 | `-0.24R` / `-0.23R` | Right |
| Too jumpy | `+0.35R` (21) | 10 | `-0.05R` / `-0.10R` | About even |
| Price above ₹3,000 | `-1.31R` (6) | 0 | `-0.35R` / `-0.24R` | Right |
| **Entry limit reached** | `+0.01R` (150) | 67 | – | **Fault, fixed at 13:22** |

**Would Claude have saved the good ones?** Since 23 December Claude was also asked for its opinion on 276 strong setups that a rule had blocked:

| Claude's opinion | Setups | Average before charges |
|---|---|---|
| Yes | 21 | `+0.18R` |
| – of these, blocked by the NIFTY rule | 8 | **`+0.74R`** (changed on 28 December: they now go to Claude) |
| – of these, blocked by the 15-minute trend | 11 | **`-0.32R`** (the rule was right, Claude wrong) |
| Not sure or no | 255 | `+0.01R` |

UNIONBANK had both reasons and is counted under the 15-minute trend; two others had neither.

So sending everything to Claude would not help: the one rule that stopped good trades has been changed already.

## Refused by a rule, and the stock then moved a lot

| Stock | Found | Side | Moved our way | Result | Why refused |
|---|---|---|---|---|---|
| PATANJALI | 11:00 | Sell | 24.7% | `+1.8R` | Stop too close, entry limit |
| AONESTEELS | 10:15 | Sell | 11.6% | `+1.9R` | Against the NIFTY then, too jumpy, low quality |
| NATIONALUM | 09:40 | Sell | 6.6% | `+1.7R` | Entered too late, against the 15-minute trend |
| GRANULES | 10:30 | Sell | 5.5% | `+1.7R` | Against the daily trend, stop too close |
| SAILIFE | 11:15 | Buy | 5.2% | `+2.3R` | Against the trend, entered too late |
| SYRMA | 11:30 | Buy | 4.8% | `+3.7R` | Against the 15-minute trend, entered too late |

"Entered too late" was wrong today (102 setups, `+0.6R`), as often on a day that falls without a pause. Over 115 days the same setups lost `-0.19R` (471) and `-0.16R` (411), so the rule stays.

## Weak point 1: F&O watches stocks that can no longer be traded

F&O found 18 setups and traded none. Of its 22 places, 12 are filled with the F&O stocks that **moved the most** today. All day these were stocks already down 4% to 9% (KAYNES, LAURUSLABS, DIXON, NATIONALUM). The rules refuse such stocks, because the day's move is used up.

In the 115-day test, only 42 of 2,236 F&O setups that could be traded (2%) came from a stock that had already moved 3% or more. So more than half of the places are nearly useless.

**Fixed:** the 12 places now go to the F&O stocks that trade the most money and have moved less than 3%. No rule became looser. Tested on the 115 days, in % of the option price after costs:

| The 12 places filled with | June – September | October – December |
|---|---|---|
| Biggest movers (until today) | `-4.9%` (55 setups) | `-3.1%` (38) |
| **Most money traded, under 3% (new)** | **`-1.8%` (90)** | **`+5.8%` (73)** |

Better in both periods, and nearly twice as many setups. It is still not proven that F&O makes money: June – September is a loss.

## Weak point 2: VWAP_SD_REVERSION_15M

It buys stocks that have fallen far below their average price, hoping for a bounce.

| Where | Setups or trades | Average |
|---|---|---|
| Paper trades since 8 December | 9 | `-0.52R`, `-₹8,977` |
| Today | 3 | all lost, `-₹2,460` |
| All its setups, June – September | 1,143 | `-0.51R` (all strategies `-0.29R`) |
| All its setups, October – December | 753 | `-0.48R` (all strategies `-0.24R`) |

**Fixed:** switched off, as `VWAP_PULLBACK`, for shares and F&O, paper and real. It still votes on other setups.

## Why F&O had no trade today

18 setups were found and all were stopped by a rule. They would have averaged `-0.3R` on the share's own move, so on these setups no trade was right:

- 7 had a move too small for an option (new rule since yesterday): all 7 hit their stop.
- 4 came from `VWAP_PULLBACK`, switched off: all 4 hit their stop.
- The rest had too little profit left, were against the trend, or too late.

The missed chance was earlier: more than half of the watch list could not give a usable setup (weak point 1).

## Gemini's audit (`TRADE-AUDIT-2026-12-30.md`), checked

Its trade numbers match. It says no change is needed tonight. Three differences:

- **F&O:** it explains why the 18 setups were stopped, but not that the watch list was full of used-up stocks.
- **Entry limit:** it dates the fault from 12:05. The morning limit was already full at 10:30, so it lasted almost three hours.
- **HSCL** was not stopped by the limit alone: its stop was too close as well.

## The scan

186 liquid stocks moved 3% or more after 09:30; 183 were on the scan list. For 100 no strategy gave a signal, for 69 one in the right direction.

## Every stock

One line per stock: the setup that came closest to a trade. A number after the name means several setups. "Wrong" means a refused setup that would have made `+0.3R` or more.

| Stock | Found | Side | Price then | Lowest – highest after | Price at 15:05 | Decision and reasons | Ended at | Result | Decision was |
|---|---|---|---|---|---|---|---|---|---|
| JSWSTEEL | 09:25 | BUY | 1,325.60 | 1,287.00 – 1,326.90 | 1,290.40 (-2.7%) | Refused: against the 15-min trend, entered too late, profit too small for the risk, stop too close | stop | -1.33R | Right |
| WAAREEENER | 09:25 | BUY | 1,925.30 | 1,835.10 – 1,927.00 | 1,848.40 (-4.0%) | Refused: against the 15-min trend, against the daily trend, entered too late, profit too small for the risk | stop | -1.14R | Right |
| PNGSREVA | 09:30 | SELL | 534.80 | 511.75 – 540.95 | 520.00 (-2.8%) | Refused: profit too small for the risk | target | +0.74R | **Wrong** |
| FORTIS (4) | 09:30 | BUY | 928.40 | 890.00 – 932.00 | 896.10 (-3.5%) | Refused: stop too close; Claude on a better price: REJECT | stop | -1.36R | Right |
| MANKIND | 09:30 | SELL | 2,813.10 | 2,806.70 – 2,846.40 | 2,844.90 (+1.1%) | Refused: against the daily trend, against NIFTY, wrong side of the day average price, price already past its target or stop, stop too close | stop | -1.48R | Right |
| PGEL | 09:30 | SELL | 537.95 | 521.50 – 541.65 | 524.60 (-2.5%) | Traded | target | +0.59R | Right (profit) |
| ZENTEC (5) | 09:35 | BUY | 1,831.90 | 1,762.60 – 1,834.70 | 1,774.50 (-3.1%) | Refused: against the 15-min trend, stop too close | stop | -1.13R | Right |
| ZYDUSLIFE | 09:35 | BUY | 1,314.30 | 1,293.50 – 1,319.80 | 1,296.20 (-1.4%) | Refused: against the 15-min trend, stop too close | stop | -1.49R | Right |
| SONACOMS (3) | 09:35 | BUY | 1,018.00 | 1,010.10 – 1,027.45 | 1,025.05 (+0.7%) | Refused: against the 15-min trend, stop too close | stop | -1.28R | Right |
| WELCORP | 09:35 | BUY | 2,387.10 | 2,307.00 – 2,400.00 | 2,394.60 (+0.3%) | Refused: stop too close; Claude on a better price: REJECT | stop | -1.24R | Right |
| APLAPOLLO | 09:40 | SELL | 1,577.10 | 1,536.00 – 1,595.00 | 1,562.20 (-0.9%) | Refused: against the 15-min trend, breakout failed; Claude: CONFIRM | stop | -1.10R | Right |
| ACE (2) | 09:40 | BUY | 1,356.00 | 1,300.20 – 1,362.80 | 1,319.00 (-2.7%) | Refused: stop too close; Claude on a better price: REJECT | stop | -1.16R | Right |
| BHARTIARTL (3) | 09:45 | BUY | 1,972.90 | 1,932.70 – 1,974.00 | 1,949.10 (-1.2%) | Refused: quality too low, stop too close | stop | -1.13R | Right |
| NATIONALUM (2) | 09:45 | SELL | 287.15 | 268.30 – 287.70 | 268.60 (-6.5%) | Refused: entered too late, profit too small for the risk | target | +1.65R | **Wrong** |
| CUB (3) | 09:45 | SELL | 191.86 | 188.02 – 193.80 | 188.35 (-1.8%) | Traded | close | +0.52R | Right (profit) |
| LT (6) | 09:50 | BUY | 4,233.10 | 4,171.40 – 4,246.00 | 4,174.90 (-1.4%) | Refused: profit too small for the risk, stop too close, price above ₹3,000 | stop | -1.20R | Right |
| AZAD (3) | 09:55 | SELL | 2,586.80 | 2,534.90 – 2,595.40 | 2,546.50 (-1.6%) | Refused: against the 15-min trend, stop too close | target | +2.07R | **Wrong** |
| MFSL (3) | 09:55 | BUY | 1,435.00 | 1,419.40 – 1,453.00 | 1,422.80 (-0.9%) | Order placed, price never came; Claude: CONFIRM | stop | -1.10R | Right |
| UPL | 10:00 | SELL | 475.95 | 463.10 – 475.95 | 463.55 (-2.6%) | Order placed, price never came; Claude: CONFIRM | target | +1.59R | **Wrong** |
| HINDALCO | 10:00 | SELL | 898.55 | 874.05 – 898.85 | 874.10 (-2.7%) | Refused: entered too late, profit too small for the risk, stop too close | target | +1.70R | **Wrong** |
| KARURVYSYA | 10:00 | SELL | 307.20 | 301.10 – 308.55 | 301.25 (-1.9%) | Refused: stop too close | target | +1.61R | **Wrong** |
| GROWW (2) | 10:05 | SELL | 246.57 | 240.02 – 247.54 | 246.65 (+0.0%) | Refused: against the daily trend, breakout failed; Claude: CAUTION | target | +1.83R | **Wrong** |
| PINELABS | 10:05 | SELL | 154.27 | 151.81 – 155.95 | 155.62 (+0.9%) | Refused: stop too close | target | +1.78R | **Wrong** |
| RVNL | 10:05 | SELL | 178.90 | 171.86 – 179.12 | 172.20 (-3.7%) | Refused: profit too small for the risk, stop too close | target | +1.24R | **Wrong** |
| IVALUE | 10:09 | SELL | 325.90 | 310.95 – 326.17 | 315.88 (-3.1%) | Refused: against the 15-min trend, against the daily trend, profit too small for the risk | target | +0.53R | **Wrong** |
| SAILIFE (2) | 10:10 | SELL | 2,216.10 | 2,138.00 – 2,274.20 | 2,250.60 (+1.6%) | Refused: against the daily trend, stop too close | stop | -1.18R | Right |
| TDPOWERSYS (3) | 10:15 | SELL | 606.30 | 577.00 – 607.15 | 593.05 (-2.2%) | Order placed, price never came; Claude: CONFIRM | target | +1.70R | **Wrong** |
| INDUSTOWER (3) | 10:15 | BUY | 362.55 | 351.60 – 364.40 | 352.30 (-2.8%) | Refused: against the daily trend, profit too small for the risk; Claude: CAUTION | stop | -1.09R | Right |
| PAISALO (4) | 10:15 | SELL | 71.32 | 68.45 – 71.49 | 70.49 (-1.2%) | Refused: profit too small for the risk | target | +0.68R | **Wrong** |
| SKYGOLD (2) | 10:15 | SELL | 891.00 | 873.30 – 901.25 | 900.15 (+1.0%) | Refused: against the daily trend, stop too close; Claude: CAUTION | target | +1.64R | **Wrong** |
| INDHOTEL (6) | 10:20 | BUY | 919.50 | 917.00 – 931.00 | 928.15 (+0.9%) | Refused: Claude not sure; Claude: CAUTION; Claude on a better price: REJECT | close | +0.93R | **Wrong** |
| BHARATFORG | 10:25 | SELL | 1,836.60 | 1,773.30 – 1,837.70 | 1,775.70 (-3.3%) | Traded | target | +1.53R | Right (profit) |
| PRICOLLTD | 10:25 | SELL | 589.50 | 573.70 – 590.00 | 575.30 (-2.4%) | Refused: against NIFTY, profit too small for the risk, stop too close, strategy switched off, wrong side of the day average price, morning entry cap 7 reached | target | +0.41R | **Wrong** |
| ADANIPOWER (3) | 10:30 | SELL | 186.31 | 181.80 – 186.86 | 182.03 (-2.3%) | Refused: breakout failed, profit too small for the risk, morning entry cap 7 reached | target | +0.47R | **Wrong** |
| PFOCUS (2) | 10:30 | SELL | 245.35 | 238.19 – 245.79 | 239.55 (-2.4%) | Refused: against NIFTY, profit too small for the risk, morning entry cap 7 reached | target | +0.48R | **Wrong** |
| GRANULES (2) | 10:30 | SELL | 838.00 | 792.10 – 839.55 | 802.05 (-4.3%) | Refused: against the daily trend, profit too small for the risk, stop too close, morning entry cap 7 reached | target | +1.71R | **Wrong** |
| IDFCFIRSTB (3) | 10:30 | BUY | 81.09 | 80.20 – 81.73 | 81.30 (+0.3%) | Refused: Claude not sure; Claude: CAUTION | stop | -1.11R | Right |
| NYKAA (3) | 10:30 | BUY | 380.45 | 378.65 – 384.95 | 383.55 (+0.8%) | Order placed, price never came; Claude: CONFIRM | stop | -1.22R | Right |
| BHEL | 10:30 | SELL | 447.00 | 430.00 – 449.00 | 430.30 (-3.7%) | Refused: against the daily trend, profit too small for the risk, stop too close, morning entry cap 7 reached | target | +1.41R | **Wrong** |
| TATAPOWER | 10:35 | BUY | 320.35 | 315.65 – 320.35 | 316.55 (-1.2%) | Refused: against the 15-min trend, against the daily trend, wrong side of the day average price, profit too small for the risk, stop too close, strategy switched off, morning entry cap 7 reached | stop | -1.26R | Right |
| AUBANK (2) | 10:35 | SELL | 950.10 | 944.40 – 954.20 | 950.30 (+0.0%) | Refused: stop too close, morning entry cap 7 reached | target | +0.97R | **Wrong** |
| TCS | 10:35 | BUY | 2,495.20 | 2,481.20 – 2,505.00 | 2,501.90 (+0.3%) | Refused: against the 15-min trend, wrong side of the day average price, profit too small for the risk, stop too close, strategy switched off, morning entry cap 7 reached | stop | -1.42R | Right |
| ZEEL | 10:39 | SELL | 55.45 | 54.15 – 55.71 | 54.17 (-2.3%) | Refused: entered too late, against NIFTY, quality too low, profit too small for the risk, morning entry cap 7 reached | target | +0.12R | About even |
| GODFRYPHLP (2) | 10:40 | SELL | 1,589.20 | 1,531.60 – 1,589.20 | 1,534.30 (-3.5%) | Refused: profit too small for the risk, stop too close, morning entry cap 7 reached | target | +2.51R | **Wrong** |
| PRESTIGE | 10:40 | BUY | 1,688.70 | 1,655.60 – 1,696.10 | 1,681.70 (-0.4%) | Refused: stop too close, strategy switched off, wrong side of the day average price | stop | -1.15R | Right |
| BPCL | 10:40 | BUY | 298.15 | 291.85 – 298.80 | 292.30 (-2.0%) | Refused: against the daily trend, profit too small for the risk, stop too close, strategy switched off, wrong side of the day average price, morning entry cap 7 reached | target | +0.33R | **Wrong** |
| TMPV (4) | 10:45 | SELL | 246.90 | 241.50 – 247.15 | 241.60 (-2.1%) | Refused: profit too small for the risk, morning entry cap 7 reached | target | +1.44R | **Wrong** |
| CHOLAFIN (3) | 10:45 | SELL | 1,738.00 | 1,692.10 – 1,740.90 | 1,694.40 (-2.5%) | Refused: entered too late, profit too small for the risk, morning entry cap 7 reached | target | +0.91R | **Wrong** |
| JNPR | 10:45 | BUY | 254.99 | 247.50 – 257.98 | 255.38 (+0.2%) | Refused: against the daily trend, wrong side of the day average price, profit too small for the risk, morning entry cap 7 reached | stop | -1.10R | Right |
| VAML (4) | 10:50 | SELL | 338.85 | 335.00 – 339.80 | 337.90 (-0.3%) | Refused: profit too small for the risk, stop too close, morning entry cap 7 reached | target | +0.73R | **Wrong** |
| TATACONSUM | 10:50 | SELL | 1,097.90 | 1,072.30 – 1,099.10 | 1,074.70 (-2.1%) | Refused: against NIFTY, profit too small for the risk, morning entry cap 7 reached | target | +0.58R | **Wrong** |
| LGEINDIA (2) | 10:50 | SELL | 1,632.20 | 1,625.00 – 1,671.00 | 1,649.70 (+1.1%) | Refused: profit too small for the risk, stop too close, morning entry cap 7 reached | stop | -1.13R | Right |
| ITCHOTELS | 10:50 | BUY | 201.76 | 198.54 – 203.90 | 199.28 (-1.2%) | Refused: against the 15-min trend, against NIFTY, profit too small for the risk, strategy switched off, wrong side of the day average price, morning entry cap 7 reached | target | +1.04R | **Wrong** |
| MEESHO (3) | 10:50 | BUY | 270.40 | 267.70 – 274.90 | 273.10 (+1.0%) | Refused: wrong side of the day average price, stop too close, strategy switched off, daily entry cap 10 reached | stop | -1.33R | Right |
| LICI (2) | 10:55 | SELL | 400.55 | 386.50 – 400.80 | 387.40 (-3.3%) | Refused: profit too small for the risk, stop too close, morning entry cap 7 reached | target | +0.38R | **Wrong** |
| LALBABA | 10:55 | SELL | 545.20 | 538.15 – 546.05 | 541.30 (-0.7%) | Refused: against the 15-min trend, against NIFTY, profit too small for the risk, strategy switched off, wrong side of the day average price, morning entry cap 7 reached | target | +1.65R | **Wrong** |
| PATANJALI | 11:00 | SELL | 291.00 | 219.10 – 291.90 | 226.35 (-22.2%) | Refused: stop too close, morning entry cap 7 reached | target | +1.79R | **Wrong** |
| LTF | 11:00 | SELL | 264.15 | 253.45 – 264.35 | 254.00 (-3.8%) | Refused: entered too late, profit too small for the risk, morning entry cap 7 reached | target | +1.93R | **Wrong** |
| NMDC (2) | 11:00 | SELL | 64.33 | 61.90 – 64.33 | 61.92 (-3.7%) | Refused: profit too small for the risk, stop too close, morning entry cap 7 reached | target | +1.96R | **Wrong** |
| ASTERDM (4) | 11:00 | SELL | 866.05 | 853.35 – 879.00 | 871.80 (+0.7%) | Refused: against the daily trend, stop too close, morning entry cap 7 reached | stop | -1.29R | Right |
| PHOENIXLTD | 11:00 | BUY | 2,395.90 | 2,372.30 – 2,460.00 | 2,452.70 (+2.4%) | Refused: NIFTY flat, quality too low, profit too small for the risk, morning entry cap 7 reached | target | +1.01R | **Wrong** |
| ANANDRATHI | 11:00 | BUY | 2,564.90 | 2,484.40 – 2,565.50 | 2,486.70 (-3.0%) | Refused: day move already used up, profit too small for the risk, stop too close, strategy switched off, wrong side of the day average price, morning entry cap 7 reached | stop | -1.15R | Right |
| SCPL | 11:00 | BUY | 961.00 | 939.20 – 997.85 | 944.55 (-1.7%) | Refused: against NIFTY, wrong side of the day average price, too jumpy, no room left today, profit too small for the risk, stale: signalling for 29 min (max 20) — waiti, morning entry cap 7 reached | target | +0.83R | **Wrong** |
| RENTOMOJO | 11:05 | SELL | 660.35 | 657.35 – 670.65 | 659.90 (-0.1%) | Refused: against the daily trend, morning entry cap 7 reached | stop | -1.06R | Right |
| COHANCE | 11:05 | BUY | 599.50 | 566.90 – 604.90 | 571.90 (-4.6%) | Refused: entered too late, profit too small for the risk, strategy switched off, wrong side of the day average price, morning entry cap 7 reached | stop | -1.08R | Right |
| PREMIERENE | 11:10 | SELL | 698.20 | 684.05 – 699.55 | 692.25 (-0.9%) | Refused: stop too close, strategy switched off, wrong side of the day average price, morning entry cap 7 reached | target | +0.93R | **Wrong** |
| ANGELONE (2) | 11:15 | BUY | 382.45 | 375.20 – 382.80 | 375.55 (-1.8%) | Refused: quality too low, stop too close, morning entry cap 7 reached | stop | -1.23R | Right |
| TIMETECHNO (2) | 11:15 | BUY | 202.87 | 198.60 – 203.81 | 199.26 (-1.8%) | Refused: Claude not sure; Claude: CAUTION; Claude on a better price: REJECT | stop | -1.11R | Right |
| KOTAKBANK (2) | 11:15 | SELL | 520.75 | 516.25 – 523.40 | 517.75 (-0.6%) | Refused: against the daily trend, profit too small for the risk, stop too close, morning entry cap 7 reached | target | +0.75R | **Wrong** |
| MANAPPURAM | 11:15 | SELL | 244.20 | 236.50 – 245.15 | 236.90 (-3.0%) | Refused: no room left today, profit too small for the risk | target | +1.90R | **Wrong** |
| RELIANCE (2) | 11:15 | SELL | 1,224.90 | 1,201.00 – 1,225.90 | 1,203.00 (-1.8%) | Refused: profit too small for the risk, stop too close; Claude on a better price: None | target | +0.48R | **Wrong** |
| AEROFLEX | 11:15 | BUY | 494.40 | 487.05 – 499.20 | 487.45 (-1.4%) | Refused: against the 15-min trend, stop too close, morning entry cap 7 reached | stop | -1.31R | Right |
| KAYNES | 11:15 | SELL | 2,389.00 | 2,338.20 – 2,398.80 | 2,353.50 (-1.5%) | Refused: too jumpy, day move already used up, profit too small for the risk, morning entry cap 7 reached | close | +0.96R | **Wrong** |
| DRREDDY | 11:15 | SELL | 1,345.90 | 1,329.70 – 1,347.70 | 1,332.30 (-1.0%) | Refused: stop too close, morning entry cap 7 reached | close | +1.20R | **Wrong** |
| BANDHANBNK | 11:20 | SELL | 147.49 | 145.13 – 148.14 | 146.69 (-0.5%) | Refused: profit too small for the risk, morning entry cap 7 reached | close | +0.19R | About even |
| IRFC (2) | 11:20 | SELL | 75.05 | 73.91 – 75.19 | 74.05 (-1.3%) | Refused: wrong side of the day average price, entered too late, profit too small for the risk, stop too close, morning entry cap 7 reached | target | +1.42R | **Wrong** |
| ICICIBANK | 11:20 | SELL | 1,644.50 | 1,628.30 – 1,645.00 | 1,629.20 (-0.9%) | Refused: against the daily trend, profit too small for the risk, stop too close, morning entry cap 7 reached | target | +1.32R | **Wrong** |
| INDUSINDBK (2) | 11:25 | SELL | 996.95 | 985.65 – 997.90 | 987.70 (-0.9%) | Refused: against the daily trend, profit too small for the risk, stop too close, morning entry cap 7 reached | target | +0.53R | **Wrong** |
| MAXHEALTH (2) | 11:30 | BUY | 1,096.40 | 1,090.20 – 1,113.70 | 1,106.80 (+0.9%) | Refused: entered too late, quality too low, profit too small for the risk, stop too close | stop | -1.36R | Right |
| SYRMA (3) | 11:30 | BUY | 1,585.30 | 1,583.80 – 1,660.80 | 1,658.80 (+4.6%) | Refused: against the 15-min trend, entered too late, profit too small for the risk | target | +3.66R | **Wrong** |
| MARINE (2) | 11:30 | SELL | 408.60 | 390.00 – 409.60 | 393.30 (-3.7%) | Order placed, price never came; Claude: CONFIRM | target | +1.46R | **Wrong** |
| IIFL (2) | 11:35 | SELL | 478.65 | 443.00 – 479.65 | 444.40 (-7.2%) | Refused: entered too late, profit too small for the risk, stop too close; Claude on a better price: REJECT | target | +0.98R | **Wrong** |
| IOC | 11:35 | BUY | 146.56 | 145.04 – 146.70 | 145.09 (-1.0%) | Refused: no room left today, profit too small for the risk, stop too close | stop | -1.19R | Right |
| BIOCON (2) | 11:40 | SELL | 429.25 | 423.70 – 439.30 | 437.20 (+1.9%) | Refused: against the daily trend, profit too small for the risk | target | +1.01R | **Wrong** |
| VEDL (2) | 11:45 | BUY | 220.84 | 216.39 – 221.08 | 216.70 (-1.9%) | Refused: stop too close; Claude on a better price: REJECT | stop | -1.47R | Right |
| MOTHERSON (5) | 11:45 | BUY | 165.31 | 164.07 – 165.83 | 164.93 (-0.2%) | Refused: stop too close; Claude on a better price: REJECT | stop | -1.23R | Right |
| AMBUJACEM | 11:45 | SELL | 324.50 | 316.25 – 324.75 | 319.00 (-1.7%) | Refused: wrong side of the day average price, profit too small for the risk, stop too close | target | +1.25R | **Wrong** |
| RECLTD | 11:45 | BUY | 277.00 | 271.35 – 277.45 | 271.65 (-1.9%) | Refused: price already past its target or stop, stop too close, daily entry cap 10 reached; Claude on a better price: REJECT | stop | -1.36R | Right |
| EMAMILTD | 11:45 | SELL | 430.00 | 426.85 – 434.60 | 433.10 (+0.7%) | Refused: against the daily trend, profit too small for the risk | close | -0.70R | Right |
| SHADOWFAX (2) | 11:45 | BUY | 332.35 | 329.40 – 337.20 | 336.00 (+1.1%) | Refused: entered too late, profit too small for the risk | close | +0.51R | **Wrong** |
| HCLTECH | 11:50 | SELL | 1,407.40 | 1,398.00 – 1,414.70 | 1,410.30 (+0.2%) | Refused: entered too late, profit too small for the risk, stop too close; Claude on a better price: REJECT | target | +0.30R | **Wrong** |
| BEML (2) | 11:50 | BUY | 2,441.90 | 2,394.50 – 2,446.80 | 2,399.50 (-1.7%) | Refused: stop too close | stop | -1.20R | Right |
| SBILIFE (2) | 11:55 | SELL | 1,741.20 | 1,710.90 – 1,742.40 | 1,715.10 (-1.5%) | Refused: quality too low, profit too small for the risk, stop too close | target | +0.97R | **Wrong** |
| HINDPETRO | 11:55 | SELL | 397.65 | 393.00 – 397.65 | 393.15 (-1.1%) | Refused: against the daily trend, profit too small for the risk, daily entry cap 10 reached | target | +0.98R | **Wrong** |
| HONASA (3) | 11:55 | BUY | 576.75 | 569.50 – 579.70 | 573.10 (-0.6%) | Refused: profit too small for the risk, strategy switched off, wrong side of the day average price | target | +0.42R | **Wrong** |
| HINDZINC | 11:55 | SELL | 522.60 | 512.50 – 523.00 | 513.10 (-1.8%) | Refused: against the 15-min trend, profit too small for the risk, stop too close | target | +0.43R | **Wrong** |
| LENSKART (2) | 12:00 | BUY | 726.40 | 725.20 – 736.95 | 732.05 (+0.8%) | Refused: profit too small for the risk, daily entry cap 10 reached | target | +0.99R | **Wrong** |
| JINDALSTEL | 12:00 | SELL | 1,091.50 | 1,063.00 – 1,092.80 | 1,063.30 (-2.6%) | Refused: entered too late, profit too small for the risk, daily entry cap 10 reached; Claude on a better price: REJECT | target | +0.52R | **Wrong** |
| SUNTV | 12:00 | SELL | 536.30 | 526.95 – 549.70 | 544.60 (+1.5%) | Refused: wrong side of the day average price, entered too late, too jumpy, profit too small for the risk | target | +1.81R | **Wrong** |
| GESHIP | 12:00 | BUY | 1,547.20 | 1,493.70 – 1,552.80 | 1,524.20 (-1.5%) | Refused: entered too late, against NIFTY, profit too small for the risk | stop | -1.07R | Right |
| DALBHARAT (3) | 12:00 | SELL | 1,353.20 | 1,342.30 – 1,363.80 | 1,349.20 (-0.3%) | Traded | close | +0.35R | Right (profit) |
| JIOFIN (2) | 12:00 | SELL | 200.28 | 194.30 – 200.44 | 194.33 (-3.0%) | Refused: wrong side of the day average price, quality too low, stop too close | target | +0.83R | **Wrong** |
| AUROPHARMA (2) | 12:00 | BUY | 1,945.00 | 1,934.40 – 1,950.00 | 1,944.90 (-0.0%) | Refused: against NIFTY, profit too small for the risk | close | -0.08R | Right |
| PFC | 12:00 | BUY | 306.40 | 300.85 – 306.55 | 301.10 (-1.7%) | Refused: against the 15-min trend, stop too close; Claude on a better price: REJECT | stop | -1.32R | Right |
| AFFLE | 12:05 | SELL | 1,516.10 | 1,498.30 – 1,530.90 | 1,523.40 (+0.5%) | Refused: day move already used up, profit too small for the risk, daily entry cap 10 reached | close | -0.38R | Right |
| COFORGE | 12:05 | BUY | 2,251.60 | 2,245.40 – 2,310.00 | 2,304.50 (+2.3%) | Refused: entered too late, profit too small for the risk, stop too close, daily entry cap 10 reached | target | +1.64R | **Wrong** |
| ATHERENERG (2) | 12:05 | BUY | 2,133.20 | 2,107.40 – 2,136.40 | 2,123.40 (-0.5%) | Refused: against NIFTY, profit too small for the risk, daily entry cap 10 reached | close | -0.53R | Right |
| NAUKRI | 12:05 | BUY | 1,133.40 | 1,126.30 – 1,136.40 | 1,128.90 (-0.4%) | Refused: against the 15-min trend, profit too small for the risk, stop too close, daily entry cap 10 reached | stop | -1.48R | Right |
| 360ONE | 12:05 | SELL | 1,283.10 | 1,268.50 – 1,286.50 | 1,275.70 (-0.6%) | Refused: against the daily trend, entered too late, quality too low, profit too small for the risk, daily entry cap 10 reached | target | +1.54R | **Wrong** |
| ACMESOLAR (2) | 12:10 | BUY | 414.35 | 409.15 – 421.40 | 409.80 (-1.1%) | Refused: against the daily trend, no room left today, profit too small for the risk, stop too close, daily entry cap 10 reached | stop | -1.31R | Right |
| FEDERALBNK (4) | 12:10 | SELL | 337.30 | 336.60 – 339.95 | 337.95 (+0.2%) | Refused: entered too late, profit too small for the risk, daily entry cap 10 reached | close | -0.33R | Right |
| UNOMINDA | 12:10 | BUY | 1,422.00 | 1,414.70 – 1,433.00 | 1,432.90 (+0.8%) | Refused: against the 15-min trend, against NIFTY, wrong side of the day average price, profit too small for the risk, daily entry cap 10 reached | target | +0.79R | **Wrong** |
| OBEROIRLTY (2) | 12:14 | BUY | 1,734.70 | 1,716.00 – 1,739.40 | 1,733.90 (-0.0%) | Refused: no room left today, profit too small for the risk, stop too close, daily entry cap 10 reached | stop | -1.32R | Right |
| MUTHOOTFIN (3) | 12:15 | SELL | 2,454.40 | 2,401.60 – 2,461.40 | 2,405.50 (-2.0%) | Refused: profit too small for the risk, stop too close, daily entry cap 10 reached | target | +0.31R | **Wrong** |
| CDSL (2) | 12:15 | SELL | 1,319.20 | 1,308.00 – 1,322.70 | 1,315.50 (-0.3%) | Refused: wrong side of the day average price, stop too close, daily entry cap 10 reached | target | +1.58R | **Wrong** |
| SUNPHARMA (2) | 12:15 | SELL | 2,147.00 | 2,135.80 – 2,167.90 | 2,165.20 (+0.8%) | Refused: against the daily trend, entered too late, profit too small for the risk, stop too close, daily entry cap 10 reached | stop | -1.23R | Right |
| MRPL | 12:15 | SELL | 143.65 | 141.62 – 143.66 | 142.16 (-1.0%) | Refused: wrong side of the day average price, entered too late, profit too small for the risk, stop too close, daily entry cap 10 reached | target | +1.24R | **Wrong** |
| COALINDIA | 12:15 | SELL | 383.50 | 376.20 – 385.15 | 376.40 (-1.9%) | Refused: profit too small for the risk, stop too close, daily entry cap 10 reached | target | +0.79R | **Wrong** |
| ASIANPAINT | 12:20 | SELL | 2,432.10 | 2,411.90 – 2,434.80 | 2,416.00 (-0.7%) | Refused: wrong side of the day average price, price already past its target or stop, quality too low, stop too close, daily entry cap 10 reached | target | +1.11R | **Wrong** |
| CYIENT (3) | 12:20 | BUY | 1,411.60 | 1,407.00 – 1,434.10 | 1,430.70 (+1.4%) | Refused: stop too close, daily entry cap 10 reached | stop | -1.54R | Right |
| ICICIGI | 12:20 | SELL | 1,697.80 | 1,684.90 – 1,698.40 | 1,687.00 (-0.6%) | Refused: against the daily trend, entered too late, profit too small for the risk, stop too close, daily entry cap 10 reached | close | +0.72R | **Wrong** |
| UJINPHARMA (2) | 12:20 | BUY | 194.74 | 190.00 – 202.99 | 202.39 (+3.9%) | Refused: entered too late, too jumpy, profit too small for the risk, daily entry cap 10 reached | target | +1.74R | **Wrong** |
| V2RETAIL | 12:20 | SELL | 107.13 | 106.83 – 110.80 | 108.99 (+1.7%) | Refused: wrong side of the day average price, too jumpy, day move already used up, profit too small for the risk, strategy switched off, daily entry cap 10 reached | stop | -1.05R | Right |
| UNIONBANK (4) | 12:25 | SELL | 196.62 | 195.72 – 198.75 | 197.19 (+0.3%) | Refused: profit too small for the risk, daily entry cap 10 reached | stop | -1.11R | Right |
| TMCV | 12:30 | BUY | 386.15 | 379.45 – 386.35 | 382.05 (-1.1%) | Refused: price already past its target or stop, stop too close, daily entry cap 10 reached | stop | -1.20R | Right |
| REDINGTON (2) | 12:30 | BUY | 313.85 | 308.70 – 314.50 | 309.35 (-1.4%) | Refused: quality too low, stop too close, daily entry cap 10 reached | stop | -1.18R | Right |
| MAZDOCK | 12:30 | SELL | 1,828.70 | 1,809.30 – 1,829.90 | 1,819.40 (-0.5%) | Refused: wrong side of the day average price, no room left today, profit too small for the risk, stop too close, daily entry cap 10 reached | target | +1.71R | **Wrong** |
| ENGINERSIN | 12:35 | SELL | 334.20 | 328.85 – 334.70 | 334.00 (-0.1%) | Refused: against the daily trend, no room left today, profit too small for the risk, stop too close, strategy switched off, wrong side of the day average price, daily entry cap 10 reached | target | +1.62R | **Wrong** |
| DELHIVERY | 12:40 | SELL | 460.00 | 458.00 – 460.40 | 458.90 (-0.2%) | Refused: profit too small for the risk, stop too close, daily entry cap 10 reached | close | +0.23R | About even |
| HSCL | 12:45 | BUY | 542.70 | 536.05 – 550.00 | 539.75 (-0.5%) | Refused: stop too close, daily entry cap 10 reached | stop | -1.11R | Right |
| LLOYDSME (3) | 12:45 | SELL | 1,527.40 | 1,461.60 – 1,549.00 | 1,464.40 (-4.1%) | Refused: no room left today, profit too small for the risk, daily entry cap 10 reached | stop | -1.12R | Right |
| INDIANB | 12:45 | SELL | 839.35 | 832.90 – 841.25 | 834.20 (-0.6%) | Refused: wrong side of the day average price, stop too close, daily entry cap 10 reached | target | +1.54R | **Wrong** |
| BLACKBUCK | 12:45 | SELL | 544.10 | 542.70 – 549.70 | 545.75 (+0.3%) | Refused: wrong part of the day range, profit too small for the risk, daily entry cap 10 reached | close | -0.26R | Right |
| RBLBANK (2) | 12:45 | SELL | 405.25 | 402.85 – 408.40 | 405.80 (+0.1%) | Refused: against the daily trend, day move already used up, profit too small for the risk, daily entry cap 10 reached | close | -0.18R | Right |
| FRACTAL | 12:45 | SELL | 845.85 | 833.40 – 860.00 | 859.95 (+1.7%) | Refused: against the daily trend, wrong side of the day average price, stop too close, daily entry cap 10 reached | target | +1.83R | **Wrong** |
| SVATANTRA (2) | 12:45 | SELL | 107.11 | 106.95 – 108.48 | 108.12 (+0.9%) | Refused: wrong part of the day range, profit too small for the risk, stop too close, daily entry cap 10 reached | stop | -1.14R | Right |
| ONGC | 12:45 | SELL | 213.83 | 212.90 – 214.10 | 213.16 (-0.3%) | Refused: wrong side of the day average price, entered too late, quality too low, profit too small for the risk, stop too close, daily entry cap 10 reached | target | +0.72R | **Wrong** |
| AONESTEELS (2) | 12:45 | SELL | 406.85 | 385.75 – 408.20 | 385.75 (-5.2%) | Refused: wrong side of the day average price, too jumpy, day move already used up, profit too small for the risk, daily entry cap 10 reached | target | +1.94R | **Wrong** |
| GODREJPROP (2) | 12:50 | SELL | 1,750.10 | 1,739.30 – 1,757.70 | 1,749.00 (-0.1%) | Refused: profit too small for the risk, stop too close, daily entry cap 10 reached | close | -0.03R | Right |
| POLICYBZR | 13:00 | BUY | 1,247.50 | 1,245.00 – 1,279.60 | 1,265.30 (+1.4%) | Refused: entered too late, profit too small for the risk, daily entry cap 10 reached | target | +2.01R | **Wrong** |
| GODREJCP | 13:00 | SELL | 835.35 | 830.40 – 842.70 | 833.50 (-0.2%) | Refused: wrong side of the day average price, stop too close, daily entry cap 10 reached | stop | -1.45R | Right |
| MEDANTA (2) | 13:00 | SELL | 1,595.80 | 1,593.40 – 1,640.00 | 1,601.00 (+0.3%) | Refused: against the daily trend, profit too small for the risk, daily entry cap 10 reached | stop | -1.08R | Right |
| MARICO | 13:00 | SELL | 939.15 | 933.70 – 943.15 | 940.20 (+0.1%) | Refused: against the daily trend, no room left today, profit too small for the risk, stop too close, daily entry cap 10 reached | target | +1.62R | **Wrong** |
| CLEANMAX | 13:00 | SELL | 1,302.30 | 1,289.00 – 1,321.30 | 1,317.40 (+1.2%) | Refused: profit too small for the risk, daily entry cap 10 reached | close | -0.63R | Right |
| JPL (2) | 13:10 | SELL | 1,359.40 | 1,343.00 – 1,369.80 | 1,358.90 (-0.0%) | Refused: no room left today, quality too low, profit too small for the risk, stop too close, daily entry cap 10 reached | target | +1.70R | **Wrong** |
| PARAS | 13:10 | SELL | 1,472.30 | 1,460.50 – 1,477.40 | 1,470.20 (-0.1%) | Refused: against the daily trend, wrong side of the day average price, no room left today, profit too small for the risk, stop too close, daily entry cap 10 reached | stop | -1.29R | Right |
| KALYANKJIL | 13:10 | SELL | 723.35 | 716.50 – 725.85 | 724.45 (+0.2%) | Refused: against the daily trend, entered too late, profit too small for the risk | close | -0.14R | Right |
| WIPRO (3) | 13:20 | SELL | 183.10 | 182.53 – 183.37 | 182.81 (-0.2%) | Order placed, price never came; Claude: CONFIRM | close | +0.20R | About even |
| SKYWAYS | 13:20 | SELL | 114.11 | 113.00 – 115.49 | 114.09 (-0.0%) | Refused: against the daily trend, too jumpy, day move already used up, profit too small for the risk | close | +0.10R | About even |
| M&MFIN (2) | 13:25 | SELL | 263.35 | 262.30 – 266.00 | 265.00 (+0.6%) | Refused: profit too small for the risk | close | -0.51R | Right |
| TORNTPOWER | 13:25 | BUY | 1,215.50 | 1,205.00 – 1,220.00 | 1,212.40 (-0.3%) | Refused: no room left today, profit too small for the risk, stop too close | stop | -1.29R | Right |
| SAMMAANCAP | 13:25 | SELL | 116.74 | 116.71 – 119.80 | 117.22 (+0.4%) | Refused: wrong side of the day average price, day move already used up, profit too small for the risk, stop too close | stop | -1.31R | Right |
| RUBICON | 13:25 | BUY | 2,034.00 | 2,026.80 – 2,146.90 | 2,130.90 (+4.8%) | Refused: against the 15-min trend, entered too late, too jumpy, profit too small for the risk | target | +0.97R | **Wrong** |
| CEMPRO (2) | 13:30 | SELL | 1,290.30 | 1,283.10 – 1,303.60 | 1,298.00 (+0.6%) | Refused: day move already used up, profit too small for the risk | close | -0.31R | Right |
| APOLLO | 13:30 | BUY | 403.90 | 402.50 – 406.80 | 405.55 (+0.4%) | Refused: stop too close | close | +1.19R | **Wrong** |
| BAJAJFINSV (2) | 13:30 | SELL | 1,810.70 | 1,803.20 – 1,813.50 | 1,805.30 (-0.3%) | Refused: wrong side of the day average price, profit too small for the risk, stop too close | close | +0.60R | **Wrong** |
| ITC | 13:30 | BUY | 295.15 | 293.50 – 295.45 | 293.80 (-0.5%) | Refused: against the 15-min trend, stop too close | stop | -1.40R | Right |
| URBANCO | 13:30 | BUY | 199.03 | 198.50 – 200.99 | 199.61 (+0.3%) | Refused: quality too low, stop too close | close | +0.30R | About even |
| ETERNAL | 13:30 | SELL | 412.20 | 410.80 – 413.95 | 412.90 (+0.2%) | Refused: against the 15-min trend, against the daily trend, profit too small for the risk, stop too close | close | -0.47R | Right |
| ANTHEM | 13:30 | SELL | 1,072.20 | 1,071.30 – 1,090.00 | 1,079.60 (+0.7%) | Refused: against the daily trend, quality too low, stop too close | stop | -1.15R | Right |
| BBOX | 13:35 | SELL | 945.05 | 942.30 – 964.00 | 958.05 (+1.4%) | Refused: wrong side of the day average price, day move already used up, profit too small for the risk, stop too close | stop | -1.16R | Right |
| JYOTICNC | 13:35 | BUY | 1,186.50 | 1,184.30 – 1,211.00 | 1,206.10 (+1.7%) | Refused: stop too close | target | +3.02R | **Wrong** |
| NAM-INDIA (2) | 13:35 | SELL | 962.35 | 955.00 – 966.95 | 957.95 (-0.5%) | Refused: stop too close | stop | -1.24R | Right |
| MAHABANK (4) | 13:40 | BUY | 86.68 | 86.02 – 87.56 | 86.32 (-0.4%) | Refused: profit too small for the risk | close | -0.52R | Right |
| SUDEEPPHRM | 13:40 | SELL | 1,534.40 | 1,514.10 – 1,541.30 | 1,540.00 (+0.4%) | Refused: against the 15-min trend, against the daily trend, wrong side of the day average price, quality too low, profit too small for the risk | target | +0.93R | **Wrong** |
| JMFINANCIL | 13:40 | BUY | 111.00 | 110.40 – 112.50 | 110.40 (-0.5%) | Refused: no room left today, profit too small for the risk, stop too close | target | +1.75R | **Wrong** |
| LUPIN (2) | 13:45 | BUY | 2,091.60 | 2,085.00 – 2,102.90 | 2,089.80 (-0.1%) | Refused: stop too close; Claude on a better price: REJECT | target | +1.28R | **Wrong** |
| DLF | 13:45 | SELL | 773.45 | 770.40 – 778.65 | 775.85 (+0.3%) | Refused: no room left today, profit too small for the risk, stop too close | stop | -1.29R | Right |
| ANJALILAB | 13:50 | BUY | 815.40 | 804.40 – 834.00 | 828.00 (+1.5%) | Refused: post-Claude R:R 1.62 < 1.7; Claude: CONFIRM | target | +1.69R | **Wrong** |
| CAMS (2) | 13:50 | SELL | 693.40 | 684.00 – 694.25 | 685.30 (-1.2%) | Refused: wrong side of the day average price, no room left today, profit too small for the risk, stop too close | target | +1.63R | **Wrong** |
| SMT | 13:52 | SELL | 642.95 | 635.55 – 644.05 | 637.45 (-0.9%) | Refused: too jumpy, day move already used up, profit too small for the risk | close | +0.04R | About even |
| GENESYS (2) | 13:55 | BUY | 169.33 | 155.10 – 171.30 | 158.03 (-6.7%) | Refused: against the 15-min trend, against the daily trend, too jumpy, day move already used up, profit too small for the risk | stop | -1.03R | Right |
| CIPLA (2) | 13:55 | BUY | 1,508.20 | 1,501.70 – 1,516.70 | 1,503.60 (-0.3%) | Refused: against NIFTY, quality too low, profit too small for the risk, stop too close | target | +0.70R | **Wrong** |
| BAJAJHCARE (2) | 13:55 | SELL | 493.80 | 491.60 – 507.00 | 499.70 (+1.2%) | Refused: against the daily trend, too jumpy, day move already used up, profit too small for the risk | stop | -1.08R | Right |
| KPITTECH (2) | 13:55 | SELL | 539.00 | 535.60 – 540.85 | 536.70 (-0.4%) | Refused: profit too small for the risk, stop too close; Claude on a better price: REJECT | close | +0.38R | **Wrong** |
| INDIAMART | 13:55 | SELL | 1,391.10 | 1,385.00 – 1,402.50 | 1,387.90 (-0.2%) | Refused: day move already used up, profit too small for the risk, stop too close, strategy switched off, wrong side of the day average price | stop | -1.24R | Right |
| SWIGGY (2) | 14:00 | BUY | 204.09 | 199.57 – 204.61 | 200.11 (-2.0%) | Refused: against the 15-min trend, stop too close | stop | -1.17R | Right |
| PETRONET | 14:00 | BUY | 344.40 | 343.15 – 346.50 | 346.00 (+0.5%) | Refused: profit too small for the risk, stop too close | target | +0.57R | **Wrong** |
| POWERGRID (3) | 14:00 | BUY | 265.70 | 264.60 – 266.30 | 264.80 (-0.3%) | Refused: against the 15-min trend, stop too close | stop | -1.28R | Right |
| AEGISLOG (2) | 14:00 | BUY | 1,590.90 | 1,589.40 – 1,633.00 | 1,620.50 (+1.9%) | Refused: no room left today, profit too small for the risk, stop too close | target | +1.88R | **Wrong** |
| INOXINDIA | 14:00 | BUY | 2,690.00 | 2,601.90 – 2,695.50 | 2,608.50 (-3.0%) | Refused: profit too small for the risk, stop too close | stop | -1.14R | Right |
| HINDUNILVR (2) | 14:00 | BUY | 2,123.30 | 2,111.80 – 2,129.80 | 2,115.50 (-0.4%) | Refused: against the 15-min trend, entered too late, quality too low, profit too small for the risk, stop too close | stop | -1.30R | Right |
| ASTRAMICRO | 14:00 | BUY | 1,858.00 | 1,845.60 – 1,875.00 | 1,868.90 (+0.6%) | Refused: no room left today, profit too small for the risk | close | +0.46R | **Wrong** |
| ENCUBE | 14:10 | SELL | 1,049.40 | 1,047.35 – 1,092.00 | 1,086.45 (+3.5%) | Refused: Claude not sure; Claude: CAUTION | stop | -1.07R | Right |
| PNB | 14:10 | BUY | 142.64 | 142.37 – 143.09 | 142.61 (-0.0%) | Refused: against NIFTY, profit too small for the risk, stop too close | close | +0.01R | About even |
| ASHOKA | 14:10 | SELL | 104.40 | 102.50 – 104.46 | 104.02 (-0.4%) | Refused: day move already used up, quality too low, profit too small for the risk, stop too close | target | +1.86R | **Wrong** |
| GREAVESCOT (4) | 14:15 | BUY | 354.30 | 349.65 – 359.20 | 353.35 (-0.3%) | Refused: profit too small for the risk, stop too close | stop | -1.15R | Right |
| KRISHANA (2) | 14:15 | BUY | 249.62 | 247.95 – 250.89 | 248.40 (-0.5%) | Refused: Claude refused this setup at 14:15: Bounce fails at 249.9 with weak cl; Claude: CAUTION; Claude on a better price: REJECT | close | -0.35R | Right |
| BLS (2) | 14:15 | BUY | 272.24 | 270.23 – 277.00 | 273.93 (+0.6%) | Refused: too jumpy, after 14:30 | close | +0.07R | About even |
| INCRDFIN | 14:15 | BUY | 147.01 | 146.65 – 149.80 | 148.55 (+1.0%) | Refused: Claude not sure; Claude: CAUTION | close | +0.52R | **Wrong** |
| JUBLFOOD | 14:15 | BUY | 405.65 | 402.60 – 405.80 | 403.10 (-0.6%) | Refused: against the 15-min trend, stop too close | stop | -1.41R | Right |
| IPCALAB (3) | 14:20 | SELL | 1,859.90 | 1,810.50 – 1,877.40 | 1,829.00 (-1.7%) | Refused: against the 15-min trend, stop too close | stop | -1.27R | Right |
| PVRINOX (2) | 14:20 | BUY | 1,620.70 | 1,617.00 – 1,626.00 | 1,622.30 (+0.1%) | Refused: day move already used up, profit too small for the risk, stop too close | close | -0.20R | Right |
| ARIS | 14:20 | BUY | 188.17 | 186.22 – 188.90 | 187.15 (-0.5%) | Refused: wrong side of the day average price, against NIFTY, too jumpy, quality too low, profit too small for the risk | stop | -1.13R | Right |
| ABCAPITAL | 14:20 | SELL | 400.30 | 399.25 – 402.40 | 400.00 (-0.1%) | Refused: wrong side of the day average price, no room left today, profit too small for the risk, stop too close | stop | -1.40R | Right |
| DHOOTTRANS (2) | 14:25 | BUY | 1,906.40 | 1,904.50 – 1,947.00 | 1,937.30 (+1.6%) | Refused: profit too small for the risk | target | +0.53R | **Wrong** |
| RBA | 14:27 | BUY | 87.91 | 86.31 – 88.00 | 86.64 (-1.4%) | Refused: against the daily trend, wrong side of the day average price, no room left today, profit too small for the risk, stop too close | stop | -1.20R | Right |
| STAR | 14:30 | BUY | 973.85 | 972.85 – 975.20 | 973.85 (+0.0%) | Refused: profit too small for the risk, after 14:30 | close | -0.05R | Right |
| POLYMED | 14:30 | BUY | 1,895.20 | 1,876.20 – 1,911.60 | 1,889.80 (-0.3%) | Refused: against NIFTY, wrong part of the day range, quality too low, profit too small for the risk, after 14:30 | target | +0.22R | About even |
| ABDL | 14:30 | BUY | 864.00 | 853.05 – 866.95 | 854.75 (-1.1%) | Refused: profit too small for the risk, after 14:30 | stop | -1.12R | Right |
| HYUNDAI | 14:30 | SELL | 1,804.80 | 1,797.60 – 1,806.90 | 1,799.30 (-0.3%) | Refused: stop too close, after 14:30 | close | +0.88R | **Wrong** |
| TECHM | 14:35 | BUY | 911.45 | 911.05 – 916.50 | 915.75 (+0.5%) | Refused: profit too small for the risk, stop too close, after 14:30 | close | +0.38R | **Wrong** |
| LODHA | 14:35 | BUY | 1,226.10 | 1,224.10 – 1,254.70 | 1,253.60 (+2.2%) | Refused: against NIFTY, day move already used up, quality too low, profit too small for the risk, stop too close, after 14:30 | target | +1.84R | **Wrong** |
| LAURUSLABS | 14:40 | BUY | 2,693.00 | 2,659.30 – 2,694.60 | 2,665.50 (-1.0%) | Refused: wrong part of the day range, too jumpy, profit too small for the risk, after 14:30 | close | -0.63R | Right |