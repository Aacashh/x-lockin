// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeedMessage } from '../src/shared/feed';
import { DEFAULT_SETTINGS } from '../src/shared/defaults';

const send = vi.fn();
let enabled: boolean;
beforeEach(() => {
  vi.resetModules();
  send.mockReset();
  enabled = true;
  send.mockImplementation(async (message: FeedMessage) => {
    if (message.type === 'X_LOCKIN_SET_ENABLED') enabled = message.enabled;
    if (message.type === 'X_LOCKIN_GET_STATE') return { ok: true, settings: { ...DEFAULT_SETTINGS, enabled }, status: { state: 'idle' } };
    if (message.type === 'X_LOCKIN_CLASSIFY') return { ok: true, decisions: [{ verdict: 'keep', winningCategory: { label: 'Photography' } }], latencyMs: 24 };
    return { ok: true };
  });
  vi.stubGlobal('chrome', { runtime: { sendMessage: send } });
});
afterEach(() => vi.unstubAllGlobals());

describe('Browser filtering controls', () => {
  it('shows power, strictness and site switches without companion setup', async () => {
    document.documentElement.innerHTML = readFileSync('src/popup/popup.html', 'utf8');
    await import('../src/popup/popup');
    const power = document.querySelector<HTMLButtonElement>('#power')!;
    await vi.waitFor(() => expect(power.textContent).toBe('Pause filtering'));
    power.click();
    await vi.waitFor(() => expect(power.textContent).toBe('Resume filtering'));
    document.querySelector<HTMLInputElement>('#reddit')!.click();
    expect(send).toHaveBeenCalledWith({ type: 'X_LOCKIN_SET_SITE', site: 'reddit', enabled: false });
  });

  it('saves hide-only preferences and previews current edits', async () => {
    document.documentElement.innerHTML = readFileSync('src/options/preferences.html', 'utf8');
    await import('../src/options/preferences');
    const save = document.querySelector<HTMLButtonElement>('#save')!;
    await vi.waitFor(() => expect(save.disabled).toBe(false));
    document.querySelector<HTMLTextAreaElement>('#keep')!.value = '';
    document.querySelector<HTMLTextAreaElement>('#hide')!.value = 'Sports rumors: gossip';
    document.querySelector<HTMLInputElement>('#skip-opened-tweets')!.checked = true;
    save.click();
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({
      type: 'X_LOCKIN_SAVE_RULES', finishSetup: false, skipOpenedTweets: true, rules: { topics: [], noiseTopics: [{ label: 'Sports rumors', hints: 'gossip' }] },
    }));
    document.querySelector<HTMLButtonElement>('#test')!.click();
    await vi.waitFor(() => expect(document.querySelector('#result')?.textContent).toBe('Keep · Photography'));
  });
});
