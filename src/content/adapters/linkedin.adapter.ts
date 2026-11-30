/**
 * @fileoverview LinkedIn Feed Adapter (Phase-2 ready stub implementing `PlatformAdapter`).
 *
 * To activate on LinkedIn, add `"https://www.linkedin.com/*"` to `content_scripts.matches`
 * in `public/manifest.json` and register `new LinkedInAdapter()` in `src/content/index.ts`.
 */

import type { StateInput } from '../../laya/types';
import type { StateFieldConfig } from '../../shared/defaults';
import type { PlatformAdapter } from './adapter.interface';

export class LinkedInAdapter implements PlatformAdapter {
  readonly platformId = 'linkedin' as const;
  readonly postSelector = '.feed-shared-update-v2';

  matchesHost(hostname: string): boolean {
    return hostname === 'www.linkedin.com' || hostname.endsWith('.linkedin.com');
  }

  getFeedRoot(): HTMLElement {
    return (
      (document.querySelector('main.scaffold-layout__main') as HTMLElement | null) ??
      document.body
    );
  }

  getPostElements(root: ParentNode): HTMLElement[] {
    return Array.from(root.querySelectorAll<HTMLElement>('.feed-shared-update-v2'));
  }

  extractPostId(el: HTMLElement): string {
    const urn = el.getAttribute('data-urn') ?? el.getAttribute('data-id');
    return urn ? `li_${urn}` : `li_${Math.random().toString(36).slice(2, 10)}`;
  }

  extractAuthorHandle(el: HTMLElement): string | null {
    const actor = el.querySelector('.update-components-actor__name')?.textContent?.trim();
    return actor ? actor.toLowerCase().replace(/\s+/g, '_') : null;
  }

  isPromoted(el: HTMLElement): boolean {
    const sub = el.querySelector('.update-components-actor__sub-description')?.textContent ?? '';
    return /\bPromoted\b/i.test(sub);
  }

  extractState(el: HTMLElement, fields: StateFieldConfig): StateInput | null {
    const state: Record<string, string> = {};
    if (fields.text) {
      const body = el.querySelector('.feed-shared-update-v2__description')?.textContent?.trim();
      if (body) state.text = body;
    }
    if (fields.author) {
      const author = el.querySelector('.update-components-actor__name')?.textContent?.trim();
      if (author) state.author = author;
    }
    return Object.keys(state).length > 0 ? state : null;
  }
}
