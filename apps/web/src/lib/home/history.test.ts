import { describe, expect, it } from 'vitest';
import { eventWords, GROUPS, lineOf, outcomeOf, toCsv, type HistorySetup } from './history.ts';

const row = (over: Partial<HistorySetup> = {}): HistorySetup => ({
  key: 'k', day: '2026-12-28', engine: 'equity', ledger: 'PAPER', symbol: 'M&M', side: 'BUY', strategy_id: 'ORB_15', style: 'INTRADAY',
  first_seen: '2026-12-28T04:30:00Z', last_seen: '2026-12-28T04:31:00Z', seen_count: 3, entry: 100, stop: 99, target: 102, reward_risk: 2, quality: 70,
  context: {}, rules: [], blockers: [], status: 'BLOCKED', gate: 'RULES', reason: null, position_id: null, would_r: null, would_end: null,
  result_r: null, net_pnl: null, mfe_r: null, mae_r: null, exit_reason: null, ...over,
});

describe('history words', () => {
  it('puts every status in one group', () => {
    const all = GROUPS.flatMap((g) => [...g.statuses]);
    expect(new Set(all).size).toBe(all.length);
    expect(all).toHaveLength(9);
  });

  it('names the rules, and keeps a rule it has no words for', () => {
    const line = lineOf(row({ blockers: ['R:R 1.20 < 1.5', 'R:R 1.21 < 1.5', 'some new rule 7'] }));
    expect(line.endsWith('some new rule 7')).toBe(true);
    expect(lineOf(row({ blockers: ['VWAP_PULLBACK is switched off'] }))).toBe('This strategy is switched off');
    expect(line.split('. ')).toHaveLength(2);
  });

  it('shows real money for a trade and a guess for the rest', () => {
    expect(outcomeOf(row({ status: 'CLOSED', net_pnl: -1250.4, result_r: -1.1 }))).toEqual({ text: '−₹1,250', note: '−1.10R', tone: 'down' });
    expect(outcomeOf(row({ engine: 'us', status: 'CLOSED', net_pnl: 3.5, result_r: 0.4 })).text).toBe('+$3.50');
    expect(outcomeOf(row({ would_r: 2 }))).toEqual({ text: '+2.00R', note: 'if traded', tone: 'up' });
    expect(outcomeOf(row()).text).toBe('');
  });

  it('does not say the same thing twice', () => {
    expect(eventWords({ at: '', kind: 'PASSED', text: 'Passed every rule', data: null })).toEqual({ title: 'Passed every rule', line: '' });
  });
});

describe('toCsv', () => {
  it('quotes what needs it and disarms formulas', () => {
    const csv = toCsv([row({ reason: '=HYPERLINK("x"), then "no"', blockers: ['a', 'b'] })]).split('\r\n');
    expect(csv).toHaveLength(3);
    expect(csv[1]).toContain(`"'=HYPERLINK(""x""), then ""no"""`);
    expect(csv[1]).toContain('"[""a"",""b""]"');
  });
});
