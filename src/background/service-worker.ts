import type { StateInput } from '../laya/types';
import { getSettings, subscribeSettingsChanged, updateSettings, hasSavedSettings } from '../shared/storage';
import { getTopics, validateTopicRules, type Topic } from '../shared/topics';
import { STRENGTHS, siteFromUrl, type FeedDecision, type FeedMessage, type Strength } from '../shared/feed';
import { literalTopic, modelInput } from '../shared/semantic';
import { BatchCache, cacheDigest, LRUCache } from '../shared/cache';
import { runCpu, closeCpu, modelStatus } from './cpu-client';
import { exampleId, readProfile, writeProfile } from './examples';

const visibilityPrefix = 'x_lockin_visible:';
const settingsPage = 'src/options/preferences.html';
const extensionPages = [settingsPage, 'src/popup/popup.html'];
const requests = new Map<string, Set<AbortController>>();
const predictionCachePrefix = 'x_lockin_prediction_v2:';
const predictions = new BatchCache<FeedDecision | null>(1000, {
  async load() {
    return Object.entries(await chrome.storage.session.get(null)).flatMap(([key, value]) => {
      if (!key.startsWith(predictionCachePrefix)) return [];
      const digest = key.slice(predictionCachePrefix.length);
      const decision = value as FeedDecision | null;
      if (!/^[a-f0-9]{64}$/.test(digest) || !(decision === null ||
          (['keep', 'filter', 'borderline'].includes(decision?.verdict) && typeof decision?.winningCategory?.label === 'string'))) return [];
      return [[digest, decision] as [string, FeedDecision | null]];
    });
  },
  async save(entries, removed) {
    if (removed.length) await chrome.storage.session.remove(removed.map((key) => predictionCachePrefix + key));
    if (entries.length) await chrome.storage.session.set(Object.fromEntries(entries.map(([key, value]) => [predictionCachePrefix + key, value])));
  },
});
let writes = Promise.resolve();
let modelVersion: Promise<string> | undefined;

function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const result = writes.then(operation);
  writes = result.then(() => {}, () => {});
  return result;
}

function artifactVersion(): Promise<string> {
  return modelVersion ??= fetch(chrome.runtime.getURL('model/config.json'))
    .then(async (response) => {
      if (!response.ok) throw new Error('The bundled model is missing.');
      return (await response.json() as { id: string }).id;
    }).catch((error: unknown) => { modelVersion = undefined; throw error; });
}

function feedClient(sender: chrome.runtime.MessageSender) {
  const site = siteFromUrl(sender.url);
  if (!site || sender.tab?.id === undefined || sender.frameId !== 0) throw new Error('Expected an X or Reddit feed.');
  return { site, key: visibilityPrefix + sender.tab.id + ':' + (sender.documentId ?? '') };
}

function abort(client?: string): void {
  const groups = client ? [requests.get(client)] : requests.values();
  for (const group of groups) for (const request of group ?? []) request.abort();
}

async function visible(sender: chrome.runtime.MessageSender, key: string): Promise<boolean> {
  if (sender.tab?.id === undefined) return false;
  const tab = await chrome.tabs.get(sender.tab.id);
  return tab.active && Boolean((await chrome.storage.session.get(key))[key]);
}

function stateInput(input: unknown): StateInput {
  if (typeof input === 'string') return input.slice(0, 3000);
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected post text.');
  const fields = ['text', 'quoted_text', 'external_link', 'subreddit'];
  const values = Object.entries(input);
  if (values.length > 12) throw new Error('Too many post fields.');
  return Object.fromEntries(values.filter(([key, value]) => fields.includes(key) && typeof value === 'string')
    .map(([key, value]) => [key, (value as string).slice(0, 3000)]));
}

// Share concurrent checks too. A failed Chrome call must be retryable.
const languageChecks = new LRUCache<string, Promise<boolean>>(1000);
async function isEnglish(primary: string): Promise<boolean> {
  const key = await cacheDigest(primary);
  const cached = languageChecks.get(key);
  if (cached) return cached;
  const check = chrome.i18n.detectLanguage(primary).then(({ isReliable, languages }) =>
    languages[0]?.language === 'en' && languages[0].percentage >= 75 &&
    (isReliable || (languages[0].percentage === 100 && primary.split(/\s+/).length >= 4)));
  languageChecks.set(key, check);
  void check.catch(() => {
    if (languageChecks.get(key) === check) languageChecks.delete(key);
  });
  return check;
}

async function prepare(input: unknown, hide: Topic[]): Promise<{ text: string | null; decision?: FeedDecision }> {
  const { text, primary } = modelInput(stateInput(input));
  const match = literalTopic(primary, hide);
  if (match) return { text, decision: { verdict: 'filter', winningCategory: { label: match.label }, reason: 'hidden_topic', canGiveFeedback: true } };
  if ((primary.match(/\p{L}/gu)?.length ?? 0) < 15) {
    return { text: null, decision: { verdict: 'borderline', winningCategory: { label: 'Too little text' }, reason: 'insufficient_text' } };
  }
  if (!(await isEnglish(primary))) {
    return { text: null, decision: { verdict: 'borderline', winningCategory: { label: 'Language uncertain' }, reason: 'unsupported_language' } };
  }
  return { text };
}

