import { describe, expect, it, vi } from 'vitest';
import { BatchCache, cacheDigest } from '../src/shared/cache';

describe('prediction batch cache', () => {
  it('shares overlapping work, restores session entries and evicts least recently used', async () => {
    const saved = new Map<string, number>();
    const storage = { load: async () => [...saved], save: async (entries: Array<[string, number]>, removed: string[]) => {
      removed.forEach((key) => saved.delete(key));
      entries.forEach(([key, value]) => saved.set(key, value));
    } };
    const cache = new BatchCache<number>(2, storage);
    const compute = vi.fn(async (keys: string[]) => keys.map((key) => key.charCodeAt(0)));
    const signal = new AbortController().signal;
    expect(await Promise.all([cache.getMany(['a', 'b'], signal, compute), cache.getMany(['b'], signal, compute)]))
      .toEqual([[97, 98], [98]]);
    expect(compute).toHaveBeenCalledTimes(1);
    await cache.getMany(['a'], signal, compute);
    await cache.getMany(['c'], signal, compute);
    const restored = new BatchCache<number>(2, storage);
    await restored.getMany(['a', 'c'], signal, compute);
    expect(compute).toHaveBeenCalledTimes(2);
    await restored.getMany(['b'], signal, compute);
    expect(compute).toHaveBeenCalledTimes(3);
  });

  it('keeps shared work alive when one reader cancels and retries failures', async () => {
    const cache = new BatchCache<number>(2);
    let finish!: (values: number[]) => void;
    const compute = vi.fn(() => new Promise<number[]>((resolve) => { finish = resolve; }));
    const controller = new AbortController();
    const first = cache.getMany(['a'], controller.signal, compute);
    const second = cache.getMany(['a'], new AbortController().signal, compute);
    await vi.waitFor(() => expect(compute).toHaveBeenCalledOnce());
    controller.abort();
    await expect(first).rejects.toBeDefined();
    finish([4]);
    expect(await second).toEqual([4]);
    const failing = vi.fn(async () => { throw new Error('failed'); });
    await expect(cache.getMany(['b'], new AbortController().signal, failing)).rejects.toThrow('failed');
    expect(await cache.getMany(['b'], new AbortController().signal, async () => [5])).toEqual([5]);
  });

  it('separates settings and text without storing either in keys', async () => {
    const key = await cacheDigest(['private text', 'balanced']);
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(key).toBe(await cacheDigest(['private text', 'balanced']));
    expect(key).not.toBe(await cacheDigest(['private text', 'strict']));
  });
});
