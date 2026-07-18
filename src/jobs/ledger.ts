// Job ledger: persist per-tab translation state in IndexedDB.
// Survives MV3 Service Worker recycle: after restore, completed segments are not
// lost, not rewritten, and not re-billed. Segment text is not persisted
// (content script re-enqueues after reconnect); only done/failed id sets are.

import { IDB_STORES } from '@/shared/constants';
import { openDB, reqToPromise, txDone } from '@/shared/idb';
import type { JobLedgerEntry } from '@/shared/types';

export async function ledgerSave(entry: JobLedgerEntry): Promise<void> {
  try {
    const db = await openDB();
    const tx = db.transaction(IDB_STORES.ledger, 'readwrite');
    tx.objectStore(IDB_STORES.ledger).put(entry);
    await txDone(tx);
  } catch {
    // Ledger write failure must not block the main flow
  }
}

export async function ledgerLoad(tabId: number): Promise<JobLedgerEntry | null> {
  try {
    const db = await openDB();
    const tx = db.transaction(IDB_STORES.ledger, 'readonly');
    const v = (await reqToPromise(tx.objectStore(IDB_STORES.ledger).get(tabId))) as
      | JobLedgerEntry
      | undefined;
    return v ?? null;
  } catch {
    return null;
  }
}

export async function ledgerDelete(tabId: number): Promise<void> {
  try {
    const db = await openDB();
    const tx = db.transaction(IDB_STORES.ledger, 'readwrite');
    tx.objectStore(IDB_STORES.ledger).delete(tabId);
    await txDone(tx);
  } catch {
    // ignore
  }
}

export async function ledgerList(): Promise<JobLedgerEntry[]> {
  try {
    const db = await openDB();
    const tx = db.transaction(IDB_STORES.ledger, 'readonly');
    const all = (await reqToPromise(tx.objectStore(IDB_STORES.ledger).getAll())) as JobLedgerEntry[];
    return all ?? [];
  } catch {
    return [];
  }
}

/** Drop ledger entries not updated within maxAgeMs (avoid unbounded growth). */
export async function ledgerPrune(maxAgeMs: number): Promise<void> {
  const now = Date.now();
  const list = await ledgerList();
  const stale = list.filter((e) => now - e.updatedAt > maxAgeMs);
  if (stale.length === 0) return;
  try {
    const db = await openDB();
    const tx = db.transaction(IDB_STORES.ledger, 'readwrite');
    const store = tx.objectStore(IDB_STORES.ledger);
    for (const e of stale) store.delete(e.tabId);
    await txDone(tx);
  } catch {
    // ignore
  }
}