function strength(value: unknown): Strength {
  if (STRENGTHS.includes(value as Strength)) return value as Strength;
  throw new Error('Choose Relaxed, Balanced, or Strict.');
}

async function withRequest<T>(key: string, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const group = requests.get(key) ?? new Set<AbortController>();
  requests.set(key, group);
  group.add(controller);
  try { return await work(controller.signal); } finally {
    group.delete(controller);
    if (group.size === 0 && requests.get(key) === group) requests.delete(key);
  }
}

async function predict(message: Extract<FeedMessage, { type: 'X_LOCKIN_CLASSIFY' }>, sender: chrome.runtime.MessageSender, preview: boolean) {
  if (!Array.isArray(message.states) || message.states.length < 1 || message.states.length > 8) throw new Error('Expected 1–8 posts.');
  const client = preview ? undefined : feedClient(sender);
  return await withRequest(client?.key ?? 'preview', async (signal) => {
    const started = performance.now();
    const settings = await getSettings();
    if (client && (!settings.enabled || settings.onboarded === false || settings.sites?.[client.site] === false ||
      !(await visible(sender, client.key)))) throw new Error('Filtering is paused for this tab.');
    const rules = validateTopicRules(preview && message.rules ? message.rules : { topics: getTopics(settings), noiseTopics: settings.noiseTopics });
    const inputs = await Promise.all(message.states.map((state) => prepare(state, rules.noiseTopics)));
    if (inputs.every(({ decision }) => decision)) return { decisions: inputs.map(({ decision }) => decision ?? null), latencyMs: performance.now() - started };
    const model = await artifactVersion();
    const profile = await readProfile().catch(() => undefined);
    signal.throwIfAborted();
    const activeStrength = preview && message.strength ? strength(message.strength) : settings.strength ?? 'balanced';
    const examples = profile?.model === model ? profile.examples : [];
    const scope = await cacheDigest([model, rules, activeStrength, settings.feedbackRevision ?? 0, profile?.revision ?? 0]);
    const keyed = await Promise.all(inputs.map(async ({ text, decision }) =>
      decision ? undefined : [await cacheDigest([scope, text]), text] as const));
    const texts = new Map(keyed.flatMap((entry) => entry ? [entry] : []));
    const keys = keyed.flatMap((entry) => entry ? [entry[0]] : []);
    const decisions = await predictions.getMany(keys, signal, async (missing, sharedSignal) => {
      const result = await runCpu({ kind: 'classify', texts: missing.map((key) => texts.get(key) ?? null),
        rules, strength: activeStrength, examples }, sharedSignal);
      if (!('decisions' in result)) throw new Error('Unexpected model response.');
      return result.decisions;
    });
    let index = 0;
    return { decisions: inputs.map(({ decision }) => decision ?? decisions[index++]), latencyMs: performance.now() - started };
  });
}

async function feedback(message: Extract<FeedMessage, { type: 'X_LOCKIN_FEEDBACK' }>, sender: chrome.runtime.MessageSender) {
  const { key, site } = feedClient(sender);
  return await withRequest(key, async (signal) => {
    const settings = await getSettings();
    if (!settings.enabled || settings.onboarded === false || settings.sites?.[site] === false ||
        !(await visible(sender, key))) throw new Error('Filtering is paused.');
    if (!['more', 'less', 'undo'].includes(message.choice) || typeof message.postId !== 'string' || message.postId.length > 300) {
      throw new Error('Invalid feedback.');
    }
    const { text } = await prepare(message.state, settings.noiseTopics);
    if (!text) throw new Error('There is too little English text to learn from this post.');
    const id = await exampleId(site, message.postId, text);
    const model = await artifactVersion();
    const result = message.choice === 'undo' ? undefined : await runCpu({ kind: 'embed', text }, signal);
    await serialize(async () => {
      signal.throwIfAborted();
      const profile = await readProfile();
      const examples = profile?.model === model ? profile.examples.filter((item) => item.id !== id) : [];
      if (result && 'vector' in result && message.choice !== 'undo') examples.push({ id, choice: message.choice, vector: result.vector });
      await writeProfile({ model, revision: (profile?.revision ?? 0) + 1, examples: examples.slice(-100) });
      await updateSettings({ feedbackRevision: ((await getSettings()).feedbackRevision ?? 0) + 1 });
    });
  });
}

async function badge(): Promise<void> {
  const settings = await getSettings();
  await chrome.action.setBadgeText({ text: settings.enabled && settings.onboarded !== false ? '' : 'OFF' });
  await chrome.action.setBadgeBackgroundColor({ color: '#52525b' });
}

