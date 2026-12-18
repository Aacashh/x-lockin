import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeedMessage } from '../src/shared/feed';

type Sender = chrome.runtime.MessageSender;
type Response = { ok: boolean; error?: string; decisions?: Array<{ reason?: string }> };
type Listener = (message: FeedMessage, sender: Sender, respond: (result: Response) => void) => boolean | undefined;
const { runCpu, closeCpu } = vi.hoisted(() => ({ runCpu: vi.fn(), closeCpu: vi.fn() }));
vi.mock('../src/background/cpu-client', () => ({ runCpu, closeCpu, modelStatus: () => ({ state: 'idle' }) }));
vi.mock('../src/background/examples', () => ({ readProfile: async () => undefined }));

const popup = { url: 'chrome-extension://test/src/popup/popup.html' };
const feed = { url: 'https://x.com/home', tab: { id: 1, active: true } as chrome.tabs.Tab, frameId: 0, documentId: 'feed-1' };
const reddit = { ...feed, url: 'https://www.reddit.com/r/chess/', documentId: 'reddit-1' };
const event = () => ({ addListener: vi.fn() });
const rules = { topics: [{ label: 'Chess', hints: 'openings' }], noiseTopics: [] };
const prediction = { type: 'X_LOCKIN_CLASSIFY', states: ['The grandmaster won the chess tournament on Sunday.'] } as const;
let listener: Listener;
let storage: Record<string, unknown>;
let session: Record<string, unknown>;

function dispatch(message: FeedMessage, sender: Sender = popup) {
  return new Promise<Response>((resolve) => listener(message, sender, resolve));
}
const show = (sender: Sender) => dispatch({ type: 'X_LOCKIN_CLIENT_VISIBILITY', active: true }, sender);

beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  runCpu.mockImplementation(async (job: { texts: string[] }) => ({ ok: true, decisions: job.texts.map(() => null) }));
  storage = { x_lockin_settings_v1: { enabled: true, ...rules } };
  session = {};
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ id: 'test-model' }))));
  vi.stubGlobal('chrome', {
    runtime: {
      getURL: (path: string) => 'chrome-extension://test/' + path,
      onMessage: { addListener: (handler: Listener) => { listener = handler; } },
      onInstalled: event(), onStartup: event(),
    },
    tabs: { onRemoved: event(), get: async () => ({ active: true }) },
    i18n: { detectLanguage: async () => ({ isReliable: true, languages: [{ language: 'en', percentage: 100 }] }) },
    storage: {
      session: {
        get: async (key: string | null) => key === null ? { ...session } : ({ [key]: session[key] }),
        set: async (value: object) => Object.assign(session, value),
        remove: async (key: string | string[]) => { for (const item of Array.isArray(key) ? key : [key]) delete session[item]; },
      },
      local: {
        get: async (key: string) => ({ [key]: storage[key] }),
        set: async (value: object) => Object.assign(storage, value),
      },
      onChanged: event(),
    },
  });
  await import('../src/background/service-worker');
});
afterEach(() => vi.unstubAllGlobals());

