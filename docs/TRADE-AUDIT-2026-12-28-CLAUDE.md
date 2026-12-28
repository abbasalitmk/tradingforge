# Trade audit, 28 December 2026 (Claude)

**Prices and records up to 13:30 IST. The market was still open, so open trades can still change.** Checked against the server's records and Upstox's 1-minute prices for all 174 stocks that had a setup. Nothing on the server was changed. Gemini's separate audit is [TRADE-AUDIT-2026-12-28.md](TRADE-AUDIT-2026-12-28.md); part 8 lists where the two differ.

**R** = the money a trade plans to lose if its stop is hit. `-1R` is a full stop-out, `+1.8R` a normal win.

## 1. Short answers

| Question | Answer |
|---|---|
| Why did today lose? | All four trades were shorts opened between 09:32 and 09:56. NIFTY made its low at 10:05 and jumped 93 points in the 10:15 bar. Between 10:05 and 11:20, 146 of 174 stocks rose. |
| Were they bad entries? | AUBANK: weak and late. NATIONALUM: the worst, with four warnings. CDSL: fair. APLAPOLLO: fair but late. |
| Why no trade after 09:56? | From 10:00, 186 more setups were found and none passed every rule as it stood. **176 of the 185 blocked by the rules had a stop too close or too little reward for the risk.** Nothing was broken. |
| Why not PAPER either? | Since 21 December PAPER uses the same rules as LIVE. The same setups fail in both. |
| Were the refusals right? | Mostly. The 212 blocked setups that can be graded averaged `-0.12R` before charges and about `-0.33R` after. Trading them would have lost more. |
| Which decisions were wrong? | Two entries (AUBANK, NATIONALUM) and 37 of 218 refusals. Part 10 lists each one. |
| Is something wrong in the system? | Two small faults: an old Claude answer was used again (AUBANK), and Claude's only approved plan was refused for a wrong reason (SWIGGY, cost ₹0). |

## 2. Results

| | LIVE | PAPER |
|---|---|---|
| Capital | ₹40,402 | ₹2,00,000 |
| Trades opened | 2 | 4 |
| Closed | AUBANK **-₹622.51** (`-1.15R`) | AUBANK **-₹1,695.00** (`-1.22R`), NATIONALUM **-₹1,652.80** (`-1.19R`) |
| Still open at 13:30, before charges | CDSL about -₹88 | CDSL about -₹538, APLAPOLLO about +₹188 |

F&O made no trade. **If CDSL also hits its stop, LIVE loses about ₹1,215 today. That is about the 3% daily limit, where it stops for the day.**

## 3. The trades, one by one

### AUBANK short: weak, late entry (LIVE and PAPER, lost)
- **What happened:** the stock fell from ₹952.40 to ₹945.00 in the first minute, then held at about ₹946 or higher. LIVE sold at ₹947.50 at 09:32. The lowest price after that was ₹946.30, only `0.15R` in our favour. It climbed slowly and hit the ₹955.60 stop at 13:06, then reached ₹958.00.
- **Why it was weak:** the fall had already happened. The signal's trigger was ₹952.00, so we sold ₹4.50 late, just above the day's low.
- **Why the "too late" check let it through:** the limit is 0.75 ATR (average 5-minute move) past the trigger, and this was 1.36. The check is skipped when the price is better than the last bar's close. AUBANK was better by only 20 paise (₹947.50 against ₹947.30).
- **The Claude fault:**

| Time | Claude's answer |
|---|---|
| 09:30:11 | CONFIRM, for PAPER. PAPER was then refused as too late. |
| 09:30:19 | **REJECT** for a better plan: "Day-low support 945 held twice". |
| 09:32:09 | LIVE **reused the 09:30:11 CONFIRM** (stored as `reused: true`) and traded at full size. |
| 09:35:12 | Asked again for PAPER: only CAUTION, "price stalled above the 945 flush low". PAPER traded at half size. |

If LIVE had asked again and got CAUTION too, the loss would have been about ₹311 instead of ₹623.

### NATIONALUM short: the weakest entry (PAPER only, lost)
- **What happened:** sold at ₹286.26 at 09:56, fell to ₹285.30, hit the stop at 10:26. It later reached ₹292.25.
- **Four warnings were there:** the strategy (`ORB_SUPERTREND`) is outside the top list; price had crossed its average (VWAP) 4 times in 8 bars; RSI was 27, already oversold; two of the five AI models said CAUTION. Claude still said CONFIRM.
- **LIVE did not take it** only because its buying power was used up. That was luck, not a decision.

### CDSL short: fair entry, bad timing (LIVE and PAPER, still open)
- **What happened:** sold at ₹1,350.40 at 09:56 on a clean break of the opening range, with all five AI models and Claude agreeing. It fell to ₹1,345.40, rose to ₹1,359.20 in the rebound, and was ₹1,352.50 at 13:30. The stop at ₹1,362.90 held.
- **Verdict:** the entry followed the rules. NIFTY turned 9 minutes later.

### APLAPOLLO short: fair, a little late (PAPER only, still open)
- **What happened:** PAPER sold at ₹1,594.00 at 09:37. It went against us to ₹1,606.20, then came back to ₹1,592.10.
- **LIVE refused it twice** as too late (0.87 and 0.77 ATR, limit 0.75). PAPER got in two minutes later, when the price was 30 paise better. The result is close to zero, so neither decision was clearly wrong.

### SWIGGY buy: Claude's plan refused for a wrong reason (no trade)
- Claude planned to buy lower, at ₹207.90 with the price at ₹208.90. One local model refused it because ₹207.90 is below VWAP (₹208.16). That is normal for an order waiting for a dip.
- **Cost today: ₹0.** The lowest price after that was ₹208.62, so the order would not have filled.

## 4. Why nothing traded after 09:56

| Reason (185 setups blocked from 10:00) | Setups | Meaning |
|---|---|---|
| Stop too close, or reward too small | **176** | The typical setup had its stop 0.69% away (we need 0.85%) and a reward of 1.25 times the risk (we need 1.7) |
| NIFTY direction | 105 | Shorts in a rising NIFTY, or no clear direction |
| **Only** NIFTY direction | 3 | SHILPAMED `+0.77R` so far, TONBO `-1R`, PFOCUS about 0 |

Most setups break several rules, so the counts overlap.

- **NIFTY was not the main cause.** The direction was "down" until 10:15, unclear until about 10:55, then "up" except for two short breaks near 12:10 and 12:25.
- **LIVE's money was not the cause after 10:00.** Its two trades used ₹1,20,199 of ₹1,21,205, so it could not have opened a third until 13:06. But PAPER had no such limit and found nothing either.
- **Claude did not block a ready trade.** It looked for a better plan on 42 setups and rejected 41.
- **This is a normal day.** The 58-day test of these rules gave 2.3 trades a day, and 9 days with none. Today had 4 different trades. New entries stop at 14:00.

## 5. Were the decisions right?

### Setups blocked by the rules (equity, 217)

| Found | Would have hit stop (right) | Would have hit target (missed) | Open, losing | Open, winning | Too new |
|---|---|---|---|---|---|
| Before 10:00 | 21 | 7 | 3 | 1 | 0 |
| After 10:00 | 59 | 36 | 42 | 43 | 5 |

| Rule | Setups | Average before charges | After charges | Today |
|---|---|---|---|---|
| Reward too small (under 1.7) | 156 | `-0.05R` | `-0.24R` | Right |
| Against the stock's daily trend, longs | 27 | `-0.31R` | `-0.46R` | Right |
| Against the stock's daily trend, shorts | 32 | `-0.11R` | `-0.29R` | Right |
| Quality under 70 | 26 | `-0.15R` | `-0.46R` | Right |
| NIFTY rising, no shorts | 46 | `+0.10R` | `-0.13R` | About even |
| NIFTY unclear, no longs | 33 | `+0.13R` | `-0.08R` | About even |
| NIFTY unclear, no shorts | 24 | `-0.10R` | `-0.28R` | Right |
| NIFTY falling, no longs | 13 | `-0.01R` | `-0.18R` | About even |

One day is a small sample: no single rule's result here is proof.

### Best stocks we missed

| Stock | Would have made | Why we did not trade |
|---|---|---|
| BLUESTARCO buy, 09:55 and 10:05 | `+1.8R`, `+1.9R` | NIFTY was still falling. Claude also said only CAUTION, and these strategies need its CONFIRM. |
| SHILPAMED buy, 09:51 | `+1.6R` | NIFTY falling, entry too late, reward too small |
| BHEL buy, 10:50 | `+2.7R` | Stop only 0.30% away. Charges alone would take about a third of the risk. |
| INOXWIND buy, 10:25 | `+1.8R` | Already up 5.8% and past its usual daily move |

