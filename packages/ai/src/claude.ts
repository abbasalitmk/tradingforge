import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { istDateKey, SystemClock, type Clock, type Side } from '@tradeforger/core';

/**
 * Claude Haiku 5.5 entry verification for the equity engine.
 *
 * The consensus (3 local models + Gemini/Groq) votes on a trade; Claude
 * verifies it: is the entry still a good fill, is the stop outside the noise
 * and on the right side of structure, can the target be reached today. It sees
 * what the other models never get — the last hour of 5-min bars, VWAP
 * distance, where price sits in the day's range, NIFTY/sector context and the
 * strategy's own record.
 *
 * Same asymmetry as `applyVerdict`: REJECT blocks, CAUTION halves size,
 * CONFIRM changes nothing: `verify` can never raise size or move a level.
 *
 * `plan` is the one place Claude proposes levels: for a setup whose price
 * levels fail the engine's rules it may answer with a new entry (now or on a
 * pullback), stop and target. The engine re-checks that plan against every rule
 * before an order (`checkClaudePlan`), so Claude proposes and the rules decide.
 *
 * Only Haiku 5.5, only the synchronous Messages API: the Batch API answers in
 * minutes to 24 h, far too late for an intraday entry.
 */
export const CLAUDE_MODEL = 'claude-haiku-5-5';

/** Which order paths Claude verifies. Equity only; F&O never calls it. */
export type ClaudeMode = 'OFF' | 'PAPER' | 'LIVE' | 'BOTH';
export const CLAUDE_MODES: readonly ClaudeMode[] = ['OFF', 'PAPER', 'LIVE', 'BOTH'];

export function claudeAppliesTo(mode: ClaudeMode, orderMode: 'PAPER' | 'LIVE'): boolean {
  return mode === 'BOTH' || mode === orderMode;
}

export interface ClaudeBar {
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly volume: number;
}

/** Everything Claude sees about one entry. Prices in rupees; unknown context is left out. */
export interface ClaudeEntryInput {
  readonly symbol: string;
  readonly side: Side;
  readonly strategyId: string;
  /** IST minutes since midnight. */
  readonly minutesIst: number;
  readonly entry: number;
  readonly stop: number;
  readonly target: number;
  readonly rewardRisk: number;
  readonly quality: number;
  readonly agreeing: number;
  readonly conflicting: number;
  readonly atr5m?: number | null;
  readonly dailyAtr?: number | null;
  readonly vwapStretchAtr?: number | null;
  readonly dayRangePos?: number | null;
  /** Today's open, high, low. */
  readonly day?: { readonly open: number; readonly high: number; readonly low: number } | null;
  readonly htfSide?: Side | null;
  readonly marketSide?: Side | null;
  /** The NIFTY is known and has no clear direction (`marketSide` null alone means unknown). */
  readonly marketFlat?: boolean;
  readonly dailyTrend?: Side | null;
  readonly relStrengthPct?: number | null;
  readonly sectorGreenPct?: number | null;
  readonly morningRangeAtr?: number | null;
  readonly chop?: string | null;
  /** LIVE filters this setup fails (aggressive PAPER only). */
  readonly tags?: readonly string[];
  /** The other models' consensus, e.g. "CONFIRM A 4/5". */
  readonly consensus?: string | null;
  /** What the strategy that found the setup saw (that one strategy only). */
  readonly strategyWhy?: string | null;
  /** Each other model's vote with its reason. */
  readonly votes?: readonly ClaudeOtherVote[] | null;
  /** A strong setup (quality, no strategy against it) in a flat NIFTY or against it: the NIFTY is then no reason to refuse. */
  readonly strongWithoutNifty?: boolean;
  /** The strategy's closed-trade record. */
  readonly record?: { readonly trades: number; readonly expectancyR: number; readonly profitFactor: number | null } | null;
  /** The first trade on this stock today, already closed: this would be the second and last one. */
  readonly prior?: { readonly side: Side; readonly entry: number; readonly exit: number | null; readonly resultR: number | null; readonly minutesAgo: number } | null;
  /** % of the scanned stocks above their session VWAP. */
  readonly aboveVwapPct?: number | null;
  /** Set for the second, deeper check of a setup the first check confirmed (`claudeDoubleCheck`). */
  readonly doubleCheck?: ClaudeDoubleCheck | null;
  /** Recent 5-min bars, oldest first, closed bars only. */
  readonly bars: readonly ClaudeBar[];
}

/** Why a confirmed setup is checked again, and what is known about its strategy. */
export interface ClaudeDoubleCheck {
  /** The strategy is outside the engine's top list. */
  readonly outsideTop: boolean;
  /** The entry comes before the normal entry time (09:25). */
  readonly early: boolean;
  /** Its place in the ranking now, and how many places the top list has. */
  readonly place: number | null;
  readonly top: number;
  /** Average R of the strategy's last 10 trades. */
  readonly recentR: number | null;
  readonly backtest: { readonly trades: number; readonly avgR: number | null } | null;
  /** The reason the first check gave. */
  readonly first: string;
  /** The live price while the order would wait at `entry` for a pullback. */
  readonly waitingFrom?: number | null;
}

export interface ClaudeOtherVote { readonly model: string; readonly verdict: 'CONFIRM' | 'CAUTION' | 'REJECT'; readonly why: string }

const short = (t: string, max: number): string => t.replace(/\s+/g, ' ').trim().slice(0, max);
const evidence = (x: ClaudeEntryInput): string[] => (x.strategyWhy || x.votes?.length ? [CLAUDE_EVIDENCE_PROMPT] : []);

/** Bars sent per entry: one hour of 5-min candles is enough to judge structure and costs ~150 tokens. */
export const CLAUDE_BARS = 12;

const r2 = (n: number): number => Math.round(n * 100) / 100;

