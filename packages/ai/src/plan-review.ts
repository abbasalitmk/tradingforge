import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';

/**
 * Claude's final read on a stock's trade plan (the dashboard's Stock Analysis
 * module): one call reviews the best intraday and the best swing entry against
 * the bars, the backtest on this stock and the other models' votes, and says
 * which to take. Read-only advice — it never reaches the trading engine.
 */

/** Owner's choice (22 Dec 2026): Haiku only for the plan review — fast and about $0.001 a call. */
export const PLAN_REVIEW_MODEL_DEFAULT = 'claude-haiku-5-5';

/** Models with a server-side refusal fallback; Haiku 5.5 has none, so the parameter is not sent for it. */
const FALLBACK_MODELS: ReadonlySet<string> = new Set(['claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5', 'claude-fable-5-1']);

export interface PlanReviewLevels {
  readonly kind: 'NOW' | 'NEXT_SESSION';
  readonly side: 'BUY' | 'SELL';
  readonly strategy: string;
  readonly entry: number;
  readonly stop: number;
  readonly target: number;
  readonly rewardRisk: number;
  readonly riskPct: number;
  readonly trigger: string | null;
  readonly backtest: { trades: number; winRatePct: number | null; expectancyR: number | null; profitFactor: number | null; source: string } | null;
  readonly consensus: string | null;
  readonly agreeing: number;
  readonly conflicting: number;
}

export interface PlanReviewInput {
  readonly symbol: string;
  readonly asOfIst: string;
  readonly marketOpen: boolean;
  readonly ltp: number | null;
  readonly dayChangePct: number | null;
  readonly day: { open: number; high: number; low: number } | null;
  readonly prevSession: { high: number; low: number; close: number } | null;
  readonly dailyAtr: number | null;
  readonly dailyTrend: 'BUY' | 'SELL' | null;
  readonly htf15m: 'BUY' | 'SELL' | null;
  readonly ema: { e20: number | null; e50: number | null; e200: number | null };
  readonly range52w: { high: number | null; low: number | null };
  /** Last 5-min bars [o,h,l,c,volK], oldest first. */
  readonly bars5m: ReadonlyArray<readonly [number, number, number, number, number]>;
  /** Last daily bars [o,h,l,c], oldest first. */
  readonly bars1d: ReadonlyArray<readonly [number, number, number, number]>;
  readonly intraday: PlanReviewLevels | null;
  readonly swing: PlanReviewLevels | null;
}

const styleReview = {
  type: 'object',
  properties: {
    v: { type: 'string', enum: ['CONFIRM', 'CAUTION', 'REJECT', 'NO_PLAN'] },
    entry: { type: 'string', enum: ['OK', 'LATE', 'BAD', 'NA'] },
    stop: { type: 'string', enum: ['OK', 'TIGHT', 'WIDE', 'BAD', 'NA'] },
    target: { type: 'string', enum: ['OK', 'NEAR', 'FAR', 'BAD', 'NA'] },
    conf: { type: 'integer' },
    why: { type: 'string' },
  },
  required: ['v', 'entry', 'stop', 'target', 'conf', 'why'],
  additionalProperties: false,
} as const;

const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    intraday: styleReview,
    swing: styleReview,
    best: { type: 'string', enum: ['INTRADAY', 'SWING', 'NONE'] },
    summary: { type: 'string' },
  },
  required: ['intraday', 'swing', 'best', 'summary'],
  additionalProperties: false,
} as const;

const styleSchema = z.object({
  v: z.enum(['CONFIRM', 'CAUTION', 'REJECT', 'NO_PLAN']),
  entry: z.enum(['OK', 'LATE', 'BAD', 'NA']),
  stop: z.enum(['OK', 'TIGHT', 'WIDE', 'BAD', 'NA']),
  target: z.enum(['OK', 'NEAR', 'FAR', 'BAD', 'NA']),
  conf: z.number().int(),
  why: z.string(),
});
const replySchema = z.object({ intraday: styleSchema, swing: styleSchema, best: z.enum(['INTRADAY', 'SWING', 'NONE']), summary: z.string() });
export type PlanReview = z.infer<typeof replySchema>;

export type PlanReviewResult =
  | { readonly ok: true; readonly review: PlanReview; readonly model: string; readonly latencyMs: number; readonly costUsd: number | null }
  | { readonly ok: false; readonly error: string; readonly latencyMs: number };

