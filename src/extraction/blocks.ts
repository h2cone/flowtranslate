// Semantic block construction: collect document-order slots per block container.
// - Do not enter excluded subtrees or nested block containers (each forms its own block).
// - Protected inline elements become one placeholder slot; content not translated, no descent.
// - Ordinary inline elements (links, emphasis etc.) are descended; text nodes become text slots.
// - Internal boundary placeholders separate adjacent text nodes so translated text can be written
//   back without flattening links/emphasis or clearing later nodes.
// - Text nodes become text slots; pure whitespace that is too short is skipped.

import { placeholderToken } from '@/shared/util';
import { isExcluded, isBlockContainer, isProtectedInline, isHeading } from './exclusion';
import type { Placeholder, PlaceholderKind } from '@/shared/types';
import type { Block, BlockKind, Slot, TextSlot, PlaceholderSlot } from './types';

function placeholderKindFor(tag: string): PlaceholderKind {
  switch (tag) {
    case 'A':
      return 'link';
    case 'CODE':
    case 'SAMP':
      return 'code';
    case 'KBD':
      return 'code';
    case 'VAR':
      return 'variable';
    case 'ABBR':
      return 'identifier';
    case 'TIME':
    case 'DATA':
      return 'other';
    default:
      return 'other';
  }
}

/** Collect all text nodes under an element (do not enter nested blocks/excluded subtrees). */
function collectTextNodes(el: HTMLElement): Text[] {
  const out: Text[] = [];
  const walk = (parent: Node) => {
    let child = parent.firstChild;
    while (child) {
      if (child.nodeType === Node.ELEMENT_NODE) {
        const e = child as Element;
        if (isExcluded(e) || isBlockContainer(e)) {
          child = child.nextSibling;
          continue;
        }
        walk(e);
      } else if (child.nodeType === Node.TEXT_NODE) {
        if ((child.nodeValue ?? '').length > 0) out.push(child as Text);
      }
      child = child.nextSibling;
    }
  };
  walk(el);
  return out;
}

/** Build block slots and text. Returns null if the block has nothing translatable. */
export function buildBlock(
  element: HTMLElement,
  counter: { n: number },
): Omit<Block, 'id' | 'blockId' | 'priority' | 'context'> | null {
  const slots: Slot[] = [];
  let rawText = '';
  let tokenText = '';

  const pushBoundarySlot = () => {
    const id = `P${counter.n++}`;
    const token = placeholderToken(id);
    const placeholder: Placeholder = { id, token, original: '', kind: 'boundary' };
    slots.push({
      kind: 'placeholder',
      placeholder,
      elements: [],
      nodes: [],
    } satisfies PlaceholderSlot);
    tokenText += token;
  };

  const pushTextSlot = (node: Text, text: string) => {
    // A translator may change word order and length, so source-length ratios cannot reliably map a
    // translated block back to several DOM text nodes. A stable marker makes every gap explicit.
    if (slots.at(-1)?.kind === 'text') pushBoundarySlot();
    slots.push({ kind: 'text', text, node } satisfies TextSlot);
    rawText += text;
    tokenText += text;
  };

  const pushPlaceholderSlot = (el: HTMLElement) => {
    const nodes = collectTextNodes(el);
    const original = nodes.map((n) => n.nodeValue ?? '').join('');
    if (original.trim().length === 0) return; // empty placeholder; skip
    const id = `P${counter.n++}`;
    const token = placeholderToken(id);
    const kind = placeholderKindFor(el.tagName);
    const placeholder: Placeholder = { id, token, original, kind };
    slots.push({
      kind: 'placeholder',
      placeholder,
      elements: [el],
      nodes,
    } satisfies PlaceholderSlot);
    rawText += original;
    tokenText += token;
  };

  const walk = (parent: Node) => {
    let child = parent.firstChild;
    while (child) {
      if (child.nodeType === Node.ELEMENT_NODE) {
        const e = child as Element;
        if (isExcluded(e)) {
          child = child.nextSibling;
          continue;
        }
        if (isBlockContainer(e)) {
          // Nested block container: handled on its own; do not descend
          child = child.nextSibling;
          continue;
        }
        if (isProtectedInline(e)) {
          pushPlaceholderSlot(e as HTMLElement);
          child = child.nextSibling;
          continue;
        }
        // Ordinary inline: descend, preserve structure
        walk(e);
      } else if (child.nodeType === Node.TEXT_NODE) {
        const text = child.nodeValue ?? '';
        if (text.trim().length > 0) {
          pushTextSlot(child as Text, text);
        }
      }
      child = child.nextSibling;
    }
  };

  walk(element);

  // Need at least one text slot (translatable content)
  const hasTextSlot = slots.some((s) => s.kind === 'text' && s.text.trim().length > 0);
  if (!hasTextSlot) return null;

  const kind: BlockKind = blockKindFor(element);
  return { element, kind, slots, rawText, tokenText };
}

function blockKindFor(el: HTMLElement): BlockKind {
  const tag = el.tagName;
  if (isHeading(el)) return 'heading';
  if (tag === 'LI') return 'list-item';
  if (tag === 'TD' || tag === 'TH') return 'cell';
  if (tag === 'FIGCAPTION' || tag === 'CAPTION') return 'caption';
  if (tag === 'BLOCKQUOTE') return 'blockquote';
  if (tag === 'P') return 'paragraph';
  return 'other';
}
