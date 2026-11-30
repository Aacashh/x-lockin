import type { StateInput } from '../../laya/types';
import type { StateFieldConfig } from '../../shared/defaults';
import type { PlatformAdapter } from './adapter.interface';

export class RedditAdapter implements PlatformAdapter {
  readonly platformId = 'reddit' as const;
  readonly postSelector = 'shreddit-post';
  private readonly fallbackIds = new WeakMap<HTMLElement, string>();
  private nextId = 0;

  matchesHost(hostname: string): boolean {
    return hostname === 'www.reddit.com' || hostname === 'reddit.com';
  }

  getFeedRoot(): HTMLElement {
    return (document.querySelector('shreddit-feed') as HTMLElement | null) ?? document.body;
  }

  getPostElements(root: ParentNode): HTMLElement[] {
    return Array.from(root.querySelectorAll<HTMLElement>(this.postSelector));
  }

  extractPostId(el: HTMLElement): string {
    const postId = el.getAttribute('thingid') || el.id || el.getAttribute('permalink');
    if (postId) return `reddit:${postId}`;
    let fallback = this.fallbackIds.get(el);
    if (!fallback) {
      fallback = `reddit:node:${++this.nextId}`;
      this.fallbackIds.set(el, fallback);
    }
    return fallback;
  }

  extractAuthorHandle(el: HTMLElement): string | null {
    const author = el.getAttribute('author');
    return author ? author.toLowerCase() : null;
  }

  isPromoted(el: HTMLElement): boolean {
    return el.hasAttribute('is-promoted') || el.tagName.toLowerCase() === 'shreddit-ad-post';
  }

  extractState(el: HTMLElement, fields: StateFieldConfig): StateInput | null {
    // Reddit also renders a shreddit-post at the top of an opened discussion.
    if (el.parentElement?.closest(this.postSelector) || /comments|detail/i.test(el.getAttribute('view-context') ?? '') ||
        /^\/(?:(?:r|u|user)\/[^/]+\/)?comments\/[a-z\d]+(?:\/|$)/i.test(location.pathname)) return null;
    const state: Record<string, string> = {};
    const title = el.getAttribute('post-title')?.trim() || el.querySelector('[slot="title"]')?.textContent?.trim();
    const subreddit = el.getAttribute('subreddit-prefixed-name')?.trim() || el.getAttribute('subreddit-name')?.trim();
    const body = el.querySelector('[slot="text-body"]')?.textContent?.trim();
    if (!title && !body) return null;

    if (fields.text && (title || body)) {
      state.text = [title, body].filter(Boolean).join('\n');
    }
    if (subreddit) state.subreddit = subreddit;
    if (fields.external_link) {
      const domain = el.getAttribute('domain');
      if (domain && !domain.startsWith('self.')) state.external_link = domain;
    }
    return Object.keys(state).length > 0 ? state : null;
  }
}
