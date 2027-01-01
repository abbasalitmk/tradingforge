import { z } from 'zod';
import { FixedClock, istDateKey, istMinutes, paiseToRupees, SESSION, type Candle, type Clock, type EntrySession, type Mode, type Side } from '@tradeforger/core';
import { atr, latest, vwap } from '@tradeforger/indicators';
import { BACKTEST, type BacktestResult } from './backtest-ranking.ts';
import {
  completeBars15, dailyTrendSide, dayChangePct, evaluateHybridVotes, intradayChangePct, getStrategy, guardSignalStop, marketAllows, marketDirection,
  remainingMoveAtr, repriceToMarket, selectHybridBest, setupQuality, structureTarget, trendBias15,
  type HybridSetup, type StrategyVote, type Params, type TrendBias, type OptionWalls,
} from '@tradeforger/strategy';

/** Defaults for the strong-stock market exemption (see `marketFlatRsPct`), set from the 12-month study. */
const MARKET_FLAT_RS_DEFAULT = 0;
const MARKET_AGAINST_RS_DEFAULT = 0;

/**
 * Hard physical noise/fee floor for cash equity intraday stops (% of entry), enforced in BOTH
 * PAPER and LIVE. Stops under 0.75% lost −39.71R (−₹1,43,626 across 102 trades, PF 0.47) as
 * charges + slippage added ~0.28R drag per stop-out, and 5m micro-stop votes hijacked symbol
 * slots away from valid 15m setups in aggressive PAPER.
 */
export const MIN_VIABLE_STOP_PCT = 0.75;

export const AutoConfigSchema = z.object({
  /** Master switch for autonomous entries. Analysis runs either way. */
  enabled: z.boolean(),
  /** Whether the engine acts on the top ranked stock from universe scanning or a single user-chosen stock */
  targetMode: z.enum(['ALL_SCANNED', 'SINGLE_STOCK']).default('ALL_SCANNED'),
  /** When targetMode is SINGLE_STOCK, entries are restricted to this symbol */
  targetSymbol: z.string().default('RELIANCE'),
  /** Price filter: minimum stock entry price in Rupees (0 = no min) */
  minPrice: z.number().min(0).default(0),
  /** Price filter: maximum stock entry price in Rupees (500000 = no max) */
  maxPrice: z.number().min(0).default(500000),
  segments: z.object({
    intraday: z.boolean(),
    swing: z.boolean(),
    fno: z.boolean(),
  }),
  /** Hybrid setup quality (0-100) required before acting. */
  minQuality: z.number().min(40).max(100),
  minRewardRisk: z.number().min(1).max(10).default(1.7),
  /**
   * Reward:risk once round-trip charges are counted (reward minus costs over
   * risk plus costs). Charges are ~0.15% of turnover whatever the size, so on a
   * tight intraday stop they cost a quarter of R or more.
   */
  minNetRewardRisk: z.number().min(0.5).max(10).default(1.15),
  /**
   * A setup must hold the same side and lead strategy this long before entry.
   * Analysis reads the still-forming bar every 2 s; without this, a signal that
   * flickers into existence for one tick would be traded.
   */
  confirmSeconds: z.number().int().min(2).max(300),
  /** Strategy ids allowed to trigger entries. Empty = every catalog strategy. */
  strategies: z.array(z.string()).max(50),
  /**
   * Strategy ids that never lead an entry, PAPER and LIVE, not even on Claude's CONFIRM. They still vote.
   * `VWAP_PULLBACK` and `VWAP_SD_REVERSION_15M` since 31 Dec 2026 (owner: off if the evidence shows they lose). Both lose
   * in the three-year backtest (`-0.14R`, 722 trades, and `-0.24R`, 155; both 95% ranges below zero) and on their own trades.
   * `GMMA_TREND` since 1 Jan 2027, on the owner's word: backtest `-0.16R` (202), own trades `-0.38R` (29).
   */
  offStrategies: z.array(z.string()).max(50).default(['VWAP_PULLBACK', 'VWAP_SD_REVERSION_15M', 'GMMA_TREND']),
  maxEntriesPerDay: z.number().int().min(0).max(50),
  /** Entries allowed in each entry session (09:30–11:30, 13:30–14:45), inside the daily cap. */
  maxEntriesMorning: z.number().int().min(0).max(50).default(5),
  maxEntriesAfternoon: z.number().int().min(0).max(50).default(3),
  /** Open positions allowed in one NSE industry — several are one correlated bet. */
  maxPerSector: z.number().int().min(1).max(50).default(2),
  /** Minutes before a symbol may be entered again after a position in it closes (one 5-min bar). */
  reentryCooldownMin: z.number().int().min(0).max(120).default(5),
  /** Longer cooldown (minutes) before re-entering a symbol that just stopped out / closed at a loss. */
  lossReentryCooldownMin: z.number().int().min(0).max(240).default(30),
  /**
   * Intraday setups are read off CLOSED 5-minute bars only. With this off they
   * include the still-forming bar, and a signal can appear and vanish within it.
   */
  closedBarEntries: z.boolean().default(true),
  /** Intraday entries only in the direction of the 15-minute trend (VWAP, EMA20/50, ADX). */
  htfBias: z.boolean().default(true),
  /**
   * Strict: VWAP side, EMA20/50 and ADX must all agree. Otherwise (default)
   * price must be on the trade's side of 15-min VWAP and the 15-min trend
   * must not be fully against it — an early trend whose EMAs have not crossed
   * yet still trades.
   */
  htfBiasStrict: z.boolean().default(false),
  /**
   * Exhaustion guard: a trend entry no further than this many ATRs from
   * session VWAP. Beyond it the move has already happened and the entry is
   * the last one in (PFOCUS, 23 Nov: shorted 7.7 ATR under VWAP, stopped
   * out). Counter-trend strategies are exempt — the stretch is their setup.
   * 0 turns it off.
   */
  maxVwapStretchAtr: z.number().min(0).max(20).default(5),
  /**
   * An intraday setup is entered only while fresh: within this many minutes
   * of first signalling. One that waited out a full position cap or the
   * midday block is stale by the time a slot opens, and is skipped for a new
   * signal rather than taken the second the slot frees. 0 turns it off.
   */
  maxSetupAgeMin: z.number().int().min(0).max(120).default(20),
  /**
   * Smallest LIVE intraday stop distance, % of entry. 511-trade study (Nov 23 –
   * Dec 14): stops < 0.75% lost −0.39R (hard-blocked in PAPER and LIVE via
   * MIN_VIABLE_STOP_PCT), 0.75–0.85% lost −0.33R, while ≥ 0.85% is profitable
   * (+0.093R to +0.136R over Dec 7–14) and keeps small-account Upstox charges
   * well below 26% of 1R risk.
   */
  minStopPct: z.number().min(0).max(5).default(0.85),
  /**
   * Move a stop that sits on a stop cluster (previous-day high/low, opening
   * range, equal highs/lows, a round number) just beyond the sweep zone, if
   * that is a small move. Backtested: a small, consistent improvement.
   */
  stopClusterGuard: z.boolean().default(true),
  /**
   * Trend entries only with the market: buy when the NIFTY's 15-min EMAs
   * point up and it trades above today's open, short on the mirror.
   * Counter-trend strategies exempt. Off from 6 Dec 2026 (owner's choice);
   * back on for equity LIVE 15 Dec 2026 (owner approved on the data): EQ PAPER
   * trades against or without the NIFTY direction lost −0.37R a trade (152)
   * on every leave-one-day-out split vs −0.08R (243), and the ones whose stock
   * led the NIFTY did no better. Aggressive PAPER still takes them, tagged.
   */
  marketFilter: z.boolean().default(false),
  /**
   * With the market filter, also require the NIFTY above today's open for
   * longs (below, for shorts). On: over 20 months (Mar 2025 – Nov 2026) it
   * was better in 3 of 4 periods (−0.196R vs −0.226R a trade, half the rupee
   * loss) although it blocks more entries as "no clear direction". A 3-month
   * test (Aug–Nov 2026) had pointed the other way.
   */
  marketAboveOpen: z.boolean().default(true),
  /**
   * The chart whose EMA20/50 give the NIFTY's direction. 5M since 23 Dec 2026:
   * replaying 58 sessions (270 stocks, today's rules), entries led by the LIVE
   * top list made +0.26R (82) with it and +0.11R (76) with 15M; the trades it
   * adds made +0.47R (19), the ones it drops -0.31R (13). All of the gain came
   * in the second 29 sessions; the first 29 were level.
   */
  marketTrend: z.enum(['5M', '15M']).default('5M'),
  /**
   * Strong stocks on a directionless market: when the NIFTY has no clear
   * direction, a trend entry in a stock at least this % ahead of it today
   * (behind it, for a short) still passes the market filter — it is moving on
   * its own. 0 = off. `marketAgainstRsPct` does the same against a market
   * clearly the other way.
   */
  marketFlatRsPct: z.number().min(0).max(10).default(MARKET_FLAT_RS_DEFAULT),
  marketAgainstRsPct: z.number().min(0).max(10).default(MARKET_AGAINST_RS_DEFAULT),
  /** Trend entries only in stocks beating the NIFTY today (buys) or lagging it (shorts). */
  relativeStrength: z.boolean().default(false),
  /** Minimum intraday outperformance vs NIFTY (percentage points) required when `relativeStrength` is on (0 = strictly > 0%). */
  minRelStrengthPct: z.number().min(0).max(5).default(0.5),
  /**
   * Stock-specific daily trend alignment (zero lookahead: prior daily close vs EMA20 vs EMA50).
   * Blocks LIVE intraday trend entries directly fighting an established daily trend (e.g. longs
   * in a daily downtrend close < EMA20 < EMA50); independent of NIFTY so strong stocks still trade
   * on weak index days. Tagged DAILY_TREND in aggressive PAPER so PAPER stays full-speed.
   */
  dailyTrendFilter: z.boolean().default(true),
  /**
   * Intraday trend targets at this multiple of the risk; 0 keeps each
   * strategy's own. 12 months, 19 NSE stocks, with the daily-range cap below:
   * 3R −0.131R a trade, 2.5R −0.141R, 2R −0.145R — lower targets cut the
   * winners more than they add wins. The cap, not a lower multiple, is what
   * keeps a target realistic for the day.
   */
  targetR: z.number().min(0).max(6).default(1.9),
  /**
   * Cap intraday targets at this multiple of prior-day 14d Daily ATR from
   * today's open (0 turns off). Scaled down cleanly by remaining session time
   * in the afternoon so targets stay realistic inside one day's move.
   * 1.25 over 0.75: on 12 months of 5-min bars (Dec 2025 – Nov 2026, 30 NSE
   * stocks, every intraday strategy, production filters) 1.25 averaged
   * −0.080R a trade over 1,263 trades and 0.75 −0.135R over 464, worse in both
   * halves of the year. A tighter cap raises the target hit rate but leaves
   * the trades that pass the 1.5 R:R floor with stops too tight for the day.
   */
  maxTargetDailyAtr: z.number().min(0).max(5).default(1.25),
  /**
   * Room the day still has: between the entry and that cap there must be at
   * least this many daily ATRs, or the day's normal move is already spent.
   * Over two separate years, entries with under 0.5 left lost about 0.4R a
   * trade in both. 0 turns it off.
   */
  minRoomDailyAtr: z.number().min(0).max(2).default(0.3),
  /**
   * Reject intraday setups whose live LTP has already chased > N ATRs past
   * bar-close signal entry (or > 1.5N ATRs past breakout trigger). 0 = off.
   */
  maxEntryChaseAtr: z.number().min(0).max(5).default(0.5),
  /**
   * Cost-buffered breakeven & staged ATR trail once in profit (+1.2R -> +0.35R,
   * +1.6R -> trail by 1.25 ATR). Off: over 12 months it did worse than the
   * fixed target (−0.150R vs −0.141R a trade), live it ratchets on ticks where
   * the test used closes, and its stop lives only in engine memory — a restart
   * drops it while the exchange stop stays at −1R.
   */
  stagedTrail: z.boolean().default(false),
  /**
   * Reject entries where round-trip costs at the stop exceed this % of 1R risk
   * (e.g. ₹13 cost on ₹43 risk = 30% > 20%). 0 turns off.
   */
  maxCostPctOfRisk: z.number().min(0).max(100).default(35),
  /** Portfolio limits: open positions in total, led by any one strategy, and on one side. */
  maxOpenPositions: z.number().int().min(1).max(50).default(5),
  maxPerStrategy: z.number().int().min(1).max(50).default(2),
  maxSameSide: z.number().int().min(1).max(50).default(3),
  /**
   * Trail the stop at the initial risk distance once the trade moves in our
   * favour (exchange-side, via the GTT's trailing_gap). Off by default: it
   * changes the exit profile the strategies were validated with.
   */
  trailStop: z.boolean().default(false),
  /**
   * Stop a strategy leading new entries once its own recorded trades in this
   * mode show negative expectancy after costs over a meaningful sample.
   */
  pauseLosingStrategies: z.boolean().default(true),
  /**
   * A strategy whose active parameters FAILED validation (walk-forward,
   * out-of-sample, cost stress) does not lead entries in any mode — paper
   * included. Paper exists to give unproven strategies a record, not to keep
   * trading ones history has already shown lose.
   */
  skipFailedStrategies: z.boolean().default(true),
  /**
   * Which views autonomous mode trades: BUY (long only), SELL (short only) or
   * BOTH. A bearish F&O setup buys a put under options, or sells a future. A
   * swing SELL is never automated whatever this says — on a delivery product
   * it sells shares out of the demat account.
   */
  tradeSide: z.enum(['BUY', 'SELL', 'BOTH']).default('BUY'),
  /**
   * Re-pick the day's strongest liquid stocks from the whole NSE market every
   * few minutes and analyse them alongside the default universe and the
   * stocks added by hand.
   */
  autoUniverse: z.boolean().default(true),
  /**
   * How many of the day's movers to pick. Up to 300: a wide universe is
   * analysed in turns (see ANALYZE_PER_CYCLE in main.ts) so the 1-CPU server
   * keeps up, and each new pick costs 3 history requests of Upstox's 2,000
   * per 30 minutes.
   */
  autoUniverseSize: z.number().int().min(1).max(500).default(350),
  /**
   * Intraday exposure ceiling as a multiple of the account's capital: with
   * ₹4,000 and 3×, open MIS positions may total ₹12,000. Risk per trade is
   * still a % of capital at the stop — leverage changes how many shares, never
   * how much a stop-out loses. Delivery is always 1×.
   */
  maxLeverage: z.number().min(1).max(5).default(3),
  /**
   * Split the intraday buying power (capital × `maxLeverage`) into this many equal shares; one cash intraday trade
   * never uses more than one (owner, 28 Dec 2026: AUBANK and CDSL used it all, and the next confirmed setup had no
   * money left; four shares since 1 Jan 2027). The risk per trade still applies: the smaller of the two decides. 0 = no split.
   */
  equalShares: z.number().int().min(0).max(10).default(4),
  /**
   * LIVE: when a new trade that passed everything finds less than half an equal share free, the order that has waited
   * longest, at least this many minutes and unfilled, is cancelled for it (`orderToGiveUp`). 0 = off. PAPER always has money.
   */
  giveUpWaitingMin: z.number().int().min(0).max(120).default(15),
  /** F&O PAPER only: strategies outside the F&O list trade too, until 5 trades show a loss (`fnoPaperLearns`). */
  fnoPaperUnranked: z.boolean().default(true),
  /** F&O: Claude's opinion on every setup that passed the rules, recorded only; it never blocks, sizes or delays a trade. */
  fnoClaudeOpinion: z.boolean().default(true),
  /** Day turnover floor for an auto-picked stock, ₹ crore. */
  autoUniverseMinTurnoverCr: z.number().min(1).max(5000).default(30),
  /**
   * Widest bid-ask spread an auto-picked stock may have, % of price (0 = off).
   * Auto-picks also skip 2%/5%-band stocks (surveillance, illiquid) and any
   * within 1.5% of the circuit it is heading for.
   */
  maxSpreadPct: z.number().min(0).max(2).default(0.1),
  /**
   * No-follow-through exit: close an intraday trade that is flat or losing
   * after `stallBars` bars of its strategy's timeframe without having gone
   * `stallMinR` of its risk in its favour. Default OFF (2026-12-17): 1-min
   * Upstox replay of all 9 live NO_FOLLOW_THROUGH exits (Dec 15–17) showed
   * -3.78R actual vs -0.96R held (+2.82R better, 3/3 days, 5/5 SUPERTREND_MOMENTUM
   * winners cut at pullback lows: -1.54R -> +3.24R), matching the 387-trade
   * replay (-0.097R with stall vs -0.091R without).
   */
  stallExit: z.boolean().default(false),
  stallBars: z.number().int().min(1).max(24).default(6),
  stallMinR: z.number().min(0).max(1.5).default(0.3),
  /**
   * Retest entry: instead of buying at market once a breakout bar closes,
   * rest an order `retestAtr` ATRs back toward the breakout and let it fill
   * only if price comes back within `retestBars` bars of the strategy's
   * timeframe. When `retestBreakoutsOnly` is true (default), only breakout
   * strategies rest for a retest while pullback strategies enter immediately.
   */
  retestEntry: z.boolean().default(true),
  retestAtr: z.number().min(0.05).max(2).default(0.2),
  retestBars: z.number().int().min(1).max(12).default(3),
  /**
   * Longest wait of a retest order in minutes, whatever the timeframe; 0 = `retestBars` alone. Three 15-minute bars
   * were 45 minutes: SAIL (1 Jan 2027) filled after 24, when the break had already gone and come back and the stock
   * moved sideways. 10 since 2 Jan 2027 (owner: no long wait). Three years: filled after 10 to 15 minutes -0.33R (133),
   * others -0.19R; not proven (95% range of the difference -0.33R to +0.01R, and no difference in 2024).
   */
  retestMaxMin: z.number().int().min(0).max(120).default(10),
  /**
   * At each closed 5-minute bar a waiting breakout order is judged again on closed bars; when its strategy no longer
   * sees the setup, or a rule now refuses it, the order is cancelled (owner, 1 Jan 2027: analyse before the fill).
   * Missing data never cancels, and orders planned by Claude are left alone. Three years: fills it would have cancelled
   * -0.26R (349), the average trade -0.19R; not proven, 2024 alone said the opposite. See docs/BACKTEST.md.
   */
  recheckWaiting: z.boolean().default(true),
  /**
   * Strategies that enter equity intraday only from this minute of the day (600 = 10:00), PAPER and LIVE.
   * SUPERTREND_MOMENTUM before 10:00: -0.33R (190), negative in all 12 months of 2026; from 10:00 -0.01R (171).
   */
  strategyFromMin: z.record(z.string(), z.number().int().min(555).max(870)).default({ SUPERTREND_MOMENTUM: 600 }),
  retestBreakoutsOnly: z.boolean().default(true),
  /**
   * LIVE from the paper ranking: besides human-APPROVED strategies, the top
   * `liveTopStrategies` by their own recent PAPER results may lead LIVE
   * entries — once they have `liveMinPaperTrades` paper trades averaging at
   * least `liveMinPaperExpectancyR` after charges. A strategy that slips out
   * of the top or below the bar stops trading LIVE at the next refresh.
   */
  liveFromPaper: z.boolean().default(true),
  /**
   * PAPER collects the records the ranking needs, so it trades far more
   * freely than LIVE: up to `paperMaxEntriesPerDay` entries and
   * `paperMaxOpenPositions` open positions (that cap also stands in for the
   * per-strategy, per-side and per-sector caps), with no session caps. LIVE
   * keeps maxEntriesPerDay / maxOpenPositions and the rest.
   */
  paperMaxEntriesPerDay: z.number().int().min(1).max(1000).default(1000),
  /**
   * PAPER judged by LIVE's rules (owner, 21 Dec 2026): every LIVE filter, the
   * LIVE strategy list (top N / approved / Claude override), LIVE's targets,
   * entry sessions and AI enforcement — so PAPER P&L forecasts LIVE, except that
   * Claude checks PAPER only when `claudeMode` includes it. PAPER
   * keeps its own virtual capital and its own (effectively unlimited) entry and
   * position caps. Off = the old aggressive PAPER (`paperAggressive`).
   */
  paperMirrorLive: z.boolean().default(true),
  /**
   * The LIVE top N lead first; a strategy outside it may still lead an equity
   * entry when Claude answers CONFIRM (Claude is called for it whatever
   * `claudeMode` says; in PAPER only when `claudeMode` includes it, else PAPER
   * trades it without Claude). Losing (`pauseLosingStrategies`)
   * and failed (`skipFailedStrategies`) strategies stay blocked.
   */
  claudeConfirmUnranked: z.boolean().default(true),
  /**
   * Ask Claude about equity setups that only market-context rules block (NIFTY
   * direction, 15-min or daily trend, R:R 1.25–1.7). Review only: never traded,
   * recorded with Claude's verdict and graded on real bars.
   */
  claudeReviewBlocked: z.boolean().default(true),
  /**
   * With `marketFilter` on, the NIFTY's direction alone does not stop a STRONG
   * equity intraday setup (quality ≥ `againstNiftyMinQuality`, no strategy
   * against it, every other rule passed): it trades when Claude answers CONFIRM.
   * `flatNiftyClaude`: the NIFTY has no direction; `againstNiftyClaude`: the
   * trade is against it. PAPER and LIVE alike, normal size: half size fails
   * `maxCostPctOfRisk` on a small account. Off: always blocked.
   *
   * On since 28 Dec 2026 on the owner's decision. Strong setups over 55 sessions,
   * before Claude: 143 liquid stocks, flat -0.36R (53), against -0.31R (53), with
   * the NIFTY -0.03R (113); 229 stocks, -0.18R (107), -0.09R (113), -0.15R (181):
   * no proven difference. Past Claude CONFIRMs made -0.02R (60) and -0.15R (62).
   * Judge it on `ai.claude.flatNifty` and `againstNifty` trades.
   */
  flatNiftyClaude: z.boolean().default(true),
  againstNiftyClaude: z.boolean().default(true),
  againstNiftyMinQuality: z.number().int().min(0).max(100).default(75),
  /**
   * Claude re-plans an equity intraday setup that only its price levels block
   * (R:R, stop distance, chased entry), or one it refused itself: a pullback
   * entry, stop and target (owner, 23 Dec 2026). The plan must
   * pass `checkClaudePlan` and then every rule in `decide` again. PAPER and
   * LIVE alike; `claudeReplanMaxLive` caps LIVE entries a day while it is new,
   * counting orders filled or still waiting, not expired or refused ones.
   */
  claudeReplan: z.boolean().default(true),
  claudeReplanMaxLive: z.number().int().min(0).max(50).default(2),
  claudeReplanMinConfidence: z.number().int().min(0).max(100).default(50),
  /**
   * Always fill the top `liveTopStrategies` by performance (owner, 21 Dec 2026):
   * after the qualified (net-profitable) strategies, the next best by ranking
   * score with at least `liveTopMinTrades` trades take the remaining slots. The
   * top list only sets priority; others trade on Claude CONFIRM.
   */
  liveTopFill: z.boolean().default(false),
  /**
   * Aggressive PAPER: skip the market-context filters (NIFTY direction,
   * relative strength, 15-min trend, VWAP stretch, price range) so every
   * strategy trades as often as it signals. The setup-quality gates — quality,
   * R:R, minimum stop, chase, staleness, room left in the day — still apply.
   */
  paperAggressive: z.boolean().default(true),
  /**
   * Context filters aggressive PAPER applies anyway, whenever LIVE applies them
   * too. Defaults to the 4 proven structural loss traps (`DAILY_TREND` PF 0.09,
   * `ENTRY_LOCATION` PF 0.03, `HTF_BIAS`, `LATE_ENTRY` PF 0.16) so aggressive PAPER
   * stays active across all 36 strategies while turning profitable and generating
   * 3–4× more clean LIVE-eligible ranking trades. `HTF_BIAS` re-added 15 Dec 2026:
   * EQ −0.31R a trade (43) vs −0.07R (217) after the other guards, F&O −0.36R (15).
   */
  paperRespectFilters: z.array(z.enum(['MARKET', 'REL_STRENGTH', 'HTF_BIAS', 'DAILY_TREND', 'VWAP_STRETCH', 'PRICE_RANGE', 'ENTRY_LOCATION', 'STOP_FLOOR', 'LOW_RR', 'MIDDAY_CHOP', 'WEAK_SLOT', 'REENTRY', 'LATE_ENTRY', 'AI_REJECT', 'JUMPY_DAY', 'NARROW_MORNING', 'TWO_SIDED_CHOP', 'SECTOR_AGAINST', 'BREADTH_AGAINST', 'MOVE_GONE'])).default(['HTF_BIAS', 'DAILY_TREND', 'ENTRY_LOCATION', 'LATE_ENTRY', 'STOP_FLOOR']),
  paperMaxOpenPositions: z.number().int().min(1).max(1000).default(1000),
  /** Per-strategy, per-side, and per-sector concurrent position ceilings in PAPER; unlimited by default (owner, 21 Dec 2026). */
  paperMaxPerStrategy: z.number().int().min(1).max(1000).default(1000),
  paperMaxSameSide: z.number().int().min(1).max(1000).default(1000),
  paperMaxPerSector: z.number().int().min(1).max(1000).default(1000),
  /** Latest IST minute (870 = 14:30 IST, owner 28 Dec 2026) for new cash intraday entries, 35 minutes before the 15:05 square-off (tagged LATE_ENTRY in aggressive PAPER). 0 = use SESSION.ENTRY_END (14:45). */
  lastIntradayEntryMin: z.number().int().min(0).max(905).default(870),
  /** Virtual capital (₹) for PAPER sizing; PAPER also skips spend-per-trade and deployed ceilings. */
  paperCapital: z.number().min(10_000).max(10_000_000).default(200_000),
  liveTopStrategies: z.number().int().min(1).max(36).default(10),
  liveMinPaperTrades: z.number().int().min(5).max(500).default(30),
  liveMinPaperExpectancyR: z.number().min(0).max(2).default(0.1),
  /**
   * Performance-first Top-N promotion: when on (default), the top `liveTopStrategies`
   * (default 10) net-profitable strategies (`expectancyR > 0`, `profitFactor >= 1.0`,
   * recent 10-trade form not collapsed) promote directly to LIVE based on performance
   * and profitability without waiting for `liveMinPaperTrades`. Losing strategies never promote.
   */
  liveTopUnconditional: z.boolean().default(true),
  /**
   * Minimum closed LIVE-eligible trades required in warm-up (`liveTopUnconditional`) mode
   * (owner's choice, 10 Dec 2026: 1 — pick Top 10 directly by performance and profitability).
   */
  liveTopMinTrades: z.number().int().min(0).max(500).default(1),
  /**
   * How many trades the backtest (`BACKTEST_RESULTS`) counts for in the cash intraday
   * ranking: with 50, a strategy's own 50 trades weigh as much as the backtest. 0 = own trades
   * only. Swing and F&O have no backtest and use `RANK_NEUTRAL_TRADES`.
   */
  rankPriorTrades: z.number().int().min(0).max(500).default(50),
  /**
   * A strong setup trades LIVE although its strategy is outside the top N of
   * its style's ranking: quality ≥ `liveStrongMinQuality`, at least
   * `liveStrongMinAgreeing` other strategies agreeing and none disagreeing.
   * Every other LIVE rule still applies. The owner's choice (1 Dec 2026).
   */
  liveStrongOverride: z.boolean().default(true),
  liveStrongMinQuality: z.number().int().min(0).max(100).default(88),
  liveStrongMinAgreeing: z.number().int().min(0).max(10).default(1),
  /**
   * LIVE between the entry sessions (09:20–09:29, 11:30–13:29): On by default so
   * the risk breaker keeps entries open while `slotFilter` pauses any proven-losing
   * half-hour automatically based on forward trade data.
   */
  offWindowQuality: z.boolean().default(true),
  /**
   * Optional hard block for 11:30–13:30 IST midday entries. Off by default because
   * `slotFilter` dynamically pauses only weak half-hours while letting profitable
   * midday slots (e.g. 11:30–12:30) trade LIVE.
   */
  blockMiddayChop: z.boolean().default(false),
  /**
   * Learned time-of-day filter for LIVE cash intraday entries: a half-hour slot
   * whose LIVE-eligible closed trades lost (see `slotStudy`) pauses LIVE there,
   * while aggressive PAPER keeps trading it tagged `WEAK_SLOT`, so the slot
   * reopens by itself once it recovers. 10 Dec study: 10:00–11:00 lost −0.24R a
   * trade over 81 eligible trades, while 09:15–10:00 made +0.29R.
   */
  slotFilter: z.boolean().default(true),
  /**
   * One LIVE cash intraday entry per stock per day (market-lab trades each
   * symbol at most once a day). 10 Dec study: a second entry on a stock already
   * traded that day lost −0.36R a trade (13) against −0.06R for first entries.
   * Aggressive PAPER keeps re-entering, tagged `REENTRY`.
   */
  onePerSymbolDay: z.boolean().default(true),
  /**
   * One exception to `onePerSymbolDay` (owner, 28 Dec 2026): a second equity intraday entry on a stock whose first trade
   * today has closed, only as a strong setup (quality ≥ `againstNiftyMinQuality`, no strategy against it) that passes
   * every other rule at its own levels, and only on Claude's CONFIRM; Claude is told about the first trade. Never a
   * third. PAPER and LIVE alike. The record is against it: second PAPER trades `-0.24R` (19), first ones `-0.18R` (453).
   * Judge it on `ai.claude.secondEntry` trades.
   */
  secondEntryClaude: z.boolean().default(true),
  /**
   * An equity entry that a strategy outside the LIVE top N leads, or that comes before 09:25, is checked by Claude
   * twice: after a CONFIRM a second, deeper check is told why it is asked and what the strategy's record is, and only
   * a CONFIRM from both trades (owner, 31 Dec 2026). CONFIRMs since 28 Dec: `+0.56R` (15) where the strategy's own
   * record was positive, `-0.13R` (24) where it was negative.
   */
  claudeDoubleCheck: z.boolean().default(true),
  /**
   * Cash intraday entries from 09:20 instead of 09:25 (owner, 31 Dec 2026), only as a strong setup (quality ≥
   * `againstNiftyMinQuality`, no strategy against it) with the NIFTY that passes every other rule, and only on
   * Claude's CONFIRM. Before 09:20 no candle of the day has closed. Year test: 09:20 entries `-0.25R` (22), the strong
   * ones with the NIFTY `+0.00R` (5). Judge it on `ai.claude.early` trades.
   */
  earlyStrongEntries: z.boolean().default(true),
  /**
   * Size LIVE cash entries by how much evidence the strategy has (see
   * `evidenceSizeMultiplier`): any profitable strategy may trade LIVE from its
   * first trade, but a thin record trades small. market-lab found that picking
   * strategies by recent results did not persist month to month over 3 years.
   */
  liveEvidenceSizing: z.boolean().default(false),
  offWindowMinQuality: z.number().int().min(0).max(100).default(70),
  offWindowMinAgreeing: z.number().int().min(0).max(10).default(0),
  /** Snap intraday targets just inside overhead structural resistance (PDH/ORH/EQH/stale day-high) when >= 0.6R away. */
  structureTargetCap: z.boolean().default(true),
  /** While this engine is armed LIVE, keep a shadow PAPER track running so every strategy keeps building ranking evidence. */
  paperShadowWhenLive: z.boolean().default(true),
  /** Run AI consensus review on entries (enforced in LIVE; recorded in PAPER unless aiEnforcePaper is on). */
  aiReview: z.boolean().default(true),
  /** Apply AI REJECT/CAUTION verdicts in PAPER mode as well as LIVE. Off by default so aggressive PAPER keeps building sample size while tagging AI_REJECT for filterStudy and excluding it from LIVE rankings. */
  aiEnforcePaper: z.boolean().default(false),
  /** Consult external LLMs (Gemini/Grok/Groq) on PAPER entries too (otherwise local models only in PAPER). */
  aiLlmInPaper: z.boolean().default(false),
  /**
   * Claude Haiku 5.5 verifies every entry's entry price, stop and target (equity
   * engine only; F&O ignores it). OFF, PAPER, LIVE or BOTH. REJECT blocks, and
   * CAUTION too (`claudeCautionBlocks`); the consensus models keep running alongside.
   */
  claudeMode: z.enum(['OFF', 'PAPER', 'LIVE', 'BOTH']).default('OFF'),
  /**
   * PAPER obeys Claude's REJECT/CAUTION. Off (default): PAPER trades anyway, tagged CLAUDE_REJECT,
   * so `claudeStudy` / the filter study measure whether Claude's rejects really lose.
   */
  claudeEnforcePaper: z.boolean().default(true),
  /**
   * Claude's CAUTION is no trade, as it already was for a strategy outside the LIVE top N; off: it halves the size.
   * To 28 Dec 2026, traded: CAUTION `-0.27R` (11), CONFIRM `+0.24R` (16); 459 replayed setups: `-0.15R` (47) against
   * `+0.10R` (55). PAPER and LIVE alike wherever Claude's answer binds; every refusal is graded in `refused_entries`.
   */
  claudeCautionBlocks: z.boolean().default(true),
  /** No answer from Claude (timeout, outage, daily cap): BLOCK = no verification, no trade; ALLOW = proceed on the other models. */
  claudeOnError: z.enum(['BLOCK', 'ALLOW']).default('BLOCK'),
  /**
   * Intraday cash exits. TRAIL_R (trade study, 20 Nov – 3 Dec 2026): once a
   * trade reaches +`trailStartR` the stop trails `trailGapR` behind its best
   * price, protecting the run toward the target; on 120 trades and real
   * 1-minute paths the trail added +0.07–0.11R a trade with any single day
   * left out. The order target is the strategy's realistic target (R-multiple
   * capped by the day's range and structure) unless `runnerTargetR` > 0 sets a
   * far ceiling instead — on 129 trades a 4R ceiling did no better (+0.235R vs
   * +0.223R a trade, LIVE-eligible) and was reached twice, against 19 times
   * for the realistic target (owner's choice, 3 Dec 2026: realistic).
   * TARGET: the fixed target with `stagedTrail`, when on.
   */
  exitMode: z.enum(['TRAIL_R', 'TARGET']).default('TRAIL_R'),
  trailStartR: z.number().min(0.25).max(5).default(1.0),
  trailGapR: z.number().min(0.1).max(3).default(0.4),
  runnerTargetR: z.number().min(0).max(20).default(0),
  /**
   * Minimum intraday stop distance as a share of the stock's average daily
   * range (ATR-14): stops under 0.15 ATR averaged −0.59R in the study — noise
   * takes them out. Applies in PAPER and LIVE. 0 turns it off.
   */
  minStopDailyAtr: z.number().min(0).max(2).default(0.12),
  /**
   * Trend entries on the wrong side of the stock's own day: a long below the
   * session VWAP or in the lower half of today's range (a short mirrored).
   * Those averaged −0.48R / −0.52R in the study. Blocks in LIVE; aggressive
   * PAPER trades them and tags `ENTRY_LOCATION` so the study keeps measuring.
   */
  entryLocationFilter: z.boolean().default(true),
  /**
   * "Morning range" (Gujral & Vaidya, *How to Make Money in Intraday Trading*):
   * skip intraday cash entries after 10:15 when the first hour's high−low was
   * under `narrowMorningAtr` × the prior daily ATR. Replay of 217 guarded EQ
   * PAPER trades (Nov 20 – Dec 14): those entries `-0.191R` (56) vs `+0.008R`,
   * worse on 9 days and better on 3, same sign at 0.4–0.8× ATR and in both
   * halves. Off for LIVE until the forward filter study agrees; aggressive PAPER
   * tags `NARROW_MORNING` either way.
   */
  narrowMorningFilter: z.boolean().default(false),
  narrowMorningAtr: z.number().min(0.1).max(2).default(0.6),
  /**
   * "Two-sided chop" (Gujral & Vaidya §1/§11/§13): skip cash intraday entries when today's
   * 5-min bars crossed session VWAP >= 4× in the last 12 bars or closed beyond BOTH sides of
   * today's 15-min opening range. Default OFF for LIVE; aggressive PAPER tags `TWO_SIDED_CHOP`
   * so `filterStudy` proves whether it helps on forward data first.
   */
  chopFilter: z.boolean().default(false),
  /**
   * "Sector / peer alignment" (Gujral & Vaidya §2/§14): skip cash intraday trend entries
   * when the stock's NSE sector breadth strongly opposes the trade (< `minSectorBreadthPct`%
   * green peers for BUY, or > `100 - minSectorBreadthPct`% green peers for SELL). Default OFF
   * for LIVE; aggressive PAPER tags `SECTOR_AGAINST` for `filterStudy`.
   */
  sectorBreadthFilter: z.boolean().default(false),
  minSectorBreadthPct: z.number().min(0).max(50).default(35),
  /**
   * No cash intraday trend SELL while more than `sellBreadthMaxPct`% of the scanned
   * stocks trade above their session VWAP. Year test (31 Dec 2026, 231 days): such
   * sells -0.33R (270) against -0.10R (1,023), worse in 10 of 12 months and in every
   * third. Fades are exempt. Buys: `buyBreadthFilter`.
   */
  sellBreadthFilter: z.boolean().default(true),
  sellBreadthMaxPct: z.number().min(0).max(100).default(50),
  /**
   * The same for buys: no cash intraday trend BUY while fewer than `buyBreadthMinPct`% of the scanned stocks are above
   * their session VWAP. Three years: such buys -0.28R (2,298), other entries -0.15R, worse in all 6 half-years; 2024,
   * which was not used to find the rule, -0.25R (1,077) against -0.16R. One year alone (31 Dec 2026) had not shown it.
   */
  buyBreadthFilter: z.boolean().default(true),
  buyBreadthMinPct: z.number().min(0).max(100).default(50),
  /**
   * No cash intraday trend entry after the move it wants to join: the stock already ran `maxRunAtr` ATRs (5-minute) the
   * entry's way in the last 30 minutes, or its high-to-low range of the day already equals `maxDayRangeAtr` daily ATRs.
   * Three years: such entries -0.32R (932), others -0.17R, worse in all 6 half-years; 2024 alone -0.30R (384) against
   * -0.18R. 0 switches one of the two limits off. Fades and F&O are exempt.
   */
  lateEntryFilter: z.boolean().default(true),
  maxRunAtr: z.number().min(0).max(20).default(3),
  maxDayRangeAtr: z.number().min(0).max(5).default(1),
  /**
   * Rank strategies for LIVE only on trades LIVE could have taken: a PAPER
   * trade tagged with a filter LIVE enforces (see `liveEnforcedSkips`) is left
   * out of the ranking, so a strategy cannot earn a LIVE slot on setups LIVE
   * would refuse. The filter study still sees every trade.
   */
  rankLiveEligibleOnly: z.boolean().default(true),
  /**
   * A strong setup — quality ≥ `marketExemptMinQuality`, at least
   * `marketExemptMinAgreeing` other strategies agreeing and none against — is
   * never blocked by the NIFTY direction alone (owner's choice, 3–4 Dec 2026).
   * The trade study found entries against the NIFTY lost even when the stock
   * was strong, so such entries trade at `marketExemptSize` of normal size.
   * Every other LIVE rule (relative strength included) still applies.
   * Off by default from 15 Dec 2026: quality ≥ 90 entries against the NIFTY
   * lost −0.26R a trade (29) after the structural guards — no better than the rest.
   */
  marketStrongExempt: z.boolean().default(true),
  marketExemptSize: z.number().min(0.1).max(1).default(0.5),
  marketExemptMinQuality: z.number().int().min(0).max(100).default(90),
  marketExemptMinAgreeing: z.number().int().min(0).max(10).default(0),
  /**
   * Swing (CNC) chandelier exit: the stop trails this many daily ATRs below
   * the best price since entry (3 = the standard chandelier). Swing positions
   * otherwise sit on a fixed stop and target for days. 0 turns it off.
   */
  swingTrailAtr: z.number().min(0).max(10).default(3),
  /**
   * Swing entries are built from yesterday's daily bar and stay valid all
   * session, so require the live price to confirm them as professionals do:
   * a breakout at or above its pivot and ≤ 1 ATR past it; a pullback or
   * pattern setup above the signal bar's high and ≤ 0.5 ATR past it; a
   * mean-reversion buy no more than 0.25 ATR above the signal close.
   */
  swingConfirmation: z.boolean().default(true),
});
export type AutoConfig = z.infer<typeof AutoConfigSchema>;

