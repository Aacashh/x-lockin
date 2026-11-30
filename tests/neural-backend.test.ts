import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OnnxLayaBackend } from '../src/laya/onnx-backend';
import { MODEL_BASE_URL } from '../src/laya/model-spec';
import { buildQuestionsFromSettings, DEFAULT_SETTINGS } from '../src/shared/defaults';
import { ModelAssetStore } from '../src/laya/model-assets';

function bytes(name: string): ArrayBuffer {
  const data = readFileSync(new URL(`../vendor/laya-ts/model-${name}`, import.meta.url));
  return Uint8Array.from(data).buffer;
}
class Tensor {
  dispose = vi.fn();
  constructor(readonly type: string, readonly data: Float32Array | BigInt64Array | Uint8Array, readonly dims: number[]) {}
}
function fakeBackend(options: { failHead?: boolean; delayEncoder?: Promise<void>; onStatus?: ReturnType<typeof vi.fn>; preferWasm?: boolean; failGpuCreate?: boolean } = {}) {
  const encoderRelease = vi.fn(async () => {}), headRelease = vi.fn(async () => {});
  const tensors: Tensor[] = [];
  const headRun = vi.fn(async (feeds) => {
    expect(feeds.hidden_states).toBeInstanceOf(Tensor);
    expect(feeds.attention_mask.dims).toEqual([feeds.qtype.dims[0], feeds.hidden_states.dims[1]]);
    const n = feeds.qtype.dims[0], k = feeds.marker_pos.dims[1];
    const logits = new Float32Array(n * k).fill(-7);
    for (let row = 0; row < n; row++) {
      const type = Number(feeds.qtype.data[row]);
      logits[row * k + (type === 0 ? 0 : type === 1 ? 4 : 1)] = 7;
    }
    const output = { logits: new Tensor('float32', logits, [n, k]), act_logits: new Tensor('float32', new Float32Array(n * 2).fill(1), [n, 2]) };
    tensors.push(...Object.values(output));
    return output;
  });
  const encoderRun = vi.fn(async (feeds) => {
    // Real checkpoint token IDs, never the former whitespace hash tokenizer.
    expect(Number(feeds.input_ids.data[0])).toBe(50281);
    const hidden = new Tensor('float32', new Float32Array(feeds.input_ids.dims[0] * feeds.input_ids.dims[1]), [...feeds.input_ids.dims, 1]);
    tensors.push(hidden);
    return { last_hidden_state: hidden };
  });
  const create = vi.fn(async (_graph, config) => {
    if (options.failGpuCreate && config.executionProviders[0] === 'webgpu') throw new Error('GPU unavailable');
    if (config.externalData[0].path.startsWith('encoder')) {
      await options.delayEncoder;
      return { run: encoderRun, release: encoderRelease };
    }
    if (options.failHead) throw new Error('Head initialization failed');
    return { run: headRun, release: headRelease };
  });
  const runtime = { env: { wasm: {} }, InferenceSession: { create }, Tensor };
  const assets = { read: vi.fn(async (file: string) => file.endsWith('.json') ? bytes(file) : new Uint8Array([1]).buffer) };
  const backend = new OnnxLayaBackend({ assets, preferWasm: options.preferWasm ?? true, runtimeBaseUrl: 'https://extension.test/ort/', runtimeLoader: vi.fn(async () => runtime as unknown as typeof import('onnxruntime-web/webgpu')), onStatus: options.onStatus });
  return { backend, create, assets, encoderRun, headRun, tensors, encoderRelease, headRelease, runtime };
}
afterEach(() => vi.unstubAllGlobals());
describe('Actual SDK neural pipeline with a deterministic ONNX boundary', () => {
  it('runs the real tokenizer, encoder/head feeds and SDK decoder for all three question types', async () => {
    const test = fakeBackend();
    expect(test.create).not.toHaveBeenCalled();
    const output = await test.backend.predictBatch(['OpenAI published a new research paper'], buildQuestionsFromSettings(DEFAULT_SETTINGS), { minConfidence: .62 });
    expect(output.backend).toBe('onnx-wasm');
    expect(output.results[0].answers.category.choice).toBe('ai_ml');
    expect(output.results[0].answers.is_worth_reading.yes_prob).toBeGreaterThan(.9);
    expect(output.results[0].answers.density.expected_score).toBeGreaterThan(4.9);
    expect(test.encoderRun).toHaveBeenCalledTimes(1);
    expect(test.headRun).toHaveBeenCalledTimes(1);
    expect(test.tensors.every((tensor) => tensor.dispose.mock.calls.length === 1)).toBe(true);
    await test.backend.dispose();
    expect(test.encoderRelease).toHaveBeenCalledTimes(1);
    expect(test.headRelease).toHaveBeenCalledTimes(1);
    expect(test.backend.getStatus().state).toBe('unloaded');
  });
  it('shares concurrent initialization and loads the external encoder/head weights', async () => {
    const test = fakeBackend();
    await Promise.all([test.backend.loadFromUrl(MODEL_BASE_URL), test.backend.loadFromUrl(MODEL_BASE_URL)]);
    expect(test.create).toHaveBeenCalledTimes(2);
    expect(test.assets.read.mock.calls.map(([file]) => file).sort()).toEqual(['encoder.onnx', 'encoder.onnx.data', 'head.onnx', 'head.onnx.data', 'rl_agent_config.json', 'tokenizer.json']);
    await test.backend.dispose();
  });
  it('releases a partially initialized encoder when head creation fails, and does not repeatedly retry', async () => {
    const test = fakeBackend({ failHead: true });
    await expect(test.backend.loadFromUrl(MODEL_BASE_URL)).rejects.toThrow('Head initialization failed');
    expect(test.encoderRelease).toHaveBeenCalledTimes(1);
    const count = test.create.mock.calls.length;
    await expect(test.backend.loadFromUrl(MODEL_BASE_URL)).rejects.toThrow('Head initialization failed');
    expect(test.create).toHaveBeenCalledTimes(count);
  });
  it('releases an encoder whose initialization finishes after disposal', async () => {
    let finish!: () => void;
    const test = fakeBackend({ delayEncoder: new Promise<void>((resolve) => { finish = resolve; }) });
    const loading = test.backend.loadFromUrl(MODEL_BASE_URL);
    const rejected = expect(loading).rejects.toThrow();
    await vi.waitFor(() => expect(test.create).toHaveBeenCalledTimes(1));
    await test.backend.dispose();
    finish();
    await rejected;
    expect(test.encoderRelease).toHaveBeenCalledTimes(1);
    expect(test.backend.getStatus().state).toBe('unloaded');
  });
  it('falls back to WASM if hardware WebGPU session creation fails', async () => {
    vi.stubGlobal('navigator', { gpu: { requestAdapter: vi.fn(async () => ({ info: { description: 'Hardware GPU' } })) } });
    const test = fakeBackend({ preferWasm: false, failGpuCreate: true });
    await test.backend.loadFromUrl(MODEL_BASE_URL);
    expect(test.create).toHaveBeenCalledTimes(3);
    expect(test.backend.getStatus().activeProvider).toBe('onnx-wasm');
    await test.backend.dispose();
  });
  it('avoids software WebGPU adapters instead of reporting them as hardware acceleration', async () => {
    vi.stubGlobal('navigator', { gpu: { requestAdapter: vi.fn(async () => ({ info: { description: 'SwiftShader software adapter' } })) } });
    const test = fakeBackend({ preferWasm: false });
    await test.backend.loadFromUrl(MODEL_BASE_URL);
    expect(test.create.mock.calls[0][1].executionProviders).toEqual(['wasm']);
    expect(test.backend.getStatus().activeProvider).toBe('onnx-wasm');
    await test.backend.dispose();
  });
  it('stops subsequent neural chunks after cancellation', async () => {
    const test = fakeBackend();
    const controller = new AbortController();
    const original = test.headRun.getMockImplementation()!;
    test.headRun.mockImplementationOnce(async (feeds) => { const output = await original(feeds); controller.abort(); return output; });
    await expect(test.backend.predictBatch(['one post', 'another post'], buildQuestionsFromSettings(DEFAULT_SETTINGS), { signal: controller.signal })).rejects.toThrow();
    expect(test.encoderRun).toHaveBeenCalledTimes(1);
    await test.backend.dispose();
  });
  it('rejects arbitrary model endpoints and aborted inference before loading', async () => {
    const test = fakeBackend();
    await expect(test.backend.loadFromUrl('https://example.com/model')).rejects.toThrow('pinned');
    const controller = new AbortController(); controller.abort();
    await expect(test.backend.predictBatch(['post'], buildQuestionsFromSettings(DEFAULT_SETTINGS), { signal: controller.signal })).rejects.toThrow();
    expect(test.create).not.toHaveBeenCalled();
  });
});

