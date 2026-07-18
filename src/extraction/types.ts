// Internal data structures for the extraction phase.
// These hold DOM references and live only in content-script memory; they are
// never serialized to the background. Segment sent to background is their
// pure-data projection (see segmentation).

import type { Placeholder, SegmentPriority } from '@/shared/types';

/** Text slot: a stretch of original text that updates a single text node on writeback. */
export interface TextSlot {
  kind: 'text';
  /** Original text */
  text: string;
  /** DOM text node updated on writeback */
  node: Text;
}

/** Placeholder slot: protected inline content or a zero-text DOM boundary marker. */
export interface PlaceholderSlot {
  kind: 'placeholder';
  placeholder: Placeholder;
  /** Protected element(s); empty for an internal text-node boundary marker. */
  elements: HTMLElement[];
  /** Original text nodes covered by the placeholder; empty for a boundary marker. */
  nodes: Text[];
}

export type Slot = TextSlot | PlaceholderSlot;

export type BlockKind =
  | 'heading'
  | 'paragraph'
  | 'list-item'
  | 'cell'
  | 'caption'
  | 'blockquote'
  | 'other';

/** Semantic block: heading, paragraph, list item, table cell, caption, etc. */
export interface Block {
  /** Stable id (from DOM path); consistent across scans */
  id: string;
  /** Semantic block id: heading and adjacent body share context */
  blockId: string;
  element: HTMLElement;
  kind: BlockKind;
  /** Shared context (e.g. heading text) */
  context?: string;
  priority: SegmentPriority;
  /** Document-order slot sequence */
  slots: Slot[];
  /** Full original block text (placeholders restored to original) */
  rawText: string;
  /** Text with placeholder tokens, segmented then sent for translation */
  tokenText: string;
}
