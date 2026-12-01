import {
  HHMM,
  istDateKey,
  istMinutes,
  isUsDst,
  mcxSessionFor,
  type ExchangeSession,
} from '@tradeforger/core';
import type { UpstoxClient } from '@tradeforger/upstox';
import type { McxBucket } from './contracts.ts';

export type McxSessionPhase =
  | 'PRE_OPEN'
  | 'OPEN_BLOCK'
  | 'ASIAN'
  | 'TRANSITION'
  | 'US_OVERLAP'
  | 'PRE_CLOSE_SQUAREOFF'
  | 'CLOSED';

export interface MacroNewsEvent {
  readonly name: string;
  readonly startMs: number;
  readonly buckets: readonly McxBucket[] | 'ALL';
}

export interface McxSessionStatus {
  readonly phase: McxSessionPhase;
  readonly isWinterDst: boolean;
  readonly closeIst: string;
  readonly squareOffIst: string;
  readonly squareOffMin: number;
  readonly minutesToSquareOff: number;
  readonly isHolidayClosed: boolean;
  readonly activeBlackout: { readonly name: string; readonly endsAtMs: number } | null;
}

const fmtMin = (m: number): string =>
  `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')} IST`;

/**
 * Dynamic MCX Session Clock, DST Close Detector (`23:30` vs `23:55 IST`),
 * Holiday Checker, and US Macro / Weekly EIA News Blackout Calendar.
 */
export class McxMarketHours {
  private explicitCloseMinByDay = new Map<string, number>();
  private closedHolidayDays = new Set<string>();
  private customNewsEvents: MacroNewsEvent[] = [];

  setCustomNewsEvents(events: readonly MacroNewsEvent[]): void {
    this.customNewsEvents = [...events];
  }

  /** Refresh MCX close time (`23:30` vs `23:55`) and holidays from Upstox v2 market endpoints. */
  async syncFromUpstox(client: UpstoxClient, now: Date = new Date()): Promise<void> {
    const today = istDateKey(now);
    const [timings, holidays] = await Promise.all([
      client.marketTimings(today),
      client.marketHolidays(today),
    ]);

    if (timings.ok) {
      const mcx = timings.value.find((t) => t.exchange.toUpperCase() === 'MCX');
      if (mcx?.end_time) {
        this.explicitCloseMinByDay.set(today, istMinutes(new Date(mcx.end_time)));
      }
    }

    if (holidays.ok) {
      for (const h of holidays.value) {
        const closed = h.closed_exchanges?.map((e) => e.toUpperCase()) ?? [];
        const open = h.open_exchanges?.map((e) => e.exchange.toUpperCase()) ?? [];
        if (closed.includes('MCX') && !open.includes('MCX')) {
          this.closedHolidayDays.add(h.date);
        }
      }
    }
  }

  sessionFor(now: Date): ExchangeSession {
    const day = istDateKey(now);
    return mcxSessionFor(now, this.explicitCloseMinByDay.get(day) ?? null);
  }

  /**
   * Check whether a commodity bucket is inside a US Macro or weekly EIA blackout window
   * (default: 20 min before → 10 min after release).
   *
   * Built-in recurring schedules:
   *  - EIA Weekly Crude Oil Inventory: Wednesdays 20:00 IST (US DST) / 21:00 IST (US Winter) -> ENERGY
   *  - EIA Weekly Natural Gas Storage: Thursdays 20:00 IST (US DST) / 21:00 IST (US Winter) -> ENERGY
   * Plus any configured US CPI / NFP / FOMC events -> BULLION / ALL.
   */
  activeNewsBlackout(
    now: Date,
    bucket: McxBucket,
    preMin = 20,
    postMin = 10,
  ): { readonly name: string; readonly endsAtMs: number } | null {
    const t = now.getTime();
    const preMs = preMin * 60_000;
    const postMs = postMin * 60_000;

    // 1. Configured macro events (US CPI, NFP, FOMC, etc.)
    for (const ev of this.customNewsEvents) {
      const applies = ev.buckets === 'ALL' || ev.buckets.includes(bucket);
      if (!applies) continue;
      if (t >= ev.startMs - preMs && t <= ev.startMs + postMs) {
        return { name: ev.name, endsAtMs: ev.startMs + postMs };
      }
    }

    // 2. Built-in weekly EIA Crude (Wed) & EIA Natural Gas (Thu) windows for ENERGY
    if (bucket === 'ENERGY') {
      const istShifted = new Date(t + 330 * 60_000);
      const dow = istShifted.getUTCDay(); // 3 = Wed, 4 = Thu
      const dst = isUsDst(now);
      const releaseMin = dst ? HHMM(20, 0) : HHMM(21, 0);
      const nowMin = istMinutes(now);

      if (dow === 3 && nowMin >= releaseMin - preMin && nowMin <= releaseMin + postMin) {
        const endDiffMin = releaseMin + postMin - nowMin;
        return { name: 'EIA_CRUDE_INVENTORY', endsAtMs: t + endDiffMin * 60_000 };
      }
      if (dow === 4 && nowMin >= releaseMin - preMin && nowMin <= releaseMin + postMin) {
        const endDiffMin = releaseMin + postMin - nowMin;
        return { name: 'EIA_NATGAS_STORAGE', endsAtMs: t + endDiffMin * 60_000 };
      }
    }

    return null;
  }

  status(now: Date, enableBlackouts = true, preMin = 20, postMin = 10): McxSessionStatus {
    const day = istDateKey(now);
    const session = this.sessionFor(now);
    const isWinterDst = session.close >= HHMM(23, 45);
    const isHolidayClosed = this.closedHolidayDays.has(day);
    const m = istMinutes(now);

    let phase: McxSessionPhase = 'CLOSED';
    if (!isHolidayClosed) {
      if (m < session.open) phase = 'PRE_OPEN';
      else if (m < HHMM(9, 15)) phase = 'OPEN_BLOCK';
      else if (m <= HHMM(16, 45)) phase = 'ASIAN';
      else if (m < HHMM(17, 15)) phase = 'TRANSITION';
      else if (m <= HHMM(22, 45)) phase = 'US_OVERLAP';
      else if (m < session.squareOff) phase = 'TRANSITION';
      else if (m <= session.close) phase = 'PRE_CLOSE_SQUAREOFF';
      else phase = 'CLOSED';
    }

    const activeBlackout = enableBlackouts
      ? (this.activeNewsBlackout(now, 'ENERGY', preMin, postMin)
        ?? this.activeNewsBlackout(now, 'BULLION', preMin, postMin))
      : null;

    return {
      phase,
      isWinterDst,
      closeIst: fmtMin(session.close),
      squareOffIst: fmtMin(session.squareOff),
      squareOffMin: session.squareOff,
      minutesToSquareOff: Math.max(0, session.squareOff - m),
      isHolidayClosed,
      activeBlackout,
    };
  }
}
