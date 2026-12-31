import { describe, it, expect } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { FixedClock } from '@tradeforger/core';
import {
  ClaudeVerifier, claudeAppliesTo, claudeEntryPayload, claudeSetupKey, decisionOf,
  CLAUDE_MODEL, CLAUDE_DOUBLE_CHECK_PROMPT, contradictedCodes, withoutContradicted, CLAUDE_REUSE_MS, CLAUDE_SECOND_ENTRY_PROMPT, CLAUDE_STRONG_ENTRY_PROMPT, CLAUDE_EVIDENCE_PROMPT, CLAUDE_SYSTEM_PROMPT, CLAUDE_PLAN_PROMPT, CLAUDE_PLAN_REUSE_MS, claudePlanPayload, type ClaudeEntryInput, type ClaudePlanInput, type ClaudeMessagesClient,
} from './claude.ts';

const bar = (c: number) => ({ open: c - 1, high: c + 1, low: c - 2, close: c, volume: 12_345 });
const input: ClaudeEntryInput = {
  symbol: 'RELIANCE', side: 'BUY', strategyId: 'ORB_SUPERTREND', minutesIst: 10 * 60 + 5,
  entry: 1000.123, stop: 990, target: 1020, rewardRisk: 2, quality: 82, agreeing: 2, conflicting: 0,
  atr5m: 4.2, dailyAtr: 22, vwapStretchAtr: 0.8, dayRangePos: 0.7,
  marketSide: 'BUY', dailyTrend: null, tags: [], consensus: 'CONFIRM A 4/5',
  bars: Array.from({ length: 20 }, (_, i) => bar(990 + i)),
};

const reply = (json: object, extra: Partial<Anthropic.Message> = {}): Anthropic.Message => ({
  id: 'msg_1', type: 'message', role: 'assistant', model: CLAUDE_MODEL, stop_reason: 'end_turn', stop_sequence: null,
  content: [{ type: 'text', text: JSON.stringify(json), citations: null }],
  usage: { input_tokens: 400, output_tokens: 40, cache_read_input_tokens: 800, cache_creation_input_tokens: 0 },
  ...extra,
} as unknown as Anthropic.Message);

const OK = { v: 'CONFIRM', e: 'OK', sl: 'OK', tg: 'OK', c: ['CLEAN_SETUP'], conf: 80, why: 'Clean ORB break with room to target' };

function fakeClient(answer: () => Anthropic.Message | Promise<Anthropic.Message>) {
  const sent: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const client: ClaudeMessagesClient = {
    messages: { create: async (body) => { sent.push(body); return answer(); } },
  };
  return { client, sent };
}

const cfg = { apiKey: 'test', timeoutMs: 5000, effort: 'low' as const, thinking: 'adaptive' as const, maxCallsPerDay: 3 };
const clockAt = () => new FixedClock(new Date('2026-12-18T05:00:00Z'));

describe('claudeAppliesTo', () => {
  it('runs only on the order paths the mode names', () => {
    expect(claudeAppliesTo('OFF', 'PAPER')).toBe(false);
    expect(claudeAppliesTo('OFF', 'LIVE')).toBe(false);
    expect(claudeAppliesTo('PAPER', 'PAPER')).toBe(true);
    expect(claudeAppliesTo('PAPER', 'LIVE')).toBe(false);
    expect(claudeAppliesTo('LIVE', 'LIVE')).toBe(true);
    expect(claudeAppliesTo('BOTH', 'PAPER')).toBe(true);
    expect(claudeAppliesTo('BOTH', 'LIVE')).toBe(true);
  });
});

