import { describe, expect, it } from 'vitest';
import {
  checkBatchIntegrity,
  checkResultIntegrity,
  sanitizeTranslatedText,
} from '@/security/validation';
import type { Segment, SegmentResult } from '@/shared/types';
import { placeholderToken } from '@/shared/util';

function seg(partial: Partial<Segment> & Pick<Segment, 'id' | 'text'>): Segment {
  return {
    blockId: partial.blockId ?? 'b1',
    raw: partial.raw ?? partial.text,
    priority: partial.priority ?? 0,
    placeholders: partial.placeholders ?? [],
    ...partial,
  };
}

describe('sanitizeTranslatedText', () => {
  it('strips control characters and non-strings', () => {
    expect(sanitizeTranslatedText(null)).toBe('');
    expect(sanitizeTranslatedText('ok\u0000bad\u0007')).toBe('okbad');
    expect(sanitizeTranslatedText('line\nok\ttab')).toBe('line\nok\ttab');
  });
});

describe('checkResultIntegrity', () => {
  it('accepts a sane translation that keeps placeholders', () => {
    const token = placeholderToken('P1');
    const requested = seg({
      id: 's1',
      text: `Hello ${token} world and more English text here`,
      placeholders: [{ id: 'P1', token, original: 'API', kind: 'code' }],
    });
    const result: SegmentResult = { id: 's1', text: `你好 ${token} 世界，更多译文在这里` };
    expect(checkResultIntegrity(result, requested).ok).toBe(true);
  });

  it('rejects missing placeholders and empty text', () => {
    const token = placeholderToken('P1');
    const requested = seg({
      id: 's1',
      text: `Hello ${token}`,
      placeholders: [{ id: 'P1', token, original: 'API', kind: 'code' }],
    });
    expect(checkResultIntegrity({ id: 's1', text: '你好' }, requested).ok).toBe(false);
    expect(checkResultIntegrity({ id: 's1', text: '   ' }, requested).ok).toBe(false);
  });
});

describe('checkBatchIntegrity', () => {
  it('requires matching id sets', () => {
    const requestedIds = ['a', 'b'];
    const good: SegmentResult[] = [
      { id: 'a', text: '你好各位' },
      { id: 'b', text: '世界再次' },
    ];
    expect(checkBatchIntegrity(good, requestedIds).ok).toBe(true);
    expect(checkBatchIntegrity([{ id: 'a', text: '你好' }], requestedIds).ok).toBe(false);
    expect(
      checkBatchIntegrity(
        [
          { id: 'a', text: '你好' },
          { id: 'c', text: '多余' },
        ],
        requestedIds,
      ).ok,
    ).toBe(false);
  });
});
