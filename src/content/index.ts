/** Visible-page feed observation and model request lifecycle. */
import { getSettings, subscribeSettingsChanged } from '../shared/storage';
import { TwitterAdapter } from './adapters/twitter.adapter';
import { RedditAdapter } from './adapters/reddit.adapter';
import { BatchInferenceQueue } from './batch-queue';

async function bootstrap(): Promise<void> {
  const adapter = [new TwitterAdapter(), new RedditAdapter()].find((candidate) => candidate.matchesHost(location.hostname));
  if (!adapter) return;
  let currentSettings = await getSettings();
  let frame: number | null = null;
  let lifecycleRevision = 0;
  const roots = new Set<ParentNode>();
  const queue = new BatchInferenceQueue(adapter, currentSettings);

  const scanNode = (root: ParentNode) => {
    if (root instanceof HTMLElement && root.matches(adapter.postSelector)) queue.observePost(root);
    for (const post of adapter.getPostElements(root)) queue.observePost(post);
  };
  const drainRoots = () => {
    frame = null;
    if (!currentSettings.enabled || document.hidden) { roots.clear(); return; }
    let count = 0;
    for (const root of roots) {
      roots.delete(root);
      scanNode(root);
      if (++count === 20) break;
    }
    if (roots.size) frame = requestAnimationFrame(drainRoots);
  };
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      const target = mutation.target instanceof Element ? mutation.target : mutation.target.parentElement;
      if (target?.closest('.x-lockin-ui')) continue;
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
    lifecycleRevision++;
    observer.disconnect();
    queue.pause();
    roots.clear();
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    void chrome.runtime.sendMessage({ type: 'X_LOCKIN_CLIENT_VISIBILITY', active: false }).catch(() => {});
  };
  const resume = async () => {
    if (!currentSettings.enabled || document.hidden) return;
    const revision = ++lifecycleRevision;
    try { await chrome.runtime.sendMessage({ type: 'X_LOCKIN_CLIENT_VISIBILITY', active: true }); } catch { return; }
    if (revision !== lifecycleRevision || !currentSettings.enabled || document.hidden) return;
    queue.resume();
    observer.observe(document.body, adapter.platformId === 'reddit' ? {
      childList: true, subtree: true, characterData: true,
      attributeFilter: ['id', 'thingid', 'permalink', 'post-title', 'view-context', 'subreddit-prefixed-name', 'subreddit-name', 'domain'],
    } : { childList: true, subtree: true });
    scanNode(document);
  };
  subscribeSettingsChanged((settings) => {
    pause();
    currentSettings = settings;
    queue.updateSettings(settings);
    resume();
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); else resume(); });
  window.addEventListener('pagehide', pause);
  window.addEventListener('pageshow', resume);
  resume();
}
void bootstrap();
