/** Demand-only offscreen bridge. Worker termination also frees its WASM heap/GPU context. */
import type { RuntimeMessage } from '../shared/messages';
import { UNLOADED_MODEL_STATUS, type OnnxModelStatus } from '../laya/engine';
import type { WorkerCommand, WorkerEvent, WorkerReply } from './inference.worker';
export const JOB_TIMEOUT_MS = 240_000;
let worker: Worker | null = null;
let status: OnnxModelStatus = { ...UNLOADED_MODEL_STATUS };
let seq = 0;
const pending = new Map<string, { resolve: (reply: WorkerReply) => void; timer: ReturnType<typeof setTimeout> }>();
let busyTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleBusyMessage(): void {
  if (busyTimer || !pending.size) return;
  // Chrome can suspend the coordinator after 30s. Keep its response channel
  // alive only for real work, with the job's separate four-minute deadline.
  busyTimer = setTimeout(() => {
    busyTimer = null;
    void (async () => {
      if (!pending.size) return;
      try {
        const response = await chrome.runtime.sendMessage({ type: 'X_LOCKIN_MODEL_BUSY' });
        if (!response?.ok) { stopWorker('Model work canceled.'); return; }
      } catch { stopWorker('Model coordinator unavailable.'); return; }
      scheduleBusyMessage();
    })();
  }, 20_000);
}
function clearBusyTimer(): void { if (busyTimer) clearTimeout(busyTimer); busyTimer = null; }
function stopWorker(reason: string): void {
  clearBusyTimer();
  worker?.terminate();
  worker = null;
  status = { ...UNLOADED_MODEL_STATUS };
  for (const [id, job] of pending) {
    clearTimeout(job.timer);
    job.resolve({ id, ok: false, error: reason });
  }
  pending.clear();
}
function ensureWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./inference.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (event: MessageEvent<WorkerEvent>) => {
    if ('kind' in event.data && event.data.kind === 'model_status') { status = event.data.status; return; }
    const reply = event.data as WorkerReply;
    const job = pending.get(reply.id);
    if (!job) return;
    clearTimeout(job.timer);
    pending.delete(reply.id);
    if (!pending.size) clearBusyTimer();
    if (reply.ok) status = reply.modelStatus;
    job.resolve(reply);
    if (!reply.ok && status.state === 'error') {
      const failed = status;
      stopWorker(reply.error);
      status = failed; // Keep the error visible, without retaining failed model memory.
    }
  };
  worker.onerror = () => { stopWorker('Model worker failed.'); status = { ...UNLOADED_MODEL_STATUS, state: 'error', errorMessage: 'Model worker failed. Use Retry model.' }; };
  worker.onmessageerror = () => stopWorker('Invalid model worker response.');
  return worker;
}
async function runOnWorker(command: WorkerCommand): Promise<WorkerReply> {
  const current = ensureWorker();
  return await new Promise<WorkerReply>((resolve) => {
    const timer = setTimeout(() => {
      stopWorker('Model loading or inference timed out. Use Retry model.');
      status = { ...UNLOADED_MODEL_STATUS, state: 'error', errorMessage: 'Model loading or inference timed out.' };
    }, JOB_TIMEOUT_MS);
    pending.set(command.id, { resolve, timer });
    scheduleBusyMessage();
    try { current.postMessage(command); } catch { stopWorker('Could not send model work.'); }
  });
}
chrome.runtime.onMessage.addListener((message: RuntimeMessage, _sender, sendResponse) => {
  if (!message || !('target' in message) || message.target !== 'offscreen') return false;
  if (message.type === 'X_LOCKIN_SHUTDOWN') { stopWorker('Filtering stopped.'); sendResponse({ ok: true }); return false; }
  if (message.type === 'X_LOCKIN_MODEL_STATUS') { sendResponse({ ok: true, status }); return false; }
  if (message.type === 'X_LOCKIN_CANCEL_CLIENT') {
    worker?.postMessage({ id: `cancel_${++seq}`, kind: 'cancel_client', clientId: message.clientId } satisfies WorkerCommand);
    sendResponse({ ok: true });
    return false;
  }
  if (message.type !== 'X_LOCKIN_PREDICT_BATCH') return false;
  if (status.state === 'error') { sendResponse({ ok: false, error: status.errorMessage }); return false; }
  void (async () => {
    try {
      const reply = await runOnWorker({ id: `job_${++seq}`, kind: 'predict_batch', states: message.states, settings: message.settings, clientId: message.clientId ?? 'preview' });
      if (reply.ok) sendResponse({ ok: true, decisions: reply.decisions, rawPredictions: reply.rawPredictions, modelStatus: reply.modelStatus });
      else sendResponse({ ok: false, error: reply.error });
    } catch (error) { sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }); }
  })();
  return true;
});
window.addEventListener('pagehide', () => stopWorker('Model host closed.'));
