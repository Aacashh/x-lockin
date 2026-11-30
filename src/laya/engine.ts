/** Neural-only facade. No keyword fallback is used when the model is unavailable. */
import type { BatchPredictionResult, BatchPredictOptions, InferenceBackend, PredictionResult, PredictOptions, QuestionsMap, StateInput } from './types';
export interface OnnxModelStatus {
  readonly state: 'unloaded' | 'downloading' | 'ready' | 'error';
  readonly activeProvider: InferenceBackend;
  readonly modelBaseUrl: string;
  readonly cachedBytes: number;
  readonly downloadedBytes?: number;
  readonly totalBytes?: number;
  readonly stage?: string;
  readonly errorMessage?: string;
}
export interface OnnxBackendAdapter {
  getStatus(): OnnxModelStatus;
  loadFromUrl(baseUrl: string): Promise<OnnxModelStatus>;
  predictBatch<Q extends QuestionsMap>(states: readonly StateInput[], questions: Q, options?: BatchPredictOptions): Promise<BatchPredictionResult<Q>>;
  clearCache(): Promise<void>;
  dispose(): Promise<void>;
}
export interface LayaEngineConfig {
  readonly defaultMultilingual?: boolean;
  readonly defaultBatchSize?: number;
  readonly onnxBackend?: OnnxBackendAdapter;
}
export const UNLOADED_MODEL_STATUS: OnnxModelStatus = { state: 'unloaded', activeProvider: 'unloaded', modelBaseUrl: '', cachedBytes: 0 };
export class LayaEngine {
  private readonly backend: OnnxBackendAdapter | null;
  constructor(config: LayaEngineConfig = {}) { this.backend = config.onnxBackend ?? null; }
  getOnnxStatus(): OnnxModelStatus { return this.backend?.getStatus() ?? { ...UNLOADED_MODEL_STATUS }; }
  async loadOnnxCheckpoint(url: string): Promise<OnnxModelStatus> {
    if (!this.backend) throw new Error('Neural inference is available only in the dedicated model worker.');
    return await this.backend.loadFromUrl(url);
  }
  async predict<Q extends QuestionsMap>(state: StateInput, questions: Q, options: PredictOptions = {}): Promise<PredictionResult<Q>> {
    return (await this.predictBatch([state], questions, options)).results[0];
  }
  async predictBatch<Q extends QuestionsMap>(states: readonly StateInput[], questions: Q, options: BatchPredictOptions = {}): Promise<BatchPredictionResult<Q>> {
    if (!this.backend) throw new Error('Neural inference is available only in the dedicated model worker.');
    return await this.backend.predictBatch(states, questions, options);
  }
  async clearOnnxCache(): Promise<void> { await this.backend?.clearCache(); }
  async dispose(): Promise<void> { await this.backend?.dispose(); }
}
