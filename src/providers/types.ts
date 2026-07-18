// Unified provider interface. All backends implement this so the background can swap them.

import type {
  ProviderCapabilities,
  ProviderError,
  TranslationBatch,
  TranslationResult,
} from '@/shared/types';

export interface TranslationProvider {
  id: string;
  /**
   * Capability declaration — must be sync / pure local.
   * Network probes belong in test() or background warm-up, never on action-click path.
   */
  capabilities(): ProviderCapabilities;
  /** Translate one batch. Must honor AbortSignal. */
  translate(batch: TranslationBatch, signal: AbortSignal): Promise<TranslationResult>;
  /** Optional credential / reachability test (settings page only). */
  test?(): Promise<{ ok: boolean; latencyMs?: number; message?: string }>;
  /** Classify underlying errors into retryable/auth/content categories. */
  classifyError(error: unknown): ProviderError;
}

/** Build a network/abort error with an id. */
export function networkError(message: string, retryable = true): ProviderError {
  return { kind: 'network', message, retryable };
}

export function abortedError(): ProviderError {
  return { kind: 'network', message: 'aborted', retryable: false };
}

export function contentError(reason: string): ProviderError {
  return { kind: 'content', message: reason, retryable: true };
}

/** Attach structured ProviderError onto a thrown Error. */
export function toThrownProviderError(e: ProviderError): Error & { providerError: ProviderError } {
  const err = new Error(e.message) as Error & { providerError: ProviderError };
  err.providerError = e;
  return err;
}

export function extractProviderError(error: unknown, fallback?: TranslationProvider): ProviderError {
  const withPe = error as { providerError?: ProviderError };
  if (withPe?.providerError) return withPe.providerError;
  if (fallback) return fallback.classifyError(error);
  if (error instanceof DOMException && error.name === 'AbortError') {
    return { kind: 'network', message: 'Request cancelled', retryable: false };
  }
  const msg = error instanceof Error ? error.message : String(error);
  return { kind: 'unknown', message: msg, retryable: false };
}