const hhmm = (min: number): string =>
  `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/**
 * Short keys, rounded numbers, nulls dropped: the legend lives in the cached
 * system prompt, so each call pays only for the numbers (~350-450 tokens).
 */
export function claudeEntryPayload(x: ClaudeEntryInput): string {
  return JSON.stringify(entryFields(x, x.doubleCheck ? CLAUDE_PLAN_BARS : CLAUDE_BARS));
}

function entryFields(x: ClaudeEntryInput, bars: number): Record<string, unknown> {
  const out: Record<string, unknown> = {
    s: x.symbol,
    d: x.side,
    st: x.strategyId,
    t: hhmm(x.minutesIst),
    e: r2(x.entry),
    sl: r2(x.stop),
    tg: r2(x.target),
    rr: r2(x.rewardRisk),
    rk: x.entry > 0 ? r2((Math.abs(x.entry - x.stop) / x.entry) * 100) : null,
    q: x.quality,
    ag: x.agreeing,
    cf: x.conflicting,
    a5: x.atr5m != null ? r2(x.atr5m) : null,
    da: x.dailyAtr != null ? r2(x.dailyAtr) : null,
    vw: x.vwapStretchAtr != null ? r2(x.vwapStretchAtr) : null,
    dr: x.dayRangePos != null ? r2(x.dayRangePos) : null,
    dy: x.day ? [r2(x.day.open), r2(x.day.high), r2(x.day.low)] : null,
    htf: x.htfSide ?? null,
    mkt: x.marketSide ?? (x.marketFlat ? 'FLAT' : null),
    dt: x.dailyTrend ?? null,
    rs: x.relStrengthPct != null ? r2(x.relStrengthPct) : null,
    sec: x.sectorGreenPct != null ? Math.round(x.sectorGreenPct) : null,
    mr: x.morningRangeAtr != null ? r2(x.morningRangeAtr) : null,
    chop: x.chop ?? null,
    tags: x.tags && x.tags.length > 0 ? x.tags : null,
    ens: x.consensus ?? null,
    sr: x.strategyWhy ? short(x.strategyWhy, 300) : null,
    ov: x.votes?.length ? x.votes.map((v) => [v.model, v.verdict, short(v.why, 120)]) : null,
    rec: x.record ? [x.record.trades, r2(x.record.expectancyR), x.record.profitFactor != null ? r2(x.record.profitFactor) : null] : null,
    pt: x.prior ? { d: x.prior.side, e: r2(x.prior.entry), ...(x.prior.exit !== null ? { x: r2(x.prior.exit) } : {}), ...(x.prior.resultR !== null ? { r: r2(x.prior.resultR) } : {}), ago: x.prior.minutesAgo } : null,
    sc: x.doubleCheck ? doubleCheckFields(x, x.doubleCheck) : null,
    b: x.bars.slice(-bars).map((b) => [r2(b.open), r2(b.high), r2(b.low), r2(b.close), Math.round(b.volume / 100) / 10]),
  };
  for (const k of Object.keys(out)) if (out[k] === null) delete out[k];
  return out;
}

function doubleCheckFields(x: ClaudeEntryInput, c: ClaudeDoubleCheck): Record<string, unknown> {
  const da = x.dailyAtr != null && x.dailyAtr > 0 ? x.dailyAtr : null;
  const past = x.day ? (x.side === 'BUY' ? x.target - x.day.high : x.day.low - x.target) : null;
  return {
    why: [...(c.outsideTop ? [`strategy outside the top ${c.top}`] : []), ...(c.early ? ['entry before 09:25'] : [])],
    ...(c.place !== null ? { place: c.place } : {}),
    ...(c.recentR !== null ? { last10: r2(c.recentR) } : {}),
    ...(c.backtest && c.backtest.avgR !== null ? { bt: [c.backtest.trades, r2(c.backtest.avgR)] } : {}),
    ...(c.waitingFrom ? { now: r2(c.waitingFrom) } : {}),
    // Arithmetic the engine does, so Claude need not.
    ...(x.day && da ? { used: r2((x.day.high - x.day.low) / da), past: r2(past! / da) } : {}),
    ...(x.aboveVwapPct != null ? { up: Math.round(x.aboveVwapPct) } : {}),
    first: short(c.first, 200),
  };
}

/** A setup whose levels fail the engine's rules, sent to Claude for a better plan. */
export interface ClaudePlanInput extends ClaudeEntryInput {
  /** Why the engine will not take the setup as it stands. */
  readonly problems: readonly string[];
  readonly limits: {
    /** Smallest stop distance from entry, % of price. */
    readonly minStopPct: number;
    /** Largest stop distance from entry, % of price. */
    readonly maxStopPct: number;
    readonly minRewardRisk: number;
    /** Furthest target today's range can reach (above for BUY, below for SELL). */
    readonly furthestTarget: number;
    /** Furthest a pullback entry may sit from the live price, rupees. */
    readonly maxPullback: number;
  };
}

/** Two hours of 5-min bars: a plan needs the swings a stop and a pullback sit on. */
export const CLAUDE_PLAN_BARS = 24;

export function claudePlanPayload(x: ClaudePlanInput): string {
  return JSON.stringify({
    ...entryFields(x, CLAUDE_PLAN_BARS),
    pr: x.problems,
    lim: { minStop: r2(x.limits.minStopPct), maxStop: r2(x.limits.maxStopPct), minRr: x.limits.minRewardRisk, tgMax: r2(x.limits.furthestTarget), pb: r2(x.limits.maxPullback) },
  });
}

export const CLAUDE_CODES = [
  'LATE_CHASE', 'EXHAUSTED_MOVE', 'STOP_IN_NOISE', 'STOP_TOO_WIDE', 'STOP_WRONG_SIDE',
  'TARGET_PAST_RESISTANCE', 'TARGET_TOO_CLOSE', 'TARGET_UNREALISTIC', 'POOR_RR',
  'AGAINST_MARKET', 'AGAINST_DAILY_TREND', 'AGAINST_HTF', 'AGAINST_SECTOR',
  'CHOPPY', 'THIN_VOLUME', 'WEAK_TIME', 'WEAK_STRATEGY', 'JUMPY_STOCK', 'CLEAN_SETUP',
] as const;

/**
 * The reply contract, enforced by structured outputs so a reply can never be
 * malformed. Enums keep it to ~40 output tokens and make it countable in the
 * filter study.
 */
const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    v: { type: 'string', enum: ['CONFIRM', 'CAUTION', 'REJECT'] },
    e: { type: 'string', enum: ['OK', 'LATE', 'BAD'] },
    sl: { type: 'string', enum: ['OK', 'TIGHT', 'WIDE', 'BAD'] },
    tg: { type: 'string', enum: ['OK', 'NEAR', 'FAR', 'BAD'] },
    c: { type: 'array', items: { type: 'string', enum: [...CLAUDE_CODES] } },
    conf: { type: 'integer' },
    why: { type: 'string' },
  },
  required: ['v', 'e', 'sl', 'tg', 'c', 'conf', 'why'],
  additionalProperties: false,
} as const;

const replySchema = z.object({
  v: z.enum(['CONFIRM', 'CAUTION', 'REJECT']),
  e: z.enum(['OK', 'LATE', 'BAD']),
  sl: z.enum(['OK', 'TIGHT', 'WIDE', 'BAD']),
  tg: z.enum(['OK', 'NEAR', 'FAR', 'BAD']),
  c: z.array(z.enum(CLAUDE_CODES)).max(6),
  conf: z.number().int(),
  why: z.string().max(400),
});
type ClaudeReply = z.infer<typeof replySchema>;

const PLAN_SCHEMA = {
  type: 'object',
  properties: {
    v: { type: 'string', enum: ['CONFIRM', 'REJECT'] },
    a: { type: 'string', enum: ['NOW', 'PULLBACK'] },
    e: { type: 'number' },
    sl: { type: 'number' },
    tg: { type: 'number' },
    w: { type: 'integer' },
    c: { type: 'array', items: { type: 'string', enum: [...CLAUDE_CODES] } },
    conf: { type: 'integer' },
    why: { type: 'string' },
  },
  required: ['v', 'a', 'e', 'sl', 'tg', 'w', 'c', 'conf', 'why'],
  additionalProperties: false,
} as const;

const planReplySchema = z.object({
  v: z.enum(['CONFIRM', 'REJECT']),
  a: z.enum(['NOW', 'PULLBACK']),
  e: z.number(),
  sl: z.number(),
  tg: z.number(),
  w: z.number().int(),
  c: z.array(z.enum(CLAUDE_CODES)).max(6),
  conf: z.number().int(),
  why: z.string().max(400),
});

/**
 * Stable, cached prefix (Haiku 5.5 caches from 512 tokens; this is ~900), so
 * after the first call each entry pays 10% for it. Never put per-call data
 * here — one changed byte re-writes the cache.
 */
export const CLAUDE_SYSTEM_PROMPT = `You verify intraday equity entries for an automated NSE trading engine before an order is placed. A deterministic engine already generated the setup and enforced its hard rules; other models already voted. Your job is to check the three price levels against the recent bars and the market context, catch what fixed rules miss, and answer in the required JSON only.

