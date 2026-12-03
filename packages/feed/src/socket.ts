import WebSocket from 'ws';

/** How long a closing socket gets to finish the close handshake before it is cut. */
export const GRACEFUL_CLOSE_MS = 3_000;

/**
 * Waits after Upstox refuses a connection (HTTP 401/403/429 on the handshake,
 * or a rejected authorize call): 5, then 10, then 15 minutes. Retrying every
 * few seconds keeps hitting a full connection quota or a suspended key — the
 * docs warn that repeated breaches can suspend API access — and each attempt
 * spends a REST authorize call from the 2,000-per-30-minutes budget.
 */
export const REFUSAL_BACKOFF_MS: readonly number[] = [5 * 60_000, 10 * 60_000, 15 * 60_000];

/** True when Upstox refused the connection itself, not a network blip. */
export function isRefusal(e: Error): boolean {
  return /Unexpected server response: (401|403|429)\b/.test(e.message)
    || /^(TOKEN_INVALID|RATE_LIMITED)\b/.test(e.message);
}

/** The wait before the next attempt after `refusals` consecutive refusals (1-based). */
export function refusalBackoffMs(refusals: number): number {
  if (refusals <= 0) return 0;
  return REFUSAL_BACKOFF_MS[Math.min(refusals, REFUSAL_BACKOFF_MS.length) - 1]!;
}

/**
 * Closes a socket the way the server expects. An open socket gets a normal
 * close frame (1000) and up to `timeoutMs` to complete the handshake, so
 * Upstox frees the connection slot at once instead of counting it until its
 * own timeout; only then is it cut. A socket still connecting has no session
 * to close and is aborted. Listeners are dropped first, so the closing socket
 * can no longer emit into the feed.
 */
export function closeSocket(ws: WebSocket | null, timeoutMs = GRACEFUL_CLOSE_MS): Promise<void> {
  if (!ws) return Promise.resolve();
  ws.removeAllListeners();
  ws.on('error', () => {});
  const cut = (): void => {
    try { ws.terminate(); } catch { /* already gone */ }
  };
  if (ws.readyState === WebSocket.CONNECTING) {
    cut();
    return Promise.resolve();
  }
  if (ws.readyState === WebSocket.CLOSED) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      cut();
      resolve();
    }, timeoutMs);
    timer.unref?.();
    ws.once('close', () => {
      clearTimeout(timer);
      resolve();
    });
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.close(1000, 'client reconnect');
      } catch {
        clearTimeout(timer);
        cut();
        resolve();
      }
    }
  });
}
