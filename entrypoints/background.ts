// FlowTranslate background Service Worker.
// - Toolbar click / Alt+T: toggle translate ↔ restore (same behavior).
// - Badge: idle / translating(…) / translated(中) / error(!).
// - No install → options, no side panel, no reading-mode shortcut.

import { JobManager } from '@/jobs/manager';
import { MSG, isRuntimeMessage, type RuntimeMessage } from '@/shared/messages';
import { validateMessage } from '@/security/validation';
import { saveSettings } from '@/shared/settings';
import { prepareChromeTranslatorForTab } from '@/providers/chrome-translator';

export default defineBackground({
  type: 'module',
  async main() {
    const manager = new JobManager();
    await manager.init();

    // Toolbar click: translate / restore (no side panel)
    chrome.action.onClicked.addListener((tab) => {
      if (!tab.id || !tab.url) return;
      // The preparation callback is invoked synchronously by toggleTranslation,
      // before any await can consume the action's user gesture.
      void manager.toggleTranslation(tab.id, tab.url, () => prepareChromeTranslatorForTab(tab.id!));
    });

    // Message routing
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!isRuntimeMessage(msg)) return false;
      const valid = validateMessage(msg);
      if (!valid) return false;
      const tabId = msg.tabId ?? sender.tab?.id ?? -1;
      void handle(manager, valid, tabId, sendResponse);
      return true;
    });

    chrome.tabs.onRemoved.addListener((tabId) => {
      void manager.disposeTab(tabId);
    });

    // SPA navigation: abort old job; content re-starts only on user click
    chrome.tabs.onUpdated.addListener((tabId, change) => {
      if (change.url) {
        void manager.restore(tabId);
      }
    });
  },
});

async function handle(
  manager: JobManager,
  msg: RuntimeMessage,
  tabId: number,
  sendResponse: (r: unknown) => void,
): Promise<void> {
  try {
    switch (msg.type) {
      case MSG.CONTENT_READY:
        if (tabId >= 0) await manager.onContentReady(tabId, msg.url);
        sendResponse({ ok: true });
        break;
      case MSG.ENQUEUE:
        if (tabId >= 0) await manager.onEnqueue(tabId, msg.url, msg.segments);
        sendResponse({ ok: true });
        break;
      case MSG.RESTORE:
        if (tabId >= 0) await manager.restore(tabId);
        sendResponse({ ok: true });
        break;
      case MSG.BUMP_PRIORITY:
        manager.bumpPriority(tabId, msg.ids, msg.priority);
        sendResponse({ ok: true });
        break;
      case MSG.START_FROM_UI: {
        const url = (await getUrl(msg.tabId)) ?? '';
        await manager.startTranslation(msg.tabId, url);
        sendResponse({ ok: true, tabId: msg.tabId, url });
        break;
      }
      case MSG.GET_STATUS: {
        const t = msg.tabId ?? (await getActiveTabId());
        const status = t != null ? manager.getStatus(t) : null;
        sendResponse({ type: MSG.STATUS, status });
        break;
      }
      case MSG.GET_SETTINGS: {
        sendResponse({ ok: true, settings: manager.getSettings() });
        break;
      }
      case MSG.SAVE_SETTINGS: {
        await saveSettings(msg.settings);
        manager.applySettings(msg.settings);
        sendResponse({ type: MSG.SETTINGS_SAVED, ok: true });
        break;
      }
      case MSG.TEST_PROVIDER: {
        const result = await manager.testProvider(msg.providerId, msg.apiKey);
        sendResponse({
          type: MSG.TEST_PROVIDER_RESULT,
          ok: result.ok,
          latencyMs: result.latencyMs,
          message: result.message,
          error: result.error,
        });
        break;
      }
      default:
        sendResponse({ ok: true, ignored: true });
        break;
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    sendResponse({ ok: false, error: message });
  }
}

async function getActiveTabId(): Promise<number | null> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab?.id ?? null;
}

async function getUrl(tabId: number): Promise<string | null> {
  try {
    const tab = await chrome.tabs.get(tabId);
    return tab.url ?? null;
  } catch {
    return null;
  }
}