describe('Browser-local filtering lifecycle', () => {
  it('reuses decisions across worker restarts and invalidates on text, strength, rules and feedback changes', async () => {
    const verdict = { verdict: 'keep', winningCategory: { label: 'Chess' } };
    runCpu.mockImplementation(async (job: { texts: string[] }) => ({ ok: true, decisions: job.texts.map(() => verdict) }));
    await show(feed);
    expect((await dispatch(prediction, feed)).decisions).toEqual([verdict]);
    expect((await dispatch(prediction, feed)).decisions).toEqual([verdict]);
    expect(runCpu).toHaveBeenCalledTimes(1);
    vi.resetModules();
    await import('../src/background/service-worker');
    expect((await dispatch(prediction, feed)).decisions).toEqual([verdict]);
    expect(runCpu).toHaveBeenCalledTimes(1);
    await dispatch({ ...prediction, states: ['The grandmaster won the chess tournament on Monday.'] }, feed);
    expect(runCpu).toHaveBeenCalledTimes(2);
    await dispatch({ type: 'X_LOCKIN_SET_STRENGTH', strength: 'strict' });
    await dispatch(prediction, feed);
    expect(runCpu).toHaveBeenCalledTimes(3);
    await dispatch({ type: 'X_LOCKIN_SAVE_RULES', rules: { ...rules, topics: [{ label: 'Go', hints: '' }] } });
    await dispatch(prediction, feed);
    expect(runCpu).toHaveBeenCalledTimes(4);
    const settings = storage.x_lockin_settings_v1 as Record<string, unknown>;
    settings.feedbackRevision = 1;
    await dispatch(prediction, feed);
    expect(runCpu).toHaveBeenCalledTimes(5);
    expect(Object.keys(session).filter((key) => key.startsWith('x_lockin_prediction_v2:'))).toHaveLength(5);
    expect(JSON.stringify(session)).not.toContain(prediction.states[0]);
  });

  it('shares overlapping worker batches and restores original mixed ordering', async () => {
    const first = prediction.states[0];
    const second = 'The team completed the tournament in first place.';
    runCpu.mockImplementation(async (job: { texts: string[] }) => ({ ok: true, decisions: job.texts.map((text) =>
      ({ verdict: 'keep', winningCategory: { label: text === first ? 'First' : 'Second' } })) }));
    const [a, b] = await Promise.all([
      dispatch({ ...prediction, states: [first, 'Wow', second, first] }),
      dispatch({ ...prediction, states: [second] }),
    ]);
    expect(a.decisions).toMatchObject([{ winningCategory: { label: 'First' } }, { reason: 'insufficient_text' },
      { winningCategory: { label: 'Second' } }, { winningCategory: { label: 'First' } }]);
    expect(b.decisions).toMatchObject([{ winningCategory: { label: 'Second' } }]);
    expect(runCpu.mock.calls.flatMap(([job]) => job.texts).filter((text) => text === second)).toHaveLength(1);
  });
  it('applies explicit hide labels before length checks and preserves mixed batch ordering', async () => {
    const hideMovies = { topics: [], noiseTopics: [{ label: 'Movies', hints: '' }] };
    const state = { ...prediction, rules: hideMovies, states: ['Best movie ever'] };
    expect((await dispatch(state)).decisions?.[0]?.reason).toBe('hidden_topic');
    expect(runCpu).not.toHaveBeenCalled();
    runCpu.mockResolvedValueOnce({ decisions: [{ verdict: 'keep' }] });
    const result = await dispatch({ ...state, states: ['Best movie ever', prediction.states[0], 'Wow'] });
    expect(runCpu.mock.calls[0][0].texts).toEqual([prediction.states[0]]);
    expect(result.decisions).toMatchObject([{ reason: 'hidden_topic' }, { verdict: 'keep' }, { reason: 'insufficient_text' }]);
  });
  it('scores short English sentences even when the detector flags low reliability', async () => {
    Object.assign(chrome.i18n, { detectLanguage: async () => ({ isReliable: false, languages: [{ language: 'en', percentage: 100 }] }) });
    await dispatch({ ...prediction, states: ['Which movie are you watching this weekend?'] });
    expect(runCpu).toHaveBeenCalledOnce();
  });
  it('shares language checks for normalized text across batches and keeps community context separate', async () => {
    const detect = vi.spyOn(chrome.i18n, 'detectLanguage');
    const text = prediction.states[0];
    await show(reddit);
    await dispatch({ ...prediction, states: [
      { text: '  ' + text + ' https://example.org', subreddit: 'r/chess' },
      { text, subreddit: 'r/games' },
    ] }, reddit);
    await dispatch(prediction);
    expect(detect).toHaveBeenCalledTimes(1);
    expect(runCpu.mock.calls[0][0].texts).toEqual([text + ' chess', text + ' games']);
  });
  it('opens the popup without starting inference', async () => {
    expect((await dispatch({ type: 'X_LOCKIN_GET_STATE' })).ok).toBe(true);
    expect(runCpu).not.toHaveBeenCalled();
  });

  it('uses saved rules in a visible feed and ignores a feed-supplied draft', async () => {
    expect((await dispatch(prediction, feed)).ok).toBe(false);
    await show(feed);
    expect((await dispatch({ ...prediction, rules: { topics: [{ label: 'Fishing', hints: '' }], noiseTopics: [] } }, feed)).ok).toBe(true);
    expect(runCpu).toHaveBeenCalledWith(expect.objectContaining({ rules, strength: 'balanced' }), expect.any(AbortSignal));
    expect(fetch).toHaveBeenCalledWith('chrome-extension://test/model/config.json');
  });

  it('leaves a new installation untouched until setup and permits a hide-only setup', async () => {
    storage = {};
    await show(reddit);
    expect((await dispatch(prediction, reddit)).ok).toBe(false);
    expect(runCpu).not.toHaveBeenCalled();
    expect((await dispatch({ type: 'X_LOCKIN_SAVE_RULES', rules: { topics: [], noiseTopics: rules.topics }, finishSetup: true })).ok).toBe(true);
    expect((await dispatch(prediction, reddit)).ok).toBe(true);
  });

  it('enforces per-site settings and rejects unrelated origins', async () => {
    expect((await show({ ...feed, url: 'https://example.com/' })).ok).toBe(false);
    await show(feed);
    await show(reddit);
    await dispatch({ type: 'X_LOCKIN_SET_SITE', site: 'twitter', enabled: false });
    expect((await dispatch(prediction, feed)).ok).toBe(false);
    expect((await dispatch(prediction, reddit)).ok).toBe(true);
  });

  it('persists and validates the X detail preference', async () => {
    expect((await dispatch({ type: 'X_LOCKIN_SAVE_RULES', rules, skipOpenedTweets: true })).ok).toBe(true);
    expect((storage.x_lockin_settings_v1 as { skipOpenedTweets: boolean }).skipOpenedTweets).toBe(true);
    expect((await dispatch({ type: 'X_LOCKIN_GET_STATE' })).ok).toBe(true);
    expect((await dispatch({ type: 'X_LOCKIN_SAVE_RULES', rules, skipOpenedTweets: 'yes' as unknown as boolean })).ok).toBe(false);
  });

  it('cancels in-flight inference when the feed becomes hidden', async () => {
    await show(feed);
    runCpu.mockImplementationOnce((_job, signal: AbortSignal) =>
      new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason))));
    const pending = dispatch(prediction, feed);
    await vi.waitFor(() => expect(runCpu).toHaveBeenCalledTimes(1));
    await dispatch({ type: 'X_LOCKIN_CLIENT_VISIBILITY', active: false }, feed);
    expect((await pending).ok).toBe(false);
  });

  it('closes the worker on pause and leaves preview available', async () => {
    expect((await dispatch({ type: 'X_LOCKIN_SET_ENABLED', enabled: false }, feed)).ok).toBe(false);
    expect((await dispatch({ type: 'X_LOCKIN_SET_ENABLED', enabled: false })).ok).toBe(true);
    expect(closeCpu).toHaveBeenCalledOnce();
    await show(feed);
    expect((await dispatch(prediction, feed)).ok).toBe(false);
    expect((await dispatch(prediction)).ok).toBe(true);
  });
});
