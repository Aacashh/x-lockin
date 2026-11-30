import { describe, expect, it } from 'vitest';
import {
  answerConfidence,
  applyAbstentionGate,
  LayaEngine,
  normalizedEntropyConfidence,
  softmax,
} from '../src/laya';
import { buildQuestionsFromSettings, DEFAULT_SETTINGS } from '../src/shared/defaults';

describe('Laya Math & Calibration', () => {
  it('computes calibrated softmax and Shannon entropy boundaries', () => {
    const uniform = [0.25, 0.25, 0.25, 0.25];
    expect(normalizedEntropyConfidence(uniform)).toBeCloseTo(0, 5);
    expect(answerConfidence(uniform)).toBeCloseTo(0.25, 5);

    const peaked = [1, 0, 0, 0];
    expect(normalizedEntropyConfidence(peaked)).toBeCloseTo(1, 5);
    expect(answerConfidence(peaked)).toBeCloseTo(1, 5);

    const probs = softmax([3.0, 1.0, 0.0], 1.0);
    const sum = probs.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1.0, 6);
    expect(probs[0]).toBeGreaterThan(probs[1]);
  });

  it('omits abstention keys when minConfidence is unset and emits them when set', () => {
    const ungated = applyAbstentionGate(0.45, undefined, 8);
    expect(Object.keys(ungated)).toEqual([]);

    const abstained = applyAbstentionGate(0.45, 0.7, 8);
    expect(abstained).toEqual({
      abstention: 'abstained',
      abstention_threshold: 0.7,
      low_confidence: true,
    });

    const passed = applyAbstentionGate(0.85, { '8': 0.6 }, 8);
    expect(passed).toEqual({
      abstention_threshold: 0.6,
      low_confidence: false,
    });
  });
});

describe('Neural-only engine facade', () => {
  it('never substitutes keyword rules when the neural worker is unavailable', async () => {
    const engine = new LayaEngine();
    expect(engine.getOnnxStatus().state).toBe('unloaded');
    await expect(engine.predict('OpenAI releases a new model', buildQuestionsFromSettings(DEFAULT_SETTINGS))).rejects.toThrow('dedicated model worker');
  });
});
