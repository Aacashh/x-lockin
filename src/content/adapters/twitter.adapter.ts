/**
 * @fileoverview X / Twitter DOM Adapter (`x.com` & `twitter.com`).
 *
 * KEY CAPABILITIES:
 * 1. Tweet Extraction (`article[data-testid="tweet"]`):
 *    - Relies on stable `data-testid` hooks instead of obfuscated atomic classes.
 * 2. Quote-Retweet Prioritization:
 *    - When a tweet quote-retweets another tweet, the outer text is often just a brief
 *      reaction ("Huge!", "Wild 💀", "Bookmark this"). We detect the quoted tweet container
 *      and classify based on the QUOTED tweet's text and author as the primary `state.text`
 *      so topical signal is never lost to reaction phrasing.
 * 3. News & "What's Happening" Filtering (`[data-testid="trend"]` & sidebar news rows):
 *    - Evaluates news/trending items in the sidebar and Explore tabs through Laya so off-topic
 *      celebrity/sports/entertainment trends collapse while AI/Tech/Science/World News stay.
 */

import type { StateInput } from '../../laya/types';
import type { StateFieldConfig } from '../../shared/defaults';
import type { PlatformAdapter } from './adapter.interface';

const tweets = 'article[data-testid="tweet"], div[role="article"]:has(> a[href*="/status/"])';
const tweetBody = '[data-testid="tweetText"], article div[dir="auto"]:is([lang], .whitespace-pre-wrap)';

function bodyText(node: HTMLElement): string {
  if (!node.querySelector('button, [role="button"], br')) return node.textContent?.trim() ?? '';
  const copy = node.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('button, [role="button"]').forEach((control) => control.remove());
  copy.querySelectorAll('br').forEach((br) => br.replaceWith(' '));
  return copy.textContent?.trim() ?? '';
}

function fastHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

export function isNewsOrTrendElement(el: HTMLElement): boolean {
  return el.getAttribute('data-testid') === 'trend' || el.hasAttribute('data-x-lockin-news-item');
}

/** Injected controls must not change post identity or classifier input. */
function nativeText(el: HTMLElement): string {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.parentElement?.closest('.x-lockin-ui')) parts.push(node.textContent ?? '');
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

export class TwitterAdapter implements PlatformAdapter {
  readonly platformId = 'twitter' as const;
  readonly postSelector = tweets + ', div[data-testid="trend"], [data-x-lockin-news-item]';

  matchesHost(hostname: string): boolean {
    return (
      hostname === 'x.com' ||
      hostname.endsWith('.x.com') ||
      hostname === 'twitter.com' ||
      hostname.endsWith('.twitter.com')
    );
  }

  getFeedRoot(): HTMLElement {
    return (
      (document.querySelector('main[role="main"]') as HTMLElement | null) ??
      document.body
    );
  }

  getPostElements(root: ParentNode): HTMLElement[] {
    const posts = Array.from(
      root.querySelectorAll<HTMLElement>(tweets),
    );
    const trends = Array.from(
      root.querySelectorAll<HTMLElement>('div[data-testid="trend"]'),
    );

    // Also capture "Today's News" cards inside the Trending/News timeline that don't use data-testid="trend"
    const newsCells: HTMLElement[] = [];
    const newsContainers = root.querySelectorAll<HTMLElement>(
      '[aria-label="Timeline: Trending now"] div[data-testid="cellInnerDiv"], [aria-label="Timeline: Explore"] div[data-testid="cellInnerDiv"]',
    );
    for (const cell of newsContainers) {
      if (cell.querySelector('div[data-testid="trend"], article[data-testid="tweet"], h1, h2')) {
        continue;
      }
      const txt = nativeText(cell);
      if (txt.length >= 28 && !/^show more$/i.test(txt)) {
        cell.setAttribute('data-x-lockin-news-item', 'true');
        newsCells.push(cell);
      }
    }

    return [...posts, ...trends, ...newsCells];
  }

  extractPostId(el: HTMLElement): string {
    if (isNewsOrTrendElement(el)) {
      const txt = nativeText(el);
      return `x_news_${fastHash(txt.slice(0, 160))}`;
    }

    const statusLinks = el.querySelectorAll<HTMLAnchorElement>('a[href*="/status/"]');
    for (const link of statusLinks) {
      const match = link.getAttribute('href')?.match(/\/status\/(\d+)/);
      if (match?.[1]) {
        return `x_${match[1]}`;
      }
    }
    const author = this.extractAuthorHandle(el) ?? 'anon';
    const text =
      el.querySelector('[data-testid="tweetText"]')?.textContent ?? nativeText(el);
    return `x_hash_${fastHash(`${author}:${text.slice(0, 140)}`)}`;
  }

