/** Dedicated neural worker; jobs are serialized across tabs and explicit previews. */
import { OnnxLayaBackend } from '../laya/onnx-backend';
import type { OnnxModelStatus } from '../laya/engine';
import type { PredictionResult, StateInput } from '../laya/types';
import { buildQuestionsFromSettings, type LockInQuestions, type LockInSettings } from '../shared/defaults';
import { evaluatePostDecision, type PostDecision } from '../shared/scoring';

export type WorkerCommand =
  | { readonly id: string; readonly kind: 'predict_batch'; readonly states: StateInput[]; readonly settings: LockInSettings; readonly clientId: string }
  | { readonly id: string; readonly kind: 'cancel_client'; readonly clientId: string };
export type WorkerReply =
  | { readonly id: string; readonly ok: true; readonly kind: 'predict_batch'; readonly decisions: PostDecision[]; readonly rawPredictions: PredictionResult<LockInQuestions>[]; readonly modelStatus: OnnxModelStatus }
  | { readonly id: string; readonly ok: false; readonly error: string };
export type WorkerEvent = WorkerReply | { readonly kind: 'model_status'; readonly status: OnnxModelStatus };
const backend = new OnnxLayaBackend({ onStatus: (status) => self.postMessage({ kind: 'model_status', status }) });
const controllers = new Map<string, AbortController>();
let tail = Promise.resolve();
self.onmessage = (event: MessageEvent<WorkerCommand>) => {
  const command = event.data;
  if (command.kind === 'cancel_client') {
    for (const [key, controller] of controllers) if (key.startsWith(`${command.clientId}:`)) controller.abort();
    return;
  }
  const controller = new AbortController();
  const key = `${command.clientId}:${command.id}`;
  controllers.set(key, controller);
  const previous = tail;
  let unlock!: () => void;
  tail = new Promise<void>((resolve) => { unlock = resolve; });
  void (async () => {
    await previous;
    try {
      controller.signal.throwIfAborted();
      const batch = await backend.predictBatch(command.states, buildQuestionsFromSettings(command.settings), { minConfidence: command.settings.minConfidence, signal: controller.signal });
      controller.signal.throwIfAborted();
      const reply: WorkerReply = { id: command.id, ok: true, kind: 'predict_batch', decisions: batch.results.map((prediction) => evaluatePostDecision(prediction, command.settings)), rawPredictions: batch.results, modelStatus: backend.getStatus() };
      self.postMessage(reply);
    } catch (error) {
      self.postMessage({ id: command.id, ok: false, error: error instanceof Error ? error.message : String(error) } satisfies WorkerReply);
    } finally { controllers.delete(key); unlock(); }
  })();
};
