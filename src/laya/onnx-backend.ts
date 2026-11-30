/** Real Laya tokenizer + typed-decision decoder with an extension-owned ONNX provider. */
import { Agent, type Batch, type Result as LayaResult, type Answer as LayaAnswer } from '../../vendor/laya-ts/runtime/agent.js';
import { encodeWithData, parseTokenizerJson } from '../../vendor/laya-ts/runtime/tokenizer.js';
import type * as Ort from 'onnxruntime-web/webgpu';
import { UNLOADED_MODEL_STATUS, type OnnxBackendAdapter, type OnnxModelStatus } from './engine';
import { applyAbstentionGate, expectedScore } from './math';
import { ModelAssetStore, type ModelFile } from './model-assets';
import { MODEL_BASE_URL, MODEL_REVISION, MODEL_TOTAL_BYTES } from './model-spec';
import type { AnswersForQuestions, BatchPredictionResult, BatchPredictOptions, PredictionResult, QuestionsMap, StateInput } from './types';

type Runtime = typeof Ort;
type Session = Ort.InferenceSession;
type Tensor = Ort.Tensor;
export interface BackendOptions {
  onStatus?: (status: OnnxModelStatus) => void;
  runtimeBaseUrl?: string;
  assets?: Pick<ModelAssetStore, 'read'>;
  runtimeLoader?: () => Promise<Runtime>;
  preferWasm?: boolean;
}

