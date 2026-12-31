import { describe, it, expect } from 'vitest';
import { trailWords } from '../../app/components/home/format.ts';
import { buildHome, type RawClaudeEntry, type RawState, type RawTrade } from './view.ts';

const at = (hhmm: string, day = '2026-12-24') => Date.parse(`${day}T${hhmm}:00+05:30`);
const NOW = at('13:00');

const engine = (over: Record<string, unknown> = {}) => ({
  mode: 'PAPER', autoTrading: true, manualHalt: false, powerStatus: 'ON' as const, pnl: { total: 0 },
  liveLedger: { openCount: 0, pnl: { total: 0 } }, paperLedger: { openCount: 0, pnl: { total: 0 } },
  breakers: { allowEntries: true, trips: [] as Array<{ id: string; detail: string }> }, positions: [], ...over,
});
const state = (equity = engine(), fno = engine()): RawState => ({
  watchlist: [1, 2, 3], auth: { hasTradingToken: true, loginUrl: 'https://login' }, engines: { equity, fno },
});
const entry = (over: Partial<RawClaudeEntry> = {}): RawClaudeEntry => ({
  at: at('11:45'), mode: 'PAPER', symbol: 'UPL', strategyId: 'SUPERTREND_MOMENTUM', side: 'SELL', entry: 480.6, stop: 485, target: 472.5,
  verdict: 'CONFIRM', why: 'Clean', confidence: 55, latencyMs: 9502,
  outcome: 'PLACED', detail: null, positionId: 'p1', order: { status: 'FILLED', reason: null }, ...over,
});
const position = (over: Record<string, unknown> = {}) => ({
  id: 'p1', symbol: 'UPL', side: 'SELL' as const, state: 'MANAGING', quantity: 847, filledQuantity: 847, entry: 480.6, avgEntry: 480.36,
  stopLoss: 485, target: 472.5, ltp: 478, pnlRupees: 1998.92, openedAt: at('11:45'), broker: 'PAPER' as const, ...over,
});
const trade = (over: Partial<RawTrade> = {}): RawTrade => ({
  positionId: 'p1', mode: 'PAPER', segment: 'EQ', symbol: 'UPL', side: 'SELL', strategyId: 'SUPERTREND_MOMENTUM', quantity: 847,
  entryTime: at('11:50'), entryPrice: 480.36, plannedEntry: 480.6, stopLoss: 485, target: 472.5, exitTime: at('12:30'), exitPrice: 485.24,
  exitReason: 'STOPLOSS', charges: 191.84, grossPnl: -4133.36, netPnl: -4325.2, ...over,
});

