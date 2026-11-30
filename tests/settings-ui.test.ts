// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let powered = true;
const sendMessage = vi.fn(async (message: { type: string; enabled?: boolean }) => {
  if (message.type === 'X_LOCKIN_SET_ENABLED') powered = message.enabled === true;
  if (message.type === 'X_LOCKIN_GPU_STATUS' || message.type === 'X_LOCKIN_SET_ENABLED') {
    return { ok: true, status: powered ? { status: 'ready', device: 'RTX 2060' } : { status: 'paused' } };
  }
  if (message.type === 'X_LOCKIN_CLASSIFY') return {
    ok: true,
    latencyMs: 88,
    decisions: [{ verdict: 'keep', winningCategory: { label: 'Photography' }, answerConfidence: 0.95 }],
  };
  return { ok: true };
});

function field(id: string): HTMLTextAreaElement {
  return document.querySelector<HTMLTextAreaElement>(id)!;
}

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  powered = true;
  vi.stubGlobal('chrome', { runtime: { sendMessage } });
  document.documentElement.innerHTML = readFileSync('src/popup/popup.html', 'utf8');
  await import('../src/popup/popup');
  await vi.waitFor(() => expect(document.querySelector('#gpu-status')?.textContent).toContain('RTX 2060'));
});
afterEach(() => { window.dispatchEvent(new Event('pagehide')); vi.unstubAllGlobals(); });

describe('Category editor', () => {
  it('shows previously kept categories and saves both lists with optional hints', async () => {
    expect(field('#topics').value).toContain('Hiring & Jobs');
    expect(field('#topics').value).not.toContain('Engagement Bait');
    expect(sendMessage).toHaveBeenCalledTimes(1);
    field('#topics').value = 'Photography: macro, lenses\nChess';
    field('#noise-topics').value = 'Celebrity gossip: scandals, rumors';
    document.querySelector<HTMLButtonElement>('#save-topics')!.click();
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith({
      type: 'X_LOCKIN_SAVE_TOPICS', topics: [
        { label: 'Photography', hints: 'macro, lenses' },
        { label: 'Chess', hints: '' },
      ], noiseTopics: [{ label: 'Celebrity gossip', hints: 'scandals, rumors' }],
    }));
  });

  it('uses the current category draft and shows inference time for a deliberate test', async () => {
    field('#topics').value = 'Photography';
    field('#noise-topics').value = 'Celebrity gossip';
    field('#sample').value = 'Shot with a macro lens at f/8.';
    document.querySelector<HTMLButtonElement>('#test-post')!.click();
    await vi.waitFor(() => expect(document.querySelector('#test-result')?.textContent).toContain('88 ms inference'));
    expect(document.querySelector('#test-result')?.textContent).toContain('Keep · Photography');
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'X_LOCKIN_CLASSIFY',
      states: ['Shot with a macro lens at f/8.'],
      topics: [{ label: 'Photography', hints: '' }],
      noiseTopics: [{ label: 'Celebrity gossip', hints: '' }],
    });
  });

  it('confirms an unloaded GPU and disables preview while filtering is off', async () => {
    const toggle = document.querySelector<HTMLButtonElement>('#toggle-enabled')!;
    toggle.click();
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith({ type: 'X_LOCKIN_SET_ENABLED', enabled: false }));
    await vi.waitFor(() => expect(document.querySelector('#gpu-status')?.textContent).toContain('GPU memory released'));
    expect(document.querySelector<HTMLButtonElement>('#test-post')?.disabled).toBe(true);
    expect(toggle.textContent).toBe('Turn on filtering');
  });
});
