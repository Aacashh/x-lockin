import type { FeedDecision, FeedbackChoice } from '../shared/feed';
import { isNewsOrTrendElement } from './adapters/twitter.adapter';

const UI_ATTR = 'data-x-lockin-state';
const PROCESSED_ATTR = 'data-x-lockin-id';
const bars = new WeakMap<HTMLElement, HTMLElement>();
const owners = new WeakMap<HTMLElement, HTMLElement>();

export function removedBarOwner(bar: HTMLElement): HTMLElement | undefined {
  const owner = owners.get(bar);
  return owner && bars.get(owner) === bar && !bar.isConnected ? owner : undefined;
}

export function hasPostUI(el: HTMLElement): boolean {
  const bar = bars.get(el);
  return el.hasAttribute(PROCESSED_ATTR) && el.hasAttribute(UI_ATTR) &&
    (!bar || (bar.isConnected && bar.parentElement === (el.localName === 'shreddit-post' ? el.parentElement : el)));
}

export function clearPostUI(el: HTMLElement): void {
  el.removeAttribute(UI_ATTR);
  el.removeAttribute(PROCESSED_ATTR);
  bars.get(el)?.remove();
  bars.delete(el);
}

export function applyPostDecisionUI(
  el: HTMLElement, postId: string, decision: FeedDecision,
  onFeedback?: (choice: FeedbackChoice) => Promise<void>, canUndo = false, cached = false,
): void {
  clearPostUI(el);
  el.setAttribute(PROCESSED_ATTR, postId);
  const collapsed = decision.verdict === 'filter' && !el.contains(document.activeElement);
  el.setAttribute(UI_ATTR, collapsed ? 'filtered' : 'kept');
  if (!collapsed && !onFeedback) return;

  const reddit = el.localName === 'shreddit-post';
  const bar = document.createElement('div');
  bar.title = cached ? 'X-LockIn · Cached decision' : 'X-LockIn · Local decision';
  bar.className = 'x-lockin-ui' + (collapsed ? ' x-lockin-ghost-pill' : ' x-lockin-feedback-bar');
  if (reddit) bar.classList.add('x-lockin-reddit-bar');
  if (isNewsOrTrendElement(el)) bar.classList.add('is-news-pill');
  if (collapsed) {
    const label = document.createElement('span');
    label.className = 'x-lockin-ghost-tag';
    label.textContent = decision.reason === 'hidden_topic' ? 'Hidden topic · ' + decision.winningCategory.label : decision.winningCategory.label;
    const peek = document.createElement('button');
    peek.type = 'button';
    peek.className = 'x-lockin-btn x-lockin-btn-peek';
    peek.textContent = 'Peek';
    peek.setAttribute('aria-expanded', 'false');
    peek.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const expanded = el.getAttribute(UI_ATTR) !== 'peeked';
      el.setAttribute(UI_ATTR, expanded ? 'peeked' : 'filtered');
      bar.classList.toggle('is-peeked', expanded);
      peek.textContent = expanded ? 'Re-hide' : 'Peek';
      peek.setAttribute('aria-expanded', String(expanded));
    });
    bar.append(label, peek);
  }
  if (onFeedback) {
    const menu = document.createElement('details');
    menu.className = 'x-lockin-feedback';
    const summary = document.createElement('summary');
    summary.textContent = 'Feedback';
    const actions = document.createElement('div');
    actions.className = 'x-lockin-feedback-actions';
    const status = document.createElement('span');
    status.setAttribute('role', 'status');
    for (const [choice, title] of [['more', 'More like this'], ['less', 'Less like this'], ['undo', 'Undo']] as const) {
      if (choice === 'undo' && !canUndo) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'x-lockin-btn';
      button.textContent = title;
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (menu.getAttribute('aria-busy') === 'true') return;
        menu.setAttribute('aria-busy', 'true');
        status.textContent = 'Saving…';
        void onFeedback(choice).then(() => {
          bars.get(el)?.querySelector<HTMLElement>('summary')?.focus();
        }, (error: unknown) => {
          status.textContent = error instanceof Error ? error.message : 'Could not save feedback.';
        }).finally(() => menu.removeAttribute('aria-busy'));
      });
      actions.append(button);
    }
    actions.append(status);
    menu.append(summary, actions);
    menu.addEventListener('click', (event) => event.stopPropagation());
    bar.append(menu);
  }
  bars.set(el, bar);
  owners.set(bar, el);
  if (reddit) {
    if (el.slot) bar.slot = el.slot;
    if (collapsed) el.before(bar);
    else el.after(bar);
  } else if (collapsed) el.prepend(bar);
  else el.append(bar);
}
