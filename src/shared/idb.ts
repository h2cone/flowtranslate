// Shared IndexedDB connection: one upgrade creates cache and ledger stores.
// Cache and ledger modules share the same connection to avoid upgrade races.

import { IDB_NAME, IDB_VERSION, IDB_STORES } from './constants';

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORES.cache)) {
        const s = db.createObjectStore(IDB_STORES.cache, { keyPath: 'key' });
        s.createIndex('byLastUsed', 'lastUsed');
        s.createIndex('bySize', 'size');
      }
      if (!db.objectStoreNames.contains(IDB_STORES.ledger)) {
        db.createObjectStore(IDB_STORES.ledger, { keyPath: 'tabId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

export function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
