/** One closed trade from the trade log (`GET /memory/trades`). */
export interface ClosedTrade {
  positionId: string; strategyId: string | null; mode: string; segment: 'EQ' | 'FO'; style: string; symbol: string; side: 'BUY' | 'SELL'; quantity: number;
  entryTime: number | null; entryPrice: number | null; plannedEntry: number; stopLoss: number; target: number;
  exitTime: number | null; exitPrice: number | null; exitReason: string | null; charges: number; grossPnl: number; netPnl: number;
  rMultiple: number | null; quality: number | null;
}
export type LedgerPick = 'PAPER' | 'LIVE' | 'ALL';
export type EnginePick = 'ALL' | 'equity' | 'fno';

export interface TradeDay { day: string; trades: ClosedTrade[]; net: number; won: number }

export const istDay = (ms: number): string => new Date(ms + 330 * 60_000).toISOString().slice(0, 10);

/**
 * Closed trades by day, newest first. `full` is how many trades were asked for:
 * when all of them came, the oldest day may be cut off and is left out, so no
 * day shows a wrong total.
 */
export function tradeDays(all: readonly ClosedTrade[], ledger: LedgerPick, engine: EnginePick, full: number): TradeDay[] {
  const closed = all.filter((t) => t.exitTime !== null);
  const cut = all.length >= full && closed.length > 0 ? istDay(Math.min(...closed.map((t) => t.exitTime!))) : null;
  const days = new Map<string, ClosedTrade[]>();
  for (const t of closed) {
    if (ledger !== 'ALL' && (t.mode === 'LIVE') !== (ledger === 'LIVE')) continue;
    if (engine !== 'ALL' && (t.segment === 'FO') !== (engine === 'fno')) continue;
    const day = istDay(t.exitTime!);
    if (day === cut) continue;
    days.set(day, [...(days.get(day) ?? []), t]);
  }
  return [...days].sort(([a], [b]) => b.localeCompare(a)).map(([day, trades]) => ({
    day,
    trades: trades.sort((a, b) => b.exitTime! - a.exitTime!),
    net: trades.reduce((n, t) => n + t.netPnl, 0),
    won: trades.filter((t) => t.netPnl > 0).length,
  }));
}

export function dayName(day: string, today: string): string {
  if (day === today) return 'Today';
  if (day === istDay(Date.parse(`${today}T12:00:00+05:30`) - 86_400_000)) return 'Yesterday';
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
}

export const heldFor = (from: number | null | undefined, to: number): string => {
  if (!from) return '';
  const m = Math.max(0, Math.round((to - from) / 60_000));
  return m < 60 ? `${m} min` : m < 1_440 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 1_440)} days`;
};
