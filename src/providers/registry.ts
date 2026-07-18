// Provider factory: sync create by single provider id (no candidate routing / health probes).

import type { AppSettings, ProviderId, ProductionProviderId } from '@/shared/types';
import type { TranslationProvider } from './types';
import { DeepLProvider } from './deepl';
import { ChromeTranslatorProvider } from './chrome-translator';
import { OfflineProvider } from './offline';

export interface ProviderDescriptor {
  id: ProductionProviderId;
  label: string;
  needsApiKey: boolean;
  isLocal: boolean;
  description: string;
  /** Shown in settings only when runtime available (chrome-translator). */
  runtimeGated?: boolean;
}

/** Production settings options (offline excluded). */
export const PROVIDER_DESCRIPTORS: ProviderDescriptor[] = [
  {
    id: 'chrome-translator',
    label: 'Chrome 本地翻译',
    needsApiKey: false,
    isLocal: true,
    runtimeGated: true,
    description:
      '默认选项。浏览器内置 Translator API，本地运行，不发送正文到云端。首次使用可能需要下载语言包。',
  },
  {
    id: 'deepl',
    label: 'DeepL',
    needsApiKey: true,
    isLocal: false,
    description: '官方 DeepL API，需要你自己的 API Key（免费 Key 以 :fx 结尾）。',
  },
];

export interface CreateProviderResult {
  provider: TranslationProvider | null;
  emptyReason?: string;
}

/**
 * Synchronously create the single provider for a job.
 * No network health checks. Returns null + reason when credentials missing.
 */
export function createProvider(
  settings: AppSettings,
  opts: { tabId?: number; providerId?: ProviderId } = {},
): CreateProviderResult {
  const id = (opts.providerId ?? settings.providerId) as ProviderId;

  if (id === 'offline') {
    return { provider: new OfflineProvider() };
  }

  if (id === 'flowtranslate-free') {
    // Compatibility alias for v2 settings written before the cloud endpoint
    // was found to be unprovisioned. Never send new traffic to that hostname.
    return { provider: new ChromeTranslatorProvider(opts.tabId) };
  }

  if (id === 'chrome-translator') {
    return { provider: new ChromeTranslatorProvider(opts.tabId) };
  }

  if (id === 'deepl') {
    const apiKey = settings.providers.deepl?.apiKey?.trim() ?? '';
    if (!apiKey) {
      return {
        provider: null,
        emptyReason: '未配置 DeepL API Key，请在设置页填写',
      };
    }
    return { provider: new DeepLProvider({ apiKey }) };
  }

  return { provider: null, emptyReason: `未知供应商: ${id}` };
}

/** Probe Chrome local translator (settings page / warm-up only — not action-click path). */
export async function isChromeTranslatorAvailable(tabId?: number): Promise<boolean> {
  const p = new ChromeTranslatorProvider(tabId);
  try {
    return await p.isAvailable();
  } finally {
    p.destroy();
  }
}

export function providerDisplayLabel(providerId: string | undefined): string {
  if (!providerId) return '—';
  if (providerId === 'offline') return 'Offline (test)';
  return PROVIDER_DESCRIPTORS.find((p) => p.id === providerId)?.label ?? providerId;
}
