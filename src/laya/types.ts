/**
 * @fileoverview Core TypeScript types and error hierarchy for the Laya System 1
 * Decision Engine SDK (`laya-client` / `laya-ts` contract).
 *
 * INTERVIEW ARCHITECTURE NOTE:
 * Unlike autoregressive LLMs that generate free-form tokens one by one, Laya is
 * a non-autoregressive "System 1" decision model. It takes:
 *   1. A `state` (text or structured object serialized deterministically)
 *   2. A dictionary of typed `questions` (`choice`, `score`, `noul` yes/no)
 * And returns calibrated probability distributions in a single forward pass.
 */

/**
 * Input context passed to Laya. Can be raw text or a structured key-value object
 * (e.g., extracted tweet fields like `{ author, text, quoted_text, external_link }`).
 */
export type StateInput = string | Record<string, unknown>;

/**
 * Choice descriptions map: keys are choice labels, values are optional natural-language
 * descriptions (`null` when passed as an array of labels and normalized).
 */
export type ChoiceMap = Record<string, string | null>;

/**
 * Picks exactly one categorical label from `choices` and returns the full
 * probability distribution + calibrated confidence metrics.
 */
export interface ChoiceQuestion {
  readonly type: 'choice';
  readonly instructions: string;
  readonly choices: readonly string[] | ChoiceMap;
}

/**
 * Evaluates input against an ordered numeric rubric (e.g., '1'..'5').
 * Returns both the discrete argmax choice and the continuous expected score.
 */
export interface ScoreQuestion {
  readonly type: 'score';
  readonly instructions: string;
  readonly choices: ChoiceMap;
}

/**
 * Binary Yes/No decision ("noul" primitive in Laya).
 * Returns calibrated P(yes) and P(no).
 */
export interface NoulQuestion {
  readonly type: 'noul';
  readonly instructions: string;
}

export type QuestionSchema = ChoiceQuestion | ScoreQuestion | NoulQuestion;

export type QuestionsMap = Record<string, QuestionSchema>;

/**
 * Optional abstention metadata emitted ONLY when `minConfidence` is supplied.
 */
export interface AbstentionMetadata {
  readonly abstention?: 'abstained';
  readonly abstention_threshold?: number;
  readonly low_confidence?: boolean;
}

export interface ChoiceAnswer<K extends string = string> extends AbstentionMetadata {
  readonly type: 'choice';
  /** Argmax winning label from the question's choices. */
  readonly choice: K;
  /** Calibrated softmax distribution over every candidate choice. */
  readonly probabilities: Record<K, number>;
  /**
   * Normalized Shannon entropy confidence: `1 - H(p) / ln(k)` in `[0, 1]`.
   * Measures how concentrated the distribution is across all `k` choices.
   */
  readonly confidence: number;
  /**
   * Calibrated probability mass of the winning answer: `max(p)` in `[0, 1]`.
   * Used for temperature-scaled calibration and `minConfidence` abstention gating.
   */
  readonly answer_confidence: number;
}

export interface ScoreAnswer extends AbstentionMetadata {
  readonly type: 'score';
  /** Argmax rubric bucket (e.g., `'4'`). */
  readonly choice: string;
  /** Numeric form of the winning rubric bucket. */
  readonly numeric_score: number;
  /** Continuous expectation: `sum(s_i * P(s_i))`. */
  readonly expected_score: number;
  /** Calibrated softmax distribution over rubric scores. */
  readonly probabilities: Record<string, number>;
  /** Normalized Shannon entropy confidence: `1 - H(p) / ln(k)`. */
  readonly confidence: number;
  /** Winning bucket probability: `max(p)`. */
  readonly answer_confidence: number;
}

export interface NoulAnswer extends AbstentionMetadata {
  readonly type: 'noul';
  /** Binary decision (`'yes'` if `yes_prob >= 0.5`). */
  readonly answer: 'yes' | 'no';
  readonly yes_prob: number;
  readonly no_prob: number;
  readonly probabilities: {
    readonly yes: number;
    readonly no: number;
  };
  /** For `noul`, `confidence` equals `max(p, 1 - p)` (optional per SDK contract). */
  readonly confidence?: number;
  /** `max(yes_prob, no_prob)`. */
  readonly answer_confidence: number;
}

