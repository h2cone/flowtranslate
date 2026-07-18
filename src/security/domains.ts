// Provider domain allowlist.
// All cross-origin request targets are decided by the background allowlist;
// content scripts cannot specify arbitrary request URLs.
// Free service endpoint is fixed at build time; never accept URLs from messages or responses.

import { FLOWTRANSLATE_FREE_ORIGIN } from '@/shared/constants';

export const PROVIDER_DOMAINS: Record<string, readonly string[]> = {
  deepl: ['https://api-free.deepl.com', 'https://api.deepl.com'],
  'flowtranslate-free': [FLOWTRANSLATE_FREE_ORIGIN],
  'chrome-translator': [], // local Translator API; no network
  offline: [], // local pseudo-translation; no network
} as const;

/** Whether the URL is on the provider's allowlist. */
export function isAllowedProviderUrl(provider: string, url: string): boolean {
  const allowed = PROVIDER_DOMAINS[provider];
  if (!allowed || allowed.length === 0) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:') return false;
  return allowed.some((base) => {
    const b = new URL(base);
    return u.protocol === b.protocol && u.host === b.host;
  });
}

/** Host permissions needed by a provider (for permission audit and prompts). */
export function requiredHostPermissions(provider: string): string[] {
  return [...(PROVIDER_DOMAINS[provider] ?? [])].map((d) => `${d}/*`);
}
