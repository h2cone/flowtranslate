import { test, expect } from '@playwright/test';
import {
  launchExtension,
  seedSettingsViaOptions,
  openFixture,
  findTabId,
  startTranslationFromUi,
  waitForTranslated,
  getJobStatus,
} from './helpers/extension';
import { deeplApiKey } from '../helpers/load-env';

/**
 * Full loop: load unpacked extension → seed settings → open fixture → start translation → assert write-back.
 *
 * Run:
 *   pnpm build
 *   pnpm test:e2e:ext
 *
 * DeepL live path (optional):
 *   Put DEEPL_API_KEY=...:fx in .env
 *   pnpm test:e2e:ext
 */

test.describe.configure({ mode: 'serial' });

test.describe('extension full loop', () => {
  test('offline provider translates fixture via real content script', async () => {
    const session = await launchExtension();
    try {
      const { context, extensionId } = session;
      await seedSettingsViaOptions(context, extensionId, { provider: 'offline' });

      const page = await openFixture(context, 'tech-doc.html');
      const tabId = await findTabId(context, extensionId, 'tech-doc.html');

      await startTranslationFromUi(context, extensionId, tabId);
      await waitForTranslated(page, { minBlocks: 2, expectPseudo: true, timeout: 45_000 });

      // Code blocks must not be rewritten
      const preText = await page.locator('pre').innerText();
      expect(preText).toContain('pnpm install');
      expect(preText).not.toContain('[tr]');

      // Link structure must remain
      await expect(page.locator('a[href*="example.com"]')).toHaveCount(2);
      await expect(page.locator('#linked-headline')).toContainText('[tr]');
      await expect(page.locator('#linked-headline')).toHaveAttribute('href', '/migration-guide');
      await expect(page.locator('#literal-url')).toHaveText('example.com');

      // Job should reach translated (or at least make progress)
      await expect
        .poll(async () => {
          const status = await getJobStatus(context, extensionId, tabId);
          return status?.state;
        }, { timeout: 30_000 })
        .toMatch(/translated|translating/);

      const status = await getJobStatus(context, extensionId, tabId);
      expect((status?.progress?.done ?? 0) + (status?.progress?.failed ?? 0)).toBeGreaterThan(0);
    } finally {
      await session.close();
    }
  });

  test('DeepL live translates fixture when DEEPL_API_KEY is set', async () => {
    const key = deeplApiKey();
    test.skip(!key, 'Set DEEPL_API_KEY in .env to run DeepL e2e');

    const session = await launchExtension();
    try {
      const { context, extensionId } = session;
      await seedSettingsViaOptions(context, extensionId, { provider: 'deepl', deeplApiKey: key });

      const page = await openFixture(context, 'news.html');
      const tabId = await findTabId(context, extensionId, 'news.html');

      await startTranslationFromUi(context, extensionId, tabId);
      await waitForTranslated(page, { minBlocks: 1, expectPseudo: false, timeout: 90_000 });

      const h1 = await page.locator('h1').innerText();
      expect(/[\u4e00-\u9fff]/.test(h1)).toBe(true);

      await expect
        .poll(async () => {
          const status = await getJobStatus(context, extensionId, tabId);
          if (status?.state === 'failed') {
            throw new Error(`DeepL job failed: ${status.lastError ?? 'unknown'}`);
          }
          return status?.state;
        }, { timeout: 90_000 })
        .toBe('translated');

      const status = await getJobStatus(context, extensionId, tabId);
      expect(status?.progress?.done ?? 0).toBeGreaterThan(0);
      expect(status?.lastError).toBeFalsy();
    } finally {
      await session.close();
    }
  });
});