describe('home view', () => {
  it('tells an open trade from the check to the live price', () => {
    const v = buildHome(state(engine({ positions: [position()] })), { claudeLog: [entry()], strategies: [{ id: 'SUPERTREND_MOMENTUM', name: 'Supertrend' }] }, [], NOW);
    expect(v.stories).toHaveLength(1);
    expect(v.stories[0]).toMatchObject({
      symbol: 'UPL', strategy: 'Supertrend', review: { verdict: 'CONFIRM', seconds: 9.5 },
      order: { step: 'FILLED', quantity: 847, price: 480.36 }, trade: { open: true, price: 478 },
    });
    expect(v.positions).toMatchObject([{ id: 'p1', ledger: 'PAPER', waiting: false, pnl: 1998.92 }]);
  });

  it('gives an open trade its price now, its first stop, and the moving stop only once it moves', () => {
    const of = (over: Record<string, unknown>) => buildHome(state(engine({ positions: [position(over)] })), { claudeLog: [entry()] }, [], NOW);
    const still = of({ trailStartsAt: 476.2 });
    expect(still.positions).toMatchObject([{ ltp: 478, stop: 485, movingStop: null, trailStartsAt: 476.2 }]);
    expect(still.stories[0]!.trade).not.toHaveProperty('movingStop');
    const moved = of({ trailStartsAt: 476.2, trailingStop: 479 });
    expect(moved.positions).toMatchObject([{ stop: 485, movingStop: 479 }]);
    expect(moved.stories[0]!.trade).toMatchObject({ open: true, price: 478, movingStop: 479 });
  });

  it('says what the moving stop keeps, on either side, and only when it is past the entry', () => {
    const p = { side: 'SELL' as const, quantity: 42, entry: 1350.4, movingStop: 1342.2, trailStartsAt: 1337.9 };
    expect(trailWords(p)!.keeps).toBeCloseTo(344.4);
    expect(trailWords({ ...p, side: 'BUY', movingStop: 1360.4 })!.keeps).toBeCloseTo(420);
    expect(trailWords({ ...p, movingStop: 1355 })).toEqual({ text: 'Moving stop is on.', keeps: null });
    expect(trailWords({ ...p, movingStop: null })).toEqual({ text: 'Moving stop starts at ₹1,337.90.', keeps: null });
    expect(trailWords({ ...p, movingStop: null, trailStartsAt: null })).toBeNull();
  });

  it('tells a setup a rule refused in plain words, once, and never as a trade', () => {
    const log = [
      entry({ outcome: 'REVIEW', verdict: 'REJECT', detail: 'No better plan. The engine had refused it: stop 0.41% from entry — below 0.75% minimum viable floor (min 0.85%); R:R 1.30 < 1.7' }),
      entry({ at: at('12:00'), outcome: 'REVIEW', verdict: 'REJECT', symbol: 'OIL', detail: 'Review only, not traded. Blocked by: NIFTY has no clear direction — no longs' }),
    ];
    const v = buildHome(state(engine()), { claudeLog: log }, [], NOW);
    expect(v.stories).toEqual([]);
    expect(v.passed).toMatchObject([
      { symbol: 'UPL', rule: { why: 'Too little profit for the risk', retry: true }, stoppedAt: 'claude', trade: null },
      { symbol: 'OIL', rule: { why: 'NIFTY has no direction', retry: false }, stoppedAt: 'rules', trade: null },
    ]);
    expect(buildHome(state(engine()), { claudeLog: log }, [], NOW, at('11:50')).passed.map((s) => s.symbol)).toEqual(['OIL']);
  });

  it('shows the good setups on the board now, one per stock and side, with the rule that holds them', () => {
    const setup = { symbol: 'UPL', style: 'INTRADAY', side: 'SELL' as const, entry: 480, stopLoss: 485, target: 472, quality: 80, primaryStrategyId: 'S', eligible: false, blockers: ['R:R 1.2 < 1.7'] };
    const open = buildHome(state(engine()), { setups: [setup, { ...setup, quality: 90, eligible: true, blockers: [] }, { ...setup, symbol: 'LOW', quality: 40 }, { ...setup, symbol: 'OIL' }] }, [], at('11:00'));
    expect(open.candidates).toMatchObject([{ symbol: 'UPL', quality: 90, why: null }, { symbol: 'OIL', why: 'Too little profit for the risk' }]);
  });

  it('offers an exit only when the engine accepts one', () => {
    const can = (st: string) => buildHome(state(engine({ positions: [position({ state: st })] })), {}, [], NOW).positions[0]?.canExit;
    expect(can('MANAGING')).toBe(true);
    expect(can('ENTRY_ACKED')).toBe(true);
    expect(can('EXIT_TRIGGERED')).toBe(false);
    expect(can('ORPHANED')).toBe(false);
  });

  it('ends a closed trade with the profit after charges, also when a restart has dropped the position', () => {
    const v = buildHome(state(), { claudeLog: [entry()] }, [trade()], NOW);
    expect(v.stories).toHaveLength(1);
    expect(v.stories[0]!.trade).toEqual({ open: false, price: 485.24, pnl: -4325.2, reason: 'Stop loss hit' });
  });

  it('says in plain words who stopped a trade, and never calls it an order', () => {
    const of = (o: Partial<RawClaudeEntry>) => {
      const { positionId: _p, order: _o, ...base } = entry();
      return buildHome(state(), { claudeLog: [{ ...base, ...o }] }, [], NOW).stories[0]!.order;
    };
    expect(of({ outcome: 'AI_BLOCKED', verdict: 'CAUTION' })).toMatchObject({ step: 'BLOCKED', note: 'Claude was not sure, so no trade' });
    expect(of({ outcome: 'AI_BLOCKED', verdict: 'CONFIRM' }).note).toBe('The other AI models voted no');
    expect(of({ outcome: 'AI_BLOCKED', verdict: null }).note).toMatch(/did not answer/);
    expect(of({ outcome: 'REJECTED', detail: 'post-Claude R:R 1.69 < 1.7' }).note).toMatch(/too small for the risk/);
    expect(of({ outcome: null }).step).toBe('CHECKING');
  });

  it('links an older row without a position id to its trade, once, and claims no more than "sent" without one', () => {
    const { positionId: _p, order: _o, ...old } = entry();
    const v = buildHome(state(), { claudeLog: [old, { ...old, at: old.at - 60_000 }] }, [trade()], NOW);
    expect(v.stories.map((s) => s.order.step)).toEqual(['FILLED', 'SENT']);
    expect(v.stories[0]!.trade?.open).toBe(false);
  });

  it('leaves out opinions on setups a rule had stopped, and other days', () => {
    const v = buildHome(state(), { claudeLog: [entry({ outcome: 'REVIEW' }), entry({ at: at('11:45', '2026-12-23') })] }, [], NOW);
    expect(v.stories).toEqual([]);
    expect(v.claudeChecks).toBe(1);
  });

  it('keeps LIVE and PAPER apart, and tells F&O trades without a Claude check', () => {
    const live = position({ id: 'l1', broker: 'UPSTOX', symbol: 'INFY', state: 'ENTRY_ACKED', filledQuantity: 0, avgEntry: null, pnlRupees: 0 });
    const opt = position({ id: 'f1', symbol: 'SBIN', side: 'BUY', contract: { tradingSymbol: 'SBIN 1090 CE' } });
    const v = buildHome(state(engine({ mode: 'LIVE', positions: [live] }), engine({ positions: [opt] })), {}, [], NOW);
    expect(v.engines.equity.mode).toBe('LIVE');
    expect(v.positions.map((p) => [p.symbol, p.ledger, p.waiting])).toEqual([['INFY', 'LIVE', true], ['SBIN 1090 CE', 'PAPER', false]]);
    expect(v.stories.find((s) => s.engine === 'fno')).toMatchObject({ review: null, symbol: 'SBIN 1090 CE' });
    expect(v.stories.find((s) => s.symbol === 'INFY')!.order.step).toBe('WAITING');
  });

  it('takes today\'s charges off the right ledger only', () => {
    const eq = engine({ paperLedger: { openCount: 0, pnl: { total: -4133.36 } }, liveLedger: { openCount: 0, pnl: { total: 410.88 } } });
    const v = buildHome(state(eq), {}, [trade(), trade({ positionId: 'f', segment: 'FO', charges: 50 }), trade({ positionId: 'old', exitTime: at('12:30', '2026-12-23') })], NOW);
    expect(v.engines.equity.ledgers.PAPER).toEqual({ total: -4133.36, open: 0, afterCharges: -4325.2 });
    expect(v.engines.equity.ledgers.LIVE).toEqual({ total: 410.88, open: 0, afterCharges: null });
  });

  it('names the market state, and what stops new trades while it is open', () => {
    const trip = (id: string, detail = '') => state(engine({ breakers: { allowEntries: false, trips: [{ id, detail }] } }));
    expect(buildHome(trip('MARKET_CLOSED', 'NSE is closed today (Christmas)'), {}, [], NOW).market).toEqual({ open: false, label: 'NSE is closed today (Christmas)' });
    expect(buildHome(state(), {}, [], NOW)).toMatchObject({ market: { open: true }, blocked: null });
    expect(buildHome(state(), {}, [], at('08:00')).market.label).toBe('Market opens at 09:15');
    expect(buildHome(state(), {}, [], at('11:00', '2026-12-26')).market.open).toBe(false);
    expect(buildHome(trip('DAILY_LOSS'), {}, [], NOW).blocked).toBe('Daily loss limit reached');
    expect(buildHome(trip('OPEN_RISK'), {}, [], NOW).blocked).toBe('Open trades could reach the daily loss limit');
    expect(buildHome(trip('OUTSIDE_WINDOW'), {}, [], NOW).blocked).toBeNull();
    expect(buildHome(state(), {}, [], NOW).finder).toBeNull();
    expect(buildHome({ ...state(), stockFinderTrouble: 'The stock finder has not updated for 12 minutes' }, {}, [], NOW).finder).toMatch(/12 minutes/);
  });
});
