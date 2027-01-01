import { describe, expect, it, vi } from 'vitest';
import type { Candle, Clock } from '@tradeforger/core';
import { HistoryLog, historyKey, ruleName, type HistoryEvent, type HistoryRow, type HistoryStore, type SetupSeen, type TradeSeen } from './history.ts';
import { historyFilter } from './history-store.ts';
import { FINDER_FROM, FINDER_LATE_MS, PREOPEN_PICKS, SCAN_MISSES, addTurnoverDay, finderEveryMs, finderTrouble, nextPicks, usualTurnover } from './scan.ts';

const DAY = '2026-12-28';
const at = (hhmm: string): number => new Date(`${DAY}T${hhmm}:00+05:30`).getTime();

class FakeStore implements HistoryStore {
  rows = new Map<string, HistoryRow>();
  events: HistoryEvent[] = [];
  down = false;
  saves = 0;
  async save(rows: readonly HistoryRow[], events: readonly HistoryEvent[]): Promise<void> {
    if (this.down) throw new Error('database down');
    this.saves++;
    for (const r of rows) this.rows.set(r.key, structuredClone(r) as HistoryRow);
    this.events.push(...events);
  }
  async load(): Promise<HistoryRow[]> { return [...this.rows.values()].map((r) => structuredClone(r)); }
  async lists() {
    const on = new Set<string>();
    for (const e of this.events) if (e.kind === 'STOCK_ADDED') on.add(e.symbol); else if (e.kind === 'STOCK_REMOVED') on.delete(e.symbol);
    return [...on].map((symbol) => ({ engine: 'equity' as const, day: DAY, symbol }));
  }
  async syncResults(): Promise<number> { return 0; }
}

function make(store = new FakeStore(), start = at('10:00')) {
  const time = { ms: start };
  const clock: Clock = { now: () => new Date(time.ms), ms: () => time.ms };
  const warn = vi.fn();
  return { time, store, warn, log: new HistoryLog({ clock, store, dayOf: () => DAY, warn }) };
}

const setup = (over: Partial<SetupSeen> = {}): SetupSeen => ({
  engine: 'equity', ledger: 'PAPER', symbol: 'TATASTEEL', side: 'BUY', strategyId: 'ORB_15', style: 'INTRADAY', instrumentKey: 'NSE_EQ|INE1',
  entry: 100, stop: 99, target: 102, rewardRisk: 2, quality: 70, blockers: [], context: () => ({ marketSide: 'BUY' }), ...over,
});
const trade = (state: string, over: Partial<TradeSeen> = {}): TradeSeen => ({
  engine: 'equity', ledger: 'PAPER', symbol: 'TATASTEEL', side: 'BUY', strategyId: 'ORB_15', style: 'INTRADAY', instrumentKey: 'NSE_EQ|INE1',
  positionId: 'p1', signalId: 'sig1', state, entry: 100, stop: 99, target: 102, quantity: 10, filled: 0, ...over,
});
const KEY = historyKey(DAY, setup());
const bar = (hhmm: string, low: number, high: number): Candle => ({ ts: at(hhmm), open: low, high, low, close: high, volume: 1 }) as Candle;
const kinds = (s: FakeStore): string[] => s.events.map((e) => e.kind);

describe('ruleName', () => {
  it('gives one name to a rule whatever its numbers, stock or strategy', () => {
    const ref = { symbol: 'TATASTEEL', strategyId: 'EMA_CROSS_9_21' };
    expect(ruleName('R:R 1.32 < 1.5', ref)).toBe('R:R # < #');
    expect(ruleName('EMA_CROSS_9_21 not enabled', ref)).toBe('strategy not enabled');
    expect(ruleName('re-entry cooldown: TATASTEEL closed recently, 42s left', ref)).toBe('re-entry cooldown: stock closed recently, #s left');
  });
});

