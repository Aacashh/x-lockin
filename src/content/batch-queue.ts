import type { StateInput } from '../laya/types';
import { computeSettingsFingerprint, LRUCache } from '../shared/cache';
import type { LockInSettings } from '../shared/defaults';
import type { FeedBatch, FeedDecision, FeedbackChoice, FeedSite } from '../shared/feed';
import { isXStatusPath } from '../shared/feed';
import { modelInput } from '../shared/semantic';
import { getTopics } from '../shared/topics';
import type { PlatformAdapter } from './adapters/adapter.interface';
import { isNewsOrTrendElement } from './adapters/twitter.adapter';
import { applyPostDecisionUI, clearPostUI, hasPostUI } from './ui-renderer';

interface QueuedPost {
  element: HTMLElement;
  postId: string;
  state: StateInput;
  key: string;
}

export class BatchInferenceQueue {
  private readonly cache = new LRUCache<string, FeedDecision>(1000);
  private readonly overrides = new LRUCache<string, 'more' | 'less'>(100);
  private readonly pending = new Map<HTMLElement, QueuedPost>();
  private readonly inFlight = new Map<HTMLElement, string>();
  private readonly renderedKeys = new WeakMap<HTMLElement, string>();
  private readonly nearby = new Set<HTMLElement>();
  private readonly observer?: IntersectionObserver;
  private timer?: ReturnType<typeof setTimeout>;
  private running = false;
  private paused = false;
  private retryAt = 0;
  private epoch = 0;

