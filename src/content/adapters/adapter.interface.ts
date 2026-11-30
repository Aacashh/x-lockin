/**
 * @fileoverview Platform Adapter Contract (`PlatformAdapter`).
 *
 * INTERVIEW ARCHITECTURE NOTE:
 * Decoupling DOM scraping behind `PlatformAdapter` keeps all Laya inference,
 * batching, caching, and Ghost Pill UI completely platform-agnostic. Adding LinkedIn
 * or Reddit is just implementing this 6-method interface.
 */

import type { StateInput } from '../../laya/types';
import type { StateFieldConfig } from '../../shared/defaults';

export type PlatformId = 'twitter' | 'linkedin' | 'reddit';

export interface PlatformAdapter {
  readonly platformId: PlatformId;
  readonly postSelector: string;
  /** Returns true when running on a supported hostname for this adapter. */
  matchesHost(hostname: string): boolean;
  /** Returns the feed container element to observe for infinite scroll mutations. */
  getFeedRoot(): HTMLElement;
  /** Finds all unprocessed or active post root elements inside `root`. */
  getPostElements(root: ParentNode): HTMLElement[];
  /** Extracts a stable unique ID (e.g., tweet status ID) for LRU caching. */
  extractPostId(el: HTMLElement): string;
  /** Extracts normalized lowercase `@handle` / username if present. */
  extractAuthorHandle(el: HTMLElement): string | null;
  /** Detects native ads / promoted posts for 0ms fast-path filtering. */
  isPromoted(el: HTMLElement): boolean;
  /** Builds Laya's customizable `state` payload based on user field checkboxes. */
  extractState(el: HTMLElement, fields: StateFieldConfig): StateInput | null;
}
