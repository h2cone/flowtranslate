// Extractor: two-phase scan — viewport fast path then idle remaining slices.
// MutationObserver should only pass new roots (not full body rescan).

import {
  MIN_SEGMENT_CHARS,
  YIELD_NODE_INTERVAL,
  MAX_CONTEXT_CHARS,
  EXTRACT_BUDGET_MS,
} from '@/shared/constants';
import { yieldToMain } from '@/shared/util';
import { isBlockContainer, isExcluded } from './exclusion';
import { buildBlock } from './blocks';
import { blockId } from './dom-map';
import { assignInitialPriority } from './priority';
import type { Block } from './types';

export interface ExtractOptions {
  root?: HTMLElement | Document | Element;
  /** Yield the main thread after scanning this many nodes */
  yieldInterval?: number;
  /** Soft time budget in ms (best-effort). */
  budgetMs?: number;
  /** Only return blocks with priority 0 (viewport + margin). */
  viewportOnly?: boolean;
}

export interface ExtractResult {
  blocks: Block[];
  /** Element nodes scanned (for performance observability) */
  scanned: number;
  /** True when budget exhausted before full walk. */
  incomplete?: boolean;
}

/** Stateful DOM walk used by the content script to resume long-page extraction between idle slices. */
export interface BlockScanSession {
  readonly done: boolean;
  scan(budgetMs?: number): ExtractResult;
}

/**
 * Scan the root subtree and return translatable semantic blocks (document order).
 * Does not enter excluded subtrees; nested block containers form their own blocks
 * without double-counting text.
 */
export function extractBlocks(options: ExtractOptions = {}): ExtractResult {
  return createBlockScanSession(options).scan(options.budgetMs);
}

/**
 * Create a resumable semantic-block scan. Unlike repeated budgeted extractBlocks() calls, a
 * session keeps its TreeWalker cursor, heading context and placeholder counter, so every later
 * slice continues where the previous one stopped instead of rescanning the top of the page.
 */
export function createBlockScanSession(options: ExtractOptions = {}): BlockScanSession {
  const requestedRoot = options.root ?? document.body;
  const root = (requestedRoot instanceof Document ? requestedRoot.body : requestedRoot) as Element;
  if (!root || isExcluded(root)) return emptyScanSession();
  const yieldInterval = options.yieldInterval ?? YIELD_NODE_INTERVAL;
  const counter = { n: 0 };
  let currentHeadingText: string | undefined;

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, {
    acceptNode(node) {
      const el = node as Element;
      if (isExcluded(el)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  // Process the supplied root as a fallback block even when it is not a semantic container. This
  // covers visible text under custom elements and pages made only from inline elements. Descendant
  // semantic containers are still emitted separately and buildBlock avoids double-counting them.
  let node: Node | null = root;
  let sinceYield = 0;

  return {
    get done() {
      return node === null;
    },
    scan(budgetMs?: number): ExtractResult {
      const started = budgetMs != null ? performance.now() : 0;
      const blocks: Block[] = [];
      let scanned = 0;

      while (node) {
        // Always make progress by processing at least one node, even with a zero-length slice.
        if (scanned > 0 && budgetMs != null && performance.now() - started >= budgetMs) break;

        scanned++;
        sinceYield++;
        const el = node as Element;
        if ((el === root || isBlockContainer(el)) && !isExcluded(el)) {
          const built = buildBlock(el as HTMLElement, counter);
          if (built) {
            const id = blockId(el as HTMLElement, built.rawText);
            const block: Block = {
              id,
              blockId: id,
              priority: 1,
              context: currentHeadingText
                ? truncate(currentHeadingText, MAX_CONTEXT_CHARS)
                : undefined,
              ...built,
            };
            if (built.kind === 'heading') {
              currentHeadingText = built.rawText;
              block.context = truncate(built.rawText, MAX_CONTEXT_CHARS);
            }
            blocks.push(block);
          }
        }

        if (sinceYield >= yieldInterval) {
          sinceYield = 0;
          void yieldToMain();
        }
        node = walker.nextNode();
      }

      assignInitialPriority(blocks, typeof window !== 'undefined' ? window.innerHeight : 800);

      const out = options.viewportOnly ? blocks.filter((b) => b.priority === 0) : blocks;
      return { blocks: out, scanned, incomplete: node !== null };
    },
  };
}

/**
 * Phase 1: collect viewport (+ one screen) candidates with a tight budget.
 * Target: first batch enqueue ≤ 32ms after click.
 */
export function extractViewportBlocks(options: ExtractOptions = {}): ExtractResult {
  return extractBlocks({
    ...options,
    budgetMs: options.budgetMs ?? EXTRACT_BUDGET_MS.hardCap,
    viewportOnly: false, // collect all within budget, then filter
  });
}

/**
 * Extract only new roots (MutationObserver incremental path).
 * Does not rescan document.body.
 */
export function extractFromRoots(roots: Element[]): ExtractResult {
  const blocks: Block[] = [];
  let scanned = 0;
  for (const root of roots) {
    if (!(root instanceof Element)) continue;
    if (isExcluded(root)) continue;
    // Mutation roots are already debounced and typically small. Finish each one so a large newly
    // inserted article/card cannot be permanently truncated by restarting a budgeted scan.
    const r = extractBlocks({ root });
    blocks.push(...r.blocks);
    scanned += r.scanned;
  }
  // Dedup by blockId
  const seen = new Set<string>();
  const unique = blocks.filter((b) => {
    if (seen.has(b.blockId)) return false;
    seen.add(b.blockId);
    return true;
  });
  assignInitialPriority(unique, typeof window !== 'undefined' ? window.innerHeight : 800);
  return { blocks: unique, scanned };
}

function emptyScanSession(): BlockScanSession {
  return {
    done: true,
    scan: () => ({ blocks: [], scanned: 0, incomplete: false }),
  };
}

/** Filter out overly short or non-English blocks (rough). */
export function filterTranslatable(blocks: Block[]): Block[] {
  return blocks.filter((b) => {
    const text = b.rawText.trim();
    if (text.length < MIN_SEGMENT_CHARS) return false;
    // Skip pure-CJK blocks (already Chinese)
    if (/[一-鿿]/.test(text) && !/[A-Za-z]{3,}/.test(text)) return false;
    return true;
  });
}

function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) + '…' : s;
}
