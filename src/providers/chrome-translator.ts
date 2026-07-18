// Chrome Translator API adapter (local privacy mode).
// Official docs: Translator API is not available in Web Workers / Service Workers.
// This adapter proxies calls to the active tab's content-script document context.
// PLAN.md + FREE_PROVIDER_FALLBACK_PLAN: never network; concurrency = 1.

import { MSG } from '@/shared/messages';
import { sanitizeTranslatedText } from '@/security/validation';
import { PROVIDER_LIMITS } from '@/shared/constants';
import type {
  ProviderCapabilities,
  ProviderError,
  TranslationBatch,
  TranslationResult,
} from '@/shared/types';
import type { TranslationProvider } from './types';
import { toThrownProviderError } from './types';

type Availability = 'available' | 'downloadable' | 'downloading' | 'unavailable';

const CHROME_SOURCE_LANGUAGE = 'en';
// Chrome exposes Simplified Chinese as `zh`; `zh-Hans` is not in its supported-language list.
const CHROME_TARGET_LANGUAGE = 'zh';
export const CONTENT_TRANSLATOR_GLOBAL_KEY = '__flowTranslateChromeTranslatorV1';

export interface LocalTranslatorPreparationResult {
  ok: boolean;
  error?: string;
}

// Keep one translator per content-script document. Translator.create() requires
// user activation and may download a language pack, so recreating it for every
// scheduler batch makes later batches fail and repeats expensive setup.
let contentTranslatorPromise: Promise<ChromeTranslator> | null = null;

/**
 * Serialized by chrome.scripting.executeScript. Keep this function completely
 * self-contained: its first Translator.create() call must occur synchronously
 * inside the action's user-gesture task.
 */
