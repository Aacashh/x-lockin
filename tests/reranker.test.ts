import { expect, it, vi } from 'vitest';
import { WordPiece } from '../src/offscreen/encoder';

it('packs query and post as separate WordPiece segments within the inference budget', () => {
  const vocab = { '[UNK]': 100, '[CLS]': 101, '[SEP]': 102, tech: 11, software: 12, update: 13 };
  const tokenizer = new WordPiece({ model: { type: 'WordPiece', vocab, unk_token: '[UNK]' } });
  expect(tokenizer.pair('Tech', 'Software update today', 6)).toEqual({
    ids: [101, 11, 102, 12, 13, 102], types: [0, 0, 0, 1, 1, 1],
  });
});

it('uses the pilot only for a plain Balanced keep query and preserves explicit hides', async () => {
  const relevance = vi.fn().mockResolvedValueOnce(-2).mockResolvedValueOnce(1);
  const encode = vi.fn(async () => new Float32Array([1, 0]));
  const model = { relevance, encode, config: { reranker: { threshold: -1.6 },
    calibration: { keep: .55, hide: .5, collapse: { balanced: .3 }, feedbackSimilarity: .8 } } };
  vi.spyOn((await import('../src/offscreen/encoder')).Encoder, 'load').mockResolvedValue(model as never);
  const postMessage = vi.fn();
  const scope = { location: { href: 'chrome-extension://test/assets/cpu-worker.js' }, postMessage,
    onmessage: undefined as undefined | ((data: unknown) => void) };
  vi.stubGlobal('self', scope);
  try {
    await import('../src/offscreen/cpu-worker');
    const topics = [{ label: 'tech and AI', hints: '' }];
    const run = (noiseTopics: typeof topics) => new Promise((resolve) => {
      postMessage.mockImplementationOnce(({ result }) => resolve(result.decisions));
      scope.onmessage!({ data: { id: 'pilot', job: { kind: 'classify', texts: ['AI wrote my menu', 'New GPU'],
        rules: { topics, noiseTopics }, strength: 'balanced', examples: [] } } });
    });
    expect(await run([])).toMatchObject([{ verdict: 'filter' }, { verdict: 'keep' }]);
    expect(encode).not.toHaveBeenCalled();
    expect(await run([{ label: 'sports', hints: '' }])).toMatchObject([{ reason: 'hidden_topic' }, { reason: 'hidden_topic' }]);
    expect(relevance).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});