Input keys (prices in rupees; missing keys mean unknown, ignore them):
s symbol; d side (BUY = long, SELL = short); st strategy id; t time IST; e entry (live executable price); sl stop loss; tg target; rr reward:risk; rk stop distance as % of entry; q setup quality 0-100; ag/cf strategies agreeing/conflicting; a5 5-min ATR; da daily ATR (average day range); vw (price - session VWAP) / 5-min ATR, signed; dr position in today's range (0 = day low, 1 = day high); dy today's [open, high, low]; htf 15-min trend side; mkt NIFTY direction now (FLAT = no clear direction: neutral, not against the trade, so the stock's own bars must carry it; the opposite of d = the engine sends only its stronger setups for you to judge, see Trades against the NIFTY); dt stock's daily trend; rs stock day % minus NIFTY day %; sec % of same-sector peers green today; mr first-hour range / daily ATR; chop two-sided chop reason; tags LIVE filters this setup fails (PAPER or review-only setups); ens other models' consensus "VERDICT grade agree/total"; rec strategy record [closed trades, average R, profit factor]; b last 5-min bars [open, high, low, close, volume in thousands], oldest first, all closed (the live price is e).

Checks:
1. Entry (e): OK when the fill is at or shortly after the trigger with room left. An entry at today's high (BUY) or low (SELL) with the NIFTY behind it is strength, not a chase: mark it OK unless the bars show the move turning. LATE when the move is visibly spent: the last bars print wicks against the trade or a reversal bar at the extreme, or the trade goes against the NIFTY after a spike. BAD when the entry is on the wrong side of the stop, or the target is already hit.
2. Stop (sl): for BUY it must be below entry and below the nearest swing low in the bars; for SELL above entry and above the nearest swing high. TIGHT only by the numbers: under 1x a5 from entry, rk under 0.85, or under 0.15x da. A stop just beyond the last swing is normal placement, not noise. WIDE only when rk is above 1.2 and the stop is also more than about 3x a5 away, so the target becomes unrealistic. The engine requires every stop to be at least 0.85% away, which on a calm stock is already 3x a5 or more: a stop with rk up to 1.2 is the engine's normal stop, never WIDE or STOP_TOO_WIDE, whatever its a5 multiple. BAD when on the wrong side of entry.
3. Target (tg): OK when reachable within today's remaining typical range. A trend trade's target beyond today's high (BUY) / low (SELL) is normal and OK. FAR only when it needs more than the daily ATR from today's extreme, or sits past a level the bars just rejected (repeated wicks or a reversal there). NEAR only when the target sits right under (BUY) / over (SELL) such a rejected level. The engine re-checks rr at the live price after you, so never mark NEAR or POOR_RR for rr alone. BAD when on the wrong side of entry.

Evidence from this engine's own trades, net of charges: stops under 0.85% of price lost -0.32R a trade; stops under 0.15x daily ATR lost -0.59R; fills at reward:risk under 1.7 lost -0.17R while 1.7-1.9 earned +0.32R; trend trades against the NIFTY direction lost -0.27R (others -0.13R); tags ENTRY_LOCATION (-0.73R) and LATE_ENTRY (-0.65R) predicted losers; 10:00-11:00 IST and after 13:00 were the weakest times. Distance from VWAP alone did NOT predict losers: never reject for that alone. Entering near the day's extreme did NOT predict losers either when the trade went with the NIFTY: those fills (dr 0.85 or more for BUY, 0.15 or less for SELL) earned +0.11R a trade against -0.15R for the rest (129 trades, every leave-one-day-out split), so never mark LATE or EXHAUSTED_MOVE for the extreme alone. Targets beyond today's high/low were 89% of LIVE-eligible trades and did no worse (-0.24R vs -0.31R over 372 trades); stops under 1.5x a5 did no worse either (-0.02R vs -0.31R).

The engine already measures every tag, rr band and strategy record itself, so those alone are not your job: never REJECT only because of tags, rr, rec or time. Your value is what the bars show that rules cannot: a spent move, a stop inside the last swing's noise, a target into a level the bars just rejected. REJECT needs at least one concrete problem in the levels or bars.

Trades against the NIFTY: being against mkt is known and is not by itself a problem, so it alone is never a reason for CAUTION or REJECT. Judge whether the stock is moving on its own. CONFIRM when the levels are sound and the bars show independent strength for a BUY (weakness for a SELL): price holding the right side of VWAP, swings stepping in the trade's direction, volume behind the moves its way, and rs in its favour. CAUTION when that independence is not clear in the bars. REJECT when the bars show the stock giving way to the NIFTY, or a level problem.

Verdict (v):
REJECT when any level is BAD, when two or more serious problems combine (for example a stop in noise and a spent move), or when the bars show a concrete reason the trade is likely to fail.
CAUTION for one moderate concern you can point to in the bars; the engine halves the size.
CONFIRM when the levels are sound and the context is supportive or neutral, or the trade is against the NIFTY and passes the test above. A minor note that the rules above call normal is no reason to withhold CONFIRM; a CONFIRM lets a strategy outside the engine's top list trade, so give it when the bars support the trade.
Be decisive: CAUTION is not a default. Do not invent data. conf is your confidence 0-100.
AGAINST_MARKET only when mkt is the opposite side of d, AGAINST_HTF only when htf is, AGAINST_DAILY_TREND only when dt is; never when it matches d or is missing. c lists at most 3 codes, most important first; CLEAN_SETUP only with CONFIRM; STOP_WRONG_SIDE and BAD only when a level is on the wrong side of the entry price, not merely badly placed. why is at most 15 words.`;

/**
 * Sent after the verify prompt only for a second trade on a stock, so every other check keeps the
 * tested prompt, byte for byte. Never put per-call data here.
 */
export const CLAUDE_SECOND_ENTRY_PROMPT = `This is a second trade on the same stock today. pt is the first one, already closed: d side, e entry, x exit, r result in R before costs, ago minutes since it closed. The engine takes one more trade on this stock only if you CONFIRM. In this engine's own trades a second trade on a stock did worse than the first (-0.24R over 19 against -0.18R).
CONFIRM only when the bars since the first trade closed show a new and better entry: a fresh break with volume, or a pullback that has finished and turned the trade's way. After a loss on the same side, price must also have taken back the level where the first trade failed.
REJECT when it is the same idea again at a worse price, when the move the first trade caught is spent, or when the stock keeps turning at the same level.
When the bars do not show it clearly, CAUTION: there is then no trade.`;

/** Sent after the verify prompt only for a strong setup in a flat NIFTY or against it (owner, 28 Dec 2026). Never per-call data. */
export const CLAUDE_STRONG_ENTRY_PROMPT = `The engine rates this setup strong: high quality and no strategy against it. The NIFTY is flat or against it, and the owner has decided that the NIFTY must not stop such a trade. This replaces what is said above about trades against the NIFTY: do not weigh mkt at all, and do not answer CAUTION because the stock's independence from the NIFTY is not clear. A weak or strong sector (sec) mostly repeats the NIFTY, so it is no reason on its own either. Do not use the codes AGAINST_MARKET and AGAINST_SECTOR.
Judge this stock's own levels and bars. CONFIRM when the levels are sound and its bars show no concrete problem. CAUTION or REJECT only for a problem you can name in its own levels or bars: a spent or reversing move, a stop inside the last swing, a target into a level the bars just rejected, price chopping through VWAP.`;

/** Sent with every setup that carries its strategy's reasons or the other models' votes (owner, 28 Dec 2026). Never per-call data. */
export const CLAUDE_EVIDENCE_PROMPT = `Two more input keys. sr: what the strategy that found this setup saw, in its own words. ov: the other models' votes on it, [model, verdict, reason]; missing when they were not asked.
The strategy and the engine's rules found this setup and the other models have voted. They inform you, you alone decide: after your answer none of them can stop the trade, and none of them can save it. Check what sr claims and each objection in ov against the levels and bars. When the bars bear an objection out, treat it as your own finding. When they do not, set it aside: an objection, or a majority of them, is never by itself a reason to refuse, and their agreement is never by itself a reason to CONFIRM. When you plan new levels, objections to the old entry, stop or target no longer count if your plan solves them.`;

/**
 * Sent after the verify prompt only for the second check of a setup the first check confirmed (owner, 31 Dec 2026):
 * its strategy is outside the engine's top list, or the entry comes before 09:25. Never per-call data.
 */
export const CLAUDE_DOUBLE_CHECK_PROMPT = `This is a second, deeper check. A first check of this same setup has answered CONFIRM, and the engine trades only if you CONFIRM as well. Do not repeat the first answer: test it. b holds two hours of bars here.
sc: why the setup is checked twice (why) and what the engine knows. "strategy outside the top 10" means this strategy is not among the engine's ten best intraday strategies now; place is its place in the ranking; last10 the average R of its last 10 trades; bt [trades, average R] what it made in a three-year backtest with every rule applied; rec is its own record here; used today's range / daily ATR; past how far the target lies beyond today's extreme, in daily ATR (negative: inside today's range); up % of all scanned stocks above their session VWAP; first the reason the first check gave; now, when present, the live price: the order would wait at e for a pullback from there.
A weak record tells you to look harder. It is never by itself a reason to refuse, and a good record is never by itself a reason to CONFIRM.
Test four things, each against the numbers in b and dy:
1. The trigger: did the break, bounce or turn that sr names really happen in the bars, at that level and with that volume?
2. The move: in the last three closed bars price should close in the trade's direction or hold the level it broke, not hand it back.
3. The way to the target: is there a level between e and tg at which the bars have turned back more than once today?
4. The strongest case against this trade, from the bars or from an objection in ov: do the bars bear it out?
The stop is not part of this check. In a year of this engine's trades a stop inside the last swing, the last hour's extreme or the day's extreme did no worse than one outside it, so where the stop lies is never a reason to refuse here, also when first or ov says something wrong about it.
CONFIRM when the trigger is real, the move is alive and nothing concrete speaks against the trade; that is the normal result for a sound setup. CAUTION when the trigger is not in the bars, when the move is being handed back, or when a level the bars have rejected more than once stands before the target. REJECT when the bars show the move has failed. CAUTION and REJECT both mean no trade, so why must name the bar or level that decided it.
When sc says "entry before 09:25", only the opening bars of today exist. CONFIRM only when today's bars show one clear direction with clearly more volume than the bars before, and mkt is on the trade's side.`;

/** Cached like the verify prompt: never put per-call data here. */
export const CLAUDE_PLAN_PROMPT = `You plan intraday equity trades for an automated NSE trading engine. A strategy found a setup, but its price levels fail the engine's rules (listed in pr). Decide whether the same trade idea, same stock and same side, is worth taking with better levels. If it is, give the entry, stop and target. If it is not, REJECT. Answer in the required JSON only.

Input keys (prices in rupees; missing keys mean unknown, ignore them):
s symbol; d side (BUY = long, SELL = short), fixed; st strategy id; t time IST; e live price now; sl/tg the setup's own stop and target; rr its reward:risk; rk its stop distance as % of price; q setup quality 0-100; ag/cf strategies agreeing/conflicting; a5 5-min ATR; da daily ATR (average day range); vw (price - session VWAP) / a5, signed; dr position in today's range (0 = day low, 1 = day high); dy today's [open, high, low]; htf 15-min trend side; mkt NIFTY direction now (FLAT = no clear direction); dt stock's daily trend; rs stock day % minus NIFTY day %; sec % of same-sector peers green today; rec strategy record [closed trades, average R, profit factor]; b last 5-min bars [open, high, low, close, volume in thousands], oldest first, all closed (the live price is e); pr why the engine refused the setup as it stands; lim the engine's limits: minStop/maxStop allowed stop distance as % of entry, minRr least reward:risk, tgMax the furthest target today's range can reach, pb furthest a pullback entry may be from e in rupees.

How to plan:
1. Entry. Every plan waits for a better price: a = PULLBACK, with e at a level the bars show, such as a broken level retested, VWAP, or the last swing's shelf. For BUY e is below the live price, for SELL above it, never further away than pb and never a token few paise. w is how many minutes to wait for it, 10 to 45. Entering at once is not on offer: in tests, plans that entered such setups at the live price lost.
2. Stop. Put it beyond the swing that proves the idea wrong, then check its distance from your entry is between minStop and maxStop. If that swing is closer than minStop, move the stop out to minStop or a little more. Never pull a stop in just to improve reward:risk.
3. Target. A price today's move can really reach: before a level the bars rejected, and never beyond tgMax. Never stretch a target just to reach minRr.
4. Reward:risk = |tg - e| / |e - sl| must be at least minRr with an honest stop and target. If no honest plan reaches minRr, REJECT.

When to CONFIRM: the bars show the move is alive on the trade's side (price holding the right side of VWAP or a level, swings stepping its way, pullbacks on lighter volume), and the plan meets every limit. Trading against mkt, or with mkt FLAT, is allowed and is never on its own a reason to REJECT; there the stock must show its own strength (BUY) or weakness (SELL) in the bars and in rs.
When to REJECT: the move is spent or reversing, price is chopping sideways through VWAP, the stock is giving way to the NIFTY, or the limits can only be met with invented levels. Most refused setups are refused for good reason: a REJECT costs nothing and a bad trade costs real money. CONFIRM only a plan you would stand behind as it is.

The engine checks your numbers against every limit and drops a plan that misses one, so do the arithmetic. On REJECT return the setup's own e, sl and tg with a = NOW and w = 0. conf is your confidence 0-100. c lists at most 3 codes, most important first; CLEAN_SETUP only with CONFIRM. Do not invent data. why is at most 20 words and names the level or bar behavior that decided it.`;

export interface ClaudePlanDecision {
  /** False when Claude gave no usable answer: no plan, no trade. */
  readonly ok: boolean;
  readonly verdict: 'CONFIRM' | 'REJECT';
  readonly kind: 'NOW' | 'PULLBACK';
  readonly entry: number;
  readonly stop: number;
  readonly target: number;
  readonly waitMin: number;
  readonly codes: readonly string[];
  readonly confidence: number;
  readonly why: string;
  readonly latencyMs: number;
  readonly reused: boolean;
}

/** PAPER and LIVE trade the same plan, so the second to ask gets the first one's answer. */
export const CLAUDE_PLAN_REUSE_MS = 2 * 60_000;

export interface ClaudeVerifierConfig {
  readonly apiKey: string;
  /** Hard deadline per call. The engine re-checks the live price after the answer. */
  readonly timeoutMs: number;
  /** Lower effort = less thinking = faster, cheaper. */
  readonly effort: 'low' | 'medium' | 'high';
  /**
   * `adaptive` lets Haiku reason first: measured 2026-12-18 at effort low,
   * ~650 output tokens and 2.6-5.3 s a call. `off` answers in ~2.9 s but
   * called a stop above a long entry merely TIGHT, so it is not the default.
   */
  readonly thinking: 'off' | 'adaptive';
  /** Spend cap: calls per IST day; past it the call fails and `claudeOnError` decides. */
  readonly maxCallsPerDay: number;
}

/** What the Claude SDK client needs to provide; injectable for tests. */
export interface ClaudeMessagesClient {
  readonly messages: {
    create(
      body: Anthropic.MessageCreateParamsNonStreaming,
      options?: { timeout?: number; maxRetries?: number },
    ): PromiseLike<Anthropic.Message>;
  };
}

export interface ClaudeDecision {
  /** False when Claude gave no usable answer; `error` says why and the engine's `claudeOnError` decides. */
  readonly ok: boolean;
  readonly verdict: 'CONFIRM' | 'CAUTION' | 'REJECT';
  readonly sizeMultiplier: number;
  readonly blocked: boolean;
  readonly entry: ClaudeReply['e'] | null;
  readonly stop: ClaudeReply['sl'] | null;
  readonly target: ClaudeReply['tg'] | null;
  readonly codes: readonly string[];
  readonly confidence: number;
  readonly why: string;
  readonly latencyMs: number;
  /** Answer reused from a call for the same setup within `CLAUDE_REUSE_MS`. */
  readonly reused: boolean;
  readonly error?: string;
  /** Codes Claude gave that its own input contradicts (removed from `codes`), e.g. AGAINST_MARKET on a trade with the NIFTY. */
  readonly contradicted?: readonly string[];
}

export interface ClaudeStats {
  readonly configured: boolean;
  readonly model: string;
  readonly day: string;
  readonly calls: number;
  readonly reused: number;
  readonly errors: number;
  readonly maxCallsPerDay: number;
  readonly verdicts: Readonly<Record<'CONFIRM' | 'CAUTION' | 'REJECT', number>>;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly costUsd: number;
  readonly avgLatencyMs: number | null;
  readonly lastError: string | null;
}

/** Haiku 5.5 list prices per token, prompts up to 100K tokens (every call here is ~1.5K). */
const PRICE = { input: 0.10e-6, output: 0.50e-6, cacheRead: 0.01e-6, cacheWrite: 0.125e-6 };

/**
 * A blocked setup is re-offered every 2 s cycle until it changes; reusing the
 * answer for 5 minutes stops that from re-buying the same verdict.
 */
export const CLAUDE_REUSE_MS = 5 * 60_000;

/** The second, deeper check may take this long: 50 replayed ones took 9.4 s in the middle and 17.3 s at most (31 Dec 2026). */
export const CLAUDE_DOUBLE_CHECK_TIMEOUT_MS = 20_000;

/** Stops up to this % of price are the engine's normal stop (floor 0.85%), never too wide. */
export const NORMAL_STOP_MAX_PCT = 1.2;

const setupPrefix = (x: Pick<ClaudeEntryInput, 'symbol' | 'side' | 'strategyId'>): string => `${x.symbol}|${x.side}|${x.strategyId}|`;

/** One answer per setup: same symbol, side, strategy, stop and target, entry within ~0.25%; a second trade on the stock is its own question. */
export function claudeSetupKey(x: Pick<ClaudeEntryInput, 'symbol' | 'side' | 'strategyId' | 'entry' | 'stop' | 'target' | 'prior' | 'strongWithoutNifty' | 'doubleCheck'>): string {
  const bucket = x.entry > 0 ? Math.round(Math.log(x.entry) / Math.log(1.0025)) : 0;
  return `${setupPrefix(x)}${r2(x.stop)}|${r2(x.target)}|${bucket}${x.prior ? '|2nd' : ''}${x.strongWithoutNifty ? '|strong' : ''}${x.doubleCheck ? '|double' : ''}`;
}

/**
 * "Against" codes the input itself contradicts: AGAINST_MARKET when the NIFTY
 * side Claude was given (mkt) is the trade's side, and the same for the 15-min
 * trend (htf) and the daily trend (dt). 22 Dec 2026: NAM-INDIA SELL was cautioned
 * AGAINST_MARKET with the NIFTY down 0.76% and the engine's market filter passed.
 * STOP_TOO_WIDE on a stop near the engine's own 0.85% floor is one too: on
 * 23 Dec NATIONALUM (0.88%) and CGPOWER (0.96%) were cautioned for a distance
 * the engine itself demands.
 */
export function contradictedCodes(
  input: Pick<ClaudeEntryInput, 'side' | 'marketSide' | 'htfSide' | 'dailyTrend'> & Partial<Pick<ClaudeEntryInput, 'entry' | 'stop'>>,
  codes: readonly string[],
): string[] {
  const out: string[] = [];
  if (codes.includes('STOP_TOO_WIDE') && input.entry && input.stop
    && (Math.abs(input.entry - input.stop) / input.entry) * 100 <= NORMAL_STOP_MAX_PCT) out.push('STOP_TOO_WIDE');
  if (codes.includes('AGAINST_MARKET') && input.marketSide === input.side) out.push('AGAINST_MARKET');
  if (codes.includes('AGAINST_HTF') && input.htfSide === input.side) out.push('AGAINST_HTF');
  if (codes.includes('AGAINST_DAILY_TREND') && input.dailyTrend === input.side) out.push('AGAINST_DAILY_TREND');
  return out;
}

/**
 * The decision without the codes its own input contradicts. A CAUTION that
 * rested on nothing else (no code left, every level OK) becomes a CONFIRM: its
 * only reason was false. A stop called WIDE counts as OK when that was the
 * contradicted point. A REJECT always stands.
 */
export function withoutContradicted(d: ClaudeDecision, contradicted: readonly string[]): ClaudeDecision {
  const codes = d.codes.filter((c) => !contradicted.includes(c));
  const stopOk = d.stop === 'OK' || (d.stop === 'WIDE' && contradicted.includes('STOP_TOO_WIDE'));
  const cleared = d.verdict === 'CAUTION' && codes.length === 0 && d.entry === 'OK' && stopOk && d.target === 'OK';
  return { ...d, codes, contradicted, ...(cleared ? { verdict: 'CONFIRM' as const, sizeMultiplier: 1 } : {}) };
}

/** A level Claude calls BAD is a REJECT whatever verdict it gave. */
export function decisionOf(reply: ClaudeReply, latencyMs: number): ClaudeDecision {
  const badLevel = reply.e === 'BAD' || reply.sl === 'BAD' || reply.tg === 'BAD';
  const verdict = badLevel ? 'REJECT' : reply.v;
  return {
    ok: true,
    verdict,
    sizeMultiplier: verdict === 'REJECT' ? 0 : verdict === 'CAUTION' ? 0.5 : 1,
    blocked: verdict === 'REJECT',
    entry: reply.e,
    stop: reply.sl,
    target: reply.tg,
    codes: reply.c.slice(0, 3),
    confidence: Math.max(0, Math.min(100, reply.conf)),
    why: reply.why.slice(0, 160),
    latencyMs,
    reused: false,
  };
}

function failed(error: string, latencyMs: number): ClaudeDecision {
  return {
    ok: false, verdict: 'CONFIRM', sizeMultiplier: 1, blocked: false,
    entry: null, stop: null, target: null, codes: [], confidence: 0,
    why: `Claude unavailable: ${error}`, latencyMs, reused: false, error,
  };
}

export interface ClaudeUsage {
  readonly day: string;
  readonly calls: number;
  readonly reused: number;
  readonly errors: number;
  readonly verdicts: Readonly<Record<'CONFIRM' | 'CAUTION' | 'REJECT', number>>;
  readonly tokens: Readonly<Record<'input' | 'output' | 'cacheRead' | 'cacheWrite', number>>;
  readonly latencyTotal: number;
}

export class ClaudeVerifier {
  private readonly cfg: ClaudeVerifierConfig | null;
  private readonly client: ClaudeMessagesClient | null;
  private readonly clock: Clock;
  private readonly recent = new Map<string, { at: number; decision: ClaudeDecision }>();
  private readonly inFlight = new Map<string, Promise<ClaudeDecision>>();
  private readonly plans = new Map<string, { at: number; decision: Promise<ClaudePlanDecision> }>();
  /** When each setup was last forgotten (`forget`): an answer asked for before that is not saved. */
  private readonly forgotten = new Map<string, number>();
  private day = '';
  private calls = 0;
  private reusedCount = 0;
  private errors = 0;
  private verdicts = { CONFIRM: 0, CAUTION: 0, REJECT: 0 };
  private tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  private latencyTotal = 0;
  private lastError: string | null = null;

  /** `cfg: null` (no ANTHROPIC_API_KEY) makes every call fail fast with "not configured". */
  constructor(cfg: ClaudeVerifierConfig | null, opts: { readonly client?: ClaudeMessagesClient; readonly clock?: Clock } = {}) {
    this.cfg = cfg;
    this.clock = opts.clock ?? SystemClock;
    this.client = cfg ? (opts.client ?? new Anthropic({ apiKey: cfg.apiKey })) : null;
  }

  get configured(): boolean {
    return this.cfg !== null;
  }

  /** `review`: a verdict on a setup that will not trade; kept apart so it is never reused for a real entry. */
  async verify(input: ClaudeEntryInput, opts: { readonly review?: boolean } = {}): Promise<ClaudeDecision> {
    this.rollDay();
    if (!this.cfg || !this.client) return failed('ANTHROPIC_API_KEY not set', 0);

    const key = `${opts.review ? 'REVIEW|' : ''}${claudeSetupKey(input)}`;
    const now = this.clock.ms();
    const hit = this.recent.get(key);
    if (hit && now - hit.at < CLAUDE_REUSE_MS) {
      this.reusedCount++;
      return { ...hit.decision, reused: true, latencyMs: 0 };
    }
    const pending = this.inFlight.get(key);
    if (pending) return pending;

    if (this.calls >= this.cfg.maxCallsPerDay) {
      return this.fail(`daily cap of ${this.cfg.maxCallsPerDay} calls reached`, 0);
    }
    const call = this.ask(this.cfg, this.client, input).finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, call);
    const decision = await call;
    // Only real answers are reused; a timeout is retried on the next cycle.
    if (decision.ok && !((this.forgotten.get(setupPrefix(input)) ?? -1) >= now)) this.recent.set(key, { at: this.clock.ms(), decision });
    if (this.recent.size > 500) {
      for (const [k, v] of this.recent) if (this.clock.ms() - v.at >= CLAUDE_REUSE_MS) this.recent.delete(k);
    }
    return decision;
  }

  /**
   * Drop the saved answers on a setup, whatever its levels, so its next entry asks again. Called when Claude refuses
   * to re-plan it: on 28 Dec 2026 AUBANK traded on a four-minute-old CONFIRM that Claude had since taken back.
   */
  forget(setup: Pick<ClaudeEntryInput, 'symbol' | 'side' | 'strategyId'>): void {
    const prefix = setupPrefix(setup);
    for (const k of this.recent.keys()) if (k.startsWith(prefix)) this.recent.delete(k);
    this.forgotten.set(prefix, this.clock.ms());
  }

  /** Better levels for a setup the engine refused over its price levels, or a REJECT. No answer means no trade. */
  async plan(input: ClaudePlanInput): Promise<ClaudePlanDecision> {
    this.rollDay();
    const now = this.clock.ms();
    const none = (why: string, latencyMs: number): ClaudePlanDecision => ({
      ok: false, verdict: 'REJECT', kind: 'NOW', entry: input.entry, stop: input.stop, target: input.target, waitMin: 0,
      codes: [], confidence: 0, why: `Claude unavailable: ${why}`, latencyMs, reused: false,
    });
    if (!this.cfg || !this.client) return none('ANTHROPIC_API_KEY not set', 0);
    const key = `${input.symbol}|${input.side}|${input.strategyId}`;
    const hit = this.plans.get(key);
    if (hit && now - hit.at < CLAUDE_PLAN_REUSE_MS) {
      const d = await hit.decision;
      if (d.ok) {
        this.reusedCount++;
        return { ...d, reused: true, latencyMs: 0 };
      }
      if (this.plans.get(key) === hit) this.plans.delete(key);
    }
    if (this.calls >= this.cfg.maxCallsPerDay) return none(this.fail(`daily cap of ${this.cfg.maxCallsPerDay} calls reached`, 0).error!, 0);
    for (const [k, v] of this.plans) if (now - v.at >= CLAUDE_PLAN_REUSE_MS) this.plans.delete(k);
    const decision = this.request(this.cfg, this.client, CLAUDE_PLAN_PROMPT, claudePlanPayload(input), PLAN_SCHEMA, 4096, evidence(input)).then((r): ClaudePlanDecision => {
      if (!r.ok) return none(r.failure.error!, r.failure.latencyMs);
      const p = planReplySchema.safeParse(r.raw);
      if (!p.success) return none(this.fail('schema mismatch', r.latencyMs).error!, r.latencyMs);
      this.verdicts[p.data.v]++;
      const contradicted = contradictedCodes(input, p.data.c);
      return {
        ok: true, verdict: p.data.v, kind: p.data.a, entry: p.data.e, stop: p.data.sl, target: p.data.tg,
        waitMin: p.data.a === 'PULLBACK' ? Math.max(10, Math.min(45, p.data.w)) : 0,
        codes: p.data.c.filter((c) => !contradicted.includes(c)).slice(0, 3),
        confidence: Math.max(0, Math.min(100, p.data.conf)), why: p.data.why.slice(0, 200), latencyMs: r.latencyMs, reused: false,
      };
    });
    this.plans.set(key, { at: now, decision });
    return decision;
  }

  private async ask(cfg: ClaudeVerifierConfig, client: ClaudeMessagesClient, input: ClaudeEntryInput): Promise<ClaudeDecision> {
    const extra = [
      ...evidence(input),
      ...(input.strongWithoutNifty ? [CLAUDE_STRONG_ENTRY_PROMPT] : []),
      ...(input.prior ? [CLAUDE_SECOND_ENTRY_PROMPT] : []),
      ...(input.doubleCheck ? [CLAUDE_DOUBLE_CHECK_PROMPT] : []),
    ];
    // The deeper check may think longer; the engine looks at the live price again after it.
    const deeper: ClaudeVerifierConfig = input.doubleCheck
      ? { ...cfg, effort: cfg.effort === 'low' ? 'medium' : cfg.effort, timeoutMs: Math.max(cfg.timeoutMs, CLAUDE_DOUBLE_CHECK_TIMEOUT_MS) }
      : cfg;
    const r = await this.request(deeper, client, CLAUDE_SYSTEM_PROMPT, claudeEntryPayload(input), OUTPUT_SCHEMA, input.doubleCheck ? 4096 : 2048, extra);
    if (!r.ok) return r.failure;
    const parsed = replySchema.safeParse(r.raw);
    if (!parsed.success) return this.fail('schema mismatch', r.latencyMs);
    const answered = decisionOf(parsed.data, r.latencyMs);
    // Drop reasons the input contradicts and keep them for the log; the verdict stands.
    const contradicted = contradictedCodes(input, answered.codes);
    const decision = contradicted.length ? withoutContradicted(answered, contradicted) : answered;
    this.verdicts[decision.verdict]++;
    return decision;
  }

  /** One Messages API call; every failure is counted and named here. */
  private async request(
    cfg: ClaudeVerifierConfig, client: ClaudeMessagesClient, system: string, content: string, schema: Record<string, unknown>, thinkingTokens = 2048, extra: readonly string[] = [],
  ): Promise<{ ok: true; raw: unknown; latencyMs: number } | { ok: false; failure: ClaudeDecision }> {
    const no = (error: string, latencyMs: number): { ok: false; failure: ClaudeDecision } => ({ ok: false, failure: this.fail(error, latencyMs) });
    this.calls++;
    const started = this.clock.ms();
    try {
      const res = await client.messages.create(
        {
          model: CLAUDE_MODEL,
          // A ~60-token JSON answer, plus room for thinking when it is on.
          max_tokens: cfg.thinking === 'off' ? 400 : thinkingTokens,
          ...(cfg.thinking === 'off' ? { thinking: { type: 'disabled' as const } } : {}),
          system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }, ...extra.map((text) => ({ type: 'text' as const, text }))],
          messages: [{ role: 'user', content }],
          output_config: { effort: cfg.effort, format: { type: 'json_schema', schema } },
        },
        // No SDK retries: a retried call would arrive after the setup is stale.
        { timeout: cfg.timeoutMs, maxRetries: 0 },
      );
      const latency = Math.max(1, this.clock.ms() - started);
      this.latencyTotal += latency;
      this.addUsage(res.usage);

      if (res.stop_reason === 'refusal') return no('refused', latency);
      if (res.stop_reason === 'max_tokens') return no('answer cut off at max_tokens', latency);
      const text = res.content.find((b): b is Anthropic.TextBlock => b.type === 'text')?.text;
      if (!text) return no('empty answer', latency);
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        return no('non-JSON answer', latency);
      }
      return { ok: true, raw, latencyMs: latency };
    } catch (e) {
      const latency = Math.max(1, this.clock.ms() - started);
      this.latencyTotal += latency;
      if (e instanceof Anthropic.APIConnectionTimeoutError) return no(`timeout after ${cfg.timeoutMs}ms`, latency);
      if (e instanceof Anthropic.AuthenticationError) return no('invalid ANTHROPIC_API_KEY', latency);
      if (e instanceof Anthropic.RateLimitError) return no('rate limited', latency);
      if (e instanceof Anthropic.APIError) return no(`http ${e.status ?? '?'}`, latency);
      return no(e instanceof Error ? e.message : String(e), latency);
    }
  }

  private fail(error: string, latencyMs: number): ClaudeDecision {
    this.errors++;
    this.lastError = error;
    console.warn(`[claude] ${CLAUDE_MODEL} no verdict: ${error} (${latencyMs}ms)`);
    return failed(error, latencyMs);
  }

  private addUsage(u: Anthropic.Usage | undefined): void {
    if (!u) return;
    this.tokens.input += u.input_tokens ?? 0;
    this.tokens.output += u.output_tokens ?? 0;
    this.tokens.cacheRead += u.cache_read_input_tokens ?? 0;
    this.tokens.cacheWrite += u.cache_creation_input_tokens ?? 0;
  }

  private rollDay(): void {
    const day = istDateKey(this.clock.now());
    if (day === this.day) return;
    this.day = day;
    this.calls = 0;
    this.reusedCount = 0;
    this.errors = 0;
    this.verdicts = { CONFIRM: 0, CAUTION: 0, REJECT: 0 };
    this.tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    this.latencyTotal = 0;
    this.lastError = null;
  }

  /** What a restart must not reset: today's calls count towards the daily cap, and the spend is shown. */
  usage(): ClaudeUsage {
    this.rollDay();
    return {
      day: this.day, calls: this.calls, reused: this.reusedCount, errors: this.errors,
      verdicts: { ...this.verdicts }, tokens: { ...this.tokens }, latencyTotal: this.latencyTotal,
    };
  }

  /** Carry on from the usage saved earlier the same day; another day's is ignored. */
  restoreUsage(u: ClaudeUsage | undefined): void {
    this.rollDay();
    if (!u || u.day !== this.day) return;
    this.calls += u.calls;
    this.reusedCount += u.reused;
    this.errors += u.errors;
    this.latencyTotal += u.latencyTotal;
    for (const k of ['CONFIRM', 'CAUTION', 'REJECT'] as const) this.verdicts[k] += u.verdicts[k];
    for (const k of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) this.tokens[k] += u.tokens[k];
  }

  /** Today's (IST) usage and spend, for the dashboard. */
  stats(): ClaudeStats {
    this.rollDay();
    const t = this.tokens;
    const cost = t.input * PRICE.input + t.output * PRICE.output + t.cacheRead * PRICE.cacheRead + t.cacheWrite * PRICE.cacheWrite;
    return {
      configured: this.configured,
      model: CLAUDE_MODEL,
      day: this.day,
      calls: this.calls,
      reused: this.reusedCount,
      errors: this.errors,
      maxCallsPerDay: this.cfg?.maxCallsPerDay ?? 0,
      verdicts: { ...this.verdicts },
      inputTokens: t.input,
      outputTokens: t.output,
      cacheReadTokens: t.cacheRead,
      cacheWriteTokens: t.cacheWrite,
      costUsd: Math.round(cost * 10_000) / 10_000,
      avgLatencyMs: this.calls > 0 ? Math.round(this.latencyTotal / this.calls) : null,
      lastError: this.lastError,
    };
  }
}