export function prepareChromeTranslatorInPage(
  translatorKey: string,
): Promise<LocalTranslatorPreparationResult> {
  type InjectedTranslator = {
    translate(input: string): Promise<string>;
    destroy(): void;
  };
  type InjectedTranslatorConstructor = {
    create(opts: { sourceLanguage: string; targetLanguage: string }): Promise<InjectedTranslator>;
  };

  const host = globalThis as unknown as Record<string, unknown>;
  const cached = host[translatorKey] as InjectedTranslator | undefined;
  if (cached && typeof cached.translate === 'function') {
    return Promise.resolve({ ok: true });
  }

  const promiseKey = `${translatorKey}Promise`;
  const pending = host[promiseKey] as Promise<InjectedTranslator> | undefined;
  if (pending) {
    return pending.then(
      () => ({ ok: true }),
      (error: unknown) => ({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }

  const ctor = (globalThis as unknown as { Translator?: InjectedTranslatorConstructor }).Translator;
  if (!ctor) {
    return Promise.resolve({
      ok: false,
      error: 'Chrome 本地翻译不可用，请确认 Chrome 已更新到 138 或更高版本',
    });
  }

  let creation: Promise<InjectedTranslator>;
  try {
    // Do not await availability() here: it would consume the transient user
    // activation before create() can start a required language-pack download.
    creation = ctor.create({ sourceLanguage: 'en', targetLanguage: 'zh' });
    host[promiseKey] = creation;
  } catch (error) {
    return Promise.resolve({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  return creation.then(
    (translator) => {
      host[translatorKey] = translator;
      delete host[promiseKey];
      return { ok: true };
    },
    (error: unknown) => {
      delete host[promiseKey];
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    },
  );
}

/** Start document-context preparation while action.onClicked still owns the gesture. */
export function prepareChromeTranslatorForTab(
  tabId: number,
): Promise<LocalTranslatorPreparationResult> {
  try {
    // Calling executeScript itself must remain synchronous. Chrome propagates
    // the action user gesture to the injected script; it also awaits the
    // promise returned by prepareChromeTranslatorInPage.
    return chrome.scripting
      .executeScript({
        target: { tabId },
        world: 'ISOLATED',
        injectImmediately: true,
        func: prepareChromeTranslatorInPage,
        args: [CONTENT_TRANSLATOR_GLOBAL_KEY],
      })
      .then(
        (results) =>
          results.find((result) => result.frameId === 0)?.result ?? {
            ok: false,
            error: '无法在当前页面初始化 Chrome 本地翻译',
          },
        (error: unknown) => ({
          ok: false,
          error: `无法初始化 Chrome 本地翻译：${
            error instanceof Error ? error.message : String(error)
          }`,
        }),
      );
  } catch (error) {
    return Promise.resolve({
      ok: false,
      error: `无法初始化 Chrome 本地翻译：${
        error instanceof Error ? error.message : String(error)
      }`,
    });
  }
}

const CAPABILITIES: ProviderCapabilities = {
  id: 'chrome-translator',
  label: 'Chrome local translator (privacy)',
  supportsContext: false,
  supportsGlossary: false,
  supportsCustomInstructions: false,
  supportsFormatPreservation: false,
  needsApiKey: false,
  isLocal: true,
  maxBatchChars: PROVIDER_LIMITS.chromeTranslator.maxChars,
  maxSegmentsPerBatch: PROVIDER_LIMITS.chromeTranslator.maxSegments,
  maxConcurrency: PROVIDER_LIMITS.chromeTranslator.concurrency,
  minRequestIntervalMs: PROVIDER_LIMITS.chromeTranslator.minIntervalMs,
  requestTimeoutMs: PROVIDER_LIMITS.chromeTranslator.requestTimeoutMs,
};

export class ChromeTranslatorProvider implements TranslationProvider {
  readonly id = 'chrome-translator';
  private tabId: number | null;

  constructor(tabId?: number | null) {
    this.tabId = tabId ?? null;
  }

  setTabId(tabId: number): void {
    this.tabId = tabId;
  }

  capabilities(): ProviderCapabilities {
    return CAPABILITIES;
  }

  async isAvailable(): Promise<boolean> {
    const a = await this.probeAvailability();
    // `downloadable` and `downloading` mean the API is supported. Translator.create()
    // performs/waits for the on-demand language-pack download.
    return a !== 'unavailable';
  }

  async probeAvailability(): Promise<Availability> {
    // Prefer document-context probe via content script when tab is known.
    if (this.tabId != null && this.tabId >= 0) {
      try {
        const res = (await chrome.tabs.sendMessage(this.tabId, {
          type: MSG.LOCAL_TRANSLATOR_PROBE,
          tabId: this.tabId,
        })) as { availability?: Availability } | undefined;
        if (res?.availability) return res.availability;
      } catch {
        // Content script may not be injected yet; fall through to local probe.
      }
    }
    // Best-effort local probe (may be unavailable in SW — that's expected).
    return await probeLocalAvailability();
  }

  async translate(batch: TranslationBatch, signal: AbortSignal): Promise<TranslationResult> {
    if (this.tabId == null || this.tabId < 0) {
      throw toThrownProviderError({
        kind: 'config',
        message: 'Chrome Translator requires an active tab document context',
        retryable: false,
      });
    }
    if (signal.aborted) {
      throw toThrownProviderError({
        kind: 'network',
        message: 'Request cancelled',
        retryable: false,
      });
    }

    const requestId = batch.requestId;
    const segments = batch.segments.map((s) => ({ id: s.id, text: s.text }));

    const result = await sendLocalTranslate(this.tabId, requestId, segments, signal);
    const results = result.map((r) => ({
      id: r.id,
      text: sanitizeTranslatedText(r.text),
    }));
    return { requestId: batch.requestId, results, errors: [] };
  }

  classifyError(error: unknown): ProviderError {
    if (error instanceof DOMException && error.name === 'AbortError') {
      return { kind: 'network', message: 'Request cancelled', retryable: false };
    }
    const withPe = error as { providerError?: ProviderError };
    if (withPe?.providerError) return withPe.providerError;
    const msg = error instanceof Error ? error.message : String(error);
    if (/not (?:available|ready|supported)|unavailable/i.test(msg)) {
      return { kind: 'config', message: 'Local translator unavailable', retryable: false };
    }
    return { kind: 'unknown', message: msg, retryable: true };
  }

  destroy(): void {
    // No long-lived instance in the service worker.
  }
}

async function sendLocalTranslate(
  tabId: number,
  requestId: string,
  segments: Array<{ id: string; text: string }>,
  signal: AbortSignal,
): Promise<Array<{ id: string; text: string }>> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(
        toThrownProviderError({ kind: 'network', message: 'Request cancelled', retryable: false }),
      );
      return;
    }
    const onAbort = () => {
      // Best-effort cancel notice; content script may ignore if already done.
      void chrome.tabs
        .sendMessage(tabId, { type: MSG.LOCAL_TRANSLATE_CANCEL, tabId, requestId })
        .catch(() => {});
      reject(
        toThrownProviderError({ kind: 'network', message: 'Request cancelled', retryable: false }),
      );
    };
    signal.addEventListener('abort', onAbort, { once: true });

    void chrome.tabs
      .sendMessage(tabId, {
        type: MSG.LOCAL_TRANSLATE,
        tabId,
        requestId,
        segments,
      })
      .then((res: unknown) => {
        signal.removeEventListener('abort', onAbort);
        const r = res as {
          ok?: boolean;
          results?: Array<{ id: string; text: string }>;
          error?: ProviderError;
        };
        if (r?.ok && Array.isArray(r.results)) {
          resolve(r.results);
          return;
        }
        const pe = r?.error ?? {
          kind: 'config' as const,
          message: 'Local translator failed',
          retryable: false,
        };
        reject(toThrownProviderError(pe));
      })
      .catch((e: unknown) => {
        signal.removeEventListener('abort', onAbort);
        const msg = e instanceof Error ? e.message : String(e);
        reject(
          toThrownProviderError({
            kind: 'config',
            message: `Local translator bridge failed: ${msg}`,
            retryable: false,
          }),
        );
      });
  });
}

async function probeLocalAvailability(): Promise<Availability> {
  try {
    const ctor = getTranslatorCtor();
    if (!ctor) return 'unavailable';
    return await ctor.availability({
      sourceLanguage: CHROME_SOURCE_LANGUAGE,
      targetLanguage: CHROME_TARGET_LANGUAGE,
    });
  } catch {
    return 'unavailable';
  }
}

/** Content-script side helpers (imported by content entry). */
export async function contentProbeTranslator(): Promise<Availability> {
  const ctor = getTranslatorCtor();
  if (!ctor) return 'unavailable';
  try {
    return await ctor.availability({
      sourceLanguage: CHROME_SOURCE_LANGUAGE,
      targetLanguage: CHROME_TARGET_LANGUAGE,
    });
  } catch {
    return 'unavailable';
  }
}

/** Reuse the action-prepared translator, or create one when the pair is already available. */
export function contentPrepareTranslator(): Promise<ChromeTranslator> {
  if (contentTranslatorPromise) return contentTranslatorPromise;
  const shared = getSharedContentTranslator();
  if (shared) {
    contentTranslatorPromise = Promise.resolve(shared);
    return contentTranslatorPromise;
  }
  const ctor = getTranslatorCtor();
  if (!ctor) {
    return Promise.reject(
      Object.assign(new Error('Translator API unavailable'), {
        providerError: {
          kind: 'config' as const,
          message: 'Chrome 本地翻译不可用，请确认 Chrome 已更新到 138 或更高版本',
          retryable: false,
        },
      }),
    );
  }
  contentTranslatorPromise = ctor
    .create({
      sourceLanguage: CHROME_SOURCE_LANGUAGE,
      targetLanguage: CHROME_TARGET_LANGUAGE,
    })
    .then((translator) => {
      const host = globalThis as unknown as Record<string, unknown>;
      host[CONTENT_TRANSLATOR_GLOBAL_KEY] = translator;
      return translator;
    })
    .catch((error) => {
      // A rejected setup may be retried by a later explicit user action.
      contentTranslatorPromise = null;
      throw error;
    });
  return contentTranslatorPromise;
}

export async function contentTranslateSegments(
  segments: Array<{ id: string; text: string }>,
  signal: AbortSignal,
): Promise<Array<{ id: string; text: string }>> {
  const translator = await contentPrepareTranslator();
  const results: Array<{ id: string; text: string }> = [];
  for (const seg of segments) {
    if (signal.aborted) {
      throw Object.assign(new Error('Request cancelled'), {
        providerError: {
          kind: 'network' as const,
          message: 'Request cancelled',
          retryable: false,
        },
      });
    }
    const out = await translator.translate(seg.text);
    results.push({ id: seg.id, text: sanitizeTranslatedText(out) });
  }
  return results;
}

interface ChromeTranslator {
  translate(input: string): Promise<string>;
  destroy(): void;
}
interface ChromeTranslatorConstructor {
  availability(opts: { sourceLanguage: string; targetLanguage: string }): Promise<Availability>;
  create(opts: { sourceLanguage: string; targetLanguage: string }): Promise<ChromeTranslator>;
}

function getTranslatorCtor(): ChromeTranslatorConstructor | null {
  const g = globalThis as unknown as { Translator?: ChromeTranslatorConstructor };
  return g.Translator ?? null;
}

function getSharedContentTranslator(): ChromeTranslator | null {
  const host = globalThis as unknown as Record<string, unknown>;
  const translator = host[CONTENT_TRANSLATOR_GLOBAL_KEY] as ChromeTranslator | undefined;
  return translator && typeof translator.translate === 'function' ? translator : null;
}
