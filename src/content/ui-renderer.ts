import type { FeedDecision } from '../shared/gpu';
import { isNewsOrTrendElement } from './adapters/twitter.adapter';

const UI_ATTR = 'data-x-lockin-state';
const PROCESSED_ATTR = 'data-x-lockin-id';
// Reddit puts visible card content in shadow DOM. Its Peek bar sits beside the card.
const bars = new WeakMap<HTMLElement, HTMLElement>();

export function clearPostUI(el: HTMLElement): void {
  el.removeAttribute(UI_ATTR);
  el.removeAttribute(PROCESSED_ATTR);
  bars.get(el)?.remove();
  bars.delete(el);
}

export function applyPostDecisionUI(el: HTMLElement, postId: string, decision: FeedDecision): void {
  clearPostUI(el);
  el.setAttribute(PROCESSED_ATTR, postId);
  if (decision.verdict !== 'filter') {
    el.setAttribute(UI_ATTR, 'kept');
    return;
  }

  el.setAttribute(UI_ATTR, 'filtered');
  const bar = document.createElement('div');
  const newsClass = isNewsOrTrendElement(el) ? ' is-news-pill' : '';
  const reddit = el.localName === 'shreddit-post';
  bar.className = `x-lockin-ui x-lockin-ghost-pill${newsClass}${reddit ? ' x-lockin-reddit-bar' : ''}`;

  const label = document.createElement('span');
  label.className = 'x-lockin-ghost-tag';
  label.textContent = decision.winningCategory.label;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'x-lockin-btn x-lockin-btn-peek';
  button.textContent = 'Peek';
  button.setAttribute('aria-expanded', 'false');
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    const peeked = el.getAttribute(UI_ATTR) !== 'peeked';
    el.setAttribute(UI_ATTR, peeked ? 'peeked' : 'filtered');
    bar.classList.toggle('is-peeked', peeked);
    button.textContent = peeked ? 'Re-hide' : 'Peek';
    button.setAttribute('aria-expanded', String(peeked));
  });

  bar.append(label, button);
  bars.set(el, bar);
  if (reddit) {
    if (el.slot) bar.slot = el.slot;
    el.before(bar);
  } else el.prepend(bar);
}