export const DEFAULT_AUTO: AutoConfig = {
  enabled: false,
  targetMode: 'ALL_SCANNED',
  targetSymbol: 'RELIANCE',
  minPrice: 0,
  maxPrice: 500000,
  segments: { intraday: true, swing: false, fno: false },
  minQuality: 70,
  // 1.55 → 1.7 (2026-12-18): guarded with-NIFTY trades at R:R 1.55–1.7 lost −0.17R (35, 9/10 days
  // negative) while ≥ 1.7 earned; ≥ 1.7 beat ≥ 1.55 on 16/16 leave-one-day-out splits. PAPER tags LOW_RR.
  minRewardRisk: 1.7,
  minNetRewardRisk: 1.15,
  confirmSeconds: 6,
  strategies: [],
  // 31 Dec 2026, owner on evidence: year -0.16R (178) and -0.37R (19), own trades -0.28R (63) and -0.60R (10).
  offStrategies: ['VWAP_PULLBACK', 'VWAP_SD_REVERSION_15M', 'GMMA_TREND'],
  maxEntriesPerDay: 5,
  maxEntriesMorning: 5,
  maxEntriesAfternoon: 3,
  maxPerSector: 2,
  reentryCooldownMin: 5,
  lossReentryCooldownMin: 30,
  closedBarEntries: true,
  htfBias: true,
  htfBiasStrict: false,
  maxVwapStretchAtr: 5,
  maxSetupAgeMin: 20,
  minStopPct: 0.85,
  stopClusterGuard: true,
  marketFilter: true,
  marketTrend: '5M',
  marketAboveOpen: true,
  marketFlatRsPct: MARKET_FLAT_RS_DEFAULT,
  marketAgainstRsPct: MARKET_AGAINST_RS_DEFAULT,
  relativeStrength: false,
  minRelStrengthPct: 0.5,
  dailyTrendFilter: true,
  targetR: 1.9,
  maxTargetDailyAtr: 1.25,
  minRoomDailyAtr: 0.3,
  maxEntryChaseAtr: 0.5,
  stagedTrail: false,
  maxCostPctOfRisk: 35,
  maxOpenPositions: 5,
  maxPerStrategy: 2,
  maxSameSide: 3,
  trailStop: false,
  pauseLosingStrategies: true,
  skipFailedStrategies: true,
  tradeSide: 'BUY',
  autoUniverse: true,
  autoUniverseSize: 350,
  autoUniverseMinTurnoverCr: 30,
  maxLeverage: 3,
  equalShares: 4,
  giveUpWaitingMin: 15,
  fnoPaperUnranked: true,
  fnoClaudeOpinion: true,
  maxSpreadPct: 0.1,
  stallExit: false,
  stallBars: 6,
  stallMinR: 0.3,
  retestEntry: true,
  retestAtr: 0.2,
  retestBars: 3,
  retestMaxMin: 10,
  recheckWaiting: true,
  strategyFromMin: { SUPERTREND_MOMENTUM: 600 },
  retestBreakoutsOnly: true,
  liveFromPaper: true,
  paperMaxEntriesPerDay: 1000,
  paperMirrorLive: true,
  claudeConfirmUnranked: true,
  claudeReviewBlocked: true,
  flatNiftyClaude: true,
  againstNiftyClaude: true,
  againstNiftyMinQuality: 75,
  claudeReplan: true,
  claudeReplanMaxLive: 2,
  claudeReplanMinConfidence: 50,
  liveTopFill: false,
  paperMaxOpenPositions: 1000,
  paperMaxPerStrategy: 1000,
  paperMaxSameSide: 1000,
  paperMaxPerSector: 1000,
  lastIntradayEntryMin: 870,
  paperAggressive: true,
  // STOP_FLOOR added 16 Dec: 0.75–0.85% stops lost -0.269R (19) vs +0.045R (117) in guarded EQ PAPER since
  // Dec 3, worse on 4 of 6 days, and LIVE's ranking already ignores them — PAPER paid for trades LIVE can't learn from.
  paperRespectFilters: ['HTF_BIAS', 'DAILY_TREND', 'ENTRY_LOCATION', 'LATE_ENTRY', 'STOP_FLOOR'],
  paperCapital: 200_000,
  liveTopStrategies: 10,
  liveMinPaperTrades: 30,
  liveMinPaperExpectancyR: 0.1,
  liveTopUnconditional: true,
  liveTopMinTrades: 1,
  rankPriorTrades: 50,
  // Off 21 Dec 2026: outside the top list, quality ≥ 86 lost -0.31R (47 LIVE-like trades); outsiders go through Claude CONFIRM instead.
  liveStrongOverride: false,
  liveStrongMinQuality: 88,
  liveStrongMinAgreeing: 1,
  offWindowQuality: true,
  blockMiddayChop: false,
  slotFilter: true,
  onePerSymbolDay: true,
  secondEntryClaude: true,
  claudeDoubleCheck: true,
  earlyStrongEntries: true,
  liveEvidenceSizing: false,
  offWindowMinQuality: 70,
  offWindowMinAgreeing: 0,
  structureTargetCap: true,
  paperShadowWhenLive: true,
  aiReview: true,
  aiEnforcePaper: false,
  aiLlmInPaper: false,
  claudeMode: 'OFF',
  claudeEnforcePaper: true,
  claudeCautionBlocks: true,
  claudeOnError: 'BLOCK',
  exitMode: 'TRAIL_R',
  trailStartR: 1.0,
  trailGapR: 0.4,
  runnerTargetR: 0,
  minStopDailyAtr: 0.12,
  entryLocationFilter: true,
  narrowMorningFilter: false,
  narrowMorningAtr: 0.6,
  chopFilter: false,
  sectorBreadthFilter: false,
  minSectorBreadthPct: 35,
  sellBreadthFilter: true,
  sellBreadthMaxPct: 50,
  buyBreadthFilter: true,
  buyBreadthMinPct: 50,
  lateEntryFilter: true,
  maxRunAtr: 3,
  maxDayRangeAtr: 1,
  rankLiveEligibleOnly: true,
  marketStrongExempt: false,
  marketExemptSize: 0.5,
  marketExemptMinQuality: 90,
  marketExemptMinAgreeing: 0,
  swingTrailAtr: 3,
  swingConfirmation: true,
};

