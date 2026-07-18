import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { TabJob } from '@/jobs/state-machine';
import type { Segment } from '@/shared/types';

vi.mock('@/jobs/ledger', () => ({
  ledgerSave: vi.fn(async () => undefined),
  ledgerDelete: vi.fn(async () => undefined),
}));

function makeSeg(id: string, priority: 0 | 1 = 1, text = `text-${id}`): Segment {
  return {
    id,
    blockId: `b-${id}`,
    text,
    raw: text,
    priority,
    placeholders: [],
  };
}

function job() {
  return new TabJob({
    tabId: 1,
    url: 'https://example.com',
    provider: 'offline',
    sourceLang: 'en',
    targetLang: 'zh-CN',
  });
}

describe('TabJob state machine', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('enforces valid transitions', () => {
    const j = job();
    expect(j.transition('translated')).toBe(false);
    expect(j.transition('translating')).toBe(true);
    expect(j.transition('translated')).toBe(true);
    expect(j.transition('idle')).toBe(true);
    expect(j.transition('translating')).toBe(true);
    expect(j.transition('error')).toBe(true);
  });

  it('enqueues uniquely and takes batches by priority', () => {
    const j = job();
    j.transition('translating');
    // 0 = viewport, 1 = remaining
    expect(j.enqueue([makeSeg('a', 1), makeSeg('b', 0), makeSeg('c', 1)])).toBe(3);
    expect(j.enqueue([makeSeg('a', 0)])).toBe(0); // duplicate
    const batch = j.takeBatch(2, 10_000);
    // Viewport first; remaining keep enqueue order
    expect(batch[0]!.id).toBe('b');
    expect(batch.map((s) => s.id).sort()).toEqual(['a', 'b']);
    expect(j.progress().pending).toBe(3);
    j.complete(batch[0]!.id);
    j.complete(batch[1]!.id);
    expect(j.progress().done).toBe(2);
    const rest = j.takeBatch(5, 10_000);
    expect(rest.map((s) => s.id)).toEqual(['c']);
  });

  it('tracks failures and retry', () => {
    const j = job();
    j.transition('translating');
    j.enqueue([makeSeg('x'), makeSeg('y')]);
    const [x] = j.takeBatch(1, 10_000);
    j.fail(x!.id, { kind: 'network', message: 'timeout', retryable: true }, 1);
    expect(j.failedCount()).toBe(1);
    expect(j.retryFailed()).toBe(1);
    expect(j.progress().failed).toBe(0);
    expect(j.hasPending()).toBe(true);
  });

  it('returns to translating when a later extraction slice adds work', () => {
    const j = job();
    j.transition('translating');
    j.enqueue([makeSeg('first')]);
    const [first] = j.takeBatch(1, 10_000);
    j.complete(first!.id);
    expect(j.transition('translated')).toBe(true);

    expect(j.enqueue([makeSeg('later')])).toBe(1);
    expect(j.state).toBe('translating');
    expect(j.hasPending()).toBe(true);
  });
});
