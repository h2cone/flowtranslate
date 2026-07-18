import { describe, expect, it } from 'vitest';
import { OfflineProvider } from '@/providers/offline';
import { checkResultIntegrity } from '@/security/validation';
import { placeholderToken } from '@/shared/util';
import type { Segment } from '@/shared/types';

describe('OfflineProvider', () => {
  it('returns pseudo-translations that preserve placeholders', async () => {
    const token = placeholderToken('P0');
    const provider = new OfflineProvider();
    const segment: Segment = {
      id: 's1',
      blockId: 'b1',
      text: `Install from ${token} now please`,
      raw: 'Install from docs now please',
      priority: 0,
      placeholders: [{ id: 'P0', token, original: 'docs', kind: 'link' }],
    };
    const result = await provider.translate(
      {
        requestId: 'req-1',
        sourceLang: 'en',
        targetLang: 'zh-CN',
        provider: 'offline',
        segments: [{ id: segment.id, text: segment.text }],
      },
      new AbortController().signal,
    );
    expect(result.results).toHaveLength(1);
    const text = result.results[0]!.text;
    expect(text).toContain('[tr]');
    expect(text).toContain(token);
    expect(checkResultIntegrity(result.results[0]!, segment).ok).toBe(true);
  });
});