export const BREAKOUT_STRATEGIES: ReadonlySet<string> = new Set([
  'ORB_SUPERTREND',
  'ORB_SUPERTREND_15M',
  'BB_SQUEEZE_BREAKOUT',
  'INSIDE_BAR_15M',
  'PDH_PDL_CPR',
  'PDH_PDL_CPR_15M',
  'GAP_AND_GO',
  'AFTERNOON_BOX_15M',
  'NR7_INSIDE_DAY_15M',
]);

/**
 * Whether an intraday cash entry should rest for a pullback/retest instead of
 * filling immediately at market. When `retestBreakoutsOnly` is true (default),
 * only breakout strategies wait for a retest while pullback/reversal strategies
 * fill immediately so they don't miss their bounce.
 */
/**
 * Where a retest order rests (paise): the wanted level, moved back toward the
 * current entry when it would leave less than `minStopPct` to the stop. Until
 * 23 Dec 2026 a retest could shrink the stop to 0.40%, inside the band the stop
 * floor exists to keep out (under 0.85%: -0.31R a trade over 149 PAPER trades).
 */
export function retestLevel(side: Side, wanted: number, entry: number, stop: number, minStopPct: number): number {
  const dir = side === 'BUY' ? 1 : -1;
  const floor = stop / (1 - (dir * minStopPct) / 100);
  return side === 'BUY'
    ? Math.min(entry, Math.max(wanted, Math.ceil(floor)))
    : Math.max(entry, Math.min(wanted, Math.floor(floor)));
}

/**
 * The price step (paise) an order in this stock must use: the instrument
 * master's, else the NSE price band. On 24 Dec 2026 every stock was rounded to
 * ₹0.05, and Upstox refused ASTRAMICRO (step ₹0.10) at ₹1,826.45.
 */
export function equityTickPaise(known: number | undefined, pricePaise: number): number {
  if (known !== undefined && known > 0) return known;
  const rs = pricePaise / 100;
  return rs < 250 ? 1 : rs < 1_000 ? 5 : rs < 5_000 ? 10 : rs < 10_000 ? 50 : rs < 20_000 ? 100 : 500;
}

/**
 * Entry, stop and target (paise) on the price step: the entry to the nearest,
 * the stop away from the entry (never under the stop floor by rounding) and the
 * target toward it (never a better R:R by rounding).
 */
export function levelsOnTick(
  side: Side,
  l: { readonly entry: number; readonly stopLoss: number; readonly target: number },
  tick: number,
): { entry: number; stopLoss: number; target: number } {
  const down = (p: number): number => Math.floor(p / tick) * tick;
  const up = (p: number): number => Math.ceil(p / tick) * tick;
  const away = side === 'BUY' ? down : up;
  return { entry: Math.round(l.entry / tick) * tick, stopLoss: away(l.stopLoss), target: away(l.target) };
}

export function shouldRetestEntry(
  strategyId: string | undefined,
  cfg: Pick<AutoConfig, 'retestEntry' | 'retestBreakoutsOnly'>,
): boolean {
  if (!cfg.retestEntry) return false;
  if (!cfg.retestBreakoutsOnly) return true;
  return Boolean(strategyId && BREAKOUT_STRATEGIES.has(strategyId));
}

export interface PaperRank {
  readonly strategyId: string;
  readonly trades: number;
  readonly paperTrades?: number;
  readonly liveTrades?: number;
  readonly wins: number;
  readonly winRatePct: number;
  readonly expectancyR: number;
  readonly profitFactor: number;
  readonly maxDrawdownR: number;
  readonly avgMfeR: number;
  readonly avgCaptureRatio: number | null;
  readonly targetHitRatePct: number;
  readonly score: number;
  readonly topFinding: string | null;
  /** Target (R) LIVE uses for this strategy, learned from its paper trades; null until it has enough. */
  readonly learnedTargetR: number | null;
  /** What the backtest says it earns per trade (0 where no backtest is used: swing, F&O). */
  readonly priorR: number;
  /** Backtest trades that passed every rule, and their average; cash intraday only. */
  readonly backtestTrades?: number;
  readonly backtestAvgR?: number | null;
  /** Place in the cash intraday ranking, from 1: the better place gets the money first. */
  readonly place?: number;
  /** Why it cannot take a place in the top list; null when it can. */
  readonly heldBack: 'SWITCHED_OFF' | 'TOO_FEW_TRADES' | 'RECENT_FORM' | 'NOT_PROFITABLE' | null;
  /** Net R per trade blended with `priorR` (see `rankPriorTrades`): the edge term of `score`. */
  readonly rankR: number;
  /** System Quality Number; null below 2 trades. */
  readonly sqn: number | null;
  readonly recentExpectancyR: number | null;
  readonly worstR: number | null;
  /** Enough paper trades at a positive expectancy and profit factor to qualify for LIVE. */
  readonly qualified: boolean;
  /** Qualified and inside the top `liveTopStrategies` (top 5): may lead LIVE entries. */
  readonly live: boolean;
}

export type StrategyRankSummary = Pick<PaperRank, 'trades' | 'expectancyR' | 'profitFactor' | 'score' | 'rankR' | 'live' | 'place'>;

/**
 * Prioritises eligible entries by combining the setup's quality & reward-to-risk
 * with its strategy's recent profitability (`rankR`) and composite rank `score`,
 * so the highest-score and most profitable trade wins across both top-N and
 * high-conviction outside-top-N setups.
 *
 * In the cash intraday ranking the place decides and the rest only breaks ties: in the 2026 backtest, when several
 * setups passed within 15 minutes, the best place made -0.05R and the highest quality -0.10R (254 times, not
 * proven), and quality did not tell winners from losers.
 */
export function tradePriorityScore(
  setup: Pick<LiveSetup, 'quality' | 'rewardRisk'>,
  rank: StrategyRankSummary | null = null,
): number {
  const rrBonus = Math.min(10, Math.max(0, setup.rewardRisk - 1) * 5);
  if (!rank) return Math.round((setup.quality + rrBonus) * 100) / 100;
  const profitAdj = Math.max(-15, Math.min(25, rank.rankR * 30));
  const rankBonus = (rank.score / 100) * 15;
  const placeBonus = rank.place === undefined ? 0 : Math.max(0, 100 - rank.place) * 1000;
  return placeBonus + Math.round((setup.quality + profitAdj + rankBonus + rrBonus) * 100) / 100;
}

/** Is the setup led by a strategy outside the LIVE top list (it then trades only on Claude's CONFIRM)? */
const outsideTopList = (s: Pick<LiveSetup, 'confirmFor'>): number => Number(s.confirmFor?.includes('UNRANKED') === true);

/**
 * Which of two setups gets the next order: the LIVE top list before every other strategy, also when a top-list
 * setup needs Claude's CONFIRM for another reason (flat NIFTY, against it, second trade). Then setups that need
 * no CONFIRM, then the better `score`, then the better quality. Negative: `x` first.
 */
export function compareEntries(
  x: Pick<LiveSetup, 'confirmFor' | 'needsClaudeConfirm' | 'quality'>,
  y: Pick<LiveSetup, 'confirmFor' | 'needsClaudeConfirm' | 'quality'>,
  scoreX = 0, scoreY = 0,
): number {
  return outsideTopList(x) - outsideTopList(y)
    || Number(x.needsClaudeConfirm === true) - Number(y.needsClaudeConfirm === true)
    || scoreY - scoreX
    || y.quality - x.quality;
}

/**
 * LIVE size for a strategy with `trades` closed LIVE-eligible trades in its
 * ranking: ¼ under 10 trades, ½ under 30, full from 30. With ₹1,000 normal risk
 * a 3-trade newcomer risks ₹250, so a lucky start cannot cost much real money.
 */
export function evidenceSizeMultiplier(trades: number): number {
  if (trades >= 30) return 1;
  if (trades >= 10) return 0.5;
  return 0.25;
}

/**
 * Small-account-safe wrapper around `evidenceSizeMultiplier`: scales thin-record
 * strategies down on larger accounts, but never shrinks LIVE per-trade risk below
 * `minViableRiskRs` (₹100 default) so small accounts (e.g. ₹6,000) aren't starved
 * by the ₹2,000 minimum ticket or `maxCostPctOfRisk` brokerage floor.
 */
export function effectiveEvidenceMultiplier(trades: number, fullRiskRs: number, minViableRiskRs = 100): number {
  const base = evidenceSizeMultiplier(trades);
  if (!(fullRiskRs > 0) || minViableRiskRs <= 0) return base;
  const floor = Math.min(1, minViableRiskRs / fullRiskRs);
  return Math.round(Math.max(base, floor) * 100) / 100;
}

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));
/** 0 at `lo`, 1 at `hi`, linear between. */
const scale = (x: number, lo: number, hi: number): number => clamp01((x - lo) / (hi - lo));

/**
 * System Quality Number (Van Tharp): mean R ÷ standard deviation of R ×
 * √trades, the trade count capped at 100 so a long record measures
 * consistency, not just size. Null without a spread to measure.
 */
export function systemQualityNumber(r: Pick<StrategyRecord, 'trades' | 'expectancyR' | 'stdR'>): number | null {
  if (r.trades < 2 || r.stdR === undefined || r.stdR === null || !(r.stdR > 0)) return null;
  return (r.expectancyR / r.stdR) * Math.sqrt(Math.min(r.trades, 100));
}

/**
 * Professional composite ranking score (0–100) — this is what orders the
 * ranking. Profitability carries the most weight, but a strategy also has to
 * be consistent, hold its form and keep its losses contained:
 *
 *   edge          35  net R per trade after charges (`edgeR`: blended with the study for thin records)
 *   recent form   15  net R over the last 10 trades
 *   profit factor 15  gross wins ÷ gross losses
 *   consistency   10  System Quality Number (mean ÷ spread × √n)
 *   win rate       5  (already inside expectancy and profit factor, so lightly weighted)
 *   drawdown      10  worst peak-to-trough run, in R
 *   tail risk      5  worst single trade (a stop that slipped badly)
 *   execution      5  share of the move captured and target hit rate
 *
 * Every term but edge (already shrunk through `edgeR`) is pulled toward a
 * break-even strategy's value in proportion to the evidence, n / (n + 10):
 * two lucky wins show a 100% win rate and no drawdown, which says nothing yet,
 * so a 2-trade record cannot outrank a deep profitable one on those terms.
 */
export function strategyRankScore(r: StrategyRecord, edgeR: number = r.expectancyR): number {
  if (r.trades <= 0) return 0;
  const evidence = r.trades / (r.trades + RANK_EVIDENCE_TRADES);
  const quality = rankQualityPoints(r);
  const neutral = rankQualityPoints(BREAK_EVEN_RECORD);
  const shrunk = quality.reduce((sum, pts, i) => sum + neutral[i]! + evidence * (pts - neutral[i]!), 0);
  return Math.round((35 * scale(edgeR, -0.3, 0.6) + shrunk) * 10) / 10;
}

/** Pseudo-trades of break-even evidence every non-edge ranking term starts from. */
const RANK_EVIDENCE_TRADES = 10;
/** A strategy that neither makes nor loses money: what a thin record is assumed to be. */
const BREAK_EVEN_RECORD: StrategyRecord = {
  trades: 10, expectancyR: 0, profitFactor: 1, winRatePct: 45, maxDrawdownR: 3, worstR: -1.2, avgCaptureRatio: 0.5, targetHitRatePct: 20,
};

/** The non-edge ranking terms: recent form, profit factor, consistency, win rate, drawdown, tail risk, execution. */
function rankQualityPoints(r: StrategyRecord): number[] {
  const pf = r.profitFactor ?? (r.expectancyR > 0 ? 1.5 : 0.7);
  const wr = r.winRatePct ?? (r.expectancyR > 0 ? 50 : 30);
  const sqn = systemQualityNumber(r);
  const cap = r.avgCaptureRatio !== undefined && r.avgCaptureRatio !== null ? Math.max(0, r.avgCaptureRatio) : 0.5;
  return [
    15 * scale(r.recentExpectancyR ?? r.expectancyR, -0.5, 0.8),
    15 * scale(pf, 0.8, 2.5),
    sqn !== null ? 10 * scale(sqn, -1, 3) : r.expectancyR > 0 ? 5 : r.expectancyR === 0 ? 2.5 : 1.5,
    5 * scale(wr, 30, 70),
    10 * (1 - scale(r.maxDrawdownR ?? 0, 0, 6)),
    r.worstR !== undefined && r.worstR !== null ? 5 * (1 - scale(-r.worstR, 1.1, 2.0)) : 2.5,
    5 * clamp01(cap * 0.6 + ((r.targetHitRatePct ?? 0) / 100) * 0.4),
  ];
}

/** Break-even trades a swing or F&O strategy's own record is blended with: those have no backtest. */
export const RANK_NEUTRAL_TRADES = 5;
/** Trades, own and backtest together, a cash intraday strategy needs before it can take a place in the top list. */
export const MIN_TRADES_TO_RANK = 10;

/**
 * Automated ranking from deeply analysed closed PAPER + LIVE trades, ordered by
 * the professional composite `score` (edge, recent form, profit factor, SQN,
 * win rate, drawdown, tail risk, execution — see `strategyRankScore`), then
 * blended net R, profit factor and total R. Losing strategies (`expectancyR <= 0` or `profitFactor < 1.0`) never qualify
 * for LIVE even in warm-up (`liveTopUnconditional`) mode, and the top `liveTopStrategies`
 * (default 8) qualified strategies promote to LIVE.
 *
 * With `backtest` (cash intraday; owner, 30 Dec 2026) the order is `rankR` alone: the system's own trades blended
 * with the backtest, which counts for `rankPriorTrades` of them. The best `liveTopStrategies` of it are the top list,
 * also those losing a little: the places set who goes first, and Claude's CONFIRM decides what trades. So without
 * Claude in LIVE (`claudeMode`), only strategies in profit on their own trades keep a place. Too few trades
 * (`MIN_TRADES_TO_RANK`) or a collapsed recent form: no place.
 */
export function paperLiveRanking(
  records: ReadonlyMap<string, StrategyRecord>,
  cfg: Pick<AutoConfig, 'liveTopStrategies' | 'liveMinPaperTrades' | 'liveMinPaperExpectancyR'> & Partial<Pick<AutoConfig, 'liveTopUnconditional' | 'liveTopMinTrades' | 'rankPriorTrades' | 'liveTopFill' | 'claudeMode' | 'offStrategies'>>,
  backtest?: Readonly<Record<string, BacktestResult>>,
): PaperRank[] {
  const k = cfg.rankPriorTrades ?? 0;
  const claudeGuardsLive = cfg.claudeMode === 'LIVE' || cfg.claudeMode === 'BOTH';
  const enriched = [...records].map(([strategyId, r]) => {
    const wins = r.wins ?? Math.round((r.winRatePct ?? (r.expectancyR > 0 ? 50 : 25)) * r.trades / 100);
    const winRatePct = r.winRatePct ?? (r.trades > 0 ? Math.round((wins / r.trades) * 1000) / 10 : 0);
    const profitFactor = r.profitFactor ?? (r.expectancyR > 0 ? 1.5 : r.expectancyR === 0 ? 1 : 0.5);
    const maxDrawdownR = r.maxDrawdownR ?? 0;
    const avgMfeR = r.avgMfeR ?? 0;
    const avgCaptureRatio = r.avgCaptureRatio ?? null;
    const targetHitRatePct = r.targetHitRatePct ?? 0;
    const tested = backtest?.[strategyId];
    const priorR = backtest ? tested?.r ?? BACKTEST.avgR : 0;
    const rankR = k > 0 ? (r.trades * r.expectancyR + k * priorR) / (r.trades + k) : r.expectancyR;
    const score = strategyRankScore(r, rankR);
    const netProfitable = r.trades > 0 && r.expectancyR > 0 && profitFactor >= 1.0;
    // Recent-form safeguard (walk-forward rotation): if a strategy has >= 10 trades and its last
    // 10 trades collapsed below -0.25R avg, hold it out of LIVE until PAPER proves recovery.
    const recentFormOk = !(r.trades >= 10 && r.recentExpectancyR !== undefined && r.recentExpectancyR !== null && r.recentExpectancyR < -0.25);
    const enoughTrades = r.trades + (tested?.trades ?? 0) >= MIN_TRADES_TO_RANK;
    // Its old trades still rank a strategy that was switched off; it must not take a place.
    const switchedOff = cfg.offStrategies?.includes(strategyId) ?? false;
    const qualified = switchedOff ? false : backtest && claudeGuardsLive
      ? enoughTrades && recentFormOk
      : cfg.liveTopUnconditional
      ? netProfitable && recentFormOk && r.trades >= (cfg.liveTopMinTrades ?? 0)
      : netProfitable && recentFormOk
        && r.trades >= cfg.liveMinPaperTrades
        && r.expectancyR >= cfg.liveMinPaperExpectancyR;
    return {
      strategyId,
      trades: r.trades,
      paperTrades: r.paperTrades ?? r.trades,
      liveTrades: r.liveTrades ?? 0,
      wins,
      winRatePct,
      expectancyR: r.expectancyR,
      profitFactor,
      maxDrawdownR,
      avgMfeR,
      avgCaptureRatio,
      targetHitRatePct,
      score,
      topFinding: r.topFinding ?? null,
      learnedTargetR: r.learnedTargetR ?? null,
      priorR,
      ...(tested ? { backtestTrades: tested.trades, backtestAvgR: tested.avgR } : {}),
      heldBack: qualified ? null : switchedOff ? 'SWITCHED_OFF' as const : backtest && !enoughTrades ? 'TOO_FEW_TRADES' as const : !recentFormOk ? 'RECENT_FORM' as const : 'NOT_PROFITABLE' as const,
      rankR,
      sqn: systemQualityNumber(r),
      recentExpectancyR: r.recentExpectancyR ?? null,
      worstR: r.worstR ?? null,
      qualified,
    };
  }).sort((a, b) =>
    Number(b.qualified) - Number(a.qualified)
    || (backtest ? b.rankR - a.rankR : 0)
    || b.score - a.score
    || b.rankR - a.rankR
    || b.profitFactor - a.profitFactor
    || b.expectancyR * b.trades - a.expectancyR * a.trades
    || b.trades - a.trades,
  );
  let liveSlots = cfg.liveTopStrategies;
  const fillMinTrades = Math.max(1, cfg.liveTopMinTrades ?? 1);
  return enriched.map((r, i) => {
    // Qualified strategies sort first; with `liveTopFill` the next best by score fill the rest.
    const live = liveSlots > 0 && (r.qualified || (!backtest && cfg.liveTopFill === true && r.heldBack !== 'SWITCHED_OFF' && r.trades >= fillMinTrades));
    if (live) liveSlots--;
    return { ...r, live, ...(backtest ? { place: i + 1 } : {}) };
  });
}

/** Trades a strategy needs on record before its expectancy is trusted enough to pause it. */
export const MIN_TRADES_TO_JUDGE = 20;

/** A strategy's deeply analysed record in the current mode, operator exits excluded. */
export interface StrategyRecord {
  readonly trades: number;
  readonly expectancyR: number;
  readonly paperTrades?: number;
  readonly liveTrades?: number;
  readonly wins?: number;
  readonly winRatePct?: number;
  readonly profitFactor?: number;
  readonly maxDrawdownR?: number;
  readonly avgMfeR?: number;
  readonly avgCaptureRatio?: number | null;
  readonly targetHitRatePct?: number;
  readonly topFinding?: string | null;
  readonly learnedTargetR?: number | null;
  /** Standard deviation of R across the window (for the SQN). */
  readonly stdR?: number | null;
  /** Worst single trade, R. */
  readonly worstR?: number | null;
  /** Average R of the most recent 10 trades. */
  readonly recentExpectancyR?: number | null;
}

/** A closed trade as the target learner sees it: net R, peak favourable R, and charges in R. */
export interface ExcursionSample {
  readonly rMultiple: number;
  readonly mfeR: number;
  readonly costR: number;
}

/** What PAPER trades say about one LIVE filter: trades it would have blocked against the rest. */
export interface FilterStudyRow {
  readonly filter: PaperSkip;
  readonly blockedTrades: number;
  readonly blockedExpectancyR: number | null;
  readonly passedTrades: number;
  readonly passedExpectancyR: number | null;
  /** HELPS: the trades it blocks did worse. HURTS: they did better. null until both sides have enough trades. */
  readonly verdict: 'HELPS' | 'HURTS' | null;
}

/** The PAPER-skip tags whose filter LIVE enforces under `cfg`: a trade carrying one LIVE would have refused. */
export function liveEnforcedSkips(
  cfg: Pick<AutoConfig, 'marketFilter' | 'relativeStrength' | 'htfBias' | 'maxVwapStretchAtr' | 'minPrice' | 'maxPrice' | 'entryLocationFilter'> & Partial<Pick<AutoConfig, 'dailyTrendFilter' | 'blockMiddayChop' | 'slotFilter' | 'onePerSymbolDay' | 'aiReview' | 'minStopPct' | 'minStopDailyAtr' | 'minRewardRisk' | 'lastIntradayEntryMin' | 'narrowMorningFilter' | 'chopFilter' | 'sectorBreadthFilter' | 'sellBreadthFilter' | 'buyBreadthFilter' | 'lateEntryFilter' | 'claudeMode'>>,
): Set<PaperSkip> {
  const on = new Set<PaperSkip>();
  if (cfg.marketFilter) on.add('MARKET');
  if (cfg.relativeStrength) on.add('REL_STRENGTH');
  if (cfg.htfBias) on.add('HTF_BIAS');
  if (cfg.dailyTrendFilter) on.add('DAILY_TREND');
  if (cfg.maxVwapStretchAtr > 0) on.add('VWAP_STRETCH');
  if (cfg.minPrice > 0 || (cfg.maxPrice > 0 && cfg.maxPrice < 500000)) on.add('PRICE_RANGE');
  if (cfg.entryLocationFilter) on.add('ENTRY_LOCATION');
  if ((cfg.minStopPct ?? 0) > 0 || (cfg.minStopDailyAtr ?? 0) > 0) on.add('STOP_FLOOR');
  if ((cfg.minRewardRisk ?? 0) > 1.25) on.add('LOW_RR');
  if (cfg.blockMiddayChop) on.add('MIDDAY_CHOP');
  if (cfg.slotFilter) on.add('WEAK_SLOT');
  if (cfg.onePerSymbolDay) on.add('REENTRY');
  if ((cfg.lastIntradayEntryMin ?? 0) > 0) on.add('LATE_ENTRY');
  if (cfg.aiReview ?? true) on.add('AI_REJECT');
  if (cfg.claudeMode === 'LIVE' || cfg.claudeMode === 'BOTH') on.add('CLAUDE_REJECT');
  on.add('JUMPY_DAY');
  if (cfg.narrowMorningFilter) on.add('NARROW_MORNING');
  if (cfg.chopFilter) on.add('TWO_SIDED_CHOP');
  if (cfg.sectorBreadthFilter) on.add('SECTOR_AGAINST');
  if (cfg.sellBreadthFilter || cfg.buyBreadthFilter) on.add('BREADTH_AGAINST');
  if (cfg.lateEntryFilter) on.add('MOVE_GONE');
  on.add('EARLY_ENTRY');
  // The option planner always enforces these in LIVE.
  on.add('OPTION_BIAS');
  on.add('OPTION_COST');
  return on;
}

