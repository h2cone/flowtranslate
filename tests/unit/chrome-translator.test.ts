import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CONTENT_TRANSLATOR_GLOBAL_KEY,
  ChromeTranslatorProvider,
  contentProbeTranslator,
  contentTranslateSegments,
  prepareChromeTranslatorForTab,
  prepareChromeTranslatorInPage,
} from '@/providers/chrome-translator';

type Availability = 'available' | 'downloadable' | 'downloading' | 'unavailable';

function installTranslator(availability: Availability) {
  const translator = {
    translate: vi.fn(async (input: string) => `translated:${input}`),
    destroy: vi.fn(),
  };
  const ctor = {
    availability: vi.fn(async () => availability),
    create: vi.fn(async () => translator),
  };
  Object.defineProperty(globalThis, 'Translator', {
    configurable: true,
    value: ctor,
  });
  return { ctor, translator };
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'Translator');
  Reflect.deleteProperty(globalThis, 'chrome');
  Reflect.deleteProperty(globalThis, CONTENT_TRANSLATOR_GLOBAL_KEY);
  Reflect.deleteProperty(globalThis, `${CONTENT_TRANSLATOR_GLOBAL_KEY}Promise`);
  vi.restoreAllMocks();
});

describe('Chrome Translator provider', () => {
  it.each<Availability>(['available', 'downloadable', 'downloading'])(
    'treats %s as a usable local route',
    async (availability) => {
      installTranslator(availability);

      const provider = new ChromeTranslatorProvider();

      await expect(provider.isAvailable()).resolves.toBe(true);
    },
  );

  it('treats an unsupported language pair as unavailable', async () => {
    installTranslator('unavailable');

    const provider = new ChromeTranslatorProvider();

    await expect(provider.isAvailable()).resolves.toBe(false);
  });

  it('probes the Chrome-supported Simplified Chinese language code', async () => {
    const { ctor } = installTranslator('available');

    await expect(contentProbeTranslator()).resolves.toBe('available');
    expect(ctor.availability).toHaveBeenCalledWith({
      sourceLanguage: 'en',
      targetLanguage: 'zh',
    });
  });

  it('reports a clear error when preparation runs without the API', async () => {
    await expect(prepareChromeTranslatorInPage('__ft_test_translator')).resolves.toEqual({
      ok: false,
      error: 'Chrome 本地翻译不可用，请确认 Chrome 已更新到 138 或更高版本',
    });
  });

  it('dispatches preparation synchronously into the active tab', async () => {
    const executeScript = vi.fn(async () => [
      { documentId: 'document', frameId: 0, result: { ok: true } },
    ]);
    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      value: { scripting: { executeScript } },
    });

    const preparation = prepareChromeTranslatorForTab(42);

    expect(executeScript).toHaveBeenCalledOnce();
    expect(executeScript).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { tabId: 42 },
        world: 'ISOLATED',
        injectImmediately: true,
        func: prepareChromeTranslatorInPage,
        args: [CONTENT_TRANSLATOR_GLOBAL_KEY],
      }),
    );
    await expect(preparation).resolves.toEqual({ ok: true });
  });

  it('prepares once during the action gesture and reuses it across scheduler batches', async () => {
    const { ctor, translator } = installTranslator('downloadable');

    await expect(prepareChromeTranslatorInPage(CONTENT_TRANSLATOR_GLOBAL_KEY)).resolves.toEqual({
      ok: true,
    });
    await expect(
      contentTranslateSegments(
        [
          { id: 'a', text: 'Hello' },
          { id: 'b', text: 'World' },
        ],
        new AbortController().signal,
      ),
    ).resolves.toEqual([
      { id: 'a', text: 'translated:Hello' },
      { id: 'b', text: 'translated:World' },
    ]);
    await expect(
      contentTranslateSegments([{ id: 'c', text: 'Again' }], new AbortController().signal),
    ).resolves.toEqual([{ id: 'c', text: 'translated:Again' }]);
    expect(ctor.create).toHaveBeenCalledWith({
      sourceLanguage: 'en',
      targetLanguage: 'zh',
    });
    expect(ctor.create).toHaveBeenCalledOnce();
    expect(translator.destroy).not.toHaveBeenCalled();
  });
});
