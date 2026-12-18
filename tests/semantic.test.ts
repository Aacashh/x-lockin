import { describe, expect, it } from 'vitest';
import { decide, forInterests, literalTopic, modelInput, topicTexts } from '../src/shared/semantic';

const calibration = { hide: .62, keep: .55, collapse: { relaxed: .2, balanced: .3, strict: .4 }, feedbackSimilarity: .8 };
describe('Semantic filter policy', () => {
  it('uses plain-label calibration only for the model and single interest it was measured on', () => {
    const config = { ...calibration, plainCollapse: { relaxed: .15, balanced: .19, strict: .3 } };
    const plain = { label: 'tech and AI', hints: '' };
    expect(forInterests(config, [plain]).collapse).toBe(config.plainCollapse);
    expect(forInterests(config, [{ ...plain, hints: 'robotics' }])).toBe(config);
    expect(forInterests(config, [plain, { label: 'music', hints: '' }])).toBe(config);
    expect(forInterests(calibration, [plain])).toBe(calibration);
  });
  it('matches complete topic names and singular forms without matching substrings or partial labels', () => {
    const topics = [{ label: 'Movies', hints: 'film' }, { label: 'AI research', hints: 'GPUs' }];
    expect(literalTopic('Best #MOVIE ever', topics)).toBe(topics[0]);
    expect(literalTopic('Moviegoers paid for film tickets with AI', topics)).toBeUndefined();
    expect(literalTopic('Training on a GPU', topics, true)).toBe(topics[1]);
    expect(literalTopic('I paid today', [{ label: 'AI', hints: '' }])).toBeUndefined();
  });
  it('retains the original topic and bounds the number of extra vectors for long lists', () => {
    const topic = { label: 'Research', hints: 'papers, benchmarks, inference, models, GPUs, training' };
    expect(topicTexts(topic)).toEqual(['Research. ' + topic.hints, 'papers, benchmarks', 'inference, models', 'GPUs, training']);
    expect(topicTexts({ ...topic, hints: 'word,'.repeat(50) })).toHaveLength(2);
    expect(topicTexts({ ...topic, hints: Array.from({ length: 50 }, (_, i) => `word${i}`).join(',') })).toHaveLength(6);
  });
  it('matches each plain interest independently while preserving compound phrases', () => {
    const topic = { label: 'tech and AI', hints: '' };
    expect(topicTexts(topic)).toEqual(expect.arrayContaining(['tech and AI', 'tech', 'AI',
      expect.stringContaining('software engineering'), expect.stringContaining('machine learning')]));
    expect(topicTexts({ label: 'AI', hints: 'education' })).toEqual(['AI. education']);
    expect(topicTexts({ label: 'CI/CD', hints: '' })).toEqual(['CI/CD']);
    expect(literalTopic('New AI model released', [topic], true)).toBe(topic);
    expect(literalTopic('A tech startup launched', [topic], true)).toBe(topic);
    expect(literalTopic('A paid holiday in Spain', [topic], true)).toBeUndefined();
    expect(topicTexts({ label: 'AI research', hints: '' })).toEqual(['AI research']);
    expect(topicTexts({ label: 'climate, energy and economics', hints: '' }))
      .toEqual(['climate, energy and economics', 'climate', 'energy', 'economics']);
  });
  it('uses community hints for short titles without turning longer posts into subreddit matches', () => {
    const text = 'The singer announced a summer concert tour and released a new music video for her latest album.';
    expect(modelInput({ text, subreddit: 'r/chess' })).toEqual({ text, primary: text });
    expect(modelInput({ text: 'How do I practice openings?', subreddit: 'r/chess' }).text)
      .toBe('How do I practice openings? chess');
  });
  it('honors strong hide rules ahead of keep topics and explicit feedback', () => {
    const decision = decide({ keep: { label: 'Sport', score: .9 }, hide: { label: 'Rumors', score: .8 },
      feedback: { label: 'more', score: 1 } }, 'relaxed', calibration);
    expect(decision).toMatchObject({ verdict: 'filter', reason: 'hidden_topic' });
  });
  it('keeps unmatched posts in hide-only mode', () => {
    expect(decide({ keep: undefined, hide: { label: 'Rumors', score: .1 }, feedback: { label: 'less', score: 1 } }, 'strict', calibration).verdict).toBe('keep');
  });
  it('applies feedback to close calls only and distinguishes strengths', () => {
    const scores = { keep: { label: 'Sport', score: .32 }, hide: undefined, feedback: undefined };
    expect(decide(scores, 'balanced', calibration).verdict).toBe('borderline');
    expect(decide(scores, 'strict', calibration).verdict).toBe('filter');
    expect(decide({ ...scores, feedback: { label: 'less', score: .9 } }, 'balanced', calibration).verdict).toBe('filter');
    expect(decide({ ...scores, keep: { label: 'Sport', score: .6 }, feedback: { label: 'less', score: .95 } }, 'balanced', calibration).verdict).toBe('keep');
  });
  it('avoids recategorizing posts when timestamps or reactions change', () => {
    const post = { text: 'New modeling results', author: 'Ada 3h', engagement_ratios: 'likes:10' };
    expect(modelInput(post)).toEqual(modelInput({ ...post, author: 'Ada 4h', engagement_ratios: 'likes:15' }));
  });
});
