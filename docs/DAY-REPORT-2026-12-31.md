# 31 December 2026: what happened, what Gemini and Claude found, what was changed

`1R` is the money risked on one trade. With ₹500 at risk, `-0.16R` is a loss of ₹80. A number in brackets is the number of trades. "Year" means the backtest of 232 trading days and 330 stocks, which runs without Claude.

## In short

- **The day lost money.** Real account `-₹1,936` (6 trades, 2 won), paper shares `-₹19,396` (15), paper F&O `-₹12,263` (2).
- **Main reason:** the system kept selling while the market was turning up. Two weak strategies that had been switched on again that morning lost another ₹1,000 of real money.
- **Claude and Gemini agree on the numbers and on most causes.** They differ on some of the cures: several filters that Gemini's findings point to showed no benefit over the year, so they were not built.
- **Four builds in one day (216 to 219).** Nine changes to the trading rules, listed below.
- **Nothing is proven yet.** The new rules meet a real market for the first time on 1 January 2027. No strategy with many trades makes money by the rules alone; the profit has to come from Claude's check.

## The real trades

| Trade | Strategy | Result | Cause | Would tonight's rules stop it? |
|---|---|---|---|---|
| PPLPHARMA sell, 09:33 | GMMA_TREND, outside the top 10 | `-₹994` | NIFTY without direction; the price jumped ₹1.27 past the stop | Perhaps: Claude's new second check refused it in one trial |
| HBLENGINE sell, 09:35 | ORB_SUPERTREND, place 6 | `+₹226` | Moving stop took the profit | No, it stays |
| BHARATFORG buy, 09:59 | ORB_SUPERTREND | `+₹292` | Strong stock against the NIFTY; Claude said yes | No, it stays |
| OBEROIRLTY sell, 10:07 | ORB_SUPERTREND, price planned by Claude | `-₹459` | 58% of stocks were rising; the planned price lay back inside the opening range | Yes, three rules stop it |
| LODHA sell, 10:35 | VWAP_PULLBACK, outside | `-₹703` | Weak strategy, sold at the day's low | Yes, strategy switched off |
| URBANCO sell, 14:17 | VWAP_SD_REVERSION_15M, outside, price planned by Claude | `-₹297` | Sold into a rising NIFTY | Yes, strategy switched off, and the NIFTY rule |

This table looks back, so it flatters the new rules: some were written because of these trades.

**Why were fallen stocks sold?** They had broken a low and the NIFTY was below its opening price, so the system expected more of the same. It did not look at how many stocks were already rising. Now it does.

## What was changed today

| # | Build | Change | Reason and evidence | Applies to |
|---|---|---|---|---|
| 1 | 216 | The top 10 for intraday is ordered by own trades and the one-year backtest together. The better place gets the money first | Year: places 1 – 5 `-0.07R`, strategies outside the top 10 `-0.17R` | PAPER, LIVE |
| 2 | 217 | No sells while more than 50% of the scanned stocks are above their average price of the day | Year: such sells `-0.33R` (270), other sells `-0.10R` (1,023) | PAPER, LIVE |
| 3 | 217 | Claude's own entry price must keep the setup alive | OBEROIRLTY. Thin evidence | Claude's plans |
| 4 | 217 | Claude's own entry needs the NIFTY on its side, for reversal strategies too | URBANCO. The written rule said so; the code had a gap | Claude's plans |
| 5 | 218 | `VWAP_PULLBACK` and `VWAP_SD_REVERSION_15M` switched off | Year `-0.16R` (178) and `-0.37R` (19); own trades `-₹49,674` (63) and `-₹9,274` (10) | PAPER, LIVE, F&O |
| 6 | 218 | Claude checks twice when a strategy is outside the top 10, or before 09:25. It is told the strategy's place and record | **No gain shown.** The first wording refused good and bad alike; the final one was tried on 6 setups only | LIVE |
| 7 | 218 | Scan from 09:00, normal entries from 09:25. From 09:20 only strong setups that Claude confirms twice | Year: all 09:20 entries `-0.25R` (22), strong ones `0.00R` (5) | Scan: both. Early entries: LIVE; PAPER only tags them |
| 8 | 218 | BB_SQUEEZE_BREAKOUT tells Claude the real distance from the average price. It used to say "near" even when far away | Found by Gemini (ATGL) | PAPER, LIVE |
| 9 | 219 | The 3% daily loss limit counts what open trades can still lose | LIVE since 15 Dec: 1 of 18 trades refused, OBEROIRLTY `-1.00R`; that day `-2.9%` instead of `-3.8%` | LIVE shares only |

Also done: a review of every stock found today, the backtest brought up to 31 December, and tests for each new rule (1,140 pass). Claude test calls for change 6: 99, about $0.10.

In the morning the two strategies of change 5 had been switched on again ("just sort only"). That was reversed in the evening on the evidence.

## Gemini's audit, point by point

Source: `TRADE-AUDIT-2026-12-31.md`. Its trade figures match the database.

