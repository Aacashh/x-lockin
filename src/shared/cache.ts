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

  delete(key: K): void {
    this.store.delete(key);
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

/** Hash cache inputs so post text never enters the persisted cache. */
export async function cacheDigest(input: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(input));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

interface CacheStore<V> {
  load(): Promise<Array<[string, V]>>;
  save(entries: Array<[string, V]>, removed: string[]): Promise<void>;
}

/** Bounded batch cache with shared in-flight jobs and independently cancellable readers. */
export class BatchCache<V> {
  private readonly entries = new Map<string, V>();
  private readonly pending = new Map<string, { job: Job<V>; index: number }>();
  private ready?: Promise<void>;
  private writes = Promise.resolve();

  constructor(private readonly limit: number, private readonly storage?: CacheStore<V>) {
    if (limit < 1) throw new Error('Cache limit must be positive.');
  }

  private initialize(): Promise<void> {
    return this.ready ??= (async () => {
      const saved = await this.storage?.load().catch(() => []) ?? [];
      for (const [key, value] of saved.slice(-this.limit)) {
        this.entries.set(key, value);
      }
    })();
  }

  private touch(key: string, value: V): string[] {
    this.entries.delete(key);
    this.entries.set(key, value);
    const removed: string[] = [];
    if (this.entries.size > this.limit) {
      const oldest = this.entries.keys().next().value!;
      this.entries.delete(oldest);
      removed.push(oldest);
    }
    return removed;
  }

  private persist(entries: Array<[string, V]>, removed: string[]): Promise<void> {
    if (!this.storage) return Promise.resolve();
    this.writes = this.writes.then(() => this.storage!.save(entries, removed)).catch(() => {});
    return this.writes;
  }

  async getMany(keys: string[], signal: AbortSignal, compute: (keys: string[], signal: AbortSignal) => Promise<V[]>): Promise<V[]> {
    await this.initialize();
    signal.throwIfAborted();
    const missing = [...new Set(keys.filter((key) => !this.entries.has(key) && !this.pending.has(key)))];
    if (missing.length) {
      const job: Job<V> = { controller: new AbortController(), readers: 0, promise: Promise.resolve([]) };
      job.promise = Promise.resolve().then(() => compute(missing, job.controller.signal)).then(async (results) => {
        job.controller.signal.throwIfAborted();
        if (results.length !== missing.length) throw new Error('Unexpected cache result count.');
        const removed = missing.flatMap((key, index) => this.touch(key, results[index]));
        const added = missing.map((key, index): [string, V] => [key, results[index]]);
        await this.persist(added.filter(([key]) => this.entries.has(key)), removed.filter((key) => !this.entries.has(key)));
        return results;
      }).finally(() => {
        for (const key of missing) if (this.pending.get(key)?.job === job) this.pending.delete(key);
      });
      missing.forEach((key, index) => this.pending.set(key, { job, index }));
    }
    const jobs = new Set<Job<V>>();
    const results = keys.map((key) => {
      const value = this.entries.get(key);
      if (value !== undefined) { this.touch(key, value); return Promise.resolve(value); }
      const entry = this.pending.get(key)!;
      jobs.add(entry.job);
      return entry.job.promise.then((values) => values[entry.index]);
    });
    for (const job of jobs) job.readers++;
    let rejectAbort: (reason: unknown) => void = () => {};
    const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; });
    const onAbort = () => rejectAbort(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    try { return await Promise.race([Promise.all(results), aborted]); }
    finally {
      signal.removeEventListener('abort', onAbort);
      for (const job of jobs) {
        if (--job.readers === 0) {
          job.controller.abort();
          for (const [key, entry] of this.pending) if (entry.job === job) this.pending.delete(key);
        }
      }
    }
  }
}

interface Job<V> {
  controller: AbortController;
  readers: number;
  promise: Promise<V[]>;
}
