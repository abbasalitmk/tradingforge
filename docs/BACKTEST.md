# Backtest of the intraday rules, 2024 – 2026

**Period:** 1 January 2024 – 31 December 2026, 740 trading days. **Stocks:** the 300 most traded of each month, chosen only from the 20 sessions before it. **Prices:** Upstox, 5 minutes. **No AI was used.** Replaces the one-year test in `BACKTEST-2026.md`.

`1R` is the money risked on a trade. With ₹700 at risk, `-0.14R` is a loss of ₹98.

## In short

- **The rules alone still lose money after costs.** The new rules cut the loss by 37%; they do not turn it into a profit.
- **Costs are the main reason.** Before charges and slippage the trades end at about zero (`+0.02R`); costs take about `0.16R` a trade.
- **Two new rules passed a test on a year that was not used to find them:** no entry after the move has happened, and no buy while most stocks fall.
- **Two more were added on the owner's word and are not proven:** a 10-minute wait, and a check of waiting orders at every candle.
- Claude's choice comes on top of this and is not measured here.

## Result

Strategies that are switched off are left out.

| Every setup on its own | Trades | Per trade | 95% range | Won |
|---|---|---|---|---|
| Rules until 1 January 2027 | 7,407 | `-0.19R` | `-0.21` to `-0.17` | 47% |
| **Rules now** | **4,610** | **`-0.14R`** | `-0.16` to `-0.10` | 49% |

Rules now, by year: 2024 `-0.15R` (1,564), 2025 `-0.11R` (1,566), 2026 `-0.16R` (1,480). With costs doubled: `-0.35R`.

With the real money rules (₹49,397 × 3, four parts, 1.5% risk, 3% daily limit, places, one position per stock), always starting from the same capital:

| | Trades | Result in 3 years | Worst day | Days won |
|---|---|---|---|---|
| Rules until 1 January 2027 | 4,253 | -₹2,82,777 | `-7.3%` | 33% |
| **Rules now** | **3,260** | **-₹1,78,113** | **`-6.1%`** | 37% |

## The new rules and their test

The rules were found on 2025 and 2026. How they would be judged was written down before 2024 was looked at: the refused trades had to be worse in 2024, and the 95% range of the difference over all years had to be below zero.

| Rule | 2024, refused / others | All years, refused / others | 95% range of the difference | Verdict |
|---|---|---|---|---|
| **No entry after the move** (ran 3 ATR that way in 30 minutes, or the day already covered a usual day's range) | `-0.30R` (384) / `-0.18R` | `-0.32R` (932) / `-0.17R` | `-0.21` to `-0.07` | **Passed**, worse in all 6 half-years |
| **No buy while under 50% of the stocks are above their VWAP** | `-0.25R` (1,077) / `-0.16R` | `-0.28R` (2,298) / `-0.15R` | `-0.18` to `-0.05` | **Passed**, worse in all 6 half-years |
| Orders wait 10 minutes, not 15 | no difference (50) | `-0.33R` (133) / `-0.19R` | `-0.33` to `+0.01` | Not proven |
| Waiting orders are checked at every candle; cancelled when the setup is gone | `-0.24R` (127); kept ones `-0.37R` (32) | `-0.26R` (349); average trade `-0.19R` | – | Not proven; 2024 said the opposite |

The first two are for trend entries in cash intraday. Reversal strategies and F&O are not affected.

**On the system's own trades, 20 November – 31 December 2026:**

| | Trades the new rules would refuse | Trades they would keep |
|---|---|---|
| PAPER | `-0.33R` (217) | `-0.08R` (149) |
| LIVE | `-0.45R` (8) | `+0.10R` (13) |

These trades are part of the period in which the rules were found, so this is a check, not a proof.

## Tested and not used

| Idea | Result |
|---|---|
| Wait for a candle in our direction before filling | `-0.25R`, worse than the resting order (`-0.21R`) |
| Enter at once instead of waiting for the price to come back | `-0.21R`, the same |
| Other exits: no moving stop, other moving stops, other targets, wider stops | all about `-0.19%` of the trade value, no gain |
| Choosing by a higher quality score | quality 100 `-0.23R` (2,005), quality 70 – 73 `-0.04R` (336) |

## Ranking in the engine

Order: the system's own trades blended with this backtest, which counts for 50 trades. A place needs 10 trades and no collapse in the last 10. Own trades until 31 December 2026.

| Place | Strategy | Backtest (trades) | Own trades |
|---|---|---|---|
| 1 | PDH_PDL_CPR | `+0.30R` (12) | `+0.58R` (4) |
| 2 | INSIDE_BAR_15M | `-0.13R` (519) | `+0.11R` (18) |
| 3 | SMC_STRUCTURE_15M | `-0.13R` (816) | `+0.11R` (14) |
| 4 | ORB_SUPERTREND | `-0.13R` (1,342) | `-0.03R` (30) |
| 5 | BB_SQUEEZE_BREAKOUT | `-0.02R` (131) | `-1.21R` (2) |
| 6 | SMC_STRUCTURE | `-0.16R` (572) | `+0.13R` (9) |
| 7 | HOLY_GRAIL_15M | `-0.26R` (32) | `+0.12R` (14) |
| 8 | FAILED_BREAKOUT_TRAP | `+0.43R` (5) | `-0.43R` (6) |
| 9 | GAP_PULLBACK_15M | `-0.24R` (145) | `+0.11R` (11) |
| 10 | EMA_CROSS_9_21 | `-0.36R` (23) | `+0.63R` (3) |

**The place says little.** Placed on earlier months and judged on the month after, places 1 – 5 made `-0.14R`, 6 – 10 `-0.14R`, the rest `-0.13R`. It decides who gets the money first, not who wins. Places 1, 8 and 10 rest on very few trades.

The strategies that are switched off lose: VWAP_PULLBACK `-0.14R` (722), VWAP_SD_REVERSION_15M `-0.24R` (155) and, since this test, GMMA_TREND `-0.16R` (202), all three ranges below zero. GMMA_TREND is still in the results above.

## How it was done

- **Same code as the live engine.** The replay runs the engine's own analysis and rules candle by candle and sees only closed candles. Checked on three days: the engine with the new rules gave exactly the setups of the backtest (34 of 34), and its check of waiting orders decided the same in all 34 cases.
- **Orders fill as in the market.** A breakout order rests at the engine's price and fills only when the price trades through it; otherwise it expires. When a candle touches both stop and target, the stop counts.
- **Costs:** the real Indian charges on one equal share, and slippage of 0.03% on market orders and 0.05% on stops.
- **Prices checked:** 17,181 stock-days against the daily candles, none differs by more than 1%.

## Limits

- Stocks that have left the exchange since are missing, which makes the result look a little better than it was.
- Claude is not in it, so it does not forecast LIVE.
- Slippage is an assumption; 5-minute candles do not show the order of prices inside a candle.
- The settings are those of 1 January 2027 for all three years.

## Run it again (about once a month)

```bash
npm run backtest -- fetch       # only missing prices
npm run backtest -- run         # only missing days
npm run backtest -- status      # progress
npm run backtest -- report      # the results above
npm run backtest -- rank        # the ranking; `rank save` writes it into the engine
```

Everything is in `data/backtest/pro/` (not in git). `config.json` there is the server's `.auto` with `lateEntryFilter` and `buyBreadthFilter` off, because the report applies them itself; `own-ranking.json` is the server's `.paperRanking`. Fetch both again before a new ranking.
