/** Viewport-only micro-batching with one request in flight and stale-result guards. */
import type { StateInput } from '../laya/types';
import { computeSettingsFingerprint, LRUCache } from '../shared/cache';
import type { LockInSettings } from '../shared/defaults';
import type { FeedDecision, GpuBatch } from '../shared/gpu';
import type { ErrorResponse } from '../shared/messages';
import { getTopics } from '../shared/topics';
import type { PlatformAdapter } from './adapters/adapter.interface';
import { isNewsOrTrendElement } from './adapters/twitter.adapter';
import { applyPostDecisionUI, clearPostUI } from './ui-renderer';

interface QueuedPost {
  readonly element: HTMLElement;
  readonly postId: string;
  readonly state: StateInput;
  readonly key: string;
}

export class BatchInferenceQueue {
  private readonly cache = new LRUCache<string, FeedDecision>(2000);
  private readonly pending = new Map<HTMLElement, QueuedPost>();
  private readonly inFlight = new Map<HTMLElement, string>();
  private readonly renderedKeys = new WeakMap<HTMLElement, string>();
  private observer: IntersectionObserver | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private paused = false;
  private retryAt = 0;
  private epoch = 0;
  private fingerprint: string;
  private hasTopics: boolean;

  constructor(
    private readonly adapter: PlatformAdapter,
    private settings: LockInSettings,
  ) {
    this.fingerprint = computeSettingsFingerprint(settings);
    this.hasTopics = getTopics(settings).length > 0;
    this.syncNews();
    if (typeof IntersectionObserver !== 'undefined') {
      this.observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          const el = entry.target as HTMLElement;
          if (entry.isIntersecting) this.processElement(el);
          else this.pending.delete(el);
        }
      }, { rootMargin: '200px 0px', threshold: 0.01 });
    }
  }

  private get active(): boolean {
    return this.settings.enabled && this.hasTopics && !this.paused && !document.hidden;
  }

  private syncNews(): void {
    if (this.settings.enabled && this.adapter.platformId === 'twitter') document.documentElement.setAttribute('data-x-lockin-news', this.settings.newsSectionMode);
    else document.documentElement.removeAttribute('data-x-lockin-news');
  }

  pause(): void {
    this.paused = true;
    this.epoch++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending.clear();
    this.retryAt = 0;
    this.inFlight.clear();
    this.observer?.disconnect();
  }

  resume(): void {
    this.paused = false;
    if (this.active) this.scan();
  }

  private scan(): void {
    for (const el of this.adapter.getPostElements(document)) this.observePost(el);
  }

  updateSettings(next: LockInSettings): void {
    const changed = computeSettingsFingerprint(next) !== this.fingerprint;
    this.pause();
    this.settings = next;
    this.hasTopics = getTopics(next).length > 0;
    this.fingerprint = computeSettingsFingerprint(next);
    this.syncNews();
    if (changed) {
      this.cache.clear();
      this.clearAllRendered();
    }
    // The caller decides when to resume (Apply holds the page until reload).
  }

  clearAllRendered(): void {
    // Includes sidebar news, outside <main>.
    for (const el of document.querySelectorAll<HTMLElement>('[data-x-lockin-id]')) clearPostUI(el);
  }

  observePost(el: HTMLElement): void {
    if (!this.active || !el.isConnected) return;
    const previousId = el.getAttribute('data-x-lockin-id');
    const currentId = this.adapter.extractPostId(el);
    if (previousId === currentId) {
      const oldKey = this.renderedKeys.get(el);
      if (!oldKey) return;
      const state = this.adapter.extractState(el, this.settings.stateFields);
      if (oldKey === `${this.fingerprint}:${currentId}:${computeSettingsFingerprint(state)}`) return;
    }
    if (previousId) clearPostUI(el); // X can recycle the same node for another post.
    if (isNewsOrTrendElement(el) && this.settings.newsSectionMode !== 'smart_filter') return;
    if (this.observer) this.observer.observe(el);
    else this.processElement(el);
  }

  processElement(el: HTMLElement): void {
    if (!this.active || !el.isConnected) return;
    const postId = this.adapter.extractPostId(el);
    if (el.getAttribute('data-x-lockin-id') === postId) return;
    const state = this.adapter.extractState(el, this.settings.stateFields);
    if (!state) return;
    const key = `${this.fingerprint}:${postId}:${computeSettingsFingerprint(state)}`;
    const cached = this.cache.get(key);
    if (cached) {
      this.renderedKeys.set(el, key);
      applyPostDecisionUI(el, postId, cached);
      return;
    }
    if (this.inFlight.get(el) === key) return;
    this.pending.set(el, { element: el, postId, state, key });
    this.schedule();
  }

  unobservePost(el: HTMLElement): void {
    this.observer?.unobserve(el);
    this.pending.delete(el);
    this.inFlight.delete(el);
    if (el.hasAttribute('data-x-lockin-id')) clearPostUI(el);
  }

  private schedule(): void {
    if (this.running || this.timer || !this.active || this.pending.size === 0) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, Math.max(50, this.retryAt - Date.now()));
  }

  private valid(item: QueuedPost): boolean {
    if (!item.element.isConnected || this.adapter.extractPostId(item.element) !== item.postId) return false;
    const rect = item.element.getBoundingClientRect();
    if (rect.bottom < -200 || rect.top > window.innerHeight + 200) return false;
    const state = this.adapter.extractState(item.element, this.settings.stateFields);
    return `${this.fingerprint}:${item.postId}:${computeSettingsFingerprint(state)}` === item.key;
  }

  private async flush(): Promise<void> {
    if (!this.active || this.running) return;
    const batch: QueuedPost[] = [];
    for (const [el, item] of this.pending) {
      this.pending.delete(el);
      if (this.valid(item)) batch.push(item);
      if (batch.length === 8) break;
    }
    if (batch.length === 0) return;
    const epoch = this.epoch;
    this.running = true;
    for (const item of batch) this.inFlight.set(item.element, item.key);
    try {
      const decisions = new Map<string, FeedDecision>();
      const uncached = new Map<string, QueuedPost>();
      for (const item of batch) {
        const cached = this.cache.get(item.key);
        if (cached) decisions.set(item.key, cached);
        else uncached.set(item.key, item);
      }
      const unique = [...uncached.values()];
      if (unique.length) {
        // No page-thread model fallback: an unavailable extension leaves posts visible.
        const response = await chrome.runtime.sendMessage({ type: 'X_LOCKIN_CLASSIFY', states: unique.map((item) => item.state) }) as (GpuBatch & { ok: true }) | ErrorResponse;
        if (!this.active || epoch !== this.epoch) return;
        if (!response?.ok) throw new Error(response?.error);
        this.retryAt = 0;
        unique.forEach((item, i) => {
          const decision = response.decisions[i];
          if (decision) decisions.set(item.key, decision);
        });
      }
      // At most eight UI changes per frame, after all inference has completed.
      await new Promise<void>((resolve) => requestAnimationFrame(() => {
        if (this.active && epoch === this.epoch) {
          batch.forEach((item) => {
            const decision = decisions.get(item.key);
            if (!decision || !this.valid(item)) return;
            this.cache.set(item.key, decision);
            this.renderedKeys.set(item.element, item.key);
            applyPostDecisionUI(item.element, item.postId, decision);
          });
        }
        resolve();
      }));
    } catch {
      // Keep posts visible and retry nearby ones when the local service becomes available.
      if (this.active && epoch === this.epoch) {
        this.retryAt = Date.now() + 3_000;
        for (const item of batch) {
          if (this.valid(item) && !this.pending.has(item.element)) this.pending.set(item.element, item);
        }
      }
    }
    finally {
      for (const item of batch) {
        if (this.inFlight.get(item.element) === item.key) this.inFlight.delete(item.element);
      }
      this.running = false;
      this.schedule();
    }
  }

  destroy(): void {
    this.pause();
    this.cache.clear();
    this.clearAllRendered();
    document.documentElement.removeAttribute('data-x-lockin-news');
  }
}
