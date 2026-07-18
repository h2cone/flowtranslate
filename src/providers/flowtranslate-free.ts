// FlowTranslate free controlled service adapter.
// Fixed domain + path only; no developer keys in the extension.
// Backend must satisfy plan §6.5 / §8; until live, requests fail with a clear config/network error.

import {
  FLOWTRANSLATE_FREE_ORIGIN,
  FLOWTRANSLATE_FREE_PATH,
  PROVIDER_LIMITS,
} from '@/shared/constants';
import { isAllowedProviderUrl } from '@/security/domains';
import { sanitizeTranslatedText } from '@/security/validation';
import type {
  ProviderCapabilities,
  ProviderError,
  TranslationBatch,
  TranslationResult,
} from '@/shared/types';
import type { TranslationProvider } from './types';
import { toThrownProviderError } from './types';

const CAPABILITIES: ProviderCapabilities = {
  id: 'flowtranslate-free',
  label: 'FlowTranslate 免费',
  supportsContext: true,
  supportsGlossary: false,
  supportsCustomInstructions: false,
  supportsFormatPreservation: true,
  needsApiKey: false,
  isLocal: false,
  maxBatchChars: PROVIDER_LIMITS.flowtranslateFree.maxChars,
  maxSegmentsPerBatch: PROVIDER_LIMITS.flowtranslateFree.maxSegments,
  maxConcurrency: PROVIDER_LIMITS.flowtranslateFree.concurrency,
  minRequestIntervalMs: PROVIDER_LIMITS.flowtranslateFree.minIntervalMs,
  requestTimeoutMs: PROVIDER_LIMITS.flowtranslateFree.requestTimeoutMs,
};

export class FlowTranslateFreeProvider implements TranslationProvider {
  readonly id = 'flowtranslate-free';

  capabilities(): ProviderCapabilities {
    return CAPABILITIES;
  }

  private get url(): string {
    return `${FLOWTRANSLATE_FREE_ORIGIN}${FLOWTRANSLATE_FREE_PATH}`;
  }

  async translate(batch: TranslationBatch, signal: AbortSignal): Promise<TranslationResult> {
    const url = this.url;
    if (!isAllowedProviderUrl(this.id, url)) {
      throw toThrownProviderError({
        kind: 'config',
        message: 'Target URL is not on the allowlist',
        retryable: false,
      });
    }

    const body = {
      source_lang: batch.sourceLang === 'auto' ? 'auto' : 'en',
      target_lang: 'zh-CN',
      segments: batch.segments.map((s) => ({
        id: s.id,
        text: s.text,
        context: s.context,
      })),
    };

    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(body),
        signal,
      });
    } catch (e) {
      if (signal.aborted) {
        throw toThrownProviderError({
          kind: 'network',
          message: 'Request cancelled',
          retryable: false,
        });
      }
      throw toThrownProviderError(this.classifyError(e));
    }

    if (!res.ok) {
      throw toThrownProviderError(this.httpError(res.status, await safeText(res)));
    }

    let data: unknown;
    try {
      data = await res.json();
    } catch {
      throw toThrownProviderError({
        kind: 'content',
        message: 'Invalid JSON from free service',
        retryable: true,
      });
    }

    const results = parseResults(data, batch);
    return { requestId: batch.requestId, results, errors: [] };
  }

  async test(): Promise<{ ok: boolean; latencyMs?: number; message?: string }> {
    const started = Date.now();
    try {
      const result = await this.translate(
        {
          requestId: 'cred-test',
          sourceLang: 'en',
          targetLang: 'zh-CN',
          provider: this.id,
          segments: [{ id: 't', text: 'Hello' }],
        },
        AbortSignal.timeout(PROVIDER_LIMITS.flowtranslateFree.requestTimeoutMs),
      );
      const ok = !!result.results[0]?.text;
      return {
        ok,
        latencyMs: Date.now() - started,
        message: ok ? 'OK' : 'Empty response',
      };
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
    const msg = error instanceof Error ? error.message : String(error);
    if (/Failed to fetch|NetworkError|load failed/i.test(msg)) {
      return {
        kind: 'network',
        message: 'Free translation service unreachable',
        retryable: true,
      };
    }
    return { kind: 'unknown', message: msg, retryable: false };
  }

  private httpError(status: number, body: string): ProviderError {
    if (status === 401 || status === 403) {
      return { kind: 'auth', message: 'Free service rejected request', retryable: false, status };
    }
    if (status === 429) {
      return { kind: 'rate_limit', message: 'Rate limited', retryable: true, status };
    }
    if (status >= 500) {
      return { kind: 'server', message: `Server error ${status}`, retryable: true, status };
    }
    return {
      kind: 'unknown',
      message: body.slice(0, 200) || `HTTP ${status}`,
      retryable: false,
      status,
    };
  }
}

function parseResults(data: unknown, batch: TranslationBatch): Array<{ id: string; text: string }> {
  const obj = data as {
    results?: Array<{ id?: string; text?: string }>;
    translations?: Array<{ id?: string; text?: string; translatedText?: string }>;
  };
  const list = obj.results ?? obj.translations;
  if (!Array.isArray(list)) {
    throw toThrownProviderError({
      kind: 'content',
      message: 'Missing results array',
      retryable: true,
    });
  }
  const byId = new Map<string, string>();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' ? item.id : '';
    const text =
      typeof item.text === 'string'
        ? item.text
        : typeof (item as { translatedText?: string }).translatedText === 'string'
          ? (item as { translatedText: string }).translatedText
          : '';
    if (id && text) byId.set(id, sanitizeTranslatedText(text));
  }
  // Preserve request order; fill by id
  return batch.segments.map((s, i) => {
    const text = byId.get(s.id) ?? (typeof list[i]?.text === 'string' ? list[i]!.text! : '');
    return { id: s.id, text: sanitizeTranslatedText(text) };
  });
}

async function safeText(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return '';
  }
}
