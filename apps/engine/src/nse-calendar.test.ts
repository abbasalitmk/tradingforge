import { describe, it, expect } from 'vitest';
import { FixedClock } from '@tradeforger/core';
import { NseCalendar } from './nse-calendar.ts';

const at = (iso: string) => new FixedClock(new Date(iso));
const LIST = [
  { date: '2026-12-25', description: 'Christmas', holiday_type: 'TRADING_HOLIDAY', closed_exchanges: ['NSE', 'NFO', 'BSE'] },
  { date: '2026-12-28', description: 'Bank closing', holiday_type: 'SETTLEMENT_HOLIDAY', closed_exchanges: [] },
  { date: '2026-12-29', description: 'MCX only', holiday_type: 'TRADING_HOLIDAY', closed_exchanges: ['MCX'] },
];

describe('NSE calendar', () => {
  it('is closed on a listed holiday and at the weekend, by the IST date', async () => {
    const cal = new NseCalendar(at('2026-12-25T04:30:00Z'), async () => LIST);
    await cal.refresh();
    expect(cal.closedReason()).toBe('NSE is closed today (Christmas)');
    expect(cal.closedReason(new Date('2026-12-24T18:29:00Z'))).toBeNull();
    expect(cal.closedReason(new Date('2026-12-24T18:31:00Z'))).toMatch(/Christmas/);
    expect(cal.closedReason(new Date('2026-12-26T04:30:00Z'))).toMatch(/weekend/);
  });

  it('is open on a normal day, a settlement holiday and a holiday of another exchange', async () => {
    const cal = new NseCalendar(at('2026-12-24T04:30:00Z'), async () => LIST);
    await cal.refresh();
    for (const d of ['2026-12-24', '2026-12-28', '2026-12-29']) expect(cal.closedReason(new Date(`${d}T04:30:00Z`))).toBeNull();
  });

  it('treats weekdays as open while the list cannot be read, and does not ask again at once', async () => {
    let asked = 0;
    const cal = new NseCalendar(at('2026-12-25T04:30:00Z'), async () => { asked++; throw new Error('down'); });
    await cal.refresh();
    await cal.refresh();
    expect(asked).toBe(1);
    expect(cal.closedReason()).toBeNull();
  });
});
