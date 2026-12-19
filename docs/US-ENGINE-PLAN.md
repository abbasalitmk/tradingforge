# US Stocks Engine + Engine Power Switch — Plan

> Written 2026-12-19. Status: **Phase 1 implemented 2026-12-19, not yet deployed** (see §10).
> Verified: replaying the 18 Dec 2026 US session (20 stocks, real Yahoo bars) through the US
> pipeline produced 21 setups from 10 strategies, 12 PAPER-tradeable, 0 LIVE (no ranking yet, as designed).
> Source of truth for the Upstox US API: <https://upstox.com/developer/api-documentation/us-stocks/>

---

## 1. What we are building

1. **A third, separate engine — `us`** — that auto-trades US stocks through Upstox, in
   **PAPER** and **LIVE**, the same way the Equity engine does: strategies find setups,
   PAPER takes them all to rank the strategies, LIVE takes only the best-ranked ones.
2. **A power switch for every engine** (`equity`, `fno`, `us`) plus an **"all engines off"**
   button. An engine that is OFF does no work: no analysis, no candle downloads, no option
   chains, no feed subscriptions, no AI calls, no timers (US). It only keeps watching a
   position that is still open until that position closes (state `DRAINING`).

---

## 2. What the Upstox US API can and cannot do (decides the design)

| Area | Upstox US API | What it means for us |
|---|---|---|
| Orders | `POST /v2/us/order/place` — `MARKET` / `LIMIT`, `DAY` only | Entries use a **marketable LIMIT** (LTP + small cap) so we never pay a wild price. |
| Stop-loss / bracket / GTT | **Not available** | The engine must watch price and send the exit itself (**software stop**). |
| Modify order | **Not available** | Cancel + place again. |
| Order status | `GET /order/details`, `GET /order/retrieve-all?tag=` — no push stream | Poll pending orders every 2 s. Tag every order with the position id. |
| Positions | `GET /portfolio/holdings` | Reconcile LIVE positions every 30 s. |
| Funds | `GET /funds` — `cash`, `unsettled_cash`, `available_to_trade` (USD) | Capital for LIVE sizing; settled-cash budget (see §5.4). |
| Charges | `POST /order/estimate` | Record real charges on LIVE trades. |
| Market hours | `GET /market/timings/:date`, `/market/holidays`, `/market/status` | Trust Upstox for holidays/half-days; fall back to 09:30–16:00 New York. |
| **Prices / candles / LTP / WebSocket** | **Not available ("coming soon")** | **We need another price source** (§3). |
| Leverage / shorting | No leverage. Short selling not documented. | **Long-only, cash-only.** |
| Fractional shares | Yes, for `fractionable` stocks (qty up to 9 decimals) | Small accounts can still risk-size properly. |
| Limits | Order value $1 – $40,000; 3 req/s place/cancel, 10 req/s others | Enforced in sizing and in a separate rate limiter. |
| Activation | Same OAuth token, but US investing must be activated in the Upstox app (else `403 UDAPI1316`) | LIVE arm runs a preflight `GET /funds`. PAPER needs nothing from Upstox. |
| Errors to handle | `UDAPI1319` (order outcome unknown → check order book by tag, never blind retry), `423` maintenance (retry later), `UDAPI1321` (no LTP → send a price) | Built into the US broker. |

Instrument keys look like `US_EQ|AAPL`. Master list: `https://assets.upstox.com/market-quote/instruments/exchange/US.json.gz`
(fields `trading_symbol`, `fractionable`, `tradable`, `status`, `is_etf`, `tick_size`).

---

## 3. Price data source

Upstox gives no US prices, so the engine reads them elsewhere, behind one interface
(`UsMarketData`: `bars5m(symbols)`, `daily(symbols)`, `quotes(symbols)`):

