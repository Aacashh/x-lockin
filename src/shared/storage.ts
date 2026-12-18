/**
 * @fileoverview Typed `chrome.storage.local` wrapper for settings & session telemetry,
 * with automatic in-memory fallback when running outside an extension (e.g. Vitest).
 */

import {
  DEFAULT_SETTINGS,
  DEFAULT_STATS,
  getCategoryAction,
  type LockInSettings,
  type SessionStats,
} from './defaults';

const SETTINGS_KEY = 'x_lockin_settings_v1';
const STATS_KEY = 'x_lockin_stats_v1';

function hasChromeStorage(): boolean {
  return typeof chrome !== 'undefined' && Boolean(chrome.storage?.local);
}

let memorySettings: LockInSettings = structuredClone(DEFAULT_SETTINGS);
let memoryStats: SessionStats = { ...DEFAULT_STATS };

function mergeSettings(raw: Partial<LockInSettings> | undefined): LockInSettings {
  if (!raw) return structuredClone(DEFAULT_SETTINGS);
  return {
    ...DEFAULT_SETTINGS,
    ...raw,
    skipOpenedTweets: raw.skipOpenedTweets === true,
    onboarded: raw.onboarded !== false,
    strength: raw.strength === 'relaxed' || raw.strength === 'strict' ? raw.strength : 'balanced',
    sites: { twitter: raw.sites?.twitter !== false, reddit: raw.sites?.reddit !== false },
    feedbackRevision: raw.feedbackRevision ?? 0,
    noiseTopics: Array.isArray(raw.noiseTopics) ? raw.noiseTopics : [],
    // This build has one reviewed English model; legacy URLs/language switches
    // must not silently load a different checkpoint or pretend to route languages.
    modelSourceUrl: DEFAULT_SETTINGS.modelSourceUrl,
    multilingual: false,
    stateFields: {
      ...DEFAULT_SETTINGS.stateFields,
      ...(raw.stateFields ?? {}),
    },
    weights: {
      ...DEFAULT_SETTINGS.weights,
      ...(raw.weights ?? {}),
    },
    categories:
      Array.isArray(raw.categories) && raw.categories.length > 0
        ? raw.categories.map((cat) => {
            const action = getCategoryAction(cat);
            return {
              ...cat,
              action,
              enabled: action === 'show',
            };
          })
        : structuredClone(DEFAULT_SETTINGS.categories),
    densityRubric: raw.densityRubric ?? { ...DEFAULT_SETTINGS.densityRubric },
    whitelistedHandles: Array.isArray(raw.whitelistedHandles) ? raw.whitelistedHandles : [],
    mutedHandles: Array.isArray(raw.mutedHandles) ? raw.mutedHandles : [],
  };
}

export async function getSettings(): Promise<LockInSettings> {
  if (!hasChromeStorage()) return structuredClone(memorySettings);
  const res = await chrome.storage.local.get(SETTINGS_KEY);
  return mergeSettings((res[SETTINGS_KEY] ?? { onboarded: false, enabled: false }) as Partial<LockInSettings>);
}

export async function hasSavedSettings(): Promise<boolean> {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  return stored[SETTINGS_KEY] !== undefined;
}

export async function saveSettings(next: LockInSettings): Promise<void> {
  memorySettings = structuredClone(next);
  if (hasChromeStorage()) {
    await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  }
}

/** Save through the coordinator so old feed work is paused before reloading. */
export async function applySettingsAndReload(settings: LockInSettings): Promise<number> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    await saveSettings(settings);
    return 0;
  }
  const response = await chrome.runtime.sendMessage({ type: 'X_LOCKIN_APPLY_SETTINGS', settings });
  if (!response?.ok) throw new Error(response?.error ?? 'Could not apply settings.');
  return response.reloadFailures ?? 0;
}

export async function updateSettings(
  patch: Partial<LockInSettings>,
): Promise<LockInSettings> {
  const current = await getSettings();
  const merged = mergeSettings({ ...current, ...patch });
  await saveSettings(merged);
  return merged;
}

export async function getStats(): Promise<SessionStats> {
  if (!hasChromeStorage()) return { ...memoryStats };
  const res = await chrome.storage.local.get(STATS_KEY);
  const raw = res[STATS_KEY] as Partial<SessionStats> | undefined;
  return { ...DEFAULT_STATS, ...(raw ?? {}) };
}

export async function incrementStats(delta: Partial<SessionStats>): Promise<SessionStats> {
  const cur = await getStats();
  const next: SessionStats = {
    postsEvaluated: cur.postsEvaluated + (delta.postsEvaluated ?? 0),
    signalShown: cur.signalShown + (delta.signalShown ?? 0),
    distractionsFiltered: cur.distractionsFiltered + (delta.distractionsFiltered ?? 0),
    borderlineCount: cur.borderlineCount + (delta.borderlineCount ?? 0),
    peekCount: cur.peekCount + (delta.peekCount ?? 0),
    lastUpdatedAt: Date.now(),
  };
  memoryStats = next;
  if (hasChromeStorage()) {
    await chrome.storage.local.set({ [STATS_KEY]: next });
  }
  return next;
}

export async function resetStats(): Promise<SessionStats> {
  const next: SessionStats = { ...DEFAULT_STATS, lastUpdatedAt: Date.now() };
  memoryStats = next;
  if (hasChromeStorage()) {
    await chrome.storage.local.set({ [STATS_KEY]: next });
  }
  return next;
}

export function subscribeSettingsChanged(
  callback: (newSettings: LockInSettings) => void,
): () => void {
  if (!hasChromeStorage() || !chrome.storage.onChanged) {
    return () => {};
  }
  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ) => {
    if (areaName === 'local' && changes[SETTINGS_KEY]) {
      callback(
        mergeSettings(changes[SETTINGS_KEY].newValue as Partial<LockInSettings> | undefined),
      );
    }
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}
