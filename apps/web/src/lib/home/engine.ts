import { env } from '../env.ts';

const TIMEOUT_MS = 3_000;
const cache = new Map<string, { at: number; value: Promise<unknown> }>();

/** One GET from the engine, shared between open tabs for `maxAgeMs`. Read only: it never sends an order. */
export async function readEngine<T>(path: string, maxAgeMs: number): Promise<T> {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < maxAgeMs) return hit.value as Promise<T>;
  const { TF_ENGINE_URL, TF_ENGINE_TOKEN } = env();
  const value = fetch(new URL(path, TF_ENGINE_URL), {
    headers: { authorization: `Bearer ${TF_ENGINE_TOKEN}`, accept: 'application/json' },
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).then((r) => {
    if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
    return r.json() as Promise<unknown>;
  });
  cache.set(path, { at: Date.now(), value });
  // A failed read is asked again at once.
  value.catch(() => { if (cache.get(path)?.value === value) cache.delete(path); });
  return value as Promise<T>;
}