/**
 * Whether Claude is asked about an equity entry, and whether its answer binds. `claudeMode`
 * decides for each ledger: with `LIVE`, PAPER trades without Claude, also when it mirrors
 * LIVE's other rules (owner, 28 Dec 2026). Asked in both, mirrored PAPER obeys it as LIVE does.
 */
export function claudeRules(
  cfg: Pick<AutoConfig, 'claudeMode' | 'claudeEnforcePaper' | 'paperMirrorLive'>, orderMode: 'PAPER' | 'LIVE',
): { ask: boolean; enforced: boolean } {
  return {
    ask: cfg.claudeMode === 'BOTH' || cfg.claudeMode === orderMode,
    enforced: orderMode === 'LIVE' || cfg.claudeEnforcePaper || (cfg.paperMirrorLive && cfg.claudeMode === 'BOTH'),
  };
}

/** Whether Claude's answer to an entry check stops the trade. `mustConfirm`: the setup trades only on a CONFIRM. */
export function claudeStops(
  verdict: 'CONFIRM' | 'CAUTION' | 'REJECT', enforced: boolean, mustConfirm: boolean, cfg: Pick<AutoConfig, 'claudeCautionBlocks'>,
): boolean {
  if (verdict === 'CONFIRM') return false;
  return mustConfirm || (enforced && (verdict === 'REJECT' || cfg.claudeCautionBlocks));
}

/** Whether a closed trade counts toward the LIVE ranking under `cfg` (see `rankLiveEligibleOnly`). */
export function rankEligible(
  paperSkipped: readonly string[] | undefined,
  cfg: AutoConfig,
  trade?: { readonly style?: string; readonly segment?: 'EQ' | 'FO'; readonly stopPct?: number | null },
): boolean {
  if (!cfg.rankLiveEligibleOnly) return true;
  if (
    trade
    && trade.segment !== 'FO'
    && trade.style === 'INTRADAY'
    && cfg.minStopPct > 0
    && trade.stopPct != null
    && trade.stopPct > 0
    && trade.stopPct + 1e-9 < cfg.minStopPct
  ) {
    return false;
  }
  if (!paperSkipped?.length) return true;
  const enforced = liveEnforcedSkips(cfg);
  return !paperSkipped.some((f) => enforced.has(f as PaperSkip));
}

/**
 * Whether LIVE's current filters, Claude's own aside, would have taken this
 * trade — the only trades Claude's verdict could decide in LIVE. Aggressive
 * PAPER also trades against the NIFTY, where Claude's REJECT mostly repeats
 * the market filter LIVE already applies (21 Dec 2026: 9 of 9 graded REJECTs),
 * so a study over all PAPER trades overstates what Claude would add in LIVE.
 */
export function claudeDecidesInLive(
  paperSkipped: readonly string[] | undefined,
  cfg: AutoConfig,
  trade?: { readonly style?: string; readonly segment?: 'EQ' | 'FO'; readonly stopPct?: number | null },
): boolean {
  return rankEligible(paperSkipped?.filter((s) => s !== 'CLAUDE_REJECT'), { ...cfg, rankLiveEligibleOnly: true }, trade);
}

/** Trades each side of a filter needs before the study gives a verdict. */
export const MIN_TRADES_FOR_FILTER_VERDICT = 20;

/**
 * Splits closed PAPER trades by whether each LIVE filter would have blocked
 * them (aggressive PAPER tags the ones it let through), so the forward data
 * says which filters protect LIVE and which only cost it trades.
 */
export function filterStudy(
  trades: ReadonlyArray<{ readonly rMultiple: number; readonly paperSkipped?: readonly string[] }>,
): FilterStudyRow[] {
  const avg = (rs: number[]): number | null =>
    rs.length ? Math.round((rs.reduce((a, r) => a + r, 0) / rs.length) * 1000) / 1000 : null;
  const filters: PaperSkip[] = ['MARKET', 'REL_STRENGTH', 'HTF_BIAS', 'DAILY_TREND', 'VWAP_STRETCH', 'PRICE_RANGE', 'ENTRY_LOCATION', 'STOP_FLOOR', 'LOW_RR', 'MIDDAY_CHOP', 'WEAK_SLOT', 'REENTRY', 'LATE_ENTRY', 'AI_REJECT', 'CLAUDE_REJECT', 'JUMPY_DAY', 'NARROW_MORNING', 'TWO_SIDED_CHOP', 'SECTOR_AGAINST', 'BREADTH_AGAINST', 'MOVE_GONE', 'EARLY_ENTRY'];
  return filters.map((filter) => {
    const blocked: number[] = [];
    const passed: number[] = [];
    for (const t of trades) (t.paperSkipped?.includes(filter) ? blocked : passed).push(t.rMultiple);
    const blockedExpectancyR = avg(blocked);
    const passedExpectancyR = avg(passed);
    const enough = blocked.length >= MIN_TRADES_FOR_FILTER_VERDICT && passed.length >= MIN_TRADES_FOR_FILTER_VERDICT;
    return {
      filter,
      blockedTrades: blocked.length,
      blockedExpectancyR,
      passedTrades: passed.length,
      passedExpectancyR,
      verdict: enough ? (blockedExpectancyR! < passedExpectancyR! ? 'HELPS' : 'HURTS') : null,
    };
  });
}

export type ClaudeVerdict = 'CONFIRM' | 'CAUTION' | 'REJECT';

export interface ClaudeStudyRow {
  readonly verdict: ClaudeVerdict;
  readonly trades: number;
  readonly expectancyR: number | null;
  readonly winRatePct: number | null;
  readonly sumR: number;
}

/**
 * How closed trades did by Claude's verdict at entry: does following Claude pay?
 * Only meaningful while PAPER trades Claude's rejects (`claudeEnforcePaper` off);
 * CAUTION trades at half size still count in R, so the rows compare like with like.
 */
export function claudeStudy(
  trades: ReadonlyArray<{ readonly rMultiple: number; readonly netPnl: number; readonly claudeVerdict?: ClaudeVerdict | null }>,
): ClaudeStudyRow[] {
  const verdicts: ClaudeVerdict[] = ['CONFIRM', 'CAUTION', 'REJECT'];
  return verdicts.map((verdict) => {
    const rows = trades.filter((t) => t.claudeVerdict === verdict);
    const sumR = rows.reduce((a, t) => a + t.rMultiple, 0);
    return {
      verdict,
      trades: rows.length,
      expectancyR: rows.length ? Math.round((sumR / rows.length) * 1000) / 1000 : null,
      winRatePct: rows.length ? Math.round((rows.filter((t) => t.netPnl > 0).length / rows.length) * 1000) / 10 : null,
      sumR: Math.round(sumR * 100) / 100,
    };
  });
}

/** Width of a time-of-day slot in `slotStudy`, minutes. */
export const SLOT_MINUTES = 30;
/** Trades a slot needs before the study may call it weak. */
export const MIN_TRADES_FOR_SLOT_VERDICT = 20;
/** A slot is weak at or below this expectancy (net R a trade) with profit factor under 0.8. */
export const WEAK_SLOT_MAX_R = -0.15;

/** The IST minute a slot starts at: 09:47 → 09:30 (570). */
export const slotOf = (minutesIst: number): number => Math.floor(minutesIst / SLOT_MINUTES) * SLOT_MINUTES;

export interface SlotStudyRow {
  /** IST minute of day the slot starts at. */
  readonly slot: number;
  /** "10:00–10:30". */
  readonly label: string;
  readonly trades: number;
  readonly expectancyR: number;
  readonly profitFactor: number | null;
  /** Enough trades, and they lost: LIVE pauses entries in this slot when `slotFilter` is on. */
  readonly weak: boolean;
}

/**
 * How LIVE-eligible cash intraday trades did by the half-hour they entered in.
 * A slot is weak with at least `MIN_TRADES_FOR_SLOT_VERDICT` trades, expectancy
 * at or below `WEAK_SLOT_MAX_R` and profit factor under 0.8 — chosen so a slot
 * needs a sustained loss, not one bad morning, to be paused.
 */
export function slotStudy(
  trades: ReadonlyArray<{ readonly rMultiple: number; readonly minutesIst: number }>,
): SlotStudyRow[] {
  const by = new Map<number, number[]>();
  for (const t of trades) {
    const slot = slotOf(t.minutesIst);
    const list = by.get(slot) ?? [];
    list.push(t.rMultiple);
    by.set(slot, list);
  }
  const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  return [...by].sort(([a], [b]) => a - b).map(([slot, rs]) => {
    const expectancyR = Math.round((rs.reduce((a, r) => a + r, 0) / rs.length) * 1000) / 1000;
    const won = rs.filter((r) => r > 0).reduce((a, r) => a + r, 0);
    const lost = -rs.filter((r) => r < 0).reduce((a, r) => a + r, 0);
    const profitFactor = lost > 0 ? Math.round((won / lost) * 100) / 100 : null;
    const weak = rs.length >= MIN_TRADES_FOR_SLOT_VERDICT && expectancyR <= WEAK_SLOT_MAX_R
      && profitFactor !== null && profitFactor < 0.8;
    return { slot, label: `${hhmm(slot)}–${hhmm(slot + SLOT_MINUTES)}`, trades: rs.length, expectancyR, profitFactor, weak };
  });
}

/** Closed trades a strategy needs before its own excursions set its LIVE target. */
export const MIN_TRADES_TO_LEARN_TARGET = 20;

/**
 * The target (in R) that would have banked the most over these closed trades:
 * a trade whose peak reached T books T less its charges, any other keeps the
 * result it really had. Searched in 0.1R steps from `minR` up to `maxR`, the
 * target the trades were taken with — they exit there, so their peaks say
 * nothing beyond it. Ties keep the larger target. Null with too few trades.
 */
export function learnedTargetR(
  samples: readonly ExcursionSample[],
  minR: number,
  maxR: number,
  minTrades = MIN_TRADES_TO_LEARN_TARGET,
): number | null {
  if (samples.length < minTrades || maxR <= 0) return null;
  const lo = Math.round(Math.max(1, minR) * 10);
  const hi = Math.round(maxR * 10);
  if (lo > hi) return null;
  let best = hi / 10;
  let bestTotal = -Infinity;
  for (let t10 = hi; t10 >= lo; t10--) {
    const t = t10 / 10;
    const total = samples.reduce((sum, x) => sum + (x.mfeR >= t ? t - x.costR : x.rMultiple), 0);
    if (total > bestTotal + 1e-9) {
      bestTotal = total;
      best = t;
    }
  }
  return best;
}

/**
 * The dashboard's strategy mode, expressed as the cash segments the live loop
 * may enter. `decide()` reads only segments, so a mode that is not mapped here
 * would change the label on the dashboard and nothing about what trades.
 */
export function segmentsForMode(
  mode: 'INTRADAY' | 'SWING' | 'BOTH',
  current: AutoConfig['segments'],
): AutoConfig['segments'] {
  return { ...current, intraday: mode !== 'SWING', swing: mode !== 'INTRADAY' };
}

/** Inverse of `segmentsForMode`, or null when neither cash segment is on. */
export function modeForSegments(s: AutoConfig['segments']): 'INTRADAY' | 'SWING' | 'BOTH' | null {
  if (s.intraday && s.swing) return 'BOTH';
  if (s.intraday) return 'INTRADAY';
  if (s.swing) return 'SWING';
  return null;
}

export type Route = 'EQ_INTRADAY' | 'EQ_SWING' | 'FNO';

/** Why a setup trades only on Claude's CONFIRM. */
export type ConfirmFor = 'UNRANKED' | 'FLAT_NIFTY' | 'AGAINST_NIFTY' | 'SECOND_ENTRY' | 'EARLY';

/** From this minute (09:25 IST) cash intraday entries follow the normal rules. */
export const NORMAL_ENTRY_MIN = 565;

/** Whether Claude's CONFIRM on this setup is tested by a second, deeper check (`claudeDoubleCheck`). */
export const needsDoubleCheck = (s: Pick<LiveSetup, 'confirmFor'>, cfg: Pick<AutoConfig, 'claudeDoubleCheck'>): boolean =>
  cfg.claudeDoubleCheck && s.confirmFor?.some((c) => c === 'UNRANKED' || c === 'EARLY') === true;

export interface LiveSetup extends HybridSetup {
  /** Since when this side + lead strategy has held continuously. */
  readonly stableSince: number;
  readonly stableSeconds: number;
  /** Analysis included the still-forming bar. */
  readonly partialBar: boolean;
  /** The 15-minute trend an intraday entry must agree with. */
  readonly bias: TrendBias | null;
  /** (price − session VWAP) ÷ 5-min ATR, signed; null when either is unknown. */
  readonly vwapStretchAtr?: number | null;
  /** The NIFTY's direction now; undefined when the analyser has no market data at all. */
  readonly marketSide?: Side | null;
  /** The stock's day change minus the NIFTY's, percentage points. */
  readonly relStrengthPct?: number | null;
  /** Stock-specific daily trend from completed prior daily bars (close vs EMA20 vs EMA50). */
  readonly dailyTrend?: Side | null;
  /** Where the price sits in today's range: 0 = day low, 1 = day high; null before today has a bar. */
  readonly dayRangePos?: number | null;
  /** Today's 09:15–10:15 high−low over the prior daily ATR; null until that hour has closed. */
  readonly morningRangeAtr?: number | null;
  /** Today's traded volume over this stock's usual volume by the same time (prior sessions held, about 5); recorded and shown, no rule reads it. */
  readonly relVolume?: number | null;
  /** Reason string when today's bars show two-sided chop (repeated VWAP whipsaw or dual ORB failure); null otherwise. */
  readonly twoSidedChopReason?: string | null;
  /** % of liquid same-sector NSE peers trading green today (0–100); null when sector/breadth unknown. */
  readonly sectorGreenPct?: number | null;
  /** % of the scanned stocks above their own session VWAP now (0–100); null when too few have a fresh bar. */
  readonly aboveVwapPct?: number | null;
  /** Close of the 5-min bar that ended 30 minutes before the last closed one, and today's high and low so far. */
  readonly closeBefore30?: number | null;
  readonly dayHigh?: number | null;
  readonly dayLow?: number | null;
  /** Average daily range (ATR-14 of prior sessions), rupees. */
  readonly dailyAtr?: number | null;
  /** Set when the live price has already made the setup untradeable. */
  readonly invalidReason: string | null;
  /** What autonomous mode would do with it right now, and what stops it. */
  route: Route | null;
  eligible: boolean;
  blockers: string[];
  /** LIVE filters this setup fails that aggressive PAPER let through (`paperAggressive`). */
  paperSkipped?: PaperSkip[];
  /** Strong enough to trade against the NIFTY direction, at `marketExemptSize` (see `marketStrongExempt`). */
  marketExempt?: boolean;
  /** Trades only on Claude CONFIRM; `confirmFor` says why. Not set in PAPER when Claude is off for it. */
  needsClaudeConfirm?: boolean;
  /** Led by a strategy outside the LIVE top N (`claudeConfirmUnranked`), or a strong setup without the NIFTY's direction: flat (`flatNiftyClaude`) or against it (`againstNiftyClaude`), or a second entry on the stock today (`secondEntryClaude`). */
  confirmFor?: ConfirmFor[];
  /** Set only when market-context rules are ALL that blocks it: which ones (see `claudeReviewable`). */
  contextBlocked?: PaperSkip[];
  /** Set only when its price levels are ALL that blocks it: Claude may re-plan them (`claudeReplan`). */
  levelsBlocked?: boolean;
}

/** Market-context rules whose blocks Claude reviews (`claudeReviewBlocked`). */
const REVIEW_CODES: ReadonlySet<PaperSkip> = new Set<PaperSkip>(['MARKET', 'HTF_BIAS', 'DAILY_TREND', 'LOW_RR']);

/** A cash-equity intraday setup that is sound but for `REVIEW_CODES`: worth Claude's opinion, never traded on it. */
export function claudeReviewable(s: Pick<LiveSetup, 'route' | 'eligible' | 'contextBlocked'>): boolean {
  return !s.eligible && s.route === 'EQ_INTRADAY' && (s.contextBlocked?.length ?? 0) > 0
    && s.contextBlocked!.every((c) => REVIEW_CODES.has(c));
}

/**
 * Market-context filters aggressive PAPER skips. Each paper trade records the
 * ones it failed, so its results show whether the filter earns its keep.
 * STOP_FLOOR is the intraday minimum stop (`minStopPct`, `minStopDailyAtr`);
 * the real charges-vs-risk check (`maxCostPctOfRisk`) still blocks in PAPER.
 */
export type PaperSkip = 'MARKET' | 'REL_STRENGTH' | 'HTF_BIAS' | 'DAILY_TREND' | 'VWAP_STRETCH' | 'PRICE_RANGE' | 'ENTRY_LOCATION' | 'STOP_FLOOR' | 'LOW_RR' | 'MIDDAY_CHOP' | 'WEAK_SLOT' | 'REENTRY' | 'LATE_ENTRY' | 'AI_REJECT'
  /** Claude Haiku rejected it while `claudeEnforcePaper` was off. */
  | 'CLAUDE_REJECT'
  /** A stock already past ±5% or a 7.5% day range: LIVE refuses it, PAPER trades it to learn. */
  | 'JUMPY_DAY'
  /** Entry after a first hour narrower than `narrowMorningAtr` × daily ATR. */
  | 'NARROW_MORNING'
  /** Repeated VWAP whipsaw (>= 4 crosses in 12 bars) or dual ORH+ORL failure today. */
  | 'TWO_SIDED_CHOP'
  /** Trend entry opposing same-sector peer breadth (< minSectorBreadthPct% green for BUY, > 100-min for SELL). */
  | 'SECTOR_AGAINST'
  /** Trend sell while most scanned stocks are above their session VWAP (`sellBreadthMaxPct`), or trend buy while most are below it (`buyBreadthMinPct`). */
  | 'BREADTH_AGAINST'
  /** Trend entry after the move: a long run in the last 30 minutes, or a day that has used its usual range (`lateEntryFilter`). */
  | 'MOVE_GONE'
  /** Cash intraday entry before 09:25 that PAPER took without Claude; LIVE takes it only on Claude's CONFIRM. */
  | 'EARLY_ENTRY'
  /** F&O option-planner vetoes aggressive PAPER records instead of obeying: chain bias against, IV/theta ceilings. */
  | 'OPTION_BIAS' | 'OPTION_COST';

export interface LiveAnalysis {
  readonly instrumentKey: string;
  readonly symbol: string;
  readonly ltp: number | null;
  readonly votes: StrategyVote[];
  readonly setups: LiveSetup[];
  readonly analyzedAt: number;
}

export interface Target {
  readonly instrumentKey: string;
  readonly symbol: string;
  /** Has an F&O desk entry — intraday setups may route to options. */
  readonly fnoUnderlying: boolean;
  /** Only an equity can be bought in the cash segment. */
  readonly cashTradeable: boolean;
  /** NSE industry, for the per-sector cap; null when unknown (indices, outside the Nifty 500). */
  readonly sector?: string | null;
  /** Today's move vs the previous close, and the day's high−low, both % of price. */
  readonly dayMovePct?: number;
  readonly dayRangePct?: number;
  /** F&O: smallest stop, % of price, worth an option's own noise, for a call (BUY) and a put (SELL). */
  readonly optionStopPct?: Readonly<Record<'BUY' | 'SELL', number | null>>;
}

/** Why an intraday stop is too small a move to buy an option for, or null. */
export function optionStopBlocker(style: 'INTRADAY' | 'SWING', side: 'BUY' | 'SELL', entry: number, stop: number, target: Pick<Target, 'optionStopPct'>): string | null {
  const min = target.optionStopPct?.[side] ?? null;
  if (style !== 'INTRADAY' || min === null || !(entry > 0)) return null;
  const pct = (Math.abs(entry - stop) / entry) * 100;
  return pct + 1e-9 < min ? `too small a move for an option: stop ${pct.toFixed(2)}% from entry (this option needs ${min.toFixed(2)}%)` : null;
}

/**
 * Before 15 Dec the universe skipped stocks past these (`pickUniverse` defaults),
 * so LIVE has no record on them; CUPID lost −1.2R three times in four PAPER trades.
 */
export const LIVE_MAX_DAY_MOVE_PCT = 5;
export const LIVE_MAX_DAY_RANGE_PCT = 7.5;

/** Why a cash intraday entry is on a too-jumpy stock for LIVE, or null. */
export function jumpyDayBlocker(style: 'INTRADAY' | 'SWING', route: Route | null, target: Pick<Target, 'dayMovePct' | 'dayRangePct'>): string | null {
  if (style !== 'INTRADAY' || route === 'FNO') return null;
  const move = target.dayMovePct ?? 0;
  const range = target.dayRangePct ?? 0;
  if (Math.abs(move) > LIVE_MAX_DAY_MOVE_PCT) return `jumpy day: ${move >= 0 ? '+' : ''}${move.toFixed(1)}% today (LIVE max ±${LIVE_MAX_DAY_MOVE_PCT}%)`;
  if (range > LIVE_MAX_DAY_RANGE_PCT) return `jumpy day: ${range.toFixed(1)}% day range (LIVE max ${LIVE_MAX_DAY_RANGE_PCT}%)`;
  return null;
}

export type RankCategory = 'INTRADAY' | 'SWING' | 'FNO';

