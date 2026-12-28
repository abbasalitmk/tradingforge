# Every stock the system found on 28 December 2026, checked against real prices

Prices: Upstox 1-minute candles. "R" is the money risked on a trade: with ₹540 at risk, `+1R` is ₹540 profit and `-1R` is ₹540 loss. All results are after charges.

## In short

- **Trades:** real account 2 trades, `-₹157` (AUBANK `-₹623`, CDSL `+₹466`). Paper 4 trades, `-₹951`.
- **Setups found:** 300 on 181 stocks. If every one had been traded, the average would have been `-0.31R` each. Refusing them was right on average.
- **Decisions, all 300:** 187 refusals right, 80 wrong (the stock made at least `+0.3R`), 31 about even; 2 traded, one profit and one loss.
- **The wrong refusals cannot be picked out beforehand by loosening one rule.** The 80 missed winners add up to `+81R`; the 187 avoided losers to `-177R`.

## Why the trades lost

| Trade | What happened |
|---|---|
| AUBANK short, 09:32 (real and paper) | Sold after the price had already fallen; it turned and hit the stop at 13:06. Claude's yes was two minutes old and no longer valid. That fault was fixed at 14:06. |
| NATIONALUM short (paper) | Gemini and Groq objected, Claude said yes; half size, stopped out. |
| APLAPOLLO short (paper) | Went nowhere; closed at `-0.07R`. |
| CDSL short (real and paper) | Right direction; closed at 15:05 with `+0.9R`. |

## Why there was no trade after 09:56

| What stopped the setups | Setups with this reason (of 300) |
|---|---|
| Stop too close to the price | 274 |
| Too little profit for the risk | 216 |
| Against the daily trend | 80 |
| Against the NIFTY | 78 |
| After 14:00, the last entry time | 63 |
| NIFTY without direction | 51 |

Most setups have more than one reason. **Only 4 were stopped by the NIFTY alone, and all 4 would have made money** (`+0.5R` to `+2.1R`): BLUESTARCO twice, SHILPAMED and PFOCUS. That rule was changed at 14:06: a strong setup now goes to Claude even against or without the NIFTY.

Making the stop wider to let the others through does not help: 5,720 such setups over 46 days made `-0.09R` each.

## CUPID

CUPID was on the scan list from 09:20. It fell from 396 to 381 by 10:00, stood still, and fell again to 371 only after 14:15. The system found one short, at 09:35 at 388.90, and refused it: entered too late and too little profit for the risk. That short would have been **stopped out within two minutes** (the price went to 392.70, the stop was 392.67) before the big fall. The second fall came after the last entry time.

On the whole market: 68 liquid stocks moved 3% or more after 09:30. 67 of them were on the scan list. For 33 no strategy gave a signal, 4 had one only in the wrong direction, and 31 had a right one that was refused. So the scan finds the stocks; the strategies are the weak part.

## What 115 sessions say about the strategies

The real engine was run again over 330 liquid stocks: 1 June – 25 September (69 sessions) and 19 October – 28 December (46). It found 41,296 setups. Results are after charges, **before Claude's answer**.

| Setups that passed every rule | June – September | October – December |
|---|---|---|
| All | `-0.20R` (1,005) | `-0.08R` (884) |
| With the NIFTY | `-0.33R` (388) | `-0.14R` (429) |
| Strong, NIFTY without direction | `-0.10R` (362) | `+0.02R` (215) |
| Strong, against the NIFTY | `-0.13R` (255) | `-0.07R` (240) |

| Strategy, passed every rule | June – September | October – December |
|---|---|---|
| ORB_SUPERTREND | `-0.18R` (336) | `-0.06R` (217) |
| SUPERTREND_MOMENTUM | `-0.27R` (151) | `-0.06R` (142) |
| INSIDE_BAR_15M | `-0.07R` (113) | `+0.17R` (106) |
| SMC_STRUCTURE_15M | `-0.14R` (95) | `-0.22R` (89) |
| VWAP_PULLBACK | `-0.30R` (86) | `-0.24R` (91) |
| SMC_STRUCTURE | `-0.19R` (58) | `-0.16R` (71) |

- **No strategy with 30 or more trades in each period made money in both.** This is the main reason for the losses.
- **The NIFTY direction does not pick better trades.** Strong setups against it or without it did better than those with it, in both periods.
- **Unusually busy stocks are better than quiet ones** in both periods: from `-0.32R` / `-0.27R` (under 0.7 times the usual volume) to `-0.15R` / `-0.13R` (over 2.5 times). Better, but still not profitable, and it does not help among setups that already passed every rule.
- **Tested and dropped:** buying or selling the break of the first 30 minutes on the 10 busiest stocks. `+0.10R` in the recent months, `-0.03R` in June – September.

## Claude's part

| Claude's answer | Real and paper trades | Setups replayed on 24 December |
|---|---|---|
| CONFIRM | `+0.24R` (16) | `+0.10R` (55) |
| CAUTION | `-0.27R` (11) | `-0.15R` (47) |

These are small numbers, but they point the same way. Today was a weak day for Claude: its 10 CONFIRMs would have averaged `-0.37R`.

## What was changed tonight

1. **Claude not sure = no trade.** Until now a strategy in the top list still traded at half size on CAUTION. AUBANK and APLAPOLLO on paper today were such trades; both lost. Paper and real alike.
2. **Every setup now shows how busy the stock is** against its usual volume by that time (Setups screen and history). It is recorded only; no rule uses it.
3. **The AI review screen says what is really on.** The AI review was never off: 20 checks today by 3 local models, Gemini and Groq, then Claude. Two switches said "off" although "PAPER = LIVE rules" overrides them.

Already changed at 14:06 and working from 29 December: strong setups against or without the NIFTY go to Claude instead of being blocked.

## Claude for F&O: the plan

F&O is checked by the five other models but not by Claude. Step 1: Claude gives its opinion on every F&O entry and it is only recorded. Step 2: after 20 graded trades, compare CONFIRM with the rest. Step 3: let it decide only if CONFIRM is clearly better. Not built yet; F&O had no trade today.