describe('setups', () => {
  it('writes a setup that only flickered, without judging it', async () => {
    const { log, store } = make();
    log.setups([setup({ blockers: ['stable 2s < 20s', 'R:R 1.2 < 1.5'] })]);
    await log.flush();
    expect(store.rows.get(KEY)).toMatchObject({ status: 'BRIEF', anchor_at: null, seen_count: 1 });
    expect(kinds(store)).toEqual(['FOUND']);
  });

  it('keeps the rules that blocked it, once per change and not per tick', async () => {
    const { log, store, time } = make();
    for (const rr of ['1.20', '1.21', '1.22']) {
      log.setups([setup({ blockers: [`R:R ${rr} < 1.5`] })]);
      time.ms += 2_000;
    }
    await log.flush();
    expect(kinds(store)).toEqual(['FOUND', 'BLOCKED']);
    expect(store.rows.get(KEY)).toMatchObject({ status: 'BLOCKED', gate: 'RULES', rules: ['R:R # < #'], seen_count: 3 });
  });

  it('takes the levels again when it first passes every rule', async () => {
    const { log, store, time } = make();
    log.setups([setup({ entry: 100, blockers: ['R:R 1.2 < 1.5'] })]);
    time.ms += 60_000;
    log.setups([setup({ entry: 101 })]);
    log.held(setup(), 'Already holding this stock');
    log.held(setup(), 'Already holding this stock');
    await log.flush();
    expect(store.rows.get(KEY)).toMatchObject({ status: 'PASSED', entry: 101, anchor_at: time.ms, rules: [], gate: 'HELD', reason: 'Already holding this stock' });
    expect(kinds(store)).toEqual(['FOUND', 'BLOCKED', 'PASSED', 'HELD']);
  });

  it('does not write a price on the edge again and again', async () => {
    const { log, store, time } = make();
    for (let i = 0; i < 20; i++) {
      log.setups([setup({ blockers: i % 2 ? [] : ['R:R 1.2 < 1.5'] })]);
      time.ms += 2_000;
    }
    await log.flush();
    expect(kinds(store)).toEqual(['FOUND', 'BLOCKED', 'PASSED']);
  });

  it('stops writing rule changes of one setup after a while, but never hides that it passed', async () => {
    const { log, store, time } = make();
    for (let i = 0; i < 40; i++) {
      log.setups([setup({ blockers: [`rule ${'x'.repeat(i + 1)}`] })]);
      time.ms += 2_000;
    }
    log.setups([setup()]);
    await log.flush();
    expect(kinds(store).filter((k) => k === 'BLOCKED')).toHaveLength(20);
    expect(kinds(store).at(-1)).toBe('PASSED');
  });

  it('keeps PAPER and LIVE apart', async () => {
    const { log, store } = make();
    log.setups([setup(), setup({ ledger: 'LIVE' })]);
    await log.flush();
    expect(store.rows.size).toBe(2);
  });
});

