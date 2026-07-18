// Stable DOM mapping: stable ids from DOM path; WeakMap holds originals and refs.
// Consistent across scans so new content can enqueue incrementally without redoing existing segments.

import { hashString } from '@/shared/util';

/**
 * Stable path signature for an element: tag + same-type sibling index, from body.
 * Omits id/class (may change in SPAs); signature is stable when structure is stable.
 */
export function elementPath(el: Element): string {
  const parts: string[] = [];
  let cur: Element | null = el;
  let depth = 0;
  while (cur && cur.nodeType === 1 && depth < 24) {
    const tag = cur.tagName.toLowerCase();
    const parent: Element | null = cur.parentElement;
    let index = 0;
    if (parent) {
      for (let i = 0; i < parent.children.length; i++) {
        const child = parent.children.item(i);
        if (!child) continue;
        if (child === cur) break;
        if (child.tagName === cur.tagName) index++;
      }
    }
    parts.unshift(`${tag}${index > 0 ? `#${index}` : ''}`);
    cur = parent;
    depth++;
    if (cur && (cur.tagName === 'BODY' || cur.tagName === 'HTML')) break;
  }
  return parts.join('>');
}

/** Stable block id: DOM path plus source text, so an in-place SPA text update becomes new work. */
export function blockId(element: HTMLElement, sourceText = ''): string {
  const path = elementPath(element);
  return `b_${hashString(path).slice(0, 10)}_${hashString(sourceText.trim()).slice(0, 8)}`;
}

/** WeakMap of element original state and block info; avoids memory leaks. */
export class DomMap<T> {
  private map = new WeakMap<Element, T>();
  get(el: Element): T | undefined {
    return this.map.get(el);
  }
  set(el: Element, value: T): void {
    this.map.set(el, value);
  }
  has(el: Element): boolean {
    return this.map.has(el);
  }
  delete(el: Element): void {
    this.map.delete(el);
  }
}
