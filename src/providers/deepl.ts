// DeepL adapter.
// - Quality-first (preserve_formatting + context).
// - Free keys (ending in :fx) use api-free.deepl.com; otherwise api.deepl.com.
// - Error classification: 401/403 credentials no-retry; 429 rate-limit retry;
//   5xx/network retry; 400 content shrink-batch.

import { PROVIDER_LIMITS } from '@/shared/constants';
import { isAllowedProviderUrl } from '@/security/domains';
import { sanitizeTranslatedText } from '@/security/validation';
import type {
  ProviderCapabilities,
  ProviderError,
  TranslationBatch,
  TranslationResult,
} from '@/shared/types';
import type { TranslationProvider } from './types';

const CAPABILITIES: ProviderCapabilities = {
  id: 'deepl',
  label: 'DeepL',
  supportsContext: true,
  supportsGlossary: false,
  supportsCustomInstructions: false,
  supportsFormatPreservation: true,
  needsApiKey: true,
  isLocal: false,
  maxBatchChars: PROVIDER_LIMITS.deepl.maxChars,
  maxSegmentsPerBatch: PROVIDER_LIMITS.deepl.maxSegments,
  maxConcurrency: PROVIDER_LIMITS.deepl.concurrency,
  minRequestIntervalMs: PROVIDER_LIMITS.deepl.minIntervalMs,
};

export interface DeepLOptions {
  apiKey: string;
}

export class DeepLProvider implements TranslationProvider {
  readonly id = 'deepl';
  private apiKey: string;

  constructor(opts: DeepLOptions) {
    this.apiKey = opts.apiKey;
  }

  capabilities(): ProviderCapabilities {
    return CAPABILITIES;
  }

  private get baseUrl(): string {
    return this.apiKey.endsWith(':fx')
      ? 'https://api-free.deepl.com'
      : 'https://api.deepl.com';
  }

  async translate(batch: TranslationBatch, signal: AbortSignal): Promise<TranslationResult> {
    if (!this.apiKey) {
      throw this.toProviderError({ kind: 'config', message: 'Missing DeepL API Key', retryable: false });
    }
    const url = `${this.baseUrl}/v2/translate`;
    if (!isAllowedProviderUrl('deepl', url)) {
      throw this.toProviderError({ kind: 'config', message: 'Target URL is not on the allowlist', retryable: false });
    }

    // Simplified Chinese: prefer ZH-HANS, fall back to ZH for older accounts.
    const baseBody: Record<string, unknown> = {
      text: batch.segments.map((s) => s.text),
      source_lang: 'EN',
      preserve_formatting: true,
    };
    if (batch.contextHint) baseBody['context'] = batch.contextHint;

    const targetLangs = ['ZH-HANS', 'ZH'] as const;
    let lastError: Error | null = null;

    for (const targetLang of targetLangs) {
      const body = { ...baseBody, target_lang: targetLang };
      let resp: Response;
      try {
        resp = await fetch(url, {
          method: 'POST',
          headers: {
            Authorization: `DeepL-Auth-Key ${this.apiKey}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(body),
          signal,
        });
      } catch (e) {
        throw this.toProviderError(this.classifyError(e));
      }

      if (!resp.ok) {
        const text = await safeReadText(resp);
        // If language code is rejected, try the next one
        if (resp.status === 400 && targetLang === 'ZH-HANS' && /target_lang|language/i.test(text)) {
          lastError = this.toProviderError(this.classifyStatus(resp.status, text));
          continue;
        }
        throw this.toProviderError(this.classifyStatus(resp.status, text));
      }

      let json: { translations?: Array<{ text?: string }> };
      try {
        json = await resp.json();
      } catch {
        throw this.toProviderError({ kind: 'content', message: 'Response is not JSON', retryable: true });
      }

      const translations = json.translations ?? [];
      const results = batch.segments.map((seg, i) => ({
        id: seg.id,
        text: sanitizeTranslatedText(translations[i]?.text ?? ''),
      }));

      return { requestId: batch.requestId, results, errors: [] };
    }

    throw lastError ?? this.toProviderError({ kind: 'unknown', message: 'DeepL request failed', retryable: false });
  }

  async test(): Promise<{ ok: boolean; latencyMs?: number; message?: string }> {
    const started = Date.now();
    try {
      const result = await this.translate(
        {
          requestId: 'cred-test',
          sourceLang: 'en',
          targetLang: 'zh-CN',
          provider: 'deepl',
          segments: [{ id: 't', text: 'Hello' }],
        },
        AbortSignal.timeout(15_000),
      );
      const ok = !!result.results[0]?.text;
      return { ok, latencyMs: Date.now() - started, message: ok ? 'OK' : 'Empty response' };
    } catch (e) {
      const pe = this.classifyError(e);
      return { ok: false, latencyMs: Date.now() - started, message: pe.message };
    }
  }

  classifyError(error: unknown): ProviderError {
    const withPe = error as { providerError?: ProviderError };
    if (withPe?.providerError) return withPe.providerError;
    if (error instanceof DOMException && error.name === 'AbortError') {
      return { kind: 'network', message: 'Request cancelled', retryable: false };
    }
    if (error instanceof TypeError) {
      return { kind: 'network', message: 'Network error', retryable: true };
    }
    const msg = error instanceof Error ? error.message : String(error);
    return { kind: 'unknown', message: msg, retryable: false };
  }

  private classifyStatus(status: number, body: string): ProviderError {
    if (status === 401 || status === 403) {
      return { kind: 'auth', message: 'Invalid API Key or insufficient permissions', retryable: false, status };
    }
    if (status === 429) {
      return { kind: 'rate_limit', message: 'Rate limited', retryable: true, status };
    }
    if (status === 456) {
      return { kind: 'quota', message: 'Quota exhausted', retryable: false, status };
    }
    if (status >= 500) {
      return { kind: 'server', message: 'Server error', retryable: true, status };
    }
    if (status === 400 || status === 413) {
      return { kind: 'content', message: `Request rejected (${status})${truncate(body)}`, retryable: true, status };
    }
    return { kind: 'unknown', message: `HTTP ${status}`, retryable: false, status };
  }

  private toProviderError(e: ProviderError): Error & { providerError: ProviderError } {
    const err = new Error(e.message) as Error & { providerError: ProviderError };
    err.providerError = e;
    return err;
  }
}

function safeReadText(resp: Response): Promise<string> {
  return resp.text().catch(() => '');
}

function truncate(s: string, max = 200): string {
  return s.length > max ? s.slice(0, max) + '…' : s;
}