export interface DecisionContext {
  /** Rules applied: `LIVE` also for a PAPER entry judged by LIVE's rules (`paperMirror`). */
  readonly mode: Mode;
  /** A PAPER entry under LIVE's rules: LIVE filters and strategy list, PAPER's own caps. */
  readonly paperMirror?: boolean;
  /** Strategy has a human-APPROVED registry version. */
  readonly approved: (strategyId: string) => boolean;
  /** In the top N of its style/route paper ranking (intraday, swing, and F&O rank separately). */
  readonly paperLive?: (strategyId: string, style: RankCategory) => boolean;
  /** Strategy's current ranking metrics across PAPER + LIVE (profitability, PF, composite score). */
  readonly strategyRank?: (strategyId: string, style: RankCategory) => StrategyRankSummary | null;
  readonly entriesToday: number;
  /** The entry session now (null outside both), and the entries already made in each. */
  readonly session?: EntrySession | null;
  readonly entriesBySession?: Readonly<Record<EntrySession, number>>;
  /** Seconds left before this symbol may be re-entered after an exit; 0 when free. */
  readonly reentryWaitSec?: (symbol: string) => number;
  /** What is open right now, for the portfolio limits. */
  readonly open?: {
    readonly total: number;
    readonly byStrategy: Readonly<Record<string, number>>;
    readonly bySide: Readonly<Record<'BUY' | 'SELL', number>>;
    readonly bySector?: Readonly<Record<string, number>>;
  };
  /** Recorded performance of a strategy in this mode, if any. */
  readonly record?: (strategyId: string) => StrategyRecord | null;
  /** Validation verdict on the parameters in use; null = never validated. */
  readonly verdict?: (strategyId: string) => { status: 'APPROVED' | 'VALIDATED' | 'REJECTED'; oosExpectancyR: number | null } | null;
  /** Target (R) learned from paper excursions for this strategy; null = use `targetR`. Read in LIVE only. */
  readonly learnedTargetR?: (strategyId: string, style?: RankCategory) => number | null;
  /** Current IST minute of day (0–1439) for intraday late-afternoon runway enforcement. */
  readonly minutesIst?: number;
  /** The `slotStudy` row for this IST minute when that slot is weak; null otherwise. */
  readonly weakSlot?: (minutesIst: number) => SlotStudyRow | null;
  /** This symbol already had an entry closed today (`onePerSymbolDay`). */
  readonly tradedToday?: (symbol: string) => boolean;
  /** How many entries on this symbol closed today (`secondEntryClaude`). */
  readonly tradesToday?: (symbol: string) => number;
  /** Why this stock is followed but may not be traded now (too little traded, wide spread, not allowed intraday); null = it may. */
  readonly stockBlock?: (symbol: string, minutesIst: number | undefined) => string | null;
}

/** Minutes a retest order may wait for its price. */
export const retestWaitMin = (timeframeMin: number, cfg: Pick<AutoConfig, 'retestBars' | 'retestMaxMin'>): number =>
  Math.min(cfg.retestBars * timeframeMin, cfg.retestMaxMin > 0 ? cfg.retestMaxMin : Infinity);

/** "HH:MM" of a minute of the day. */
const hhmm = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** Where a setup of this style on this target would be entered, or why it cannot be. */
export function routeFor(
  style: 'INTRADAY' | 'SWING',
  target: Target,
  cfg: AutoConfig,
  allowPaperFno = false,
): { route: Route | null; blocker: string | null } {
  // The segment toggles (dashboard strategy mode) hold in PAPER too, except
  // aggressive PAPER includes F&O so options build their own paper ranking.
  if (style === 'SWING') {
    return target.cashTradeable && cfg.segments.swing
      ? { route: 'EQ_SWING', blocker: null }
      : { route: null, blocker: target.cashTradeable ? 'swing segment off' : 'not cash-tradeable' };
  }
  if (target.fnoUnderlying && (cfg.segments.fno || allowPaperFno)) return { route: 'FNO', blocker: null };
  if (target.cashTradeable && cfg.segments.intraday) return { route: 'EQ_INTRADAY', blocker: null };
  return { route: null, blocker: target.fnoUnderlying ? 'F&O segment off' : target.cashTradeable ? 'intraday segment off' : 'not cash-tradeable' };
}

/** Return instrument keys whose last tick is missing or older than `maxAgeMs`. */
export function staleInstruments(
  keys: Iterable<string>,
  lastTickByKey: ReadonlyMap<string, number>,
  nowMs: number,
  maxAgeMs = 3000,
): string[] {
  const stale: string[] = [];
  for (const k of keys) {
    const last = lastTickByKey.get(k);
    if (last === undefined || nowMs - last >= maxAgeMs) stale.push(k);
  }
  return stale;
}

/** Reject an intraday entry when LTP has already bolted too far past signal close or breakout trigger. */
/** Swing setups by how the live price must confirm them (see `swingConfirmation`). */
const SWING_BREAKOUTS = new Set(['DONCHIAN_BREAKOUT', 'VCP_BREAKOUT_SWING', 'DARVAS_CHANDELIER_SWING', 'EPISODIC_PIVOT_SWING']);
const SWING_MEAN_REVERSION = new Set(['RSI_MEAN_REVERSION']);

/**
 * A swing setup the live price has not confirmed, or has already left behind.
 * Breakouts must hold the pivot and be ≤ 1 ATR past it; pullback and pattern
 * setups must trade above the signal bar's high (`signalEntry`) and be ≤ 0.5
 * ATR past it; a mean-reversion buy must not be chased > 0.25 ATR above the
 * signal close.
 */
export function swingConfirmationBlocker(
  setup: Pick<LiveSetup, 'style' | 'side' | 'entry' | 'barCloseEntry' | 'signalEntry' | 'atr' | 'primaryStrategyId'>,
  cfg: Pick<AutoConfig, 'swingConfirmation'>,
): string | null {
  if (setup.style !== 'SWING' || !cfg.swingConfirmation || !setup.atr || !(setup.atr > 0)) return null;
  const dir = setup.side === 'BUY' ? 1 : -1;
  const id = setup.primaryStrategyId;
  if (SWING_MEAN_REVERSION.has(id)) {
    if (setup.barCloseEntry === undefined) return null;
    const up = ((setup.entry - setup.barCloseEntry) * dir) / setup.atr;
    return up > 0.25 ? `mean-reversion entry ${up.toFixed(2)} ATR above the signal close (max 0.25) — the dip has bounced` : null;
  }
  const trigger = setup.signalEntry;
  if (trigger === undefined) return null;
  const past = ((setup.entry - trigger) * dir) / setup.atr;
  const breakout = SWING_BREAKOUTS.has(id);
  // A breakout may sit on its pivot; a pullback/pattern must trade through the signal bar's high.
  if (breakout ? past < -0.05 : past <= 0) {
    return breakout
      ? `back below the breakout pivot ₹${trigger.toFixed(2)} — the breakout has not held`
      : `not confirmed: price has not traded through the signal bar's ${dir > 0 ? 'high' : 'low'} ₹${trigger.toFixed(2)}`;
  }
  const cap = breakout ? 1 : 0.5;
  return past > cap ? `entry ${past.toFixed(2)} ATR past ${breakout ? 'the breakout pivot' : 'the signal bar'} (max ${cap}) — the move has left` : null;
}

export function chaseBlocker(
  setup: Pick<LiveSetup, 'style' | 'side' | 'entry' | 'barCloseEntry' | 'signalEntry' | 'atr' | 'primaryStrategyId'>,
  cfg: AutoConfig,
): string | null {
  if (setup.style === 'SWING') return swingConfirmationBlocker(setup, cfg);
  if (setup.style !== 'INTRADAY' || cfg.maxEntryChaseAtr <= 0 || !setup.atr || !(setup.atr > 0)) return null;
  const long = setup.side === 'BUY';
  const dir = long ? 1 : -1;
  if (setup.barCloseEntry !== undefined) {
    const slipAtr = ((setup.entry - setup.barCloseEntry) * dir) / setup.atr;
    if (slipAtr > cfg.maxEntryChaseAtr) {
      return `entry chased ${slipAtr.toFixed(2)} ATR past bar close (max ${cfg.maxEntryChaseAtr})`;
    }
  }
  const ranPastClose = setup.barCloseEntry === undefined || (setup.entry - setup.barCloseEntry) * dir > 0;
  if (ranPastClose && !getStrategy(setup.primaryStrategyId)?.counterTrend && setup.signalEntry !== undefined) {
    const trigCap = cfg.maxEntryChaseAtr * 1.5;
    const chaseAtr = ((setup.entry - setup.signalEntry) * dir) / setup.atr;
    if (chaseAtr > trigCap) {
      return `entry chased ${chaseAtr.toFixed(2)} ATR past breakout trigger ₹${setup.signalEntry.toFixed(2)} (max ${trigCap.toFixed(2)})`;
    }
  }
  return null;
}
/** Which symbols can be traded on this side? */
export const sideAllowed = (side: Side, tradeSide: AutoConfig['tradeSide']): boolean =>
  tradeSide === 'BOTH' || tradeSide === side;

/** Why this side cannot be entered on this route, or null. */
export function sideBlocker(side: Side, route: Route | null, cfg: AutoConfig): string | null {
  if (!sideAllowed(side, cfg.tradeSide)) return `direction filter is ${cfg.tradeSide === 'BUY' ? 'buy only' : 'short only'}`;
  if (side === 'SELL' && route === 'EQ_SWING') return 'swing SELL would sell delivery holdings — never automated';
  return null;
}

/**
 * Why an intraday entry this way is against the 15-minute trend, or null.
 * A trend strategy needs the trend with it; a counter-trend one (mean
 * reversion, traps, OI walls) fades moves by design, so it is stopped only
 * by a 15-minute trend running against it.
 */
export function biasBlocker(
  style: 'INTRADAY' | 'SWING', side: Side, bias: TrendBias | null, cfg: AutoConfig, strategyId?: string,
): string | null {
  if (!cfg.htfBias || style !== 'INTRADAY') return null;
  if (strategyId && getStrategy(strategyId)?.counterTrend) {
    return bias?.side && bias.side !== side ? `${side} fade against a 15-min trend — ${bias.reason}` : null;
  }
  if (!bias) return '15-min bias unavailable';
  if (cfg.htfBiasStrict) return bias.side === side ? null : `${side} against 15-min bias — ${bias.reason}`;
  if (bias.side && bias.side !== side) return `${side} against a 15-min trend — ${bias.reason}`;
  // An index has no VWAP; its EMAs carry the read alone.
  const read = bias.vwapSide ?? bias.emaSide;
  if (read !== side) {
    return bias.vwapSide ? `${side} with price on the wrong side of 15-min VWAP — ${bias.reason}` : `${side} against 15-min EMAs — ${bias.reason}`;
  }
  return null;
}

/** Why a trend entry this way chases a move already far from VWAP, or null. */
export function stretchBlocker(
  style: 'INTRADAY' | 'SWING', side: Side, stretch: number | null | undefined, cfg: AutoConfig, strategyId?: string,
): string | null {
  if (style !== 'INTRADAY' || !cfg.maxVwapStretchAtr || stretch == null) return null;
  if (strategyId && getStrategy(strategyId)?.counterTrend) return null;
  const along = side === 'BUY' ? stretch : -stretch;
  return along > cfg.maxVwapStretchAtr
    ? `${side} chases a move ${along.toFixed(1)} ATR from VWAP (max ${cfg.maxVwapStretchAtr})`
    : null;
}

/** Why a trend entry is against the market or in a stock the market is beating, or null. */
export function marketBlockers(
  setup: Pick<LiveSetup, 'style' | 'side' | 'primaryStrategyId' | 'marketSide' | 'relStrengthPct'>, target: Target, cfg: AutoConfig,
): string[] {
  const def = getStrategy(setup.primaryStrategyId);
  if (setup.style !== 'INTRADAY' || (def?.counterTrend && !def.marketAware)) return [];
  const out: string[] = [];
  if (cfg.marketFilter) {
    if (setup.marketSide === undefined) out.push('NIFTY data unavailable — market direction unknown');
    else if (!marketAllows(setup.side, setup.marketSide, setup.relStrengthPct ?? null, { flatRsPct: cfg.marketFlatRsPct, againstRsPct: cfg.marketAgainstRsPct })) {
      const need = setup.marketSide === null ? cfg.marketFlatRsPct : cfg.marketAgainstRsPct;
      const strong = need > 0 ? ` (and not ${need}% ${setup.side === 'BUY' ? 'ahead of' : 'behind'} it)` : '';
      out.push(`NIFTY ${setup.marketSide === null ? 'has no clear direction' : setup.marketSide === 'BUY' ? 'is rising' : 'is falling'} — no ${setup.side === 'BUY' ? 'longs' : 'shorts'}${strong}`);
    }
  }
  // An index or future has no "versus the index".
  if (cfg.relativeStrength && target.cashTradeable) {
    const rs = setup.relStrengthPct;
    const minRs = cfg.minRelStrengthPct ?? 0;
    if (rs == null) out.push('relative strength unknown');
    else {
      const along = setup.side === 'BUY' ? rs : -rs;
      if (minRs > 0 ? along < minRs : along <= 0) {
        out.push(`${rs >= 0 ? '+' : ''}${rs.toFixed(2)}% vs NIFTY — ${setup.side === 'BUY' ? 'weaker' : 'stronger'} than required (${minRs > 0 ? `≥ ${setup.side === 'BUY' ? '+' : '−'}${minRs.toFixed(2)}%` : 'beat NIFTY'})`);
      }
    }
  }
  return out;
}

/**
 * Stock-specific daily trend filter: blocks LIVE intraday trend entries that
 * directly fight an established daily trend (prior daily close vs EMA20 vs EMA50).
 * Neutral/mixed daily trends (`null`) pass cleanly; counter-trend strategies are exempt.
 */
export function dailyTrendBlocker(
  setup: Pick<LiveSetup, 'style' | 'side' | 'primaryStrategyId' | 'dailyTrend'>,
  cfg: Pick<AutoConfig, 'dailyTrendFilter'>,
): string | null {
  if (!cfg.dailyTrendFilter || setup.style !== 'INTRADAY' || getStrategy(setup.primaryStrategyId)?.counterTrend) return null;
  if (!setup.dailyTrend || setup.dailyTrend === setup.side) return null;
  return setup.side === 'BUY'
    ? 'long against daily downtrend (close < EMA20 < EMA50)'
    : 'short against daily uptrend (close > EMA20 > EMA50)';
}

/**
 * A trend entry against the stock's own day: a long below the session VWAP or
 * in the lower half of today's range, a short above VWAP or in the upper half.
 * Counter-trend strategies fade exactly that, so they are exempt.
 */
export function entryLocationBlocker(
  setup: Pick<LiveSetup, 'style' | 'side' | 'primaryStrategyId' | 'vwapStretchAtr' | 'dayRangePos'>, cfg: Pick<AutoConfig, 'entryLocationFilter'>,
): string | null {
  if (!cfg.entryLocationFilter || setup.style !== 'INTRADAY' || getStrategy(setup.primaryStrategyId)?.counterTrend) return null;
  const long = setup.side === 'BUY';
  const stretch = setup.vwapStretchAtr ?? null;
  if (stretch !== null && (long ? stretch < 0 : stretch > 0)) {
    return `${long ? 'long below' : 'short above'} the session VWAP — entering against the stock's own day`;
  }
  const pos = setup.dayRangePos ?? null;
  if (pos !== null && (long ? pos < 0.5 : pos > 0.5)) {
    return `${long ? 'long in the lower' : 'short in the upper'} half of today's range (${Math.round(pos * 100)}% of high−low)`;
  }
  return null;
}

/** Why a cash intraday entry follows a too-quiet first hour, or null. */
export function narrowMorningBlocker(
  setup: Pick<LiveSetup, 'style' | 'morningRangeAtr'>, route: Route | null, cfg: Pick<AutoConfig, 'narrowMorningFilter' | 'narrowMorningAtr'>,
): string | null {
  if (!cfg.narrowMorningFilter || setup.style !== 'INTRADAY' || route === 'FNO') return null;
  const r = setup.morningRangeAtr ?? null;
  return r !== null && r < cfg.narrowMorningAtr
    ? `quiet first hour: 09:15–10:15 range ${r.toFixed(2)}× daily ATR (min ${cfg.narrowMorningAtr}×) — moves after a narrow morning failed in the study`
    : null;
}

/** Why a cash intraday entry sits inside two-sided chop (repeated VWAP crosses or dual ORB break), or null. */
export function twoSidedChopBlocker(
  setup: Pick<LiveSetup, 'style' | 'twoSidedChopReason'>, route: Route | null, cfg: Pick<AutoConfig, 'chopFilter'>,
): string | null {
  if (!cfg.chopFilter || setup.style !== 'INTRADAY' || route === 'FNO') return null;
  return setup.twoSidedChopReason ? `two-sided chop: ${setup.twoSidedChopReason}` : null;
}

/** Why a cash intraday trend entry fights its own NSE sector's peer breadth, or null. Counter-trend fades are exempt. */
export function sectorBreadthBlocker(
  setup: Pick<LiveSetup, 'style' | 'side' | 'primaryStrategyId' | 'sectorGreenPct'>,
  route: Route | null,
  cfg: Pick<AutoConfig, 'sectorBreadthFilter' | 'minSectorBreadthPct'>,
): string | null {
  if (!cfg.sectorBreadthFilter || setup.style !== 'INTRADAY' || route === 'FNO') return null;
  if (getStrategy(setup.primaryStrategyId)?.counterTrend) return null;
  const green = setup.sectorGreenPct ?? null;
  if (green === null) return null;
  const minPct = cfg.minSectorBreadthPct ?? 35;
  if (setup.side === 'BUY' && green < minPct) {
    return `sector weak: only ${Math.round(green)}% of sector peers are green (min ${minPct}%)`;
  }
  if (setup.side === 'SELL' && green > 100 - minPct) {
    return `sector strong: ${Math.round(green)}% of sector peers are green (max ${100 - minPct}% for shorts)`;
  }
  return null;
}

/** Why a cash intraday trend entry fights the market's own stocks: a sell while most rise, a buy while most fall. Fades and F&O are exempt. */
export function breadthBlocker(
  setup: Pick<LiveSetup, 'style' | 'side' | 'primaryStrategyId' | 'aboveVwapPct'>,
  route: Route | null,
  cfg: Pick<AutoConfig, 'sellBreadthFilter' | 'sellBreadthMaxPct' | 'buyBreadthFilter' | 'buyBreadthMinPct'>,
): string | null {
  const above = setup.aboveVwapPct ?? null;
  if (above === null || setup.style !== 'INTRADAY' || route === 'FNO' || getStrategy(setup.primaryStrategyId)?.counterTrend) return null;
  if (setup.side === 'SELL') {
    return cfg.sellBreadthFilter && above > cfg.sellBreadthMaxPct
      ? `most stocks are rising: ${Math.round(above)}% are above their average price of the day (max ${cfg.sellBreadthMaxPct}% for a sell)`
      : null;
  }
  return cfg.buyBreadthFilter && above < cfg.buyBreadthMinPct
    ? `most stocks are falling: only ${Math.round(above)}% are above their average price of the day (min ${cfg.buyBreadthMinPct}% for a buy)`
    : null;
}

/** Bars of 5 minutes `lateEntryBlocker` looks back over: 30 minutes. */
const RUN_BARS = 6;
/**
 * Why an intraday trend entry comes after the move it wants to join, or null. Fades are exempt. Options on stocks too since
 * 1 Jan 2027: three years -0.12R (376) against -0.02R, worse in each year. Indexes (signal from a future) were not tested.
 */
export function lateEntryBlocker(
  setup: Pick<LiveSetup, 'style' | 'side' | 'primaryStrategyId' | 'entry' | 'atr' | 'dailyAtr' | 'closeBefore30' | 'dayHigh' | 'dayLow'> & { readonly instrumentKey?: string },
  route: Route | null,
  cfg: Pick<AutoConfig, 'lateEntryFilter' | 'maxRunAtr' | 'maxDayRangeAtr'>,
): string | null {
  if (!cfg.lateEntryFilter || setup.style !== 'INTRADAY' || (route === 'FNO' && !setup.instrumentKey?.startsWith('NSE_EQ|')) || getStrategy(setup.primaryStrategyId)?.counterTrend) return null;
  const buy = setup.side === 'BUY';
  const before = setup.closeBefore30 ?? null;
  const atrNow = setup.atr ?? 0;
  if (cfg.maxRunAtr > 0 && before !== null && atrNow > 0) {
    const run = ((setup.entry - before) * (buy ? 1 : -1)) / atrNow;
    if (run >= cfg.maxRunAtr) return `the move has already happened: ${buy ? 'up' : 'down'} ${run.toFixed(1)} ATR in the last 30 minutes (max ${cfg.maxRunAtr})`;
  }
  const [hi, lo, daily] = [setup.dayHigh ?? null, setup.dayLow ?? null, setup.dailyAtr ?? null];
  if (cfg.maxDayRangeAtr > 0 && hi !== null && lo !== null && daily !== null && daily > 0) {
    const range = (hi - lo) / daily;
    if (range >= cfg.maxDayRangeAtr) return `the day has used its range: high to low is already ${range.toFixed(2)}× a usual day (max ${cfg.maxDayRangeAtr}×)`;
  }
  return null;
}

/** Blockers that belong to the strategy itself, whatever the instrument. */
function strategyBlockers(
  strategyId: string, style: RankCategory, cfg: AutoConfig, ctx: DecisionContext, strong = false, claudeOverride = false,
): string[] {
  const blockers: string[] = [];
  if (cfg.strategies.length > 0 && !cfg.strategies.includes(strategyId)) {
    blockers.push(`${strategyId} not enabled`);
  }
  if (cfg.offStrategies.includes(strategyId)) blockers.push(`${strategyId} is switched off`);
  // Approved on share candles: that says nothing about options, except for the strategies that trade only options.
  const approved = ctx.approved(strategyId) && (style !== 'FNO' || getStrategy(strategyId)?.fnoOnly === true);
  const promotedByForward = cfg.liveFromPaper && Boolean(ctx.paperLive?.(strategyId, style));
  // Paper is where unproven strategies earn their record; real money only
  // follows a strategy a human approved or one that earned a LIVE slot on forward data.
  if (ctx.mode === 'LIVE' && !approved && !(promotedByForward || (cfg.liveFromPaper && strong) || claudeOverride)) {
    const label = style === 'FNO' ? 'f&o' : style.toLowerCase();
    blockers.push(cfg.liveFromPaper
      ? `${strategyId} has no APPROVED version (required in LIVE) and is not in the top ${cfg.liveTopStrategies} ${label} paper strategies${cfg.liveTopUnconditional ? '' : ` (needs ${cfg.liveMinPaperTrades}+ paper trades at ≥ ${cfg.liveMinPaperExpectancyR}R)`}${cfg.liveStrongOverride ? ` or a strong setup (quality ≥ ${cfg.liveStrongMinQuality}, ${cfg.liveStrongMinAgreeing}+ agreeing or positive profitability, none against)` : ''}`
      : `${strategyId} has no APPROVED version (required in LIVE)`);
  }
  const verdict = ctx.verdict?.(strategyId) ?? null;
  // PAPER includes every strategy unconditionally so forward data decides. In LIVE,
  // a stale Strategy Lab REJECTED verdict never overrides a strategy that proved itself
  // into the LIVE top N on real forward trades (`paperLive`).
  // Claude's CONFIRM stands in for the ranking, the validation verdict and the losing-record pause alike.
  if (ctx.mode === 'LIVE' && cfg.skipFailedStrategies && verdict?.status === 'REJECTED' && !promotedByForward && !claudeOverride) {
    const oos = verdict.oosExpectancyR;
    blockers.push(`${strategyId} failed validation${oos !== null ? ` (${oos.toFixed(2)}R out-of-sample)` : ''} — improve it in Strategy Lab`);
  }
  const rec = ctx.record?.(strategyId) ?? null;
  // LIVE only: in PAPER a strategy must keep trading to reach the ranking's sample.
  if (ctx.mode === 'LIVE' && cfg.pauseLosingStrategies && rec && rec.trades >= MIN_TRADES_TO_JUDGE && rec.expectancyR < 0 && !claudeOverride) {
    blockers.push(`${strategyId} paused: ${rec.expectancyR.toFixed(2)}R expectancy over its last ${rec.trades} ${ctx.mode === 'LIVE' ? 'live' : 'paper'} trades`);
  }
  return blockers;
}

