// FlowTranslate core constants. Single source of truth; avoid scattered magic values.

export const TARGET_LANG = 'zh-CN' as const;
export const SOURCE_LANG = 'en' as const;

export const SHORTCUT_TOGGLE = 'Alt+T';

export const STORAGE_KEYS = {
  settings: 'ft:settings',
  settingsV1Backup: 'ft:settings:v1-backup',
  settingsAccessLevelSet: 'ft:access-level-set',
} as const;

// chrome.storage.local trusted-context marker: content scripts must not read sensitive settings.
export const STORAGE_ACCESS_LEVEL = 'TRUSTED_CONTEXTS' as const;

export const IDB_NAME = 'flow-translate';
export const IDB_VERSION = 1;
export const IDB_STORES = {
  cache: 'cache',
  ledger: 'ledger',
} as const;

/** Fixed cache limit (no UI); automatic LRU. */
export const DEFAULT_CACHE_LIMIT_MB = 100;

/** Controlled free service domain (frozen for Manifest + domains.ts). */
export const FLOWTRANSLATE_FREE_ORIGIN = 'https://api.flowtranslate.app';
export const FLOWTRANSLATE_FREE_PATH = '/v1/translate';

/** Provider batch budgets (tuned per plan §6.2 / §6.3). */
export const PROVIDER_LIMITS = {
  flowtranslateFree: {
    concurrency: 2,
    minIntervalMs: 0,
    maxSegments: 20,
    maxChars: 6000,
    firstBatchSegments: 8,
    firstBatchChars: 2400,
    requestTimeoutMs: 8_000,
  },
  chromeTranslator: {
    concurrency: 1,
    minIntervalMs: 0,
    maxSegments: 20,
    maxChars: 8000,
    // First use can download the en/zh language packs.
    requestTimeoutMs: 120_000,
  },
  deepl: {
    concurrency: 3,
    minIntervalMs: 0,
    maxSegments: 50,
    maxChars: 28000,
  },
  offline: {
    concurrency: 4,
    minIntervalMs: 0,
    maxSegments: 100,
    maxChars: 100000,
  },
} as const;

// Scheduler: priority queue, one retry, content shrink once.
export const SCHEDULER = {
  concurrency: 2,
  batchSize: 20,
  minBatchSize: 1,
  maxSegmentsPerRequest: 50,
  requestTimeoutMs: 30_000,
  maxRetries: 1,
  baseBackoffMs: 500,
  maxBackoffMs: 8_000,
  jitterMs: 250,
} as const;

// DOM markers. Writeback is textContent only; attributes are for state and styling.
export const DOM = {
  rootAttr: 'data-flowtranslate',
  dataSegmentId: 'data-ft-id',
  dataBlockId: 'data-ft-block',
  dataState: 'data-ft-state', // 'pending' | 'translated' | 'failed' | 'original'
  overlayId: 'ft-error-toast',
  rootMarker: 'ft-root',
  excludeAttr: 'data-ft-exclude',
} as const;

// Tags that must not be translated.
export const EXCLUSION_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'CODE',
  'PRE',
  'KBD',
  'SAMP',
  'TEXTAREA',
  'INPUT',
  'SVG',
  'CANVAS',
  'IFRAME',
  'NOSCRIPT',
  'TEMPLATE',
  'OBJECT',
  'EMBED',
  'MAP',
  'AREA',
  'MATH',
  'TITLE',
  'META',
  'LINK',
  'HEAD',
  'BASE',
]);

// Placeholder markers: mathematical brackets U+27E6/U+27E7; most engines leave them alone.
export const PLACEHOLDER_OPEN = '⟦'; // ⟦
export const PLACEHOLDER_CLOSE = '⟧'; // ⟧

export const MIN_SEGMENT_CHARS = 2;
export const MAX_SEGMENT_CHARS = 2000;
export const MAX_CONTEXT_CHARS = 500;

// How often long tasks yield the main thread.
export const YIELD_NODE_INTERVAL = 200;

/** Viewport extract: one screen above/below counts as priority 0. */
export const VIEWPORT_MARGIN_SCREENS = 1;

/** MutationObserver merge window (ms). */
export const MUTATION_DEBOUNCE_MS = 150;

/** Extraction time budgets (ms). */
export const EXTRACT_BUDGET_MS = {
  firstPass: 16,
  hardCap: 32,
  slice: 8,
} as const;