### Claude

| Claude's answer | Setups | Average before charges | Verdict |
|---|---|---|---|
| Better plan: REJECT | 41 | `-0.19R` (17 stopped, 7 hit target, 17 open) | Right overall |
| Entry: first answer CONFIRM | 3 | AUBANK and NATIONALUM stopped, CDSL open | Poor today |
| Opinion on blocked setups: CONFIRM | 6 | `-0.18R` | No better than the others |
| Opinion on blocked setups: CAUTION | 21 | `+0.03R` | Even |
| Opinion on blocked setups: REJECT | 2 | `+1.36R` (LUMAXTECH, SHREEJISPG) | Wrong twice |

Before today, trades Claude confirmed made `+0.37R` on average (12), CAUTION `-0.18R` (9) and REJECT `-0.50R` (9). One bad day does not overturn that.

### F&O (38 intraday setups, 0 trades)
Three passed the chart rules and the AI, and were refused because the option's own reward was too small (limit 1.5). By the share price, two refusals were right (SWIGGY and SBIN hit their stops) and one missed a winner (NAUKRI, `+2.5R`).

### Stocks not on our list
199 stocks moved 5% or more while off the list. Most traded too little money or cost under ₹50. 22 joined the list later in the day. Only 10 were kept out by the buy-sell gap alone, and all 10 joined later.

## 6. What past trades say

487 closed intraday stock trades from 20 November to 24 December:

| Pattern seen today | Past result | What it means |
|---|---|---|
| Shorts opened 09:30–09:45 | `+0.29R` (26 trades) | **Normally good. Do not ban morning shorts because of today.** |
| `ORB_SUPERTREND` (CDSL, NATIONALUM) | `-0.25R` (95 trades) | A losing strategy, now traded only on Claude's CONFIRM |
| Strategies outside the top list, on Claude's CONFIRM | `-0.10R` (4), then NATIONALUM `-1.19R` | Too few to judge. The agreed check is at 15 trades. |
| Price crossing its average often (chop) | `-0.26R` (12), then NATIONALUM | Points to losing. The agreed minimum is 20 to 30 trades. |

## 7. Solutions

