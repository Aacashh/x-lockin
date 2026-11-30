/** Pinned, integrity-checked model data. Cache hits never make a network request. */
import { MODEL_BASE_URL, MODEL_CACHE, MODEL_FILES } from './model-spec';
export type ModelFile = keyof typeof MODEL_FILES;
export class ModelAssetStore {
  constructor(private readonly onFile: (file: ModelFile, bytes: number) => void = () => {}, private readonly fetcher: typeof fetch = globalThis.fetch.bind(globalThis)) {}
  private async verify(file: ModelFile, bytes: ArrayBuffer): Promise<void> {
    const expected = MODEL_FILES[file];
    if (bytes.byteLength !== expected.bytes) throw new Error(`Unexpected size for ${file}.`);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    if (hex !== expected.sha256) throw new Error(`SHA-256 mismatch for ${file}.`);
  }
  async read(file: ModelFile, signal: AbortSignal): Promise<ArrayBuffer> {
    signal.throwIfAborted();
    const url = `${MODEL_BASE_URL}/${file}`;
    let cache: Cache | undefined;
    try { if (typeof caches !== 'undefined') cache = await caches.open(MODEL_CACHE); } catch { /* Disk cache unavailable. */ }
    const hit = await cache?.match(url);
    if (hit) {
      try {
        const bytes = await hit.arrayBuffer();
        await this.verify(file, bytes);
        signal.throwIfAborted();
        this.onFile(file, bytes.byteLength);
        return bytes;
      } catch (error) {
        signal.throwIfAborted();
        await cache?.delete(url);
      }
    }
    const response = await this.fetcher(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!response.ok) throw new Error(`Model download failed: ${file} (HTTP ${response.status}).`);
    const bytes = await response.arrayBuffer();
    signal.throwIfAborted();
    await this.verify(file, bytes);
    signal.throwIfAborted();
    try { await cache?.put(url, new Response(bytes)); } catch { /* Quota failure must not break inference. */ }
    this.onFile(file, bytes.byteLength);
    return bytes;
  }
}
