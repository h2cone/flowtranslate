// Segmenter: turn semantic blocks into locatable, translatable segments.
// - Segment on natural block boundaries; do not hard-cut mid-sentence: one block = one segment (v1).
// - A heading and its adjacent body share context but return as separate locatable segments.
// - Placeholders serialize with the segment to the background; DOM refs stay in the content script.
// - Placeholders are restored before writeback.

import { MAX_SEGMENT_CHARS } from '@/shared/constants';
import type { Placeholder, Segment } from '@/shared/types';
import type { Block, PlaceholderSlot } from '@/extraction/types';

/** Segment id from block id. v1: one segment per block. */
export function segmentIdFor(blockId: string): string {
  return `${blockId}#s0`;
}

/** Convert one block into one segment. */
export function segmentBlock(block: Block): Segment | null {
  if (block.tokenText.trim().length === 0) return null;
  const placeholders: Placeholder[] = block.slots
    .filter((s): s is PlaceholderSlot => s.kind === 'placeholder')
    .map((s) => s.placeholder);
  return {
    id: segmentIdFor(block.blockId),
    blockId: block.blockId,
    text: block.tokenText,
    raw: block.rawText,
    context: block.context,
    priority: block.priority,
    placeholders,
  };
}

/** Convert blocks to segments; skip oversized blocks (avoid single segment past a reasonable cap). */
export function blocksToSegments(blocks: Block[]): Segment[] {
  const out: Segment[] = [];
  for (const b of blocks) {
    if (b.tokenText.length > MAX_SEGMENT_CHARS * 4) {
      // Oversized blocks skipped in v1 (rare; later may split by sentence)
      continue;
    }
    const seg = segmentBlock(b);
    if (seg) out.push(seg);
  }
  return out;
}

/** Restore placeholder tokens in translated text to original (bilingual display / cache compare). */
export function restorePlaceholders(text: string, placeholders: Placeholder[]): string {
  let out = text;
  for (const p of placeholders) {
    // Global replace of this token (token has special brackets; use split/join)
    out = out.split(p.token).join(p.original);
  }
  return out;
}

/** Collect all placeholder ids in a segment for integrity checks. */
export function placeholderIds(segment: Segment): string[] {
  return segment.placeholders.map((p) => p.id);
}
