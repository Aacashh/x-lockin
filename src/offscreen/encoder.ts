import * as ort from 'onnxruntime-web/wasm';
import { normalizeVector } from '../shared/semantic';
import type { Calibration } from '../shared/semantic';

interface TokenizerData {
  model: { type: string; vocab: Record<string, number>; unk_token: string };
}
export interface ModelConfig {
  id: string;
  tokens: number;
  mode: 'bert' | 'static';
  calibration: Calibration;
  reranker?: { threshold: number; tokens: number };
}

export class WordPiece {
  constructor(private readonly data: TokenizerData) {
    if (data.model.type !== 'WordPiece') throw new Error('Unsupported tokenizer.');
  }

  pair(query: string, document: string, limit: number) {
    const first = this.encode(query, Math.min(limit - 2, 64), true);
    const second = this.encode(document, limit - first.length + 1, true).slice(1);
    return { ids: first.concat(second), types: [...first.map(() => 0), ...second.map(() => 1)] };
  }

  encode(text: string, limit: number, specialTokens: boolean): number[] {
    const { vocab, unk_token } = this.data.model;
    const budget = limit - (specialTokens ? 1 : 0);
    const tokens = specialTokens ? [vocab['[CLS]']] : [];
    const words = text.toLowerCase().normalize('NFD').replace(/\p{Mn}|\p{Cf}/gu, '')
      .match(/[\p{P}\p{S}]|[^\p{P}\p{S}\s\p{Cc}]+/gu) ?? [];
    for (const word of words) {
      if (tokens.length >= budget) break;
      const pieces: number[] = [];
      if (word.length > 100) {
        pieces.push(vocab[unk_token]);
      } else {
        for (let start = 0; start < word.length;) {
          let end = word.length;
          let id: number | undefined;
          for (; end > start; end--) {
            const piece = (start ? '##' : '') + word.slice(start, end);
            if (Object.hasOwn(vocab, piece)) { id = vocab[piece]; break; }
          }
          if (id === undefined) {
            pieces.splice(0, pieces.length, vocab[unk_token]);
            break;
          }
          pieces.push(id);
          start = end;
        }
      }
      tokens.push(...pieces.slice(0, budget - tokens.length));
    }
    if (specialTokens) {
      tokens.push(vocab['[SEP]']);
      return tokens;
    }
    return tokens.filter((id) => id !== vocab[unk_token]);
  }
}

export class Encoder {
  private session?: Promise<ort.InferenceSession>;
  private reranker?: Promise<ort.InferenceSession>;
  static async load(base: string): Promise<Encoder> {
    const get = async (path: string) => {
      const response = await fetch(new URL(path, base));
      if (!response.ok) throw new Error('Could not load the bundled model.');
      return response;
    };
    const [config, tokenizer] = await Promise.all([
      get('model/config.json').then((response) => response.json() as Promise<ModelConfig>),
      get('model/tokenizer.json').then((response) => response.json() as Promise<TokenizerData>),
    ]);
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    return new Encoder(config, new WordPiece(tokenizer), base);
  }

  private constructor(
    readonly config: ModelConfig,
    private readonly tokenizer: WordPiece,
    private readonly base: string,
  ) {}

  async relevance(query: string, document: string): Promise<number> {
    if (!this.config.reranker) throw new Error('Missing pair classifier.');
    const session = await (this.reranker ??= ort.InferenceSession.create(
      new URL('model/reranker.onnx', this.base).href, { executionProviders: ['wasm'] }));
    const { ids, types } = this.tokenizer.pair(query, document, this.config.reranker.tokens);
    const tensor = (values: number[]) => new ort.Tensor('int64', BigInt64Array.from(values, BigInt), [1, ids.length]);
    const feeds = { input_ids: tensor(ids), token_type_ids: tensor(types), attention_mask: tensor(ids.map(() => 1)) };
    let outputs: Awaited<ReturnType<ort.InferenceSession['run']>> | undefined;
    try {
      outputs = await session.run(feeds);
      const score = Number(outputs.logits.data[0]);
      if (!Number.isFinite(score)) throw new Error('Invalid relevance score.');
      return score;
    } finally {
      Object.values(feeds).forEach((value) => value.dispose());
      Object.values(outputs ?? {}).forEach((value) => value.dispose());
    }
  }

  async encode(text: string): Promise<Float32Array> {
    const session = await (this.session ??= ort.InferenceSession.create(
      new URL('model/model.onnx', this.base).href, { executionProviders: ['wasm'] }));
    const contextual = this.config.mode === 'bert';
    const ids = this.tokenizer.encode(text, this.config.tokens, contextual);
    if (!ids.length) throw new Error('The text contains no model tokens.');
    const feeds: Record<string, ort.Tensor> = {};
    for (const name of session.inputNames) {
      const values = name === 'input_ids' ? ids : name === 'offsets' ? [0] : ids.map(() => name === 'attention_mask' ? 1 : 0);
      const dims = contextual ? [1, values.length] : [values.length];
      feeds[name] = new ort.Tensor('int64', BigInt64Array.from(values, BigInt), dims);
    }
    let outputs: Awaited<ReturnType<ort.InferenceSession['run']>> | undefined;
    try {
      outputs = await session.run(feeds);
      const output = outputs.last_hidden_state ?? outputs.sentence_embedding ?? Object.values(outputs)[0];
      const data = output.data as Float32Array;
      if (output.dims.length === 2 && output.dims[0] === 1) return normalizeVector(Float32Array.from(data));
      const width = output.dims.at(-1) ?? 0;
      if (!width || data.length !== ids.length * width) throw new Error('Unexpected embedding model output shape.');
      const pooled = new Float32Array(width);
      for (let row = 0; row < ids.length; row++) {
        for (let col = 0; col < width; col++) pooled[col] += data[row * width + col];
      }
      return normalizeVector(pooled);
    } finally {
      Object.values(feeds).forEach((tensor) => tensor.dispose());
      Object.values(outputs ?? {}).forEach((tensor) => tensor.dispose());
    }
  }
}