| Provider | Key needed | Pros | Cons | Default |
|---|---|---|---|---|
| **Yahoo Finance chart API** | No | Free, full consolidated volume, 5-min + daily bars, tested working 2026-12-19 | Unofficial, one symbol per call, may throttle | **Yes** |
| **Alpaca Market Data (IEX feed)** | Free account key (`ALPACA_KEY_ID`, `ALPACA_SECRET_KEY`) | Official API, many symbols per call, 200 req/min | IEX volume is only ~2–3 % of the market | Used when keys are set and `TF_US_DATA=alpaca` |

Budget: universe of ~40 symbols, 5-min bars refreshed once per minute in batches →
~40 Yahoo calls/min during the US session only, zero when the engine is OFF or the market is closed.
Prices for **open positions** are refreshed every 5 s (one call per held symbol).

---

## 4. Time: New York session mapped onto the existing strategies

US session = **09:30–16:00 New York time** = **20:00–02:30 IST** (winter, EST) or
**19:00–01:30 IST** (summer, EDT). Daylight saving is handled with `Intl` (`America/New_York`), never a fixed offset.

All 36 strategies and the ensemble (`analyzeHybrid`) are written for the NSE session in IST
(open 09:15, entry cut-off 14:45, etc.). Rather than fork them, the US engine feeds them a
**session-aligned timeline**: every US bar time is shifted so that **09:30 NY = 09:15 virtual IST**
on the same calendar date (`virtual minute = NY minute − 15`). The strategies then see an
ordinary session: opening range, "today", gap, VWAP and the 14:45 cut-off (= 15:00 NY) all line up.
This is pure arithmetic on timestamps (`apps/engine/src/us/session.ts`) and is unit-tested
across the DST switch.

US engine time rules (New York time, all editable):

| Rule | Default |
|---|---|
| Entries allowed | 09:45–11:30 and 13:30–15:00 NY (skip open noise and midday chop) |
| Cancel unfilled entries | after 60 s |
| Square-off (intraday flatten) | 15:45 NY |
| No new entries | 15 min before an early close (from Upstox timings) |

---

## 5. Engine design

### 5.1 Where it lives — isolated on purpose

The Equity/F&O `EngineUnit`, `Trader`, `PositionStore` and restart recovery are built around
rupees, IST and Upstox GTT brackets, and they move real money today. Threading a third engine
id through them would touch hundreds of live lines. So the US engine is a **self-contained module**
that shares only pure code:

```
apps/engine/src/us/
  session.ts   NY clock, DST, entry windows, virtual-IST mapping, Upstox timings cache
  data.ts      UsMarketData: YahooUsData, AlpacaUsData
  universe.ts  default liquid symbols + Upstox US instrument master (tradable, fractionable)
  broker.ts    UsPaperBroker (simulated fills) + UsLiveBroker (Upstox /v2/us)
  engine.ts    UsEngine: config, power, arm, analyse → filter → rank → size → enter, manage exits
  store.ts     Postgres: us_positions, us_trades, settings, audit
  routes.ts    HTTP routes /engines/us/*
packages/upstox/src/us.ts   UpstoxUsClient (typed /v2/us endpoints + own 3 req/s order limiter)
packages/db/migrations/0017_us_engine.sql
```

Shared (unchanged): `analyzeHybrid` + strategy catalog, indicators, `TokenStore`/`UpstoxHttp`
(same access token), `audit()` hash chain, `engine_state` settings table.

Money: USD, rounded to 4 decimals in the engine and stored as `NUMERIC(14,4)`. Strategies
still emit their levels through the shared `Paise` integer helpers, which for US bars simply
means cents. Quantity may be fractional (rounded down to 0.001 share) for fractionable stocks.

### 5.2 Modes

* **PAPER** (default): simulated fills at live price ± slippage, takes every eligible setup
  from every strategy (aggressive, tags the filters it would have failed — `MARKET`, `LOW_RR`,
  `STOP_FLOOR`, `LATE_ENTRY`), so strategy ranking learns.
* **LIVE**: requires `confirmation: "LIVE"`, a successful `GET /v2/us/funds` preflight, and
  expires at the end of the US session (re-arm each day, like equity). Only strategies in the
  **top `liveTopStrategies` (10)** by US PAPER expectancy with at least `liveMinTrades` (3) trades
  and expectancy > 0 may open LIVE trades. A **shadow PAPER** pass keeps running while LIVE.

