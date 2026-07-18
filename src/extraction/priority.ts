// Viewport priority: viewport (+ one screen margin) = 0, rest of page = 1.

import type { SegmentPriority } from '@/shared/types';
import type { Block } from './types';
import { VIEWPORT_MARGIN_SCREENS } from '@/shared/constants';

/** Fast initial priority from bounding rect. */
export function assignInitialPriority(blocks: Block[], viewportHeight: number): void {
  const vh = viewportHeight || (typeof window !== 'undefined' ? window.innerHeight : 800);
  const nearTop = -vh * VIEWPORT_MARGIN_SCREENS;
  const nearBottom = vh * (1 + VIEWPORT_MARGIN_SCREENS);
  for (const b of blocks) {
    const rect = b.element.getBoundingClientRect();
    if (rect.bottom >= nearTop && rect.top <= nearBottom) {
      b.priority = 0;
    } else {
      b.priority = 1;
    }
  }
}

export interface PriorityObserver {
  onNear?: (block: Block) => void;
  disconnect(): void;
}

/** Observe blocks entering viewport; update priority and invoke callback. */
export function observePriority(
  blocks: Block[],
  onNear: (block: Block) => void,
): PriorityObserver {
  if (typeof IntersectionObserver === 'undefined') {
    return { onNear, disconnect: () => {} };
  }
  const margin = `${VIEWPORT_MARGIN_SCREENS * 100}%`;
  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const el = entry.target as HTMLElement;
        const block = blocks.find((b) => b.element === el);
        if (!block) continue;
        if (entry.isIntersecting) {
          if (block.priority !== 0) {
            block.priority = 0;
            onNear(block);
          }
        }
      }
    },
    { rootMargin: margin, threshold: 0 },
  );
  for (const b of blocks) io.observe(b.element);
  return { onNear, disconnect: () => io.disconnect() };
}

export function sortByPriority(blocks: Block[]): Block[] {
  return [...blocks].sort((a, b) => a.priority - b.priority);
}

export function priorityValue(p: SegmentPriority): number {
  return p;
}

/** Split blocks into viewport-first (priority 0) and remaining. */
export function splitViewportBlocks(blocks: Block[]): {
  viewport: Block[];
  remaining: Block[];
} {
  const viewport: Block[] = [];
  const remaining: Block[] = [];
  for (const b of blocks) {
    if (b.priority === 0) viewport.push(b);
    else remaining.push(b);
  }
  return { viewport, remaining };
}
