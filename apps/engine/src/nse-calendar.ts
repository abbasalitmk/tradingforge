import { istDateKey, type Clock } from '@tradeforger/core';
import type { schemas } from '@tradeforger/upstox';

/** Upstox's list, or null when it could not be read. */
export type HolidayFetcher = () => Promise<readonly schemas.MarketHoliday[] | null>;

const RETRY_MS = 10 * 60_000;

/**
 * Days NSE does not trade: weekends, and the holidays Upstox lists. On such a day the
 * quote poller still returns the last price and stamps it "now", so neither the feed
 * check nor the bars show that the market is closed. An unread list means weekends only.
 */
export class NseCalendar {
  private holidays = new Map<string, string>();
  private loadedDay = '';
  private triedAt = -Infinity;
  private readonly clock: Clock;
  private readonly fetchHolidays: HolidayFetcher;

  constructor(clock: Clock, fetchHolidays: HolidayFetcher) {
    this.clock = clock;
    this.fetchHolidays = fetchHolidays;
  }

  /** Why NSE is closed for the whole day, or null on a trading day. */
  closedReason(now: Date = this.clock.now()): string | null {
    const day = istDateKey(now);
    const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
    if (dow === 0 || dow === 6) return 'NSE is closed at the weekend';
    const holiday = this.holidays.get(day);
    return holiday === undefined ? null : `NSE is closed today (${holiday})`;
  }

  /** Read the list once a day; a failed read keeps the old list and is retried after 10 minutes. Never throws. */
  async refresh(): Promise<void> {
    const day = istDateKey(this.clock.now());
    if (this.loadedDay === day || this.clock.ms() - this.triedAt < RETRY_MS) return;
    this.triedAt = this.clock.ms();
    const list = await this.fetchHolidays().catch(() => null);
    if (!list || list.length === 0) return;
    const next = new Map<string, string>();
    for (const h of list) {
      if (h.holiday_type === 'TRADING_HOLIDAY' && h.closed_exchanges.includes('NSE')) next.set(h.date, h.description);
    }
    this.holidays = next;
    this.loadedDay = day;
  }
}
