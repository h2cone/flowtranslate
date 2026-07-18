import { describe, expect, it, vi } from 'vitest';
import {
  backoffDelay,
  debounce,
  findPlaceholderTokens,
  hashString,
  isMostlyEnglish,
  normalizeText,
  placeholderToken,
} from '@/shared/util';
import { PLACEHOLDER_CLOSE, PLACEHOLDER_OPEN } from '@/shared/constants';

describe('hashString', () => {
  it('is stable for the same input', () => {
    expect(hashString('hello')).toBe(hashString('hello'));
  });

  it('differs for different inputs', () => {
    expect(hashString('hello')).not.toBe(hashString('world'));
  });
});

describe('normalizeText', () => {
  it('collapses whitespace', () => {
    expect(normalizeText('  a \n  b\t c  ')).toBe('a b c');
  });
});

describe('placeholders', () => {
  it('builds and finds tokens', () => {
    const token = placeholderToken('P1');
    expect(token).toBe(`${PLACEHOLDER_OPEN}P1${PLACEHOLDER_CLOSE}`);
    const text = `Hello ${token} world ${placeholderToken('P2')}`;
    expect(findPlaceholderTokens(text)).toEqual(['P1', 'P2']);
  });
});

describe('isMostlyEnglish', () => {
  it('accepts English prose', () => {
    expect(isMostlyEnglish('This is an English sentence.')).toBe(true);
  });

  it('rejects short or non-latin text', () => {
    expect(isMostlyEnglish('你好世界')).toBe(false);
    expect(isMostlyEnglish('ab')).toBe(false);
  });
});

describe('debounce', () => {
  it('delays invocation and can flush', () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const d = debounce(fn, 100);
    d('a');
    d('b');
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith('b');
    d('c');
    d.flush();
    expect(fn).toHaveBeenCalledWith('c');
    vi.useRealTimers();
  });
});

describe('backoffDelay', () => {
  it('grows with attempt and stays within max', () => {
    const d0 = backoffDelay(0, 100, 1000, 0);
    const d3 = backoffDelay(3, 100, 1000, 0);
    expect(d0).toBeGreaterThanOrEqual(100);
    expect(d3).toBeGreaterThanOrEqual(d0);
    expect(backoffDelay(20, 100, 500, 0)).toBeLessThanOrEqual(500);
  });
});
