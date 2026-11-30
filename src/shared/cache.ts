/**
 * @fileoverview O(1) Least-Recently-Used (LRU) Cache keyed by post ID + settings fingerprint.
 *
 * WHY THIS MATTERS FOR X/TWITTER:
 * X uses a virtualized timeline (`cellInnerDiv`) that destroys and re-creates tweet DOM nodes
 * as you scroll up and down. Caching decisions by `postId` + `settingsHash` lets us replay
 * decisions in <0.1ms without re-running Laya inference.
 */

export class LRUCache<K, V> {
  private readonly store = new Map<K, V>();

  constructor(private readonly maxSize: number = 2000) {
    if (maxSize < 1) {
      throw new Error('LRUCache maxSize must be >= 1');
    }
  }

  get size(): number {
    return this.store.size;
  }

  get(key: K): V | undefined {
    const val = this.store.get(key);
    if (val === undefined) return undefined;
    // Refresh recency by moving key to the end of Map iteration order
    this.store.delete(key);
    this.store.set(key, val);
    return val;
  }

  set(key: K, value: V): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxSize) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, value);
  }

  has(key: K): boolean {
    return this.store.has(key);
  }

  clear(): void {
    this.store.clear();
  }
}

/**
 * Generates a short deterministic hash of the active settings that affect classification
 * so editing a category or toggling multilingual invalidates stale cached post verdicts cleanly.
 */
export function computeSettingsFingerprint(input: unknown): string {
  const json = JSON.stringify(input);
  let hash = 2166136261;
  for (let i = 0; i < json.length; i++) {
    hash ^= json.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}
