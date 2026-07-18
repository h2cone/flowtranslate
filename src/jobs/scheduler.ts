// Scheduler: single-provider priority queue, cache, one retry, content shrink once.
// - One job binds one TranslationProvider for its lifetime (no candidate switching).
// - Retry only network / 429 / 5xx, at most once.
// - 401/403 fail immediately.
// - Content integrity failure: bisect once, then keep original.
// - Cache hits complete without calling the provider.

import { DEFAULT_CACHE_LIMIT_MB, SCHEDULER } from '@/shared/constants';
import { cacheGet, cacheKey, cacheSetMany, type CacheKeyFields } from '@/cache/cache';
import { checkBatchIntegrity, checkResultIntegrity } from '@/security/validation';
import { backoffDelay, localId, sleep } from '@/shared/util';
import type {
  ProviderError,
  Segment,
  SegmentError,
  SegmentResult,
  TranslationBatch,
  TranslationResult,
} from '@/shared/types';
import type { TranslationProvider } from '@/providers/types';
import { extractProviderError } from '@/providers/types';
import type { TabJob } from './state-machine';

export interface SchedulerCallbacks {
  onResult: (tabId: number, results: SegmentResult[]) => void;
  onError: (tabId: number, errors: SegmentError[]) => void;
  onProgress: (tabId: number, job: TabJob) => void;
  onStateChange: (tabId: number, job: TabJob) => void;
}

export class Scheduler {
  constructor(
    private provider: TranslationProvider,
    private callbacks: SchedulerCallbacks,
  ) {}

  /** Run until complete or cancelled. */
  async run(job: TabJob, signal: AbortSignal): Promise<void> {
    const caps = this.provider.capabilities();
    const maxConc = Math.max(1, Math.min(SCHEDULER.concurrency, caps.maxConcurrency ?? 2, 2));
    const workers = Array.from({ length: maxConc }, () => this.worker(job, signal));
    try {
      await Promise.all(workers);
    } finally {
      this.finalize(job);
    }
  }

