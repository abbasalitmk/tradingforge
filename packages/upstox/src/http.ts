import { type Clock, SystemClock, type Result, ok, err } from '@tradeforger/core';
import { RateLimiter, ORDER_LIMITS, STANDARD_LIMITS } from './ratelimit.ts';
import { UpstoxError, classify } from './errors.ts';

export const LIVE_BASE = 'https://api.upstox.com';
export const HFT_BASE = 'https://api-hft.upstox.com';
export const SANDBOX_BASE = 'https://api-sandbox.upstox.com';

/** Which shared limiter a call draws from. */
export type Category = 'order' | 'standard';

export interface TokenSource {
  /** Bearer token for trading-plane calls, or null when unauthenticated. */
  trading(): string | null;
  /** Read-only analytics token for the data plane. Falls back to trading token. */
  data(): string | null;
}

export interface HttpOptions {
  readonly baseUrl?: string;
  readonly clock?: Clock;
  readonly timeoutMs?: number;
  readonly maxRetries?: number;
  readonly onHalt?: (e: UpstoxError) => void;
  readonly onRateLimit?: (e: UpstoxError, delayMs: number) => void;
  readonly orderLimiter?: RateLimiter;
  readonly standardLimiter?: RateLimiter;
  readonly candleLimiter?: RateLimiter;
}

interface RequestOptions {
  readonly method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  readonly query?: Record<string, string | number | undefined>;
  readonly body?: unknown;
  readonly headers?: Record<string, string>;
  readonly baseUrl?: string;
  readonly category?: Category;
  /** 'data' uses the analytics token (no static-IP requirement); 'trading'
   *  uses the daily OAuth token and must come from the allowlisted IP. */
  readonly plane?: 'data' | 'trading';
}

/**
 * The single choke point for every Upstox call.
 *
 * Rate limiting, retry, error classification and token selection all live here
 * so there is exactly one place to audit them. Nothing else in the codebase is
 * permitted to call fetch() against Upstox.
 */
/** Historical candles and option chains share this bucket, separate from quotes (`standard`). */
export const CANDLE_CHAIN_LIMITS = { perSecond: 12, perMinute: 250, per30Min: 1200 } as const;

export class UpstoxHttp {
  private readonly orderLimiter: RateLimiter;
  private readonly standardLimiter: RateLimiter;
  private readonly candleLimiter: RateLimiter;
  private readonly clock: Clock;

  private readonly tokens: TokenSource;
  private readonly opts: HttpOptions;

  constructor(tokens: TokenSource, opts: HttpOptions = {}) {
    this.tokens = tokens;
    this.opts = opts;
    this.clock = opts.clock ?? SystemClock;
    this.orderLimiter = opts.orderLimiter ?? new RateLimiter(ORDER_LIMITS, this.clock, 'order');
    this.standardLimiter = opts.standardLimiter ?? new RateLimiter(STANDARD_LIMITS, this.clock, 'standard');
    this.candleLimiter = opts.candleLimiter ?? new RateLimiter(CANDLE_CHAIN_LIMITS, this.clock, 'candle');
  }

  limiterStats() {
    return {
      order: this.orderLimiter.stats(),
      standard: this.standardLimiter.stats(),
      candle: this.candleLimiter.stats(),
    };
  }

  async request<T>(path: string, o: RequestOptions = {}): Promise<Result<T, UpstoxError>> {
    const category = o.category ?? 'standard';
    const plane = o.plane ?? 'trading';
    const isHeavy = path.includes('/historical-candle/') || path.includes('/option/chain');
    const limiter = category === 'order' ? this.orderLimiter : isHeavy ? this.candleLimiter : this.standardLimiter;
    const maxRetries = this.opts.maxRetries ?? 2;
    // A timed-out or 5xx order write has an UNKNOWN outcome — the exchange may
    // have accepted it. Retrying would risk a duplicate order, so such calls
    // retry only on 429 (definitely not processed) and otherwise surface the
    // error for the caller to reconcile against the order book.
    const ambiguousIfFailed = category === 'order' && (o.method ?? 'GET') !== 'GET';

    const token = plane === 'data'
      ? (this.tokens.data() ?? this.tokens.trading())
      : this.tokens.trading();

    if (!token) {
      return err(new UpstoxError('TOKEN_INVALID', `no ${plane} token available`));
    }

    const url = new URL(path, o.baseUrl ?? this.opts.baseUrl ?? LIVE_BASE);
    for (const [k, v] of Object.entries(o.query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }

    let lastError: UpstoxError | null = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      await limiter.acquire();

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.opts.timeoutMs ?? 10_000);

      try {
        const res = await fetch(url, {
          method: o.method ?? 'GET',
          headers: {
            accept: 'application/json',
            authorization: `Bearer ${token}`,
            ...(o.body === undefined ? {} : { 'content-type': 'application/json' }),
            ...(o.headers ?? {}),
          },
          ...(o.body === undefined ? {} : { body: JSON.stringify(o.body) }),
          signal: controller.signal,
        });

        const text = await res.text();
        let parsed: unknown = null;
        if (text) {
          try {
            parsed = JSON.parse(text);
          } catch {
            // Non-JSON HTML/text error bodies (e.g. CDN/gateway 429/502/503) must still be
            // classified by HTTP status rather than turning into a generic NETWORK SyntaxError.
            parsed = { message: text.slice(0, 200) };
          }
        }

        if (res.ok) return ok(parsed as T);

        lastError = classify(res.status, parsed);
        const retryAfterSec = lastError.kind === 'RATE_LIMITED' ? Number(res.headers.get('retry-after')) : NaN;
        const rateDelayMs = lastError.kind === 'RATE_LIMITED'
          ? (Number.isFinite(retryAfterSec) && retryAfterSec > 0
            ? Math.min(retryAfterSec * 1000, 15_000)
            : Math.min((attempt + 1) * 1500, 6_000))
          : undefined;
        if (rateDelayMs !== undefined) {
          limiter.cooldown(rateDelayMs);
          this.opts.onRateLimit?.(lastError, rateDelayMs);
        }

        // A halting failure will not fix itself on retry — surface it now.
        if (lastError.shouldHalt) {
          this.opts.onHalt?.(lastError);
          return err(lastError);
        }
        if (!lastError.retryable || attempt === maxRetries) return err(lastError);
        if (ambiguousIfFailed && lastError.kind !== 'RATE_LIMITED') return err(lastError);

        await this.backoff(attempt, rateDelayMs);
      } catch (e) {
        const aborted = e instanceof Error && e.name === 'AbortError';
        lastError = new UpstoxError(
          aborted ? 'TIMEOUT' : 'NETWORK',
          e instanceof Error ? e.message : String(e),
        );
        if (attempt === maxRetries || ambiguousIfFailed) return err(lastError);
        await this.backoff(attempt);
      } finally {
        clearTimeout(timer);
      }
    }

    return err(lastError ?? new UpstoxError('NETWORK', 'exhausted retries'));
  }

  /** Exponential backoff with jitter, so concurrent retries do not resynchronise. */
  private backoff(attempt: number, floorMs?: number): Promise<void> {
    const base = floorMs ?? Math.min(2 ** attempt * 250, 4_000);
    return new Promise((r) => setTimeout(r, base + Math.random() * 250));
  }
}
