import { classifyPosts, controlGpu, getGpuStatus, type GpuStatus } from '../shared/gpu';
import type { RuntimeMessage } from '../shared/messages';
import { getSettings, subscribeSettingsChanged, updateSettings } from '../shared/storage';
import { getTopics, validateTopics } from '../shared/topics';

type ClassifyMessage = Extract<RuntimeMessage, { type: 'X_LOCKIN_CLASSIFY' }>;
const VISIBILITY_PREFIX = 'x_lockin_visible:';
const FEED_ORIGINS = new Set(['https://x.com', 'https://twitter.com', 'https://www.reddit.com', 'https://reddit.com']);
const requests = new Map<string, Set<AbortController>>();
let settingsWrite = Promise.resolve();

async function serializeSettings<T>(operation: () => Promise<T>): Promise<T> {
  const previous = settingsWrite;
  let release!: () => void;
  settingsWrite = new Promise<void>((resolve) => { release = resolve; });
  await previous;
  try {
    return await operation();
  } finally {
    release();
  }
}

function isPopup(sender: chrome.runtime.MessageSender): boolean {
  return sender.url === chrome.runtime.getURL('src/popup/popup.html');
}

function feedClient(sender: chrome.runtime.MessageSender): string {
  const origin = sender.url && new URL(sender.url).origin;
  if (sender.tab?.id === undefined || sender.frameId !== 0 || !origin || !FEED_ORIGINS.has(origin)) {
    throw new Error('This request must come from an X or Reddit feed.');
  }
  return VISIBILITY_PREFIX + sender.tab.id + ':' + (sender.documentId ?? '');
}

function cancel(client: string): void {
  for (const request of requests.get(client) ?? []) request.abort();
}

async function predict(message: ClassifyMessage, sender: chrome.runtime.MessageSender) {
  if (!Array.isArray(message.states) || message.states.length < 1 || message.states.length > 8) {
    throw new Error('Expected 1–8 posts.');
  }
  const preview = isPopup(sender);
  const client = preview ? 'popup' : feedClient(sender);
  const controller = new AbortController();
  const pending = requests.get(client) ?? new Set<AbortController>();
  requests.set(client, pending);
  pending.add(controller);
  try {
    const settings = await getSettings();
    if (!settings.enabled) throw new Error('Filtering is off.');
    if (!preview) {
      const visibility = await chrome.storage.session.get(client);
      if (!sender.tab?.active || !visibility[client]) {
        throw new Error('Filtering is paused for this tab.');
      }
    }
    controller.signal.throwIfAborted();
    const topics = preview ? validateTopics(message.topics) : getTopics(settings);
    const noiseTopics = preview ? validateTopics(message.noiseTopics ?? [], true) : settings.noiseTopics;
    if (!topics.length) return { ok: true, decisions: [] };
    return { ok: true, ...await classifyPosts(message.states, { topics, noiseTopics }, controller.signal) };
  } finally {
    pending.delete(controller);
    if (!pending.size) requests.delete(client);
  }
}

async function syncBadge(): Promise<void> {
  try {
    const { enabled } = await getSettings();
    await chrome.action.setBadgeText({ text: enabled ? '' : 'OFF' });
    if (!enabled) await chrome.action.setBadgeBackgroundColor({ color: '#52525b' });
  } catch (error) {
    console.warn('Could not update the extension badge.', error);
  }
}

chrome.runtime.onInstalled.addListener(() => { void syncBadge(); });
chrome.runtime.onStartup.addListener(() => { void syncBadge(); });
subscribeSettingsChanged(() => {
  for (const client of requests.keys()) cancel(client);
  void syncBadge();
});

chrome.tabs.onRemoved.addListener((id) => {
  void (async () => {
    const prefix = VISIBILITY_PREFIX + id + ':';
    for (const key of requests.keys()) if (key.startsWith(prefix)) cancel(key);
    const stored = await chrome.storage.session.get(null);
    await chrome.storage.session.remove(Object.keys(stored).filter((key) => key.startsWith(prefix)));
  })().catch(console.warn);
});

async function handle(message: RuntimeMessage, sender: chrome.runtime.MessageSender) {
  if (message.type === 'X_LOCKIN_CLASSIFY') return await predict(message, sender);
  if (message.type === 'X_LOCKIN_CLIENT_VISIBILITY') {
    const client = feedClient(sender);
    if (message.active) await chrome.storage.session.set({ [client]: true });
    else {
      cancel(client);
      await chrome.storage.session.remove(client);
    }
    return { ok: true };
  }
  if (!isPopup(sender)) throw new Error('This request must come from the extension popup.');
  if (message.type === 'X_LOCKIN_GPU_STATUS') return { ok: true, status: await getGpuStatus() };
  if (message.type === 'X_LOCKIN_GPU_LOAD') {
    if (!(await getSettings()).enabled) throw new Error('Filtering is off.');
    return { ok: true, status: await controlGpu('load') };
  }
  if (message.type === 'X_LOCKIN_SAVE_TOPICS') {
    const topics = validateTopics(message.topics);
    const noiseTopics = validateTopics(message.noiseTopics, true);
    await serializeSettings(async () => { await updateSettings({ topics, noiseTopics }); });
    return { ok: true };
  }
  if (message.type === 'X_LOCKIN_SET_ENABLED') {
    return await serializeSettings(async () => {
      if (!message.enabled) {
        await updateSettings({ enabled: false });
        for (const client of requests.keys()) cancel(client);
      }
      let status: GpuStatus | undefined;
      let gpuError: string | undefined;
      try {
        status = await controlGpu(message.enabled ? 'enable' : 'unload');
      } catch (error) {
        gpuError = error instanceof Error ? error.message : String(error);
      }
      if (message.enabled) await updateSettings({ enabled: true });
      return { ok: true, status, gpuError };
    });
  }
  throw new Error('Unsupported message.');
}

chrome.runtime.onMessage.addListener((message: RuntimeMessage, sender, respond) => {
  if (!['X_LOCKIN_CLASSIFY', 'X_LOCKIN_GPU_STATUS', 'X_LOCKIN_GPU_LOAD', 'X_LOCKIN_SAVE_TOPICS', 'X_LOCKIN_CLIENT_VISIBILITY', 'X_LOCKIN_SET_ENABLED'].includes(message?.type)) return false;
  void (async () => {
    try {
      respond(await handle(message, sender));
    } catch (error) {
      respond({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  })();
  return true;
});
