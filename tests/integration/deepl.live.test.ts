/**
 * DeepL live credential integration (requires network + DEEPL_API_KEY).
 *
 * Usage:
 *   # Set DEEPL_API_KEY=xxxx:fx in .env
 *   pnpm test:live
 *
 * Skips the whole file when no key is present, so default CI `pnpm test` is unaffected.
 */
import { describe, expect, it } from 'vitest';
import { DeepLProvider } from '@/providers/deepl';
import { checkResultIntegrity } from '@/security/validation';
import { placeholderToken } from '@/shared/util';
import { deeplApiKey } from '../helpers/load-env';
import type { Segment } from '@/shared/types';

const apiKey = deeplApiKey();

describe.skipIf(!apiKey)('DeepL live credentials', () => {
  it('translates a short English sentence to Chinese', async () => {
    const provider = new DeepLProvider({ apiKey: apiKey! });
    const result = await provider.translate(
      {
        requestId: 'live-hello',
        sourceLang: 'en',
        targetLang: 'zh-CN',
        provider: 'deepl',
        segments: [{ id: 's1', text: 'Hello, world. This is a translation smoke test.' }],
      },
      AbortSignal.timeout(30_000),
    );
    expect(result.results).toHaveLength(1);
    const text = result.results[0]!.text;
    expect(text.length).toBeGreaterThan(0);
    expect(/[\u4e00-\u9fff]/.test(text)).toBe(true);
  }, 45_000);

  it('preserves placeholder tokens in the response', async () => {
    const token = placeholderToken('P0');
    const segment: Segment = {
      id: 's-ph',
      blockId: 'b1',
      text: `Open the ${token} documentation to continue.`,
      raw: 'Open the docs documentation to continue.',
      priority: 0,
      placeholders: [{ id: 'P0', token, original: 'docs', kind: 'link' }],
    };
    const provider = new DeepLProvider({ apiKey: apiKey! });
    const result = await provider.translate(
      {
        requestId: 'live-ph',
        sourceLang: 'en',
        targetLang: 'zh-CN',
        provider: 'deepl',
        segments: [{ id: segment.id, text: segment.text }],
      },
      AbortSignal.timeout(30_000),
    );
    const out = result.results[0]!;
    expect(out.text).toContain(token);
    expect(checkResultIntegrity(out, segment).ok).toBe(true);
  }, 45_000);

  it('classifies invalid keys as auth errors', async () => {
    const provider = new DeepLProvider({ apiKey: 'invalid-key-for-test:fx' });
    await expect(
      provider.translate(
        {
          requestId: 'live-bad',
          sourceLang: 'en',
          targetLang: 'zh-CN',
          provider: 'deepl',
          segments: [{ id: 't', text: 'Hello' }],
        },
        AbortSignal.timeout(30_000),
      ),
    ).rejects.toMatchObject({
      providerError: { kind: 'auth', retryable: false },
    });
  }, 45_000);
});