/**
 * Type-level inference mapping each question definition to its exact answer shape,
 * preserving literal choice keys where provided.
 */
export type AnswerForQuestion<Q extends QuestionSchema> =
  Q extends ChoiceQuestion
    ? Q['choices'] extends readonly (infer L extends string)[]
      ? ChoiceAnswer<L>
      : Q['choices'] extends Record<infer L extends string, string | null>
        ? ChoiceAnswer<L>
        : ChoiceAnswer<string>
    : Q extends ScoreQuestion
      ? ScoreAnswer
      : Q extends NoulQuestion
        ? NoulAnswer
        : never;

export type AnswersForQuestions<Q extends QuestionsMap> = {
  [K in keyof Q]: AnswerForQuestion<Q[K]>;
};

export type ModelPreset = 'english' | 'multilingual' | 'typed-decisions';
export type InferenceBackend = 'unloaded' | 'reflex' | 'onnx-webgpu' | 'onnx-wasm';

export interface RoutingDiagnostics {
  readonly detectedLang: string;
  readonly script: string;
  readonly selectedCheckpoint: ModelPreset;
  readonly reason: string;
}

export interface TokenUsage {
  readonly stateTokens: number;
  readonly promptTokens: number;
  readonly totalTokens: number;
  readonly truncated: boolean;
}

export interface PredictionResult<Q extends QuestionsMap = QuestionsMap> {
  readonly model: ModelPreset;
  readonly backend: InferenceBackend;
  readonly answers: AnswersForQuestions<Q>;
  readonly routing: RoutingDiagnostics;
  readonly usage: TokenUsage;
  readonly latencyMs: number;
}

export interface BatchPredictionResult<Q extends QuestionsMap = QuestionsMap> {
  readonly model: ModelPreset;
  readonly backend: InferenceBackend;
  /** Ordered 1-to-1 with the input `states` array, even when `sortByLength: true`. */
  readonly results: PredictionResult<Q>[];
  readonly total_usage: TokenUsage;
  readonly latencyMs: number;
}

/**
 * Abstention threshold can be a single scalar in `[0, 1]` or a per-option-count map
 * (e.g., `{ "2": 0.75, "8": 0.55 }`) since larger option spaces have lower base max(p).
 */
export type MinConfidenceThreshold = number | Record<string, number>;

export interface PredictOptions {
  /** Override automatic language routing (e.g., force `'multilingual'` or `'english'`). */
  readonly model?: ModelPreset;
  /** Enable multilingual checkpoint routing across 100+ languages. */
  readonly multilingual?: boolean;
  /** Optional abstention gate threshold in `[0, 1]`. */
  readonly minConfidence?: MinConfidenceThreshold;
  /** Optional language hint (ISO 639-1 code). */
  readonly lang?: string;
  /** Max token budget for serialized state text (default: 512). */
  readonly maxLen?: number;
  /** AbortSignal to cancel pending offscreen/worker work if user scrolls past. */
  readonly signal?: AbortSignal;
}

export interface BatchPredictOptions extends PredictOptions {
  /** Max states per forward pass (default: 8). */
  readonly batchSize?: number;
  /**
   * Sort states by length before batching to minimize padding waste in ONNX/Transformers,
   * then restore original caller array indices on return.
   */
  readonly sortByLength?: boolean;
}

// ============================================================================
// Typed Error Hierarchy (mirrors `docs/typescript-sdk.md`)
// ============================================================================

export class LayaError extends Error {
  constructor(message: string, public readonly code: string = 'LAYA_ERROR') {
    super(message);
    this.name = 'LayaError';
  }
}

export class LayaValidationError extends LayaError {
  constructor(message: string) {
    super(message, 'LAYA_VALIDATION_ERROR');
    this.name = 'LayaValidationError';
  }
}

export class LayaAbortError extends LayaError {
  constructor(message: string = 'Prediction aborted by caller') {
    super(message, 'LAYA_ABORT_ERROR');
    this.name = 'LayaAbortError';
  }
}

export class LayaRuntimeError extends LayaError {
  constructor(message: string, public readonly index?: number) {
    super(message, 'LAYA_RUNTIME_ERROR');
    this.name = 'LayaRuntimeError';
  }
}
