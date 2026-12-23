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
 * CONFIRM changes nothing. Claude can never raise size or move a level.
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
  /** The strategy's closed-trade record. */
  readonly record?: { readonly trades: number; readonly expectancyR: number; readonly profitFactor: number | null } | null;
  /** Recent 5-min bars, oldest first; the last may still be forming. */
  readonly bars: readonly ClaudeBar[];
}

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
    rec: x.record ? [x.record.trades, r2(x.record.expectancyR), x.record.profitFactor != null ? r2(x.record.profitFactor) : null] : null,
    b: x.bars.slice(-CLAUDE_BARS).map((b) => [r2(b.open), r2(b.high), r2(b.low), r2(b.close), Math.round(b.volume / 100) / 10]),
  };
  for (const k of Object.keys(out)) if (out[k] === null) delete out[k];
  return JSON.stringify(out);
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

/**
 * Stable, cached prefix (Haiku 5.5 caches from 512 tokens; this is ~900), so
 * after the first call each entry pays 10% for it. Never put per-call data
 * here — one changed byte re-writes the cache.
 */
export const CLAUDE_SYSTEM_PROMPT = `You verify intraday equity entries for an automated NSE trading engine before an order is placed. A deterministic engine already generated the setup and enforced its hard rules; other models already voted. Your job is to check the three price levels against the recent bars and the market context, catch what fixed rules miss, and answer in the required JSON only.

Input keys (prices in rupees; missing keys mean unknown, ignore them):
s symbol; d side (BUY = long, SELL = short); st strategy id; t time IST; e entry (live executable price); sl stop loss; tg target; rr reward:risk; rk stop distance as % of entry; q setup quality 0-100; ag/cf strategies agreeing/conflicting; a5 5-min ATR; da daily ATR (average day range); vw (price - session VWAP) / 5-min ATR, signed; dr position in today's range (0 = day low, 1 = day high); dy today's [open, high, low]; htf 15-min trend side; mkt NIFTY direction now (FLAT = no clear direction: neutral, not against the trade, so the stock's own bars must carry it; the opposite of d = the engine sends only its stronger setups for you to judge, see Trades against the NIFTY); dt stock's daily trend; rs stock day % minus NIFTY day %; sec % of same-sector peers green today; mr first-hour range / daily ATR; chop two-sided chop reason; tags LIVE filters this setup fails (PAPER or review-only setups); ens other models' consensus "VERDICT grade agree/total"; rec strategy record [closed trades, average R, profit factor]; b last 5-min bars [open, high, low, close, volume in thousands], oldest first, the last bar may still be forming.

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

/** Stops up to this % of price are the engine's normal stop (floor 0.85%), never too wide. */
export const NORMAL_STOP_MAX_PCT = 1.2;

/** One answer per setup: same symbol, side, strategy, stop and target, entry within ~0.25%. */
export function claudeSetupKey(x: Pick<ClaudeEntryInput, 'symbol' | 'side' | 'strategyId' | 'entry' | 'stop' | 'target'>): string {
  const bucket = x.entry > 0 ? Math.round(Math.log(x.entry) / Math.log(1.0025)) : 0;
  return `${x.symbol}|${x.side}|${x.strategyId}|${r2(x.stop)}|${r2(x.target)}|${bucket}`;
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

export class ClaudeVerifier {
  private readonly cfg: ClaudeVerifierConfig | null;
  private readonly client: ClaudeMessagesClient | null;
  private readonly clock: Clock;
  private readonly recent = new Map<string, { at: number; decision: ClaudeDecision }>();
  private readonly inFlight = new Map<string, Promise<ClaudeDecision>>();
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
    if (decision.ok) this.recent.set(key, { at: this.clock.ms(), decision });
    if (this.recent.size > 500) {
      for (const [k, v] of this.recent) if (this.clock.ms() - v.at >= CLAUDE_REUSE_MS) this.recent.delete(k);
    }
    return decision;
  }

  private async ask(cfg: ClaudeVerifierConfig, client: ClaudeMessagesClient, input: ClaudeEntryInput): Promise<ClaudeDecision> {
    this.calls++;
    const started = this.clock.ms();
    try {
      const res = await client.messages.create(
        {
          model: CLAUDE_MODEL,
          // A ~60-token JSON answer, plus room for thinking when it is on.
          max_tokens: cfg.thinking === 'off' ? 400 : 2048,
          ...(cfg.thinking === 'off' ? { thinking: { type: 'disabled' as const } } : {}),
          system: [{ type: 'text', text: CLAUDE_SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
          messages: [{ role: 'user', content: claudeEntryPayload(input) }],
          output_config: { effort: cfg.effort, format: { type: 'json_schema', schema: OUTPUT_SCHEMA } },
        },
        // No SDK retries: a retried call would arrive after the setup is stale.
        { timeout: cfg.timeoutMs, maxRetries: 0 },
      );
      const latency = Math.max(1, this.clock.ms() - started);
      this.latencyTotal += latency;
      this.addUsage(res.usage);

      if (res.stop_reason === 'refusal') return this.fail('refused', latency);
      if (res.stop_reason === 'max_tokens') return this.fail('answer cut off at max_tokens', latency);
      const text = res.content.find((b): b is Anthropic.TextBlock => b.type === 'text')?.text;
      if (!text) return this.fail('empty answer', latency);
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        return this.fail('non-JSON answer', latency);
      }
      const parsed = replySchema.safeParse(raw);
      if (!parsed.success) return this.fail('schema mismatch', latency);
      const answered = decisionOf(parsed.data, latency);
      // Drop reasons the input contradicts and keep them for the log; the verdict stands.
      const contradicted = contradictedCodes(input, answered.codes);
      const decision = contradicted.length
        ? { ...answered, codes: answered.codes.filter((c) => !contradicted.includes(c)), contradicted }
        : answered;
      this.verdicts[decision.verdict]++;
      return decision;
    } catch (e) {
      const latency = Math.max(1, this.clock.ms() - started);
      this.latencyTotal += latency;
      if (e instanceof Anthropic.APIConnectionTimeoutError) return this.fail(`timeout after ${cfg.timeoutMs}ms`, latency);
      if (e instanceof Anthropic.AuthenticationError) return this.fail('invalid ANTHROPIC_API_KEY', latency);
      if (e instanceof Anthropic.RateLimitError) return this.fail('rate limited', latency);
      if (e instanceof Anthropic.APIError) return this.fail(`http ${e.status ?? '?'}`, latency);
      return this.fail(e instanceof Error ? e.message : String(e), latency);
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
