// FlowTranslate core type definitions.
// Shared contract for content scripts, background, providers, and UI.
// Product contract: one-click EN→zh-CN; settings only select/configure providers.

export type SourceLang = 'en' | 'auto';
export type TargetLang = 'zh-CN';
export type Lang = SourceLang | TargetLang;

/** Job state machine: idle | translating | translated | error */
export type JobState = 'idle' | 'translating' | 'translated' | 'error';

/** Priority: 0 = viewport (and one screen around), 1 = remaining page */
export type SegmentPriority = 0 | 1;

/** Placeholder kind: protect machine-readable spans or map translated DOM text boundaries. */
export type PlaceholderKind =
  | 'link'
  | 'emphasis'
  | 'code'
  | 'number'
  | 'identifier'
  | 'variable'
  | 'url'
  | 'boundary'
  | 'other';

export interface Placeholder {
  /** Placeholder id, e.g. "P1" */
  id: string;
  /** Token written into text, e.g. "⟦P1⟧" */
  token: string;
  /** Original text protected by the placeholder */
  original: string;
  kind: PlaceholderKind;
}

/** A locatable, translatable segment. */
export interface Segment {
  /** Stable id across scans (block path + index) */
  id: string;
  /** Semantic block id: heading and adjacent body share context but return separately */
  blockId: string;
  /** Text with placeholder tokens, sent to the provider */
  text: string;
  /** Raw plain text (no placeholders); cache key and original display */
  raw: string;
  /** Shared context (e.g. heading text) for translation consistency */
  context?: string;
  priority: SegmentPriority;
  placeholders: Placeholder[];
}

export interface SegmentResult {
  id: string;
  /** Translation, may contain placeholder tokens (restored before writeback) */
  text: string;
}

export interface SegmentError {
  id: string;
  error: ProviderError;
  /** Retry count for this segment */
  attempts: number;
}

export interface BatchSegment {
  id: string;
  text: string;
  context?: string;
}

export interface TranslationBatch {
  /** Idempotent request id: completed results are not re-billed on resume */
  requestId: string;
  sourceLang: SourceLang;
  targetLang: TargetLang;
  provider: string;
  model?: string;
  segments: BatchSegment[];
  contextHint?: string;
}

export interface TranslationResult {
  requestId: string;
  results: SegmentResult[];
  errors: SegmentError[];
  meta?: Record<string, unknown>;
}

export interface ProviderCapabilities {
  id: string;
  label: string;
  supportsContext: boolean;
  supportsGlossary: boolean;
  supportsCustomInstructions: boolean;
  supportsFormatPreservation: boolean;
  needsApiKey: boolean;
  isLocal: boolean;
  maxBatchChars: number;
  maxSegmentsPerBatch: number;
  /** Soft UTF-8 byte limit per batch. */
  maxBatchUtf8Bytes?: number;
  /** Max concurrent requests for this provider. */
  maxConcurrency?: number;
  /** Minimum interval between requests for this provider. */
  minRequestIntervalMs?: number;
  /** Provider-specific request timeout. Local model downloads need longer. */
  requestTimeoutMs?: number;
}

export type ProviderErrorKind =
  | 'auth' // 401/403: credential issue, no retry
  | 'rate_limit' // 429: retry with backoff
  | 'network' // network error / timeout: retry
  | 'server' // 5xx: retry
  | 'content' // response failed integrity check: shrink batch and retry
  | 'quota'
  | 'config'
  | 'unknown';

export interface ProviderError {
  kind: ProviderErrorKind;
  message: string;
  retryable: boolean;
  status?: number;
}

/** Production provider ids (offline is dev/test only). */
export type ProviderId = 'flowtranslate-free' | 'chrome-translator' | 'deepl' | 'offline';

export type ProductionProviderId = Exclude<ProviderId, 'offline'>;

/** App settings schema v2 — provider selection + credentials only. */
export interface AppSettings {
  schemaVersion: 2;
  /**
   * Active provider. Production UI only offers ProductionProviderId;
   * `offline` is allowed for tests / local harness via storage seed.
   */
  providerId: ProviderId;
  providers: {
    deepl?: { apiKey: string };
  };
}

export interface JobProgress {
  total: number;
  done: number;
  failed: number;
  pending: number;
}

export interface JobStatus {
  tabId: number;
  state: JobState;
  url: string;
  provider: string;
  progress: JobProgress;
  startedAt?: number;
  updatedAt?: number;
  lastError?: string;
}

/** Job ledger: survives MV3 Service Worker recycle; critical state is persisted. */
export interface JobLedgerEntry {
  tabId: number;
  requestId: string;
  url: string;
  provider: string;
  sourceLang: SourceLang;
  targetLang: TargetLang;
  state: JobState;
  /** Completed segment ids (idempotent: no re-request after restore) */
  done: string[];
  /** Failed segment -> error */
  failed: Record<string, ProviderError>;
  /** Known segment total */
  total: number;
  updatedAt: number;
}

export interface CacheEntry {
  key: string;
  source: string;
  sourceLang: string;
  targetLang: string;
  provider: string;
  model?: string;
  translation: string;
  size: number;
  lastUsed: number;
}
