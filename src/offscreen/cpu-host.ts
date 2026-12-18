import type { CpuJob, CpuMessage, CpuResult } from './cpu-protocol';

interface Pending { id: string; job: CpuJob; reply: (result: CpuResult) => void }
const queue: Pending[] = [];
let running: Pending | undefined;
let worker: Worker | undefined;
let deadline: ReturnType<typeof setTimeout> | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
let state: 'idle' | 'starting' | 'ready' | 'error' = 'idle';

function finish(result: CpuResult): void {
  clearTimeout(deadline);
  const failed = !result.ok && result.error !== 'Request cancelled.';
  state = failed ? 'error' : 'ready';
  running?.reply(result);
  running = undefined;
  if (failed) {
    worker?.terminate();
    worker = undefined;
  }
  drain();
}

function drain(): void {
  if (running) return;
  clearTimeout(idle);
  running = queue.shift();
  if (!running) {
    idle = setTimeout(() => {
      worker?.terminate();
      worker = undefined;
      state = 'idle';
    }, 5 * 60_000);
    return;
  }
  try {
    if (!worker) {
      state = 'starting';
      worker = new Worker(new URL('./cpu-worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event: MessageEvent<{ id: string; result: CpuResult }>) => {
        if (event.data.id === running?.id) finish(event.data.result);
      };
      const crashed = () => finish({ ok: false, error: 'The inference worker stopped. Posts remain visible.' });
      worker.onerror = crashed;
      worker.onmessageerror = crashed;
    }
    deadline = setTimeout(() => finish({ ok: false, error: 'The model timed out. Posts remain visible.' }), 12_000);
    worker.postMessage({ id: running.id, job: running.job });
  } catch {
    finish({ ok: false, error: 'Could not start the local model.' });
  }
}

chrome.runtime.onMessage.addListener((message: CpuMessage, sender, reply) => {
  if (message?.target !== 'cpu' || sender.id !== chrome.runtime.id ||
      sender.url !== chrome.runtime.getURL('service-worker.js')) return false;
  if (message.type === 'status') { reply({ state }); return false; }
  if (message.type === 'cancel') {
    const index = queue.findIndex((job) => job.id === message.id);
    if (index >= 0) queue.splice(index, 1)[0].reply({ ok: false, error: 'Request cancelled.' });
    if (running?.id === message.id) worker?.postMessage({ id: message.id });
    reply({ ok: true });
    return false;
  }
  if (queue.length >= 12) {
    reply({ ok: false, error: 'The model is busy. Posts remain visible.' });
    return false;
  }
  queue.push({ id: message.id, job: message.job, reply });
  drain();
  return true;
});
