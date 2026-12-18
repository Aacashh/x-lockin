import { afterEach, expect, it, vi } from 'vitest';
import type { CpuJob, CpuResult } from '../src/offscreen/cpu-protocol';

const { encode, load } = vi.hoisted(() => ({
  encode: vi.fn(async (text: string) => new Float32Array(text.startsWith('Chess') ? [1, 0] : [0, 1])),
  load: vi.fn(),
}));
vi.mock('../src/offscreen/encoder', () => ({ Encoder: { load } }));

afterEach(() => vi.unstubAllGlobals());

it('reuses topic and post vectors while scoring new rules and preserving skipped rows', async () => {
  load.mockResolvedValue({ encode, config: { calibration: {
    keep: .55, hide: .45, collapse: { balanced: .38 }, feedbackSimilarity: .8,
  } } });
  const postMessage = vi.fn();
  const scope = {
    location: { href: 'chrome-extension://test/assets/cpu-worker.js' }, postMessage,
    onmessage: undefined as undefined | ((event: { data: { job: CpuJob; id: string } }) => void),
  };
  vi.stubGlobal('self', scope);
  await import('../src/offscreen/cpu-worker');
  async function run(job: CpuJob): Promise<CpuResult> {
    return new Promise((resolve) => {
      postMessage.mockImplementationOnce(({ result }) => resolve(result));
      scope.onmessage!({ data: { id: 'job', job } });
    });
  }
  const text = 'Chess tournament results';
  const topics = [{ label: 'Chess', hints: 'opening   moves' }];
  const job: CpuJob = { kind: 'classify', texts: [text, null, text], rules: { topics, noiseTopics: [] },
    examples: [], strength: 'balanced' };
  expect(await run(job)).toMatchObject({ decisions: [{ verdict: 'keep' }, null, { verdict: 'keep' }] });
  expect(await run({ ...job, rules: { topics: [], noiseTopics: topics } }))
    .toMatchObject({ decisions: [{ verdict: 'filter' }, null, { verdict: 'filter' }] });
  expect(await run({ kind: 'embed', text })).toMatchObject({ vector: [1, 0] });
  expect(encode.mock.calls).toEqual([['Chess. opening moves'], [text]]);
  expect(load).toHaveBeenCalledOnce();
});
