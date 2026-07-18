import { chromium, type BrowserContext, type Page } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { defaultSettings } from '../../../src/shared/defaults';
import { STORAGE_KEYS } from '../../../src/shared/constants';
import type { AppSettings, ProviderId } from '../../../src/shared/types';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const EXTENSION_PATH = path.resolve(__dirname, '../../../.output/chrome-mv3');
export const FIXTURE_ORIGIN = process.env.E2E_FIXTURE_ORIGIN ?? 'http://127.0.0.1:5173';

export function assertExtensionBuilt(): void {
  if (!existsSync(path.join(EXTENSION_PATH, 'manifest.json'))) {
    throw new Error(
      `Extension not built at ${EXTENSION_PATH}. Run \`pnpm build\` before e2e extension tests.`,
    );
  }
}

export interface LaunchExtensionResult {
  context: BrowserContext;
  extensionId: string;
  userDataDir: string;
  close: () => Promise<void>;
}

/**
 * Launch a browser with the unpacked extension.
 *
 * Note: Google Chrome ≥137 removed `--load-extension` (fully broken on 150).
 * Default to Playwright's bundled Chromium (Chrome for Testing), which still supports it.
 * Prerequisite: `pnpm exec playwright install chromium`
 */
export async function launchExtension(): Promise<LaunchExtensionResult> {
  assertExtensionBuilt();

  const extensionPath = EXTENSION_PATH;
  const userDataDir = mkdtempSync(path.join(tmpdir(), 'ft-e2e-'));

  const useSystemChrome = process.env.E2E_USE_SYSTEM_CHROME === '1';
  const chromePath =
    process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

  const context = await chromium.launchPersistentContext(userDataDir, {
    ...(useSystemChrome && existsSync(chromePath)
      ? {
          executablePath: chromePath,
          args: [
            '--disable-features=DisableLoadExtensionCommandLineSwitch',
            `--disable-extensions-except=${extensionPath}`,
            `--load-extension=${extensionPath}`,
          ],
        }
      : {
          args: [
            `--disable-extensions-except=${extensionPath}`,
            `--load-extension=${extensionPath}`,
          ],
        }),
    headless: false,
    ignoreDefaultArgs: ['--disable-extensions'],
    viewport: { width: 1100, height: 800 },
  });

  const close = async () => {
    await context.close().catch(() => {});
    try {
      rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  };

  try {
    // Close options page if opened (should not auto-open on install anymore)
    for (const page of context.pages()) {
      if (page.url().includes('options.html')) {
        await page.close().catch(() => {});
      }
    }

    const extensionId = await resolveExtensionId(context);
    return { context, extensionId, userDataDir, close };
  } catch (e) {
    await close();
    throw e;
  }
}

async function resolveExtensionId(context: BrowserContext): Promise<string> {
  const deadline = Date.now() + 25_000;
  let lastHint = '';

  while (Date.now() < deadline) {
    for (const sw of context.serviceWorkers()) {
      const m = sw.url().match(/^chrome-extension:\/\/([a-p]{32})\//);
      if (!m) continue;
      const id = m[1]!;
      lastHint = sw.url();
      if (await canOpenOptions(context, id)) return id;
    }

    for (const page of context.backgroundPages()) {
      const m = page.url().match(/^chrome-extension:\/\/([a-p]{32})\//);
      if (!m) continue;
      const id = m[1]!;
      lastHint = page.url();
      if (await canOpenOptions(context, id)) return id;
    }

    try {
      const page = context.pages()[0] || (await context.newPage());
      const client = await context.newCDPSession(page);
      const { targetInfos } = await client.send('Target.getTargets');
      lastHint = targetInfos.map((t) => `${t.type}:${t.url}`).join(';').slice(0, 400);
      for (const t of targetInfos) {
        const m = String(t.url || '').match(/chrome-extension:\/\/([a-p]{32})/);
        if (!m) continue;
        const id = m[1]!;
        if (await canOpenOptions(context, id)) return id;
      }
    } catch {
      // ignore
    }

    await new Promise((r) => setTimeout(r, 250));
  }

  throw new Error(
    `Could not resolve FlowTranslate extension id. hint=${lastHint} path=${EXTENSION_PATH}. ` +
      `If using system Chrome ≥137, use Playwright Chromium: pnpm exec playwright install chromium`,
  );
}

async function canOpenOptions(context: BrowserContext, extensionId: string): Promise<boolean> {
  const page = await context.newPage();
  try {
    const resp = await page.goto(`chrome-extension://${extensionId}/options.html`, {
      waitUntil: 'domcontentloaded',
      timeout: 5_000,
    });
    if (!resp || !resp.ok()) return false;
    await page.waitForSelector('#root, .ft-options', { timeout: 5_000 }).catch(() => {});
    const ok = await page.evaluate(() => {
      const text = document.body?.innerText ?? '';
      const html = document.body?.innerHTML ?? '';
      return (
        text.includes('FlowTranslate') ||
        text.includes('设置') ||
        text.includes('Settings') ||
        text.includes('Loading') ||
        text.includes('加载') ||
        html.includes('ft-options') ||
        !!document.getElementById('root')
      );
    });
    return ok;
  } catch {
    return false;
  } finally {
    await page.close().catch(() => {});
  }
}

function buildSettings(
  patch: Partial<AppSettings> & { deeplApiKey?: string; provider?: string },
): AppSettings {
  const base = defaultSettings();
  const settings: AppSettings = {
    schemaVersion: 2,
    providerId: base.providerId,
    providers: {
      deepl: { apiKey: base.providers.deepl?.apiKey ?? '' },
    },
  };

  if (patch.provider) {
    settings.providerId = patch.provider as ProviderId;
  } else if (patch.providerId) {
    settings.providerId = patch.providerId;
  }

  if (patch.deeplApiKey) {
    settings.providerId = (patch.provider as ProviderId) ?? 'deepl';
    settings.providers = { deepl: { apiKey: patch.deeplApiKey } };
  } else if (patch.providers?.deepl?.apiKey != null) {
    settings.providers = { deepl: { apiKey: patch.providers.deepl.apiKey } };
  }

  return settings;
}

/** Write settings via the options page (storage + SAVE_SETTINGS message). */
export async function seedSettingsViaOptions(
  context: BrowserContext,
  extensionId: string,
  patch: Partial<AppSettings> & { deeplApiKey?: string; provider?: string },
): Promise<AppSettings> {
  const settings = buildSettings(patch);
  const page = await context.newPage();
  try {
    await page.goto(`chrome-extension://${extensionId}/options.html`, {
      waitUntil: 'domcontentloaded',
    });
    const result = await page.evaluate(
      async ({ key, value }) => {
        await chrome.storage.local.set({ [key]: value });
        return await chrome.runtime.sendMessage({ type: 'FT:SAVE_SETTINGS', settings: value });
      },
      { key: STORAGE_KEYS.settings, value: settings },
    );
    if (result && typeof result === 'object' && 'ok' in result && result.ok === false) {
      throw new Error(`SAVE_SETTINGS failed: ${JSON.stringify(result)}`);
    }
  } finally {
    await page.close().catch(() => {});
  }
  return settings;
}

export async function openFixture(context: BrowserContext, name: string): Promise<Page> {
  const page = await context.newPage();
  const url = `${FIXTURE_ORIGIN}/${name.replace(/^\//, '')}`;
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  // Content script may inject on idle; wait briefly for ready marker
  await page.waitForSelector('html[data-ft-content-ready="1"]', { timeout: 20_000 }).catch(() => {
    // On-demand inject path: START will inject; continue
  });
  return page;
}

export async function findTabId(
  context: BrowserContext,
  extensionId: string,
  urlPart: string,
): Promise<number> {
  const page = await context.newPage();
  try {
    await page.goto(`chrome-extension://${extensionId}/options.html`, {
      waitUntil: 'domcontentloaded',
    });
    const tabId = await page.evaluate(async (part) => {
      const tabs = await chrome.tabs.query({});
      const tab = tabs.find((t) => (t.url ?? '').includes(part));
      return tab?.id ?? null;
    }, urlPart);
    if (tabId == null) throw new Error(`No tab found containing url part: ${urlPart}`);
    return tabId;
  } finally {
    await page.close().catch(() => {});
  }
}

export async function startTranslationFromUi(
  context: BrowserContext,
  extensionId: string,
  tabId: number,
): Promise<void> {
  const page = await context.newPage();
  try {
    await page.goto(`chrome-extension://${extensionId}/options.html`, {
      waitUntil: 'domcontentloaded',
    });
    const result = await page.evaluate(async (tid) => {
      return await chrome.runtime.sendMessage({ type: 'FT:START_FROM_UI', tabId: tid });
    }, tabId);
    if (result && typeof result === 'object' && 'ok' in result && result.ok === false) {
      throw new Error(`START_FROM_UI failed: ${JSON.stringify(result)}`);
    }
  } finally {
    await page.close().catch(() => {});
  }
}

export async function getJobStatus(
  context: BrowserContext,
  extensionId: string,
  tabId: number,
): Promise<{
  state?: string;
  progress?: { done: number; total: number; failed: number };
  lastError?: string;
} | null> {
  const page = await context.newPage();
  try {
    await page.goto(`chrome-extension://${extensionId}/options.html`, {
      waitUntil: 'domcontentloaded',
    });
    const res = await page.evaluate(async (tid) => {
      return await chrome.runtime.sendMessage({ type: 'FT:GET_STATUS', tabId: tid });
    }, tabId);
    return (res as { status?: unknown })?.status as {
      state?: string;
      progress?: { done: number; total: number; failed: number };
      lastError?: string;
    } | null;
  } finally {
    await page.close().catch(() => {});
  }
}

export async function waitForTranslated(
  page: Page,
  opts: { minBlocks?: number; timeout?: number; expectPseudo?: boolean } = {},
): Promise<void> {
  const minBlocks = opts.minBlocks ?? 1;
  const timeout = opts.timeout ?? 60_000;
  await page.waitForFunction(
    ({ min, pseudo }) => {
      const nodes = document.querySelectorAll('[data-ft-state="translated"]');
      if (nodes.length < min) return false;
      if (pseudo) {
        return (document.body.innerText || '').includes('[tr]');
      }
      const text = document.body.innerText || '';
      const cjk = text.match(/[\u4e00-\u9fff]/g);
      return !!cjk && cjk.length >= 8;
    },
    { min: minBlocks, pseudo: !!opts.expectPseudo },
    { timeout },
  );
}
