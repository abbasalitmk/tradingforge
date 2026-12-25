'use client';

const RELOADED = 'tf-reloaded-at';

/**
 * After a new version goes live, a page that was left open asks for files that no longer
 * exist: reload once instead of breaking.
 */
export function orReload<T>(load: Promise<T>): Promise<T> {
  return load.catch((e: unknown) => {
    const last = Number(sessionStorage.getItem(RELOADED) ?? 0);
    if (Date.now() - last < 30_000) throw e;
    sessionStorage.setItem(RELOADED, String(Date.now()));
    window.location.reload();
    return new Promise<never>(() => {});
  });
}

export const Opening = () => <p className="panel-loading" role="status">Opening…</p>;