export class OnnxLayaBackend implements OnnxBackendAdapter {
  private encoder: Session | null = null;
  private head: Session | null = null;
  private agent: Agent | null = null;
  private ort: Runtime | null = null;
  private controller = new AbortController();
  private generation = 0;
  private disposed = false;
  private loading: Promise<OnnxModelStatus> | null = null;
  private status: OnnxModelStatus = { ...UNLOADED_MODEL_STATUS };
  private readonly completed = new Map<ModelFile, number>();
  private readonly assets: Pick<ModelAssetStore, 'read'>;
  constructor(private readonly options: BackendOptions = {}) {
    this.assets = options.assets ?? new ModelAssetStore((file, bytes) => {
      this.completed.set(file, bytes);
      this.update({ downloadedBytes: [...this.completed.values()].reduce((a, b) => a + b, 0) });
    });
  }
  getStatus(): OnnxModelStatus { return { ...this.status }; }
  private update(patch: Partial<OnnxModelStatus>): void {
    this.status = { ...this.status, ...patch };
    this.options.onStatus?.(this.getStatus());
  }
  private check(generation = this.generation): void {
    this.controller.signal.throwIfAborted();
    if (generation !== this.generation) throw new DOMException('Model disposed.', 'AbortError');
  }
  private async artifact(file: ModelFile): Promise<ArrayBuffer> {
    this.check();
    this.update({ stage: `Reading ${file}` });
    return await this.assets.read(file, this.controller.signal);
  }
  async loadFromUrl(baseUrl: string): Promise<OnnxModelStatus> {
    if (this.disposed) throw new Error('Model disposed. Create a new inference worker.');
    if (baseUrl.replace(/\/+$/, '') !== MODEL_BASE_URL) throw new Error('Only the pinned, verified Laya checkpoint is supported.');
    if (this.agent) return this.getStatus();
    if (this.loading) return await this.loading;
    if (this.status.state === 'error') throw new Error(this.status.errorMessage ?? 'Model unavailable. Use Retry model.');
    const task = this.initialize();
    this.loading = task;
    try { return await task; } finally { if (this.loading === task) this.loading = null; }
  }
  private async initialize(): Promise<OnnxModelStatus> {
    const generation = this.generation;
    this.update({ state: 'downloading', stage: 'Preparing Laya', activeProvider: 'unloaded', modelBaseUrl: MODEL_BASE_URL, totalBytes: MODEL_TOTAL_BYTES, downloadedBytes: 0, errorMessage: undefined });
    try {
      // Only this model worker imports ORT; popup/content/service worker stay small.
      const ort = await (this.options.runtimeLoader?.() ?? import('onnxruntime-web/webgpu'));
      this.check(generation);
      this.ort = ort;
      ort.env.wasm.numThreads = 1; // No helper pools or cross-origin isolation requirement.
      ort.env.wasm.proxy = false; // We already run in a dedicated worker.
      const base = this.options.runtimeBaseUrl ?? new URL('../ort/', globalThis.location.href).href;
      ort.env.wasm.wasmPaths = base;
      const [configBytes, tokenizerBytes] = await Promise.all([this.artifact('rl_agent_config.json'), this.artifact('tokenizer.json')]);
      this.check(generation);
      const cfg = JSON.parse(new TextDecoder().decode(configBytes)) as Record<string, unknown>;
      const tokenizer = parseTokenizerJson(JSON.parse(new TextDecoder().decode(tokenizerBytes)));
      if (!tokenizer) throw new Error('Unsupported Laya tokenizer.');
      const tok = { clsId: tokenizer.ids.cls, sepId: tokenizer.ids.sep, maskId: tokenizer.ids.mask, padId: tokenizer.ids.pad, maskToken: tokenizer.maskToken, encode: (text: string) => encodeWithData(tokenizer, text) };
      let canGpu = false;
      if (!this.options.preferWasm && typeof navigator !== 'undefined' && 'gpu' in navigator) {
        try {
          const gpu = (navigator as unknown as { gpu: { requestAdapter(options: { powerPreference: string }): Promise<{ isFallbackAdapter?: boolean; info?: { description?: string; vendor?: string } } | null> } }).gpu;
          const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
          // A software WebGPU adapter can be slower and more expensive than WASM.
          canGpu = Boolean(adapter && !adapter.isFallbackAdapter && !/swiftshader|llvmpipe|software/i.test(`${adapter.info?.description ?? ''} ${adapter.info?.vendor ?? ''}`));
        } catch { /* Hardware WebGPU unavailable; use the single-thread CPU backend. */ }
      }
      try { this.encoder = await this.createSession('encoder', canGpu ? ['webgpu', 'wasm'] : ['wasm'], generation); }
      catch (error) {
        this.check(generation);
        if (!canGpu) throw error;
        this.encoder = await this.createSession('encoder', ['wasm'], generation);
        this.update({ activeProvider: 'onnx-wasm' });
      }
      if (this.status.activeProvider === 'unloaded') this.update({ activeProvider: canGpu ? 'onnx-webgpu' : 'onnx-wasm' });
      this.head = await this.createSession('head', ['wasm'], generation);
      this.check(generation);
      this.agent = new Agent({ cfg, tok, revision: MODEL_REVISION, provider: {
        runEncoder: async (batch) => ({ lastHidden: await this.runEncoder(batch) }),
        runHead: async (hidden, batch) => await this.runHead(hidden as Tensor, batch),
      } });
      this.update({ state: 'ready', stage: 'Ready · Laya typed decisions (English)', cachedBytes: MODEL_TOTAL_BYTES, downloadedBytes: MODEL_TOTAL_BYTES });
      return this.getStatus();
    } catch (error) {
      await this.releaseSessions();
      if (generation === this.generation && !this.controller.signal.aborted) this.update({ state: 'error', activeProvider: 'unloaded', errorMessage: error instanceof Error ? error.message : String(error), stage: 'Model unavailable' });
      throw error;
    }
  }
  private async createSession(name: 'encoder' | 'head', providers: ('webgpu' | 'wasm')[], generation: number): Promise<Session> {
    const [graph, weights] = await Promise.all([this.artifact(`${name}.onnx`), this.artifact(`${name}.onnx.data`)]);
    this.check(generation);
    this.update({ stage: `Initializing ${name} (${providers[0]})` });
    const session = await this.ort!.InferenceSession.create(new Uint8Array(graph), {
      executionProviders: providers,
      graphOptimizationLevel: 'basic',
      externalData: [{ path: `${name}.onnx.data`, data: new Uint8Array(weights) }],
    });
    try { this.check(generation); } catch (error) { await session.release(); throw error; }
    // Neither graph nor weight buffers are retained after session initialization.
    return session;
  }
  private i64(rows: readonly (readonly number[])[], dims: number[]): Tensor {
    const data = new BigInt64Array(dims.reduce((a, b) => a * b, 1));
    let i = 0;
    for (const row of rows) for (const value of row) data[i++] = BigInt(value);
    return new this.ort!.Tensor('int64', data, dims);
  }
  private async runEncoder(batch: Batch): Promise<Tensor> {
    this.check();
    const n = batch.inputIds.length, length = batch.inputIds[0].length;
    const feeds = { input_ids: this.i64(batch.inputIds, [n, length]), attention_mask: this.i64(batch.attentionMask, [n, length]) };
    try {
      let outputs: Record<string, Tensor>;
      try { outputs = await this.encoder!.run(feeds); }
      catch (error) {
        this.check();
        if (this.status.activeProvider !== 'onnx-webgpu') throw error;
        // Release the GPU session before allocating a CPU fallback; retain no duplicate model.
        await this.encoder?.release();
        this.encoder = null;
        this.encoder = await this.createSession('encoder', ['wasm'], this.generation);
        this.update({ activeProvider: 'onnx-wasm', stage: 'Ready · CPU fallback' });
        outputs = await this.encoder.run(feeds);
      }
      try { this.check(); } catch (error) { Object.values(outputs).forEach((tensor) => tensor.dispose()); throw error; }
      const hidden = outputs.last_hidden_state ?? outputs.lastHidden ?? outputs.hidden_states;
      if (!hidden) { Object.values(outputs).forEach((tensor) => tensor.dispose()); throw new Error('Encoder returned no hidden states.'); }
      Object.values(outputs).filter((tensor) => tensor !== hidden).forEach((tensor) => tensor.dispose());
      return hidden;
    } finally { Object.values(feeds).forEach((tensor) => tensor.dispose()); }
  }
  private async runHead(hidden: Tensor, batch: Batch): Promise<{ logits: number[][]; act: number[][] }> {
    try { this.check(); } catch (error) { hidden.dispose(); throw error; }
    const n = batch.markerPos.length, k = batch.markerPos[0].length;
    const feeds = {
      hidden_states: hidden,
      marker_pos: this.i64(batch.markerPos, [n, k]),
      marker_mask: new this.ort!.Tensor('bool', Uint8Array.from(batch.markerMask.flat(), Number), [n, k]),
      qtype: this.i64(batch.qtype.map((type) => [type]), [n, 1]),
      attention_mask: this.i64(batch.attentionMask, [n, batch.attentionMask[0].length]),
    };
    let outputs: Record<string, Tensor> = {};
    try {
      this.check();
      outputs = await this.head!.run(feeds);
      this.check();
      const logits = outputs.logits, act = outputs.act_logits ?? outputs.act;
      if (!logits || !act) throw new Error('Decision head returned invalid outputs.');
      const matrix = (tensor: Tensor) => {
        const width = tensor.dims[tensor.dims.length - 1];
        return Array.from({ length: n }, (_, row) => Array.from({ length: width }, (_, col) => Number(tensor.data[row * width + col])));
      };
      return { logits: matrix(logits), act: matrix(act) };
    } finally {
      Object.values(feeds).forEach((tensor) => tensor.dispose());
      Object.values(outputs).forEach((tensor) => tensor.dispose());
    }
  }
  async predictBatch<Q extends QuestionsMap>(states: readonly StateInput[], questions: Q, options: BatchPredictOptions = {}): Promise<BatchPredictionResult<Q>> {
    options.signal?.throwIfAborted();
    if (!states.length || states.length > 8) throw new Error('Expected 1–8 posts.');
    await this.loadFromUrl(MODEL_BASE_URL);
    const start = performance.now();
    const schema = Object.fromEntries(Object.entries(questions).map(([id, question]) => [id, {
      type: question.type, instructions: question.instructions,
      ...(question.type === 'choice' ? { criteria: question.choices } : question.type === 'score' ? { criteria: Object.entries(question.choices).map(([label, description]) => `${label}: ${description ?? ''}`) } : {}),
    }]));
    const results: PredictionResult<Q>[] = [];
    const chunkSize = this.status.activeProvider === 'onnx-webgpu' ? 2 : 1;
    for (let offset = 0; offset < states.length; offset += chunkSize) {
      this.check();
      options.signal?.throwIfAborted();
      const chunk = states.slice(offset, offset + chunkSize);
      const outputs = await this.agent!.predictBatch([...chunk], schema, { batchSize: chunkSize, maxLen: options.maxLen ?? 512, headMaxLen: 256 });
      this.check();
      for (const output of outputs) {
        // Ambiguous option spans must never silently produce an apparently valid decision.
        if (output.usage.options && Object.values(output.usage.options).some((item) => item.distinct < item.total)) throw new Error('Category descriptions overlap after token truncation. Shorten or reduce the categories.');
        results.push(this.convert(output, questions, options, (performance.now() - start) / (results.length + 1)));
      }
      // Let cancellation/visibility messages run between bounded neural batches.
      if (offset + chunkSize < states.length) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    options.signal?.throwIfAborted();
    const total = results.reduce((sum, result) => ({ stateTokens: sum.stateTokens + result.usage.stateTokens, promptTokens: sum.promptTokens + result.usage.promptTokens, totalTokens: sum.totalTokens + result.usage.totalTokens, truncated: sum.truncated || result.usage.truncated }), { stateTokens: 0, promptTokens: 0, totalTokens: 0, truncated: false });
    return { model: 'typed-decisions', backend: this.status.activeProvider, results, total_usage: total, latencyMs: performance.now() - start };
  }
  private convert<Q extends QuestionsMap>(output: LayaResult, questions: Q, options: BatchPredictOptions, latencyMs: number): PredictionResult<Q> {
    const answers: Record<string, unknown> = {};
    for (const [id, question] of Object.entries(questions)) {
      const answer: LayaAnswer = output.answers[id];
      if (!answer || answer.type !== question.type) throw new Error(`Missing model answer: ${id}.`);
      if (answer.type === 'choice') answers[id] = { ...answer, ...applyAbstentionGate(answer.answer_confidence, options.minConfidence, Object.keys(answer.probabilities!).length) };
      else if (answer.type === 'noul') {
        const yes = answer.noul!;
        answers[id] = { type: 'noul', answer: yes >= .5 ? 'yes' : 'no', yes_prob: yes, no_prob: 1 - yes, probabilities: { yes, no: 1 - yes }, confidence: answer.confidence, answer_confidence: answer.answer_confidence, ...applyAbstentionGate(answer.answer_confidence, options.minConfidence, 2) };
      } else {
        const labels = Object.keys((question as { choices: Record<string, unknown> }).choices);
        const probabilities = Object.fromEntries(labels.map((label, index) => [label, answer.probabilities![String(index)] ?? 0]));
        const choice = labels.reduce((best, key) => probabilities[key] > probabilities[best] ? key : best, labels[0]);
        answers[id] = { type: 'score', choice, numeric_score: Number(choice), expected_score: expectedScore(probabilities), probabilities, confidence: answer.confidence, answer_confidence: answer.answer_confidence, ...applyAbstentionGate(answer.answer_confidence, options.minConfidence, labels.length) };
      }
    }
    const stateTokens = output.usage.state_tokens ?? 0, totalTokens = output.usage.input_tokens;
    return { model: 'typed-decisions', backend: this.status.activeProvider, answers: answers as AnswersForQuestions<Q>, routing: { detectedLang: 'en', script: 'Latin', selectedCheckpoint: 'typed-decisions', reason: 'Pinned English Laya q4 checkpoint; neural encoder and decision head' }, usage: { stateTokens, promptTokens: Math.max(0, totalTokens - stateTokens), totalTokens, truncated: output.usage.truncated ?? false }, latencyMs };
  }
  private async releaseSessions(): Promise<void> {
    this.agent = null;
    const sessions = [this.encoder, this.head];
    this.encoder = null;
    this.head = null;
    await Promise.allSettled(sessions.map(async (session) => { await session?.release(); }));
  }
  async dispose(): Promise<void> {
    this.disposed = true;
    this.generation++;
    this.controller.abort();
    await this.releaseSessions();
    this.ort = null;
    this.completed.clear();
    this.update({ ...UNLOADED_MODEL_STATUS, stage: 'Unloaded', downloadedBytes: 0, totalBytes: MODEL_TOTAL_BYTES, errorMessage: undefined });
  }
  async clearCache(): Promise<void> {
    await this.dispose();
    if (typeof caches !== 'undefined') await caches.delete('x-lockin-laya-verified-v2');
  }
}
