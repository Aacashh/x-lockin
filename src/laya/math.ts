/**
 * @fileoverview Probability, calibration, Shannon entropy, and abstention math for Laya.
 *
 * INTERVIEW MATH CHEAT SHEET:
 * Laya outputs two complementary confidence numbers for `choice` and `score` heads:
 *   1. `answer_confidence` = max(p)
 *      -> Temperature-calibrated probability of the winning label.
 *      -> Used for `minConfidence` abstention gating.
 *   2. `confidence` = 1 - H(p) / ln(k)
 *      -> Normalized Shannon entropy across ALL `k` options.
 *      -> Captures uncertainty spread: e.g., [0.40, 0.38, 0.22] has higher
 *         max(p) than [0.40, 0.12, 0.12, ...], yet much LOWER entropy confidence
 *         because the top two classes are practically tied!
 */

import type { AbstentionMetadata, MinConfidenceThreshold } from './types';

/**
 * Numerically stable temperature-scaled softmax:
 * `softmax_i(z / T) = exp((z_i - max(z)) / T) / sum_j exp((z_j - max(z)) / T)`
 */
export function softmax(logits: readonly number[], temperature: number = 1.0): number[] {
  if (logits.length === 0) return [];
  const safeTemp = Math.max(1e-4, temperature);
  let maxLogit = -Infinity;
  for (let i = 0; i < logits.length; i++) {
    const scaled = logits[i] / safeTemp;
    if (scaled > maxLogit) maxLogit = scaled;
  }

  const exps = new Array<number>(logits.length);
  let sum = 0;
  for (let i = 0; i < logits.length; i++) {
    const e = Math.exp(logits[i] / safeTemp - maxLogit);
    exps[i] = e;
    sum += e;
  }

  if (sum === 0) {
    const uniform = 1 / logits.length;
    return exps.fill(uniform);
  }

  for (let i = 0; i < exps.length; i++) {
    exps[i] /= sum;
  }
  return exps;
}

/**
 * Computes Shannon entropy in nats: `H(p) = -sum(p_i * ln(p_i))`.
 */
export function shannonEntropy(probs: readonly number[]): number {
  let h = 0;
  for (let i = 0; i < probs.length; i++) {
    const p = probs[i];
    if (p > 1e-12) {
      h -= p * Math.log(p);
    }
  }
  return Math.max(0, h);
}

/**
 * Normalized Shannon entropy confidence: `1 - H(p) / ln(k)` clamped to `[0, 1]`.
 * - Returns `1.0` when all probability mass is on 1 choice (zero entropy).
 * - Returns `0.0` when distribution is perfectly uniform `1/k` (maximum entropy).
 */
export function normalizedEntropyConfidence(probs: readonly number[]): number {
  const k = probs.length;
  if (k <= 1) return 1;
  const maxEntropy = Math.log(k);
  if (maxEntropy <= 0) return 1;
  const normalized = 1 - shannonEntropy(probs) / maxEntropy;
  return Math.min(1, Math.max(0, normalized));
}

/**
 * Returns `max(p)` — the calibrated probability of the top predicted option.
 */
export function answerConfidence(probs: readonly number[]): number {
  let max = 0;
  for (let i = 0; i < probs.length; i++) {
    if (probs[i] > max) max = probs[i];
  }
  return Math.min(1, Math.max(0, max));
}

/**
 * Computes the continuous expected value `sum(numericKey * P(key))` for a score rubric.
 */
export function expectedScore(probabilities: Record<string, number>): number {
  let total = 0;
  let weightSum = 0;
  for (const [label, prob] of Object.entries(probabilities)) {
    const numeric = Number.parseFloat(label);
    if (!Number.isNaN(numeric)) {
      total += numeric * prob;
      weightSum += prob;
    }
  }
  return weightSum > 0 ? total / weightSum : 0;
}

/**
 * Resolves scalar or per-option-count `minConfidence` threshold and produces
 * abstention metadata ONLY when `minConfidence` is explicitly supplied.
 *
 * Matches `docs/typescript-sdk.md`:
 * "When `minConfidence` is unset, abstention keys are omitted entirely."
 */
export function applyAbstentionGate(
  ansConfidence: number,
  minConfidence?: MinConfidenceThreshold,
  optionCount?: number,
): AbstentionMetadata {
  if (minConfidence === undefined) {
    return {};
  }

  let threshold: number | undefined;
  if (typeof minConfidence === 'number') {
    threshold = minConfidence;
  } else if (optionCount !== undefined) {
    const byCount = minConfidence[String(optionCount)];
    threshold = byCount ?? minConfidence.default;
  }

  if (threshold === undefined || Number.isNaN(threshold)) {
    return {};
  }

  const clampedThreshold = Math.min(1, Math.max(0, threshold));
  if (ansConfidence < clampedThreshold) {
    return {
      abstention: 'abstained',
      abstention_threshold: clampedThreshold,
      low_confidence: true,
    };
  }

  return {
    abstention_threshold: clampedThreshold,
    low_confidence: false,
  };
}
