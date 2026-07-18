// Message and content security validation.
// - Messages from content scripts must pass structural validation.
// - Provider return text is sanitized before writeback (writeback is textContent-only; still defensive).

import { isRuntimeMessage, type RuntimeMessage } from '@/shared/messages';
import type { Segment, SegmentResult } from '@/shared/types';

/** Validate message structure. */
export function validateMessage(v: unknown): RuntimeMessage | null {
  if (!isRuntimeMessage(v)) return null;
  return v;
}

/**
 * Sanitize provider translation text: keep strings only; strip null bytes and C0/C1 controls;
 * keep \t \n \r. Implemented via char codes so source does not contain literal control characters.
 */
export function sanitizeTranslatedText(text: unknown): string {
  if (typeof text !== 'string') return '';
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    const isControl =
      (c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) || c === 0x7f || (c >= 0x80 && c <= 0x9f);
    if (isControl) continue;
    out += text[i];
  }
  return out.trim();
}

/** Validate segment structure. */
export function isValidSegment(s: unknown): s is Segment {
  if (!s || typeof s !== 'object') return false;
  const o = s as Record<string, unknown>;
  return (
    typeof o.id === 'string' &&
    typeof o.blockId === 'string' &&
    typeof o.text === 'string' &&
    typeof o.raw === 'string' &&
    Array.isArray(o.placeholders)
  );
}

/**
 * Integrity check for a single translation result:
 * - Non-empty translation
 * - All placeholder tokens retained (no lost protected spans)
 * - Length ratio in a reasonable band (catch truncation or concatenation)
 */
export interface IntegrityCheck {
  ok: boolean;
  reason?: string;
}

export function checkResultIntegrity(
  result: SegmentResult,
  requested: Segment,
): IntegrityCheck {
  if (!result.text || result.text.trim().length === 0) {
    return { ok: false, reason: 'empty-translation' };
  }
  // Placeholder integrity
  for (const p of requested.placeholders) {
    if (!result.text.includes(p.token)) {
      return { ok: false, reason: `missing-placeholder:${p.id}` };
    }
  }
  // Length ratio: translation should not be too short (<10%) or explode (>8x; Chinese is usually shorter)
  const srcLen = requested.text.length;
  const dstLen = result.text.length;
  if (dstLen < srcLen * 0.1 && srcLen > 20) {
    return { ok: false, reason: 'too-short' };
  }
  if (dstLen > srcLen * 8 + 50) {
    return { ok: false, reason: 'too-long' };
  }
  return { ok: true };
}

/** Whole-batch integrity: id set and count match. */
export function checkBatchIntegrity(
  results: SegmentResult[],
  requestedIds: string[],
): IntegrityCheck {
  const reqSet = new Set(requestedIds);
  if (results.length !== requestedIds.length) {
    return { ok: false, reason: 'count-mismatch' };
  }
  for (const r of results) {
    if (!reqSet.has(r.id)) {
      return { ok: false, reason: `unknown-id:${r.id}` };
    }
  }
  return { ok: true };
}
