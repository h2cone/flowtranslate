// Renderer: safe writeback of translations and full-page restore.
// Safety principles:
// - Writeback is textContent (node.data) only; never inject provider output as HTML.
// - Protected elements are never touched; boundary markers keep links and formatting intact.
// - Only in-place Chinese translation + restore original (no bilingual / Alt preview UI).

import { DOM } from '@/shared/constants';
import { restorePlaceholders } from '@/segmentation/segmenter';
import type { Block, Slot, TextSlot } from '@/extraction/types';

interface BlockState {
  /** Text node -> translation gap (placeholders restored in that node context) */
  translatedGaps: Map<Text, string>;
  /** Text node -> original gap */
  originalGaps: Map<Text, string>;
  /** Fully restored translation */
  restoredTranslation: string;
  status: 'pending' | 'translated' | 'failed';
}

/**
 * Split translation into text nodes by slot order.
 * Text-slot gap runs to the next placeholder token (or end); placeholder slots consume their token.
 */
function assignGaps(translated: string, slots: Slot[]): {
  textGaps: Map<TextSlot, string>;
  restoredFull: string;
} {
  const textGaps = new Map<TextSlot, string>();
  const tokens: string[] = [];
  for (const s of slots) if (s.kind === 'placeholder') tokens.push(s.placeholder.token);

  let pos = 0;
  for (const slot of slots) {
    if (slot.kind === 'text') {
      const next = earliestToken(translated, pos, tokens);
      const end = next >= 0 ? next : translated.length;
      textGaps.set(slot, translated.slice(pos, end));
      pos = end;
    } else {
      const tok = slot.placeholder.token;
      const idx = translated.indexOf(tok, pos);
      if (idx >= 0) pos = idx + tok.length;
    }
  }
  const placeholders = slots
    .filter((s): s is Extract<Slot, { kind: 'placeholder' }> => s.kind === 'placeholder')
    .map((s) => s.placeholder);
  return { textGaps, restoredFull: restorePlaceholders(translated, placeholders) };
}

function earliestToken(text: string, from: number, tokens: string[]): number {
  let best = -1;
  for (const t of tokens) {
    const i = text.indexOf(t, from);
    if (i >= 0 && (best < 0 || i < best)) best = i;
  }
  return best;
}

export class TranslationRenderer {
  private blocks = new Map<string, Block>();
  private states = new Map<string, BlockState>();
  private root: HTMLElement;

  constructor(root?: HTMLElement) {
    this.root = root ?? (document.documentElement as HTMLElement);
    this.root.setAttribute(DOM.rootAttr, '');
  }

  /** Register a block and initialize original mappings. */
  register(block: Block): void {
    this.blocks.set(block.id, block);
    const originalGaps = new Map<Text, string>();
    const translatedGaps = new Map<Text, string>();
    for (const s of block.slots) {
      if (s.kind === 'text') {
        originalGaps.set(s.node, s.text);
        translatedGaps.set(s.node, s.text);
      }
    }
    this.states.set(block.id, {
      translatedGaps,
      originalGaps,
      restoredTranslation: '',
      status: 'pending',
    });
    block.element.setAttribute(DOM.dataSegmentId, block.id);
    block.element.setAttribute(DOM.dataState, 'pending');
  }

  has(id: string): boolean {
    return this.blocks.has(id);
  }

  getBlock(id: string): Block | undefined {
    return this.blocks.get(id);
  }

  /** Write back translation (textContent only). */
  writeTranslation(id: string, translatedText: string): void {
    const block = this.blocks.get(id);
    const state = this.states.get(id);
    if (!block || !state) return;
    const { textGaps, restoredFull } = assignGaps(translatedText, block.slots);
    state.translatedGaps = new Map<Text, string>();
    for (const [slot, gap] of textGaps) {
      state.translatedGaps.set(slot.node, gap);
    }
    state.restoredTranslation = restoredFull;
    state.status = 'translated';
    block.element.setAttribute(DOM.dataState, 'translated');
    for (const [node, gap] of state.translatedGaps) {
      node.data = gap;
    }
  }

  markFailed(id: string): void {
    const block = this.blocks.get(id);
    const state = this.states.get(id);
    if (!block || !state) return;
    state.status = 'failed';
    block.element.setAttribute(DOM.dataState, 'failed');
  }

  /** Restore all blocks to original. */
  restoreAll(): void {
    for (const id of this.blocks.keys()) {
      const block = this.blocks.get(id);
      const state = this.states.get(id);
      if (!block || !state) continue;
      for (const [node, original] of state.originalGaps) {
        node.data = original;
      }
      block.element.removeAttribute(DOM.dataState);
    }
  }

  /** Clear all state and markers. */
  clear(): void {
    this.restoreAll();
    for (const block of this.blocks.values()) {
      block.element.removeAttribute(DOM.dataSegmentId);
    }
    this.blocks.clear();
    this.states.clear();
    this.root.removeAttribute(DOM.rootAttr);
  }
}