describe('claudeEntryPayload keeps each call small', () => {
  it('sends the last 12 bars, rounded, and drops unknown context', () => {
    const p = JSON.parse(claudeEntryPayload(input));
    expect(p.b).toHaveLength(12);
    expect(p.b[11]).toEqual([1008, 1010, 1007, 1009, 12.3]);
    expect(p.e).toBe(1000.12);
    expect(p.rk).toBe(1.01);
    expect(p.t).toBe('10:05');
    expect('dt' in p).toBe(false);
    expect('tags' in p).toBe(false);
    // ~1 token per 3-4 chars: well under 1K tokens a call.
    expect(claudeEntryPayload(input).length).toBeLessThan(1200);
  });

  it('keeps the system prompt above the 512-token cache minimum and free of per-call data', () => {
    expect(CLAUDE_SYSTEM_PROMPT.length).toBeGreaterThan(2400);
    expect(CLAUDE_SYSTEM_PROMPT).not.toMatch(/RELIANCE|\d{4}-\d{2}-\d{2}/);
  });

  it('does not let Claude call a with-NIFTY entry at the day extreme a chase on its own', () => {
    // 129 LIVE-like trades: fills at the day's extreme with the NIFTY +0.11R vs -0.15R (21 Dec 2026 study).
    expect(CLAUDE_SYSTEM_PROMPT).toMatch(/never mark LATE or EXHAUSTED_MOVE for the extreme alone/);
    expect(CLAUDE_SYSTEM_PROMPT).toMatch(/with the NIFTY behind it is strength, not a chase/);
  });

  it('does not mark normal trend targets, swing stops or rr alone as problems', () => {
    // 21 Dec 2026: 1 CONFIRM in 23 calls; on with-NIFTY calls FAR targets / TIGHT stops were winners.
    expect(CLAUDE_SYSTEM_PROMPT).toMatch(/target beyond today's high \(BUY\) \/ low \(SELL\) is normal and OK/);
    expect(CLAUDE_SYSTEM_PROMPT).toMatch(/never mark NEAR or POOR_RR for rr alone/);
    expect(CLAUDE_SYSTEM_PROMPT).toMatch(/TIGHT only by the numbers/);
  });
});

describe('contradictedCodes', () => {
  it('flags an "against" code the input itself contradicts', () => {
    const sell = { side: 'SELL' as const, marketSide: 'SELL' as const, htfSide: 'BUY' as const, dailyTrend: null };
    expect(contradictedCodes(sell, ['CHOPPY', 'AGAINST_MARKET', 'AGAINST_HTF'])).toEqual(['AGAINST_MARKET']);
    // Missing context is not a contradiction: Claude may have read it from the bars.
    expect(contradictedCodes({ ...sell, marketSide: null }, ['AGAINST_MARKET'])).toEqual([]);
    expect(contradictedCodes({ ...sell, dailyTrend: 'SELL' as const }, ['AGAINST_DAILY_TREND'])).toEqual(['AGAINST_DAILY_TREND']);
  });
});

describe('a flat NIFTY', () => {
  it('is sent as FLAT, and unknown is left out', () => {
    const base = { symbol: 'X', side: 'BUY', strategyId: 'S', minutesIst: 600, entry: 100, stop: 99, target: 102, rewardRisk: 2, quality: 80, agreeing: 0, conflicting: 0, bars: [] } as ClaudeEntryInput;
    expect(JSON.parse(claudeEntryPayload({ ...base, marketSide: null, marketFlat: true })).mkt).toBe('FLAT');
    expect(JSON.parse(claudeEntryPayload({ ...base, marketSide: null })).mkt).toBeUndefined();
    expect(JSON.parse(claudeEntryPayload({ ...base, marketSide: 'SELL' })).mkt).toBe('SELL');
  });
});

describe('stops near the engine floor', () => {
  const sell = { side: 'SELL' as const, marketSide: 'SELL' as const, htfSide: null, dailyTrend: null };

  it('are never too wide, in the prompt and in the codes', () => {
    expect(CLAUDE_SYSTEM_PROMPT).toMatch(/rk up to 1\.2 is the engine's normal stop, never WIDE or STOP_TOO_WIDE/);
    // NATIONALUM and CGPOWER, 23 Dec 2026: 0.88% and 0.96% stops called too wide.
    expect(contradictedCodes({ ...sell, entry: 294.6, stop: 297.2 }, ['STOP_TOO_WIDE'])).toEqual(['STOP_TOO_WIDE']);
    expect(contradictedCodes({ ...sell, entry: 783.2, stop: 790.69 }, ['STOP_IN_NOISE', 'STOP_TOO_WIDE'])).toEqual(['STOP_TOO_WIDE']);
    // A stop well past the floor may be called wide.
    expect(contradictedCodes({ ...sell, entry: 100, stop: 102 }, ['STOP_TOO_WIDE'])).toEqual([]);
  });
});

describe('decisionOf keeps the asymmetry', () => {
  it('CONFIRM is full size, CAUTION halves, REJECT blocks', () => {
    expect(decisionOf({ ...OK, v: 'CONFIRM', c: [] } as never, 1)).toMatchObject({ sizeMultiplier: 1, blocked: false });
    expect(decisionOf({ ...OK, v: 'CAUTION', c: [] } as never, 1)).toMatchObject({ sizeMultiplier: 0.5, blocked: false });
    expect(decisionOf({ ...OK, v: 'REJECT', c: [] } as never, 1)).toMatchObject({ sizeMultiplier: 0, blocked: true });
  });

  it('a BAD entry, stop or target is a REJECT even when Claude said CONFIRM', () => {
    for (const bad of [{ e: 'BAD' }, { sl: 'BAD' }, { tg: 'BAD' }]) {
      expect(decisionOf({ ...OK, ...bad } as never, 1)).toMatchObject({ verdict: 'REJECT', blocked: true });
    }
  });
});

describe('ClaudeVerifier', () => {
  it('asks Haiku 5.5 with a cached system prompt and structured output, and reads the verdict', async () => {
    const { client, sent } = fakeClient(() => reply({ ...OK, v: 'CAUTION', tg: 'FAR', c: ['TARGET_PAST_RESISTANCE'] }));
    const v = new ClaudeVerifier(cfg, { client, clock: clockAt() });
    const d = await v.verify(input);
    expect(d).toMatchObject({ ok: true, verdict: 'CAUTION', sizeMultiplier: 0.5, target: 'FAR', codes: ['TARGET_PAST_RESISTANCE'] });
    const body = sent[0]!;
    expect(body.model).toBe('claude-haiku-5-5');
    expect(body.output_config?.format?.type).toBe('json_schema');
    expect(body.output_config?.effort).toBe('low');
    expect(JSON.stringify(body.system)).toContain('"cache_control":{"type":"ephemeral"}');
    expect(body).not.toHaveProperty('temperature');
    const s = v.stats();
    expect(s).toMatchObject({ calls: 1, inputTokens: 400, outputTokens: 40, cacheReadTokens: 800, verdicts: { CONFIRM: 0, CAUTION: 1, REJECT: 0 } });
    // 400×$0.10 + 40×$0.50 + 800×$0.01 per million tokens.
    expect(s.costUsd).toBeCloseTo(0.0001, 4);
  });

  it('reuses an answer for the same setup instead of paying again', async () => {
    const clock = clockAt();
    const { client, sent } = fakeClient(() => reply(OK));
    const v = new ClaudeVerifier(cfg, { client, clock });
    await v.verify(input);
    const again = await v.verify({ ...input, entry: 1000.3 });
    expect(again.reused).toBe(true);
    expect(sent).toHaveLength(1);
    // A different stop is a different setup.
    await v.verify({ ...input, stop: 992 });
    expect(sent).toHaveLength(2);
    // After the reuse window the setup is checked afresh.
    (clock as unknown as { t: Date }).t = new Date(clock.ms() + CLAUDE_REUSE_MS + 1);
    await v.verify(input);
    expect(sent).toHaveLength(3);
    expect(claudeSetupKey(input)).toBe(claudeSetupKey({ ...input, entry: 1000.5 }));
  });

  it('tells Claude about the first trade on a second entry only, and never reuses a first-entry answer for it', async () => {
    const { client, sent } = fakeClient(() => reply(OK));
    const v = new ClaudeVerifier(cfg, { client, clock: clockAt() });
    await v.verify(input);
    expect(sent[0]!.system).toEqual([{ type: 'text', text: CLAUDE_SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }]);
    expect(JSON.parse(sent[0]!.messages[0]!.content as string)).not.toHaveProperty('pt');
    const second = await v.verify({ ...input, prior: { side: 'BUY', entry: 995, exit: 986.04, resultR: -1.004, minutesAgo: 42 } });
    expect(second.reused).toBe(false);
    expect((sent[1]!.system as Anthropic.TextBlockParam[]).map((b) => b.text)).toEqual([CLAUDE_SYSTEM_PROMPT, CLAUDE_SECOND_ENTRY_PROMPT]);
    expect(JSON.parse(sent[1]!.messages[0]!.content as string).pt).toEqual({ d: 'BUY', e: 995, x: 986.04, r: -1, ago: 42 });
  });

  it('tells Claude not to weigh the NIFTY on a strong setup without it, as a question of its own', async () => {
    const { client, sent } = fakeClient(() => reply(OK));
    const v = new ClaudeVerifier(cfg, { client, clock: clockAt() });
    await v.verify(input);
    expect((await v.verify({ ...input, strongWithoutNifty: true })).reused).toBe(false);
    expect((sent[1]!.system as Anthropic.TextBlockParam[]).map((b) => b.text)).toEqual([CLAUDE_SYSTEM_PROMPT, CLAUDE_STRONG_ENTRY_PROMPT]);
  });

  it('gives Claude the finding strategy and every other vote, for an entry and for a plan', async () => {
    const { client, sent } = fakeClient(() => reply(OK));
    const v = new ClaudeVerifier(cfg, { client, clock: clockAt() });
    const more = {
      strategyWhy: 'ORB + Supertrend:  price below VWAP',
      votes: [{ model: 'gemini', verdict: 'CONFIRM' as const, why: 'fine' }, { model: 'chart pattern', verdict: 'REJECT' as const, why: `below  VWAP ${'x'.repeat(200)}` }],
    };
    await v.verify({ ...input, ...more });
    const texts = (i: number) => (sent[i]!.system as Anthropic.TextBlockParam[]).map((b) => b.text);
    const body = (i: number) => JSON.parse(sent[i]!.messages[0]!.content as string);
    expect(texts(0)).toEqual([CLAUDE_SYSTEM_PROMPT, CLAUDE_EVIDENCE_PROMPT]);
    expect(body(0).sr).toBe('ORB + Supertrend: price below VWAP');
    expect(body(0).ov[0]).toEqual(['gemini', 'CONFIRM', 'fine']);
    expect(body(0).ov[1][2]).toMatch(/^below VWAP x+$/);
    expect(body(0).ov[1][2]).toHaveLength(120);
    const limits = { minStopPct: 0.9, maxStopPct: 2, minRewardRisk: 1.8, furthestTarget: 1040, maxPullback: 5 };
    await v.plan({ ...input, ...more, problems: ['R:R 1.4 < 1.7'], limits });
    expect(texts(1)).toEqual([CLAUDE_PLAN_PROMPT, CLAUDE_EVIDENCE_PROMPT]);
    expect(body(1)).toMatchObject({ sr: body(0).sr, ov: body(0).ov });
  });

  it('asks a confirmed setup a second time as a question of its own: more bars, more thought, the strategy\'s place', async () => {
    const seen: Array<{ timeout?: number } | undefined> = [];
    const sent: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const v = new ClaudeVerifier(cfg, { clock: clockAt(), client: { messages: { create: async (body, o) => { sent.push(body); seen.push(o); return reply(OK); } } } });
    const more = { ...input, bars: Array.from({ length: 40 }, (_, i) => bar(990 + i)) };
    await v.verify(more);
    const doubleCheck = { outsideTop: true, early: false, place: 14, top: 10, recentR: -0.314, backtest: { trades: 361, avgR: -0.179 }, first: 'Clean break' };
    const day = { open: 1000, high: 1009, low: 987 };
    expect((await v.verify({ ...more, day, aboveVwapPct: 42.4, doubleCheck })).reused).toBe(false);
    expect((sent[1]!.system as Anthropic.TextBlockParam[]).map((b) => b.text)).toEqual([CLAUDE_SYSTEM_PROMPT, CLAUDE_DOUBLE_CHECK_PROMPT]);
    const body = JSON.parse(sent[1]!.messages[0]!.content as string);
    expect(body.b).toHaveLength(24);
    expect(body.sc).toEqual({ why: ['strategy outside the top 10'], place: 14, last10: -0.31, bt: [361, -0.18], used: 1, past: 0.5, up: 42, first: 'Clean break' });
    expect(sent.map((b) => b.output_config?.effort)).toEqual(['low', 'medium']);
    expect(seen.map((o) => o?.timeout)).toEqual([5000, 20000]);
    expect(JSON.parse(sent[0]!.messages[0]!.content as string)).not.toHaveProperty('sc');
    // The second answer is never taken for a first one, and forgetting the setup drops both.
    expect((await v.verify(more)).reused).toBe(true);
    v.forget(more);
    expect((await v.verify({ ...more, doubleCheck })).reused).toBe(false);
  });

  it('28 Dec 2026, AUBANK: a CONFIRM is not reused after Claude refused to re-plan the setup', async () => {
    const clock = clockAt();
    let answer = reply(OK);
    const { client, sent } = fakeClient(() => answer);
    const v = new ClaudeVerifier(cfg, { client, clock });
    await v.verify(input);
    await v.verify({ ...input, symbol: 'OTHER' });
    clock.advance(60_000);
    v.forget(input);
    answer = reply({ ...OK, v: 'REJECT' });
    expect(await v.verify(input)).toMatchObject({ verdict: 'REJECT', reused: false });
    // Another stock keeps its answer.
    expect((await v.verify({ ...input, symbol: 'OTHER' })).reused).toBe(true);
    expect(sent).toHaveLength(3);
  });

  it('does not save an answer that was asked for before the setup was forgotten', async () => {
    const clock = clockAt();
    const { client, sent } = fakeClient(() => reply(OK));
    const v = new ClaudeVerifier(cfg, { client, clock });
    const asked = v.verify(input);
    v.forget(input);
    await asked;
    clock.advance(1_000);
    expect((await v.verify(input)).reused).toBe(false);
    expect((await v.verify(input)).reused).toBe(true);
    expect(sent).toHaveLength(2);
  });

  it('stops calling at the daily cap', async () => {
    const { client, sent } = fakeClient(() => reply(OK));
    const v = new ClaudeVerifier({ ...cfg, maxCallsPerDay: 1 }, { client, clock: clockAt() });
    await v.verify(input);
    const capped = await v.verify({ ...input, symbol: 'TCS' });
    expect(capped).toMatchObject({ ok: false });
    expect(capped.error).toMatch(/daily cap/);
    expect(sent).toHaveLength(1);
  });

  it('keeps the day\'s calls and spend across a restart, and drops another day\'s', async () => {
    const one = { ...cfg, maxCallsPerDay: 1 };
    const before = new ClaudeVerifier(one, { client: fakeClient(() => reply(OK)).client, clock: clockAt() });
    await before.verify(input);
    const { client, sent } = fakeClient(() => reply(OK));
    const after = new ClaudeVerifier(one, { client, clock: clockAt() });
    after.restoreUsage(JSON.parse(JSON.stringify(before.usage())));
    expect(after.stats()).toEqual(before.stats());
    expect((await after.verify({ ...input, symbol: 'TCS' })).error).toMatch(/daily cap/);
    expect(sent).toHaveLength(0);
    const nextDay = new ClaudeVerifier(one, { client, clock: clockAt() });
    nextDay.restoreUsage({ ...before.usage(), day: '2020-01-01' });
    nextDay.restoreUsage(undefined);
    expect(nextDay.stats().calls).toBe(0);
  });

  it('reports no verdict on a refusal, a cut-off answer, an error, or a missing key', async () => {
    const refused = new ClaudeVerifier(cfg, { client: fakeClient(() => reply(OK, { stop_reason: 'refusal' })).client, clock: clockAt() });
    expect((await refused.verify(input)).error).toBe('refused');
    const cut = new ClaudeVerifier(cfg, { client: fakeClient(() => reply(OK, { stop_reason: 'max_tokens' })).client, clock: clockAt() });
    expect((await cut.verify(input)).ok).toBe(false);
    const broken = new ClaudeVerifier(cfg, { client: fakeClient(() => { throw new Error('socket hang up'); }).client, clock: clockAt() });
    const d = await broken.verify(input);
    expect(d).toMatchObject({ ok: false, blocked: false, error: 'socket hang up' });
    expect(broken.stats().errors).toBe(1);
    const none = new ClaudeVerifier(null);
    expect(none.configured).toBe(false);
    expect((await none.verify(input)).error).toMatch(/ANTHROPIC_API_KEY/);
  });

  it('never reuses a failed call', async () => {
    let n = 0;
    const { client, sent } = fakeClient(() => (n++ === 0 ? reply(OK, { stop_reason: 'refusal' }) : reply(OK)));
    const v = new ClaudeVerifier(cfg, { client, clock: clockAt() });
    expect((await v.verify(input)).ok).toBe(false);
    expect((await v.verify(input)).ok).toBe(true);
    expect(sent).toHaveLength(2);
  });
});

describe('thinking setting', () => {
  it('off sends thinking disabled with a small cap; adaptive leaves room to think', async () => {
    const off = fakeClient(() => reply(OK));
    await new ClaudeVerifier({ ...cfg, thinking: 'off' }, { client: off.client, clock: clockAt() }).verify(input);
    expect(off.sent[0]!.thinking).toEqual({ type: 'disabled' });
    expect(off.sent[0]!.max_tokens).toBe(400);
    const on = fakeClient(() => reply(OK));
    await new ClaudeVerifier(cfg, { client: on.client, clock: clockAt() }).verify(input);
    expect(on.sent[0]!.thinking).toBeUndefined();
    expect(on.sent[0]!.max_tokens).toBe(2048);
  });
});

describe('plan: Claude proposes new levels', () => {
  const planInput: ClaudePlanInput = {
    ...input, bars: Array.from({ length: 40 }, (_, i) => bar(980 + i)), problems: ['R:R 1.10 < 1.7'],
    limits: { minStopPct: 0.9, maxStopPct: 2, minRewardRisk: 1.8, furthestTarget: 1025, maxPullback: 10 },
  };
  const PLAN = { v: 'CONFIRM', a: 'PULLBACK', e: 996, sl: 986, tg: 1016, w: 90, c: ['CLEAN_SETUP'], conf: 74, why: 'Retest of 996 shelf' };

  it('sends two hours of bars, the problems and the limits', () => {
    const p = JSON.parse(claudePlanPayload(planInput));
    expect(p.b).toHaveLength(24);
    expect(p.pr).toEqual(['R:R 1.10 < 1.7']);
    expect(p.lim).toEqual({ minStop: 0.9, maxStop: 2, minRr: 1.8, tgMax: 1025, pb: 10 });
    expect(CLAUDE_PLAN_PROMPT).not.toMatch(/RELIANCE|\d{4}-\d{2}-\d{2}/);
  });

  it('returns the plan, clamps the wait, and shares one answer between PAPER and LIVE', async () => {
    const clock = clockAt();
    const { client, sent } = fakeClient(() => reply(PLAN));
    const v = new ClaudeVerifier(cfg, { client, clock });
    const [a, b] = await Promise.all([v.plan(planInput), v.plan(planInput)]);
    expect(a).toMatchObject({ ok: true, verdict: 'CONFIRM', kind: 'PULLBACK', entry: 996, stop: 986, target: 1016, waitMin: 45, reused: false });
    expect(b).toMatchObject({ entry: 996, reused: true });
    expect(sent).toHaveLength(1);
    clock.advance(CLAUDE_PLAN_REUSE_MS + 1);
    await v.plan(planInput);
    expect(sent).toHaveLength(2);
  });

  it('gives no plan, never a trade, when Claude fails or answers nonsense', async () => {
    const bad = new ClaudeVerifier(cfg, { client: fakeClient(() => reply({ v: 'CONFIRM' })).client, clock: clockAt() });
    expect(await bad.plan(planInput)).toMatchObject({ ok: false, verdict: 'REJECT' });
    const down = new ClaudeVerifier(cfg, { client: fakeClient(() => { throw new Error('down'); }).client, clock: clockAt() });
    expect(await down.plan(planInput)).toMatchObject({ ok: false, verdict: 'REJECT' });
    expect(await new ClaudeVerifier(null).plan(planInput)).toMatchObject({ ok: false, verdict: 'REJECT' });
  });

  it('counts plans against the daily cap', async () => {
    const v = new ClaudeVerifier({ ...cfg, maxCallsPerDay: 1 }, { client: fakeClient(() => reply(PLAN)).client, clock: clockAt() });
    await v.verify({ ...input, bars: [] }).catch(() => undefined);
    expect(await v.plan(planInput)).toMatchObject({ ok: false });
  });
});

describe('a CAUTION whose only reason is false', () => {
  const d = (c: string[], extra: object = {}) => decisionOf({ v: 'CAUTION', e: 'OK', sl: 'WIDE', tg: 'OK', c, conf: 60, why: '', ...extra } as never, 5);
  it('becomes a CONFIRM at full size', () => {
    expect(withoutContradicted(d(['STOP_TOO_WIDE']), ['STOP_TOO_WIDE'])).toMatchObject({ verdict: 'CONFIRM', sizeMultiplier: 1, codes: [] });
  });
  it('stands when any other concern is left, and a REJECT always stands', () => {
    expect(withoutContradicted(d(['STOP_TOO_WIDE', 'CHOPPY']), ['STOP_TOO_WIDE'])).toMatchObject({ verdict: 'CAUTION', sizeMultiplier: 0.5, codes: ['CHOPPY'] });
    expect(withoutContradicted(d(['AGAINST_MARKET']), ['AGAINST_MARKET']).verdict).toBe('CAUTION');
    expect(withoutContradicted(d(['STOP_TOO_WIDE'], { e: 'LATE' }), ['STOP_TOO_WIDE']).verdict).toBe('CAUTION');
    expect(withoutContradicted(d(['STOP_TOO_WIDE'], { v: 'REJECT' }), ['STOP_TOO_WIDE'])).toMatchObject({ verdict: 'REJECT', sizeMultiplier: 0 });
  });
});
