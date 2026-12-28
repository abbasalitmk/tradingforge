const DAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' });
const TIME = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** The line under the name, India time: "Build 208 · 28 Dec, 22:15". Null when the page does not run from a deploy. */
export function buildLabel(b: { number?: unknown; at?: unknown } | null): string | null {
  const n = Number(b?.number);
  if (!Number.isInteger(n) || n <= 0) return null;
  const at = typeof b?.at === 'string' ? new Date(b.at) : null;
  return at && !Number.isNaN(at.getTime()) ? `Build ${n} · ${DAY.format(at)}, ${TIME.format(at)}` : `Build ${n}`;
}