  constructor(private readonly adapter: PlatformAdapter, private settings: LockInSettings) {
    this.syncNews();
    if (typeof IntersectionObserver !== 'undefined') {
      this.observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          const el = entry.target as HTMLElement;
          if (entry.isIntersecting) {
            this.nearby.add(el);
            this.processElement(el);
          } else {
            this.nearby.delete(el);
            this.pending.delete(el);
          }
        }
      }, { rootMargin: '200px 0px', threshold: 0.01 });
    }
  }

  get enabled(): boolean {
    return this.settings.enabled && this.settings.onboarded !== false &&
      this.settings.sites?.[this.adapter.platformId as FeedSite] !== false &&
      Boolean(getTopics(this.settings).length || this.settings.noiseTopics.length);
  }

  private get active(): boolean { return this.enabled && !this.paused && !document.hidden; }

  get skippingOpenedTweets(): boolean {
    return this.adapter.platformId === 'twitter' && this.settings.skipOpenedTweets && isXStatusPath(location.pathname);
  }

  private skip(el: HTMLElement): boolean {
    return this.skippingOpenedTweets && !isNewsOrTrendElement(el);
  }

  /** Invalidate outstanding work and restore native posts after a route change. */
  refreshRoute(): void {
    const wasPaused = this.paused;
    this.pause();
    this.clearAllRendered();
    if (!wasPaused) this.resume();
  }

  private syncNews(): void {
    if (this.enabled && this.adapter.platformId === 'twitter') document.documentElement.setAttribute('data-x-lockin-news', this.settings.newsSectionMode);
    else document.documentElement.removeAttribute('data-x-lockin-news');
  }

  pause(): void {
    this.paused = true;
    this.epoch++;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending.clear();
    this.retryAt = 0;
    this.inFlight.clear();
    this.nearby.clear();
    this.observer?.disconnect();
  }

  resume(): void {
    this.paused = false;
    if (this.active) for (const el of this.adapter.getPostElements(document)) this.observePost(el);
  }

  updateSettings(next: LockInSettings): void {
    const { feedbackRevision: before, ...previousRules } = this.settings;
    const { feedbackRevision: after, ...nextRules } = next;
    const changed = computeSettingsFingerprint(previousRules) !== computeSettingsFingerprint(nextRules);
    this.pause();
    this.settings = next;
    this.syncNews();
    if (changed) this.overrides.clear();
    if (changed || before !== after) {
      this.cache.clear();
      this.clearAllRendered();
    }
  }

  clearAllRendered(): void {
    for (const el of document.querySelectorAll<HTMLElement>('[data-x-lockin-id]')) clearPostUI(el);
  }

  observePost(el: HTMLElement): void {
    if (!this.active || !el.isConnected) return;
    if (this.skip(el)) { this.unobservePost(el); return; }
    if (isNewsOrTrendElement(el) && this.settings.newsSectionMode !== 'smart_filter') return;
    this.observer?.observe(el);
    if (!this.observer || this.nearby.has(el) || el.hasAttribute('data-x-lockin-id')) this.processElement(el);
  }

  private snapshot(el: HTMLElement): QueuedPost | undefined {
    if (this.skip(el)) return;
    const state = this.adapter.extractState(el, this.settings.stateFields);
    if (!state) return;
    const postId = this.adapter.extractPostId(el);
    return { element: el, postId, state, key: JSON.stringify([postId, modelInput(state)]) };
  }

  processElement(el: HTMLElement): void {
    if (!this.active || !el.isConnected) return;
    const item = this.snapshot(el);
    if (item && item.key === this.renderedKeys.get(el) && hasPostUI(el)) return;
    this.pending.delete(el);
    if (el.hasAttribute('data-x-lockin-id')) clearPostUI(el);
    if (!item || (this.observer && !this.nearby.has(el))) return;
    const cached = this.cache.get(item.key);
    if (cached) {
      this.render(item, cached, true);
      return;
    }
    if (this.inFlight.get(el) === item.key) return;
    this.pending.set(el, item);
    this.schedule();
  }

  unobservePost(el: HTMLElement): void {
    this.observer?.unobserve(el);
    this.nearby.delete(el);
    this.pending.delete(el);
    this.inFlight.delete(el);
    if (el.hasAttribute('data-x-lockin-id')) clearPostUI(el);
  }

  private render(item: QueuedPost, base: FeedDecision, cached = false): void {
    const override = this.overrides.get(item.key);
    const decision: FeedDecision = override ? {
      ...base, verdict: override === 'more' ? 'keep' : 'filter',
      winningCategory: { label: 'Your feedback' }, reason: 'feedback',
    } : base;
    this.renderedKeys.set(item.element, item.key);
    applyPostDecisionUI(item.element, item.postId, decision,
      base.canGiveFeedback ? async (choice: FeedbackChoice) => {
        if (!this.active || this.snapshot(item.element)?.key !== item.key) throw new Error('This post has changed.');
        const previous = this.overrides.get(item.key);
        if (choice === 'undo') this.overrides.delete(item.key);
        else this.overrides.set(item.key, choice);
        try {
          const result = await chrome.runtime.sendMessage({ type: 'X_LOCKIN_FEEDBACK', state: item.state, postId: item.postId, choice });
          if (!result?.ok) throw new Error(result?.error ?? 'Could not save feedback.');
        } catch (error) {
          if (previous) this.overrides.set(item.key, previous);
          else this.overrides.delete(item.key);
          throw error;
        }
        if (this.active && this.snapshot(item.element)?.key === item.key) this.render(item, base);
      } : undefined, Boolean(override), cached);
  }

  private schedule(): void {
    if (this.running || this.timer !== undefined || !this.active || !this.pending.size) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, Math.max(0, this.retryAt - Date.now()));
  }

  private valid(item: QueuedPost): boolean {
    return item.element.isConnected && this.snapshot(item.element)?.key === item.key;
  }

  private retry(items: QueuedPost[]): void {
    this.retryAt = Date.now() + (this.retryAt ? 15_000 : 3_000);
    for (const item of items) {
      if (this.valid(item) && !this.pending.has(item.element)) this.pending.set(item.element, item);
    }
  }

  private async flush(): Promise<void> {
    if (!this.active || this.running) return;
    const ordered = [...this.pending.values()].flatMap((item) => {
      const rect = item.element.getBoundingClientRect();
      const distance = Math.max(0, -rect.bottom, rect.top - window.innerHeight);
      if (!item.element.isConnected || distance > 200) { this.pending.delete(item.element); return []; }
      return [{ item, distance }];
    }).sort((a, b) => a.distance - b.distance);
    const batch: QueuedPost[] = [];
    for (const { item } of ordered) {
      this.pending.delete(item.element);
      if (this.valid(item)) batch.push(item);
      if (batch.length === 8) break;
    }
    if (!batch.length) return;
    const epoch = this.epoch;
    this.running = true;
    for (const item of batch) this.inFlight.set(item.element, item.key);
    try {
      const unique = [...new Map(batch.map((item) => [item.key, item])).values()].filter((item) => !this.cache.has(item.key));
      if (unique.length) {
        const response = await chrome.runtime.sendMessage({ type: 'X_LOCKIN_CLASSIFY', states: unique.map((item) => item.state) }) as
          (FeedBatch & { ok: true }) | { ok: false; error?: string };
        if (!this.active || epoch !== this.epoch) return;
        if (!response?.ok) throw new Error(response?.error);
        unique.forEach((item, index) => {
          const decision = response.decisions[index];
          if (decision) this.cache.set(item.key, decision);
        });
        const missing = batch.filter((item) => !this.cache.has(item.key));
        if (missing.length) this.retry(missing);
        else this.retryAt = 0;
      }
      requestAnimationFrame(() => {
        if (!this.active || epoch !== this.epoch) return;
        const ready = batch.flatMap((item) => {
          const decision = this.cache.get(item.key);
          const rect = item.element.getBoundingClientRect();
          return decision && rect.bottom >= -200 && rect.top <= window.innerHeight + 200 && this.valid(item) ? [{ item, decision }] : [];
        });
        const fresh = new Set(unique.map((item) => item.key));
        for (const { item, decision } of ready) this.render(item, decision, !fresh.delete(item.key));
      });
    } catch {
      if (this.active && epoch === this.epoch) {
        this.retry(batch);
      }
    } finally {
      for (const item of batch) if (this.inFlight.get(item.element) === item.key) this.inFlight.delete(item.element);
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
