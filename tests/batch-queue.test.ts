// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BatchInferenceQueue } from '../src/content/batch-queue';
import { TwitterAdapter } from '../src/content/adapters/twitter.adapter';
import { DEFAULT_SETTINGS } from '../src/shared/defaults';
import { createFastPathDecision } from '../src/shared/scoring';

let send: ReturnType<typeof vi.fn>;
let queue: BatchInferenceQueue;
const decision = createFastPathDecision('whitelisted_handle', false);
function tweet(id: string): HTMLElement {
  const el = document.createElement('article');
  el.dataset.testid = 'tweet';
  el.innerHTML = `<a href="/author/status/${id}"></a><div data-testid="tweetText">New AI model benchmark release ${id}</div>`;
  document.body.append(el);
  return el;
}
function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}
beforeEach(() => {
  vi.useFakeTimers();
  document.body.replaceChildren();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  vi.stubGlobal('IntersectionObserver', undefined);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0), 16));
  send = vi.fn();
  vi.stubGlobal('chrome', { runtime: { sendMessage: send } });
  queue = new BatchInferenceQueue(new TwitterAdapter(), DEFAULT_SETTINGS);
});
afterEach(() => { queue.destroy(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('Feed work scheduling', () => {
  it('restores opened X posts and replies, discards stale results, and filters again on back navigation', async () => {
    queue.updateSettings({ ...DEFAULT_SETTINGS, skipOpenedTweets: true });
    queue.resume();
    const job = deferred();
    send.mockReturnValueOnce(job.promise).mockResolvedValue({ ok: true, decisions: [decision, decision] });
    const first = tweet('1');
    const reply = tweet('2');
    queue.observePost(first);
    queue.observePost(reply);
    await vi.advanceTimersByTimeAsync(30);
    history.replaceState({}, '', '/author/status/1');
    queue.refreshRoute();
    job.resolve({ ok: true, decisions: [{ ...decision, verdict: 'filter' }, decision] });
    await vi.advanceTimersByTimeAsync(100);
    expect(first.hasAttribute('data-x-lockin-id')).toBe(false);
    expect(reply.hasAttribute('data-x-lockin-id')).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
    history.replaceState({}, '', '/home');
    queue.refreshRoute();
    await vi.advanceTimersByTimeAsync(100);
    expect(send).toHaveBeenCalledTimes(2);
    expect(first.dataset.xLockinState).toBe('kept');
  });

  it('clears existing pills on opening a status and retains filtering when the option is off', async () => {
    send.mockResolvedValue({ ok: true, decisions: [{ ...decision, verdict: 'filter' }] });
    const el = tweet('1');
    queue.observePost(el);
    await vi.advanceTimersByTimeAsync(100);
    expect(el.querySelector('.x-lockin-btn-peek')).toBeTruthy();
    history.replaceState({}, '', '/i/web/status/1/photo/1');
    queue.refreshRoute();
    expect(el.dataset.xLockinState).toBe('filtered');
    queue.updateSettings({ ...DEFAULT_SETTINGS, skipOpenedTweets: true });
    queue.resume();
    expect(el.hasAttribute('data-x-lockin-state')).toBe(false);
    expect(el.querySelector('.x-lockin-ui')).toBeNull();
    history.replaceState({}, '', '/home');
  });
  it('restores Peek from cache after the site replaces native children', async () => {
    send.mockResolvedValue({ ok: true, decisions: [{ ...decision, verdict: 'filter' }] });
    const el = tweet('1');
    const original = el.innerHTML;
    queue.observePost(el);
    await vi.advanceTimersByTimeAsync(100);
    expect(el.querySelector('.x-lockin-btn-peek')).toBeTruthy();
    el.innerHTML = original;
    queue.observePost(el);
    await vi.advanceTimersByTimeAsync(100);
    expect(el.querySelector('.x-lockin-btn-peek')).toBeTruthy();
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('ignores changing absolute status timestamps in the model input and cache key', async () => {
    send.mockResolvedValue({ ok: true, decisions: [decision] });
    const el = tweet('1');
    const link = el.querySelector('a')!;
    link.href = 'https://x.com/author/status/1';
    link.textContent = '5m';
    queue.observePost(el);
    await vi.advanceTimersByTimeAsync(100);
    link.textContent = '6m';
    queue.observePost(el);
    await vi.advanceTimersByTimeAsync(100);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].states[0].external_link).toBeUndefined();
  });
  it('retries missing results without reclassifying successful posts', async () => {
    send.mockResolvedValueOnce({ ok: true, decisions: [decision, null] })
      .mockResolvedValueOnce({ ok: true, decisions: [decision] });
    queue.observePost(tweet('1'));
    const second = tweet('2');
    queue.observePost(second);
    await vi.advanceTimersByTimeAsync(3200);
    expect(second.dataset.xLockinState).toBe('kept');
    expect(send.mock.calls[1][0].states).toHaveLength(1);
  });
  it('serializes 24 nearby posts into batches of at most eight', async () => {
    const jobs = [deferred(), deferred(), deferred()];
    jobs.forEach((job) => send.mockReturnValueOnce(job.promise));
    for (let i = 0; i < 24; i++) queue.observePost(tweet(String(i)));
    await vi.advanceTimersByTimeAsync(100);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].states).toHaveLength(8);
    jobs[0].resolve({ ok: true, decisions: Array(8).fill(decision) });
    await vi.advanceTimersByTimeAsync(100);
    expect(send).toHaveBeenCalledTimes(2);
    jobs[1].resolve({ ok: true, decisions: Array(8).fill(decision) });
    await vi.advanceTimersByTimeAsync(100);
    expect(send).toHaveBeenCalledTimes(3);
    jobs[2].resolve({ ok: true, decisions: Array(8).fill(decision) });
    await vi.advanceTimersByTimeAsync(100);
  });
  it('classifies duplicate copies once, including copies mounted during an active request', async () => {
    const job = deferred();
    send.mockReturnValueOnce(job.promise);
    queue.observePost(tweet('1'));
    queue.observePost(tweet('1'));
    await vi.advanceTimersByTimeAsync(60);
    expect(send.mock.calls[0][0].states).toHaveLength(1);
    const lateCopy = tweet('1');
    queue.observePost(lateCopy);
    job.resolve({ ok: true, decisions: [decision] });
    await vi.advanceTimersByTimeAsync(200);
    expect(send).toHaveBeenCalledTimes(1);
    expect(lateCopy.dataset.xLockinState).toBe('kept');
  });
  it('discards results and clears all rendered feed/sidebar UI after power-off', async () => {
    const job = deferred();
    send.mockReturnValue(job.promise);
    const el = tweet('1');
    queue.observePost(el);
    await vi.advanceTimersByTimeAsync(60);
    queue.updateSettings({ ...DEFAULT_SETTINGS, enabled: false });
    job.resolve({ ok: true, decisions: [decision] });
    await vi.advanceTimersByTimeAsync(100);
    expect(el.hasAttribute('data-x-lockin-id')).toBe(false);
    queue.observePost(tweet('2'));
    await vi.advanceTimersByTimeAsync(100);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('does no work in hidden tabs and resumes after a visibility pause', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get');
    hidden.mockReturnValue(true);
    const el = tweet('1');
    queue.observePost(el);
    await vi.advanceTimersByTimeAsync(100);
    expect(send).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    send.mockResolvedValue({ ok: true, decisions: [decision] });
    queue.resume();
    await vi.advanceTimersByTimeAsync(100);
    expect(el.dataset.xLockinState).toBe('kept');
  });
  it('reclassifies an edited post with the same ID instead of reusing its old cache entry', async () => {
    send.mockResolvedValue({ ok: true, decisions: [decision] });
    const el = tweet('1');
    queue.observePost(el);
    await vi.advanceTimersByTimeAsync(100);
    el.querySelector('[data-testid="tweetText"]')!.textContent = 'Edited: unrelated new content';
    queue.observePost(el);
    await vi.advanceTimersByTimeAsync(100);
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('reclassifies a changed post that stays inside the observer without a second intersection event', async () => {
    queue.destroy();
    vi.stubGlobal('IntersectionObserver', class {
      private readonly watched = new Set<Element>();
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(element: Element) {
        if (this.watched.has(element)) return;
        this.watched.add(element);
        this.callback([{ isIntersecting: true, target: element }] as IntersectionObserverEntry[], this as unknown as IntersectionObserver);
      }
      unobserve(element: Element) { this.watched.delete(element); }
      disconnect() { this.watched.clear(); }
    });
    queue = new BatchInferenceQueue(new TwitterAdapter(), DEFAULT_SETTINGS);
    send.mockResolvedValue({ ok: true, decisions: [decision] });
    const el = tweet('1');
    queue.observePost(el);
    await vi.advanceTimersByTimeAsync(100);
    el.querySelector('[data-testid="tweetText"]')!.textContent = 'An edit made to the original text';
    queue.observePost(el);
    await vi.advanceTimersByTimeAsync(100);
    expect(send).toHaveBeenCalledTimes(2);
    expect(el.dataset.xLockinState).toBe('kept');
  });
  it('never applies an old result to a recycled node', async () => {
    const job = deferred();
    send.mockReturnValueOnce(job.promise);
    const el = tweet('1');
    queue.observePost(el);
    await vi.advanceTimersByTimeAsync(60);
    el.querySelector('a')!.href = '/author/status/2';
    job.resolve({ ok: true, decisions: [decision] });
    await vi.advanceTimersByTimeAsync(100);
    expect(el.hasAttribute('data-x-lockin-id')).toBe(false);
  });
  it('replays cached posts without new inference and leaves posts visible on IPC failure', async () => {
    send.mockResolvedValueOnce({ ok: true, decisions: [decision] });
    const el = tweet('1');
    queue.observePost(el);
    await vi.advanceTimersByTimeAsync(100);
    el.remove();
    queue.unobservePost(el);
    const replacement = tweet('1');
    queue.observePost(replacement);
    await vi.advanceTimersByTimeAsync(100);
    expect(send).toHaveBeenCalledTimes(1);
    expect(replacement.dataset.xLockinState).toBe('kept');
    send.mockRejectedValueOnce(new Error('Host closed'));
    const untouched = tweet('3');
    queue.observePost(untouched);
    await vi.advanceTimersByTimeAsync(100);
    expect(untouched.hasAttribute('data-x-lockin-state')).toBe(false);
    expect(send).toHaveBeenCalledTimes(2);
  });
});
