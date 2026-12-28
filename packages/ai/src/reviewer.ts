import type { Signal, Clock } from '@tradeforger/core';
import { SystemClock } from '@tradeforger/core';
import { Confirmer, applyVerdict, type AiDecision, type ConfirmerConfig } from './confirm.ts';
import { FreeRealtimeAnalyzer } from './free-analyzer.ts';
import { BreakoutPatternAnalyzer } from './breakout-pattern-analyzer.ts';
import { MlExpectancyAnalyzer } from './ml-expectancy-analyzer.ts';
import { AiConsensusEngine, type ConsensusDecision } from './consensus.ts';

export interface AiReviewerOptions {
  readonly clock?: Clock;
  readonly geminiConfig?: ConfirmerConfig | null;
  readonly grokConfig?: ConfirmerConfig | null;
  readonly groqConfig?: ConfirmerConfig | null;
}

const ORDER_REUSE_MS = 60_000;
/** Levels no trade can have; the consensus always refuses them. */
const BROKEN_LEVELS = new Set(['INVERTED_STOP', 'INVERTED_TARGET', 'ZERO_RISK']);

export interface ModelHealth {
  readonly model: string;
  readonly ok: boolean | null;
  readonly at: number | null;
  readonly reason: string | null;
}

/**
 * Enterprise Autonomous AI Review Engine.
 *
 * Coordinates 3 built-in quantitative models:
 *  1. FreeRealtimeAnalyzer (Risk/geometry & session timing)
 *  2. BreakoutPatternAnalyzer (Candlestick & breakout structure)
 *  3. MlExpectancyAnalyzer (Statistical win-rate and EV expectancy)
 * Plus external AI LLM models (Google Gemini, xAI Grok, Groq Cloud)
 * executing in parallel with consensus voting.
 */
export class AiReviewer {
  readonly quantModel: FreeRealtimeAnalyzer;
  readonly patternModel: BreakoutPatternAnalyzer;
  readonly mlModel: MlExpectancyAnalyzer;
  readonly consensusEngine: AiConsensusEngine;
  private readonly clock: Clock;
  private readonly geminiConfirmer: Confirmer | null;
  private readonly grokConfirmer: Confirmer | null;
  private readonly groqConfirmer: Confirmer | null;

  constructor(opts: AiReviewerOptions = {}) {
    const clock = opts.clock ?? SystemClock;
    this.clock = clock;
    this.consensusEngine = new AiConsensusEngine({ clock });
    this.quantModel = this.consensusEngine.quantModel;
    this.patternModel = this.consensusEngine.patternModel;
    this.mlModel = this.consensusEngine.mlModel;

    this.geminiConfirmer = opts.geminiConfig ? new Confirmer(opts.geminiConfig) : null;
    this.grokConfirmer = opts.grokConfig ? new Confirmer(opts.grokConfig) : null;
    this.groqConfirmer = opts.groqConfig ? new Confirmer(opts.groqConfig) : null;
  }

  private readonly lastAnswer = new Map<string, ModelHealth>();

  /** How each configured external LLM did on its last request; `ok: null` before the first. */
  health(): ModelHealth[] {
    return this.remoteModels().map((model) => this.lastAnswer.get(model) ?? { model, ok: null, at: null, reason: null });
  }

  /** Names of the configured external LLMs. */
  remoteModels(): string[] {
    return [
      this.geminiConfirmer ? 'gemini' : null,
      this.grokConfirmer ? 'grok' : null,
      this.groqConfirmer ? 'groq' : null,
    ].filter((m): m is string => m !== null);
  }

  /** `remote: false` runs only the 3 local models: no API calls, no latency. */
  /** `order`: the order path's short answer, shared for a minute so LIVE and PAPER do not ask twice for one trade. */
  /**
   * `claudeDecides`: Claude decides after this review, so no model here can stop the trade: an objection halves the size
   * and goes to Claude with its reason (owner, 28 Dec 2026; the 3 trades they stopped since 24 Dec would have made +0.85R).
   * Only levels that make no sense (stop or target on the wrong side, no risk) still stop it.
   */
  async review(signal: Signal, opts: { readonly remote?: boolean; readonly order?: boolean; readonly claudeDecides?: boolean } = {}): Promise<ConsensusDecision> {
    if (!opts.order) return this.ask(signal, opts);
    // Not `signal.id`: LIVE and PAPER each build their own signal, with its own id, for the same setup.
    const key = [signal.instrumentKey, opts.claudeDecides ?? false, signal.side, signal.stopLoss, signal.target, opts.remote ?? true].join('|');
    const now = this.clock.ms();
    const hit = this.orderAnswers.get(key);
    // Reused only at the same price and when every model answered.
    if (hit && now - hit.at < ORDER_REUSE_MS && Math.abs(hit.entry - signal.entry) <= signal.entry * 0.001) {
      const d = await hit.decision;
      if (!d.noAnswer) return d;
    }
    for (const [k, v] of this.orderAnswers) if (now - v.at >= ORDER_REUSE_MS) this.orderAnswers.delete(k);
    const decision = this.ask(signal, opts);
    this.orderAnswers.set(key, { at: now, entry: signal.entry, decision });
    return decision;
  }

  private readonly orderAnswers = new Map<string, { at: number; entry: number; decision: Promise<ConsensusDecision> }>();

  private async ask(signal: Signal, opts: { readonly remote?: boolean; readonly order?: boolean; readonly claudeDecides?: boolean }): Promise<ConsensusDecision> {
    const remote = opts.remote ?? true;
    const asked = ([['gemini', this.geminiConfirmer], ['grok', this.grokConfirmer], ['groq', this.groqConfirmer]] as const)
      .filter((m): m is readonly [typeof m[0], Confirmer] => remote && m[1] !== null);
    const settled = await Promise.allSettled(asked.map(([, confirmer]) => confirmer.review(signal, {}, { order: opts.order === true })));
    const noAnswer: string[] = [];
    const remoteDecisions: AiDecision[] = [];

    for (const [i, r] of settled.entries()) {
      const model = asked[i]![0];
      const ok = r.status === 'fulfilled' && !r.value.fellBack;
      const reason = ok ? null : r.status === 'fulfilled' ? r.value.fallbackReason ?? 'no answer' : 'failed';
      this.lastAnswer.set(model, { model, ok, at: this.clock.ms(), reason });
      if (ok) remoteDecisions.push(r.value);
      else noAnswer.push(`${model}: ${reason}`);
    }

    let decision = this.consensusEngine.evaluate(signal, remoteDecisions);
    const broken = decision.votes.some((v) => v.flags.some((f) => BROKEN_LEVELS.has(f)));
    if (decision.blocked && opts.claudeDecides && !broken) {
      decision = {
        ...decision,
        verdict: 'CAUTION',
        consensusGrade: 'B',
        ...applyVerdict({ verdict: 'CAUTION', confidence: 0, risk_flags: [], rationale: '' }),
        rationale: `Other models object: half size, not stopped. ${decision.rationale}`,
      };
    }
    return noAnswer.length > 0 ? { ...decision, noAnswer } : decision;
  }
}
