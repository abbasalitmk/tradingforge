import { describe, expect, it } from 'vitest';
import { buildSetups, codeWords, rulesOf, sawOf, volumeWords, type RawSetups } from './setups.ts';
import type { RawState } from './view.ts';

const NOW = Date.parse('2026-12-28T05:00:00Z'); // 10:30 IST
const setup = (over: object = {}) => ({
  symbol: 'CDSL', instrumentKey: 'K1', style: 'INTRADAY', side: 'SELL' as const, entry: 1350, stopLoss: 1363, target: 1325, rewardRisk: 1.92, quality: 90.4,
  primaryStrategyId: 'BB_SQUEEZE', eligible: true, blockers: [] as string[], marketSide: 'SELL' as const, stableSince: NOW - 60_000, ...over,
});
const answer = (over: object = {}) => ({
  at: NOW - 60_000, mode: 'LIVE' as const, symbol: 'CDSL', strategyId: 'BB_SQUEEZE', side: 'SELL' as const, entry: 1350, stop: 1363, target: 1325, rewardRisk: 1.92,
  verdict: 'CONFIRM' as const, why: 'Clean', confidence: 80, latencyMs: 4_210, codes: ['CLEAN_SETUP'], entryGrade: 'OK', stopGrade: 'OK', targetGrade: 'FAR',
  outcome: 'PLACED' as const, detail: null, order: { status: 'FILLED' as const, reason: null }, ...over,
});
const pos = (broker: string, state = 'MANAGING') => ({ id: broker, symbol: 'CDSL', side: 'SELL', state, quantity: 1, filledQuantity: 1, broker, entry: 1, avgEntry: 1, stopLoss: 1, target: 1, ltp: 1, pnlRupees: 0, openedAt: 1 });
const state = (positions: object[] = [], trips: object[] = []) => ({ engines: { equity: { positions, breakers: { trips } } } }) as unknown as RawState;
const build = (equity: object, st = state(), fno: RawSetups = {}) => buildSetups(equity as RawSetups, fno, st, NOW);

describe('buildSetups: the board now', () => {
  it('puts what can trade first and says what every other setup waits for', () => {
    const v = build({ setups: [
      setup({ symbol: 'A', instrumentKey: 'A', eligible: false, blockers: ['R:R 1.10 < 1.7', 'stop 0.30% from entry — below', 'stop 0.11× daily ATR from entry'] }),
      setup({ symbol: 'B', instrumentKey: 'B', needsClaudeConfirm: true, confirmFor: ['AGAINST_NIFTY'] }),
      setup({ symbol: 'C', instrumentKey: 'C' }),
    ] });
    expect(v.live.map((s) => [s.symbol, s.status])).toEqual([['C', 'READY'], ['B', 'ASKS_CLAUDE'], ['A', 'BLOCKED']]);
    expect(v.live[1]!.confirm).toEqual(['it goes against the NIFTY']);
    expect(v.live[2]!.rules).toEqual([
      { name: 'Too little profit for the risk', detail: 'R:R 1.10 < 1.7' },
      { name: 'The stop would be too close', detail: 'stop 0.30% from entry — below; stop 0.11× daily ATR from entry' },
    ]);
    expect(v).toMatchObject({ nifty: 'down', open: true });
  });

  it('marks a stock that is held, in which account, and links Claude\'s newest answer', () => {
    const v = build({ setups: [setup()], claudeLog: [answer(), answer({ at: NOW - 600_000, verdict: 'REJECT', why: 'x' })] }, state([pos('UPSTOX'), pos('PAPER'), pos('PAPER', 'CLOSED')]));
    expect(v.live[0]!.open).toEqual(['LIVE', 'PAPER']);
    expect(v.live[0]!.claude).toMatchObject({ verdict: 'CONFIRM', at: NOW - 60_000 });
  });

  it('keeps F&O setups apart from a stock of the same name, and says when the market is closed or NIFTY unknown', () => {
    const v = build({ setups: [setup({ marketSide: undefined })], claudeLog: [answer()] }, state([pos('PAPER')], [{ id: 'MARKET_CLOSED', detail: '' }]), { setups: [setup()] } as unknown as RawSetups);
    expect(v.live.find((s) => s.engine === 'fno')).toMatchObject({ open: [], claude: null });
    expect(v).toMatchObject({ open: false, nifty: null });
    expect(build({ setups: [setup({ marketSide: null })] }).nifty).toBe('flat');
    expect(build({}, {} as RawState)).toMatchObject({ live: [], decisions: [], claude: null, open: false });
  });
});

