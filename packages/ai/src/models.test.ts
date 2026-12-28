import { describe, it, expect } from 'vitest';
import { FixedClock, type Signal, newSignalId, rupeesToPaise } from '@tradeforger/core';
import { BreakoutPatternAnalyzer } from './breakout-pattern-analyzer.ts';
import { MlExpectancyAnalyzer } from './ml-expectancy-analyzer.ts';
import { AiConsensusEngine, thinVolume } from './consensus.ts';
import { AiReviewer } from './reviewer.ts';

const clock = new FixedClock(new Date('2026-09-14T05:30:00Z')); // 11:00 IST

function makeSignal(overrides: Partial<Signal> = {}): Signal {
  return {
    id: newSignalId(),
    instrumentKey: 'NSE_EQ|RELIANCE',
    symbol: 'RELIANCE',
    style: 'INTRADAY',
    side: 'BUY',
    entry: rupeesToPaise(1340),
    stopLoss: rupeesToPaise(1325), // risk 15
    target: rupeesToPaise(1370),   // reward 30 -> 2:1 R:R
    atr: 10,
    confidence: 85,
    reasons: ['ORB ABOVE', 'Supertrend UP', 'EMA9 > EMA21', 'RVOL 2.4x'],
    indicators: {
      atr: 10,
      rsi: 60,
      rvol: 2.4,
      orbHigh: 1335,
      orbLow: 1315,
      vwap: 1330,
      supertrend: 1320,
      ema9: 1338,
      ema21: 1332,
    },
    generatedAt: clock.ms(),
    ...overrides,
  };
}

describe('BreakoutPatternAnalyzer (free-breakout-pattern-v1)', () => {
  const model = new BreakoutPatternAnalyzer({ clock });

  it('CONFIRMS decisive breakout above ORB high with VWAP support', () => {
    const signal = makeSignal();
    const decision = model.analyze(signal);

    expect(decision.verdict).toBe('CONFIRM');
    expect(decision.blocked).toBe(false);
    expect(decision.model).toBe('free-breakout-pattern-v1');
    expect(decision.rationale).toContain('CONFIRM');
  });

  it('REJECTS long trade when trading against SuperTrend', () => {
    // Supertrend above price for a BUY signal
    const signal = makeSignal({
      indicators: {
        atr: 10,
        supertrend: 1360, // Above entry -> Supertrend is BEARISH
        vwap: 1330,
        orbHigh: 1335,
        orbLow: 1315,
      },
    });
    const decision = model.analyze(signal);

    expect(decision.verdict).toBe('REJECT');
    expect(decision.blocked).toBe(true);
    expect(decision.riskFlags).toContain('AGAINST_SUPERTREND');
  });
});

describe('a pullback order waiting below VWAP (28 Dec 2026, SWIGGY)', () => {
  const model = new BreakoutPatternAnalyzer({ clock });
  const at = (livePrice?: number, over: Partial<Signal> = {}) => {
    const s = makeSignal({ strategyId: 'SMC_STRUCTURE_15M', entry: rupeesToPaise(1328), stopLoss: rupeesToPaise(1316), target: rupeesToPaise(1352), ...over });
    return model.analyze(livePrice === undefined ? s : { ...s, indicators: { ...s.indicators, livePrice } });
  };

  it('is judged where the stock trades, not at the better price it waits for', () => {
    expect(at(1334)).toMatchObject({ verdict: 'CONFIRM' });
    expect(at(1334).riskFlags).not.toContain('COUNTER_VWAP_BIAS');
  });

  it('is still refused when the stock itself is below VWAP, and an ordinary entry as before', () => {
    expect(at(1329)).toMatchObject({ verdict: 'REJECT' });
    expect(at()).toMatchObject({ verdict: 'REJECT' });
    const sell = { side: 'SELL' as const, entry: rupeesToPaise(1331), stopLoss: rupeesToPaise(1343), target: rupeesToPaise(1307), indicators: { vwap: 1330, supertrend: 1340, ema9: 1322, ema21: 1326, rsi: 42, rvol: 2 } };
    expect(at(1325, sell)).toMatchObject({ verdict: 'CONFIRM' });
    expect(at(1331, sell)).toMatchObject({ verdict: 'REJECT' });
  });
});