## Every stock

One line per stock: the setup that came closest to a trade. A number after the name means several setups. "Result" is what the setup made, or would have made, up to 15:05 with its own stop and target, after charges. "Wrong" means a refused setup that would have made `+0.3R` or more. Decisions are those of the real account; APLAPOLLO and NATIONALUM were traded on paper.

| Stock | Found | Side | Price then | Lowest – highest after | Price at 15:05 | Decision and reasons | Ended at | Result | Decision was |
|---|---|---|---|---|---|---|---|---|---|
| ETERNAL (3) | 09:21 | SELL | 406.90 | 405.30 – 412.25 | 409.75 (+0.7%) | Refused: against the daily trend, stop too close | stop | -1.23R | Right |
| NTPC | 09:21 | SELL | 312.85 | 312.75 – 318.40 | 317.15 (+1.4%) | Refused: against the 15-min trend, quality too low, stop too close | stop | -1.10R | Right |
| TATASTEEL (2) | 09:21 | SELL | 157.26 | 156.80 – 158.20 | 157.98 (+0.5%) | Refused: against NIFTY, quality too low, stop too close | close | -0.67R | Right |
| WIPRO | 09:21 | BUY | 182.58 | 181.03 – 182.83 | 182.27 (-0.2%) | Refused: wrong side of the day average price, profit too small for the risk, stop too close | stop | -1.12R | Right |
| APLAPOLLO (3) | 09:30 | SELL | 1,593.40 | 1,588.70 – 1,606.20 | 1,593.20 (-0.0%) | Refused: price ran away while Claude was checking; Claude: CAUTION | close | -0.01R | Right |
| TATAPOWER (2) | 09:30 | SELL | 314.60 | 313.50 – 318.25 | 315.45 (+0.3%) | Refused: stop too close | stop | -1.17R | Right |
| JPL (2) | 09:30 | SELL | 1,359.30 | 1,358.30 – 1,373.80 | 1,372.80 (+1.0%) | Refused: quality too low, stop too close | stop | -1.67R | Right |
| JSWINFRA | 09:30 | SELL | 319.65 | 318.05 – 326.00 | 325.30 (+1.8%) | Refused: quality too low, profit too small for the risk | stop | -1.06R | Right |
| SRF (2) | 09:30 | SELL | 2,404.30 | 2,402.60 – 2,476.40 | 2,460.50 (+2.3%) | Refused: wrong side of the day average price, quality too low, profit too small for the risk | stop | -1.09R | Right |
| HDFCBANK | 09:30 | SELL | 852.60 | 851.10 – 861.80 | 858.45 (+0.7%) | Refused: against the daily trend, stop too close; Claude: CAUTION | stop | -1.12R | Right |
| AUBANK (2) | 09:30 | SELL | 946.30 | 946.10 – 960.50 | 957.50 (+1.2%) | Traded | stop | -1.15R | **Wrong (loss)** |
| CUPID | 09:35 | SELL | 388.50 | 371.00 – 392.70 | 374.60 (-3.6%) | Refused: against the 15-min trend, entered too late, profit too small for the risk | stop | -1.10R | Right |
| ATHERENERG (2) | 09:40 | SELL | 2,126.70 | 2,112.00 – 2,174.90 | 2,159.60 (+1.5%) | Refused: against the daily trend, stop too close | target | +1.54R | **Wrong** |
| PGEL (3) | 09:40 | SELL | 534.55 | 529.30 – 550.80 | 550.20 (+2.9%) | Refused: stop too close | stop | -1.18R | Right |
| PARAGMILK | 09:41 | SELL | 343.50 | 341.55 – 348.60 | 345.60 (+0.6%) | Refused: against the 15-min trend, entered too late, profit too small for the risk | close | -0.21R | Right |
| AVALON (2) | 09:41 | SELL | 2,294.10 | 2,204.40 – 2,307.60 | 2,206.20 (-3.8%) | Refused: against the 15-min trend, against the daily trend, entered too late, profit too small for the risk | target | +0.01R | About even |
| SBC (2) | 09:41 | SELL | 77.94 | 76.61 – 78.47 | 77.21 (-0.9%) | Refused: against the 15-min trend, against the daily trend, entered too late, profit too small for the risk | target | +0.14R | About even |
| LUMAXTECH (4) | 09:45 | BUY | 2,633.40 | 2,605.20 – 2,774.70 | 2,717.90 (+3.2%) | Refused: against NIFTY, profit too small for the risk; Claude: REJECT | target | +0.85R | **Wrong** |
| ACE | 09:45 | BUY | 1,333.60 | 1,316.00 – 1,341.70 | 1,324.10 (-0.7%) | Refused: against NIFTY, profit too small for the risk | close | -0.49R | Right |
| JUBLFOOD (2) | 09:45 | SELL | 410.45 | 408.40 – 415.50 | 409.85 (-0.1%) | Refused: profit too small for the risk, stop too close | target | +0.77R | **Wrong** |
| RECLTD (2) | 09:45 | SELL | 279.10 | 277.75 – 281.95 | 280.55 (+0.5%) | Refused: entered too late, profit too small for the risk, stop too close | stop | -1.16R | Right |
| BANDHANBNK | 09:50 | SELL | 150.56 | 149.50 – 152.06 | 150.36 (-0.1%) | Refused: against the 15-min trend, entered too late, profit too small for the risk, stop too close | stop | -1.31R | Right |
| ITC (3) | 09:50 | BUY | 296.95 | 293.95 – 298.15 | 295.90 (-0.4%) | Refused: against NIFTY, stop too close | stop | -1.13R | Right |
| BLUESTARCO (4) | 09:55 | BUY | 1,615.10 | 1,609.10 – 1,649.30 | 1,637.80 (+1.4%) | Refused: against NIFTY; Claude: CAUTION | target | +1.57R | **Wrong** |
| NATIONALUM | 09:55 | SELL | 286.00 | 285.30 – 292.35 | 291.95 (+2.1%) | Refused: order of only ₹859, below the ₹2,000 minimum; Claude: CONFIRM; Claude on a better price: REJECT | stop | -1.11R | Right |
| CDSL (2) | 09:55 | SELL | 1,350.40 | 1,336.50 – 1,359.20 | 1,337.30 (-1.0%) | Traded | close | +0.89R | Right (profit) |
| SHILPAMED (4) | 10:01 | BUY | 978.40 | 972.45 – 999.00 | 986.95 (+0.9%) | Refused: against NIFTY; Claude: CONFIRM | close | +0.49R | **Wrong** |
| INOXINDIA | 10:10 | SELL | 2,662.80 | 2,635.60 – 2,687.10 | 2,677.10 (+0.5%) | Refused: against the 15-min trend, against the daily trend, profit too small for the risk, stop too close | stop | -1.16R | Right |
| ONGC (2) | 10:15 | SELL | 215.13 | 213.00 – 215.83 | 215.50 (+0.2%) | Refused: entered too late, NIFTY flat, quality too low, profit too small for the risk, stop too close | target | +1.50R | **Wrong** |
| RAINBOW | 10:15 | SELL | 1,298.30 | 1,298.60 – 1,319.80 | 1,314.50 (+1.2%) | Refused: against the daily trend, wrong side of the day average price; Claude: CAUTION | stop | -1.12R | Right |
| BLS | 10:15 | SELL | 272.72 | 271.94 – 281.13 | 275.00 (+0.8%) | Refused: against the daily trend, NIFTY flat, quality too low | stop | -1.05R | Right |
| RELIANCE | 10:20 | BUY | 1,235.90 | 1,225.50 – 1,237.70 | 1,229.60 (-0.5%) | Refused: against the daily trend, NIFTY flat, profit too small for the risk, stop too close | stop | -1.45R | Right |
| ROLEXRINGS | 10:20 | BUY | 190.69 | 190.24 – 194.45 | 191.35 (+0.3%) | Refused: against the 15-min trend, entered too late, NIFTY flat, profit too small for the risk; Claude: CAUTION | target | +1.66R | **Wrong** |
| GABRIEL | 10:20 | BUY | 1,480.20 | 1,455.00 – 1,482.00 | 1,464.20 (-1.1%) | Refused: NIFTY flat, day move already used up, profit too small for the risk | stop | -1.09R | Right |
| JIOFIN | 10:25 | BUY | 203.50 | 202.37 – 204.10 | 203.86 (+0.2%) | Refused: against the daily trend, entered too late, NIFTY flat, profit too small for the risk | close | +0.09R | About even |
| LAURUSLABS | 10:25 | SELL | 2,827.20 | 2,800.00 – 2,860.00 | 2,826.40 (-0.0%) | Refused: against the daily trend, NIFTY flat, profit too small for the risk, stop too close | target | +0.61R | **Wrong** |
| PVRINOX (2) | 10:25 | SELL | 1,589.00 | 1,575.50 – 1,601.00 | 1,596.90 (+0.5%) | Refused: entered too late, against NIFTY, profit too small for the risk; Claude: CONFIRM | close | -0.72R | Right |
| IOC (3) | 10:30 | BUY | 146.82 | 146.32 – 147.02 | 146.88 (+0.0%) | Refused: NIFTY flat, stop too close | close | -0.04R | Right |
| KARURVYSYA | 10:30 | BUY | 311.55 | 309.20 – 314.50 | 314.00 (+0.8%) | Refused: against the daily trend, NIFTY flat, profit too small for the risk | target | +0.49R | **Wrong** |
| LENSKART | 10:30 | BUY | 716.50 | 713.05 – 719.85 | 716.60 (+0.0%) | Refused: NIFTY flat, profit too small for the risk | close | -0.09R | Right |
| UJJIVANSFB | 10:30 | SELL | 52.36 | 52.18 – 53.21 | 53.01 (+1.2%) | Refused: against NIFTY, stop too close; Claude: CAUTION | stop | -1.14R | Right |
| SAIL | 10:30 | SELL | 149.94 | 148.00 – 150.45 | 149.75 (-0.1%) | Refused: NIFTY flat, stop too close | target | +1.40R | **Wrong** |
| PAISALO (3) | 10:30 | SELL | 73.05 | 66.96 – 73.20 | 71.20 (-2.5%) | Refused: NIFTY flat, profit too small for the risk; Claude: CONFIRM | target | +1.29R | **Wrong** |
| GODFRYPHLP (2) | 10:30 | BUY | 1,640.30 | 1,610.30 – 1,660.60 | 1,612.40 (-1.7%) | Refused: against the daily trend, NIFTY flat, profit too small for the risk; Claude: CAUTION | stop | -1.06R | Right |
| TONBO | 10:35 | SELL | 1,753.10 | 1,734.20 – 1,772.00 | 1,741.50 (-0.7%) | Refused: against NIFTY, profit too small for the risk, stop too close; Claude: CAUTION | stop | -1.10R | Right |
| CAMS (2) | 10:35 | SELL | 707.95 | 706.00 – 714.45 | 710.30 (+0.3%) | Refused: against NIFTY, profit too small for the risk, stop too close | stop | -1.26R | Right |
| SHUKRAMED (2) | 10:35 | SELL | 100.33 | 99.05 – 100.88 | 100.83 (+0.5%) | Refused: against the daily trend, NIFTY flat; Claude: CAUTION | close | -0.40R | Right |
| AEROFLEX | 10:35 | SELL | 520.75 | 511.65 – 522.55 | 516.00 (-0.9%) | Refused: against NIFTY, profit too small for the risk, stop too close | target | +1.17R | **Wrong** |
| KPITTECH | 10:35 | SELL | 536.25 | 536.00 – 544.00 | 541.55 (+1.0%) | Refused: NIFTY flat, wrong side of the day average price, already traded today, profit too small for the risk, stop too close | stop | -1.21R | Right |
| SUNPHARMA (2) | 10:35 | BUY | 2,145.00 | 2,145.00 – 2,160.00 | 2,149.00 (+0.2%) | Refused: against the 15-min trend, NIFTY flat, profit too small for the risk | target | +0.55R | **Wrong** |
| AARTIPHARM | 10:35 | SELL | 1,204.40 | 1,190.00 – 1,214.90 | 1,192.00 (-1.0%) | Refused: against the daily trend, NIFTY flat, stop too close | stop | -1.21R | Right |
| NYKAA | 10:40 | BUY | 379.95 | 374.90 – 380.35 | 375.20 (-1.3%) | Refused: NIFTY flat, breakout failed, stop too close; Claude: CAUTION | stop | -1.11R | Right |
| RBLBANK | 10:40 | BUY | 415.00 | 409.20 – 415.25 | 413.55 (-0.3%) | Refused: NIFTY flat, breakout failed, profit too small for the risk, stop too close | stop | -1.12R | Right |
| TECHNOCRAF | 10:45 | SELL | 464.00 | 409.30 – 495.90 | 492.95 (+6.2%) | Refused: NIFTY flat, too jumpy, day move already used up, profit too small for the risk | target | +1.76R | **Wrong** |
| LICHSGFIN (2) | 10:45 | SELL | 565.50 | 559.75 – 567.75 | 560.55 (-0.9%) | Refused: against the daily trend, NIFTY flat, profit too small for the risk, stop too close | target | +0.83R | **Wrong** |
| KAYNES | 10:45 | BUY | 2,707.30 | 2,686.20 – 2,733.50 | 2,729.80 (+0.8%) | Refused: against the daily trend, NIFTY flat, profit too small for the risk | target | +0.72R | **Wrong** |
| INDIANB | 10:55 | BUY | 873.70 | 865.25 – 874.45 | 866.45 (-0.8%) | Refused: profit too small for the risk, stop too close | close | -0.80R | Right |
| SBILIFE | 10:55 | BUY | 1,737.00 | 1,721.00 – 1,744.10 | 1,725.90 (-0.6%) | Refused: NIFTY flat, already traded today, profit too small for the risk, stop too close | target | +0.43R | **Wrong** |
| INTEGRIS | 10:55 | BUY | 574.10 | 563.55 – 588.15 | 578.00 (+0.7%) | Refused: against the 15-min trend; Claude: CAUTION | stop | -1.09R | Right |
| MAZDOCK (2) | 10:55 | BUY | 1,875.70 | 1,860.00 – 1,877.40 | 1,863.20 (-0.7%) | Refused: against the daily trend, stop too close; Claude: CAUTION | close | -0.85R | Right |
| LT | 10:55 | BUY | 4,229.70 | 4,216.60 – 4,252.90 | 4,220.00 (-0.2%) | Refused: stop too close, price above ₹3,000 | close | -0.56R | Right |
| TDPOWERSYS | 11:00 | SELL | 613.90 | 609.00 – 615.00 | 611.70 (-0.4%) | Refused: against NIFTY, profit too small for the risk, stop too close | target | +0.64R | **Wrong** |
| PETRONET (3) | 11:00 | BUY | 342.45 | 339.90 – 344.00 | 343.35 (+0.3%) | Refused: entered too late, stop too close | stop | -1.24R | Right |
| FORTIS (2) | 11:00 | BUY | 912.55 | 910.10 – 919.05 | 913.45 (+0.1%) | Refused: entered too late, profit too small for the risk | close | -0.02R | Right |
| BHARATFORG (3) | 11:00 | BUY | 1,862.60 | 1,848.40 – 1,864.50 | 1,853.70 (-0.5%) | Refused: quality too low, stop too close | stop | -1.16R | Right |
| BASF | 11:00 | BUY | 2,924.30 | 2,846.40 – 2,936.40 | 2,850.10 (-2.5%) | Refused: against the daily trend, stop too close | stop | -1.16R | Right |
| SBIN (4) | 11:00 | BUY | 1,096.10 | 1,091.10 – 1,099.00 | 1,098.40 (+0.2%) | Refused: stop too close | stop | -1.36R | Right |
| PNBHOUSING | 11:01 | BUY | 1,115.40 | 1,106.10 – 1,121.30 | 1,114.00 (-0.1%) | Refused: against the daily trend, quality too low, profit too small for the risk | close | -0.15R | Right |
| PIRAMALFIN | 11:05 | SELL | 1,767.00 | 1,740.70 – 1,786.00 | 1,750.50 (-0.9%) | Refused: against NIFTY, profit too small for the risk, stop too close | stop | -1.17R | Right |
| IDEAFORGE | 11:05 | SELL | 839.80 | 814.60 – 839.70 | 819.65 (-2.4%) | Refused: against the daily trend, against NIFTY, too jumpy, day move already used up, profit too small for the risk | target | +1.39R | **Wrong** |
| WAAREEENER (2) | 11:05 | BUY | 1,946.90 | 1,930.10 – 1,954.00 | 1,952.70 (+0.3%) | Refused: against the daily trend, profit too small for the risk, stop too close | stop | -1.22R | Right |
| PARAS (2) | 11:05 | SELL | 1,526.90 | 1,510.00 – 1,534.80 | 1,515.00 (-0.8%) | Refused: against the daily trend, against NIFTY, profit too small for the risk, stop too close | target | +1.19R | **Wrong** |
| ZYDUSLIFE (2) | 11:10 | BUY | 1,312.00 | 1,296.90 – 1,315.00 | 1,299.60 (-0.9%) | Refused: entered too late, profit too small for the risk | stop | -1.11R | Right |
| SJVN (2) | 11:10 | SELL | 60.37 | 59.93 – 60.44 | 60.16 (-0.3%) | Refused: against the daily trend, against NIFTY, stop too close | target | +1.34R | **Wrong** |
| LGEINDIA (2) | 11:10 | BUY | 1,650.40 | 1,631.20 – 1,658.50 | 1,633.70 (-1.0%) | Refused: against the 15-min trend, profit too small for the risk | stop | -1.12R | Right |
| DRREDDY (5) | 11:15 | BUY | 1,362.00 | 1,347.30 – 1,366.00 | 1,352.60 (-0.7%) | Refused: day move already used up, profit too small for the risk | close | -0.46R | Right |
| KOTAKBANK | 11:15 | SELL | 514.25 | 510.10 – 517.75 | 516.55 (+0.4%) | Refused: stop too close | target | +1.04R | **Wrong** |
| CGCL | 11:15 | BUY | 216.07 | 212.21 – 217.10 | 215.78 (-0.1%) | Refused: against the daily trend; Claude: CAUTION | stop | -1.06R | Right |
| IGL | 11:20 | BUY | 149.60 | 148.00 – 150.19 | 148.13 (-1.0%) | Refused: NIFTY flat, day move already used up, profit too small for the risk, stop too close | stop | -1.09R | Right |
| SHREEJISPG | 11:20 | SELL | 939.00 | 844.50 – 939.25 | 844.50 (-10.1%) | Refused: against the daily trend, wrong side of the day average price, entered too late, against NIFTY, profit too small for the risk; Claude: REJECT | target | +1.29R | **Wrong** |
| STAR (3) | 11:20 | BUY | 958.65 | 948.15 – 995.95 | 985.10 (+2.8%) | Refused: against the daily trend, profit too small for the risk | stop | -1.10R | Right |
| MEESHO (2) | 11:20 | BUY | 267.35 | 266.75 – 269.80 | 268.60 (+0.5%) | Refused: profit too small for the risk | close | +0.68R | **Wrong** |
| GREAVESCOT | 11:20 | SELL | 367.90 | 362.30 – 368.30 | 366.00 (-0.5%) | Refused: against the daily trend, against NIFTY, profit too small for the risk, stop too close | target | +0.80R | **Wrong** |
| TMCINDIA | 11:20 | SELL | 769.65 | 738.10 – 774.90 | 751.50 (-2.4%) | Refused: against NIFTY, profit too small for the risk | target | +0.49R | **Wrong** |
| SBICARD (2) | 11:20 | SELL | 531.65 | 528.50 – 534.75 | 530.25 (-0.3%) | Refused: against NIFTY, profit too small for the risk; Claude: CAUTION | close | +0.16R | About even |
| SHRIRAMFIN (3) | 11:25 | SELL | 861.00 | 857.60 – 862.90 | 859.35 (-0.2%) | Refused: against NIFTY, no room left today, profit too small for the risk, stop too close | target | -0.17R | Right |
| AUROPHARMA (2) | 11:25 | BUY | 1,931.00 | 1,924.20 – 1,940.80 | 1,930.50 (-0.0%) | Refused: profit too small for the risk, stop too close | target | +0.37R | **Wrong** |
| HDFCLIFE (2) | 11:30 | BUY | 587.90 | 584.75 – 589.40 | 588.35 (+0.1%) | Refused: stop too close | close | +0.00R | About even |
| CYIENT (3) | 11:30 | BUY | 1,399.20 | 1,348.00 – 1,423.20 | 1,405.10 (+0.4%) | Refused: too jumpy, profit too small for the risk, after 14:00 | stop | -1.04R | Right |
| BAJFINANCE (4) | 11:30 | BUY | 1,087.60 | 1,077.20 – 1,087.70 | 1,085.80 (-0.2%) | Refused: already traded today, stop too close | stop | -1.37R | Right |
| PFOCUS | 11:30 | SELL | 249.10 | 245.44 – 251.31 | 246.47 (-1.1%) | Refused: against NIFTY; Claude: CAUTION | close | +0.69R | **Wrong** |
| UNIONBANK | 11:35 | SELL | 194.28 | 193.21 – 196.87 | 196.43 (+1.1%) | Refused: against NIFTY, profit too small for the risk; Claude: CONFIRM | stop | -1.09R | Right |
| BPCL | 11:35 | SELL | 290.65 | 289.95 – 292.75 | 292.50 (+0.6%) | Refused: against NIFTY, stop too close | stop | -1.17R | Right |
| LUPIN | 11:40 | BUY | 2,114.70 | 2,091.40 – 2,117.90 | 2,103.50 (-0.5%) | Refused: profit too small for the risk, stop too close | stop | -1.16R | Right |
| MAHACOAL (2) | 11:40 | SELL | 129.72 | 129.50 – 130.49 | 129.69 (-0.0%) | Refused: against NIFTY, stop too close | stop | -1.18R | Right |
| INFY (2) | 11:40 | SELL | 1,084.90 | 1,081.50 – 1,090.00 | 1,087.90 (+0.3%) | Refused: against NIFTY, profit too small for the risk, stop too close | target | +0.31R | **Wrong** |
| HINDZINC | 11:40 | BUY | 530.50 | 524.60 – 531.00 | 529.55 (-0.2%) | Refused: against the daily trend, stop too close | stop | -1.16R | Right |
| MOTHERSON (4) | 11:45 | BUY | 165.95 | 165.46 – 167.80 | 165.83 (-0.1%) | Refused: already traded today, stop too close | target | +1.34R | **Wrong** |
| TATACONSUM | 11:50 | SELL | 1,124.80 | 1,114.00 – 1,126.50 | 1,117.00 (-0.7%) | Refused: against the daily trend, against NIFTY, quality too low, profit too small for the risk, stop too close | target | +0.47R | **Wrong** |
| AETHER | 11:52 | SELL | 2,029.10 | 2,022.90 – 2,051.00 | 2,046.60 (+0.9%) | Refused: against the daily trend, against NIFTY, profit too small for the risk, stop too close | stop | -1.13R | Right |
| RAMKY (3) | 12:00 | BUY | 371.60 | 343.00 – 375.00 | 343.55 (-7.5%) | Refused: too jumpy, day move already used up, profit too small for the risk | stop | -1.06R | Right |
| GODREJPROP | 12:00 | SELL | 1,768.10 | 1,760.00 – 1,771.00 | 1,765.70 (-0.1%) | Refused: against NIFTY, wrong part of the day range, profit too small for the risk | close | +0.13R | About even |
| NAUKRI (2) | 12:05 | SELL | 1,154.40 | 1,135.00 – 1,158.40 | 1,145.00 (-0.8%) | Refused: against NIFTY, stop too close | target | +1.47R | **Wrong** |
| ASIANPAINT | 12:05 | BUY | 2,476.00 | 2,456.60 – 2,477.80 | 2,467.20 (-0.4%) | Refused: stop too close | stop | -1.39R | Right |
| PROTEAN | 12:10 | SELL | 714.25 | 710.15 – 731.25 | 722.75 (+1.2%) | Refused: against the daily trend, against NIFTY, profit too small for the risk | stop | -1.06R | Right |
| ZEEL | 12:10 | SELL | 57.50 | 57.35 – 58.20 | 58.12 (+1.1%) | Refused: NIFTY flat, no room left today, profit too small for the risk, stop too close | stop | -1.18R | Right |
| MUTHOOTFIN | 12:10 | SELL | 2,445.60 | 2,440.20 – 2,455.80 | 2,444.70 (-0.0%) | Refused: against the 15-min trend, NIFTY flat, profit too small for the risk, stop too close | close | -0.17R | Right |
| VEDL (2) | 12:15 | SELL | 221.99 | 221.07 – 222.72 | 222.00 (+0.0%) | Refused: quality too low, stop too close | stop | -1.28R | Right |
| AXISBANK (3) | 12:15 | SELL | 1,380.80 | 1,379.10 – 1,397.10 | 1,393.40 (+0.9%) | Refused: NIFTY flat, profit too small for the risk, stop too close | stop | -1.12R | Right |
| ASTERDM | 12:15 | SELL | 869.65 | 868.00 – 871.00 | 870.00 (+0.0%) | Refused: against the daily trend, against NIFTY, wrong part of the day range, profit too small for the risk | close | -0.14R | Right |
| MANKIND (2) | 12:20 | BUY | 2,840.00 | 2,823.80 – 2,842.70 | 2,828.00 (-0.4%) | Refused: profit too small for the risk, stop too close | stop | -1.47R | Right |
| POWERGRID (3) | 12:25 | BUY | 266.70 | 266.55 – 268.45 | 268.15 (+0.5%) | Refused: profit too small for the risk, stop too close | close | +0.77R | **Wrong** |
| CUB (3) | 12:25 | SELL | 196.96 | 196.34 – 199.35 | 197.89 (+0.5%) | Refused: NIFTY flat, wrong part of the day range | stop | -1.10R | Right |
| HINDALCO (2) | 12:35 | BUY | 916.35 | 912.05 – 917.65 | 914.40 (-0.2%) | Refused: against the daily trend, stop too close | close | -0.64R | Right |
| SAILIFE (3) | 12:35 | BUY | 2,217.00 | 2,201.50 – 2,217.90 | 2,203.90 (-0.6%) | Refused: wrong part of the day range, profit too small for the risk | close | -0.67R | Right |
| RENTOMOJO | 12:40 | BUY | 641.15 | 638.40 – 661.00 | 653.25 (+1.9%) | Refused: profit too small for the risk | target | +1.21R | **Wrong** |
| VINATIORGA | 12:40 | BUY | 1,230.50 | 1,222.00 – 1,235.70 | 1,229.60 (-0.1%) | Refused: too jumpy, day move already used up, profit too small for the risk, stop too close | stop | -1.16R | Right |
| SWIGGY (4) | 12:45 | BUY | 208.90 | 208.27 – 210.39 | 209.92 (+0.5%) | Refused: the other AI models said no; Claude on a better price: CONFIRM | close | +0.34R | **Wrong** |
| TECHM (3) | 12:45 | BUY | 898.30 | 894.60 – 902.95 | 901.50 (+0.4%) | Refused: profit too small for the risk, stop too close | close | +0.20R | About even |
| PNB | 12:45 | SELL | 142.23 | 141.89 – 142.98 | 142.62 (+0.3%) | Refused: against NIFTY, wrong part of the day range, profit too small for the risk, stop too close | close | -0.58R | Right |
| V2RETAIL | 12:45 | BUY | 124.41 | 121.01 – 124.35 | 121.68 (-2.2%) | Refused: against the daily trend, wrong side of the day average price, profit too small for the risk | stop | -1.05R | Right |
| EXIDEIND (3) | 12:50 | BUY | 413.25 | 411.15 – 415.00 | 413.55 (+0.1%) | Refused: profit too small for the risk, stop too close | target | +0.03R | About even |
| PHOENIXLTD (4) | 12:50 | BUY | 2,329.90 | 2,328.70 – 2,356.90 | 2,342.70 (+0.5%) | Refused: stop too close | target | +1.48R | **Wrong** |
| BHEL (3) | 12:50 | BUY | 452.60 | 450.45 – 453.25 | 451.95 (-0.1%) | Refused: stop too close; Claude on a better price: REJECT | stop | -1.25R | Right |
| TATACOMM (2) | 12:50 | BUY | 1,712.70 | 1,709.00 – 1,725.40 | 1,722.50 (+0.6%) | Refused: stop too close | target | +1.62R | **Wrong** |
| COCHINSHIP | 12:50 | SELL | 1,066.00 | 1,064.50 – 1,067.80 | 1,065.70 (-0.0%) | Refused: against NIFTY, stop too close | close | -0.30R | Right |
| LALBABA | 13:00 | BUY | 579.25 | 578.25 – 593.90 | 583.65 (+0.8%) | Refused: entered too late, quality too low, profit too small for the risk | close | +0.29R | About even |
| TFCILTD | 13:00 | SELL | 162.88 | 156.11 – 163.29 | 161.05 (-1.1%) | Refused: stop too close | target | +2.92R | **Wrong** |
| TMCV | 13:00 | SELL | 394.45 | 392.00 – 395.25 | 395.15 (+0.2%) | Refused: wrong side of the day average price, entered too late, against NIFTY, profit too small for the risk | close | -0.79R | Right |
| COALINDIA | 13:05 | BUY | 381.95 | 380.65 – 382.05 | 381.60 (-0.1%) | Refused: against the daily trend, wrong part of the day range, stop too close | close | -0.45R | Right |
| PPLPHARMA | 13:10 | BUY | 271.18 | 265.10 – 271.50 | 270.13 (-0.4%) | Refused: profit too small for the risk, stop too close | stop | -1.12R | Right |
| TRUALT (2) | 13:10 | BUY | 336.20 | 317.80 – 336.70 | 318.85 (-5.2%) | Refused: against the 15-min trend, too jumpy, day move already used up, profit too small for the risk | stop | -1.04R | Right |
| MAHABANK (2) | 13:15 | SELL | 87.49 | 86.90 – 87.68 | 87.32 (-0.2%) | Refused: against NIFTY, profit too small for the risk | close | +0.00R | About even |
| VMM (2) | 13:15 | SELL | 84.88 | 84.13 – 85.98 | 85.70 (+1.0%) | Refused: profit too small for the risk, stop too close | stop | -1.21R | Right |
| ADANIPOWER | 13:20 | SELL | 188.52 | 187.38 – 188.76 | 188.59 (+0.0%) | Refused: against NIFTY, no room left today, profit too small for the risk, stop too close | close | -0.41R | Right |
| ONESOURCE | 13:25 | BUY | 1,365.90 | 1,360.40 – 1,379.10 | 1,371.50 (+0.4%) | Refused: against the daily trend, wrong side of the day average price, day move already used up, profit too small for the risk, stop too close | target | +1.72R | **Wrong** |
| TMPV | 13:25 | SELL | 247.70 | 247.35 – 248.70 | 247.85 (+0.1%) | Refused: against NIFTY, stop too close | close | -0.31R | Right |
| FEDERALBNK (4) | 13:30 | BUY | 341.70 | 340.70 – 342.80 | 341.75 (+0.0%) | Refused: against the daily trend, profit too small for the risk | close | -0.05R | Right |
| MANAPPURAM | 13:30 | SELL | 257.00 | 253.70 – 257.00 | 254.40 (-1.0%) | Refused: entered too late, against NIFTY, profit too small for the risk | target | +1.01R | **Wrong** |
| UJINPHARMA | 13:32 | SELL | 165.50 | 163.50 – 167.42 | 164.57 (-0.6%) | Refused: entered too late, against NIFTY, profit too small for the risk | close | +0.29R | About even |
| COFORGE (2) | 13:35 | BUY | 2,194.50 | 2,189.60 – 2,220.00 | 2,215.20 (+0.9%) | Refused: stop too close | target | +1.61R | **Wrong** |
| INDUSINDBK | 13:35 | BUY | 1,007.10 | 1,004.10 – 1,012.50 | 1,011.40 (+0.4%) | Refused: profit too small for the risk, stop too close | close | +0.34R | **Wrong** |
| HINDCOPPER (2) | 13:35 | SELL | 371.95 | 371.60 – 373.50 | 372.35 (+0.1%) | Refused: against NIFTY, profit too small for the risk, stop too close | close | -0.43R | Right |
| ADANIENSOL | 13:35 | BUY | 1,247.80 | 1,245.00 – 1,256.00 | 1,255.20 (+0.6%) | Refused: against the 15-min trend, against the daily trend, entered too late, profit too small for the risk, stop too close | close | +0.63R | **Wrong** |
| INCRDFIN | 13:37 | BUY | 149.87 | 146.51 – 150.27 | 147.31 (-1.7%) | Refused: against the 15-min trend, already traded today, stop too close | stop | -1.23R | Right |
| GMDCLTD | 13:40 | SELL | 446.00 | 445.50 – 449.50 | 446.20 (+0.0%) | Refused: against NIFTY, no room left today, quality too low, profit too small for the risk, stop too close | stop | -1.91R | Right |
| BAJAJFINSV (3) | 13:45 | BUY | 1,818.70 | 1,816.80 – 1,821.80 | 1,819.00 (+0.0%) | Refused: stop too close; Claude on a better price: REJECT | close | -0.50R | Right |
| HEGAM | 13:45 | BUY | 338.20 | 336.50 – 343.00 | 338.85 (+0.2%) | Refused: no room left today, profit too small for the risk | close | +0.12R | About even |
| SYRMA | 13:45 | SELL | 1,562.30 | 1,561.00 – 1,603.90 | 1,601.60 (+2.5%) | Refused: against the daily trend, against NIFTY, too jumpy, day move already used up, profit too small for the risk, stop too close | stop | -1.31R | Right |
| INOXWIND (2) | 13:50 | SELL | 54.40 | 54.40 – 55.13 | 54.80 (+0.7%) | Refused: against NIFTY, wrong part of the day range, stop too close | stop | -1.08R | Right |
| BELRISE | 13:55 | BUY | 289.00 | 287.15 – 289.50 | 288.18 (-0.3%) | Refused: wrong part of the day range, stop too close | stop | -1.17R | Right |
| PREMIERENE | 13:55 | SELL | 708.10 | 707.00 – 710.50 | 709.75 (+0.2%) | Refused: against the 15-min trend, against NIFTY, wrong side of the day average price, stop too close, after 14:00 | close | -0.91R | Right |
| AEGISLOG | 13:55 | BUY | 1,562.00 | 1,528.10 – 1,579.00 | 1,537.20 (-1.6%) | Refused: against the 15-min trend, profit too small for the risk | target | +0.69R | **Wrong** |
| ZENTEC (2) | 14:00 | BUY | 1,861.90 | 1,856.40 – 1,867.40 | 1,858.90 (-0.2%) | Refused: wrong part of the day range, stop too close, after 14:00 | close | -0.37R | Right |
| SONACOMS | 14:00 | BUY | 1,002.45 | 999.10 – 1,008.00 | 1,001.20 (-0.1%) | Refused: day move already used up, profit too small for the risk, stop too close, after 14:00 | close | -0.34R | Right |
| TENNIND | 14:05 | BUY | 518.35 | 512.30 – 527.50 | 522.40 (+0.8%) | Refused: against the daily trend, too jumpy, day move already used up, quality too low, profit too small for the risk, after 14:00 | stop | -1.09R | Right |
| IIFL | 14:05 | BUY | 486.05 | 484.60 – 489.15 | 487.80 (+0.4%) | Refused: against the daily trend, no room left today, profit too small for the risk, stop too close, after 14:00 | close | +0.31R | **Wrong** |
| SYMBIOTEC | 14:05 | SELL | 1,749.90 | 1,742.00 – 1,764.00 | 1,761.60 (+0.7%) | Refused: against the daily trend, against NIFTY, day move already used up, profit too small for the risk, stop too close, after 14:00 | stop | -1.26R | Right |
| HCLTECH | 14:11 | BUY | 1,396.90 | 1,396.50 – 1,404.60 | 1,401.90 (+0.4%) | Refused: profit too small for the risk, stop too close, after 14:00 | close | +0.04R | About even |
| PATANJALI (2) | 14:15 | SELL | 292.40 | 292.05 – 297.20 | 295.50 (+1.1%) | Refused: stop too close, after 14:00 | stop | -1.14R | Right |
| HARSHA (2) | 14:15 | SELL | 541.40 | 534.00 – 544.00 | 534.25 (-1.3%) | Refused: against the daily trend, wrong part of the day range, too jumpy, profit too small for the risk, after 14:00 | target | +0.43R | **Wrong** |
| BBOX | 14:15 | BUY | 988.15 | 986.60 – 1,003.45 | 993.15 (+0.5%) | Refused: wrong part of the day range, profit too small for the risk, after 14:00 | close | +0.18R | About even |
| JUBLINGREA | 14:15 | SELL | 641.65 | 640.15 – 644.10 | 642.30 (+0.1%) | Refused: entered too late, profit too small for the risk, after 14:00 | close | -0.20R | Right |
| DLF (2) | 14:20 | SELL | 784.25 | 783.05 – 786.70 | 784.45 (+0.0%) | Refused: quality too low, stop too close, after 14:00 | stop | -1.68R | Right |
| VOLTAS | 14:20 | SELL | 1,136.80 | 1,135.30 – 1,141.50 | 1,138.00 (+0.1%) | Refused: wrong part of the day range, stop too close, after 14:00 | stop | -1.35R | Right |
| HDFCAMC | 14:20 | SELL | 2,629.80 | 2,630.00 – 2,639.90 | 2,632.60 (+0.1%) | Refused: wrong part of the day range, profit too small for the risk, stop too close, after 14:00 | close | -0.27R | Right |
| AZAD | 14:20 | SELL | 2,668.40 | 2,664.50 – 2,679.00 | 2,672.90 (+0.2%) | Refused: against the daily trend, wrong side of the day average price, day move already used up, profit too small for the risk, stop too close, after 14:00 | close | -0.53R | Right |
| JSWENERGY | 14:20 | SELL | 475.50 | 474.65 – 476.70 | 474.90 (-0.1%) | Refused: against the 15-min trend, wrong part of the day range, stop too close, after 14:00 | close | +0.18R | About even |
| HONASA | 14:22 | SELL | 572.75 | 571.10 – 575.50 | 573.55 (+0.1%) | Refused: against the daily trend, against NIFTY, no room left today, quality too low, profit too small for the risk, after 14:00 | stop | -1.11R | Right |
| HYUNDAI | 14:25 | SELL | 1,825.00 | 1,821.20 – 1,829.70 | 1,828.90 (+0.2%) | Refused: profit too small for the risk, stop too close, after 14:00 | stop | -1.48R | Right |
| CARLINDIA | 14:25 | SELL | 507.00 | 501.60 – 508.75 | 505.10 (-0.4%) | Refused: stop too close, after 14:00 | target | +0.31R | **Wrong** |
| ICICIBANK | 14:25 | BUY | 1,645.20 | 1,644.60 – 1,652.10 | 1,651.40 (+0.4%) | Refused: no room left today, profit too small for the risk, stop too close, after 14:00 | target | +1.25R | **Wrong** |
| PINELABS | 14:25 | SELL | 154.37 | 154.00 – 154.68 | 154.48 (+0.1%) | Refused: no room left today, profit too small for the risk, stop too close, after 14:00 | close | -0.69R | Right |
| TCS (2) | 14:30 | BUY | 2,475.30 | 2,472.20 – 2,478.00 | 2,476.00 (+0.0%) | Refused: profit too small for the risk, stop too close, after 14:00 | close | -0.15R | Right |
| STYLEBAAZA | 14:30 | SELL | 637.65 | 626.40 – 642.05 | 628.20 (-1.5%) | Refused: against the daily trend, wrong part of the day range, profit too small for the risk, after 14:00 | target | +0.67R | **Wrong** |
| JYOTICNC | 14:35 | BUY | 1,182.90 | 1,182.40 – 1,185.90 | 1,185.00 (+0.2%) | Refused: wrong side of the day average price, no room left today, profit too small for the risk, stop too close, after 14:00 | close | +0.05R | About even |
| GREENPLY | 14:35 | SELL | 257.05 | 257.05 – 258.60 | 257.40 (+0.1%) | Refused: wrong side of the day average price, too jumpy, no room left today, profit too small for the risk, stop too close, after 14:00 | stop | -1.21R | Right |
| LTF (2) | 14:40 | SELL | 265.60 | 265.25 – 265.90 | 265.70 (+0.0%) | Refused: profit too small for the risk, stop too close, after 14:00 | close | -0.39R | Right |
| VAML | 14:40 | BUY | 349.05 | 348.25 – 349.85 | 348.85 (-0.1%) | Refused: against the daily trend, entered too late, profit too small for the risk, stop too close, after 14:00 | close | -0.54R | Right |
| 360ONE | 14:40 | BUY | 1,261.60 | 1,260.60 – 1,269.40 | 1,268.40 (+0.5%) | Refused: day move already used up, profit too small for the risk, stop too close, after 14:00 | close | +0.71R | **Wrong** |
| INDHOTEL | 14:40 | BUY | 900.05 | 898.95 – 900.85 | 899.05 (-0.1%) | Refused: day move already used up, profit too small for the risk, stop too close, after 14:00 | close | -0.76R | Right |
