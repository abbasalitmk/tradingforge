import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { type Clock, SystemClock, type Result, ok, err } from '@tradeforger/core';
import { TokenStore, type UpstoxClient, UpstoxError } from '@tradeforger/upstox';

export interface TokenAuthorityOptions {
  readonly apiKey: string;
  readonly apiSecret: string;
  readonly redirectUri: string;
  readonly analyticsToken?: string | undefined;
  readonly envAccessToken?: string | undefined;
  readonly tokenFilePath?: string | undefined;
  readonly clock?: Clock;
}

export interface TokenStatusView {
  readonly hasTradingToken: boolean;
  readonly hasAnalyticsToken: boolean;
  readonly tradingExpiresAtMs: number | null;
  readonly tradingExpiresInMs: number | null;
  readonly loginUrl: string;
  readonly lastRefreshedAt: number | null;
  readonly source: 'ENV' | 'DISK' | 'OAUTH' | 'WEBHOOK' | 'NONE';
}

export function decodeJwtExpiryMs(token: string): number | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3 || !parts[1]) return null;
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { exp?: number };
    return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

/**
 * Single Shared Upstox Auth & Token Authority.
 *
 * Strictly reuses `@tradeforger/upstox`'s `TokenStore` and `UpstoxClient` so
 * Equity, F&O, and Commodities engines share ONE token provider and ONE OAuth
 * flow — zero duplicated auth code, zero competing sessions.
 */
export class TokenAuthority {
  readonly store: TokenStore;
  private readonly clock: Clock;
  private readonly apiKey: string;
  private readonly apiSecret: string;
  private readonly redirectUri: string;
  private readonly tokenFilePath: string;
  private readonly pendingStates = new Map<string, number>();
  private readonly refreshListeners: Array<(token: string) => void> = [];
  private cachedLogin: { url: string; expiresAtMs: number } | null = null;
  private lastRefreshedAt: number | null = null;
  private tokenSource: TokenStatusView['source'] = 'NONE';

  constructor(opts: TokenAuthorityOptions) {
    this.clock = opts.clock ?? SystemClock;
    this.apiKey = opts.apiKey;
    this.apiSecret = opts.apiSecret;
    this.redirectUri = opts.redirectUri;
    this.tokenFilePath = opts.tokenFilePath
      ?? (existsSync('/app/data') ? '/app/data/trading_token.json' : resolve(process.cwd(), 'data/trading_token.json'));

    this.store = new TokenStore(this.clock, {
      ...(opts.analyticsToken ? { analyticsToken: opts.analyticsToken } : {}),
    });

    this.bootstrapFromEnvOrDisk(opts.envAccessToken);
  }

  private bootstrapFromEnvOrDisk(envAccessToken?: string): void {
    const now = this.clock.ms();
    if (envAccessToken) {
      const exp = decodeJwtExpiryMs(envAccessToken);
      if (exp === null || exp > now + 60_000) {
        this.store.setTrading(envAccessToken);
        this.tokenSource = 'ENV';
        this.lastRefreshedAt = now;
        this.persist(envAccessToken);
        return;
      }
    }
    const persisted = this.loadPersisted();
    if (persisted) {
      this.store.setTrading(persisted);
      this.tokenSource = 'DISK';
      this.lastRefreshedAt = now;
    }
  }

  private loadPersisted(): string | null {
    try {
      if (!existsSync(this.tokenFilePath)) return null;
      const raw = JSON.parse(readFileSync(this.tokenFilePath, 'utf8')) as { token?: string };
      if (!raw.token) return null;
      const exp = decodeJwtExpiryMs(raw.token);
      if (exp !== null && exp <= this.clock.ms() + 60_000) return null;
      return raw.token;
    } catch {
      return null;
    }
  }

  private persist(token: string): void {
    try {
      mkdirSync(dirname(this.tokenFilePath), { recursive: true });
      writeFileSync(
        this.tokenFilePath,
        JSON.stringify({ token, savedAt: this.clock.now().toISOString() }),
        { encoding: 'utf8', mode: 0o600 },
      );
    } catch {
      // Non-fatal in read-only test containers
    }
  }

