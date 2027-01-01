# Backtest of the intraday strategies, 2026

> Replaced on 1 January 2027 by the three-year test in `BACKTEST.md`. Kept for the record.

**Period:** 22 January – 31 December 2026, 232 trading days. **Stocks:** the 330 most traded of the Nifty 500. **Prices:** Upstox history.
**Result:** 76,697 signals, 2,622 trades that passed every rule. After charges they lost `0.14R` a trade on average (all signals `-0.27R`).

`1R` is the money risked on a trade. With ₹300 at risk, `-0.14R` is a loss of ₹42.

## In short

- **No strategy with many trades makes money by the rules alone.** The ranking says which is better, not that it wins.
- **The first places mean something, the later ones do not** (test below).
- What helps so far is Claude's check on top of the rules. It is not in this backtest.

## Ranking in the engine, 31 December 2026

| Place | Strategy | Ranking value | Backtest (trades) | Own trades | Backtest by thirds of the year |
|---|---|---|---|---|---|
| 1 | INSIDE_BAR_15M | `+0.02R` | `-0.01R` (279) | `+0.11R` (18) | `-0.03` / `-0.19` / `+0.20` |
| 2 | HOLY_GRAIL_15M | `+0.02R` | `+0.18R` (13) | `+0.13R` (13) | `+0.13` / `+0.92` / `-0.31` |
| 3 | NR7_INSIDE_DAY_15M | `+0.01R` | `+0.06R` (69) | none | `-0.01` / `+0.21` / `-0.11` |
| 4 | GAP_PULLBACK_15M | `-0.04R` | `-0.16R` (67) | `+0.11R` (11) | `-0.16` / `-0.32` / `+0.02` |
| 5 | SMC_STRUCTURE_15M | `-0.07R` | `-0.13R` (318) | `+0.09R` (12) | `-0.08` / `-0.19` / `-0.14` |
| 6 | ORB_SUPERTREND | `-0.08R` | `-0.15R` (919) | `+0.05R` (26) | `-0.09` / `-0.17` / `-0.21` |
| 7 | EMA_CROSS_9_21_15M | `-0.10R` | `-0.21R` (11) | `-0.04R` (6) | `-0.15` / `-0.59` / `-0.04` |
| 8 | ORB_SUPERTREND_15M | `-0.12R` | `-0.42R` (18) | `0.00R` (5) | `-0.08` / `-0.31` / `-1.08` |
| 9 | EMA_CROSS_9_21 | `-0.14R` | `-0.40R` (9) | `+0.63R` (3) | `+0.01` / `-1.11` / `-0.45` |
| 10 | BB_SQUEEZE_BREAKOUT | `-0.15R` | `-0.15R` (51) | none | `-0.18` / `+0.07` / `-0.30` |

Outside the list; they still trade when Claude confirms:

- Next in order: VWAP_PULLBACK (`-0.15R`, 177), SMC_STRUCTURE (`-0.26R`, 183), PDH_PDL_CPR_15M (`-0.12R`, 39), VWAP_SD_REVERSION_15M (`-0.37R`, 19).
- Last 10 own trades lost more than `0.25R` each: GMMA_TREND, SUPERTREND_MOMENTUM.
- Under 10 trades, too few to rank: GAP_AND_GO, AFTERNOON_BOX_15M, RS_VWAP_PULLBACK_15M, PDH_PDL_CPR, FAILED_BREAKOUT_TRAP, BB_RSI_REVERSION.

## Does the ranking hold up?

Ranked on the earlier months only, then traded in the months after. Tests 2 and 3 overlap.

| Test | Places 1 – 5 | Below 5 | Places 1 – 10 | Below 10 |
|---|---|---|---|---|
| 1 | `-0.11R` | `-0.18R` | `-0.16R` | `-0.19R` |
| 2 | `+0.07R` | `-0.18R` | `-0.16R` | `-0.10R` |
| 3 | `+0.04R` | `-0.20R` | `-0.17R` | `-0.14R` |

**Who goes first?** 254 times several setups passed within 15 minutes. Taking the best place made `-0.05R`, taking the highest quality `-0.10R`. The difference, `0.06R`, is as large as its error, so not proven. Quality alone did not tell winners from losers: 75 – 80 made `-0.10R` (536), above 95 `-0.15R` (1,114).

## How it was done

- Each strategy is tested alone as the one that finds the trade; the others vote. All rules of the live engine apply, with the settings of 30 December.
- Entry at the next candle's opening price. Exit at the target, the stop, a stop that follows 0.4R behind once the trade is 1R up, or 15:05. Charges 0.14% of the trade value.
- A strategy with few trades is pulled toward how all its signals did, so 2 lucky trades do not lead. The system's own trades then count one by one, the backtest as 50 trades.

## Limits

- Claude, waiting orders, the shared money and the daily limits are not in it, so it does not forecast profit.
- The stocks are those most traded in 2026, known only afterwards.
- Own trades of December may also be in the backtest.

## Run it again

```bash
npm run backtest -- fetch       # new prices; the first time about 330 stocks
npm run backtest -- run 6       # only missing days, 6 workers
npm run backtest -- status      # progress
npm run backtest -- rank save   # ranking, and write it into the engine
```

Prices and results are in `data/backtest/` (not in git). `config.json` there is the server's `.auto`, `own-ranking.json` its `.paperRanking`: fetch both again before a new ranking.
