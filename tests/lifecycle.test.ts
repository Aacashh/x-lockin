import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeMessage } from '../src/shared/messages';

type Sender = chrome.runtime.MessageSender;
type Reply = (result: { ok: boolean; error?: string }) => void;
type Listener = (message: RuntimeMessage, sender: Sender, respond: Reply) => boolean | undefined;
const popupUrl = 'chrome-extension://test/src/popup/popup.html';
const popup = { url: popupUrl };
const feed = { url: 'https://x.com/home', tab: { id: 1, active: true } as chrome.tabs.Tab, frameId: 0, documentId: 'feed-1' };
const stubEvent = () => ({ addListener: vi.fn() });
const fetchLocal = vi.fn();
let listener: Listener;
let session: Record<string, unknown>;
let local: Record<string, unknown>;

function dispatch(message: RuntimeMessage, sender = popup) {
  return new Promise<{ ok: boolean; error?: string }>((resolve) => listener(message, sender, resolve));
}

beforeEach(async () => {
  vi.clearAllMocks();
  vi.resetModules();
  session = {};
  local = {};
  fetchLocal.mockReset();
  fetchLocal.mockImplementation(async (url: string) => new Response(JSON.stringify({
    decisions: [], status: url.endsWith('/unload') ? 'paused' : 'ready', noiseTopicsApplied: true,
  })));
  vi.stubGlobal('fetch', fetchLocal);
  vi.stubGlobal('chrome', {
    runtime: {
      getURL: (path: string) => 'chrome-extension://test/' + path,
      onMessage: { addListener: (handler: Listener) => { listener = handler; } },
      onInstalled: stubEvent(), onStartup: stubEvent(),
    },
    tabs: { onRemoved: stubEvent() },
    storage: {
      session: {
        get: async (key: string) => ({ [key]: session[key] }),
        set: async (value: object) => Object.assign(session, value),
        remove: async (key: string) => { delete session[key]; },
      },
      local: {
        get: async (key: string) => ({ [key]: local[key] }),
        set: async (value: object) => Object.assign(local, value),
      },
      onChanged: stubEvent(),
    },
  });
  await import('../src/background/service-worker');
});
afterEach(() => vi.unstubAllGlobals());

describe('GPU service requests', () => {
  const prediction = { type: 'X_LOCKIN_CLASSIFY', states: ['The chess tournament starts Sunday.'] } as const;

  it('sends only a lightweight health check when opening the popup', async () => {
    expect((await dispatch({ type: 'X_LOCKIN_GPU_STATUS' })).ok).toBe(true);
    expect(fetchLocal).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:8765/health', expect.any(Object));
  });

  it('uses saved topics for the visible feed and ignores a feed-supplied draft', async () => {
    const topics = [{ label: 'Chess', hints: 'openings' }];
    const noiseTopics = [{ label: 'Chess drama', hints: 'feuds' }];
    expect((await dispatch({ type: 'X_LOCKIN_SAVE_TOPICS', topics, noiseTopics })).ok).toBe(true);
    expect((await dispatch(prediction, feed)).ok).toBe(false);
    await dispatch({ type: 'X_LOCKIN_CLIENT_VISIBILITY', active: true }, feed);
    expect((await dispatch({ ...prediction, topics: [{ label: 'Fishing', hints: '' }], noiseTopics: [] }, feed)).ok).toBe(true);
    expect(JSON.parse(fetchLocal.mock.calls[0][1].body)).toEqual({ states: prediction.states, topics, noiseTopics });
  });

  it('does not silently discard hide topics when the companion is older', async () => {
    fetchLocal.mockResolvedValueOnce(new Response(JSON.stringify({ decisions: [] })));
    const response = await dispatch({ ...prediction, topics: [{ label: 'Chess', hints: '' }],
      noiseTopics: [{ label: 'Chess drama', hints: '' }] });
    expect(response).toEqual({ ok: false, error: 'Restart the D3-Lite GPU service to use Topics to hide.' });
  });

  it('classifies a visible Reddit feed and rejects unrelated origins', async () => {
    const reddit = { ...feed, url: 'https://www.reddit.com/r/chess/', documentId: 'reddit-1' };
    const unrelated = { ...reddit, url: 'https://example.com/' };
    expect((await dispatch({ type: 'X_LOCKIN_CLIENT_VISIBILITY', active: true }, unrelated)).ok).toBe(false);
    expect((await dispatch({ type: 'X_LOCKIN_CLIENT_VISIBILITY', active: true }, reddit)).ok).toBe(true);
    expect((await dispatch(prediction, reddit)).ok).toBe(true);
    expect(fetchLocal.mock.calls[0][0]).toContain('/classify');
  });

  it('aborts an in-flight fetch when its page becomes hidden', async () => {
    await dispatch({ type: 'X_LOCKIN_CLIENT_VISIBILITY', active: true }, feed);
    fetchLocal.mockImplementationOnce(async (_url: string, { signal }: RequestInit) =>
      await new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal.reason))));
    const pending = dispatch(prediction, feed);
    await vi.waitFor(() => expect(fetchLocal).toHaveBeenCalledTimes(1));
    await dispatch({ type: 'X_LOCKIN_CLIENT_VISIBILITY', active: false }, feed);
    expect((await pending).ok).toBe(false);
    expect((await dispatch(prediction, feed)).ok).toBe(false);
  });

  it('unloads the GPU and blocks both feed and popup inference while off', async () => {
    expect((await dispatch({ type: 'X_LOCKIN_SET_ENABLED', enabled: false }, feed)).ok).toBe(false);
    expect((await dispatch({ type: 'X_LOCKIN_SET_ENABLED', enabled: false })).ok).toBe(true);
    await dispatch({ type: 'X_LOCKIN_CLIENT_VISIBILITY', active: true }, feed);
    expect((await dispatch(prediction, feed)).ok).toBe(false);
    expect((await dispatch({ ...prediction, topics: [{ label: 'Chess', hints: '' }] })).ok).toBe(false);
    expect((await dispatch({ type: 'X_LOCKIN_GPU_LOAD' })).ok).toBe(false);
    expect(fetchLocal).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:8765/unload', expect.objectContaining({ method: 'POST' }));
    expect((await dispatch({ type: 'X_LOCKIN_SET_ENABLED', enabled: true })).ok).toBe(true);
    expect(fetchLocal.mock.calls[1][0]).toContain('/enable');
  });
});
