// Default settings (AppSettingsV2).

import type { AppSettings, ProviderId, ProductionProviderId } from './types';
import { TARGET_LANG, SOURCE_LANG } from './constants';

export function defaultSettings(): AppSettings {
  return {
    schemaVersion: 2,
    // The previously configured FlowTranslate cloud hostname was never
    // provisioned. Chrome 138+ ships an on-device Translator API, so use the
    // working, privacy-preserving route by default.
    providerId: 'chrome-translator',
    providers: {
      deepl: { apiKey: '' },
    },
  };
}

export function isProductionProviderId(id: string): id is ProductionProviderId {
  return id === 'flowtranslate-free' || id === 'chrome-translator' || id === 'deepl';
}

export function isProviderId(id: string): id is ProviderId {
  return isProductionProviderId(id) || id === 'offline';
}

export { TARGET_LANG, SOURCE_LANG };