| Gemini said | Claude's view | Done? |
|---|---|---|
| 97% of the losses came from sells and puts, while most stocks were already rising | **Agrees** | Fixed: change 2 |
| All of the real loss came from strategies outside the top 10 | **Agrees.** They lost `-₹1,994`; the top-10 trades made `+₹58` | Changes 5 and 6 |
| VWAP_PULLBACK and VWAP_SD_REVERSION_15M: 6 trades, 6 losses | **Agrees**, and the year confirms it | Fixed: switched off |
| OBEROIRLTY: the planned price was dead before the order went out | **Agrees** | Fixed: change 3 |
| URBANCO: a reversal sell against a rising NIFTY | **Agrees** | Fixed: change 4 |
| The daily limit ignored what OBEROIRLTY could still lose, so URBANCO was allowed | **Agrees on the gap, not on the example.** As built, the rule would have stopped OBEROIRLTY itself at 10:07. It would not have stopped URBANCO: the engine leaves out the charges of closed trades (see "Still open") | Fixed: change 9 |
| BB_SQUEEZE_BREAKOUT said "near VWAP" when far from it | **Agrees** | Fixed: change 8 |
| Claude misread PPLPHARMA's stop ("above the 265 high", it was 262.62) | **Agrees it was misread** | Partly: the second check |
| Add a fixed rule that turns Claude's yes into a no when it misstates the stop | **Disagrees.** A stop inside the swing has no effect over the year. In the trial, 12 setups refused for that reason would have made about `+0.4R` each | Not built |
| Sells at the day's low, or far below the average price, fail | **True today, not over the year:** near the low `-0.15R`, the same as other sells; far below `-0.17R` (242) | Not built |
| Quiet mornings and two-sided chop caused losses | **Mostly no.** Quiet morning `-0.12R` (268), no worse than the rest. Chop `-0.20R` (141) against `-0.14R`, too small to act on. Shares only; not tested for F&O | Not built |
| Claude checked and re-planned OBEROIRLTY at the same time; the check said "not sure" and the plan went ahead | **Agrees it happened.** The two questions differ: today's price, and a better price | Left as designed; change 3 covers this case |
| Refuse Claude's plans with only 50% confidence, or with warnings of its own | **Not yet.** Both such plans lost, but two cases are no evidence. Change 4 stops URBANCO anyway | Left at 50 |
| The three built-in models said yes to all 16 losing trades | **Agrees**, checked in the database. They do not decide; Claude does | No change |
| Gemini and Groq said no to URBANCO and INCRDFIN | **Agrees.** In 82 replayed setups, though, those both refused made `+0.53R`, so they get no veto | No change. Claude sees their votes and reasons |
| Claude's "not sure" saved money: 8 refusals, `-0.46R` on average | **Agrees** (`-0.48R` by Claude's count). UNIONBANK and BLSPOLY would have won with the moving stop | Rule stays |
| The loss looks larger because each trade was larger, about ₹507 at risk against ₹146 the day before | **Agrees.** More money was in the account | Risk stays at 1.5%, the owner's setting |
| Look again at GMMA_TREND | **Agrees it is the next candidate.** Own trades `-0.29R` (29), `-₹26,440`, paper and real together | Not switched off. It gets the second check in LIVE |
| Keep F&O on paper; Claude's opinion was wrong on both F&O trades | **Agrees.** Judge the opinion after 20 graded setups | No change |

## Trades that were not taken

- **180 stocks were found and refused** (one setup per stock counted): 82 refusals right, 70 wrong, 28 made no difference.
- **Claude wrongly refused** UNIONBANK and BLSPOLY.
- **BBOX:** Claude agreed, but the possible profit had slipped to 1.65 times the risk; the minimum is 1.70.
- **TATACONSUM, DRREDDY:** no money left. Three trades share the money.

## Corrections to what Claude said earlier today

- **The daily limit.** Claude told the owner that it counts closed trades only, for PAPER and LIVE. In fact LIVE already counted the present loss of open trades. PAPER has no daily limit at all.
- **PAPER was left out of change 9,** although the owner had said yes to both. A 3% limit there would have refused about 85 of 132 trades since 15 December and left the ranking without data.

## Still open

| Matter | Whose turn |
|---|---|
| Should PAPER get a daily loss limit? Claude advises no | Owner |
| The daily limit leaves out the charges of closed trades. Today it saw `-₹1,564`; the real loss was `-₹1,936`. Claude advises counting them | Owner |
| Should GMMA_TREND be switched off? Claude advises waiting for the results of the second check | Owner |
| A day can still end past 3%: the new trade's own risk is not counted, and a price can jump past a stop | Known limit |
| Check on 1 January that the 09:00 scan and the second check worked | Claude |

## When the new rules are judged

| Rule | Show the owner if |
|---|---|
| No sells while most stocks rise | the setups it alone blocks do better than other sells, over 20 |
| Claude's second check | the setups it refused average above `+0.1R`, over 20 |
| Entries 09:20 – 09:24 | they average below `-0.2R`, over 10 |
| The new ranking | places 1 – 5 are no better than the rest, after 30 trades of each |

## State of the system

- Build 219 has been live since 20:06 IST, 31 December, with all nine changes.
- Checked after the release: settings unchanged, no open trade, no errors in the log, audit chain valid, files on the server equal to the repository.
- The engine is in PAPER. The owner has to switch LIVE on for real trades.

More detail: `STOCK-REVIEW-2026-12-31.md` (every stock), `BACKTEST-2026.md` (the year), `DAILY-IMPROVEMENT-LOG.md` (technical log).