describe('trades', () => {
  it('follows one setup from the AI votes to the closed trade', async () => {
    const { log, store } = make();
    log.setups([setup()]);
    log.step(setup(), 'AI', 'CONFIRM A 4/5');
    log.step(setup(), 'CLAUDE', 'CONFIRM: clean breakout');
    log.expect('sig1', setup());
    for (const s of ['ENTRY_SENT', 'ENTRY_FILLED', 'MANAGING']) log.trade(trade(s));
    log.step(setup(), 'PLACED', 'CONFIRM');
    await log.flush();
    expect(store.rows.get(KEY)).toMatchObject({ status: 'OPEN', position_id: 'p1' });
    log.trade(trade('CLOSED'));
    log.result(trade('CLOSED'), 'GOOD: reached the target', {});
    log.setups([setup({ blockers: ['re-entry cooldown: TATASTEEL closed recently, 42s left'] })]);
    await log.flush();
    expect(store.rows.size).toBe(1);
    expect(store.rows.get(KEY)).toMatchObject({ status: 'CLOSED', position_id: 'p1' });
    expect(kinds(store).slice(0, 8)).toEqual(['FOUND', 'PASSED', 'AI', 'CLAUDE', 'ORDER', 'FILLED', 'ORDER', 'PLACED']);
  });

  it('gives a second trade of the same setup, and a manual trade, their own rows', async () => {
    const { log, store } = make();
    log.setups([setup()]);
    log.expect('sig1', setup());
    log.trade(trade('ENTRY_SENT'));
    log.trade(trade('CANCELLED'));
    log.expect('sig2', setup());
    log.trade(trade('ENTRY_SENT', { positionId: 'p2', signalId: 'sig2' }));
    log.trade(trade('ENTRY_FILLED', { positionId: 'p3', signalId: 'by-hand', strategyId: 'manual' }));
    await log.flush();
    expect(store.rows.get(KEY)).toMatchObject({ status: 'UNFILLED', position_id: 'p1' });
    expect(store.rows.get(`${KEY}|p2`)).toMatchObject({ status: 'ORDERED', position_id: 'p2' });
    expect(store.rows.get('trade:p3')).toMatchObject({ status: 'OPEN', strategy_id: 'manual' });
  });

  it('finds the trade again after a restart', async () => {
    const { log, store } = make();
    log.setups([setup()]);
    log.stocks('equity', [{ symbol: 'TATASTEEL' }]);
    log.expect('sig1', setup());
    log.trade(trade('ENTRY_FILLED'));
    await log.stop();
    const next = make(store, at('10:05'));
    await next.log.restore();
    next.log.stocks('equity', [{ symbol: 'TATASTEEL' }]);
    next.log.trade(trade('CLOSED'));
    await next.log.flush();
    expect(store.rows.size).toBe(1);
    expect(store.rows.get(KEY)).toMatchObject({ status: 'CLOSED', first_seen: at('10:00') });
    expect(kinds(store).filter((k) => k === 'STOCK_ADDED')).toHaveLength(1);
  });
});

describe('stocks', () => {
  it('writes who came and who left', async () => {
    const { log, store } = make();
    log.stocks('equity', [{ symbol: 'A' }, { symbol: 'B' }]);
    log.stocks('equity', [{ symbol: 'A' }, { symbol: 'B' }]);
    log.stocks('equity', [{ symbol: 'B' }, { symbol: 'C' }]);
    await log.flush();
    expect(store.events.map((e) => `${e.kind} ${e.symbol}`)).toEqual(['STOCK_ADDED A', 'STOCK_ADDED B', 'STOCK_ADDED C', 'STOCK_REMOVED A']);
  });

  it('writes why a big mover was left out, once per reason, and never as a stock on the list', async () => {
    const { log, store } = make();
    log.leftOut('equity', [{ symbol: 'LINCOLN', reason: 'spread 0.21% > 0.1%', data: { changePct: 6.2 } }]);
    log.leftOut('equity', [{ symbol: 'LINCOLN', reason: 'spread 0.34% > 0.1%' }]);
    log.leftOut('equity', [{ symbol: 'LINCOLN', reason: 'only ₹4.0 Cr traded so far (needs ₹9.0 Cr by now)' }]);
    log.scanFailed('equity', 'quotes: timeout');
    await log.flush();
    expect(store.events.map((e) => `${e.kind} ${e.symbol} ${e.text}`)).toEqual([
      'STOCK_LEFT_OUT LINCOLN spread 0.21% > 0.1%', 'STOCK_LEFT_OUT LINCOLN only ₹4.0 Cr traded so far (needs ₹9.0 Cr by now)', 'SCAN_FAILED * quotes: timeout']);
    expect(await store.lists()).toEqual([]);
  });
});

