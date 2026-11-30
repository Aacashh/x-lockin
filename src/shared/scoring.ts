/**
 * @fileoverview Multi-Head Decision Fusion (`LockInScore`) translating Laya's raw
 * `choice`, `noul`, and `score` outputs into an actionable Keep / Ghost-Pill verdict.
 *
 * FORMULA EXPLAINED (INTERVIEW READY):
 *   LockInScore = w_cat * P(AllowedCategories)
 *               + w_noul * P(is_worth_reading = yes)
 *               + w_dens * ((E[density] - 1) / 4)
 *
 * Why combine all 3 Laya primitives instead of just using argmax category?
 *   - A post in `ai_ml` could still be pure hype/clickbait ("AI IS DEAD!! 😱").
 *     The `noul` signal gate + `density` 1..5 score pull its LockInScore down.
 *   - Conversely, a nuanced cross-domain post might split probability between
 *     `ai_ml` (0.42) and `tech_software` (0.39). Summing P(AllowedCategories)
 *     captures total signal probability mass (0.81) accurately!
 */

import type { PredictionResult, RoutingDiagnostics } from '../laya/types';
import {
  getCategoryAction,
  type CategoryConfig,
  type LockInQuestions,
  type LockInSettings,
} from './defaults';

export type PostVerdict = 'keep' | 'filter' | 'borderline';

export interface CategoryProbItem {
  readonly id: string;
  readonly label: string;
  readonly icon: string;
  readonly enabled: boolean;
  readonly probability: number;
}

export interface PostDecision {
  readonly verdict: PostVerdict;
  readonly winningCategory: CategoryConfig;
  /** `max(p)` calibrated probability of the top category. */
  readonly answerConfidence: number;
  /** `1 - H(p)/ln(k)` normalized Shannon entropy across all categories. */
  readonly entropyConfidence: number;
  /** Calibrated P(yes) from the `is_worth_reading` noul head. */
  readonly signalProbability: number;
  /** Expected information density on the 1..5 score rubric. */
  readonly expectedDensity: number;
  /** Weighted composite score in `[0, 1]`. */
  readonly lockInScore: number;
  /** Total probability mass falling into user-enabled (Keep) categories. */
  readonly allowedMass: number;
  /** True when Laya's `minConfidence` gate abstained. */
  readonly abstained: boolean;
  /** Top 3 categories sorted descending by probability (for hover popover). */
  readonly topCategories: CategoryProbItem[];
  readonly routing: RoutingDiagnostics;
  readonly latencyMs: number;
  readonly fastPathReason?: 'promoted_ad' | 'whitelisted_handle' | 'muted_handle';
}

/**
 * Evaluates a Laya `PredictionResult<LockInQuestions>` against current user settings.
 */