### Fix after 15:35, once no LIVE trade is open
1. **Do not reuse an old Claude CONFIRM after Claude has said no.** When Claude rejects a plan for a stock, side and strategy, delete the saved CONFIRM so the next entry asks again. Do not block the trade: earlier top-list trades made `+0.29R` (12) after such a refusal.
   - Where: [claude.ts:476](../packages/ai/src/claude.ts#L476), [main.ts:2998](../apps/engine/src/main.ts#L2998). PAPER and LIVE alike.
   - Check: no trade shows `reused: true` with a REJECT between the two answers.
2. **Judge a waiting order by the live price, not by its lower buy price.** This stops the wrong VWAP refusal seen on SWIGGY.
   - Where: [breakout-pattern-analyzer.ts:64](../packages/ai/src/breakout-pattern-analyzer.ts#L64).
   - Changing the refusal to CAUTION is not enough: two local CAUTIONs with thin volume would still block it.

### Test first, then decide
3. **The gap in the "too late" check.** Test on the 58 past sessions: skip the check only when the price has come back by a real amount (for example 0.25 ATR), not 20 paise. Past trades do not store the trigger price, so this needs a replay. It needs no paid AI calls.

### Your decisions
4. **PAPER spends money it does not have.** At 09:56 it held ₹7.8 lakh of stock; ₹2 lakh at 3 times allows ₹6 lakh. NATIONALUM would not have fitted. A 3-times limit would make PAPER a truer forecast of LIVE. The cost: fewer PAPER trades to learn from.
5. **LIVE has room for about two trades.** With 1.5% risk and a stop near 0.9%, one trade uses about ₹60,000 of ₹1,21,000. On 24 December you decided not to cap trade size, and today gives no reason to change that: the only trade it blocked was a loser.

### Do not change because of today
- **NIFTY direction, the 1.7 reward rule and the 0.85% stop:** the setups they blocked lost after charges.
- **Morning shorts:** they are among our better trades.
- **Rules to force more trades after 10:00:** those setups averaged about `-0.27R` after charges.

## 8. Where this differs from Gemini's audit

The trade prices, times and closed results agree. These points do not:

| Gemini says | The records show |
|---|---|
| Claude was "asked fresh" at 09:32 and changed its mind | The 09:30:11 answer was reused. So the fix is the saved answer, not Claude. |
| NIFTY was unclear 11:55–12:45, 40% of the time | Only near 12:10 and 12:25. Gemini's table uses a condition that is not in the code ([bias.ts:95](../packages/strategy/src/bias.ts#L95)), and the engine's own records show "up". |
| Blocked shorts in a rising NIFTY would have made `+0.51R` | That counts finished setups only. With open ones it is `+0.10R`, and negative after charges. |
| LIVE's full margin is one of five causes of no trades | It stopped one trade, NATIONALUM at 09:55. After 10:00 PAPER had no limit and also found nothing. |
| Cap a LIVE trade at ₹45,000 | You decided against a cap on 24 December. |

## 9. How this was checked
- Each setup starts at the time and price the engine first saw it, then follows 1-minute prices to its stop or target. If both fall in the same minute, it counts as a stop.
- "After charges" takes off 0.11% of the trade value, the rate on today's LIVE trade. Slippage is not included.
- My grading ended the same way as the engine's own in 113 of 114 finished cases.
- LIVE and PAPER see the same setups, so each is counted once. The 42 equity and 9 F&O swing setups are left out because swing trading is off or blocked.
- Settings: at 10:31 someone saved the equity settings from the dashboard. Compared with Sunday's backup, two Claude options for PAPER differ (`claudeMode`, `claudeEnforcePaper`). They have no effect while PAPER follows LIVE's rules.

## 10. Wrong decisions, by name

Prices up to 13:33. Each blocked setup is replayed the way we would really trade it: stop at least 0.85% away, target 1.9 times the risk, our trailing stop, charges taken off. A result of `+0.5R` or more is a real miss.

| 218 blocked setups | Number | Total |
|---|---|---|
| Real misses (`+0.5R` or better): **wrong** | **37** (in 31 stocks) | `+30R` |
| About even | 105 | |
| Real losses avoided (`-0.5R` or worse): right | 76 | |
| **All together, had we traded every one** | 218 | **`-53R`** |

About 1 refusal in 6 was wrong, and 2 real losses were avoided for each real miss.

### Mistakes: the system had enough information to do better

| Decision | What happened | Why it was wrong |
|---|---|---|
| Sold AUBANK (LIVE, PAPER) | Went 0.1% our way, then 1.1% against us | Late entry let through by 20 paise. LIVE also used an old Claude answer. |
| Sold NATIONALUM (PAPER) | Went 0.3% our way, then 2.1% against us | Four warnings ignored: losing strategy, choppy price, oversold, two AI cautions |
| Refused Claude's SWIGGY plan | Price never came down to the order | Wrong VWAP reason. No money lost. |

### Wrong result, but a sensible decision at the time

| Decision | What happened next | Why it was refused |
|---|---|---|
| SHILPAMED buy, 10:01 | Rose 1.3% | **The only setup today that Claude confirmed and only the NIFTY rule stopped.** NIFTY turned up 15 minutes later. |
| BLUESTARCO buy, 09:55, 10:05, 10:35 | Rose up to 2.2% | NIFTY falling, then unclear. Claude said CAUTION each time: against the market, weak sector. |
| LUMAXTECH buy, 09:45 | Rose 5.2% | Claude said REJECT: late, against NIFTY. The target was also smaller than the risk (0.89). |
| SHREEJISPG sell, 11:20 | Fell 4.1% | Claude said REJECT: the fall looked finished. NIFTY was rising. |
| MEESHO buy 11:20, RENTOMOJO buy 12:40 | Rose 1.2% and 1.9% | Reward only 1.36 and 1.29 times the risk. Claude found no better target because the day's high was close. |
| MOTHERSON buy, 11:45 | Rose 1.1% | Stop only 0.22% away. Claude: day's high just rejected the price. |
| PGEL sell, 09:40 | Fell 1.1%, then rose 2.4% | Stop only 0.56% away. With that stop it would have lost. |
| LALBABA buy, 13:00 | Rose 2.5% | Quality 62, we need 70 |

### Is there one rule to blame?
**No.** 35 of the 37 misses broke the stop or reward rule and 29 broke the NIFTY rule, but the same rules stopped more losers than winners:

| If we had dropped this rule | Setups | Average after charges |
|---|---|---|
| Stop and reward rules only | 30 | `-0.25R` |
| NIFTY rising, no shorts | 47 | `-0.05R` |
| NIFTY unclear, no longs | 33 | `-0.18R` |
| NIFTY unclear, no shorts | 24 | `-0.14R` |
| NIFTY falling, no longs | 13 | `-0.10R` |

**One idea worth testing:** buying stocks already 1% or more stronger than NIFTY, when only the market is weak. Today those 14 made `+0.16R` on average and the other 32 buys `-0.29R`. The sample is far too small, and an earlier test of strong stocks lost (`-0.37R`, 127 trades), so it needs a test on the 58 past days before any change.

### All 37 misses

"Best" is the furthest the price went our way after the setup, "worst" the furthest against us.

| Time | Setup | Price | Best | Worst | Result if traded | What blocked it |
|---|---|---|---|---|---|---|
| 09:40 | PGEL sell | ₹535.10 | 1.1% | 2.4% | +0.75R, closed by trailing stop | stop too close |
| 09:41 | SBC sell | ₹77.84 | 1.6% | 0.8% | +0.88R, closed by trailing stop | 15-min trend/VWAP against, against daily trend, chased, R:R under 1.7 |
| 09:45 | LUMAXTECH buy | ₹2,638.00 | 5.2% | 1.2% | +1.20R, closed by trailing stop | NIFTY falling, no longs, R:R under 1.7 |
| 09:51 | SHILPAMED buy | ₹977.15 | 1.6% | 0.5% | +0.76R, closed by trailing stop | chased, NIFTY falling, no longs, R:R under 1.7 |
| 09:55 | BLUESTARCO buy | ₹1,614.00 | 2.2% | 0.3% | +0.56R, closed by trailing stop | NIFTY falling, no longs, R:R under 1.7 |
| 10:01 | SHILPAMED buy | ₹980.00 | 1.3% | 0.8% | +0.57R, closed by trailing stop | NIFTY falling, no longs |
| 10:05 | BLUESTARCO buy | ₹1,617.00 | 2.0% | 0.2% | +0.57R, closed by trailing stop | NIFTY falling, no longs, stop too close |
| 10:10 | INOXINDIA sell | ₹2,663.10 | 1.0% | 0.9% | +0.66R, closed by trailing stop | 15-min trend/VWAP against, against daily trend, stop too close |
| 10:15 | ONGC sell | ₹215.08 | 1.0% | 0.3% | +0.61R, closed by trailing stop | quality under 70, R:R under 1.7, stop too close |
| 10:20 | DRREDDY buy | ₹1,349.90 | 1.2% | 0.6% | +0.87R, closed by trailing stop | 15-min trend/VWAP against, NIFTY no direction, day's move used up, R:R under 1.7, stop too close |
| 10:20 | ROLEXRINGS buy | ₹190.15 | 2.3% | 0.0% | +1.17R, closed by trailing stop | 15-min trend/VWAP against, NIFTY no direction, stop too close |
| 10:21 | HDFCLIFE buy | ₹584.00 | 0.9% | 0.3% | +0.55R, still open | 15-min trend/VWAP against, NIFTY no direction, quality under 70, R:R under 1.7 |
| 10:25 | INOXWIND buy | ₹55.02 | 2.2% | 0.9% | +1.77R, hit target | NIFTY no direction, day's move used up, R:R under 1.7 |
| 10:25 | LAURUSLABS sell | ₹2,826.50 | 0.9% | 1.2% | +0.57R, closed by trailing stop | against daily trend, NIFTY no direction, R:R under 1.7, stop too close |
| 10:25 | PVRINOX sell | ₹1,589.00 | 0.8% | 0.8% | +0.57R, still open | NIFTY no direction, stop too close |
| 10:30 | KARURVYSYA buy | ₹311.40 | 0.9% | 0.7% | +0.54R, still open | against daily trend, chased, NIFTY no direction, R:R under 1.7 |
| 10:30 | LUMAXTECH buy | ₹2,658.00 | 4.4% | 0.0% | +0.91R, closed by trailing stop | NIFTY no direction, R:R under 1.7 |
| 10:30 | PAISALO sell | ₹73.08 | 1.5% | 0.1% | +0.74R, closed by trailing stop | NIFTY no direction, R:R under 1.7 |
| 10:30 | SAIL sell | ₹149.90 | 1.3% | 0.2% | +0.56R, closed by trailing stop | NIFTY no direction, R:R under 1.7, stop too close |
| 10:35 | AEROFLEX sell | ₹519.90 | 1.6% | 0.5% | +0.96R, closed by trailing stop | NIFTY no direction, R:R under 1.7, stop too close |
| 10:35 | BLUESTARCO buy | ₹1,624.40 | 1.5% | 0.1% | +0.74R, closed by trailing stop | NIFTY no direction, stop too close |
| 10:45 | BHEL buy | ₹452.55 | 1.0% | 0.3% | +0.63R, closed by trailing stop | NIFTY no direction, R:R under 1.7, stop too close |
| 10:45 | LICHSGFIN sell | ₹566.70 | 1.0% | 0.2% | +0.85R, still open | against daily trend, NIFTY no direction, R:R under 1.7, stop too close |
| 10:45 | TECHNOCRAF sell | ₹463.45 | 11.7% | 4.5% | +0.89R, closed by trailing stop | NIFTY no direction, jumpy day, day's move used up, R:R under 1.7 |
| 10:50 | AVALON sell | ₹2,244.30 | 1.7% | 0.2% | +0.98R, closed by trailing stop | against daily trend, NIFTY no direction, jumpy day, day's move used up, R:R under 1.7 |
| 10:50 | BHEL buy | ₹452.20 | 1.1% | 0.2% | +0.72R, closed by trailing stop | NIFTY no direction, stop too close, stop inside daily noise |
| 11:05 | IDEAFORGE sell | ₹839.40 | 1.9% | 0.0% | +0.61R, closed by trailing stop | against daily trend, NIFTY rising, no shorts, jumpy day, day's move used up, R:R under 1.7 |
| 11:20 | GREAVESCOT sell | ₹367.85 | 1.5% | 0.1% | +0.69R, closed by trailing stop | against daily trend, NIFTY rising, no shorts, R:R under 1.7, stop too close |
| 11:20 | MEESHO buy | ₹266.50 | 1.2% | 0.0% | +0.71R, closed by trailing stop | R:R under 1.7 |
| 11:20 | SHREEJISPG sell | ₹941.00 | 4.1% | 0.0% | +1.80R, hit target | against daily trend, NIFTY rising, no shorts, R:R under 1.7 |
| 11:20 | TMCINDIA sell | ₹768.75 | 4.0% | 0.8% | +0.73R, closed by trailing stop | NIFTY rising, no shorts, R:R under 1.7 |
| 11:45 | MOTHERSON buy | ₹165.93 | 1.1% | 0.3% | +0.80R, closed by trailing stop | stop too close, stop inside daily noise |
| 11:50 | TATACONSUM sell | ₹1,126.00 | 1.0% | 0.0% | +0.93R, still open | against daily trend, NIFTY rising, no shorts, quality under 70, R:R under 1.7, stop too close |
| 12:05 | NAUKRI sell | ₹1,154.60 | 1.1% | 0.3% | +0.67R, closed by trailing stop | NIFTY rising, no shorts, R:R under 1.7, stop too close |
| 12:15 | NAUKRI sell | ₹1,153.30 | 1.0% | 0.0% | +0.68R, still open | NIFTY no direction, quality under 70, R:R under 1.7 |
| 12:40 | RENTOMOJO buy | ₹641.10 | 1.9% | 0.4% | +0.72R, closed by trailing stop | R:R under 1.7 |
| 13:00 | LALBABA buy | ₹579.65 | 2.5% | 0.1% | +0.76R, closed by trailing stop | quality under 70 |

## Appendix A: every equity intraday setup (222)

A setup can break different rules at different times; all of them are listed. "Right" means it would have lost, "missed" means it would have won. Results are before charges.

| Time | Stock | Side | Strategy | What blocked it | What the price did | Decision |
|---|---|---|---|---|---|---|
| 09:21 | ETERNAL | SELL | SUPERTREND_MOMENTUM | against daily trend, stop too close, opening minutes | hit stop -1.00R | right |
| 09:21 | NTPC | SELL | SMC_STRUCTURE | 15-min trend/VWAP against, chased, quality under 70, R:R under 1.7, opening minutes | hit stop -1.00R | right |
| 09:21 | TATASTEEL | SELL | SMC_STRUCTURE | 15-min trend/VWAP against, chased, R:R under 1.7, opening minutes | still open -0.13R | right so far |
| 09:21 | WIPRO | BUY | SUPERTREND_MOMENTUM | 15-min trend/VWAP against, chased, NIFTY falling, no longs, R:R under 1.7, opening minutes | hit stop -1.00R | right |
| 09:25 | IOC | BUY | PDH_PDL_CPR | 15-min trend/VWAP against, NIFTY falling, no longs, quality under 70, stop too close, stop inside daily noise | hit stop -1.00R | right |
| 09:30 | APLAPOLLO | SELL | SMC_STRUCTURE_15M | **traded in PAPER**; LIVE refused: chased | still open +0.16R | see part 3 |
| 09:30 | AUBANK | SELL | SMC_STRUCTURE_15M | **traded** (LIVE and PAPER) | hit stop -1.00R | see part 3 |
| 09:30 | FORTIS | BUY | EMA_CROSS_9_21_15M | NIFTY falling, no longs, R:R under 1.7, stop too close | hit stop -1.00R | right |
| 09:30 | HDFCBANK | SELL | SMC_STRUCTURE_15M | against daily trend | hit stop -1.00R | right |
| 09:30 | JPL | SELL | PDH_PDL_CPR | quality under 70, R:R under 1.7, stop too close, stop inside daily noise | hit stop -1.00R | right |
| 09:30 | JSWINFRA | SELL | SMC_STRUCTURE_15M | quality under 70, R:R under 1.7 | hit stop -1.00R | right |
| 09:30 | POWERGRID | SELL | SMC_STRUCTURE_15M | against daily trend, R:R under 1.7 | hit stop -1.00R | right |
| 09:30 | SRF | SELL | SMC_STRUCTURE_15M | quality under 70 | hit stop -1.00R | right |
| 09:30 | TATAPOWER | SELL | SUPERTREND_MOMENTUM | stop too close | hit stop -1.00R | right |
| 09:30 | TATASTEEL | SELL | SMC_STRUCTURE_15M | quality under 70, stop too close | still open +0.12R | missed so far |
| 09:35 | CUPID | SELL | PDH_PDL_CPR | 15-min trend/VWAP against, chased, R:R under 1.7 | hit stop -1.00R | right |
| 09:35 | DRREDDY | BUY | PDH_PDL_CPR | NIFTY falling, no longs, day's move used up, R:R under 1.7, stop too close | hit stop -1.00R | right |
| 09:35 | EXIDEIND | BUY | PDH_PDL_CPR | 15-min trend/VWAP against, NIFTY falling, no longs, stop too close | hit stop -1.00R | right |
| 09:40 | ATHERENERG | SELL | PDH_PDL_CPR | against daily trend, stop too close, stop inside daily noise | hit target +1.80R | missed |
| 09:40 | ITC | SELL | ORB_SUPERTREND | 15-min trend/VWAP against, R:R under 1.7 | hit stop -1.00R | right |
| 09:40 | PGEL | SELL | PDH_PDL_CPR | stop too close | hit stop -1.00R | right |
| 09:41 | AVALON | SELL | SMC_STRUCTURE_15M | 15-min trend/VWAP against, against daily trend, chased, R:R under 1.7 | hit target +0.02R | missed |
| 09:41 | PARAGMILK | SELL | SMC_STRUCTURE_15M | 15-min trend/VWAP against, chased, R:R under 1.7 | still open -0.24R | right so far |
| 09:41 | SBC | SELL | PDH_PDL_CPR | 15-min trend/VWAP against, against daily trend, chased, R:R under 1.7 | hit target +0.24R | missed |
| 09:45 | ACE | BUY | SUPERTREND_MOMENTUM | NIFTY falling, no longs, R:R under 1.7 | still open -0.10R | right so far |
| 09:45 | JUBLFOOD | SELL | NR7_INSIDE_DAY_15M | R:R under 1.7, stop too close, stop inside daily noise | hit target +0.75R | missed |
| 09:45 | LUMAXTECH | BUY | SUPERTREND_MOMENTUM | NIFTY falling, no longs, R:R under 1.7 | hit target +0.89R | missed |
| 09:45 | RECLTD | SELL | SMC_STRUCTURE_15M | R:R under 1.7, stop too close | hit stop -1.00R | right |
| 09:50 | BANDHANBNK | SELL | PDH_PDL_CPR | 15-min trend/VWAP against, stop too close, stop inside daily noise | hit stop -1.00R | right |
| 09:50 | ITC | BUY | SMC_STRUCTURE | NIFTY falling, no longs, R:R under 1.7, stop too close | hit stop -1.00R | right |
| 09:50 | LUMAXTECH | BUY | PDH_PDL_CPR_15M | NIFTY falling, no longs, R:R under 1.7, stop too close | hit stop -1.00R | right |
| 09:50 | PATANJALI | SELL | ORB_SUPERTREND | 15-min trend/VWAP against | hit stop -1.00R | right |
| 09:51 | SHILPAMED | BUY | PDH_PDL_CPR | chased, NIFTY falling, no longs, R:R under 1.7 | hit target +1.57R | missed |
| 09:55 | BLUESTARCO | BUY | SUPERTREND_MOMENTUM | NIFTY falling, no longs, R:R under 1.7 | hit target +1.80R | missed |
| 09:55 | CDSL | SELL | ORB_SUPERTREND | **traded** (LIVE and PAPER) | still open -0.22R | see part 3 |
| 09:55 | NATIONALUM | SELL | ORB_SUPERTREND | **traded in PAPER**; LIVE refused: no money left | hit stop -1.00R | see part 3 |
| 10:01 | SHILPAMED | BUY | NR7_INSIDE_DAY_15M | NIFTY falling, no longs | still open +0.77R | missed so far |
| 10:05 | BLUESTARCO | BUY | ORB_SUPERTREND | NIFTY falling, no longs, stop too close | hit target +1.90R | missed |
| 10:10 | INOXINDIA | SELL | GMMA_TREND | 15-min trend/VWAP against, against daily trend, stop too close | hit stop -1.00R | right |
| 10:15 | BLS | SELL | INSIDE_BAR_15M | against daily trend, quality under 70, R:R under 1.7 | hit stop -1.00R | right |
| 10:15 | CYIENT | SELL | GAP_PULLBACK_15M | against daily trend, jumpy day, day's move used up, R:R under 1.7 | hit stop -1.00R | right |
| 10:15 | ONGC | SELL | INSIDE_BAR_15M | quality under 70, R:R under 1.7, stop too close | hit target +1.69R | missed |
| 10:15 | RAINBOW | SELL | ORB_SUPERTREND | against daily trend | hit stop -1.00R | right |
| 10:20 | APLAPOLLO | BUY | SMC_STRUCTURE | against daily trend, NIFTY no direction, R:R under 1.7, stop too close | hit stop -1.00R | right |
| 10:20 | ATHERENERG | SELL | VWAP_PULLBACK | 15-min trend/VWAP against, against daily trend, NIFTY no direction, stop too close | hit stop -1.00R | right |
| 10:20 | DRREDDY | BUY | VWAP_PULLBACK | 15-min trend/VWAP against, NIFTY no direction, day's move used up, R:R under 1.7, stop too close | hit stop -1.00R | right |
| 10:20 | GABRIEL | BUY | VWAP_PULLBACK | NIFTY no direction, day's move used up, R:R under 1.7 | hit stop -1.00R | right |
| 10:20 | RELIANCE | BUY | PDH_PDL_CPR | against daily trend, NIFTY no direction, R:R under 1.7, stop too close, stop inside daily noise | hit stop -1.00R | right |
| 10:20 | ROLEXRINGS | BUY | VWAP_PULLBACK | 15-min trend/VWAP against, NIFTY no direction, stop too close | hit target +1.80R | missed |
| 10:21 | HDFCLIFE | BUY | SMC_STRUCTURE | 15-min trend/VWAP against, NIFTY no direction, quality under 70, R:R under 1.7 | still open +0.74R | missed so far |
| 10:25 | INOXWIND | BUY | VWAP_PULLBACK | NIFTY no direction, day's move used up, R:R under 1.7 | hit target +1.81R | missed |
| 10:25 | JIOFIN | BUY | ORB_SUPERTREND | against daily trend, chased, NIFTY no direction, R:R under 1.7 | still open -0.36R | right so far |
| 10:25 | LAURUSLABS | SELL | VWAP_PULLBACK | against daily trend, NIFTY no direction, R:R under 1.7, stop too close | hit target +0.64R | missed |
| 10:25 | PVRINOX | SELL | VWAP_PULLBACK | NIFTY no direction, stop too close | still open +0.81R | missed so far |
| 10:30 | CUB | BUY | INSIDE_BAR_15M | against daily trend, NIFTY no direction, R:R under 1.7 | still open -0.08R | right so far |
| 10:30 | GODFRYPHLP | BUY | SUPERTREND_MOMENTUM | against daily trend, NIFTY no direction, R:R under 1.7 | still open +0.35R | missed so far |
| 10:30 | IOC | BUY | HOLY_GRAIL_15M | NIFTY no direction, stop too close | still open -0.25R | right so far |
| 10:30 | KARURVYSYA | BUY | INSIDE_BAR_15M | against daily trend, chased, NIFTY no direction, R:R under 1.7 | hit target +0.57R | missed |
| 10:30 | LENSKART | BUY | SUPERTREND_MOMENTUM | NIFTY no direction, R:R under 1.7 | still open -0.16R | right so far |
| 10:30 | LUMAXTECH | BUY | INSIDE_BAR_15M | NIFTY no direction, R:R under 1.7 | hit target +0.94R | missed |
| 10:30 | PAISALO | SELL | VWAP_PULLBACK | NIFTY no direction, R:R under 1.7 | still open +0.32R | missed so far |
| 10:30 | RECLTD | BUY | ORB_SUPERTREND | against daily trend, NIFTY no direction, R:R under 1.7 | still open -0.40R | right so far |
| 10:30 | SAIL | SELL | VWAP_PULLBACK | NIFTY no direction, R:R under 1.7, stop too close | hit target +1.66R | missed |
| 10:30 | SBIN | BUY | ORB_SUPERTREND_15M | NIFTY no direction, R:R under 1.7 | still open +0.33R | missed so far |
| 10:30 | UJJIVANSFB | SELL | VWAP_PULLBACK | NIFTY no direction, stop too close | hit stop -1.00R | right |
| 10:35 | AARTIPHARM | SELL | VWAP_PULLBACK | against daily trend, NIFTY no direction, stop too close, stop inside daily noise | hit stop -1.00R | right |
| 10:35 | AEROFLEX | SELL | VWAP_PULLBACK | NIFTY no direction, R:R under 1.7, stop too close | hit target +1.32R | missed |
| 10:35 | BLUESTARCO | BUY | VWAP_PULLBACK | NIFTY no direction, stop too close | hit target +1.80R | missed |
| 10:35 | CAMS | SELL | VWAP_PULLBACK | NIFTY no direction, stop too close | hit stop -1.00R | right |
| 10:35 | KPITTECH | SELL | VWAP_PULLBACK | NIFTY no direction, R:R under 1.7, stop too close | hit stop -1.00R | right |
| 10:35 | SHUKRAMED | SELL | VWAP_PULLBACK | against daily trend, NIFTY no direction | still open +0.01R | missed so far |
| 10:35 | SUNPHARMA | BUY | ORB_SUPERTREND | 15-min trend/VWAP against, NIFTY no direction, R:R under 1.7 | hit target +0.66R | missed |
| 10:35 | SWIGGY | BUY | PDH_PDL_CPR | NIFTY no direction, stop too close, stop inside daily noise | hit stop -1.00R | right |
| 10:35 | TONBO | SELL | VWAP_PULLBACK | NIFTY no direction | hit stop -1.00R | right |
| 10:35 | ZENTEC | SELL | VWAP_PULLBACK | against daily trend, NIFTY no direction, stop too close, stop inside daily noise | still open -0.02R | right so far |
| 10:40 | NYKAA | BUY | ORB_SUPERTREND | NIFTY no direction, R:R under 1.7 | hit stop -1.00R | right |
| 10:40 | RBLBANK | BUY | ORB_SUPERTREND | NIFTY no direction, R:R under 1.7, stop too close | hit stop -1.00R | right |
| 10:45 | BHEL | BUY | PDH_PDL_CPR | NIFTY no direction, R:R under 1.7, stop too close | hit target +2.02R | missed |
| 10:45 | ETERNAL | BUY | PDH_PDL_CPR_15M | NIFTY no direction, stop too close | hit stop -1.00R | right |
| 10:45 | KAYNES | BUY | ORB_SUPERTREND | against daily trend, NIFTY no direction, R:R under 1.7 | hit target +0.85R | missed |
| 10:45 | LICHSGFIN | SELL | VWAP_PULLBACK | against daily trend, NIFTY no direction, R:R under 1.7, stop too close | hit target +0.97R | missed |
| 10:45 | MOTHERSON | SELL | BB_RSI_REVERSION | 15-min trend/VWAP against, stop too close, stop inside daily noise | hit stop -1.00R | right |
| 10:45 | TECHNOCRAF | SELL | VWAP_PULLBACK | NIFTY no direction, jumpy day, day's move used up, R:R under 1.7 | hit target +1.80R | missed |
| 10:50 | AVALON | SELL | VWAP_PULLBACK | against daily trend, NIFTY no direction, jumpy day, day's move used up, R:R under 1.7 | still open +0.42R | missed so far |
| 10:50 | BHEL | BUY | NR7_INSIDE_DAY_15M | NIFTY no direction, stop too close, stop inside daily noise | hit target +2.72R | missed |
| 10:50 | ITC | BUY | VWAP_PULLBACK | NIFTY no direction, R:R under 1.7, stop too close | hit stop -1.00R | right |
| 10:55 | HINDALCO | SELL | VWAP_PULLBACK | 15-min trend/VWAP against, NIFTY no direction, R:R under 1.7, stop too close | hit stop -1.00R | right |
| 10:55 | INDIANB | BUY | SUPERTREND_MOMENTUM | NIFTY no direction, R:R under 1.7 | still open -0.62R | right so far |
| 10:55 | INTEGRIS | BUY | VWAP_PULLBACK | 15-min trend/VWAP against, NIFTY no direction, R:R under 1.7 | hit stop -1.00R | right |
| 10:55 | LT | BUY | SUPERTREND_MOMENTUM | NIFTY no direction, R:R under 1.7, stop too close, price over ₹3,000 | still open +0.49R | missed so far |
| 10:55 | MAZDOCK | BUY | SUPERTREND_MOMENTUM | against daily trend, NIFTY no direction | still open -0.41R | right so far |
| 10:55 | SBILIFE | BUY | VWAP_PULLBACK | NIFTY no direction, R:R under 1.7, stop too close | hit target +0.73R | missed |
| 11:00 | BASF | BUY | PDH_PDL_CPR_15M | against daily trend, R:R under 1.7, stop too close | hit stop -1.00R | right |
| 11:00 | BHARATFORG | BUY | GAP_PULLBACK_15M | quality under 70, stop too close | still open -0.36R | right so far |
| 11:00 | FORTIS | BUY | INSIDE_BAR_15M | stop too close | still open +0.16R | missed so far |
| 11:00 | PETRONET | BUY | PDH_PDL_CPR_15M | chased, stop too close | hit stop -1.00R | right |
| 11:00 | SBIN | BUY | PDH_PDL_CPR_15M | R:R under 1.7, stop too close | hit stop -1.00R | right |
| 11:00 | TDPOWERSYS | SELL | VWAP_PULLBACK | NIFTY rising, no shorts, R:R under 1.7, stop too close, stop inside daily noise | hit target +0.99R | missed |
| 11:01 | PNBHOUSING | BUY | NR7_INSIDE_DAY_15M | against daily trend, quality under 70, R:R under 1.7 | still open -0.34R | right so far |
| 11:05 | FEDERALBNK | SELL | FAILED_BREAKOUT_TRAP | 15-min trend/VWAP against, NIFTY rising, no shorts, quality under 70, R:R under 1.7, stop too close, stop inside daily noise | hit target +1.57R | missed |
| 11:05 | IDEAFORGE | SELL | VWAP_PULLBACK | against daily trend, NIFTY rising, no shorts, jumpy day, day's move used up, R:R under 1.7 | still open +0.55R | missed so far |
| 11:05 | PARAS | SELL | VWAP_PULLBACK | against daily trend, NIFTY rising, no shorts, R:R under 1.7, stop too close, stop inside daily noise | still open -0.32R | right so far |
| 11:05 | PIRAMALFIN | SELL | VWAP_PULLBACK | NIFTY rising, no shorts, R:R under 1.7, stop too close | hit stop -1.00R | right |
| 11:05 | SHILPAMED | BUY | VWAP_PULLBACK | chased, R:R under 1.7 | still open +0.32R | missed so far |
| 11:05 | WAAREEENER | BUY | VWAP_PULLBACK | against daily trend, R:R under 1.7, stop too close, stop inside daily noise | hit stop -1.00R | right |
| 11:10 | LGEINDIA | BUY | SUPERTREND_MOMENTUM | 15-min trend/VWAP against, R:R under 1.7, stop too close | still open -0.45R | right so far |
| 11:10 | SJVN | SELL | VWAP_PULLBACK | 15-min trend/VWAP against, against daily trend, NIFTY rising, no shorts, R:R under 1.7, stop too close, stop inside daily noise | still open +0.75R | missed so far |
| 11:10 | ZYDUSLIFE | BUY | SUPERTREND_MOMENTUM | R:R under 1.7 | hit stop -1.00R | right |
| 11:15 | CGCL | BUY | SUPERTREND_MOMENTUM | against daily trend | hit stop -1.00R | right |
| 11:15 | DRREDDY | BUY | INSIDE_BAR_15M | day's move used up, R:R under 1.7 | still open -0.35R | right so far |
| 11:15 | KOTAKBANK | SELL | VWAP_SD_REVERSION_15M | R:R under 1.7, stop too close | hit target +1.13R | missed |
| 11:15 | PHOENIXLTD | SELL | VWAP_SD_REVERSION_15M | 15-min trend/VWAP against, quality under 70, stop too close | hit stop -1.00R | right |
| 11:20 | BAJFINANCE | BUY | PDH_PDL_CPR | stop too close, stop inside daily noise | hit stop -1.00R | right |
| 11:20 | GREAVESCOT | SELL | PDH_PDL_CPR | against daily trend, NIFTY rising, no shorts, R:R under 1.7, stop too close | hit target +0.93R | missed |
| 11:20 | IGL | BUY | VWAP_PULLBACK | day's move used up, R:R under 1.7 | still open -0.85R | right so far |
| 11:20 | MEESHO | BUY | SUPERTREND_MOMENTUM | R:R under 1.7 | still open +0.57R | missed so far |
| 11:20 | SBICARD | SELL | SUPERTREND_MOMENTUM | NIFTY rising, no shorts, R:R under 1.7 | still open +0.27R | missed so far |
| 11:20 | SHREEJISPG | SELL | SUPERTREND_MOMENTUM | against daily trend, NIFTY rising, no shorts, R:R under 1.7 | hit target +1.38R | missed |
| 11:20 | STAR | BUY | SUPERTREND_MOMENTUM | against daily trend, R:R under 1.7 | hit stop -1.00R | right |
| 11:20 | TMCINDIA | SELL | SUPERTREND_MOMENTUM | NIFTY rising, no shorts, R:R under 1.7 | hit target +0.52R | missed |
| 11:25 | AUROPHARMA | BUY | SUPERTREND_MOMENTUM | R:R under 1.7, stop too close | hit target +0.49R | missed |
| 11:25 | JUBLFOOD | BUY | SUPERTREND_MOMENTUM | against daily trend, R:R under 1.7 | hit stop -1.00R | right |
| 11:25 | SHRIRAMFIN | SELL | VWAP_PULLBACK | NIFTY rising, no shorts, quality under 70, R:R under 1.7, stop too close, stop inside daily noise | hit target +0.56R | missed |
| 11:30 | BAJFINANCE | BUY | PDH_PDL_CPR_15M | stop too close, stop inside daily noise | hit stop -1.00R | right |
| 11:30 | CYIENT | BUY | SUPERTREND_MOMENTUM | wrong half of day range, jumpy day, R:R under 1.7 | hit stop -1.00R | right |
| 11:30 | HDFCLIFE | BUY | SUPERTREND_MOMENTUM | R:R under 1.7, stop too close | still open +0.11R | missed so far |
| 11:30 | LTF | BUY | ORB_SUPERTREND_15M | against daily trend, R:R under 1.7 | still open -0.45R | right so far |
| 11:30 | PFOCUS | SELL | SUPERTREND_MOMENTUM | NIFTY rising, no shorts | still open +0.01R | missed so far |
| 11:35 | BPCL | SELL | SUPERTREND_MOMENTUM | NIFTY rising, no shorts, stop too close | still open -0.00R | right so far |
| 11:35 | UNIONBANK | SELL | SUPERTREND_MOMENTUM | 15-min trend/VWAP against, NIFTY rising, no shorts, wrong half of day range, R:R under 1.7 | still open -0.63R | right so far |
| 11:40 | HINDZINC | BUY | SUPERTREND_MOMENTUM | against daily trend, R:R under 1.7, stop too close | hit stop -1.00R | right |
| 11:40 | INFY | SELL | VWAP_PULLBACK | NIFTY rising, no shorts, R:R under 1.7, stop too close | hit target +0.67R | missed |
| 11:40 | LUPIN | BUY | SUPERTREND_MOMENTUM | R:R under 1.7, stop too close | hit stop -1.00R | right |
| 11:40 | MAHACOAL | SELL | SMC_STRUCTURE | NIFTY rising, no shorts, stop too close | hit stop -1.00R | right |
| 11:45 | BLUESTARCO | SELL | VWAP_SD_REVERSION_15M | quality under 70, R:R under 1.7, stop too close | still open -0.37R | right so far |
| 11:45 | MOTHERSON | BUY | PDH_PDL_CPR | stop too close, stop inside daily noise | hit target +1.81R | missed |
| 11:50 | MOTHERSON | BUY | PDH_PDL_CPR_15M | chased, R:R under 1.7, stop too close | hit target +0.19R | missed |
| 11:50 | PETRONET | BUY | VWAP_PULLBACK | R:R under 1.7, stop too close | still open +0.32R | missed so far |
| 11:50 | TATACONSUM | SELL | BB_SQUEEZE_BREAKOUT | against daily trend, NIFTY rising, no shorts, quality under 70, R:R under 1.7, stop too close | hit target +0.68R | missed |
| 11:52 | AETHER | SELL | SMC_STRUCTURE | against daily trend, NIFTY rising, no shorts, R:R under 1.7, stop too close | hit stop -1.00R | right |
| 12:00 | GODREJPROP | SELL | SMC_STRUCTURE | NIFTY rising, no shorts, R:R under 1.7 | still open +0.47R | missed so far |
| 12:00 | LICHSGFIN | SELL | BB_SQUEEZE_BREAKOUT | against daily trend, NIFTY rising, no shorts, R:R under 1.7, stop too close | hit target +0.89R | missed |
| 12:00 | PGEL | BUY | HOLY_GRAIL_15M | wrong half of day range, R:R under 1.7 | still open +0.41R | missed so far |
| 12:00 | RAMKY | BUY | VWAP_PULLBACK | jumpy day, day's move used up, R:R under 1.7 | still open -0.42R | right so far |
| 12:00 | STAR | SELL | INSIDE_BAR_15M | NIFTY rising, no shorts, R:R under 1.7 | hit stop -1.00R | right |
| 12:00 | ZYDUSLIFE | SELL | SUPERTREND_MOMENTUM | against daily trend, NIFTY rising, no shorts, R:R under 1.7, stop too close | still open +0.09R | missed so far |
| 12:05 | ASIANPAINT | BUY | VWAP_PULLBACK | stop too close, stop inside daily noise | hit stop -1.00R | right |
| 12:05 | BAJAJFINSV | SELL | SUPERTREND_MOMENTUM | 15-min trend/VWAP against, NIFTY rising, no shorts, wrong half of day range, R:R under 1.7, stop too close | still open -0.28R | right so far |
| 12:05 | FEDERALBNK | SELL | BB_SQUEEZE_BREAKOUT | 15-min trend/VWAP against, NIFTY rising, no shorts, wrong half of day range, R:R under 1.7, stop too close | hit stop -1.00R | right |
| 12:05 | NAUKRI | SELL | BB_SQUEEZE_BREAKOUT | NIFTY rising, no shorts, R:R under 1.7, stop too close | hit target +1.80R | missed |
| 12:05 | PAISALO | SELL | BB_SQUEEZE_BREAKOUT | NIFTY rising, no shorts, day's move used up, quality under 70, R:R under 1.7, stop too close | hit stop -1.00R | right |
| 12:10 | COFORGE | BUY | BB_SQUEEZE_BREAKOUT | R:R under 1.7, stop too close | hit stop -1.00R | right |
| 12:10 | MUTHOOTFIN | SELL | BB_SQUEEZE_BREAKOUT | 15-min trend/VWAP against, NIFTY rising, no shorts, R:R under 1.7, stop too close | still open -0.23R | right so far |
| 12:10 | PROTEAN | SELL | SUPERTREND_MOMENTUM | against daily trend, NIFTY rising, no shorts, R:R under 1.7 | still open +0.10R | missed so far |
| 12:10 | ZEEL | SELL | SMC_STRUCTURE | NIFTY rising, no shorts, day's move used up, R:R under 1.7, stop too close | still open -0.00R | right so far |
| 12:15 | ASTERDM | SELL | SUPERTREND_MOMENTUM | against daily trend, NIFTY no direction, wrong half of day range, R:R under 1.7 | still open -0.06R | right so far |
| 12:15 | AXISBANK | SELL | SUPERTREND_MOMENTUM | NIFTY no direction, R:R under 1.7, stop too close | still open -0.63R | right so far |
| 12:15 | MEESHO | SELL | VWAP_SD_REVERSION_15M | stop too close, stop inside daily noise | hit stop -1.00R | right |
| 12:15 | NAUKRI | SELL | SMC_STRUCTURE_15M | NIFTY no direction, quality under 70, R:R under 1.7 | still open +0.56R | missed so far |
| 12:15 | SAILIFE | SELL | SUPERTREND_MOMENTUM | against daily trend, NIFTY no direction, day's move used up, R:R under 1.7 | hit stop -1.00R | right |
| 12:15 | SHRIRAMFIN | SELL | SMC_STRUCTURE_15M | NIFTY no direction, quality under 70, R:R under 1.7 | still open -0.28R | right so far |
| 12:15 | TCS | SELL | BB_SQUEEZE_BREAKOUT | NIFTY no direction, 15-min trend/VWAP against, R:R under 1.7, stop too close, stop inside daily noise | hit stop -1.00R | right |
| 12:15 | VEDL | SELL | VWAP_SD_REVERSION_15M | quality under 70, stop too close | hit stop -1.00R | right |
| 12:20 | BAJFINANCE | BUY | VWAP_PULLBACK | 15-min trend/VWAP against, R:R under 1.7, stop too close | still open +0.19R | missed so far |
| 12:20 | MANKIND | BUY | VWAP_PULLBACK | stop too close, stop inside daily noise | hit stop -1.00R | right |
| 12:25 | BHARATFORG | BUY | VWAP_PULLBACK | R:R under 1.7, stop too close, stop inside daily noise | hit stop -1.00R | right |
| 12:25 | CUB | SELL | SUPERTREND_MOMENTUM | 15-min trend/VWAP against, NIFTY rising, no shorts, wrong half of day range | hit stop -1.00R | right |
| 12:25 | POWERGRID | BUY | SMC_STRUCTURE | R:R under 1.7, stop too close | still open +0.93R | missed so far |
| 12:30 | DRREDDY | SELL | FAILED_BREAKOUT_TRAP | NIFTY no direction, stop too close, stop inside daily noise | hit stop -1.00R | right |
| 12:30 | JPL | BUY | PDH_PDL_CPR | too far from VWAP, NIFTY no direction, quality under 70, R:R under 1.7, stop too close, stop inside daily noise | hit target +1.80R | missed |
| 12:30 | VEDL | BUY | INSIDE_BAR_15M | against daily trend, NIFTY no direction, R:R under 1.7, stop too close | hit stop -1.00R | right |
| 12:35 | HINDALCO | BUY | SMC_STRUCTURE | against daily trend, R:R under 1.7, stop too close | still open -0.48R | right so far |
| 12:35 | SAILIFE | BUY | SUPERTREND_MOMENTUM | wrong half of day range, R:R under 1.7 | still open -0.34R | right so far |
| 12:40 | ETERNAL | BUY | EMA_CROSS_9_21 | 15-min trend/VWAP against, R:R under 1.7, stop too close | hit stop -1.00R | right |
| 12:40 | RENTOMOJO | BUY | SUPERTREND_MOMENTUM | R:R under 1.7 | hit target +1.26R | missed |
| 12:40 | VINATIORGA | BUY | VWAP_PULLBACK | jumpy day, day's move used up, R:R under 1.7, stop too close | hit stop -1.00R | right |
| 12:45 | INFY | BUY | SUPERTREND_MOMENTUM | wrong half of day range, R:R under 1.7, stop too close | still open -0.24R | right so far |
| 12:45 | MOTHERSON | BUY | VWAP_PULLBACK | day's move used up, R:R under 1.7, stop too close | hit stop -1.00R | right |
| 12:45 | PNB | SELL | SUPERTREND_MOMENTUM | NIFTY rising, no shorts, wrong half of day range, R:R under 1.7, stop too close | still open -0.35R | right so far |
| 12:45 | SHILPAMED | BUY | INSIDE_BAR_15M | day's move used up, R:R under 1.7 | still open +0.08R | missed so far |
| 12:45 | SWIGGY | BUY | HOLY_GRAIL_15M | Claude's new plan refused by the AI vote | still open +0.02R | see part 3 |
| 12:45 | TATAPOWER | BUY | INSIDE_BAR_15M | against daily trend, quality under 70, R:R under 1.7, stop too close | still open -0.04R | right so far |
| 12:45 | TECHM | BUY | INSIDE_BAR_15M | chased, R:R under 1.7 | still open -0.08R | right so far |
| 12:45 | V2RETAIL | BUY | SUPERTREND_MOMENTUM | against daily trend, R:R under 1.7 | still open -0.69R | right so far |
| 12:45 | VMM | BUY | BB_SQUEEZE_BREAKOUT | against daily trend, R:R under 1.7, stop too close | hit target +0.41R | missed |
| 12:50 | BHEL | BUY | GMMA_TREND | chased, R:R under 1.7, stop too close | still open -0.42R | right so far |
| 12:50 | COCHINSHIP | SELL | FAILED_BREAKOUT_TRAP | NIFTY rising, no shorts, R:R under 1.7, stop too close, stop inside daily noise | still open -0.12R | right so far |
| 12:50 | EXIDEIND | BUY | GMMA_TREND | R:R under 1.7, stop too close, stop inside daily noise | hit target +0.22R | missed |
| 12:50 | IOC | SELL | VWAP_PULLBACK | against daily trend, NIFTY rising, no shorts, quality under 70, stop too close, stop inside daily noise | hit stop -1.00R | right |
| 12:50 | PHOENIXLTD | BUY | BB_SQUEEZE_BREAKOUT | too far from VWAP, R:R under 1.7, stop too close | still open +0.79R | missed so far |
| 12:50 | SBC | SELL | BB_SQUEEZE_BREAKOUT | against daily trend, NIFTY rising, no shorts, day's move used up, R:R under 1.7, stop too close | still open -0.55R | right so far |
| 12:50 | TATACOMM | BUY | GMMA_TREND | stop too close, stop inside daily noise | still open -0.37R | right so far |
| 12:55 | MAHACOAL | SELL | VWAP_PULLBACK | NIFTY rising, no shorts, R:R under 1.7, stop too close, stop inside daily noise | still open +0.28R | missed so far |
| 12:55 | TRUALT | SELL | BB_SQUEEZE_BREAKOUT | 15-min trend/VWAP against, NIFTY rising, no shorts, jumpy day, R:R under 1.7 | hit stop -1.00R | right |
| 13:00 | CAMS | SELL | EMA_CROSS_9_21 | NIFTY rising, no shorts, stop too close, stop inside daily noise | still open +1.02R | missed so far |
| 13:00 | LALBABA | BUY | SMC_STRUCTURE | quality under 70 | still open +0.65R | missed so far |
| 13:00 | MAHABANK | SELL | SMC_STRUCTURE | NIFTY rising, no shorts, wrong half of day range, R:R under 1.7, stop too close | still open +0.42R | missed so far |
| 13:00 | PHOENIXLTD | BUY | SMC_STRUCTURE_15M | too far from VWAP, day's move used up, quality under 70, R:R under 1.7, stop too close | still open +0.08R | missed so far |
| 13:00 | TFCILTD | SELL | VWAP_SD_REVERSION_15M | stop too close, stop inside daily noise | still open -0.03R | right so far |
| 13:00 | TMCV | SELL | BB_SQUEEZE_BREAKOUT | NIFTY rising, no shorts, stop too close, stop inside daily noise | still open +1.12R | missed so far |
| 13:05 | COALINDIA | BUY | SUPERTREND_MOMENTUM | against daily trend, wrong half of day range, R:R under 1.7, stop too close | still open -0.43R | right so far |
| 13:10 | PPLPHARMA | BUY | SUPERTREND_MOMENTUM | R:R under 1.7, stop too close | still open +0.09R | missed so far |
| 13:10 | TRUALT | BUY | SMC_STRUCTURE | 15-min trend/VWAP against, jumpy day, day's move used up, R:R under 1.7 | still open -0.23R | right so far |
| 13:15 | AUROPHARMA | SELL | VWAP_SD_REVERSION_15M | quality under 70, stop too close | hit stop -1.00R | right |
| 13:15 | FEDERALBNK | BUY | SUPERTREND_MOMENTUM | against daily trend, R:R under 1.7, stop too close | still open +0.30R | missed so far |
| 13:15 | MAHABANK | SELL | SUPERTREND_MOMENTUM | NIFTY rising, no shorts, R:R under 1.7, stop too close | still open +0.14R | missed so far |
| 13:15 | PHOENIXLTD | BUY | AFTERNOON_BOX_15M | too far from VWAP, day's move used up, R:R under 1.7, stop too close | still open +0.08R | missed so far |
| 13:15 | VMM | SELL | VWAP_SD_REVERSION_15M | R:R under 1.7, stop too close, stop inside daily noise | still open +0.48R | missed so far |
| 13:17 | GODFRYPHLP | BUY | SMC_STRUCTURE_15M | against daily trend, day's move used up, R:R under 1.7 | still open +0.02R | missed so far |
| 13:20 | ADANIPOWER | SELL | BB_SQUEEZE_BREAKOUT | NIFTY rising, no shorts, day's move used up, R:R under 1.7, stop too close | still open +0.37R | missed so far |
| 13:20 | APLAPOLLO | SELL | BB_SQUEEZE_BREAKOUT | NIFTY rising, no shorts, stop too close, stop inside daily noise | still open +0.03R | missed so far |
| 13:20 | CUB | BUY | SUPERTREND_MOMENTUM | against daily trend, R:R under 1.7 | still open -0.22R | right so far |
| 13:20 | HINDCOPPER | SELL | BB_SQUEEZE_BREAKOUT | 15-min trend/VWAP against, chased, NIFTY rising, no shorts, R:R under 1.7, stop too close | still open +0.65R | missed so far |
| 13:25 | ONESOURCE | BUY | PDH_PDL_CPR | against daily trend, too far from VWAP, day's move used up, R:R under 1.7, stop too close, stop inside daily noise | hit target +2.00R | missed |
| 13:25 | TMPV | SELL | SUPERTREND_MOMENTUM | NIFTY rising, no shorts, R:R under 1.7, stop too close | still open -0.22R | right so far |
| 13:30 | AUBANK | SELL | VWAP_SD_REVERSION_15M | stop too close, stop inside daily noise, closed recently, already traded today | too new | – |
| 13:30 | CYIENT | SELL | VWAP_PULLBACK | against daily trend, NIFTY rising, no shorts, jumpy day, day's move used up, R:R under 1.7 | still open -0.08R | right so far |
| 13:30 | DRREDDY | BUY | BB_SQUEEZE_BREAKOUT | day's move used up, R:R under 1.7, stop too close | too new | – |
| 13:30 | FEDERALBNK | BUY | SMC_STRUCTURE_15M | against daily trend, R:R under 1.7 | too new | – |
| 13:30 | MANAPPURAM | SELL | INSIDE_BAR_15M | NIFTY rising, no shorts, R:R under 1.7, stop too close | still open +0.30R | missed so far |
| 13:30 | POWERGRID | SELL | VWAP_SD_REVERSION_15M | stop too close, stop inside daily noise | too new | – |
| 13:30 | TECHM | BUY | GMMA_TREND | stop too close, stop inside daily noise | too new | – |

## Appendix B: every F&O intraday setup (38)

Graded on the share price, not on the option price. BANKNIFTY and MIDCPNIFTY setups are not graded.

| Time | Stock | Side | Strategy | What blocked it | What the share did | Decision |
|---|---|---|---|---|---|---|
| 09:30 | HDFCBANK | SELL | SMC_STRUCTURE_15M | against daily trend, strategy not approved | hit stop -1.00R | right |
| 09:35 | DRREDDY | BUY | PDH_PDL_CPR | day's move used up, R:R under 1.7 | hit stop -1.00R | right |
| 09:45 | NIFTY | BUY | OI_WALL_REVERSAL | strategy not approved | hit stop -1.00R | right |
| 09:55 | MIDCPNIFTY | SELL | ORB_SUPERTREND | R:R under 1.7 | not graded | – |
| 10:05 | NIFTY | SELL | ORB_SUPERTREND | R:R under 1.7 | hit target +0.85R | missed |
| 10:20 | DRREDDY | BUY | VWAP_PULLBACK | 15-min trend/VWAP against, day's move used up, R:R under 1.7, strategy not approved | hit stop -1.00R | right |
| 10:20 | RELIANCE | BUY | PDH_PDL_CPR | against daily trend | hit stop -1.00R | right |
| 10:25 | NIFTY | BUY | ORB_SUPERTREND | 15-min trend/VWAP against, breakout failed, R:R under 1.7 | hit stop -1.00R | right |
| 10:25 | INOXWIND | BUY | VWAP_PULLBACK | day's move used up, R:R under 1.7, strategy not approved | hit target +1.81R | missed |
| 10:25 | LAURUSLABS | SELL | VWAP_PULLBACK | against daily trend, day's move used up, R:R under 1.7, strategy not approved | hit stop -1.00R | right |
| 10:30 | SBIN | BUY | ORB_SUPERTREND_15M | R:R under 1.7, strategy not approved | still open +0.33R | missed so far |
| 10:30 | BANKNIFTY | BUY | ORB_STRADDLE_OPT_FNO | R:R under 1.7, strategy not approved | not graded | – |
| 10:30 | SAIL | SELL | VWAP_PULLBACK | strategy not approved | hit target +1.61R | missed |
| 10:37 | SWIGGY | BUY | PDH_PDL_CPR | premium reward:risk 1.30 below 1.5 | hit stop -1.00R | right |
| 10:40 | MIDCPNIFTY | BUY | ORB_SUPERTREND | R:R under 1.7 | not graded | – |
| 11:00 | SBIN | BUY | PDH_PDL_CPR_15M | premium reward:risk 0.70 below 1.5 | hit stop -1.00R | right |
| 11:15 | MIDCPNIFTY | SELL | VWAP_SD_REVERSION_15M | quality under 70 | not graded | – |
| 11:15 | DRREDDY | BUY | INSIDE_BAR_15M | day's move used up, R:R under 1.7 | still open -0.35R | right so far |
| 11:18 | SONACOMS | BUY | GAMMA_WALL_BREAKOUT_FNO | day's move used up, R:R under 1.7, strategy not approved | hit stop -1.00R | right |
| 11:20 | INDHOTEL | BUY | OI_WALL_REVERSAL | strategy not approved | hit stop -1.00R | right |
| 11:25 | BOSCHLTD | SELL | VWAP_PULLBACK | against daily trend, R:R under 1.7, strategy not approved | hit target +0.40R | missed |
| 11:30 | MCX | BUY | SMC_STRUCTURE | wrong half of day range, R:R under 1.7, strategy not approved | still open -0.68R | right so far |
| 11:30 | LTF | BUY | ORB_SUPERTREND_15M | against daily trend, R:R under 1.7, strategy not approved | still open -0.45R | right so far |
| 11:35 | MCX | SELL | VWAP_PULLBACK | 15-min trend/VWAP against, strategy not approved | hit target +2.00R | missed |
| 11:40 | INFY | SELL | VWAP_PULLBACK | R:R under 1.7, strategy not approved | hit target +0.67R | missed |
| 11:57 | MOTHERSON | BUY | PDH_PDL_CPR_15M | too far from VWAP, already past target | hit target +1.80R | missed |
| 12:07 | NAUKRI | SELL | BB_SQUEEZE_BREAKOUT | premium reward:risk 1.09 below 1.5 | hit target +2.47R | missed |
| 12:15 | TCS | SELL | BB_SQUEEZE_BREAKOUT | 15-min trend/VWAP against, R:R under 1.7 | hit stop -1.00R | right |
| 12:15 | NIFTY | SELL | SUPERTREND_MOMENTUM | R:R under 1.7 | hit target +0.69R | missed |
| 12:15 | NAUKRI | SELL | SMC_STRUCTURE_15M | day's move used up, quality under 70, R:R under 1.7, strategy not approved | still open +0.57R | missed so far |
| 12:30 | DRREDDY | SELL | FAILED_BREAKOUT_TRAP | strategy not approved | hit stop -1.00R | right |
| 12:45 | INFY | BUY | SUPERTREND_MOMENTUM | wrong half of day range | still open -0.24R | right so far |
| 12:45 | BOSCHLTD | SELL | BB_SQUEEZE_BREAKOUT | against daily trend, day's move used up, R:R under 1.7 | still open -0.47R | right so far |
| 13:10 | BANKNIFTY | BUY | GAMMA_WALL_BREAKOUT_FNO | day's move used up, R:R under 1.7, strategy not approved | not graded | – |
| 13:15 | BANKNIFTY | BUY | INSIDE_BAR_15M | day's move used up, quality under 70, R:R under 1.7 | not graded | – |
| 13:20 | MCX | SELL | BB_SQUEEZE_BREAKOUT | day's move used up, R:R under 1.7 | still open +0.11R | missed so far |
| 13:30 | DRREDDY | BUY | BB_SQUEEZE_BREAKOUT | day's move used up, R:R under 1.7 | too new | – |
| 13:31 | BANKNIFTY | BUY | OI_WALL_REVERSAL | R:R under 1.7, strategy not approved | not graded | – |