describe('MlExpectancyAnalyzer (free-ml-expectancy-v1)', () => {
  const model = new MlExpectancyAnalyzer({ clock });

  it('calculates positive expected value (+EV) and Grade A+ for strong breakout', () => {
    const signal = makeSignal();
    const edge = model.evaluateEdge(signal);

    expect(edge.winProbability).toBeGreaterThan(0.5);
    expect(edge.expectedValueR).toBeGreaterThan(0.3);
    expect(['A+', 'A']).toContain(edge.edgeGrade);

    const decision = model.analyze(signal);
    expect(decision.verdict).toBe('CONFIRM');
    expect(decision.model).toBe('free-ml-expectancy-v1');
  });

  it('REJECTS setups with inverted risk geometry', () => {
    const signal = makeSignal({
      entry: rupeesToPaise(1340),
      stopLoss: rupeesToPaise(1350), // Inverted!
    });
    const edge = model.evaluateEdge(signal);

    expect(edge.edgeGrade).toBe('REJECT');
    expect(edge.expectedValueR).toBeLessThan(0);
  });
});

describe('AiConsensusEngine & Multi-Model Reviewer', () => {
  it('achieves Grade A+ consensus across all free models on ideal trade', () => {
    const engine = new AiConsensusEngine({ clock });
    const consensus = engine.evaluate(makeSignal());

    expect(consensus.verdict).toBe('CONFIRM');
    expect(consensus.consensusGrade).toBe('A+');
    expect(consensus.votes.length).toBe(3);
    expect(consensus.agreeCount).toBe(3);
  });

  it('AiReviewer returns comprehensive consensus decision', async () => {
    const reviewer = new AiReviewer({ clock });
    const decision = await reviewer.review(makeSignal());

    expect(decision.verdict).toBe('CONFIRM');
    expect(decision.votes.length).toBe(3);
    expect(decision.votes.map((v) => v.model)).toContain('free-realtime-quant-v1');
    expect(decision.votes.map((v) => v.model)).toContain('free-breakout-pattern-v1');
    expect(decision.votes.map((v) => v.model)).toContain('free-ml-expectancy-v1');
  });

  it('aggregates multiple remote AI models (Gemini + Grok) into consensus votes', () => {
    const engine = new AiConsensusEngine({ clock });
    const geminiDecision = {
      verdict: 'CONFIRM' as const,
      confidence: 90,
      riskFlags: [],
      rationale: 'Gemini confirmed clean breakout',
      sizeMultiplier: 1,
      blocked: false,
      latencyMs: 850,
      model: 'gemini-3.5-flash-lite',
      fellBack: false,
      beginnerSummary: 'High probability momentum entry',
    };
    const grokDecision = {
      verdict: 'CONFIRM' as const,
      confidence: 88,
      riskFlags: [],
      rationale: 'Grok confirmed order book alignment',
      sizeMultiplier: 1,
      blocked: false,
      latencyMs: 720,
      model: 'grok-2-latest',
      fellBack: false,
      beginnerSummary: 'Volume surge verified',
    };

    const consensus = engine.evaluate(makeSignal(), [geminiDecision, grokDecision]);
    expect(consensus.votes.length).toBe(5); // 3 quant + Gemini + Grok
    expect(consensus.votes.map((v) => v.model)).toContain('gemini-3.5-flash-lite');
    expect(consensus.votes.map((v) => v.model)).toContain('grok-2-latest');
    expect(consensus.agreeCount).toBe(5);
    expect(consensus.consensusGrade).toBe('A+');
    expect(consensus.beginnerSummary).toBe('High probability momentum entry');
  });

  it('blocks consensus when multiple models caution on RSI overbought or thin RVOL instead of trading half size', () => {
    const engine = new AiConsensusEngine({ clock });
    const overbought = makeSignal({
      indicators: { atr: 10, rsi: 85.07, rvol: 0.75, orbHigh: 1335, orbLow: 1315, vwap: 1330, supertrend: 1320, ema9: 1338, ema21: 1332 },
    });
    const consensus = engine.evaluate(overbought);
    expect(consensus.verdict).toBe('REJECT');
    expect(consensus.blocked).toBe(true);
    expect(consensus.sizeMultiplier).toBe(0);
    expect(consensus.consensusGrade).toBe('REJECT');
  });

  it('does not read an unknown RVOL (reported as 0) as thin volume', () => {
    const at = (rvol: number) => thinVolume({ style: 'INTRADAY', indicators: { rvol } });
    expect(at(0.75)).toBe(true);
    expect(at(0)).toBe(false);
    expect(at(1.5)).toBe(false);
    expect(thinVolume({ style: 'SWING', indicators: { rvol: 0.5 } })).toBe(false);
  });

  it('blocks when remote LLMs also caution against overbought chasing even on modest local edge', () => {
    const engine = new AiConsensusEngine({ clock });
    const stretched = makeSignal({
      indicators: { atr: 10, rsi: 76, rvol: 1.1, orbHigh: 1335, orbLow: 1315, vwap: 1330, supertrend: 1320, ema9: 1338, ema21: 1332 },
    });
    const extCaution = {
      verdict: 'CAUTION' as const, confidence: 60, riskFlags: ['RSI_OVERBOUGHT'], rationale: 'Overbought chase',
      sizeMultiplier: 0.5, blocked: false, latencyMs: 200, model: 'gemini-3.5-flash-lite', fellBack: false,
    };
    const consensus = engine.evaluate(stretched, [extCaution]);
    expect(consensus.verdict).toBe('REJECT');
    expect(consensus.blocked).toBe(true);
  });

  it('exempts counter-trend mean-reversion strategies from against-SuperTrend/VWAP hard reject', () => {
    const engine = new AiConsensusEngine({ clock });
    const mrLong = makeSignal({
      strategyId: 'BB_RSI_REVERSION',
      side: 'BUY',
      entry: rupeesToPaise(1320),
      stopLoss: rupeesToPaise(1305),
      target: rupeesToPaise(1345),
      indicators: { atr: 10, rsi: 28, rvol: 1.4, vwap: 1335, supertrend: 1340, ema9: 1324, ema21: 1332 },
    });
    const consensus = engine.evaluate(mrLong);
    const bpVote = consensus.votes.find((v) => v.model === 'breakout-pattern-v1');
    expect(bpVote?.verdict).not.toBe('REJECT');
    expect(consensus.riskFlags).not.toContain('AGAINST_SUPERTREND');
    expect(consensus.riskFlags).not.toContain('COUNTER_VWAP_BIAS');
  });

  it('allows Grade B CAUTION (0.5x) when cautions have no hard disqualifier', () => {
    const engine = new AiConsensusEngine({ clock });
    const mildCaution = {
      verdict: 'CAUTION' as const, confidence: 65, riskFlags: ['MILD_CHOP'], rationale: 'Mild chop',
      sizeMultiplier: 0.5, blocked: false, latencyMs: 120, model: 'ext-1', fellBack: false,
    };
    const mildCaution2 = { ...mildCaution, model: 'ext-2' };
    const consensus = engine.evaluate(makeSignal(), [mildCaution, mildCaution2]);
    expect(consensus.verdict).toBe('CAUTION');
    expect(consensus.blocked).toBe(false);
    expect(consensus.sizeMultiplier).toBe(0.5);
  });

  it('approves trade on majority CONFIRM (e.g. 4/5) instead of letting 1 dissenting model veto', () => {
    const engine = new AiConsensusEngine({ clock });
    const geminiConfirm = {
      verdict: 'CONFIRM' as const, confidence: 86, riskFlags: [], rationale: 'Clean breakout',
      sizeMultiplier: 1, blocked: false, latencyMs: 300, model: 'gemini-3.5-flash-lite', fellBack: false,
    };
    const qwenReject = {
      verdict: 'REJECT' as const, confidence: 40, riskFlags: ['MILD_CHOP'], rationale: 'Dissenting reject',
      sizeMultiplier: 0, blocked: true, latencyMs: 400, model: 'qwen/qwen3.8-27b', fellBack: false,
    };
    // 4/5 CONFIRM + 1 REJECT -> CONFIRM Grade A (full size, not blocked)
    const consensus4of5 = engine.evaluate(makeSignal(), [geminiConfirm, qwenReject]);
    expect(consensus4of5.verdict).toBe('CONFIRM');
    expect(consensus4of5.consensusGrade).toBe('A');
    expect(consensus4of5.blocked).toBe(false);
    expect(consensus4of5.sizeMultiplier).toBe(1);

    // 3/5 CONFIRM + 2 REJECT -> CAUTION Grade B (0.5x, still allowed on majority)
    const grokReject = { ...qwenReject, model: 'grok-2-latest' };
    const consensus3of5 = engine.evaluate(makeSignal(), [qwenReject, grokReject]);
    expect(consensus3of5.verdict).toBe('CAUTION');
    expect(consensus3of5.consensusGrade).toBe('B');
    expect(consensus3of5.blocked).toBe(false);
    expect(consensus3of5.sizeMultiplier).toBe(0.5);

    // Minority CONFIRM (2/5 or 3/6 with 3 rejects) -> REJECT
    const extraReject = { ...qwenReject, model: 'extra-llm' };
    const consensus3of6 = engine.evaluate(makeSignal(), [qwenReject, grokReject, extraReject]);
    expect(consensus3of6.verdict).toBe('REJECT');
    expect(consensus3of6.blocked).toBe(true);
    expect(consensus3of6.sizeMultiplier).toBe(0);
  });

  describe('order review where Claude decides next', () => {
    /** Asks a reviewer whose Gemini and Groq both answer `verdict`; also counts the requests. */
    const withRemote = async (verdict: string, run: (r: AiReviewer) => Promise<unknown>) => {
      const real = globalThis.fetch;
      let calls = 0;
      globalThis.fetch = (async () => {
        calls++;
        return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ verdict, confidence: 70, risk_flags: [], rationale: 'x' }) } }] }), { status: 200 });
      }) as typeof fetch;
      try {
        const cfg = (model: string) => ({ apiKey: 'k', model, baseUrl: 'http://x', timeoutMs: 3000 });
        return { d: await run(new AiReviewer({ clock, geminiConfig: cfg('g'), groqConfig: cfg('q') })), calls };
      } finally {
        globalThis.fetch = real;
      }
    };
    // A stop of 5 ATR: the local quant model says CAUTION, the other two CONFIRM.
    const wide = (over: Partial<Signal> = {}) => makeSignal({ stopLoss: rupeesToPaise(1290), target: rupeesToPaise(1440), ...over });

    it('an objection halves the size instead of stopping the trade; without Claude it still stops it', async () => {
      const ask = (claudeDecides: boolean) => withRemote('REJECT', (r) => r.review(wide(), { order: true, claudeDecides }));
      expect((await ask(false)).d).toMatchObject({ verdict: 'REJECT', blocked: true });
      expect((await ask(true)).d).toMatchObject({ verdict: 'CAUTION', blocked: false, sizeMultiplier: 0.5, agreeCount: 2, totalModels: 5 });
    });

    it('28 Dec 2026, SWIGGY: the local models do not stop it either where Claude decides', async () => {
      // Thin volume and an entry on the wrong side of the VWAP: the local models alone refuse it.
      const weak = makeSignal({ indicators: { ...makeSignal().indicators, relVolume: 0.3, rsi: 80, vwap: 1400 } });
      const ask = (claudeDecides: boolean) => withRemote('CAUTION', (r) => r.review(weak, { order: true, claudeDecides }));
      expect((await ask(false)).d).toMatchObject({ blocked: true });
      expect((await ask(true)).d).toMatchObject({ verdict: 'CAUTION', blocked: false, sizeMultiplier: 0.5 });
    });

    it('levels that make no sense stay refused', async () => {
      const bad = makeSignal({ stopLoss: rupeesToPaise(1360) });
      expect((await withRemote('CONFIRM', (r) => r.review(bad, { order: true, claudeDecides: true }))).d).toMatchObject({ blocked: true });
    });

    it('LIVE and PAPER share one answer for the same setup, whatever ids their signals carry', async () => {
      const both = await withRemote('CONFIRM', async (r) => {
        await r.review(wide(), { order: true });
        await r.review(wide(), { order: true });
      });
      expect(both.calls).toBe(2);
      const other = await withRemote('CONFIRM', async (r) => {
        await r.review(wide(), { order: true });
        await r.review(wide({ stopLoss: rupeesToPaise(1291) }), { order: true });
      });
      expect(other.calls).toBe(4);
    });
  });
});