describe('grading', () => {
  it('says what a blocked setup would have made, and never grades a traded one', async () => {
    const { log, store, time } = make();
    log.setups([setup({ blockers: ['R:R 1.2 < 1.5'] }), setup({ symbol: 'UPL', instrumentKey: 'NSE_EQ|INE2' })]);
    log.expect('sig1', setup({ symbol: 'UPL' }));
    log.trade(trade('ENTRY_FILLED', { symbol: 'UPL' }));
    time.ms = at('11:00');
    expect(log.grade('equity', () => [bar('10:05', 99.5, 101), bar('10:10', 100, 102.5)], at('15:05'))).toEqual([]);
    await log.flush();
    expect(store.rows.get(KEY)).toMatchObject({ would_r: 2, would_end: 'TARGET', status: 'BLOCKED' });
    expect([...store.rows.values()].find((r) => r.symbol === 'UPL')?.would_r).toBeNull();
  });

  it('asks for the rest of the day when the bars stop early, instead of closing at an old price', () => {
    const { log, time } = make();
    log.setups([setup({ blockers: ['R:R 1.2 < 1.5'] })]);
    time.ms = at('15:40');
    expect(log.grade('equity', () => [bar('10:05', 99.5, 101)], at('15:05'))).toEqual(['NSE_EQ|INE1']);
    expect(log.grade('equity', () => [bar('10:05', 99.5, 101), bar('15:00', 100, 101)], at('15:05'))).toEqual([]);
  });
});

describe('when the database fails', () => {
  it('never throws, keeps everything and saves it later', async () => {
    const { log, store, warn } = make();
    store.down = true;
    log.setups([setup()]);
    await log.flush();
    await log.flush();
    expect(warn).toHaveBeenCalledTimes(1);
    store.down = false;
    await log.flush();
    expect(store.rows.size).toBe(1);
    expect(kinds(store)).toEqual(['FOUND', 'PASSED']);
  });

  it('swallows a broken step', () => {
    const { log, warn } = make();
    expect(() => log.setups([setup({ context: () => { throw new Error('bad'); } })])).not.toThrow();
    expect(warn).toHaveBeenCalled();
  });

  it('saves a row where nothing but the time moved only once a minute', async () => {
    const { log, store, time } = make();
    log.setups([setup()]);
    await log.flush();
    for (let i = 0; i < 10; i++) {
      time.ms += 5_000;
      log.setups([setup()]);
      await log.flush();
    }
    expect(store.saves).toBe(1);
    time.ms += 15_000;
    await log.flush();
    expect(store.rows.get(KEY)?.seen_count).toBe(11);
  });
});

describe('finderTrouble', () => {
  const open = at('09:15');
  const f = (over: Partial<Parameters<typeof finderTrouble>[0]>) => finderTrouble({ on: true, now: at('10:00'), refreshedAt: at('09:58'), windowOpenedAt: open, startedAt: at('08:00'), error: null, ...over });
  it('is quiet while lists arrive, before the first is due, and outside its hours', () => {
    expect(f({})).toBeNull();
    expect(f({ now: at('09:20'), refreshedAt: at('14:58') - 86_400_000 })).toBeNull();
    expect(f({ refreshedAt: null, startedAt: at('10:00') - FINDER_LATE_MS + 1 })).toBeNull();
    expect(f({ on: false, refreshedAt: null })).toBeNull();
  });
  it('says how long it has been, and why', () => {
    expect(f({ refreshedAt: null })).toBe('The stock finder has not updated for 45 minutes');
    expect(f({ refreshedAt: at('09:48'), error: 'quotes: timeout' })).toBe('The stock finder has not updated for 12 minutes (quotes: timeout)');
  });
});

