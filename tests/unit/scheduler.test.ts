import { afterEach, describe, expect, it, vi } from 'vitest';
import { Scheduler } from '@/jobs/scheduler';
import { TabJob } from '@/jobs/state-machine';
import type { TranslationProvider } from '@/providers/types';
import { toThrownProviderError } from '@/providers/types';
import type { ProviderCapabilities, Segment } from '@/shared/types';

vi.mock('@/cache/cache', () => ({
  cacheGet: vi.fn(async () => null),
  cacheKey: vi.fn(() => 'cache-key'),
  cacheSetMany: vi.fn(async () => undefined),
}));

const CAPS: ProviderCapabilities = {
  id: 'slow-provider',
  label: 'Slow provider',
  supportsContext: false,
  supportsGlossary: false,
  supportsCustomInstructions: false,
  supportsFormatPreservation: false,
  needsApiKey: false,
  isLocal: true,
  maxBatchChars: 1_000,
  maxSegmentsPerBatch: 10,
  maxConcurrency: 1,
  requestTimeoutMs: 10,
};

function segment(): Segment {
  return {
    id: 'segment-1',
    blockId: 'block-1',
    text: 'Hello',
    raw: 'Hello',
    priority: 0,
    placeholders: [],
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('Scheduler request timeout', () => {
  it('retries a timeout once and reports it as timeout rather than user cancellation', async () => {
    vi.useFakeTimers();
    const translate = vi.fn(
      async (_batch: unknown, signal: AbortSignal): Promise<never> =>
        await new Promise((_, reject) => {
          signal.addEventListener(
            'abort',
            () =>
              reject(
                toThrownProviderError({
                  kind: 'network',
                  message: 'Request cancelled',
                  retryable: false,
                }),
              ),
            { once: true },
          );
        }),
    );
    const provider: TranslationProvider = {
      id: CAPS.id,
      capabilities: () => CAPS,
      translate,
      classifyError: () => ({
        kind: 'network',
        message: 'Request cancelled',
        retryable: false,
      }),
    };
    const job = new TabJob({
      tabId: 1,
      url: 'https://example.com',
      provider: provider.id,
      sourceLang: 'en',
      targetLang: 'zh-CN',
    });
    job.enqueue([segment()]);

    const lastErrorsSeenByCallback: Array<string | undefined> = [];
    const scheduler = new Scheduler(provider, {
      onResult: vi.fn(),
      onError: () => lastErrorsSeenByCallback.push(job.lastError),
      onProgress: vi.fn(),
      onStateChange: vi.fn(),
    });

    const running = scheduler.run(job, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(5_000);
    await running;

    expect(translate).toHaveBeenCalledTimes(2);
    expect(job.state).toBe('error');
    expect(job.lastError).toBe('翻译请求超时，请重试');
    expect(lastErrorsSeenByCallback).toEqual(['翻译请求超时，请重试']);
  });
});