export function evaluatePostDecision(
  prediction: PredictionResult<LockInQuestions>,
  settings: LockInSettings,
): PostDecision {
  const catAns = prediction.answers.category;
  const noulAns = prediction.answers.is_worth_reading;
  const scoreAns = prediction.answers.density;

  const categoryById = new Map<string, CategoryConfig>();
  for (const cat of settings.categories) {
    categoryById.set(cat.id, cat);
  }

  let allowedMass = 0;
  const ranked: CategoryProbItem[] = [];

  for (const [id, prob] of Object.entries(catAns.probabilities)) {
    const rawCfg = categoryById.get(id);
    const isShow = rawCfg ? getCategoryAction(rawCfg) === 'show' : false;
    const cfg: CategoryConfig = rawCfg
      ? { ...rawCfg, enabled: isShow, action: getCategoryAction(rawCfg) }
      : {
          id,
          label: id,
          icon: '🏷️',
          enabled: false,
          action: 'collapse',
          description: '',
        };
    if (isShow) {
      allowedMass += prob;
    }
    ranked.push({
      id: cfg.id,
      label: cfg.label,
      icon: cfg.icon,
      enabled: isShow,
      probability: prob,
    });
  }

  ranked.sort((a, b) => b.probability - a.probability);

  const optionCount = Math.max(1, Object.keys(catAns.probabilities).length);
  const abstained = Boolean(catAns.low_confidence || catAns.abstention === 'abstained');
  const isNearUniform = catAns.answer_confidence <= 1 / optionCount + 0.05;

  const rawWinner = categoryById.get(catAns.choice);
  const winningCategory: CategoryConfig =
    abstained && isNearUniform
      ? {
          id: 'unclassified',
          label: 'Low Signal / Unmatched',
          icon: '•',
          enabled: false,
          action: 'collapse',
          description: 'No strong topical match',
        }
      : rawWinner
        ? {
            ...rawWinner,
            action: getCategoryAction(rawWinner),
            enabled: getCategoryAction(rawWinner) === 'show',
          }
        : {
            id: catAns.choice,
            label: catAns.choice,
            icon: '🏷️',
            enabled: false,
            action: 'collapse',
            description: '',
          };

  const normalizedDensity = Math.min(1, Math.max(0, (scoreAns.expected_score - 1) / 4));
  const { categoryWeight, noulWeight, densityWeight } = settings.weights;
  const totalWeight = Math.max(1e-6, categoryWeight + noulWeight + densityWeight);

  const lockInScore =
    (categoryWeight * allowedMass +
      noulWeight * noulAns.yes_prob +
      densityWeight * normalizedDensity) /
    totalWeight;

  let verdict: PostVerdict;
  // Topic uncertainty is not necessarily routing uncertainty: AI/tech/hiring
  // can share probability while all three are selected by the user.
  const selectedTopicRescue = allowedMass >= Math.max(0.55, settings.minConfidence) &&
    lockInScore >= settings.lockInThreshold &&
    (winningCategory.enabled || allowedMass >= 0.8);
  if (selectedTopicRescue) {
    verdict = 'keep';
  } else if (abstained) {
    // Low confidence / high uncertainty -> borderline handling
    verdict = settings.borderlineBehavior === 'keep_uncertain' ? 'borderline' : 'filter';
  } else if (winningCategory.enabled && lockInScore >= settings.lockInThreshold) {
    verdict = 'keep';
  } else if (allowedMass >= 0.55 && lockInScore >= settings.lockInThreshold * 0.92) {
    // Multi-signal rescue when probability splits cleanly across two allowed categories
    verdict = 'keep';
  } else {
    verdict = 'filter';
  }

  return {
    verdict,
    winningCategory,
    answerConfidence: catAns.answer_confidence,
    entropyConfidence: catAns.confidence,
    signalProbability: noulAns.yes_prob,
    expectedDensity: scoreAns.expected_score,
    lockInScore,
    allowedMass,
    abstained,
    topCategories: ranked.slice(0, 3),
    routing: prediction.routing,
    latencyMs: prediction.latencyMs,
  };
}

/**
 * Generates an instant 0ms synthetic decision for fast-path rules (Ads, Whitelist, Mute)
 * without touching the neural/reflex model.
 */
export function createFastPathDecision(
  reason: 'promoted_ad' | 'whitelisted_handle' | 'muted_handle',
  multilingual: boolean,
): PostDecision {
  const isWhitelist = reason === 'whitelisted_handle';
  const labelMap = {
    promoted_ad: { id: 'promo_spam', label: 'Promoted Ad', icon: '💸', enabled: false },
    whitelisted_handle: { id: 'whitelist', label: 'Whitelisted', icon: '⭐', enabled: true },
    muted_handle: { id: 'muted', label: 'Muted Handle', icon: '🔇', enabled: false },
  }[reason];

  return {
    verdict: isWhitelist ? 'keep' : 'filter',
    winningCategory: { ...labelMap, description: 'Fast-path deterministic rule' },
    answerConfidence: 1.0,
    entropyConfidence: 1.0,
    signalProbability: isWhitelist ? 1.0 : 0.0,
    expectedDensity: isWhitelist ? 5.0 : 1.0,
    lockInScore: isWhitelist ? 1.0 : 0.0,
    allowedMass: isWhitelist ? 1.0 : 0.0,
    abstained: false,
    topCategories: [
      {
        id: labelMap.id,
        label: labelMap.label,
        icon: labelMap.icon,
        enabled: labelMap.enabled,
        probability: 1.0,
      },
    ],
    routing: {
      detectedLang: 'en',
      script: 'Latin',
      selectedCheckpoint: multilingual ? 'multilingual' : 'english',
      reason: `0ms Fast-Path (${reason})`,
    },
    latencyMs: 0.01,
    fastPathReason: reason,
  };
}