  /** Build Upstox OAuth dialog URL with a 10-minute single-use CSRF state nonce. */
  buildLoginUrl(): string {
    this.pruneStates();
    const state = randomBytes(16).toString('hex');
    const exp = this.clock.ms() + 10 * 60_000;
    this.pendingStates.set(state, exp);
    const url = `https://api.upstox.com/v2/login/authorization/dialog?response_type=code&client_id=${encodeURIComponent(this.apiKey)}&redirect_uri=${encodeURIComponent(this.redirectUri)}&state=${encodeURIComponent(state)}`;
    this.cachedLogin = { url, expiresAtMs: this.clock.ms() + 5 * 60_000 };
    return url;
  }

  /** Stable login URL for status polling — refreshes every 5 minutes without state-map churn. */
  private statusLoginUrl(): string {
    if (this.cachedLogin && this.cachedLogin.expiresAtMs > this.clock.ms()) {
      return this.cachedLogin.url;
    }
    return this.buildLoginUrl();
  }

  private pruneStates(): void {
    const now = this.clock.ms();
    for (const [s, exp] of this.pendingStates) {
      if (exp <= now) this.pendingStates.delete(s);
    }
  }

  verifyState(state: string | undefined): boolean {
    if (!state) return true; // tolerate legacy Upstox callbacks without state echo
    this.pruneStates();
    if (!this.pendingStates.has(state)) return false;
    this.pendingStates.delete(state);
    return true;
  }

  onRefresh(listener: (token: string) => void): () => void {
    this.refreshListeners.push(listener);
    return () => {
      const idx = this.refreshListeners.indexOf(listener);
      if (idx >= 0) this.refreshListeners.splice(idx, 1);
    };
  }

  /** Exchange OAuth code via the existing UpstoxClient and broadcast refresh to all engines. */
  async exchangeOAuthCode(
    client: UpstoxClient,
    params: { code: string; redirectUri?: string; state?: string },
  ): Promise<Result<{ accessToken: string }, UpstoxError>> {
    if (params.state && this.pendingStates.size > 0 && !this.verifyState(params.state)) {
      return err(new UpstoxError('BAD_REQUEST', 'invalid or expired OAuth state parameter'));
    }
    const r = await client.exchangeToken({
      code: params.code,
      clientId: this.apiKey,
      clientSecret: this.apiSecret,
      redirectUri: params.redirectUri ?? this.redirectUri,
    });
    if (!r.ok) return r;
    this.applyToken(r.value.accessToken, 'OAUTH');
    return ok({ accessToken: r.value.accessToken });
  }

  /**
   * Handle Upstox daily notifier webhook (/hooks/token): validate candidate
   * token via `/v2/user/profile` before promoting it into the shared TokenStore.
   */
  async acceptWebhookToken(
    candidateToken: string,
    verifyProfile: (token: string) => Promise<boolean>,
  ): Promise<Result<{ accepted: true }, UpstoxError>> {
    if (!candidateToken || candidateToken.length < 20) {
      return err(new UpstoxError('BAD_REQUEST', 'empty or malformed webhook token'));
    }
    const exp = decodeJwtExpiryMs(candidateToken);
    if (exp !== null && exp <= this.clock.ms() + 60_000) {
      return err(new UpstoxError('TOKEN_INVALID', 'webhook token is already expired'));
    }
    const valid = await verifyProfile(candidateToken);
    if (!valid) {
      return err(new UpstoxError('TOKEN_INVALID', 'webhook token failed /v2/user/profile verification'));
    }
    this.applyToken(candidateToken, 'WEBHOOK');
    return ok({ accepted: true });
  }

  applyToken(token: string, source: TokenStatusView['source'] = 'OAUTH'): void {
    this.store.setTrading(token);
    this.persist(token);
    this.tokenSource = source;
    this.lastRefreshedAt = this.clock.ms();
    for (const fn of this.refreshListeners) {
      try { fn(token); } catch { /* isolate listener failure */ }
    }
  }

  status(): TokenStatusView {
    const now = this.clock.ms();
    const expiresInMs = this.store.msUntilExpiry();
    return {
      hasTradingToken: this.store.trading() !== null,
      hasAnalyticsToken: this.store.data() !== null,
      tradingExpiresAtMs: expiresInMs !== null ? now + expiresInMs : null,
      tradingExpiresInMs: expiresInMs,
      loginUrl: this.statusLoginUrl(),
      lastRefreshedAt: this.lastRefreshedAt,
      source: this.tokenSource,
    };
  }
}
