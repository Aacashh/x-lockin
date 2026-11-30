import type { PredictionResult } from '../src/laya/types';
import type { LockInQuestions } from '../src/shared/defaults';
export function predictionFixture(choice = 'ai_ml', probabilities: Record<string, number> = { [choice]: .95, tech_software: .03, memes_shitposts: .02 }, abstained = false): PredictionResult<LockInQuestions> {
  return {
    model: 'typed-decisions', backend: 'onnx-wasm', routing: { detectedLang: 'en', script: 'Latin', selectedCheckpoint: 'typed-decisions', reason: 'Synthetic neural-output fixture for deterministic scoring tests' },
    answers: {
      category: { type: 'choice', choice, probabilities, answer_confidence: Math.max(...Object.values(probabilities)), confidence: .8, low_confidence: abstained },
      is_worth_reading: { type: 'noul', answer: 'yes', yes_prob: .9, no_prob: .1, probabilities: { yes: .9, no: .1 }, answer_confidence: .9 },
      density: { type: 'score', choice: '4', numeric_score: 4, expected_score: 4.3, probabilities: { '4': .7, '5': .3 }, confidence: .8, answer_confidence: .7 },
    }, usage: { stateTokens: 20, promptTokens: 80, totalTokens: 100, truncated: false }, latencyMs: 100,
  };
}
