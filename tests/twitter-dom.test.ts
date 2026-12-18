// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { TwitterAdapter } from '../src/content/adapters/twitter.adapter';
import { applyPostDecisionUI, clearPostUI } from '../src/content/ui-renderer';
import {
  DEFAULT_STATE_FIELDS,
} from '../src/shared/defaults';
import { createFastPathDecision } from '../src/shared/scoring';

it('reads the new X timeline without names, controls or duplicate quote nodes', () => {
  const root = document.createElement('main');
  root.innerHTML = `<ul><li><div role="article"><a href="/user/status/123"></a>
    <article role="none"><div dir="auto" class="truncate">Display name</div>
    <div dir="auto" lang="en"><span>Research results</span><button>Show more</button></div>
    </article></div></li></ul>`;
  const adapter = new TwitterAdapter();
  const posts = adapter.getPostElements(root);
  expect(posts).toHaveLength(1);
  expect(adapter.extractPostId(posts[0])).toBe('x_123');
  expect(adapter.extractState(posts[0], DEFAULT_STATE_FIELDS)).toEqual({ text: 'Research results' });
  posts[0].querySelector('article')!.insertAdjacentHTML('beforeend',
    '<div role="link"><article><div dir="auto" class="whitespace-pre-wrap">Quoted text</div></article></div>');
  expect(adapter.extractState(posts[0], DEFAULT_STATE_FIELDS)).toEqual({ text: 'Quoted text' });
});

function createMockTweetCell(opts: {
  statusId: string;
  handle: string;
  text: string;
  quotedHandle?: string;
  quotedText?: string;
  promoted?: boolean;
}): { cell: HTMLElement; article: HTMLElement } {
  const cell = document.createElement('div');
  cell.setAttribute('data-testid', 'cellInnerDiv');

  const article = document.createElement('article');
  article.setAttribute('data-testid', 'tweet');

  const inner = document.createElement('div');
  inner.className = 'tweet-native-inner';

  const userName = document.createElement('div');
  userName.setAttribute('data-testid', 'User-Name');
  userName.textContent = `Display Name @${opts.handle}`;

  const permalink = document.createElement('a');
  permalink.setAttribute('href', `/${opts.handle}/status/${opts.statusId}`);
  permalink.textContent = '2h';
  userName.appendChild(permalink);

  const tweetText = document.createElement('div');
  tweetText.setAttribute('data-testid', 'tweetText');
  tweetText.textContent = opts.text;

  inner.append(userName, tweetText);

  if (opts.quotedText) {
    const quoteCard = document.createElement('div');
    quoteCard.setAttribute('role', 'link');

    if (opts.quotedHandle) {
      const quotedUser = document.createElement('div');
      quotedUser.setAttribute('data-testid', 'User-Name');
      quotedUser.textContent = `Quoted Author @${opts.quotedHandle}`;
      quoteCard.appendChild(quotedUser);
    }

    const quoted = document.createElement('div');
    quoted.setAttribute('data-testid', 'tweetText');
    quoted.textContent = opts.quotedText;
    quoteCard.appendChild(quoted);
    inner.appendChild(quoteCard);
  }

  if (opts.promoted) {
    const tracking = document.createElement('div');
    tracking.setAttribute('data-testid', 'placementTracking');
    inner.appendChild(tracking);
  }

  article.appendChild(inner);
  cell.appendChild(article);
  document.body.appendChild(cell);

  return { cell, article };
}