  extractAuthorHandle(el: HTMLElement): string | null {
    if (isNewsOrTrendElement(el)) {
      return null;
    }

    const userBlock = el.querySelector('[data-testid="User-Name"]');
    if (userBlock) {
      // 1. Prefer direct profile link `/handle` inside User-Name
      for (const anchor of userBlock.querySelectorAll<HTMLAnchorElement>('a[href^="/"]')) {
        const href = anchor.getAttribute('href') ?? '';
        const profileMatch = href.match(/^\/([A-Za-z0-9_]{1,20})(?:\/status\/\d+)?$/);
        if (profileMatch?.[1] && profileMatch[1] !== 'i') {
          return profileMatch[1].toLowerCase();
        }
      }

      // 2. Fallback to isolated `@handle` span text
      for (const span of userBlock.querySelectorAll<HTMLSpanElement>('span')) {
        const txt = span.textContent?.trim() ?? '';
        const spanMatch = txt.match(/^@([A-Za-z0-9_]{1,20})$/);
        if (spanMatch?.[1]) {
          return spanMatch[1].toLowerCase();
        }
      }

      // 3. Last-resort text match
      const match = userBlock.textContent?.match(/@([A-Za-z0-9_]{1,20})\b/);
      if (match?.[1]) {
        return match[1].toLowerCase();
      }
    }

    const statusAnchor = el.querySelector<HTMLAnchorElement>('a[href*="/status/"]');
    const statusMatch = statusAnchor
      ?.getAttribute('href')
      ?.match(/^\/([A-Za-z0-9_]{1,20})\/status\/\d+/);
    return statusMatch?.[1] ? statusMatch[1].toLowerCase() : null;
  }

  isPromoted(el: HTMLElement): boolean {
    if (el.querySelector('[data-testid="placementTracking"]')) {
      return true;
    }
    const spans = el.querySelectorAll<HTMLSpanElement>('span');
    for (const span of spans) {
      if (span.closest('[data-testid="tweetText"]')) continue;
      const txt = span.textContent?.trim();
      if (txt === 'Ad' || txt === 'Promoted' || txt === 'Promoted Trend') {
        return true;
      }
    }
    return false;
  }

  /**
   * Detects whether `el` is a Quote Retweet and separates the quoted tweet's text & author
   * from the outer reaction tweet.
   */
  private extractQuoteTweetParts(el: HTMLElement): {
    readonly isQuoteTweet: boolean;
    readonly primaryText: string;
    readonly outerReactionText: string;
    readonly primaryAuthor: string;
  } {
    const textNodes = Array.from(el.querySelectorAll<HTMLElement>(tweetBody));
    const userBlocks = Array.from(el.querySelectorAll<HTMLElement>('[data-testid="User-Name"]'));

    const outerAuthor = userBlocks[0]?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    const quotedAuthor = userBlocks[1]?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

    // Case 1: Both outer tweet and quoted tweet have `[data-testid="tweetText"]`
    if (textNodes.length >= 2) {
      const outerText = bodyText(textNodes[0]);
      const quotedText = bodyText(textNodes[1]);
      if (quotedText) {
        return {
          isQuoteTweet: true,
          primaryText: quotedText,
          outerReactionText: outerText,
          primaryAuthor: quotedAuthor || outerAuthor,
        };
      }
    }

    // Case 2: Only 1 `[data-testid="tweetText"]`, check if it belongs to a quoted card
    // (e.g. outer user quote-tweeted without adding their own text, or inside `div[role="link"]`)
    if (textNodes.length === 1) {
      const singleNode = textNodes[0];
      const singleText = bodyText(singleNode);
      const insideRoleLink = Boolean(singleNode.closest('div[role="link"]'));

      if (userBlocks.length >= 2 && insideRoleLink) {
        return {
          isQuoteTweet: true,
          primaryText: singleText,
          outerReactionText: '',
          primaryAuthor: quotedAuthor || outerAuthor,
        };
      }

      // What if outer user typed a short reaction (`singleNode`), and the quoted card (`userBlocks[1]`)
      // is a media/link post without a `[data-testid="tweetText"]`?
      if (userBlocks.length >= 2 && !insideRoleLink) {
        const quotedCard = userBlocks[1].closest('div[role="link"]');
        const quotedFallback = quotedCard?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
        if (quotedFallback.length > quotedAuthor.length + 10) {
          return {
            isQuoteTweet: true,
            primaryText: quotedFallback,
            outerReactionText: singleText,
            primaryAuthor: quotedAuthor || outerAuthor,
          };
        }
      }

      return {
        isQuoteTweet: false,
        primaryText: singleText,
        outerReactionText: '',
        primaryAuthor: outerAuthor,
      };
    }

    return {
      isQuoteTweet: false,
      primaryText: '',
      outerReactionText: '',
      primaryAuthor: outerAuthor,
    };
  }

