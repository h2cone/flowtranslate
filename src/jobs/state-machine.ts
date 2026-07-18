// Per-tab job state machine: idle -> translating -> translated | error.
// Maintains segment sets (pending/inFlight/done/failed) and priority; supports incremental enqueue.
// Critical state is persisted via the ledger to survive Service Worker recycle.

import type {
  JobLedgerEntry,
  JobProgress,
  JobState,
  JobStatus,
  ProviderError,
  Segment,
  SegmentPriority,
  SourceLang,
  TargetLang,
} from '@/shared/types';
import { utf8ByteLength } from '@/shared/util';
import { ledgerDelete, ledgerSave } from './ledger';

const VALID_TRANSITIONS: Record<JobState, JobState[]> = {
  idle: ['translating'],
  translating: ['translated', 'error', 'idle'],
  translated: ['idle', 'translating'],
  error: ['idle', 'translating'],
};

export class TabJob {
  tabId: number;
  url: string;
  provider: string;
  sourceLang: SourceLang;
  targetLang: TargetLang;
  state: JobState = 'idle';
  startedAt?: number;
  updatedAt = Date.now();
  lastError?: string;

  private segmentData = new Map<string, Segment>();
  private pending = new Set<string>();
  private inFlight = new Set<string>();
  private done = new Set<string>();
  private failed = new Map<string, { error: ProviderError; attempts: number }>();
  private persistTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(opts: {
    tabId: number;
    url: string;
    provider: string;
    sourceLang: SourceLang;
    targetLang: TargetLang;
  }) {
    this.tabId = opts.tabId;
    this.url = opts.url;
    this.provider = opts.provider;
    this.sourceLang = opts.sourceLang;
    this.targetLang = opts.targetLang;
  }

  transition(to: JobState): boolean {
    const allowed = VALID_TRANSITIONS[this.state] ?? [];
    if (!allowed.includes(to)) return false;
    this.state = to;
    this.updatedAt = Date.now();
    if (to === 'translating' && !this.startedAt) this.startedAt = Date.now();
    this.schedulePersist();
    return true;
  }

  /** Incremental enqueue: skip known segments; add new ones to pending. */
  enqueue(segments: Segment[]): number {
    let added = 0;
    for (const seg of segments) {
      if (this.segmentData.has(seg.id) || this.done.has(seg.id)) continue;
      // Re-queue previously failed segments when re-enqueued (retry unfinished)
      this.failed.delete(seg.id);
      this.segmentData.set(seg.id, seg);
      this.pending.add(seg.id);
      added++;
    }
    this.updatedAt = Date.now();
    if (
      added > 0 &&
      this.pending.size > 0 &&
      (this.state === 'idle' || this.state === 'translated' || this.state === 'error')
    ) {
      this.transition('translating');
    }
    this.schedulePersist();
    return added;
  }

  /** Atomically take a pending batch (by priority) into inFlight. */
  takeBatch(maxSeg: number, maxChars: number, maxUtf8Bytes?: number): Segment[] {
    const candidates = [...this.pending]
      .map((id) => this.segmentData.get(id))
      .filter((s): s is Segment => !!s)
      .sort((a, b) => a.priority - b.priority);
    const batch: Segment[] = [];
    let chars = 0;
    let bytes = 0;
    for (const seg of candidates) {
      if (batch.length >= maxSeg) break;
      if (chars + seg.text.length > maxChars && batch.length > 0) break;
      if (maxUtf8Bytes != null) {
        const b = utf8ByteLength(seg.text);
        if (bytes + b > maxUtf8Bytes && batch.length > 0) break;
        bytes += b;
      }
      batch.push(seg);
      chars += seg.text.length;
    }
    for (const seg of batch) {
      this.pending.delete(seg.id);
      this.inFlight.add(seg.id);
    }
    return batch;
  }

  /** Return inFlight segments to pending (on retry). */
  release(ids: string[]): void {
    for (const id of ids) {
      this.inFlight.delete(id);
      if (!this.done.has(id) && !this.failed.has(id)) this.pending.add(id);
    }
  }

  /** Mark complete. */
  complete(id: string): void {
    this.inFlight.delete(id);
    this.pending.delete(id);
    this.failed.delete(id);
    this.done.add(id);
    this.updatedAt = Date.now();
    this.schedulePersist();
  }

  /** Mark failed. */
  fail(id: string, error: ProviderError, attempts: number): void {
    this.inFlight.delete(id);
    this.pending.delete(id);
    this.failed.set(id, { error, attempts });
    this.updatedAt = Date.now();
    if (error.kind === 'auth' || error.kind === 'config') this.lastError = error.message;
    this.schedulePersist();
  }

  /** Whether any segments are still pending. */
  hasPending(): boolean {
    return this.pending.size > 0 || this.inFlight.size > 0;
  }

  /** Reset failed segments so they can be retried (click retry). */
  retryFailed(ids?: string[]): number {
    const targets = ids ?? [...this.failed.keys()];
    let n = 0;
    for (const id of targets) {
      if (this.failed.has(id)) {
        this.failed.delete(id);
        this.pending.add(id);
        n++;
      }
    }
    if (n > 0) {
      this.lastError = undefined;
      this.schedulePersist();
    }
    return n;
  }

  /** Ids of unfinished (failed or pending) segments for partial retry. */
  unfinishedIds(): string[] {
    return [...this.failed.keys(), ...this.pending];
  }

  progress(): JobProgress {
    return {
      total: this.segmentData.size,
      done: this.done.size,
      failed: this.failed.size,
      pending: this.pending.size + this.inFlight.size,
    };
  }

  failedCount(): number {
    return this.failed.size;
  }

  doneCount(): number {
    return this.done.size;
  }

  toStatus(): JobStatus {
    return {
      tabId: this.tabId,
      state: this.state,
      url: this.url,
      provider: this.provider,
      progress: this.progress(),
      startedAt: this.startedAt,
      updatedAt: this.updatedAt,
      lastError: this.lastError,
    };
  }

  toLedger(): JobLedgerEntry {
    const failed: Record<string, ProviderError> = {};
    for (const [id, f] of this.failed) failed[id] = f.error;
    return {
      tabId: this.tabId,
      requestId: `${this.tabId}`,
      url: this.url,
      provider: this.provider,
      sourceLang: this.sourceLang,
      targetLang: this.targetLang,
      state: this.state,
      done: [...this.done],
      failed,
      total: this.segmentData.size,
      updatedAt: this.updatedAt,
    };
  }

  /** Restore from ledger: mark completed ids as done. */
  restoreFromLedger(entry: JobLedgerEntry): void {
    for (const id of entry.done) this.done.add(id);
    for (const [id, err] of Object.entries(entry.failed)) {
      this.failed.set(id, { error: err, attempts: 0 });
    }
    if (entry.provider) this.provider = entry.provider;
  }

  getSegment(id: string): Segment | undefined {
    return this.segmentData.get(id);
  }

  priorityOf(id: string): SegmentPriority {
    return this.segmentData.get(id)?.priority ?? 1;
  }

  /** Update pending segment priority (raise when entering viewport). */
  setPriority(ids: string[], priority: SegmentPriority): void {
    for (const id of ids) {
      const seg = this.segmentData.get(id);
      if (seg && (this.pending.has(id) || this.inFlight.has(id))) {
        seg.priority = priority;
      }
    }
  }

  /** Debounced persist. */
  private schedulePersist(): void {
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      void ledgerSave(this.toLedger());
    }, 300);
  }

  async clearLedger(): Promise<void> {
    if (this.persistTimer) clearTimeout(this.persistTimer);
    await ledgerDelete(this.tabId);
  }
}
