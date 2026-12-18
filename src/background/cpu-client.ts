import { CPU_HOST, type CpuJob, type CpuMessage, type CpuResult } from '../offscreen/cpu-protocol';

let creating: Promise<void> | undefined;
let closing: Promise<void> | undefined;
let lastError: string | undefined;

async function exists(): Promise<boolean> {
  return (await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    documentUrls: [chrome.runtime.getURL(CPU_HOST)],
  })).length > 0;
}

async function ensureHost(): Promise<void> {
  await closing;
  if (creating) { await creating; return; }
  creating = (async () => {
    if (await exists()) return;
    await chrome.offscreen.createDocument({
      url: CPU_HOST,
      reasons: [chrome.offscreen.Reason.WORKERS],
      justification: 'Run local CPU feed classification in a dedicated worker.',
    });
  })();
  try { await creating; } finally { creating = undefined; }
}

export async function runCpu(job: CpuJob, signal: AbortSignal): Promise<Extract<CpuResult, { ok: true }>> {
  await ensureHost();
  signal.throwIfAborted();
  const id = crypto.randomUUID();
  const cancel = () => {
    void chrome.runtime.sendMessage({ target: 'cpu', type: 'cancel', id } satisfies CpuMessage).catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const result = await chrome.runtime.sendMessage({ target: 'cpu', type: 'run', id, job } satisfies CpuMessage) as CpuResult;
    signal.throwIfAborted();
    if (!result?.ok) throw new Error(result?.error ?? 'The local model stopped.');
    lastError = undefined;
    return result;
  } catch (error) {
    if (!signal.aborted) lastError = error instanceof Error ? error.message : 'The local model stopped.';
    throw error;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

export async function modelStatus(): Promise<{ state: string; error?: string }> {
  if (lastError) return { state: 'error', error: lastError };
  if (!(await exists())) return { state: 'idle' };
  return await chrome.runtime.sendMessage({ target: 'cpu', type: 'status' } satisfies CpuMessage).catch(() => ({ state: 'idle' })) ?? { state: 'idle' };
}

export async function closeCpu(): Promise<void> {
  if (closing) return await closing;
  lastError = undefined;
  closing = (async () => {
    await creating?.catch(() => {});
    if (await exists()) await chrome.offscreen.closeDocument();
  })();
  try { await closing; } finally { closing = undefined; }
}