/** `claudeConfirmUnranked` applies: LIVE rules (LIVE or mirrored PAPER), a cash equity route. */
function claudeMayRescue(route: Route | null, cfg: AutoConfig, ctx: DecisionContext): boolean {
  return cfg.claudeConfirmUnranked && ctx.mode === 'LIVE' && (route === 'EQ_INTRADAY' || route === 'EQ_SWING');
}

/** An F&O strategy with this many trades and a loss has had its chance in PAPER. */
export const FNO_LEARN_TRADES = 5;
/**
 * `fnoPaperUnranked`: F&O PAPER under LIVE's rules may trade a strategy outside the F&O list, so that it can earn a place
 * there. Without it only the strategies already listed could ever trade. Never in LIVE.
 */
function fnoPaperLearns(strategyId: string, route: Route | null, cfg: AutoConfig, ctx: DecisionContext): boolean {
  if (ctx.paperMirror !== true || route !== 'FNO' || !cfg.fnoPaperUnranked) return false;
  const rank = ctx.strategyRank?.(strategyId, 'FNO') ?? null;
  return !(rank && rank.trades >= FNO_LEARN_TRADES && rank.expectancyR < 0);
}

/**
 * May this vote lead a setup on this target? Only one that `decide()` would
 * not block for who it is or which way it points — so a tradeable signal is
 * never hidden behind a stronger one that could not be traded.
 */
export function canLead(
  vote: StrategyVote, target: Target, cfg: AutoConfig, ctx: DecisionContext, bias: TrendBias | null = null, stretch: number | null = null,
  closed: readonly Candle[] | null = null, peers?: readonly StrategyVote[], strict = false, claudeOverride = true,
): boolean {
  if (!vote.side) return false;
  const allowPaperFno = ctx.mode !== 'LIVE' && cfg.paperAggressive;
  const route = routeFor(vote.style, target, cfg, allowPaperFno).route;
  if (getStrategy(vote.strategyId)?.fnoOnly && route !== 'FNO') return false;
  if (!(allowPaperFno && route === 'FNO') && sideBlocker(vote.side, route, cfg)) return false;
  // Aggressive PAPER relaxes a filter here only when decide() will not enforce it either,
  // so a vote decide() will block never hides one that would pass. `strict` relaxes nothing.
  const relaxed = (code: PaperSkip): boolean =>
    !strict && ctx.mode !== 'LIVE' && cfg.paperAggressive && !(cfg.paperRespectFilters as readonly string[]).includes(code);
  if (!relaxed('HTF_BIAS') && biasBlocker(vote.style, vote.side, bias, cfg, vote.strategyId)) return false;
  if (!relaxed('VWAP_STRETCH') && stretchBlocker(vote.style, vote.side, stretch, cfg, vote.strategyId)) return false;
  // The minimum stop blocks most tight-stop votes; one that will be blocked
  // for it must not hide a wider-stop vote that would pass. Judged on the stop
  // the stop-cluster guard would leave, as decide() sees it. Skip equity minStopPct
  // on F&O routes: index 5m ATR is ~0.08% while option stops are 20–40% of premium.
  const guardedSignal = vote.style === 'INTRADAY' && cfg.stopClusterGuard && closed && vote.signal
    ? guardSignalStop(vote.signal, closed)
    : vote.signal;
  if (vote.style === 'INTRADAY' && route !== 'FNO' && cfg.minStopPct > 0 && guardedSignal && guardedSignal.entry > 0) {
    const stopPct = (Math.abs(guardedSignal.entry - guardedSignal.stopLoss) / guardedSignal.entry) * 100;
    const hardFloor = Math.min(MIN_VIABLE_STOP_PCT, cfg.minStopPct);
    // Hard floor (< 0.50%) always disqualifies a micro-stop vote so it never hides a valid 15m setup on the same stock.
    if (stopPct + 1e-9 < hardFloor) return false;
    if (!relaxed('STOP_FLOOR') && stopPct < cfg.minStopPct) return false;
  }
  // Nor may a stop too small for an option hide a wider setup on the same stock.
  if (route === 'FNO' && guardedSignal && vote.side && optionStopBlocker(vote.style, vote.side, guardedSignal.entry, guardedSignal.stopLoss, target)) return false;
  const rankKey: RankCategory = route === 'FNO' ? 'FNO' : vote.style;
  if (strategyBlockers(vote.strategyId, rankKey, cfg, ctx).length === 0) return true;
  if (fnoPaperLearns(vote.strategyId, route, cfg, ctx) && strategyBlockers(vote.strategyId, rankKey, cfg, ctx, false, true).length === 0) return true;
  // Outside the top N: may lead an equity entry that Claude will have to CONFIRM.
  if (claudeOverride && claudeMayRescue(route, cfg, ctx) && strategyBlockers(vote.strategyId, rankKey, cfg, ctx, false, true).length === 0) return true;
  // Outside the top N in LIVE: allow a high-conviction vote to lead when it forms
  // a strong setup with agreeing peers or proven positive profitability.
  if (ctx.mode !== 'LIVE' || !cfg.liveFromPaper || !cfg.liveStrongOverride) return false;
  const rank = ctx.strategyRank?.(vote.strategyId, rankKey) ?? null;
  const agreeing = peers ? peers.filter((p) => p !== vote && p.style === vote.style && p.side === vote.side && p.signal !== null) : [];
  const conflicting = peers ? peers.filter((p) => p.style === vote.style && p.side !== null && p.side !== vote.side && p.signal !== null) : [];
  const sig = guardedSignal ?? vote.signal;
  const rr = sig && Math.abs(sig.entry - sig.stopLoss) > 0
    ? Math.abs(sig.target - sig.entry) / Math.abs(sig.entry - sig.stopLoss)
    : rank && rank.rankR > 0 ? cfg.minRewardRisk : 0;
  const projectedQuality = sig && peers
    ? setupQuality(sig, agreeing.map((a) => a.signal!), conflicting.map((o) => o.signal!))
    : vote.confidence;
  const strong = isStrongSetup({
    primaryStrategyId: vote.strategyId,
    style: vote.style,
    quality: projectedQuality,
    rewardRisk: rr,
    agreeing: agreeing.map((a) => a.strategyId),
    conflicting: conflicting.map((o) => o.strategyId),
  }, cfg, ctx, rankKey);
  return strong && strategyBlockers(vote.strategyId, rankKey, cfg, ctx, true).length === 0;
}

/**
 * Should autonomous mode act on this setup? Pure, so every rule is testable.
 *
 * Returns ALL blockers, not just the first — the dashboard shows exactly why a
 * good-looking setup is not being traded.
 */
/**
 * Strong enough to trade LIVE outside the ranking's top N (see `liveStrongOverride`):
 * quality ≥ `liveStrongMinQuality` with none against AND either enough agreeing
 * strategies (`liveStrongMinAgreeing`) or positive profitability (`rankR > 0`, PF ≥ 1.0).
 */
export function isStrongSetup(
  setup: Pick<LiveSetup, 'primaryStrategyId' | 'style' | 'quality' | 'rewardRisk' | 'agreeing' | 'conflicting'>,
  cfg: AutoConfig,
  ctx?: Pick<DecisionContext, 'strategyRank'>,
  rankKey: RankCategory = setup.style,
): boolean {
  if (!cfg.liveStrongOverride || setup.conflicting.length > 0 || setup.quality < cfg.liveStrongMinQuality) {
    return false;
  }
  if (setup.agreeing.length >= cfg.liveStrongMinAgreeing) return true;
  const rank = ctx?.strategyRank?.(setup.primaryStrategyId, rankKey) ?? null;
  return rank !== null && rank.rankR > 0 && rank.profitFactor >= 1.0 && setup.rewardRisk >= cfg.minRewardRisk;
}

export function decide(
  setup: Omit<LiveSetup, 'route' | 'eligible' | 'blockers'>,
  target: Target,
  cfg: AutoConfig,
  ctx: DecisionContext,
): { route: Route | null; blockers: string[]; paperSkipped?: PaperSkip[]; marketExempt?: boolean; needsClaudeConfirm?: boolean; confirmFor?: ConfirmFor[]; contextBlocked?: PaperSkip[]; levelsBlocked?: boolean } {
  const blockers: string[] = [];
  /** Blocks a better entry, stop or target could cure. */
  let levelCount = 0;
  /** Blocks that came from a market-context rule, to tell them from hard ones. */
  const contextCodes = new Set<PaperSkip>();
  let contextCount = 0;
  // Which rules: PAPER's relaxed ones only for aggressive PAPER.
  const paper = ctx.mode !== 'LIVE';
  // Which caps: PAPER keeps its own (unlimited) caps also when judged by LIVE's rules.
  const paperCaps = paper || ctx.paperMirror === true;
  const allowPaperFno = paper && cfg.paperAggressive;
  const skipped: PaperSkip[] = [];
  // Aggressive PAPER tags every market-context filter as if it were on, so the
  // filter study measures each one even while it is switched off for LIVE.
  const study = paper && cfg.paperAggressive;
  const filterCfg: AutoConfig = study
    ? { ...cfg, htfBias: true, dailyTrendFilter: true, blockMiddayChop: true, slotFilter: true, onePerSymbolDay: true, marketFilter: true, relativeStrength: true, entryLocationFilter: true, narrowMorningFilter: true, chopFilter: true, sectorBreadthFilter: true, sellBreadthFilter: true, buyBreadthFilter: true, lateEntryFilter: true }
    : cfg;
  const liveEnforced = study ? liveEnforcedSkips(cfg) : null;
  /**
   * A market-context filter: blocks in LIVE, only noted in aggressive PAPER —
   * unless PAPER is told to respect it (`paperRespectFilters`) and LIVE has it on.
   */
  const context = (code: PaperSkip, reasons: ReadonlyArray<string | null>): void => {
    const hit = reasons.filter((r): r is string => r !== null);
    if (hit.length === 0) return;
    const respected = liveEnforced !== null && liveEnforced.has(code) && (cfg.paperRespectFilters as readonly string[]).includes(code);
    if (study && !respected) skipped.push(code);
    else {
      blockers.push(...hit);
      contextCodes.add(code);
      contextCount += hit.length;
      if (code === 'LOW_RR' || code === 'STOP_FLOOR') levelCount += hit.length;
    }
  };
  const { route, blocker } = routeFor(setup.style, target, cfg, allowPaperFno);
  if (blocker) blockers.push(blocker);
  if (getStrategy(setup.primaryStrategyId)?.fnoOnly && route !== 'FNO') {
    blockers.push(`${setup.primaryStrategyId} is an F&O-only option-chain strategy`);
  }
  const side = allowPaperFno && route === 'FNO' ? null : sideBlocker(setup.side, route, cfg);
  if (side) blockers.push(side);
  context('HTF_BIAS', [biasBlocker(setup.style, setup.side, setup.bias, filterCfg, setup.primaryStrategyId)]);
  context('DAILY_TREND', [dailyTrendBlocker(setup, filterCfg)]);
  context('VWAP_STRETCH', [stretchBlocker(setup.style, setup.side, setup.vwapStretchAtr, cfg, setup.primaryStrategyId)]);
  const chase = chaseBlocker(setup, cfg);
  if (chase) {
    blockers.push(chase);
    levelCount++;
  }
  // A strong setup may go against the NIFTY at reduced size (`marketStrongExempt`);
  // aggressive PAPER only tags the filter anyway, so the exemption is for LIVE.
  const marketHit = marketBlockers(setup, target, { ...filterCfg, relativeStrength: false });
  const marketExempt = !study && cfg.marketStrongExempt && marketHit.length > 0 && setup.marketSide !== undefined
    && setup.quality >= cfg.marketExemptMinQuality
    && setup.agreeing.length >= cfg.marketExemptMinAgreeing
    && setup.conflicting.length === 0;
  // The NIFTY alone does not stop a strong setup that Claude confirms (LIVE's rules; unknown NIFTY data still blocks).
  const strongForClaude = !marketExempt && marketHit.length > 0 && ctx.mode === 'LIVE' && route === 'EQ_INTRADAY'
    && setup.quality >= cfg.againstNiftyMinQuality && setup.conflicting.length === 0;
  const flatNifty = strongForClaude && cfg.flatNiftyClaude && setup.marketSide === null;
  const againstNifty = strongForClaude && cfg.againstNiftyClaude && setup.marketSide != null && setup.marketSide !== setup.side;
  if (!marketExempt && !flatNifty && !againstNifty) context('MARKET', marketHit);
  // One more entry on a stock already traded today: only a strong setup, and only on Claude's CONFIRM.
  const earlierTrades = setup.style === 'INTRADAY' && route !== 'FNO' && filterCfg.onePerSymbolDay && ctx.tradedToday?.(target.symbol)
    ? Math.max(1, ctx.tradesToday?.(target.symbol) ?? 1) : 0;
  const secondAllowed = earlierTrades === 1 && cfg.secondEntryClaude && ctx.mode === 'LIVE' && route === 'EQ_INTRADAY';
  const secondEntry = secondAllowed && setup.quality >= cfg.againstNiftyMinQuality && setup.conflicting.length === 0;
  context('REL_STRENGTH', marketBlockers(setup, target, { ...filterCfg, marketFilter: false }));
  context('ENTRY_LOCATION', [entryLocationBlocker(setup, filterCfg)]);
  context('JUMPY_DAY', [jumpyDayBlocker(setup.style, route, target)]);
  context('NARROW_MORNING', [narrowMorningBlocker(setup, route, filterCfg)]);
  context('TWO_SIDED_CHOP', [twoSidedChopBlocker(setup, route, filterCfg)]);
  context('SECTOR_AGAINST', [sectorBreadthBlocker(setup, route, filterCfg)]);
  context('BREADTH_AGAINST', [breadthBlocker(setup, route, filterCfg)]);
  context('MOVE_GONE', [lateEntryBlocker(setup, route, filterCfg)]);

  // PAPER under LIVE's rules still notes the switched-off filters whose record is too short to judge,
  // or their study would never reach a verdict. A note only: it blocks nothing.
  if (!study && ctx.paperMirror === true) {
    if (!cfg.narrowMorningFilter && narrowMorningBlocker(setup, route, { ...cfg, narrowMorningFilter: true })) skipped.push('NARROW_MORNING');
    if (!cfg.chopFilter && twoSidedChopBlocker(setup, route, { ...cfg, chopFilter: true })) skipped.push('TWO_SIDED_CHOP');
    if (!cfg.sectorBreadthFilter && sectorBreadthBlocker(setup, route, { ...cfg, sectorBreadthFilter: true })) skipped.push('SECTOR_AGAINST');
    if (breadthBlocker(setup, route, { ...cfg, sellBreadthFilter: !cfg.sellBreadthFilter, buyBreadthFilter: !cfg.buyBreadthFilter })) skipped.push('BREADTH_AGAINST');
    if (!cfg.lateEntryFilter && lateEntryBlocker(setup, route, { ...cfg, lateEntryFilter: true })) skipped.push('MOVE_GONE');
  }

  if (setup.invalidReason) blockers.push(setup.invalidReason);
  if (!cfg.enabled) blockers.push('autonomous mode off');
  if (setup.quality < cfg.minQuality) blockers.push(`quality ${setup.quality} < ${cfg.minQuality}`);
  // Broken R:R (< 1.25) always blocks; between 1.25 and cfg.minRewardRisk (e.g. 1.7) blocks in LIVE
  // and tags LOW_RR in aggressive PAPER so strategies keep building records without polluting LIVE rankings.
  if (setup.rewardRisk < Math.min(1.25, cfg.minRewardRisk)) {
    blockers.push(`R:R ${setup.rewardRisk.toFixed(2)} < ${cfg.minRewardRisk}`);
    levelCount++;
  } else if (setup.rewardRisk < cfg.minRewardRisk) {
    context('LOW_RR', [`R:R ${setup.rewardRisk.toFixed(2)} < ${cfg.minRewardRisk}`]);
  }
  // Equity stop floor does not apply to F&O options (planOption sizes stop on option premium).
  // Blocks in LIVE; aggressive PAPER takes the trade and tags it STOP_FLOOR for the filter study.
  if (setup.style === 'INTRADAY' && route !== 'FNO') {
    const stopPct = setup.entry > 0 ? (Math.abs(setup.entry - setup.stopLoss) / setup.entry) * 100 : 0;
    const dAtr = setup.dailyAtr ?? null;
    const stopAtr = dAtr !== null && dAtr > 0 ? Math.abs(setup.entry - setup.stopLoss) / dAtr : null;
    const hardFloor = Math.min(MIN_VIABLE_STOP_PCT, cfg.minStopPct);
    if (cfg.minStopPct > 0 && stopPct + 1e-9 < hardFloor) {
      blockers.push(`stop ${stopPct.toFixed(2)}% from entry — below ${hardFloor.toFixed(2)}% minimum viable floor (min ${cfg.minStopPct}%)`);
      levelCount++;
    } else {
      context('STOP_FLOOR', [
        cfg.minStopPct > 0 && stopPct < cfg.minStopPct
          ? `stop ${stopPct.toFixed(2)}% from entry — charges eat the edge (min ${cfg.minStopPct}%)` : null,
      ]);
    }
    context('STOP_FLOOR', [
      cfg.minStopDailyAtr > 0 && stopAtr !== null && stopAtr < cfg.minStopDailyAtr
        ? `stop ${stopAtr.toFixed(2)}× daily ATR from entry — inside the day's noise (min ${cfg.minStopDailyAtr}×)` : null,
    ]);
  }
  const smallMove = route === 'FNO' ? optionStopBlocker(setup.style, setup.side, setup.entry, setup.stopLoss, target) : null;
  if (smallMove) blockers.push(smallMove);
  if (setup.stableSeconds < cfg.confirmSeconds) blockers.push(`stable ${setup.stableSeconds}s < ${cfg.confirmSeconds}s`);
  if (setup.style === 'INTRADAY' && cfg.maxSetupAgeMin > 0) {
    // A 15m strategy holds its signal across its 15-minute bar; never mark it stale mid-bar.
    const maxAgeMin = getStrategy(setup.primaryStrategyId)?.timeframe === '15m'
      ? Math.max(cfg.maxSetupAgeMin, 18)
      : cfg.maxSetupAgeMin;
    if (setup.stableSeconds > maxAgeMin * 60) {
      blockers.push(`stale: signalling for ${Math.floor(setup.stableSeconds / 60)} min (max ${maxAgeMin}) — waiting for a fresh setup`);
    }
  }
  if (route !== 'FNO') {
    context('PRICE_RANGE', [
      cfg.minPrice > 0 && setup.entry < cfg.minPrice ? `price ₹${setup.entry.toFixed(2)} < min ₹${cfg.minPrice}` : null,
      cfg.maxPrice > 0 && cfg.maxPrice < 500000 && setup.entry > cfg.maxPrice ? `price ₹${setup.entry.toFixed(2)} > max ₹${cfg.maxPrice}` : null,
    ]);
  }
  const rankKey: RankCategory = route === 'FNO' ? 'FNO' : setup.style;
  const strong = isStrongSetup(setup, cfg, ctx, rankKey);
  const stratBlocks = strategyBlockers(setup.primaryStrategyId, rankKey, cfg, ctx, strong);
  const unranked = stratBlocks.length > 0 && claudeMayRescue(route, cfg, ctx)
    && strategyBlockers(setup.primaryStrategyId, rankKey, cfg, ctx, strong, true).length === 0;
  const learning = stratBlocks.length > 0 && fnoPaperLearns(setup.primaryStrategyId, route, cfg, ctx)
    && strategyBlockers(setup.primaryStrategyId, rankKey, cfg, ctx, strong, true).length === 0;
  if (!unranked && !learning) blockers.push(...stratBlocks);
  if (route === 'EQ_INTRADAY') {
    const from = cfg.strategyFromMin[setup.primaryStrategyId];
    if (from !== undefined && ctx.minutesIst !== undefined && ctx.minutesIst < from) blockers.push(`${setup.primaryStrategyId} trades only from ${hhmm(from)}`);
    const held = ctx.stockBlock?.(target.symbol, ctx.minutesIst);
    if (held) blockers.push(held);
  }
  const beforeNormal = setup.style === 'INTRADAY' && route !== 'FNO' && ctx.minutesIst !== undefined && ctx.minutesIst < NORMAL_ENTRY_MIN;
  // The first candle closes at 09:20: from then a strong setup with the NIFTY may go before 09:25, on Claude's CONFIRM.
  const early = beforeNormal && cfg.earlyStrongEntries && ctx.minutesIst! >= SESSION.ENTRY_START && ctx.mode === 'LIVE' && route === 'EQ_INTRADAY'
    && setup.quality >= cfg.againstNiftyMinQuality && setup.conflicting.length === 0 && setup.marketSide === setup.side;
  const confirmFor: ConfirmFor[] = [...(unranked ? ['UNRANKED' as const] : []), ...(flatNifty ? ['FLAT_NIFTY' as const] : []), ...(againstNifty ? ['AGAINST_NIFTY' as const] : []), ...(secondEntry ? ['SECOND_ENTRY' as const] : []), ...(early ? ['EARLY' as const] : [])];
  // PAPER with Claude switched off for it trades these without the CONFIRM. LIVE would not on the rules alone, so the
  // NIFTY and second-entry ones are tagged and stay out of LIVE's ranking; an unranked strategy earns its place this way.
  const withoutClaude = ctx.paperMirror === true && !claudeRules(cfg, 'PAPER').ask;
  if (withoutClaude && (flatNifty || againstNifty)) skipped.push('MARKET');
  if (withoutClaude && secondEntry) skipped.push('REENTRY');
  if (withoutClaude && early) skipped.push('EARLY_ENTRY');
  const dailyCap = paperCaps ? cfg.paperMaxEntriesPerDay : cfg.maxEntriesPerDay;
  if (ctx.entriesToday >= dailyCap) blockers.push(`daily entry cap ${dailyCap} reached`);
  if (beforeNormal && !early) {
    blockers.push(cfg.earlyStrongEntries && ctx.mode === 'LIVE' && ctx.minutesIst! >= SESSION.ENTRY_START
      ? `before 09:25 only a strong setup with the NIFTY trades (quality ${cfg.againstNiftyMinQuality} or more, no strategy against it)`
      : 'opening whip window (09:15–09:24 IST) — waiting for 09:25 opening range liquidity');
  }
  if (setup.style === 'INTRADAY' && route !== 'FNO' && filterCfg.blockMiddayChop && ctx.minutesIst !== undefined && ctx.minutesIst >= 690 && ctx.minutesIst < 810) {
    context('MIDDAY_CHOP', ['midday chop window (11:30–13:30 IST) — LIVE entries paused until 13:30 afternoon session']);
  }
  const weakSlot = setup.style === 'INTRADAY' && route !== 'FNO' && filterCfg.slotFilter && ctx.minutesIst !== undefined
    ? ctx.weakSlot?.(ctx.minutesIst) ?? null
    : null;
  if (weakSlot) {
    context('WEAK_SLOT', [`${weakSlot.label} IST entries lost ${weakSlot.expectancyR.toFixed(2)}R a trade over ${weakSlot.trades} LIVE-eligible trades — LIVE waits for a stronger time of day`]);
  }
  if (setup.style === 'INTRADAY' && route !== 'FNO' && cfg.lastIntradayEntryMin > 0 && ctx.minutesIst !== undefined && ctx.minutesIst >= cfg.lastIntradayEntryMin) {
    const hh = String(Math.floor(cfg.lastIntradayEntryMin / 60)).padStart(2, '0');
    const mm = String(cfg.lastIntradayEntryMin % 60).padStart(2, '0');
    context('LATE_ENTRY', [`past ${hh}:${mm} IST intraday entry cutoff — insufficient runway before 15:05 square-off`]);
  }
  // Between the LIVE intraday entry sessions only the strongest intraday setups go
  // (swing delivery trades are multi-day and exempt from intraday session caps).
  if (setup.style === 'INTRADAY' && !paper && ctx.session === null && cfg.offWindowQuality) {
    if (setup.quality < cfg.offWindowMinQuality) blockers.push(`outside the entry sessions: quality ${setup.quality} < ${cfg.offWindowMinQuality}`);
    if (setup.agreeing.length < cfg.offWindowMinAgreeing) {
      blockers.push(`outside the entry sessions: ${setup.agreeing.length} other strateg${setup.agreeing.length === 1 ? 'y agrees' : 'ies agree'} (needs ${cfg.offWindowMinAgreeing})`);
    }
    if (setup.conflicting.length > 0) blockers.push(`outside the entry sessions: ${setup.conflicting.length} strateg${setup.conflicting.length === 1 ? 'y disagrees' : 'ies disagree'}`);
  }
  if (setup.style === 'INTRADAY' && !paperCaps && ctx.session && ctx.entriesBySession) {
    const cap = ctx.session === 'MORNING' ? cfg.maxEntriesMorning : cfg.maxEntriesAfternoon;
    if (ctx.entriesBySession[ctx.session] >= cap) blockers.push(`${ctx.session.toLowerCase()} entry cap ${cap} reached`);
  }
  const wait = ctx.reentryWaitSec?.(target.symbol) ?? 0;
  if (wait > 0) blockers.push(`re-entry cooldown: ${target.symbol} closed recently, ${wait}s left`);
  if (earlierTrades > 0 && !secondEntry) {
    context('REENTRY', [`${target.symbol} already traded today — ${secondAllowed
      ? `a second entry needs quality ${cfg.againstNiftyMinQuality} or more and no strategy against it`
      : earlierTrades > 1 && cfg.secondEntryClaude ? 'at most two entries per stock per day' : 'one LIVE entry per stock per day'}`]);
  }

  // Portfolio: several entries from one strategy, or all on one side, are one
  // correlated bet sized as several. Cap the concentration, not just the count.
  if (ctx.open) {
    const maxOpen = paperCaps ? cfg.paperMaxOpenPositions : cfg.maxOpenPositions;
    const [perStrategy, perSide, perSector] = paperCaps
      ? [cfg.paperMaxPerStrategy, cfg.paperMaxSameSide, cfg.paperMaxPerSector]
      : [cfg.maxPerStrategy, cfg.maxSameSide, cfg.maxPerSector];
    if (ctx.open.total >= maxOpen) blockers.push(`${ctx.open.total} positions open (max ${maxOpen})`);
    const byLead = ctx.open.byStrategy[setup.primaryStrategyId] ?? 0;
    if (byLead >= perStrategy) blockers.push(`${byLead} open from ${setup.primaryStrategyId} (max ${perStrategy})`);
    const sameSide = ctx.open.bySide[setup.side] ?? 0;
    if (sameSide >= perSide) blockers.push(`${sameSide} ${setup.side === 'BUY' ? 'long' : 'short'} positions open (max ${perSide})`);
    const inSector = target.sector ? ctx.open.bySector?.[target.sector] ?? 0 : 0;
    if (target.sector && inSector >= perSector) blockers.push(`${inSector} open in ${target.sector} (max ${perSector} per sector)`);
  }

  // Deduplicate any repeated skip tags (e.g. STOP_FLOOR from both % and daily ATR).
  const uniqueSkipped = skipped.length > 0 ? [...new Set(skipped)] : undefined;
  return {
    route, blockers, ...(uniqueSkipped ? { paperSkipped: uniqueSkipped } : {}), ...(marketExempt ? { marketExempt } : {}),
    ...(confirmFor.length > 0 ? { ...(withoutClaude ? {} : { needsClaudeConfirm: true }), confirmFor } : {}),
    ...(contextCount > 0 && contextCount === blockers.length ? { contextBlocked: [...contextCodes] } : {}),
    ...(levelCount > 0 && levelCount === blockers.length && route === 'EQ_INTRADAY' ? { levelsBlocked: true } : {}),
  };
}

