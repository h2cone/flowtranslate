import { describe, expect, it } from 'vitest';
import { splitByUtf8Bytes, utf8ByteLength } from '@/shared/util';
import { placeholderToken } from '@/shared/util';

describe('utf8ByteLength', () => {
  it('counts ASCII as 1 byte each', () => {
    expect(utf8ByteLength('hello')).toBe(5);
  });

  it('counts CJK as 3 bytes each', () => {
    expect(utf8ByteLength('你好')).toBe(6);
  });
});

describe('splitByUtf8Bytes', () => {
  it('returns single chunk when under limit', () => {
    expect(splitByUtf8Bytes('short text', 100)).toEqual(['short text']);
  });

  it('splits long ASCII without cutting mid-word when possible', () => {
    const text = 'Hello world. Another sentence here. Final bit.';
    const chunks = splitByUtf8Bytes(text, 20);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join('')).toBe(text);
    for (const c of chunks) {
      expect(utf8ByteLength(c)).toBeLessThanOrEqual(20);
    }
  });

  it('does not split inside a placeholder token', () => {
    const token = placeholderToken('P0');
    const text = `Start ${token} end of the segment with more words`;
    const chunks = splitByUtf8Bytes(text, 18);
    const joined = chunks.join('');
    expect(joined).toBe(text);
    // Every chunk that contains part of the token must contain the whole token
    for (const c of chunks) {
      const open = c.indexOf('⟦');
      if (open >= 0) {
        expect(c).toContain(token);
      }
    }
  });
});
