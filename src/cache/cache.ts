// IndexedDB LRU translation cache.
// Cache key: normalized source + source/target lang + provider/model version.
// Fixed 100MB cap; automatic LRU eviction (no UI).

import { DEFAULT_CACHE_LIMIT_MB, IDB_STORES } from '@/shared/constants';
import { openDB, reqToPromise, txDone } from '@/shared/idb';
import { hashString, normalizeText } from '@/shared/util';
import type { CacheEntry } from '@/shared/types';

export interface CacheKeyFields {
  source: string;
  sourceLang: string;
  targetLang: string;
  provider: string;
  model?: string;
}

/** Compute cache key. */
export function cacheKey(fields: CacheKeyFields): string {
  const parts = [
    normalizeText(fields.source),
    fields.sourceLang,
    fields.targetLang,
    fields.provider,
    fields.model ?? '',
  ];
  return 'c_' + hashString(parts.join('\u0001'));
}

/** Read cached translation. On hit, update lastUsed. */
export async function cacheGet(key: string): Promise<string | null> {
  try {
    const db = await openDB();
    const tx = db.transaction(IDB_STORES.cache, 'readwrite');
    const store = tx.objectStore(IDB_STORES.cache);
    const entry = (await reqToPromise(store.get(key))) as CacheEntry | undefined;
    if (!entry) return null;
    entry.lastUsed = Date.now();
    store.put(entry);
    return entry.translation;
  } catch {
    return null;
  }
}

/** Write to cache and LRU-evict when over limit. */
export async function cacheSet(
  fields: CacheKeyFields,
  translation: string,
  limitMb: number = DEFAULT_CACHE_LIMIT_MB,
): Promise<void> {
  try {
    const db = await openDB();
    const key = cacheKey(fields);
    const size = estimateSize(fields.source) + estimateSize(translation);
    const entry: CacheEntry = {
      key,
      source: fields.source,
      sourceLang: fields.sourceLang,
      targetLang: fields.targetLang,
      provider: fields.provider,
      model: fields.model,
      translation,
      size,
      lastUsed: Date.now(),
    };
    const tx = db.transaction(IDB_STORES.cache, 'readwrite');
    const store = tx.objectStore(IDB_STORES.cache);
    store.put(entry);
    await txDone(tx);
    await evictIfNeeded(db, limitMb);
  } catch {
    // Cache failure must not block the main flow
  }
}

/** Batch write. */
export async function cacheSetMany(
  entries: Array<{ fields: CacheKeyFields; translation: string }>,
  limitMb: number = DEFAULT_CACHE_LIMIT_MB,
): Promise<void> {
  if (entries.length === 0) return;
  try {
    const db = await openDB();
    const tx = db.transaction(IDB_STORES.cache, 'readwrite');
    const store = tx.objectStore(IDB_STORES.cache);
    for (const { fields, translation } of entries) {
      const key = cacheKey(fields);
      const size = estimateSize(fields.source) + estimateSize(translation);
      const entry: CacheEntry = {
        key,
        source: fields.source,
        sourceLang: fields.sourceLang,
        targetLang: fields.targetLang,
        provider: fields.provider,
        model: fields.model,
        translation,
        size,
        lastUsed: Date.now(),
      };
      store.put(entry);
    }
    await txDone(tx);
    await evictIfNeeded(db, limitMb);
  } catch {
    // ignore
  }
}

/** Clear the entire cache. */
export async function cacheClear(): Promise<void> {
  try {
    const db = await openDB();
    const tx = db.transaction(IDB_STORES.cache, 'readwrite');
    tx.objectStore(IDB_STORES.cache).clear();
    await txDone(tx);
  } catch {
    // ignore
  }
}

/** Estimate total cache size in bytes (approximate). */
export async function cacheSize(): Promise<number> {
  try {
    const db = await openDB();
    const tx = db.transaction(IDB_STORES.cache, 'readonly');
    const store = tx.objectStore(IDB_STORES.cache);
    const all = (await reqToPromise(store.getAll())) as CacheEntry[];
    return all.reduce((sum, e) => sum + (e.size ?? 0), 0);
  } catch {
    return 0;
  }
}

/** Number of cache entries. */
export async function cacheCount(): Promise<number> {
  try {
    const db = await openDB();
    const tx = db.transaction(IDB_STORES.cache, 'readonly');
    const store = tx.objectStore(IDB_STORES.cache);
    return (await reqToPromise(store.count())) as number;
  } catch {
    return 0;
  }
}

function estimateSize(text: string): number {
  // UTF-16 approximation: 2 bytes per character
  return text.length * 2;
}

async function evictIfNeeded(db: IDBDatabase, limitMb: number): Promise<void> {
  const limitBytes = limitMb * 1024 * 1024;
  const total = await cacheSize();
  if (total <= limitBytes) return;
  // Walk by lastUsed ascending; evict until under threshold
  return new Promise((resolve) => {
    const tx = db.transaction(IDB_STORES.cache, 'readwrite');
    const store = tx.objectStore(IDB_STORES.cache);
    const idx = store.index('byLastUsed');
    let freed = 0;
    const need = total - limitBytes;
    const req = idx.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor || freed >= need) return;
      const entry = cursor.value as CacheEntry;
      freed += entry.size ?? 0;
      cursor.delete();
      cursor.continue();
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
    tx.onabort = () => resolve();
  });
}