// Shared with the dashboard and scanner so every view prices a setup the same way.
export { repriceToMarket } from '@tradeforger/strategy';

/** Merge candle arrays by timestamp; later sources win (the live bar beats a stale REST bar). */
export function mergeCandles(...sources: ReadonlyArray<readonly Candle[]>): Candle[] {
  const byTs = new Map<number, Candle>();
  for (const src of sources) for (const c of src) byTs.set(c.ts, c);
  return [...byTs.values()].sort((a, b) => a.ts - b.ts);
}

const BAR_MS = 5 * 60_000;

/** Completed 14-day Daily ATR from prior sessions (excluding today's partial daily bar if present). */
export function priorDailyAtr(daily: readonly Candle[], todayKey: string): number | null {
  if (daily.length === 0) return null;
  const last = daily[daily.length - 1]!;
  const completed = istDateKey(new Date(last.ts)) === todayKey ? daily.slice(0, -1) : daily;
  if (completed.length < 15) return null;
  const a = latest(atr(completed, 14));
  return a !== null && a > 0 ? a : null;
}

export interface TargetRestateOptions {
  readonly dailyAtr?: number | null;
  readonly dayOpen?: number | null;
  readonly maxDailyAtrMultiple?: number;
  /** Least distance from entry to the cap, in daily ATRs; less invalidates the setup. */
  readonly minRoomDailyAtr?: number;
  /** Minutes left until intraday square-off; shrinks max ADR cap smoothly in the afternoon. */
  readonly sessionMinutesLeft?: number | null;
  /** Closed intraday candles for structural resistance/support target snapping (`structureTarget`). */
  readonly closed?: readonly Candle[];
  /** Snap target just inside overhead structure (PDH/ORH/EQH/day-high) when >= 1.1R away. */
  readonly useStructureTarget?: boolean;
  /** Current IST minute of day for empirical `remainingMoveAtr` envelope capping. */
  readonly minutesIst?: number | null;
}

/**
 * The setup with its lead's target restated at `r` times the risk, for a
 * trend strategy, optionally capped at `dayOpen ± effectiveMaxAdr × DailyATR`,
 * empirical remaining intraday move, and overhead structural resistance.
 * Counter-trend targets (VWAP, the far OI wall) are levels, not multiples, and
 * stay as the strategy set them.
 */
export function restateTarget(s: HybridSetup, r: number, opts?: TargetRestateOptions): HybridSetup {
  if (getStrategy(s.primaryStrategyId)?.counterTrend) return s;
  const lead = s.votes.find((v) => v.strategyId === s.primaryStrategyId);
  if (!lead?.signal) return s;
  const risk = Math.abs(lead.signal.entry - lead.signal.stopLoss);
  const dir = lead.signal.side === 'BUY' ? 1 : -1;
  let target = r > 0 ? Math.round(lead.signal.entry + dir * risk * r) : lead.signal.target;

  const extraReasons: string[] = [];
  let adrCapped = false;
  let adrExhausted = false;
  let adrMoved = 0;
  let adrLimit = 0;
  if (opts?.maxDailyAtrMultiple && opts.maxDailyAtrMultiple > 0 && opts.dailyAtr && opts.dailyAtr > 0 && opts.dayOpen && opts.dayOpen > 0) {
    const timeScale = opts.sessionMinutesLeft != null && opts.sessionMinutesLeft > 0 && opts.sessionMinutesLeft < 225
      ? Math.max(0.5, opts.sessionMinutesLeft / 225)
      : 1;
    const effectiveAdrCap = opts.maxDailyAtrMultiple * timeScale;
    const capPaise = Math.round((opts.dayOpen + dir * effectiveAdrCap * opts.dailyAtr) * 100);
    if (dir === 1 ? target > capPaise : target < capPaise) {
      if (dir === 1 ? capPaise <= lead.signal.entry : capPaise >= lead.signal.entry) {
        adrExhausted = true;
        adrMoved = ((lead.signal.entry - opts.dayOpen * 100) * dir) / (opts.dailyAtr * 100);
        adrLimit = effectiveAdrCap;
      } else {
        target = capPaise;
        adrCapped = true;
        extraReasons.push(`target capped within ${opts.maxDailyAtrMultiple}× Daily ATR`);
      }
    }
    const room = ((capPaise - lead.signal.entry) * dir) / (opts.dailyAtr * 100);
    if (!adrExhausted && opts.minRoomDailyAtr && opts.minRoomDailyAtr > 0 && room < opts.minRoomDailyAtr) {
      return {
        ...s,
        rewardRisk: 0,
        invalidReason: `only ${Math.max(0, room).toFixed(2)}× daily ATR of the day's range left (min ${opts.minRoomDailyAtr})`,
      };
    }
  }

  if (adrExhausted) {
    return {
      ...s,
      rewardRisk: 0,
      invalidReason: `already moved ${adrMoved.toFixed(2)}× its usual day from the open (limit now ${adrLimit.toFixed(2)}×) — no room left for the target`,
    };
  }

  // Empirical remaining-move cap (active movers scale ~1.5x unconditional 30th-percentile range;
  // never fabricate an artificial upward floor so genuinely exhausted setups fall below minRewardRisk and skip).
  if (opts?.minutesIst != null && opts.dailyAtr && opts.dailyAtr > 0 && opts.dayOpen && opts.dayOpen > 0 && risk > 0) {
    const entryRs = paiseToRupees(lead.signal.entry);
    const remAtr = remainingMoveAtr(lead.signal.side, entryRs, opts.dayOpen, opts.dailyAtr, opts.minutesIst, 30);
    if (remAtr !== null && remAtr > 0) {
      const remCap = Math.round((entryRs + dir * remAtr * opts.dailyAtr * 1.5) * 100);
      if (dir === 1 ? remCap <= lead.signal.entry : remCap >= lead.signal.entry) {
        return {
          ...s,
          rewardRisk: 0,
          invalidReason: `empirical remaining move exhausted (${remAtr.toFixed(2)}× ADR left before square-off)`,
        };
      }
      if (dir === 1 ? target > remCap : target < remCap) {
        target = remCap;
        adrCapped = true;
        extraReasons.push(`target capped to empirical remaining move (${remAtr.toFixed(2)}× ADR)`);
      }
    }
  }

  // Structural target snapping: pull target just inside overhead resistance/support
  // (PDH/PDL, ORH/ORL, EQH/EQL, stale >=30m session extreme) from 0.6R onward so close walls
  // reduce R:R below minRewardRisk and cause decide() to skip rather than trade straight into supply.
  if (opts?.useStructureTarget && opts.closed && opts.closed.length >= 16 && risk > 0) {
    const entryRs = paiseToRupees(lead.signal.entry);
    const stopRs = paiseToRupees(lead.signal.stopLoss);
    const targetRs = paiseToRupees(target as typeof lead.signal.target);
    const snapped = structureTarget(lead.signal.side, entryRs, stopRs, targetRs, opts.closed, { minR: 0.6, bufferR: 0.1 });
    if (snapped) {
      const snappedPaise = Math.round(snapped.target * 100);
      const snappedRR = ((snappedPaise - lead.signal.entry) * dir) / risk;
      if (snappedRR > 0 && (dir === 1 ? snappedPaise < target : snappedPaise > target)) {
        target = snappedPaise;
        adrCapped = true;
        extraReasons.push(`target snapped inside ${snapped.level.kind} ₹${snapped.level.price.toFixed(2)}`);
      }
    }
  }

  if (target <= 0) return s;
  const signedDist = (target - lead.signal.entry) * dir;
  const actualRR = risk > 0 && signedDist > 0 ? Math.round((signedDist / risk) * 100) / 100 : 0;
  if (target === lead.signal.target && !adrCapped) return s;
  const signal = { ...lead.signal, target: target as typeof lead.signal.target };
  return {
    ...s,
    target: paiseToRupees(signal.target),
    rewardRisk: actualRR,
    votes: s.votes.map((v) => (v === lead ? { ...v, signal } : v)),
    ...(extraReasons.length > 0 ? { reasons: [...s.reasons, ...extraReasons] } : {}),
  };
}

/**
 * The setup with its lead's stop moved out of any stop cluster, and its
 * reward:risk restated for the new stop. The lead vote's signal carries the
 * same stop, since that is what the entry is placed from.
 */
export function guardSetupStop(s: HybridSetup, closed: readonly Candle[]): HybridSetup {
  const lead = s.votes.find((v) => v.strategyId === s.primaryStrategyId);
  if (!lead?.signal) return s;
  const signal = guardSignalStop(lead.signal, closed);
  if (signal === lead.signal) return s;
  const [entry, stop, target] = [signal.entry, signal.stopLoss, signal.target].map(paiseToRupees) as [number, number, number];
  return {
    ...s,
    stopLoss: stop,
    rewardRisk: Math.round((Math.abs(target - entry) / Math.abs(entry - stop)) * 100) / 100,
    votes: s.votes.map((v) => (v === lead ? { ...v, signal } : v)),
    reasons: [...s.reasons, signal.reasons[signal.reasons.length - 1]!],
  };
}

/**
 * How long `strategyId` has already been signalling `side`, from the closed
 * bars before the last: walk back one bar at a time while it still fires the
 * same way, up to `maxBars`. Run when a setup is first seen — after a restart
 * or on a newly picked stock — so a signal that has stood all morning is not
 * taken for a new one.
 */
export function signalAgeMs(
  strategyId: string, side: Side, closed: readonly Candle[], daily: readonly Candle[],
  params: Params | undefined, maxBars: number, ctx: { instrumentKey: string; symbol: string }, now?: number,
): number {
  const def = getStrategy(strategyId);
  if (!def || def.timeframe === '1d') return 0;
  const is15m = def.timeframe === '15m';
  const series = is15m ? completeBars15(closed) : closed;
  const stepMs = is15m ? 3 * BAR_MS : BAR_MS;
  const profile = def.create(params);
  let bars = 0;
  while (bars < maxBars) {
    const past = series.slice(0, series.length - 1 - bars);
    const last = past[past.length - 1];
    if (!last) break;
    const s = profile.evaluate({ ...ctx, candles: past, higherTf: daily, clock: new FixedClock(new Date(last.ts + stepMs)) });
    if (!s || s.side !== side) break;
    bars++;
  }
  // The signal has stood since the bar it came from closed, not since it was
  // first seen: on a 15-min bar that is up to 15 minutes the earlier bars miss.
  const latestBar = series[series.length - 1];
  const sinceClose = now !== undefined && latestBar ? Math.max(0, now - (latestBar.ts + stepMs)) : 0;
  return bars * stepMs + sinceClose;
}

/** How far the price sits from today's VWAP in 5-min ATRs, signed, from closed bars. */
/** Where the price sits in today's high–low range (0 = low, 1 = high), from today's closed bars. */
export function dayRangePosition(closed: readonly Candle[], todayKey: string, ltp: number | null): number | null {
  const today = closed.filter((c) => istDateKey(new Date(c.ts)) === todayKey);
  if (today.length === 0) return null;
  const price = ltp ?? today[today.length - 1]!.close;
  const hi = Math.max(price, ...today.map((c) => c.high));
  const lo = Math.min(price, ...today.map((c) => c.low));
  return hi > lo ? (price - lo) / (hi - lo) : null;
}

/** First hour (09:15–10:15 IST) high−low over `dailyAtr`, once all twelve 5-min bars have closed; null before or without ATR. */
export function morningRangeAtr(closed: readonly Candle[], todayKey: string, dailyAtr: number | null): number | null {
  if (dailyAtr === null || !(dailyAtr > 0)) return null;
  const first = closed.filter((c) => {
    if (istDateKey(new Date(c.ts)) !== todayKey) return false;
    const m = istMinutes(new Date(c.ts));
    return m >= SESSION.OPEN && m < SESSION.OPEN + 60;
  });
  if (first.length < 12) return null;
  return (Math.max(...first.map((c) => c.high)) - Math.min(...first.map((c) => c.low))) / dailyAtr;
}

/** Fewer prior sessions than this say little about what is usual. */
const REL_VOLUME_MIN_SESSIONS = 3;

/**
 * Today's volume so far over the stock's average by the same time of day (1 = usual, 2 = twice), from
 * closed 5-min bars; null with too few prior sessions. 28 Dec 2026 study, 46 sessions, 16,384 setups:
 * below 0.7 `-0.27R`, above 2.5 `-0.12R`, in steps and in both halves; among setups that passed every
 * rule it did not separate, so it is only recorded and shown.
 */
export function relativeVolume(closed: readonly Candle[], todayKey: string): number | null {
  const byDay = new Map<string, Candle[]>();
  for (const c of closed) {
    const day = istDateKey(new Date(c.ts));
    const bars = byDay.get(day);
    if (bars) bars.push(c); else byDay.set(day, [c]);
  }
  const today = byDay.get(todayKey);
  if (!today) return null;
  const upTo = istMinutes(new Date(today[today.length - 1]!.ts));
  const sum = (bars: readonly Candle[]): number => bars.reduce((n, c) => (istMinutes(new Date(c.ts)) <= upTo ? n + c.volume : n), 0);
  const prior = [...byDay].filter(([day]) => day < todayKey).map(([, bars]) => sum(bars)).filter((v) => v > 0);
  if (prior.length < REL_VOLUME_MIN_SESSIONS) return null;
  return sum(today) / (prior.reduce((a, b) => a + b, 0) / prior.length);
}

/**
 * Detects two-sided intraday chop on today's closed 5-min bars (Gujral & Vaidya §1/§11/§13):
 *  1) Price closed on opposite sides of session VWAP >= 4 times within the last 12 bars; OR
 *  2) After the 15-min opening range closed, price closed BOTH above ORH and below ORL today.
 * Returns a human-readable reason string when chopped, or null.
 */
export function twoSidedChopReason(closed: readonly Candle[], todayKey: string): string | null {
  const today = closed.filter((c) => istDateKey(new Date(c.ts)) === todayKey);
  if (today.length < 6) return null;
  const vw = vwap(today);
  const start = Math.max(0, today.length - 12);
  let crosses = 0;
  let prevSign = 0;
  for (let i = start; i < today.length; i++) {
    const v = vw[i];
    if (v == null || !(v > 0)) continue;
    const diff = today[i]!.close - v;
    const sign = diff > 0 ? 1 : diff < 0 ? -1 : 0;
    if (sign !== 0) {
      if (prevSign !== 0 && sign !== prevSign) crosses++;
      prevSign = sign;
    }
  }
  if (crosses >= 4) return `${crosses} VWAP crosses in last ${today.length - start} bars`;

  // Dual opening-range failure: closed both above 15-min ORH and below 15-min ORL.
  const orb = today.filter((c) => {
    const m = istMinutes(new Date(c.ts));
    return m >= SESSION.OPEN && m < SESSION.OPEN + 15;
  });
  if (orb.length >= 3) {
    const orh = Math.max(...orb.map((c) => c.high));
    const orl = Math.min(...orb.map((c) => c.low));
    const after = today.filter((c) => istMinutes(new Date(c.ts)) >= SESSION.OPEN + 15);
    const brokeUp = after.some((c) => c.close > orh);
    const brokeDown = after.some((c) => c.close < orl);
    if (brokeUp && brokeDown) return 'broke both 15m ORH and ORL today';
  }
  return null;
}

export interface SectorBreadthReading {
  readonly greenPct: number;
  readonly count: number;
}

/**
 * Compute live NSE sector breadth (% of liquid peers trading green) from a batch-quote pass.
 * Zero extra API calls: piggybacks on the ~2,440 equity quotes already fetched by `refreshAutoUniverse`.
 */
export function computeSectorBreadth(
  quotes: ReadonlyArray<{ readonly symbol: string; readonly ltp: number; readonly prevClose: number; readonly volume: number }>,
  sectorLookup: (symbol: string) => string | null,
  minTurnoverCr = 5,
  minPeers = 3,
): Map<string, SectorBreadthReading> {
  const agg = new Map<string, { green: number; total: number }>();
  for (const q of quotes) {
    if (!(q.ltp > 0) || !(q.prevClose > 0)) continue;
    if ((q.ltp * q.volume) / 1e7 < minTurnoverCr) continue;
    const sec = sectorLookup(q.symbol);
    if (!sec) continue;
    const cur = agg.get(sec) ?? { green: 0, total: 0 };
    cur.total += 1;
    if (q.ltp > q.prevClose) cur.green += 1;
    agg.set(sec, cur);
  }
  const out = new Map<string, SectorBreadthReading>();
  for (const [sec, { green, total }] of agg) {
    if (total < minPeers) continue;
    out.set(sec, { greenPct: Math.round((green / total) * 1000) / 10, count: total });
  }
  return out;
}

export function vwapStretchAtr(closed: readonly Candle[], ltp: number | null): number | null {
  const a = latest(atr(closed, 14));
  const vw = latest(vwap(closed));
  const price = ltp ?? closed[closed.length - 1]?.close ?? null;
  if (a === null || a <= 0 || vw === null || price === null) return null;
  return (price - vw) / a;
}

