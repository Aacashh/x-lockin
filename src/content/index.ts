/** Visible-page feed observation and model request lifecycle. */
import { getSettings, subscribeSettingsChanged } from '../shared/storage';
import { TwitterAdapter } from './adapters/twitter.adapter';
import { RedditAdapter } from './adapters/reddit.adapter';
import { BatchInferenceQueue } from './batch-queue';
import { removedBarOwner } from './ui-renderer';

async function bootstrap(): Promise<void> {
  const adapter = [new TwitterAdapter(), new RedditAdapter()].find((candidate) => candidate.matchesHost(location.hostname));
  if (!adapter) return;
  let frame: number | null = null;
  let lifecycleRevision = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const roots = new Set<ParentNode>();
  const queue = new BatchInferenceQueue(adapter, await getSettings());
  let skippingOpened = queue.skippingOpenedTweets;
  const checkRoute = () => {
    const next = queue.skippingOpenedTweets;
    if (next === skippingOpened) return;
    skippingOpened = next;
    queue.refreshRoute();
  };

  const scanNode = (root: ParentNode) => {
    if (root instanceof HTMLElement && root.matches(adapter.postSelector)) queue.observePost(root);
    for (const post of adapter.getPostElements(root)) queue.observePost(post);
  };
  const drainRoots = () => {
    frame = null;
    if (!queue.enabled || document.hidden) { roots.clear(); return; }
    let count = 0;
    for (const root of roots) {
      roots.delete(root);
      scanNode(root);
      if (++count === 20) break;
    }
    if (roots.size) frame = requestAnimationFrame(drainRoots);
  };
  const observer = new MutationObserver((mutations) => {
    checkRoute();
    for (const mutation of mutations) {
      const target = mutation.target instanceof Element ? mutation.target : mutation.target.parentElement;
      if (target?.closest('.x-lockin-ui')) continue;
      for (const removed of mutation.removedNodes) {
        if (!(removed instanceof HTMLElement)) continue;
        const owner = removedBarOwner(removed);
        if (owner?.isConnected) roots.add(owner);
      }
      const changes = [...mutation.addedNodes, ...mutation.removedNodes];
      if (changes.length && changes.every((node) => node instanceof HTMLElement && node.classList.contains('x-lockin-ui'))) continue;
      for (const removed of mutation.removedNodes) {
        if (!(removed instanceof HTMLElement) || removed.classList.contains('x-lockin-ui')) continue;
        queue.unobservePost(removed);
        for (const post of adapter.getPostElements(removed)) queue.unobservePost(post);
      }
      const post = target?.closest<HTMLElement>(adapter.postSelector);
      if (post) roots.add(post);
      for (const added of mutation.addedNodes) {
        if (added instanceof HTMLElement && !added.classList.contains('x-lockin-ui')) roots.add(added);
      }
    }
    if (roots.size && frame === null) frame = requestAnimationFrame(drainRoots);
  });

  const pause = () => {
    clearTimeout(retry);
    lifecycleRevision++;
    observer.disconnect();
    queue.pause();
    roots.clear();
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    void chrome.runtime.sendMessage({ type: 'X_LOCKIN_CLIENT_VISIBILITY', active: false }).catch(() => {});
  };
  const resume = async () => {
    if (!queue.enabled || document.hidden) return;
    clearTimeout(retry);
    const revision = ++lifecycleRevision;
    try {
      const reply = await chrome.runtime.sendMessage({ type: 'X_LOCKIN_CLIENT_VISIBILITY', active: true });
      if (!reply?.ok) throw new Error('Feed registration failed');
    } catch {
      if (revision === lifecycleRevision && chrome.runtime?.id) retry = setTimeout(resume, 3000);
      return;
    }
    if (revision !== lifecycleRevision || !queue.enabled || document.hidden) return;
    observer.observe(document.body, adapter.platformId === 'reddit' ? {
      childList: true, subtree: true, characterData: true,
      attributeFilter: ['id', 'thingid', 'permalink', 'post-title', 'view-context', 'subreddit-prefixed-name', 'subreddit-name', 'domain'],
    } : { childList: true, subtree: true, characterData: true, attributeFilter: ['href', 'data-testid'] });
    queue.resume();
  };
  subscribeSettingsChanged((settings) => {
    pause();
    queue.updateSettings(settings);
    skippingOpened = queue.skippingOpenedTweets;
    resume();
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); else resume(); });
  window.addEventListener('pagehide', pause);
  window.addEventListener('pageshow', resume);
  if (adapter.platformId === 'reddit') {
    // Reddit can transition into a discussion without changing the post node.
    const navigation = (window as Window & { navigation?: EventTarget }).navigation;
    navigation?.addEventListener('currententrychange', () => {
      if (queue.enabled && !document.hidden) queue.resume();
    });
  }
  if (adapter.platformId === 'twitter') {
    const navigation = (window as Window & { navigation?: EventTarget }).navigation;
    navigation?.addEventListener('currententrychange', checkRoute);
    window.addEventListener('popstate', checkRoute);
    window.addEventListener('pageshow', checkRoute);
    // Some browsers do not expose Navigation API events for SPA history changes.
    if (!navigation) setInterval(() => { if (!document.hidden) checkRoute(); }, 500);
  }
  resume();
}
void bootstrap();
