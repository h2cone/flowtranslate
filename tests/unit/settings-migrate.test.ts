import { describe, expect, it } from 'vitest';
import { mergeSettings, migrateSettings, migrateV1ToV2 } from '@/shared/settings';
import { defaultSettings } from '@/shared/defaults';

describe('settings v2 migration', () => {
  it('defaults new installs to chrome-translator', () => {
    const s = mergeSettings(undefined);
    expect(s.schemaVersion).toBe(2);
    expect(s.providerId).toBe('chrome-translator');
    expect(s.providers.deepl?.apiKey).toBe('');
  });

  it('migrates empty DeepL key to chrome-translator', () => {
    const m = migrateV1ToV2({
      activeProvider: 'deepl',
      providers: { deepl: { id: 'deepl', apiKey: '', enabled: true } },
    });
    expect(m.providerId).toBe('chrome-translator');
  });

  it('migrates manual DeepL with non-empty key to deepl', () => {
    const m = migrateV1ToV2({
      providerMode: 'manual',
      activeProvider: 'deepl',
      providers: { deepl: { id: 'deepl', apiKey: 'secret:fx', enabled: true } },
    });
    expect(m.providerId).toBe('deepl');
    expect(m.providers.deepl?.apiKey).toBe('secret:fx');
  });

  it('migrates explicit chrome-translator manual to chrome-translator', () => {
    const m = migrateV1ToV2({
      providerMode: 'manual',
      activeProvider: 'chrome-translator',
      providers: {},
    });
    expect(m.providerId).toBe('chrome-translator');
  });

  it('migrates auto free-route users to chrome-translator', () => {
    const m = migrateV1ToV2({
      providerMode: 'auto',
      activeProvider: 'deepl',
      freeCloud: { enabled: true, consentVersion: 1, allowedProviderIds: ['mymemory'] },
      providers: { deepl: { id: 'deepl', apiKey: '', enabled: true } },
    });
    expect(m.providerId).toBe('chrome-translator');
  });

  it('does not migrate glossary/site rules into v2 shape', () => {
    const m = migrateSettings({
      providerMode: 'auto',
      glossary: { version: 'v1', entries: [{ source: 'A', target: '甲' }] },
      siteRules: [{ host: 'example.com', autoTranslate: true, disabled: false }],
    });
    expect(m.schemaVersion).toBe(2);
    expect(m).not.toHaveProperty('glossary');
    expect(m).not.toHaveProperty('siteRules');
  });

  it('preserves v2 settings as-is', () => {
    const s = mergeSettings({
      schemaVersion: 2,
      providerId: 'chrome-translator',
      providers: { deepl: { apiKey: 'x' } },
    });
    expect(s.providerId).toBe('chrome-translator');
    expect(s.providers.deepl?.apiKey).toBe('x');
  });

  it('normalizes the broken v2 cloud default to chrome-translator', () => {
    const s = mergeSettings({
      schemaVersion: 2,
      providerId: 'flowtranslate-free',
      providers: { deepl: { apiKey: '' } },
    });
    expect(s.providerId).toBe('chrome-translator');
  });

  it('defaultSettings is schema v2', () => {
    const d = defaultSettings();
    expect(d.schemaVersion).toBe(2);
    expect(d.providerId).toBe('chrome-translator');
  });
});
