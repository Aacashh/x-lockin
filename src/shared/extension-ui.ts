import type { LockInSettings } from './defaults';
import type { FeedMessage } from './feed';

export async function request<T extends object = Record<never, never>>(message: FeedMessage): Promise<T> {
  const response = await chrome.runtime.sendMessage(message) as (T & { ok: boolean; error?: string }) | undefined;
  if (!response?.ok) throw new Error(response?.error ?? 'X-LockIn could not complete the request.');
  return response;
}

export async function readState() {
  return await request<{
    settings: LockInSettings;
    status: { state: string; error?: string };
    personalizationNeedsReset: boolean;
  }>({ type: 'X_LOCKIN_GET_STATE' });
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong. Try again.';
}