chrome.runtime.onInstalled.addListener(({ reason }) => {
  void (async () => {
    if (!(await hasSavedSettings())) {
      await updateSettings({ onboarded: false, enabled: false });
      if (reason === 'install') await chrome.tabs.create({ url: chrome.runtime.getURL(settingsPage) });
    }
    await badge();
  })().catch(console.warn);
});
chrome.runtime.onStartup.addListener(() => { void badge().catch(console.warn); });
subscribeSettingsChanged(() => {
  // Content scripts also invalidate their render generation when preferences change.
  void badge().catch(console.warn);
});
chrome.tabs.onRemoved.addListener((tabId) => {
  void (async () => {
    const prefix = visibilityPrefix + tabId + ':';
    for (const key of requests.keys()) if (key.startsWith(prefix)) abort(key);
    const keys = Object.keys(await chrome.storage.session.get(null)).filter((key) => key.startsWith(prefix));
    await chrome.storage.session.remove(keys);
  })().catch(console.warn);
});

async function handle(message: FeedMessage, sender: chrome.runtime.MessageSender) {
  const trusted = extensionPages.some((path) => sender.url === chrome.runtime.getURL(path));
  if (message.type === 'X_LOCKIN_CLASSIFY') return await predict(message, sender, trusted);
  if (message.type === 'X_LOCKIN_FEEDBACK') return await feedback(message, sender);
  if (message.type === 'X_LOCKIN_CLIENT_VISIBILITY') {
    const { key } = feedClient(sender);
    if (message.active === true) await chrome.storage.session.set({ [key]: true });
    else { abort(key); await chrome.storage.session.remove(key); }
    return;
  }
  if (!trusted) throw new Error('Expected the extension popup or setup page.');
  switch (message.type) {
    case 'X_LOCKIN_GET_STATE': {
      const [settings, status, profile, model] = await Promise.all([
        getSettings(), modelStatus(), readProfile().catch(() => undefined), artifactVersion().catch(() => undefined),
      ]);
      return { settings, status, personalizationNeedsReset: Boolean(profile?.examples.length && model && profile.model !== model) };
    }
    case 'X_LOCKIN_SET_ENABLED':
      if (typeof message.enabled !== 'boolean') throw new Error('Invalid power state.');
      return await serialize(async () => {
        if ((await getSettings()).onboarded === false) throw new Error('Finish setup to enable filtering.');
        await updateSettings({ enabled: message.enabled });
        if (!message.enabled) { abort(); await closeCpu(); }
      });
    case 'X_LOCKIN_SAVE_RULES': {
      const rules = validateTopicRules(message.rules);
      const nextStrength = message.strength === undefined ? undefined : strength(message.strength);
      const sites = message.sites;
        if (message.skipOpenedTweets !== undefined && typeof message.skipOpenedTweets !== 'boolean') throw new Error('Invalid X detail setting.');
      if (sites && (typeof sites.twitter !== 'boolean' || typeof sites.reddit !== 'boolean')) throw new Error('Invalid site settings.');
      return await serialize(async () => {
        if ((await getSettings()).onboarded === false && message.finishSetup !== true) throw new Error('Finish setup to save.');
        await updateSettings({
          ...rules, ...(nextStrength ? { strength: nextStrength } : {}),
            ...(message.skipOpenedTweets !== undefined ? { skipOpenedTweets: message.skipOpenedTweets } : {}),
          ...(sites ? { sites: { twitter: sites.twitter, reddit: sites.reddit } } : {}),
          ...(message.finishSetup === true ? { onboarded: true, enabled: message.enabled !== false } :
            typeof message.enabled === 'boolean' ? { enabled: message.enabled } : {}),
        });
        abort();
        if (message.enabled === false) await closeCpu();
      });
    }
    case 'X_LOCKIN_SET_STRENGTH':
      return await serialize(async () => { await updateSettings({ strength: strength(message.strength) }); abort(); });
    case 'X_LOCKIN_SET_SITE':
      if (!['twitter', 'reddit'].includes(message.site) || typeof message.enabled !== 'boolean') throw new Error('Invalid site settings.');
      return await serialize(async () => {
        const settings = await getSettings();
        await updateSettings({ sites: { twitter: true, reddit: true, ...settings.sites, [message.site]: message.enabled } });
        abort();
      });
    case 'X_LOCKIN_RESET_FEEDBACK':
      return await serialize(async () => {
        await writeProfile({ model: await artifactVersion(), revision: 0, examples: [] });
        const settings = await getSettings();
        await updateSettings({
          feedbackRevision: (settings.feedbackRevision ?? 0) + 1,
          feedbackResetRevision: (settings.feedbackResetRevision ?? 0) + 1,
        });
        abort();
      });
    case 'X_LOCKIN_RETRY_MODEL':
      return await serialize(async () => { abort(); await closeCpu(); });
    default:
      throw new Error('Unsupported message.');
  }
}

chrome.runtime.onMessage.addListener((message: FeedMessage, sender, reply) => {
  if (typeof message?.type !== 'string' || !message.type.startsWith('X_LOCKIN_')) return false;
  void handle(message, sender).then(
    (result) => reply({ ok: true, ...result }),
    (error: unknown) => reply({ ok: false, error: error instanceof Error ? error.message : 'X-LockIn could not complete the request.' }),
  );
  return true;
});
