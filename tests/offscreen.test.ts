// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/defaults';

let receive: (message: unknown, sender: unknown, respond: (value: any) => void) => boolean;
const terminate = vi.fn();
const postMessage = vi.fn();
const created = vi.fn();
const sendMessage = vi.fn(async () => ({ ok: true }));
class FakeWorker {
  onmessage = null;
  onerror = null;
  onmessageerror = null;
  constructor() { created(); }
  terminate = terminate;
  postMessage = postMessage;
}
beforeEach(async () => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  vi.resetModules();
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('chrome', { runtime: { sendMessage, onMessage: { addListener: (fn: typeof receive) => { receive = fn; } } } });
  await import('../src/offscreen/offscreen');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
function dispatch(message: unknown): Promise<any> { return new Promise((resolve) => receive(message, {}, resolve)); }
describe('Offscreen worker cleanup', () => {
  it('reports status without starting a worker', async () => {
    expect((await dispatch({ type: 'X_LOCKIN_MODEL_STATUS', target: 'offscreen' })).status.activeProvider).toBe('unloaded');
    expect(created).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sendMessage).not.toHaveBeenCalled();
  });
  it('terminates an active worker and settles pending work on shutdown', async () => {
    const pending = dispatch({ type: 'X_LOCKIN_PREDICT_BATCH', target: 'offscreen', states: ['text'], settings: DEFAULT_SETTINGS });
    expect(created).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sendMessage).toHaveBeenCalledWith({ type: 'X_LOCKIN_MODEL_BUSY' });
    await dispatch({ type: 'X_LOCKIN_SHUTDOWN', target: 'offscreen' });
    expect(terminate).toHaveBeenCalledTimes(1);
    expect((await pending).ok).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('terminates a stalled worker after the bounded timeout', async () => {
    const pending = dispatch({ type: 'X_LOCKIN_PREDICT_BATCH', target: 'offscreen', states: ['text'], settings: DEFAULT_SETTINGS });
    await vi.advanceTimersByTimeAsync(240_000);
    expect((await pending).error).toContain('timed out');
    expect(terminate).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
