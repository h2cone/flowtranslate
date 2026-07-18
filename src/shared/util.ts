// Shared utilities: hash, id, debounce, backoff, text normalization.
// Shared by content scripts and background; no framework, no deps.

import { PLACEHOLDER_OPEN, PLACEHOLDER_CLOSE } from './constants';

/** Synchronous string hash (FNV-1a 32-bit). Used for cache keys and stable ids. */
export function hashString(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

let idCounter = 0;
/** Process-local unique id (not durable across SW recycle; used for batch request id local part). */
export function localId(prefix = 'id'): string {
  idCounter = (idCounter + 1) % 0xffffffff;
  return `${prefix}_${Date.now().toString(36)}_${idCounter.toString(36)}`;
}

/** Stable segment id from block path and index; consistent across scans. */
export function segmentId(blockId: string, index: number): string {
  return `${blockId}#s${index}`;
}

/** Normalize text for cache keys: collapse whitespace, trim; placeholders not folded internally. */
export function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Build a placeholder token. */
export function placeholderToken(id: string): string {
  return `${PLACEHOLDER_OPEN}${id}${PLACEHOLDER_CLOSE}`;
}

/** Extract placeholder token ids and positions from text. */
export function findPlaceholderTokens(text: string): string[] {
  const re = new RegExp(
    `${escapeRegex(PLACEHOLDER_OPEN)}([A-Za-z0-9_]+)${escapeRegex(PLACEHOLDER_CLOSE)}`,
    'g',
  );
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const id = m[1];
    if (id !== undefined) out.push(id);
  }
  return out;
}

export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Debounce: call fn after ms; further calls reset the timer. */
export function debounce<A extends unknown[]>(
  fn: (...args: A) => void,
  ms: number,
): { (...args: A): void; cancel(): void; flush(): void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastArgs: A | null = null;
  const wrapped = (...args: A) => {
    lastArgs = args;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (lastArgs) fn(...lastArgs);
      lastArgs = null;
    }, ms);
  };
  wrapped.cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    lastArgs = null;
  };
  wrapped.flush = () => {
    if (timer && lastArgs) {
      clearTimeout(timer);
      timer = null;
      fn(...lastArgs);
      lastArgs = null;
    }
  };
  return wrapped;
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(new DOMException('Aborted', 'AbortError'));
      },
      { once: true },
    );
  });
}

/** Exponential backoff with jitter; attempt starts at 0. */
export function backoffDelay(attempt: number, baseMs: number, maxMs: number, jitterMs: number): number {
  const exp = Math.min(maxMs, baseMs * 2 ** attempt);
  // Pseudo-random from attempt + time; avoid Math.random (unavailable in some contexts).
  const pseudo = (Date.now() % 997) / 997;
  const jitter = Math.floor(pseudo * jitterMs);
  return Math.min(maxMs, exp + jitter);
}

/** Yield the main thread during long work to avoid blocking the page. */
export function yieldToMain(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(() => resolve(), { timeout: 50 });
    } else {
      setTimeout(resolve, 0);
    }
  });
}

/** Rough check: text is mostly English (Latin letter ratio). */
export function isMostlyEnglish(text: string): boolean {
  const letters = text.replace(/[^A-Za-z]/g, '');
  if (letters.length < 3) return false;
  const latin = letters.replace(/[^A-Za-z]/g, '').length;
  return latin / letters.length > 0.6;
}

/** Whether text contains CJK characters. */
export function containsCjk(text: string): boolean {
  return /[㐀-鿿豈-﫿]/.test(text);
}

/** Safe JSON parse. */
export function safeParse<T>(text: string | null | undefined): T | null {
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

const textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

/** UTF-8 byte length of a string. */
export function utf8ByteLength(text: string): number {
  if (textEncoder) return textEncoder.encode(text).length;
  // Fallback for environments without TextEncoder
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      // surrogate pair
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

/**
 * Split text into chunks of at most maxBytes UTF-8, preferring sentence/clause
 * boundaries. Never splits inside a placeholder token (⟦…⟧) or mid-code-point.
 */
export function splitByUtf8Bytes(text: string, maxBytes: number): string[] {
  if (maxBytes <= 0) return [text];
  if (utf8ByteLength(text) <= maxBytes) return [text];

  const chunks: string[] = [];
  let rest = text;

  while (rest.length > 0) {
    if (utf8ByteLength(rest) <= maxBytes) {
      chunks.push(rest);
      break;
    }
    // Find the longest prefix that fits within maxBytes without cutting tokens.
    let lo = 1;
    let hi = rest.length;
    let best = 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const candidate = rest.slice(0, mid);
      if (utf8ByteLength(candidate) <= maxBytes && !cutsPlaceholderOrSurrogate(rest, mid)) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    // Prefer a break at punctuation/whitespace near the end of the prefix.
    let cut = best;
    const window = rest.slice(0, best);
    const breakRe = /[.!?;,。！？；，\s]/g;
    let m: RegExpExecArray | null;
    let lastBreak = -1;
    while ((m = breakRe.exec(window)) !== null) {
      const idx = m.index + 1;
      if (idx > 0 && idx <= best && !cutsPlaceholderOrSurrogate(rest, idx)) {
        lastBreak = idx;
      }
    }
    // Only use soft break if it keeps a reasonable portion of the budget.
    if (lastBreak > best * 0.4) cut = lastBreak;
    if (cut <= 0) cut = Math.max(1, best);
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  return chunks.filter((c) => c.length > 0);
}

function cutsPlaceholderOrSurrogate(text: string, index: number): boolean {
  if (index <= 0 || index >= text.length) return false;
  // Surrogate pair: high then low
  const prev = text.charCodeAt(index - 1);
  if (prev >= 0xd800 && prev <= 0xdbff) return true;
  // Inside a placeholder token ⟦…⟧
  const open = text.lastIndexOf(PLACEHOLDER_OPEN, index - 1);
  if (open >= 0) {
    const close = text.indexOf(PLACEHOLDER_CLOSE, open);
    if (close >= index) return true;
  }
  return false;
}

/** Shallow-merge objects, skipping undefined. */
export function mergeDefined<T extends Record<string, unknown>>(base: T, patch: Partial<T>): T {
  const out = { ...base };
  for (const k of Object.keys(patch) as Array<keyof T>) {
    if (patch[k] !== undefined) out[k] = patch[k] as T[keyof T];
  }
  return out;
}
