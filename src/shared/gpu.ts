import type { StateInput } from '../laya/types';
import type { TopicRules } from './topics';

export interface GpuStatus {
  readonly status: 'idle' | 'paused' | 'loading' | 'ready' | 'error';
  readonly device?: string;
  readonly error?: string;
}

export interface FeedDecision {
  readonly verdict: 'keep' | 'filter' | 'borderline';
  readonly winningCategory: { readonly label: string };
  readonly answerConfidence: number;
  readonly reason?: 'hidden_topic';
}

export interface GpuBatch {
  readonly decisions: Array<FeedDecision | null>;
  readonly device: string;
  readonly latencyMs: number;
  readonly noiseTopicsApplied?: boolean;
}

async function gpuRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`http://127.0.0.1:8765${path}`, {
      ...options,
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new Error('Start the local D3-Lite GPU service.');
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'The local GPU service could not classify the post.');
  return result as T;
}

export async function getGpuStatus(): Promise<GpuStatus> {
  return await gpuRequest<GpuStatus>('/health', { signal: AbortSignal.timeout(2_000) });
}

export async function controlGpu(action: 'enable' | 'unload' | 'load'): Promise<GpuStatus> {
  return await gpuRequest<GpuStatus>(`/${action}`, {
    method: 'POST',
    headers: { 'X-LockIn-Client': 'extension' },
    signal: AbortSignal.timeout(10_000),
  });
}

export async function classifyPosts(states: readonly StateInput[], rules: TopicRules, signal: AbortSignal): Promise<GpuBatch> {
  const result = await gpuRequest<GpuBatch>('/classify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-LockIn-Client': 'extension' },
    body: JSON.stringify({ states, ...rules }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
  });
  if (rules.noiseTopics.length && !result.noiseTopicsApplied) {
    throw new Error('Restart the D3-Lite GPU service to use Topics to hide.');
  }
  return result;
}