  extractState(el: HTMLElement, fields: StateFieldConfig): StateInput | null {
    // 1. News / Trending item extraction
    if (isNewsOrTrendElement(el)) {
      const rawLines = Array.from(el.querySelectorAll<HTMLElement>('span, div[dir="ltr"]'))
        .filter((node) => !node.closest('.x-lockin-ui'))
        .map((n) => n.textContent?.trim() ?? '')
        .filter((t) => t.length > 1);
      const deduped = Array.from(new Set(rawLines)).join(' · ');
      const text = deduped || nativeText(el);
      if (!text) return null;
      return {
        text: text.slice(0, 360),
        source_type: 'news_or_trend',
      };
    }

    // 2. Standard Tweet & Quote-Retweet extraction
    const state: Record<string, string> = {};
    const { isQuoteTweet, primaryText, primaryAuthor } = this.extractQuoteTweetParts(el);

    if (isQuoteTweet) {
      el.setAttribute('data-x-lockin-qt', 'true');
      // For Quote Retweets, always classify based on the quoted tweet's content
      // rather than the outer reaction so topical posts aren't hidden by reaction slang.
      if ((fields.text || fields.quoted_text) && primaryText) {
        state.text = primaryText;
      }
      if (fields.author && primaryAuthor) {
        state.author = primaryAuthor;
      }
    } else {
      el.removeAttribute('data-x-lockin-qt');
      if (fields.text && primaryText) {
        state.text = primaryText;
      }
      if (fields.author && primaryAuthor) {
        state.author = primaryAuthor;
      }
    }

    if (fields.external_link) {
      const card = el.querySelector('[data-testid="card.wrapper"]');
      const cardText = card?.textContent?.replace(/\s+/g, ' ').trim();
      const linkDomains: string[] = [];
      for (const anchor of el.querySelectorAll<HTMLAnchorElement>('a[href^="http"]')) {
        if (/(^|\.)(x|twitter)\.com$/i.test(anchor.hostname) ||
            anchor.closest('[data-testid="User-Name"], [data-testid="card.wrapper"], .x-lockin-ui')) continue;
        const display = anchor.textContent?.trim();
        if (display && !display.startsWith('@') && !display.includes('x.com/')) {
          linkDomains.push(display);
        }
      }
      const combined = [cardText, ...linkDomains].filter(Boolean).join(' | ');
      if (combined) {
        state.external_link = combined.slice(0, 240);
      }
    }

    if (fields.media_context) {
      const mediaHints: string[] = [];
      el.querySelectorAll<HTMLImageElement>('[data-testid="tweetPhoto"] img').forEach((img) => {
        const alt = img.getAttribute('alt')?.trim();
        mediaHints.push(alt && alt !== 'Image' ? `[Image: ${alt}]` : '[Image]');
      });
      if (el.querySelector('[data-testid="videoPlayer"]')) mediaHints.push('[Video]');
      if (el.querySelector('[data-testid="cardPoll"]')) mediaHints.push('[Poll]');
      if (mediaHints.length > 0) {
        state.media_context = mediaHints.join(' ');
      }
    }

    if (fields.engagement_ratios) {
      const metrics: string[] = [];
      for (const key of ['reply', 'retweet', 'like'] as const) {
        const btn = el.querySelector(`[data-testid="${key}"]`);
        const label = btn?.getAttribute('aria-label') ?? btn?.textContent?.trim();
        if (label) metrics.push(`${key}:${label}`);
      }
      if (metrics.length > 0) {
        state.engagement_ratios = metrics.join(', ');
      }
    }

    if (fields.customContextField.trim()) {
      state.user_context = fields.customContextField.trim();
    }

    if (Object.keys(state).length === 0) {
      return null;
    }

    return state;
  }
}