### 5.3 Entry pipeline (each cycle, every 30 s during the session)

1. Refresh 5-min bars (once a minute) and daily bars (once a day) for the universe + `SPY`.
2. `analyzeHybrid` per symbol on the virtual timeline → best INTRADAY setup.
3. Filters: long-only, R:R ≥ `minRewardRisk` (LIVE 1.7), stop ≥ `minStopPct` (LIVE 0.40 %),
   price ≥ $5, entry window, **market filter** (LIVE longs only when SPY's 15-min trend is up
   and SPY is above today's open), not already held, re-entry cooldown, daily entry cap.
4. Rank by quality × strategy rank; take the best one per cycle per broker.
5. Size (§5.4) → place order → wait for fill (≤ 60 s, else cancel).

### 5.4 Sizing and cash rules

* `RISK_BASED` (default): risk = `riskPct` (0.5 %) of capital ÷ (entry − stop).
  Also `FIXED_BUDGET` (USD per trade).
* Caps: `maxPositionUsd`, the $40,000 Upstox order cap, `maxOpenPositions`, `maxDeployedUsd`.
* **Settled-cash budget (LIVE):** a US cash account must not buy with money from a sale that has
  not settled and sell again the same day (a "good-faith violation"). Each LIVE day starts with a
  budget = `funds.cash` (settled) and every entry spends it; exits do not refill it. This also
  means the account cannot day-trade more than its settled cash once per day — which is the
  safe reading of the rules.
* Daily loss limit `dailyLossLimitPct` (2 %) stops new LIVE entries for the day.

### 5.5 Exits (software-managed — there is no broker stop)

Checked every 2 s against the latest price (positions are re-priced every 5 s):

* stop hit → SELL market; target hit → SELL market; optional R-trail (`trailStartR` 1.0, `trailGapR` 0.6);
* time stop (`timeStopMin`, default 90) when the trade has made < 0.3R;
* square-off at 15:45 NY; kill switch; engine power OFF with `flatten: true`.

Risk this creates, and the guards: if the VPS or the data source dies, **no broker-side stop
protects a LIVE position**. Guards: (1) price feed stale > 60 s on a LIVE position → exit at market;
(2) on restart every open LIVE position is reloaded from `us_positions` and checked against
holdings; (3) LIVE sizes are small by default (`maxPositionUsd` $500); (4) any holding we do not
track halts LIVE entries (`ORPHAN`) until resolved.

### 5.6 Persistence

* `us_positions` — every state change (`ENTRY_SENT → OPEN → EXIT_SENT → CLOSED / REJECTED / CANCELLED / ORPHANED`), snapshot JSON, so restarts recover.
* `us_trades` — closed trades with strategy, R-multiple, charges, MAE/MFE, filter tags. Strategy ranking reads PAPER rows from here.
* `engine_state['settings:us']` — config, sizing, limits, power.
* `audit_log` — ARM / DISARM / ORDER_REQUEST / ORDER_FILL / POSITION_CLOSED / KILL_SWITCH with `engine = 'us'`, ledger `us_paper` / `us_live`. Append-only as always.

### 5.7 API routes

| Method | Path | Purpose |
|---|---|---|
| GET | `/engines/us/state` | Mode, power, session, positions, P&L, setups, log, ranking, data health |
| GET | `/engines/us/trades` | Last 100 closed US trades from `us_trades` |
| POST | `/engines/us/positions/resolve` | `{ positionId, as: "OPEN" \| "CLOSED" }` for an ORPHANED position after checking the Upstox app |
| POST | `/engines/us/halt/reset` | Clear the US halt |
| GET | `/engines/power` | `{ equity, fno, us }` power status |
| GET / POST | `/engines/us/config` | Full US config (sizing, limits, windows, filters, universe) |
| POST | `/engines/us/autotrade` | Start / pause auto-trading |
| POST | `/engines/us/mode/arm` · `/mode/disarm` | LIVE arm (with `confirmation:"LIVE"`) / back to PAPER |
| POST | `/engines/us/positions/exit` | Exit one position |
| POST | `/engines/us/kill` | Flatten all US positions and halt |
| POST | `/engines/:engine/power` | `{ power: "ON" \| "OFF", flatten?: boolean }` for `equity`, `fno`, `us` |
| POST | `/engines/power` | Same body, applies to **all** engines |

`/state` and `/health` gain `engines.us` and `power` per engine. The global `POST /kill` with
`scope: "ALL"` (or any LIVE US exposure) also fires the US kill.

---

## 6. Engine power switch (all engines)

`power: ON | OFF` per engine, persisted in `engine_state`, default ON for equity/fno (no
behaviour change on deploy) and **OFF for `us`** until you turn it on (`TF_US_ENABLED=true` overrides).

Turning an engine OFF:
1. stops auto-trading and disarms LIVE (open LIVE positions stay managed);
2. with open positions → state **DRAINING**: only exit management + prices for held symbols run;
   becomes OFF when flat. `flatten: true` exits them at market immediately;
3. skips the work below.

| Work | Equity OFF | F&O OFF | US OFF |
|---|---|---|---|
| Analysis cycle (strategies, AI, Claude) | skipped | skipped | no timers at all |
| Auto-universe scan / candle warmup | skipped | F&O auto-universe skipped | no data calls |
| Option-chain refresh | — | skipped | — |
| Feed subscriptions | watchlist unsubscribed | F&O keys unsubscribed | — |
| WebSocket + quote polling | closed when **both** Indian engines are OFF and nothing is open | same | — |
| Upstox US API calls | — | — | none |

---

## 7. Web UI

* New top tab **US Stocks** — power toggle, PAPER/LIVE arm, Start/Pause, session clock (NY + IST),
  positions with exit buttons, live setups, recent decisions, strategy ranking, settings form.
* Each engine tab header gets a **Power** toggle; the top bar gets **All engines OFF/ON**.
* Proxy whitelist extended with the new routes.

---

## 8. Configuration (env, all optional)

```
TF_US_ENABLED=false          # power at first boot; afterwards the dashboard setting (persisted) wins
TF_US_DATA=yahoo             # yahoo | alpaca
ALPACA_KEY_ID= / ALPACA_SECRET_KEY=
```
The symbol list, limits and windows are edited from the US Stocks tab (`POST /engines/us/config`).

---

## 9. Testing

* `apps/engine/src/us/session.test.ts` — NY time across DST, virtual mapping, entry windows, early close, Upstox holiday override.
* `apps/engine/src/us/engine.test.ts` — filters (LIVE refuses / PAPER tags), sizing (risk, fractional, settled-cash room), ranking, PAPER stop / trail / square-off, power OFF makes no data calls, DRAINING → OFF, live broker (marketable LIMIT, cancel on time-out, `UDAPI1319` found by tag, unknown outcome), LIVE arm preflight, restart recovery of a filled LIVE entry, Yahoo parsing.
* `two-engine.test.ts` — Equity/F&O power persists and old settings default to ON.
* Mandatory checks: `npx tsc --noEmit && npx tsc --noEmit -p apps/web/tsconfig.json && npx vitest run`.

---

## 10. Rollout

**Phase 1 (this change)** — everything above, US engine defaults to power OFF.
1. Deploy in a safe window (before 09:15 IST or 15:35–19:00 IST; **with US LIVE positions open, also avoid 19:00–02:35 IST**).
2. Turn US power ON → PAPER for at least 2 weeks of US sessions to build the strategy ranking.
3. Activate US investing in the Upstox app, fund the US wallet, then arm LIVE with small `maxPositionUsd`.

**Phase 2 (later, data-driven)** — AI / Claude review for US entries, Alpaca WebSocket for
second-level prices, short selling if Upstox documents it, US-specific strategy tuning from `us_trades`.

### Open questions for the owner
* Is US investing activated on the Upstox account (needed only for LIVE)?
* Keep Yahoo (no key) or create a free Alpaca key for an official data feed?