/** Stable and cached; per-stock data goes in the user message only. */
export const PLAN_REVIEW_SYSTEM_PROMPT = `You are the final reviewer of trade plans for NSE cash equities in a read-only analysis tool. A deterministic engine has already built, for one stock, the best intraday plan and the best swing plan from several strategies, scored them on how each strategy did on this stock's own history (backtest), and collected other models' votes. Judge each plan's entry, stop and target against the bars and context, and say which plan, if either, is the better trade. Answer in the required JSON only.

Input (JSON, prices in rupees, missing values unknown): symbol; asOfIst; marketOpen; ltp; dayChangePct; day (today's open/high/low); prevSession (high/low/close); dailyAtr (average daily range); dailyTrend and htf15m (BUY = up, SELL = down, null = mixed); ema (daily 20/50/200); range52w; bars5m (last 5-min bars [open, high, low, close, volume in thousands], oldest first, the last may still be forming); bars1d (last daily bars [open, high, low, close]); intraday and swing plans: kind (NOW = enter at the live price now; NEXT_SESSION = a trigger to wait for, see trigger), side, strategy, entry, stop, target, rewardRisk, riskPct (stop distance % of entry), backtest (this stock: trades, winRatePct, expectancyR = average net R a trade, profitFactor, source STRATEGY or RULE), consensus (other models' verdict), agreeing/conflicting strategies. A null plan means no plan of that style: answer NO_PLAN with NA grades.

Intraday plans: judge on the 5-min bars and the day's range. Entry LATE only when the bars show the move turning against the trade at entry (wicks, a reversal bar) — a fill near the day's extreme with the trend is strength. Stop TIGHT only if under about 1x the typical 5-min range or under 0.85% of price; WIDE if more than about 3x so the target is unrealistic. A target beyond today's high (long) or low (short) is normal for a trend trade; FAR only if it needs more than the daily ATR from the day's extreme or sits past a level the bars just rejected.
Swing plans: judge on the daily bars. The stop should sit beyond the last daily swing or a moving average, typically 1-2.5x the daily ATR; the target should be reachable in a few days to two weeks (about 1-4x the daily ATR) and not straight into the 52-week high (long) or low (short) that the bars rejected.
Backtest: trust it only with 10 or more trades; a negative expectancy over 10+ trades is a concrete reason for CAUTION or REJECT; fewer trades are an anecdote. Do not reject on the consensus alone.

Verdicts: REJECT when a level is BAD or the bars give a concrete reason the trade likely fails; CAUTION for one concern you can point to; CONFIRM when the levels are sound and the context supports or is neutral. best: the style you would take now (a CONFIRMed NOW plan beats a NEXT_SESSION trigger at equal quality), or NONE when neither should be taken. why: at most 25 words each, naming the concrete reason. summary: at most 40 words, plain language for a retail trader. conf: confidence 0-100.`;

export interface PlanReviewerConfig {
  readonly apiKey: string;
  readonly model?: string;
  readonly effort?: 'low' | 'medium' | 'high';
  readonly timeoutMs?: number;
}

/** USD per million tokens [input, output] for cost display; unknown models show no cost. */
const PRICES: Record<string, readonly [number, number]> = {
  'claude-opus-5-5': [4, 20],
  'claude-sonnet-5-5': [2, 10],
  'claude-haiku-5-5': [0.1, 0.5],
};

export class ClaudePlanReviewer {
  private readonly client: Anthropic;
  private readonly model: string;
  private readonly effort: 'low' | 'medium' | 'high';
  private readonly timeoutMs: number;

  constructor(cfg: PlanReviewerConfig) {
    this.client = new Anthropic({ apiKey: cfg.apiKey });
    this.model = cfg.model ?? PLAN_REVIEW_MODEL_DEFAULT;
    this.effort = cfg.effort ?? 'medium';
    this.timeoutMs = cfg.timeoutMs ?? 60_000;
  }

  get modelId(): string {
    return this.model;
  }

  async review(input: PlanReviewInput): Promise<PlanReviewResult> {
    const started = Date.now();
    try {
      const res = await this.client.beta.messages.create(
        {
          model: this.model,
          max_tokens: 16000,
          // On a policy decline the API re-runs the request on a fallback model in the same call (where one exists).
          ...(FALLBACK_MODELS.has(this.model) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
          system: [{ type: 'text', text: PLAN_REVIEW_SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
          messages: [{ role: 'user', content: JSON.stringify(input) }],
          output_config: { effort: this.effort, format: { type: 'json_schema', schema: OUTPUT_SCHEMA } },
        },
        { timeout: this.timeoutMs, maxRetries: 0 },
      );
      const latencyMs = Date.now() - started;
      if (res.stop_reason === 'refusal') return { ok: false, error: 'Claude declined to review this plan', latencyMs };
      if (res.stop_reason === 'max_tokens') return { ok: false, error: 'answer cut off', latencyMs };
      const text = res.content.find((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')?.text;
      if (!text) return { ok: false, error: 'empty answer', latencyMs };
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        return { ok: false, error: 'non-JSON answer', latencyMs };
      }
      const parsed = replySchema.safeParse(raw);
      if (!parsed.success) return { ok: false, error: 'schema mismatch', latencyMs };
      const price = PRICES[res.model] ?? null;
      const u = res.usage;
      const costUsd = price
        ? Math.round((((u.input_tokens + (u.cache_creation_input_tokens ?? 0) * 1.25 + (u.cache_read_input_tokens ?? 0) * 0.1) * price[0]
          + u.output_tokens * price[1]) / 1_000_000) * 10_000) / 10_000
        : null;
      return { ok: true, review: parsed.data, model: res.model, latencyMs, costUsd };
    } catch (e) {
      const latencyMs = Date.now() - started;
      if (e instanceof Anthropic.APIConnectionTimeoutError) return { ok: false, error: `timeout after ${this.timeoutMs}ms`, latencyMs };
      if (e instanceof Anthropic.AuthenticationError) return { ok: false, error: 'invalid ANTHROPIC_API_KEY', latencyMs };
      if (e instanceof Anthropic.RateLimitError) return { ok: false, error: 'rate limited — try again shortly', latencyMs };
      if (e instanceof Anthropic.APIError) return { ok: false, error: `Claude API error ${e.status ?? '?'}`, latencyMs };
      return { ok: false, error: e instanceof Error ? e.message : String(e), latencyMs };
    }
  }
}
