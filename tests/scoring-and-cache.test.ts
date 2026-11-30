import { describe, expect, it } from 'vitest';
import { predictionFixture } from './prediction-fixture';
import { computeSettingsFingerprint, LRUCache } from '../src/shared/cache';
import { buildQuestionsFromSettings, DEFAULT_SETTINGS } from '../src/shared/defaults';
import { createFastPathDecision, evaluatePostDecision } from '../src/shared/scoring';

describe('Multi-Head Scoring Fusion & Fast-Path', () => {

  it('keeps science when explicitly selected and filters low-signal memes', async () => {
    const sciPred = predictionFixture('science_research');
    const sciDecision = evaluatePostDecision(sciPred, {
      ...DEFAULT_SETTINGS,
      categories: DEFAULT_SETTINGS.categories.map((cat) => cat.id === 'science_research' ? { ...cat, enabled: true, action: 'show' } : cat),
    });
    expect(sciDecision.verdict).toBe('keep');
    expect(sciDecision.winningCategory.id).toBe('science_research');
    expect(sciDecision.topCategories).toHaveLength(3);

    const memePred = predictionFixture('memes_shitposts', { memes_shitposts: .98, ai_ml: .01, tech_software: .01 });
    const memeDecision = evaluatePostDecision(memePred, DEFAULT_SETTINGS);
    expect(memeDecision.verdict).toBe('filter');
  });

  it('marks low-confidence predictions as borderline when keep_uncertain is configured', async () => {
    const ambiguous = predictionFixture('ai_ml', { ai_ml: .4, tech_software: .25, memes_shitposts: .35 }, true);
    const decision = evaluatePostDecision(ambiguous, {
      ...DEFAULT_SETTINGS,
      minConfidence: 0.92,
      borderlineBehavior: 'keep_uncertain',
    });
    expect(decision.abstained).toBe(true);
    expect(decision.verdict).toBe('borderline');
  });

  it('keeps a neural result split across several selected topics when their combined probability is strong', () => {
    const prediction = predictionFixture('career_opportunities', { career_opportunities: .48, ai_ml: .2, tech_software: .18, memes_shitposts: .14 }, true);
    expect(evaluatePostDecision(prediction, DEFAULT_SETTINGS).verdict).toBe('keep');
  });

  it('generates 0ms fast-path decisions for ads and whitelisted handles', () => {
    const ad = createFastPathDecision('promoted_ad', false);
    expect(ad.verdict).toBe('filter');
    expect(ad.fastPathReason).toBe('promoted_ad');

    const wl = createFastPathDecision('whitelisted_handle', true);
    expect(wl.verdict).toBe('keep');
    expect(wl.routing.selectedCheckpoint).toBe('multilingual');
  });

  it('excludes categories marked as "off" from buildQuestionsFromSettings and labels uniform abstentions cleanly', async () => {
    const customSettings = {
      ...DEFAULT_SETTINGS,
      categories: DEFAULT_SETTINGS.categories.map((cat) =>
        cat.id === 'promo_spam' ? { ...cat, action: 'off' as const, enabled: false } : cat,
      ),
    };
    const customQ = buildQuestionsFromSettings(customSettings);
    const choiceKeys = Object.keys(customQ.category.choices);
    expect(choiceKeys).not.toContain('promo_spam');
    expect(choiceKeys).toContain('ai_ml');

    const neutral = predictionFixture('ai_ml', { ai_ml: .25, tech_software: .25, memes_shitposts: .25, science_research: .25 }, true);
    const decision = evaluatePostDecision(neutral, customSettings);
    expect(decision.abstained).toBe(true);
    expect(decision.winningCategory.id).toBe('unclassified');
    expect(decision.winningCategory.label).toBe('Low Signal / Unmatched');
  });
});

describe('LRUCache & Settings Fingerprint', () => {
  it('evicts the least recently used entry when capacity is reached', () => {
    const cache = new LRUCache<string, number>(2);
    cache.set('a', 1);
    cache.set('b', 2);
    // Access 'a' to make 'b' the least recently used
    expect(cache.get('a')).toBe(1);
    cache.set('c', 3);

    expect(cache.has('a')).toBe(true);
    expect(cache.has('b')).toBe(false);
    expect(cache.has('c')).toBe(true);
  });

  it('changes fingerprint when settings mutate', () => {
    const fp1 = computeSettingsFingerprint({ multilingual: false, threshold: 0.56 });
    const fp2 = computeSettingsFingerprint({ multilingual: true, threshold: 0.56 });
    expect(fp1).not.toBe(fp2);
  });
});