  private async worker(job: TabJob, signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const caps = this.provider.capabilities();
      const batch = job.takeBatch(
        caps.maxSegmentsPerBatch,
        caps.maxBatchChars,
        caps.maxBatchUtf8Bytes,
      );
      if (batch.length === 0) break;
      try {
        await this.processBatch(job, batch, signal);
      } catch (e) {
        job.release(batch.map((s) => s.id));
        if (signal.aborted) return;
        console.warn('scheduler batch error', e);
      }
      this.callbacks.onProgress(job.tabId, job);
    }
  }

  private async processBatch(job: TabJob, segments: Segment[], signal: AbortSignal): Promise<void> {
    const cachedResults: SegmentResult[] = [];
    const toTranslate: Segment[] = [];
    for (const seg of segments) {
      const key = this.cacheKeyFor(seg, job);
      const cached = await cacheGet(key);
      if (cached) {
        cachedResults.push({ id: seg.id, text: cached });
        job.complete(seg.id);
        continue;
      }
      toTranslate.push(seg);
    }
    if (cachedResults.length > 0) {
      this.callbacks.onResult(job.tabId, cachedResults);
    }
    if (toTranslate.length === 0) return;

    await this.translateWithRetry(job, toTranslate, signal);
  }

  private async translateWithRetry(
    job: TabJob,
    segments: Segment[],
    signal: AbortSignal,
  ): Promise<void> {
    let current = segments;
    let sameRetryUsed = false;
    let contentShrinkUsed = false;
    let attempt = 0;

    while (current.length > 0 && attempt <= SCHEDULER.maxRetries + 1) {
      if (signal.aborted) {
        job.release(current.map((s) => s.id));
        return;
      }

      const caps = this.provider.capabilities();
      const timeoutMs = caps.requestTimeoutMs ?? SCHEDULER.requestTimeoutMs;
      const controller = new AbortController();
      let timedOut = false;
      const timeout = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      const onOuterAbort = () => controller.abort();
      signal.addEventListener('abort', onOuterAbort, { once: true });

      try {
        const batch = this.buildBatch(current, job);
        const result = await this.provider.translate(batch, controller.signal);
        const handled = this.handleResult(job, current, result);
        if (handled.retryableContent && current.length > 1 && !contentShrinkUsed) {
          contentShrinkUsed = true;
          const keep = current.slice(0, Math.ceil(current.length / 2));
          const rest = current.slice(keep.length);
          job.release(rest.map((s) => s.id));
          current = keep;
          attempt++;
          await this.backoff(attempt, signal);
          continue;
        }
        if (handled.failed.length > 0) {
          // Per-segment integrity failures: fail them, don't retry forever
          this.failAll(
            job,
            handled.failed,
            {
              kind: 'content',
              message: 'Integrity check failed',
              retryable: false,
            },
            attempt,
          );
          return;
        }
        return;
      } catch (e) {
        if (signal.aborted) {
          job.release(current.map((s) => s.id));
          return;
        }
        const pe: ProviderError = timedOut
          ? {
              kind: 'network',
              message: '翻译请求超时，请重试',
              retryable: true,
            }
          : extractProviderError(e, this.provider);

        if (pe.kind === 'auth' || pe.kind === 'config' || pe.kind === 'quota') {
          this.failAll(job, current, pe, attempt);
          job.lastError = pe.message;
          return;
        }

        if (pe.kind === 'content' && current.length > 1 && !contentShrinkUsed) {
          contentShrinkUsed = true;
          const keep = current.slice(0, Math.ceil(current.length / 2));
          const rest = current.slice(keep.length);
          job.release(rest.map((s) => s.id));
          current = keep;
          attempt++;
          await this.backoff(attempt, signal);
          continue;
        }

        if (
          (pe.kind === 'network' || pe.kind === 'server' || pe.kind === 'rate_limit') &&
          pe.retryable &&
          !sameRetryUsed
        ) {
          sameRetryUsed = true;
          attempt++;
          const delay = pe.kind === 'rate_limit' ? 2000 : undefined;
          if (delay) await sleep(delay, signal).catch(() => {});
          else await this.backoff(attempt, signal);
          continue;
        }

        this.failAll(job, current, pe, attempt);
        if (!job.lastError) job.lastError = pe.message;
        return;
      } finally {
        clearTimeout(timeout);
        signal.removeEventListener('abort', onOuterAbort);
      }
    }

    this.failAll(
      job,
      current,
      { kind: 'unknown', message: 'Retries exhausted', retryable: false },
      attempt,
    );
  }

  private failAll(job: TabJob, current: Segment[], pe: ProviderError, attempt: number): void {
    job.lastError ??= pe.message;
    const errs: SegmentError[] = [];
    for (const seg of current) {
      job.fail(seg.id, pe, attempt);
      errs.push({ id: seg.id, error: pe, attempts: attempt });
    }
    this.callbacks.onError(job.tabId, errs);
    this.callbacks.onStateChange(job.tabId, job);
  }

  private handleResult(
    job: TabJob,
    requested: Segment[],
    result: TranslationResult,
  ): { retryableContent: boolean; failed: Segment[] } {
    const requestedIds = requested.map((s) => s.id);
    const batchCheck = checkBatchIntegrity(result.results, requestedIds);
    if (!batchCheck.ok) {
      job.release(requestedIds);
      return { retryableContent: true, failed: [] };
    }

    const byId = new Map(result.results.map((r) => [r.id, r]));
    const okResults: SegmentResult[] = [];
    const cacheEntries: Array<{ fields: CacheKeyFields; translation: string }> = [];
    const failed: Segment[] = [];

    for (const seg of requested) {
      const r = byId.get(seg.id);
      if (!r) {
        failed.push(seg);
        continue;
      }
      const ic = checkResultIntegrity(r, seg);
      if (!ic.ok) {
        failed.push(seg);
        continue;
      }
      okResults.push(r);
      cacheEntries.push({
        fields: this.cacheKeyFieldsFor(seg, job),
        translation: r.text,
      });
      job.complete(seg.id);
    }

    if (okResults.length > 0) {
      this.callbacks.onResult(job.tabId, okResults);
    }
    if (cacheEntries.length > 0) {
      void cacheSetMany(cacheEntries, DEFAULT_CACHE_LIMIT_MB);
    }
    return { retryableContent: false, failed };
  }

  private buildBatch(segments: Segment[], job: TabJob): TranslationBatch {
    return {
      requestId: localId('req'),
      sourceLang: job.sourceLang,
      targetLang: job.targetLang,
      provider: this.provider.id,
      segments: segments.map((s) => ({ id: s.id, text: s.text, context: s.context })),
      contextHint: segments[0]?.context,
    };
  }

  private cacheKeyFieldsFor(seg: Segment, job: TabJob): CacheKeyFields {
    return {
      source: seg.text,
      sourceLang: job.sourceLang,
      targetLang: job.targetLang,
      provider: job.provider,
    };
  }

  private cacheKeyFor(seg: Segment, job: TabJob): string {
    return cacheKey(this.cacheKeyFieldsFor(seg, job));
  }

  private async backoff(attempt: number, signal: AbortSignal): Promise<void> {
    const ms = backoffDelay(
      attempt,
      SCHEDULER.baseBackoffMs,
      SCHEDULER.maxBackoffMs,
      SCHEDULER.jitterMs,
    );
    await sleep(ms, signal).catch(() => {});
  }

  private finalize(job: TabJob): void {
    if (job.state === 'translating') {
      if (!job.hasPending()) {
        const progress = job.progress();
        if (progress.done === 0 && progress.failed > 0) {
          job.transition('error');
        } else {
          // Partial success still counts as translated (keep completed text)
          job.transition(progress.done > 0 ? 'translated' : 'error');
        }
      }
    }
    this.callbacks.onStateChange(job.tabId, job);
  }
}
