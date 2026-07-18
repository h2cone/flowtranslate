import { describe, expect, it } from 'vitest';
import { createProvider } from '@/providers/registry';
import { defaultSettings } from '@/shared/defaults';

describe('createProvider (single provider)', () => {
  it('creates chrome-translator by default without a network request', () => {
    const settings = defaultSettings();
    const { provider, emptyReason } = createProvider(settings);
    expect(emptyReason).toBeUndefined();
    expect(provider?.id).toBe('chrome-translator');
    const caps = provider!.capabilities();
    expect(caps.isLocal).toBe(true);
    expect(caps.maxConcurrency).toBe(1);
    expect(caps.requestTimeoutMs).toBe(120_000);
  });

  it('creates offline for tests', () => {
    const { provider } = createProvider({
      ...defaultSettings(),
      providerId: 'offline',
    });
    expect(provider?.id).toBe('offline');
  });

  it('routes the legacy flowtranslate-free id to the local provider', () => {
    const { provider } = createProvider({
      ...defaultSettings(),
      providerId: 'flowtranslate-free',
    });
    expect(provider?.id).toBe('chrome-translator');
  });

  it('requires DeepL key', () => {
    const { provider, emptyReason } = createProvider({
      schemaVersion: 2,
      providerId: 'deepl',
      providers: { deepl: { apiKey: '' } },
    });
    expect(provider).toBeNull();
    expect(emptyReason).toMatch(/API Key/i);
  });

  it('creates DeepL when key present', () => {
    const { provider } = createProvider({
      schemaVersion: 2,
      providerId: 'deepl',
      providers: { deepl: { apiKey: 'test:fx' } },
    });
    expect(provider?.id).toBe('deepl');
  });

  it('capabilities are synchronous (no Promise)', () => {
    const { provider } = createProvider(defaultSettings());
    const caps = provider!.capabilities();
    expect(caps).toHaveProperty('id');
    expect(typeof (caps as { then?: unknown }).then).toBe('undefined');
  });
});