describe('nextPicks', () => {
  const q = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ instrumentKey: `S${from + i}` }));
  const keys = (l: readonly { instrumentKey: string }[]) => l.map((x) => x.instrumentKey);
  it('starts at 09:00 and before the open only adds stocks, up to its own limit', () => {
    expect(FINDER_FROM).toBe(540);
    expect(nextPicks(q(300), new Set(), 350, 540).picks).toHaveLength(PREOPEN_PICKS);
    const later = nextPicks(q(300, 50), new Set(keys(q(60))), 350, 551);
    expect(later.drop).toEqual([]);
    expect(later.picks).toHaveLength(10 + PREOPEN_PICKS - 60);
    expect(nextPicks([], new Set(['A']), 350, 554)).toEqual({ picks: [], drop: [] });
    expect(nextPicks(q(300), new Set(keys(q(PREOPEN_PICKS, 400))), 350, 551).picks).toEqual([]);
  });
  it('1 Jan 2027: the look at 09:15:17 keeps all 93 stocks of the pre-open, though only 5 rank', () => {
    const followed = new Set(keys(q(93)));
    const r = nextPicks(q(5), followed, 350, 555);
    expect(r.drop).toEqual([]);
    expect(keys(r.picks)).toEqual(['S0', 'S1', 'S2', 'S3', 'S4']);
    // New ones still come in beside them, up to the size of the list.
    expect(nextPicks(q(300, 200), followed, 120, 555).picks).toHaveLength(27);
  });
  it('from 09:30 a stock leaves only after three looks in a row without a place', () => {
    const misses = new Map<string, number>();
    const look = (ranked: number) => nextPicks(q(ranked), new Set(['S1', 'S9']), 3, 600, misses);
    for (let i = 1; i < SCAN_MISSES; i++) expect(look(6).drop).toEqual([]);
    expect(keys(look(10).picks)).toEqual(['S1', 'S9', 'S0']);
    for (let i = 1; i < SCAN_MISSES; i++) expect(look(6).drop).toEqual([]);
    expect(look(6).drop).toEqual(['S9']);
    expect(misses.size).toBe(0);
  });
  it('never holds more than the list may have', () => {
    const r = nextPicks(q(3), new Set(keys(q(10))), 5, 560);
    expect(keys(r.picks)).toEqual(['S0', 'S1', 'S2']);
    expect(r.drop).toHaveLength(5);
  });
});

describe('usual turnover', () => {
  const quote = (k: string, cr: number) => ({ instrumentKey: k, symbol: k, name: k, ltp: 100, open: 100, high: 100, low: 100, prevClose: 100, volume: cr * 1e5 });
  it('averages the last days before today; a day without the stock counts as none', () => {
    let days = {};
    for (let d = 1; d <= 7; d++) days = addTurnoverDay(days, `2027-01-0${d}`, [quote('A', d * 10), quote('B', d === 7 ? 50 : 0), quote('C', 2)]);
    expect(Object.keys(days)).toEqual(['2027-01-03', '2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07']);
    expect(Object.fromEntries(usualTurnover(days, '2027-01-08'))).toEqual({ A: 50, B: 10 });
    expect(usualTurnover(days, '2027-01-07').get('A')).toBe(45);
    expect(usualTurnover({}, '2027-01-07').size).toBe(0);
  });
});

describe('finderEveryMs', () => {
  it('looks at the market every minute from 09:15 to 09:30, then every five', () => {
    expect([554, 555, 565, 570, 571, 700].map(finderEveryMs)).toEqual([300_000, 60_000, 60_000, 60_000, 300_000, 300_000]);
  });
});

describe('historyFilter', () => {
  const f = (q: string) => historyFilter(new URLSearchParams(q), DAY);
  it('defaults to today and drops what it does not know', () => {
    expect(f('engine=x&ledger=LIVE&status=nope&limit=-3')).toMatchObject({ from: DAY, to: DAY, engine: null, ledger: 'LIVE', status: null, limit: 100, offset: 0 });
    expect(f('from=2026-12-20&to=2026-12-24&limit=99999&symbol= upl ')).toMatchObject({ from: '2026-12-20', to: '2026-12-24', limit: 1000, symbol: 'UPL' });
    expect(f("from=2026-13-45'")).toMatchObject({ from: DAY, to: DAY });
  });
});
