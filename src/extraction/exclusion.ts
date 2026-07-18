// Exclusion and protection rules.
// - SKIP_SUBTREE_TAGS: do not enter the whole subtree (script/style/pre, forms, media).
// - PROTECTED_INLINE_TAGS: code-like inline elements are placeholders; content not translated.
// - BLOCK_TAGS: semantic block containers; each yields one translatable block.
// See PLAN.md section 5 content-script responsibilities.

export const SKIP_SUBTREE_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'PRE',
  'NOSCRIPT',
  'TEMPLATE',
  'OBJECT',
  'EMBED',
  'SVG',
  'CANVAS',
  'IFRAME',
  'TEXTAREA',
  'INPUT',
  'MAP',
  'AREA',
  'MATH',
  'TITLE',
  'META',
  'LINK',
  'HEAD',
  'BASE',
]);

/**
 * Protected inline elements: content not translated; used as placeholders.
 * Code, keyboard input, variables and abbreviations usually contain identifiers that must stay exact.
 * Human-readable link and time text is deliberately not protected: on news, documentation and app
 * pages it often contains most of the useful content. Machine-readable URL/e-mail link labels are
 * detected separately and still protected.
 * Note: emphasis tags (strong/em/b/i/mark etc.) are NOT included—their text is still translated;
 * only element structure is preserved (via slot mapping on writeback) for quality + formatting.
 */
export const PROTECTED_INLINE_TAGS = new Set([
  'CODE',
  'KBD',
  'SAMP',
  'VAR',
  'ABBR',
]);

/** Semantic block container tags. */
export const BLOCK_TAGS = new Set([
  'P',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'LI',
  'TD',
  'TH',
  'BLOCKQUOTE',
  'FIGCAPTION',
  'DT',
  'DD',
  'CAPTION',
  'SUMMARY',
  'ADDRESS',
  'DIV',
  'SECTION',
  'ARTICLE',
  'MAIN',
  'ASIDE',
  'HEADER',
  'FOOTER',
  'NAV',
  'FORM',
  'FIELDSET',
  'LEGEND',
  'LABEL',
  'BUTTON',
  'OPTION',
  'OUTPUT',
  'DIALOG',
  'MENU',
]);

const HEADING_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6']);

/** Whether the element is in the skip-subtree set. */
export function isSkipSubtree(el: Element): boolean {
  return SKIP_SUBTREE_TAGS.has(el.tagName);
}

/** Whether the element is a protected inline element. */
export function isProtectedInline(el: Element): boolean {
  if (PROTECTED_INLINE_TAGS.has(el.tagName)) return true;
  if (el.tagName === 'A' && hasMachineReadableLinkLabel(el)) return true;
  // Explicit do-not-translate marker
  if (el.getAttribute('translate') === 'no') return true;
  return false;
}

/** Keep literal URLs and e-mail addresses exact while allowing descriptive link labels to translate. */
function hasMachineReadableLinkLabel(el: Element): boolean {
  const text = (el.textContent ?? '').trim();
  if (!text || /\s/.test(text)) return false;
  if (/^(?:https?|ftp):\/\/\S+$/i.test(text)) return true;
  if (/^www\.\S+$/i.test(text)) return true;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return true;
  return /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?$/i.test(
    text,
  );
}

/** Whether the element is a semantic block container. */
export function isBlockContainer(el: Element): boolean {
  return BLOCK_TAGS.has(el.tagName);
}

export function isHeading(el: Element): boolean {
  return HEADING_TAGS.has(el.tagName);
}

/** Whether the element is editable (contenteditable or form input). */
export function isEditable(el: Element): boolean {
  if (el.hasAttribute('contenteditable')) return true;
  const ce = el as HTMLElement & { isContentEditable?: boolean };
  if (ce.isContentEditable) return true;
  return false;
}

/** Whether the element is hidden (cheap heuristic; no computed style for performance). */
export function isHidden(el: Element): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.hidden) return true;
  if (el.getAttribute('aria-hidden') === 'true') return true;
  if (el.hasAttribute('inert')) return true;
  const style = el.getAttribute('style') ?? '';
  if (/display\s*:\s*none/i.test(style)) return true;
  if (/visibility\s*:\s*hidden/i.test(style)) return true;
  // offsetParent null usually means display:none (except fixed positioning)
  if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') {
    // Zero size also treated as hidden
    if (el.offsetWidth === 0 && el.offsetHeight === 0) return true;
  }
  return false;
}

/** Whether the element is extension UI (avoid translating injected overlay etc.). */
export function isExtensionUi(el: Element): boolean {
  if (el.id?.startsWith('ft-')) return true;
  if (el.hasAttribute('data-ft-exclude')) return true;
  if (el.closest('[data-ft-exclude]')) return true;
  // The renderer marks <html> to expose whole-page translation state. That marker must not make
  // every page descendant look like extension UI; only a nested marked subtree is excluded.
  const markedRoot = el.closest('[data-flowtranslate]');
  if (markedRoot && markedRoot !== document.documentElement) return true;
  // Shadow root host
  if (el.getRootNode() instanceof ShadowRoot) {
    const host = (el.getRootNode() as ShadowRoot).host;
    if (host?.hasAttribute('data-flowtranslate')) return true;
  }
  return false;
}

/** Combined: whether the element should be excluded (not entered, not translated). */
export function isExcluded(el: Element): boolean {
  return (
    isSkipSubtree(el) ||
    isEditable(el) ||
    isHidden(el) ||
    isExtensionUi(el) ||
    el.closest('[translate="no"]') !== null
  );
}