describe('TwitterAdapter & Distraction-Free UI Renderer', () => {
  const adapter = new TwitterAdapter();

  it('prioritizes the quoted tweet over the outer reaction when classifying Quote Retweets', async () => {
    const { article } = createMockTweetCell({
      statusId: '18900112233',
      handle: 'random_reactor',
      text: 'lmao bruh this is wild 💀😂',
      quotedHandle: 'karpathy',
      quotedText:
        'New ModernBERT transformer benchmark achieves 33ms inference latency on WebGPU with calibrated RLHF weights on arxiv.org.',
    });

    expect(adapter.extractPostId(article)).toBe('x_18900112233');
    expect(adapter.extractAuthorHandle(article)).toBe('random_reactor');
    expect(adapter.isPromoted(article)).toBe(false);

    const state = adapter.extractState(article, DEFAULT_STATE_FIELDS) as Record<string, string>;
    // Primary `state.text` and `state.author` must come from the QUOTED tweet, not the meme reaction!
    expect(state.text).toContain('ModernBERT transformer benchmark');
    expect(state.text).not.toContain('lmao bruh');
    expect(state.author).toContain('@karpathy');
    expect(article.getAttribute('data-x-lockin-qt')).toBe('true');


  });

  it('extracts and filters News & Trending items (div[data-testid="trend"])', async () => {
    const trendEl = document.createElement('div');
    trendEl.setAttribute('data-testid', 'trend');
    const span1 = document.createElement('span');
    span1.textContent = 'Entertainment · Trending';
    const span2 = document.createElement('span');
    span2.textContent = 'Celebrity Reality TV Drama';
    trendEl.append(span1, span2);
    document.body.appendChild(trendEl);

    const found = adapter.getPostElements(document.body);
    expect(found).toContain(trendEl);

    const state = adapter.extractState(trendEl, DEFAULT_STATE_FIELDS) as Record<string, string>;
    expect(state.source_type).toBe('news_or_trend');
    expect(state.text).toContain('Entertainment · Trending');


  });

  it('keeps news identity and classifier text unchanged after injecting filter controls', () => {
    const el = document.createElement('div');
    el.dataset.testid = 'trend';
    el.innerHTML = '<span>Entertainment · Trending</span><span>Celebrity drama</span>';
    document.body.append(el);
    const id = adapter.extractPostId(el);
    const state = adapter.extractState(el, DEFAULT_STATE_FIELDS);
    applyPostDecisionUI(el, id, createFastPathDecision('muted_handle', false));
    expect(adapter.extractPostId(el)).toBe(id);
    expect(adapter.extractState(el, DEFAULT_STATE_FIELDS)).toEqual(state);
  });

  it('collapses filtered posts into a 28px Ghost Bar without removing cellInnerDiv and supports Peek/Re-hide', () => {
    const { cell, article } = createMockTweetCell({
      statusId: '77777',
      handle: 'memelord',
      text: 'lmao bruh 😂😂',
    });

    const filteredDecision = createFastPathDecision('muted_handle', false);
    applyPostDecisionUI(article, 'x_77777', filteredDecision);

    expect(cell.isConnected).toBe(true);
    expect(article.isConnected).toBe(true);
    expect(article.getAttribute('data-x-lockin-state')).toBe('filtered');

    const peekBtn = article.querySelector('.x-lockin-btn-peek') as HTMLButtonElement;
    expect(peekBtn).not.toBeNull();
    expect(peekBtn.textContent).toBe('Peek');

    // Peek reveals the post and keeps the same button focused.
    peekBtn.click();
    expect(article.getAttribute('data-x-lockin-state')).toBe('peeked');
    expect(peekBtn.getAttribute('aria-expanded')).toBe('true');

    // Click Re-hide -> collapses again
    const rehideBtn = article.querySelector('.x-lockin-btn-peek') as HTMLButtonElement;
    expect(rehideBtn.textContent).toBe('Re-hide');
    rehideBtn.click();
    expect(article.getAttribute('data-x-lockin-state')).toBe('filtered');
    expect(peekBtn.getAttribute('aria-expanded')).toBe('false');

    // Clean teardown
    clearPostUI(article);
    expect(article.hasAttribute('data-x-lockin-state')).toBe(false);
    expect(article.querySelector('.x-lockin-ui')).toBeNull();
  });
});