describe('buildSetups: Claude\'s decisions', () => {
  it('shows one answer for Paper and Real once, with both results, newest first and today only', () => {
    const v = build({ claude: { calls: 3, maxCallsPerDay: 600 }, claudeLog: [
      answer({ at: NOW - 30_000, mode: 'PAPER', reused: true, outcome: 'REJECTED', detail: 'post-Claude R:R 1.40 < 1.7' }), answer(),
      answer({ at: NOW - 10_000, symbol: 'SBIN', verdict: 'REJECT', outcome: 'AI_BLOCKED' }), answer({ at: NOW - 86_400_000 }),
    ] });
    expect(v.decisions.map((d) => d.symbol)).toEqual(['SBIN', 'CDSL']);
    expect(v.decisions[1]!.outcomes).toEqual([{ ledger: 'LIVE', text: 'Sold', tone: 'up' }, { ledger: 'PAPER', text: 'Not traded: Too little profit for the risk', tone: 'down' }]);
    expect(v.decisions[1]).toMatchObject({ kind: 'entry', seconds: 4.2, reasons: ['Clean setup'], grades: { target: 'FAR' } });
    expect(v.claude).toEqual({ asked: 3, limit: 600, yes: 1, unsure: 0, no: 1 });
  });

  it('says when the second check stopped a confirmed setup', () => {
    const v = build({ claudeLog: [answer({ outcome: 'AI_BLOCKED', second: { verdict: 'CAUTION', why: 'The break was handed back.' } })] });
    expect(v.decisions[0]!.why).toMatch(/Second check: CAUTION\. The break was handed back/);
    expect(v.decisions[0]!.outcomes[0]!.text).toBe('The second check stopped it');
  });

  it('keeps a second question to the same account as its own line', () => {
    expect(build({ claudeLog: [answer(), answer({ at: NOW - 30_000 })] }).decisions).toHaveLength(2);
  });

  it('shows the prices Claude changed, and for a refusal which rule had stopped it', () => {
    const plan = { kind: 'PULLBACK', waitMin: 20, problems: ['R:R 1.10 < 1.7'], was: { entry: 1350, stop: 1352, target: 1340, rewardRisk: 1.1 } };
    const v = build({ claudeLog: [
      answer({ plan, order: { status: 'WAITING', reason: null } }),
      answer({ at: NOW - 90_000, symbol: 'X', plan, verdict: 'REJECT', outcome: 'REVIEW', detail: 'No better plan. The engine had refused it: R:R 1.10 < 1.7' }),
      answer({ at: NOW - 95_000, symbol: 'Y', outcome: 'REVIEW', detail: 'Review only. Blocked by: NIFTY is falling — no longs' }),
    ] });
    expect(v.decisions[0]).toMatchObject({ kind: 'plan', waitMin: 20, was: { stop: 1352 }, problems: ['Too little profit for the risk'], outcomes: [{ ledger: 'LIVE', text: 'Order waits for the price' }] });
    expect(v.decisions[1]).toMatchObject({ kind: 'plan', was: null, waitMin: null, outcomes: [{ ledger: null, tone: 'flat' }] });
    expect(v.decisions[2]).toMatchObject({ kind: 'opinion', problems: ['It goes against NIFTY'] });
  });
});

describe('words', () => {
  it('reads what Claude was told, and nothing from a damaged input', () => {
    expect(sawOf('{"mkt":"FLAT","htf":"SELL","rs":-1.54,"q":82,"rk":0.92,"rec":[12,-0.09,0.8],"b":[[1,2]]}')).toEqual([
      { name: 'NIFTY', value: 'No direction' }, { name: '15-minute trend', value: 'Down' }, { name: 'Compared with the NIFTY today', value: '−1.5%' },
      { name: 'Quality score', value: '82' }, { name: 'Stop distance', value: '0.92%' }, { name: 'Strategy so far', value: '12 trades, −0.09R each' },
    ]);
    expect(sawOf('{"pt":{"d":"SELL","e":100,"x":99,"r":0.8,"ago":42}}')).toEqual([{ name: 'First trade today', value: 'Sold, +0.8R, closed 42 minutes before' }]);
    expect(sawOf('{"mkt":')).toEqual([]);
    expect(sawOf(undefined)).toEqual([]);
  });
  it('has plain words for the engine\'s texts and keeps an unknown one', () => {
    expect(codeWords('LATE_CHASE')).toBe('Entered too late');
    expect(rulesOf(["only 0.08× daily ATR of the day's range left (min 0.3)"])[0]!.name).toBe("The day's move is used up");
    expect(rulesOf(['something new'])).toEqual([{ name: 'something new', detail: '' }]);
  });
  it('says how busy a stock is, and nothing when it is not known', () => {
    expect(volumeWords(0.42)).toBe('Quiet today: 42% of its usual volume by now');
    expect(volumeWords(1.1)).toBe('About its usual volume today');
    expect(volumeWords(2.34)).toBe('Busy today: 2.3 times its usual volume');
    expect(volumeWords(null)).toBeNull();
    expect(build({ setups: [setup({ relVolume: 2 })] }).live[0]!.volume).toBe('Busy today: 2.0 times its usual volume');
  });
});