describe('Model data integrity and disk reuse', () => {
  it('serves verified cache hits without network activity', async () => {
    const config = bytes('rl_agent_config.json');
    const cache = { match: vi.fn(async () => new Response(config)), delete: vi.fn(), put: vi.fn() };
    vi.stubGlobal('caches', { open: vi.fn(async () => cache) });
    const fetcher = vi.fn();
    const store = new ModelAssetStore(vi.fn(), fetcher);
    expect((await store.read('rl_agent_config.json', new AbortController().signal)).byteLength).toBe(847);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('discards corrupted cached bytes and verifies the replacement before caching', async () => {
    const config = bytes('rl_agent_config.json');
    const corrupt = new Uint8Array(config.slice(0)); corrupt[0] ^= 1;
    const cache = { match: vi.fn(async () => new Response(corrupt)), delete: vi.fn(), put: vi.fn() };
    vi.stubGlobal('caches', { open: vi.fn(async () => cache) });
    const fetcher = vi.fn(async () => new Response(config));
    const store = new ModelAssetStore(vi.fn(), fetcher);
    await store.read('rl_agent_config.json', new AbortController().signal);
    expect(cache.delete).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(cache.put).toHaveBeenCalledTimes(1);
  });
  it('refuses a tampered network response and never puts it into CacheStorage', async () => {
    const config = new Uint8Array(bytes('rl_agent_config.json')); config[0] ^= 1;
    const cache = { match: vi.fn(async () => undefined), put: vi.fn() };
    vi.stubGlobal('caches', { open: vi.fn(async () => cache) });
    const store = new ModelAssetStore(vi.fn(), vi.fn(async () => new Response(config)));
    await expect(store.read('rl_agent_config.json', new AbortController().signal)).rejects.toThrow('SHA-256');
    expect(cache.put).not.toHaveBeenCalled();
  });
});