export interface CandleSource {
  /** Prior sessions + today's closed 5-min bars, oldest first. */
  intraday(key: string): readonly Candle[];
  /** The still-forming 5-min bar, if any. */
  partial(key: string): Candle | null;
  daily(key: string): readonly Candle[];
  ltp(key: string): number | null;
  /** Option-chain walls for an F&O underlying whose chain is loaded. */
  options?(key: string): OptionWalls | null;
  /** The NIFTY 50's 5-min bars (prior sessions + today), for market direction and relative strength. */
  market?(): readonly Candle[];
  /** Live sector peer breadth (% green peers in `sector`) from the latest universe quote pass. */
  sectorBreadth?(sector: string): SectorBreadthReading | null;
}

/** Cached closed-bar strategy votes + derived bar stats for one instrument. */
export interface ClosedBarCacheEntry {
  readonly key: string;
  /** Start of the last closed 5-min bar; 0 when there is none. */
  readonly lastTs: number;
  readonly votes: StrategyVote[];
  readonly hasFiring: boolean;
  readonly bias: TrendBias | null;
  readonly atr14: number | null;
  readonly vwapVal: number | null;
  readonly lastClose: number | null;
  readonly todayOpen: number | null;
  readonly todayHi: number | null;
  readonly todayLo: number | null;
  readonly dailyAtr: number | null;
  readonly dailyTrend: Side | null;
  readonly ownChangePct: number | null;
}

/** Fewer fresh stocks than this say nothing about the market. */
export const BREADTH_MIN_STOCKS = 100;
/** A stock counts only while its last closed bar ended at most this long ago (it may have left the scan list). */
const BREADTH_FRESH_MS = 2 * BAR_MS;

/**
 * % of the scanned stocks whose last closed 5-min bar ended above their session VWAP, from the
 * votes cache; null with fewer than `minStocks` fresh ones. A stock cached for PAPER and LIVE counts once.
 */
export function shareAboveVwap(cache: ReadonlyMap<string, ClosedBarCacheEntry>, now: number, minStocks = BREADTH_MIN_STOCKS): number | null {
  const latestOf = new Map<string, ClosedBarCacheEntry>();
  for (const [slot, e] of cache) {
    if (e.vwapVal === null || !(e.vwapVal > 0) || e.lastClose === null || now - (e.lastTs + BAR_MS) > BREADTH_FRESH_MS) continue;
    const key = slot.slice(0, slot.lastIndexOf('|'));
    const other = latestOf.get(key);
    if (!other || other.lastTs < e.lastTs) latestOf.set(key, e);
  }
  if (latestOf.size < minStocks) return null;
  let above = 0;
  for (const e of latestOf.values()) if (e.lastClose! > e.vwapVal!) above++;
  return Math.round((above / latestOf.size) * 1000) / 10;
}

const optionsFingerprint = (o: OptionWalls | null): string => (o ? JSON.stringify(o) : '');

/**
 * Re-analyses a set of instruments every cycle and tracks how long each setup
 * has held. It decides nothing about orders — `decide()` does, and the engine
 * acts — so the analyser can run on the dashboard's focus symbol with
 * autonomous mode off and behave identically.
 *
 * When `closedBarEntries` is on, closed-bar strategy votes and indicator stats
 * are memoised per `(instrumentKey, closedBarTs, dailyBarTs, options, 5mBucket,
 * params, strategies, mode)` so all 39 strategies run ONCE per 5-minute bar close
 * instead of 150×, while live-LTP repricing, breakout invalidation, stability
 * timers, and `decide()` still execute on every single 2-second cycle.
 */
export class LiveAnalyzer {
  private readonly clock: Clock;
  private readonly src: CandleSource;
  private readonly stability = new Map<string, { sig: string; since: number }>();
  private readonly closedCache: Map<string, ClosedBarCacheEntry>;
  /** Another analyser's votes, taken over when they come from exactly the same data. */
  private readonly alsoCached: ReadonlyMap<string, ClosedBarCacheEntry> | undefined;
  private marketCache: { key: string; marketSide: Side | null | undefined; marketChange: number | null } | null = null;
  readonly results = new Map<string, LiveAnalysis>();

  constructor(clock: Clock, src: CandleSource, sharedClosedCache?: Map<string, ClosedBarCacheEntry>, alsoCached?: ReadonlyMap<string, ClosedBarCacheEntry>) {
    this.clock = clock;
    this.src = src;
    this.closedCache = sharedClosedCache ?? new Map();
    this.alsoCached = alsoCached;
  }

  /** The NIFTY's direction now, for a setup analysed some seconds ago; undefined = no data. */
  marketSideNow(cfg: Pick<AutoConfig, 'marketAboveOpen' | 'marketTrend'>): Side | null | undefined {
    return this.marketContext(this.clock.ms(), cfg.marketAboveOpen, cfg.marketTrend).marketSide;
  }

  private breadthCache: { at: number; pct: number | null } | null = null;

  /** % of the scanned stocks above their session VWAP now; read again at most every 5 seconds. */
  aboveVwapNow(): number | null {
    const now = this.clock.ms();
    if (!this.breadthCache || now < this.breadthCache.at || now - this.breadthCache.at >= 5_000) {
      this.breadthCache = { at: now, pct: shareAboveVwap(this.closedCache, now) };
    }
    return this.breadthCache.pct;
  }

  private marketContext(now: number, requireAboveOpen: boolean, trend: AutoConfig['marketTrend']): { marketSide: Side | null | undefined; marketChange: number | null } {
    if (!this.src.market) return { marketSide: undefined, marketChange: null };
    const raw = this.src.market();
    const closed = raw.length > 0 && raw[raw.length - 1]!.ts + BAR_MS <= now
      ? raw
      : raw.filter((c) => c.ts + BAR_MS <= now);
    if (closed.length === 0) return { marketSide: undefined, marketChange: null };
    const key = `${closed.length}|${closed[closed.length - 1]!.ts}|${requireAboveOpen ? 1 : 0}|${trend}`;
    if (this.marketCache && this.marketCache.key === key) {
      return { marketSide: this.marketCache.marketSide, marketChange: this.marketCache.marketChange };
    }
    const marketSide = marketDirection(closed, { requireAboveOpen, trend });
    const marketChange = intradayChangePct(closed) ?? dayChangePct(closed);
    this.marketCache = { key, marketSide, marketChange };
    return { marketSide, marketChange };
  }

  private analyzeOne(
    t: Target,
    now: number,
    todayKey: string,
    nowMins: number,
    sessionMinutesLeft: number,
    timeBucket5m: number,
    marketSide: Side | null | undefined,
    marketChange: number | null,
    params: Readonly<Record<string, Params>>,
    paramsKey: string,
    strategies: readonly string[] | undefined,
    stratKey: string,
    cfg: AutoConfig,
    ctx: DecisionContext,
    seen: Set<string>,
  ): { analysis: LiveAnalysis; cacheMiss: boolean } {
    // A REST fetch can hand back the bar still forming; only bars whose five
    // minutes are over count as closed. Fast-path avoids allocating a filtered copy when all bars are closed.
    const rawIntraday = this.src.intraday(t.instrumentKey);
    const closed = rawIntraday.length > 0 && rawIntraday[rawIntraday.length - 1]!.ts + BAR_MS <= now
      ? rawIntraday
      : rawIntraday.filter((c) => c.ts + BAR_MS <= now);
    const daily = this.src.daily(t.instrumentKey);
    const ltp = this.src.ltp(t.instrumentKey);
    const options = this.src.options?.(t.instrumentKey) ?? null;
    const marketHoursEntry = ctx.mode !== 'LIVE';

    let votes: StrategyVote[];
    let hasFiring: boolean;
    let bias: TrendBias | null;
    let atr14: number | null;
    let vwapVal: number | null;
    let lastClose: number | null;
    let todayOpen: number | null;
    let todayHi: number | null;
    let todayLo: number | null;
    let dAtr: number | null;
    let dailyTrend: Side | null;
    let ownChangePct: number | null;
    let partial: Candle | null = null;
    let cacheMiss = false;

    if (cfg.closedBarEntries) {
      const closedLastTs = closed.length > 0 ? closed[closed.length - 1]!.ts : 0;
      const dailyLastTs = daily.length > 0 ? daily[daily.length - 1]!.ts : 0;
      const cacheKey = `${closed.length}|${closedLastTs}|${daily.length}|${dailyLastTs}|${todayKey}|${timeBucket5m}|${marketHoursEntry ? 1 : 0}|${stratKey}|${optionsFingerprint(options)}|${paramsKey}`;
      const cacheSlot = `${t.instrumentKey}|${marketHoursEntry ? 'P' : 'L'}`;
      let hit = this.closedCache.get(cacheSlot);
      const other = hit?.key === cacheKey ? undefined : this.alsoCached?.get(cacheSlot);
      if (other?.key === cacheKey) this.closedCache.set(cacheSlot, hit = other);
      if (hit && hit.key === cacheKey) {
        ({ votes, hasFiring, bias, atr14, vwapVal, lastClose, todayOpen, todayHi, todayLo, dailyAtr: dAtr, dailyTrend, ownChangePct } = hit);
      } else {
        cacheMiss = true;
        bias = closed.length > 0 ? trendBias15(closed) : null;
        atr14 = closed.length > 0 ? latest(atr(closed, 14)) : null;
        vwapVal = closed.length > 0 ? latest(vwap(closed)) : null;
        lastClose = closed.length > 0 ? closed[closed.length - 1]!.close : null;
        todayOpen = null;
        todayHi = null;
        todayLo = null;
        for (const c of closed) {
          if (istDateKey(new Date(c.ts)) !== todayKey) continue;
          if (todayOpen === null) todayOpen = c.open;
          todayHi = todayHi === null ? c.high : Math.max(todayHi, c.high);
          todayLo = todayLo === null ? c.low : Math.min(todayLo, c.low);
        }
        dAtr = priorDailyAtr(daily, todayKey);
        dailyTrend = dailyTrendSide(daily, todayKey);
        ownChangePct = intradayChangePct(closed) ?? dayChangePct(closed);
        votes = evaluateHybridVotes(
          { instrumentKey: t.instrumentKey, symbol: t.symbol, intraday: closed, daily, clock: this.clock, options },
          { params, ...(strategies && strategies.length ? { strategies } : {}), marketHoursEntry },
        );
        hasFiring = votes.some((v) => v.signal !== null);
        this.closedCache.set(cacheSlot, {
          key: cacheKey, lastTs: closedLastTs, votes, hasFiring, bias, atr14, vwapVal, lastClose,
          todayOpen, todayHi, todayLo, dailyAtr: dAtr, dailyTrend, ownChangePct,
        });
      }
    } else {
      cacheMiss = true;
      partial = this.src.partial(t.instrumentKey);
      const intraday = partial ? mergeCandles(closed, [partial]) : closed;
      bias = closed.length > 0 ? trendBias15(closed) : null;
      atr14 = closed.length > 0 ? latest(atr(closed, 14)) : null;
      vwapVal = closed.length > 0 ? latest(vwap(closed)) : null;
      lastClose = closed.length > 0 ? closed[closed.length - 1]!.close : null;
      todayOpen = null;
      todayHi = null;
      todayLo = null;
      for (const c of closed) {
        if (istDateKey(new Date(c.ts)) !== todayKey) continue;
        if (todayOpen === null) todayOpen = c.open;
        todayHi = todayHi === null ? c.high : Math.max(todayHi, c.high);
        todayLo = todayLo === null ? c.low : Math.min(todayLo, c.low);
      }
      dAtr = priorDailyAtr(daily, todayKey);
      dailyTrend = dailyTrendSide(daily, todayKey);
      ownChangePct = intradayChangePct(closed) ?? dayChangePct(closed);
      votes = evaluateHybridVotes(
        { instrumentKey: t.instrumentKey, symbol: t.symbol, intraday, daily, clock: this.clock, options },
        { params, ...(strategies && strategies.length ? { strategies } : {}), marketHoursEntry },
      );
      hasFiring = votes.some((v) => v.signal !== null);
    }

    const setups: LiveSetup[] = [];
    if (hasFiring) {
      const priceForStretch = ltp ?? lastClose;
      const stretch = atr14 !== null && atr14 > 0 && vwapVal !== null && priceForStretch !== null
        ? (priceForStretch - vwapVal) / atr14
        : null;
      const r = selectHybridBest(
        { instrumentKey: t.instrumentKey, symbol: t.symbol, clock: this.clock, ltp: null, options },
        votes,
        {
          canLead: (v, peers) => canLead(v, t, cfg, ctx, bias, stretch, closed, peers),
          // Aggressive PAPER: when a vote LIVE would also take fires, it leads over a relaxed one.
          // Under LIVE rules: a top-N strategy leads over one that would need Claude's CONFIRM.
          ...(ctx.mode !== 'LIVE' && cfg.paperAggressive
            ? { preferLead: (v: StrategyVote, peers?: readonly StrategyVote[]) => canLead(v, t, cfg, ctx, bias, stretch, closed, peers, true) }
            : cfg.claudeConfirmUnranked
              ? { preferLead: (v: StrategyVote, peers?: readonly StrategyVote[]) => canLead(v, t, cfg, ctx, bias, stretch, closed, peers, false, false) }
              : {}),
          canVote: (v) => {
            if (ctx.mode !== 'LIVE' || !cfg.skipFailedStrategies) return true;
            if (ctx.verdict?.(v.strategyId)?.status !== 'REJECTED') return true;
            const cat: RankCategory = v.style === 'SWING' ? 'SWING' : (t.fnoUnderlying && cfg.segments.fno ? 'FNO' : 'INTRADAY');
            return Boolean(cfg.liveFromPaper && ctx.paperLive?.(v.strategyId, cat));
          },
        },
      );
      const priceForRange = ltp ?? lastClose;
      const dayPos = todayHi !== null && todayLo !== null && priceForRange !== null
        ? (() => {
            const hi = Math.max(priceForRange, todayHi);
            const lo = Math.min(priceForRange, todayLo);
            return hi > lo ? (priceForRange - lo) / (hi - lo) : null;
          })()
        : null;
      const relStrengthPct = ownChangePct !== null && marketChange !== null
        ? Math.round((ownChangePct - marketChange) * 100) / 100
        : null;

      for (const found of [r.best.INTRADAY, r.best.SWING]) {
        if (!found) continue;
        // 1. Guard stop cluster on the closed-bar setup.
        const guarded = cfg.stopClusterGuard && found.style === 'INTRADAY' ? guardSetupStop(found, closed) : found;
        const route = routeFor(guarded.style, t, cfg, ctx.mode !== 'LIVE' && cfg.paperAggressive).route;
        const rankKey: RankCategory = route === 'FNO' ? 'FNO' : guarded.style;
        // PAPER keeps `targetR` so its trades still show how far moves run;
        // LIVE takes the target those trades say would have banked the most.
        const targetR = ctx.mode === 'LIVE'
          ? ctx.learnedTargetR?.(guarded.primaryStrategyId, rankKey) ?? cfg.targetR
          : cfg.targetR;
        // 2. Restate & structurally cap target on closed-bar entry BEFORE live LTP repricing.
        const restated = guarded.style === 'INTRADAY'
          ? restateTarget(guarded, targetR, {
            dailyAtr: dAtr, dayOpen: todayOpen, maxDailyAtrMultiple: cfg.maxTargetDailyAtr, minRoomDailyAtr: cfg.minRoomDailyAtr,
            sessionMinutesLeft, closed, useStructureTarget: cfg.structureTargetCap, minutesIst: nowMins,
          })
          : guarded;
        // 3. Reprice entry to live LTP while keeping structural stop & target fixed.
        let s = restated;
        if (ltp !== null && ltp > 0 && !restated.invalidReason) {
          const repriced = repriceToMarket(restated, ltp);
          s = { ...repriced.setup, invalidReason: repriced.invalid };
        }
        const def = getStrategy(s.primaryStrategyId);
        const tfStep = def?.timeframe === '15m' ? 3 : 1;
        const key = `${t.instrumentKey}|${s.style}`;
        seen.add(key);
        const sig = `${s.side}|${s.primaryStrategyId}`;
        const prev = this.stability.get(key);
        let since = prev && prev.sig === sig ? prev.since : now;
        // First sight, or a new lead/side: measure how long it has really been
        // signalling, so neither a restart nor a change of lead makes it new.
        if (since === now && s.style === 'INTRADAY' && cfg.closedBarEntries && cfg.maxSetupAgeMin > 0) {
          since -= signalAgeMs(
            s.primaryStrategyId, s.side, closed, daily, params[s.primaryStrategyId],
            Math.ceil(cfg.maxSetupAgeMin / (5 * tfStep)) + 1, t, now,
          );
        }
        this.stability.set(key, { sig, since });
        const base = {
          ...s,
          stableSince: since,
          stableSeconds: Math.floor((now - since) / 1000),
          partialBar: partial !== null && s.style === 'INTRADAY',
          bias: s.style === 'INTRADAY' ? bias : null,
          vwapStretchAtr: s.style === 'INTRADAY' ? stretch : null,
          ...(marketSide !== undefined ? { marketSide } : {}),
          dayRangePos: s.style === 'INTRADAY' ? dayPos : null,
          morningRangeAtr: s.style === 'INTRADAY' ? morningRangeAtr(closed, todayKey, dAtr) : null,
          relVolume: s.style === 'INTRADAY' ? relativeVolume(closed, todayKey) : null,
          twoSidedChopReason: s.style === 'INTRADAY' ? twoSidedChopReason(closed, todayKey) : null,
          sectorGreenPct: s.style === 'INTRADAY' && t.sector ? (this.src.sectorBreadth?.(t.sector)?.greenPct ?? null) : null,
          aboveVwapPct: s.style === 'INTRADAY' ? this.aboveVwapNow() : null,
          ...(s.style === 'INTRADAY' ? { closeBefore30: closed[closed.length - 1 - RUN_BARS]?.close ?? null, dayHigh: todayHi, dayLow: todayLo } : {}),
          dailyAtr: dAtr,
          dailyTrend: s.style === 'INTRADAY' ? dailyTrend : null,
          relStrengthPct,
          invalidReason: s.invalidReason ?? null,
        };
        const d = decide(base, t, cfg, { ...ctx, minutesIst: nowMins });
        setups.push({
          ...base, route: d.route, blockers: d.blockers, eligible: d.route !== null && d.blockers.length === 0,
          ...(d.paperSkipped ? { paperSkipped: d.paperSkipped } : {}),
          ...(d.marketExempt ? { marketExempt: true } : {}),
          ...(d.needsClaudeConfirm ? { needsClaudeConfirm: true } : {}),
          ...(d.confirmFor ? { confirmFor: d.confirmFor } : {}),
          ...(d.contextBlocked ? { contextBlocked: d.contextBlocked } : {}),
          ...(d.levelsBlocked ? { levelsBlocked: true } : {}),
        });
      }
    }

    const analysis: LiveAnalysis = {
      instrumentKey: t.instrumentKey, symbol: t.symbol, ltp,
      votes, setups, analyzedAt: now,
    };
    this.results.set(t.instrumentKey, analysis);
    return { analysis, cacheMiss };
  }

  private pruneStability(targets: readonly Target[], seen: ReadonlySet<string>): void {
    const targetKeys = new Set(targets.map((t) => t.instrumentKey));
    for (const k of this.stability.keys()) {
      const sep = k.lastIndexOf('|');
      const inst = sep >= 0 ? k.slice(0, sep) : k;
      if (!seen.has(k) && targetKeys.has(inst)) this.stability.delete(k);
    }
  }

  /** Drop cached closed-bar votes for an instrument removed from the watchlist. */
  evict(instrumentKey: string): void {
    this.results.delete(instrumentKey);
    this.closedCache.delete(`${instrumentKey}|P`);
    this.closedCache.delete(`${instrumentKey}|L`);
  }

  analyze(
    targets: readonly Target[],
    params: Readonly<Record<string, Params>>,
    strategies: readonly string[] | undefined,
    cfg: AutoConfig,
    ctx: DecisionContext,
  ): LiveAnalysis[] {
    const now = this.clock.ms();
    const nowDate = this.clock.now();
    const todayKey = istDateKey(nowDate);
    const nowMins = istMinutes(nowDate);
    const sessionMinutesLeft = Math.max(0, SESSION.SQUARE_OFF - nowMins);
    const timeBucket5m = Math.floor(nowMins / 5);
    const paramsKey = JSON.stringify(params);
    const stratKey = strategies && strategies.length > 0 ? strategies.join(',') : '*';
    const { marketSide, marketChange } = this.marketContext(now, cfg.marketAboveOpen, cfg.marketTrend);
    const out: LiveAnalysis[] = [];
    const seen = new Set<string>();

    for (const t of targets) {
      const { analysis } = this.analyzeOne(
        t, now, todayKey, nowMins, sessionMinutesLeft, timeBucket5m,
        marketSide, marketChange, params, paramsKey, strategies, stratKey, cfg, ctx, seen,
      );
      out.push(analysis);
    }
    this.pruneStability(targets, seen);
    return out;
  }

  /**
   * Event-loop-friendly variant of `analyze()` for the live server loop: yields
   * via `setImmediate` after every `yieldEveryMisses` cache misses (e.g. once
   * every 5 minutes when new bars close) so WebSocket heartbeats and `/health`
   * never stall on a 1-vCPU host. On cache hits it completes in a single turn.
   */
  async analyzeAsync(
    targets: readonly Target[],
    params: Readonly<Record<string, Params>>,
    strategies: readonly string[] | undefined,
    cfg: AutoConfig,
    ctx: DecisionContext,
    yieldEveryMisses = 10,
  ): Promise<LiveAnalysis[]> {
    const now = this.clock.ms();
    const nowDate = this.clock.now();
    const todayKey = istDateKey(nowDate);
    const nowMins = istMinutes(nowDate);
    const sessionMinutesLeft = Math.max(0, SESSION.SQUARE_OFF - nowMins);
    const timeBucket5m = Math.floor(nowMins / 5);
    const paramsKey = JSON.stringify(params);
    const stratKey = strategies && strategies.length > 0 ? strategies.join(',') : '*';
    const { marketSide, marketChange } = this.marketContext(now, cfg.marketAboveOpen, cfg.marketTrend);
    const out: LiveAnalysis[] = [];
    const seen = new Set<string>();
    let missesSinceYield = 0;

    for (const t of targets) {
      const { analysis, cacheMiss } = this.analyzeOne(
        t, now, todayKey, nowMins, sessionMinutesLeft, timeBucket5m,
        marketSide, marketChange, params, paramsKey, strategies, stratKey, cfg, ctx, seen,
      );
      out.push(analysis);
      if (cacheMiss && yieldEveryMisses > 0) {
        missesSinceYield++;
        if (missesSinceYield >= yieldEveryMisses) {
          missesSinceYield = 0;
          await new Promise<void>((r) => setImmediate(r));
        }
      }
    }
    this.pruneStability(targets, seen);
    return out;
  }
}
