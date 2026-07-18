// Offline pseudo-translator: no network requests; used to test DOM fidelity and pipeline closure.
// Not exposed in production settings UI.

import { PROVIDER_LIMITS } from '@/shared/constants';
import { sanitizeTranslatedText } from '@/security/validation';
import type {
  ProviderCapabilities,
  ProviderError,
  TranslationBatch,
  TranslationResult,
} from '@/shared/types';
import type { TranslationProvider } from './types';

const CAPABILITIES: ProviderCapabilities = {
  id: 'offline',
  label: 'Offline pseudo-translator (test)',
  supportsContext: false,
  supportsGlossary: false,
  supportsCustomInstructions: false,
  supportsFormatPreservation: true,
  needsApiKey: false,
  isLocal: true,
  maxBatchChars: PROVIDER_LIMITS.offline.maxChars,
  maxSegmentsPerBatch: PROVIDER_LIMITS.offline.maxSegments,
  maxConcurrency: PROVIDER_LIMITS.offline.concurrency,
  minRequestIntervalMs: PROVIDER_LIMITS.offline.minIntervalMs,
};

export class OfflineProvider implements TranslationProvider {
  readonly id = 'offline';

  capabilities(): ProviderCapabilities {
    return CAPABILITIES;
  }

  async translate(batch: TranslationBatch, _signal: AbortSignal): Promise<TranslationResult> {
    const results = batch.segments.map((seg) => ({
      id: seg.id,
      // Preserve placeholder tokens (leave ⟦Pn⟧ intact); add prefix to mark as "translated"
      text: sanitizeTranslatedText(`[tr] ${seg.text}`),
    }));
    return { requestId: batch.requestId, results, errors: [] };
  }

  classifyError(_error: unknown): ProviderError {
    return { kind: 'unknown', message: 'Offline translator should not fail', retryable: false };
  }
}
