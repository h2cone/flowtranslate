// Job manager: background core coordinating per-tab state machines, schedulers,
// providers, and message dispatch.
// - One job = one TranslationProvider (no candidate routing).
// - Action click: translate ↔ restore.
// - Content scripts never see API keys; cross-origin requests are background-only via allowlist.

import { createProvider } from '@/providers/registry';
import type { TranslationProvider } from '@/providers/types';
import { Scheduler, type SchedulerCallbacks } from '@/jobs/scheduler';
import { TabJob } from '@/jobs/state-machine';
import { ledgerLoad, ledgerPrune } from '@/jobs/ledger';
import { ensureMigratedSettings, lockStorageAccess, onSettingsChange } from '@/shared/settings';
import { MSG } from '@/shared/messages';
import type {
  AppSettings,
  JobState,
  JobStatus,
  ProviderError,
  Segment,
  SegmentError,
  SegmentResult,
} from '@/shared/types';
import type { RuntimeMessage } from '@/shared/messages';
import type { LocalTranslatorPreparationResult } from '@/providers/chrome-translator';

export type LocalTranslatorPreparation = () => Promise<LocalTranslatorPreparationResult>;

interface TabEntry {
  job: TabJob;
  scheduler: Scheduler;
  provider: TranslationProvider;
  abort: AbortController;
  running: boolean;
  /** Page currently showing translations (for toggle restore). */
  translated: boolean;
}

export class JobManager {
  private tabs = new Map<number, TabEntry>();
  private settings!: AppSettings;
  private ready = false;

  async init(): Promise<void> {
    this.settings = await ensureMigratedSettings();
    await lockStorageAccess();
    void ledgerPrune(7 * 24 * 60 * 60 * 1000);
    onSettingsChange((s) => this.applySettings(s));
    this.ready = true;
  }

  getSettings(): AppSettings {
    return this.settings;
  }

  applySettings(settings: AppSettings): void {
    this.settings = settings;
  }

  /** Content script ready (after on-demand inject). No auto-translate. */
  async onContentReady(_tabId: number, url: string): Promise<void> {
    if (!this.isTranslatableUrl(url)) return;
  }

  /**
   * Toolbar / Alt+T toggle:
   * - If page is translating or translated → restore original
   * - If error with unfinished → retry unfinished only
   * - Else → start translation
   */
  async toggleTranslation(
    tabId: number,
    url: string,
    prepareLocalTranslator?: LocalTranslatorPreparation,
  ): Promise<void> {
    if (!this.isTranslatableUrl(url)) {
      await this.setBadge(tabId, 'error');
      await this.sendToContent(tabId, {
        type: MSG.SHOW_ERROR,
        tabId,
        message: '此页面无法翻译（仅支持普通 http/https 网页）',
      });
      return;
    }

    const entry = this.tabs.get(tabId);
    const status = entry?.job.toStatus();

    // Restore when translated or still translating
    if (
      entry &&
      (entry.translated || status?.state === 'translating' || status?.state === 'translated')
    ) {
      await this.restore(tabId);
      return;
    }

    // Partial failure: retry unfinished only
    if (entry && status?.state === 'error' && entry.job.failedCount() > 0) {
      const preparation = this.beginLocalTranslatorPreparation(prepareLocalTranslator);
      if (preparation && !(await this.awaitLocalTranslatorPreparation(tabId, entry, preparation))) {
        return;
      }
      const n = entry.job.retryFailed();
      if (n > 0) {
        entry.job.transition('translating');
        entry.abort = new AbortController();
        this.ensureRunning(tabId, entry);
        await this.setBadge(tabId, 'translating');
        this.broadcastStatus(tabId, entry.job.toStatus());
        return;
      }
    }

    // Invoke before the first await so chrome.scripting.executeScript inherits
    // the toolbar/keyboard action's transient user activation.
    const preparation = this.beginLocalTranslatorPreparation(prepareLocalTranslator);
    await this.startTranslation(tabId, url, preparation);
  }

  /** Start translation: inject content, extract, enqueue. */
  async startTranslation(
    tabId: number,
    url: string,
    localPreparation?: Promise<LocalTranslatorPreparationResult>,
  ): Promise<void> {
    if (!this.isTranslatableUrl(url)) return;
    await this.cancelInternal(tabId, /* keepLedger */ false);

    const { provider, emptyReason } = createProvider(this.settings, { tabId });

    if (!provider) {
      await this.setBadge(tabId, 'error');
      this.broadcastStatus(tabId, {
        tabId,
        state: 'error',
        url,
        provider: this.settings.providerId,
        progress: { total: 0, done: 0, failed: 0, pending: 0 },
        lastError: emptyReason ?? '无可用翻译供应商',
        updatedAt: Date.now(),
      });
      await this.ensureContentScript(tabId);
      await this.sendToContent(tabId, {
        type: MSG.SHOW_ERROR,
        tabId,
        message: emptyReason ?? '无可用翻译供应商',
      });
      return;
    }

    const entry = this.createEntry(tabId, url, provider);
    entry.job.transition('translating');
    await this.setBadge(tabId, 'translating');
    this.broadcastStatus(tabId, entry.job.toStatus());

    if (
      localPreparation &&
      !(await this.awaitLocalTranslatorPreparation(tabId, entry, localPreparation))
    ) {
      return;
    }

    const injected = await this.ensureContentScript(tabId);
    if (!injected) {
      entry.job.transition('error');
      entry.job.lastError = '无法注入内容脚本';
      await this.setBadge(tabId, 'error');
      this.broadcastStatus(tabId, entry.job.toStatus());
      return;
    }

    await this.sendToContent(tabId, {
      type: MSG.START,
      tabId,
      url,
      providerId: provider.id,
    });
  }

  async restore(tabId: number): Promise<void> {
    await this.cancelInternal(tabId, false);
    await this.sendToContent(tabId, { type: MSG.STOP, tabId });
    await this.setBadge(tabId, 'idle');
    this.broadcastStatus(tabId, {
      tabId,
      state: 'idle',
      url: '',
      provider: this.settings.providerId,
      progress: { total: 0, done: 0, failed: 0, pending: 0 },
      updatedAt: Date.now(),
    });
  }

  /** Content script enqueued segments. */
  async onEnqueue(tabId: number, url: string, segments: Segment[]): Promise<void> {
    let entry = this.tabs.get(tabId);
    if (!entry) {
      // Rebuild after SW recycle
      const { provider } = createProvider(this.settings, { tabId });
      if (!provider) return;
      const ledger = await ledgerLoad(tabId);
      entry = this.createEntry(tabId, url, provider);
      if (ledger && ledger.url === url) {
        entry.job.restoreFromLedger(ledger);
      }
      entry.job.transition('translating');
    }
    entry.job.url = url;
    entry.job.enqueue(segments);
    if (entry.job.state === 'idle') entry.job.transition('translating');
    this.broadcastStatus(tabId, entry.job.toStatus());
    this.ensureRunning(tabId, entry);
  }

  bumpPriority(tabId: number, ids: string[], priority: 0 | 1): void {
    const entry = this.tabs.get(tabId);
    if (entry) entry.job.setPriority(ids, priority);
  }

  getStatus(tabId: number): JobStatus | null {
    const entry = this.tabs.get(tabId);
    return entry ? entry.job.toStatus() : null;
  }

  async disposeTab(tabId: number): Promise<void> {
    await this.cancelInternal(tabId, true);
    try {
      await chrome.action.setBadgeText({ tabId, text: '' });
    } catch {
      // ignore
    }
  }

  private createEntry(tabId: number, url: string, provider: TranslationProvider): TabEntry {
    const job = new TabJob({
      tabId,
      url,
      provider: provider.id,
      sourceLang: 'en',
      targetLang: 'zh-CN',
    });
    const callbacks: SchedulerCallbacks = {
      onResult: (t, results) => this.handleResults(t, results),
      onError: (t, errors) => this.handleErrors(t, errors),
      onProgress: (t, j) => {
        this.broadcastStatus(t, j.toStatus());
        void this.updateProgressTitle(t, j);
      },
      onStateChange: (t, j) => {
        this.broadcastStatus(t, j.toStatus());
        void this.syncBadgeFromJob(t, j.state, j);
      },
    };
    const scheduler = new Scheduler(provider, callbacks);
    const abort = new AbortController();
    const entry: TabEntry = {
      job,
      scheduler,
      provider,
      abort,
      running: false,
      translated: false,
    };
    this.tabs.set(tabId, entry);
    return entry;
  }

  private beginLocalTranslatorPreparation(
    prepare?: LocalTranslatorPreparation,
  ): Promise<LocalTranslatorPreparationResult> | undefined {
    const providerId = this.settings.providerId;
    if (!prepare || (providerId !== 'chrome-translator' && providerId !== 'flowtranslate-free')) {
      return undefined;
    }
    try {
      return prepare();
    } catch (error) {
      return Promise.resolve({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async awaitLocalTranslatorPreparation(
    tabId: number,
    entry: TabEntry,
    preparation: Promise<LocalTranslatorPreparationResult>,
  ): Promise<boolean> {
    try {
      await chrome.action.setTitle({
        tabId,
        title: 'FlowTranslate · 正在准备本地语言包…',
      });
    } catch {
      // Tab may have closed while preparation was starting.
    }

    let result: LocalTranslatorPreparationResult;
    try {
      result = await preparation;
    } catch (error) {
      result = {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }

    // A second action click may have restored/cancelled this job while Chrome
    // was downloading the language pack.
    if (this.tabs.get(tabId) !== entry || entry.abort.signal.aborted) return false;
    if (result.ok) return true;

    const message = result.error || 'Chrome 本地翻译初始化失败，请重试';
    entry.job.lastError = message;
    if (entry.job.state !== 'error') entry.job.transition('error');
    await this.setBadge(tabId, 'error');
    await this.updateProgressTitle(tabId, entry.job);
    this.broadcastStatus(tabId, entry.job.toStatus());
    await this.ensureContentScript(tabId);
    await this.sendToContent(tabId, {
      type: MSG.SHOW_ERROR,
      tabId,
      message,
    });
    return false;
  }

  private ensureRunning(tabId: number, entry: TabEntry): void {
    if (entry.running) return;
    if (!entry.job.hasPending()) return;
    entry.running = true;
    void entry.scheduler
      .run(entry.job, entry.abort.signal)
      .catch((e) => console.warn('scheduler run error', e))
      .finally(() => {
        entry.running = false;
        // A later extraction slice can enqueue between the worker's final empty-queue check and
        // this callback. Re-check here so those segments are never stranded.
        if (!entry.abort.signal.aborted && entry.job.hasPending()) {
          this.ensureRunning(tabId, entry);
        }
      });
  }

  private handleResults(tabId: number, results: SegmentResult[]): void {
    if (results.length === 0) return;
    const entry = this.tabs.get(tabId);
    if (entry) entry.translated = true;
    void this.sendToContent(tabId, {
      type: MSG.APPLY_RESULTS,
      tabId,
      results,
      errors: [],
    });
    if (entry) this.broadcastStatus(tabId, entry.job.toStatus());
  }

  private handleErrors(tabId: number, errors: SegmentError[]): void {
    if (errors.length === 0) return;
    void this.sendToContent(tabId, {
      type: MSG.APPLY_RESULTS,
      tabId,
      results: [],
      errors,
    });
    const entry = this.tabs.get(tabId);
    if (entry?.job.lastError) {
      void this.sendToContent(tabId, {
        type: MSG.SHOW_ERROR,
        tabId,
        message: entry.job.lastError,
      });
    }
  }

  private async cancelInternal(tabId: number, keepLedger: boolean): Promise<void> {
    const entry = this.tabs.get(tabId);
    if (!entry) return;
    entry.abort.abort();
    if (!keepLedger) await entry.job.clearLedger();
    this.tabs.delete(tabId);
  }

  private broadcastStatus(tabId: number, status: JobStatus): void {
    try {
      void chrome.runtime.sendMessage({ type: MSG.STATUS, status }).catch(() => {});
    } catch {
      // ignore
    }
    void this.sendToContent(tabId, { type: MSG.STATUS, tabId, status });
  }

  private async sendToContent(tabId: number, message: RuntimeMessage): Promise<void> {
    try {
      await chrome.tabs.sendMessage(tabId, message);
    } catch {
      // Content script not loaded or page not injectable
    }
  }

  /**
   * Ensure content script is present. Prefer ping; fall back to scripting.executeScript.
   * Content entry may still be manifest-registered for reliability.
   */
  async ensureContentScript(tabId: number): Promise<boolean> {
    try {
      await chrome.tabs.sendMessage(tabId, { type: MSG.PING, tabId });
      return true;
    } catch {
      // not injected yet
    }
    const candidates = [
      'content-scripts/content.js',
      '/content-scripts/content.js',
      'content-scripts/index.js',
    ];
    for (const file of candidates) {
      try {
        await chrome.scripting.executeScript({
          target: { tabId },
          files: [file],
        });
        await new Promise((r) => setTimeout(r, 40));
        await chrome.tabs.sendMessage(tabId, { type: MSG.PING, tabId });
        return true;
      } catch {
        // try next path
      }
    }
    // Last resort: wait briefly for manifest-registered content script
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 50));
      try {
        await chrome.tabs.sendMessage(tabId, { type: MSG.PING, tabId });
        return true;
      } catch {
        // continue
      }
    }
    return false;
  }

  private isTranslatableUrl(url: string): boolean {
    if (!url) return false;
    if (!/^https?:\/\//.test(url)) return false;
    if (url.startsWith('https://chrome.google.com/webstore')) return false;
    if (url.startsWith('https://chromewebstore.google.com')) return false;
    return true;
  }

  private async setBadge(
    tabId: number,
    state: 'idle' | 'translating' | 'translated' | 'error',
  ): Promise<void> {
    try {
      if (state === 'idle') {
        await chrome.action.setBadgeText({ tabId, text: '' });
        return;
      }
      const text = state === 'translating' ? '…' : state === 'translated' ? '中' : '!';
      const color =
        state === 'translating' ? '#3b82f6' : state === 'translated' ? '#16a34a' : '#dc2626';
      await chrome.action.setBadgeBackgroundColor({ tabId, color });
      await chrome.action.setBadgeText({ tabId, text });
      if (state === 'translated') {
        setTimeout(() => {
          void chrome.action.setBadgeBackgroundColor({ tabId, color: '#86efac' }).catch(() => {});
        }, 2000);
      }
    } catch {
      // ignore
    }
  }

  private async syncBadgeFromJob(tabId: number, state: JobState, job: TabJob): Promise<void> {
    if (state === 'translated') {
      await this.setBadge(tabId, 'translated');
    } else if (state === 'error') {
      await this.setBadge(tabId, 'error');
    } else if (state === 'translating') {
      await this.setBadge(tabId, 'translating');
    } else {
      await this.setBadge(tabId, 'idle');
    }
    void this.updateProgressTitle(tabId, job);
  }

  private async updateProgressTitle(tabId: number, job: TabJob): Promise<void> {
    try {
      const p = job.progress();
      if (p.total > 0 && job.state === 'translating') {
        const pct = Math.round((p.done / p.total) * 100);
        await chrome.action.setTitle({
          tabId,
          title: `FlowTranslate · 已翻译 ${pct}%`,
        });
      } else if (job.state === 'translated') {
        await chrome.action.setTitle({ tabId, title: 'FlowTranslate · 已完成（再点恢复原文）' });
      } else if (job.state === 'error') {
        await chrome.action.setTitle({
          tabId,
          title: `FlowTranslate · 失败${job.lastError ? ': ' + job.lastError : ''}`,
        });
      } else {
        await chrome.action.setTitle({
          tabId,
          title: 'FlowTranslate: 翻译此页 (Alt+T)',
        });
      }
    } catch {
      // ignore
    }
  }

  /** Test provider from settings page. */
  async testProvider(
    providerId: string,
    apiKey?: string,
  ): Promise<{ ok: boolean; latencyMs?: number; message?: string; error?: ProviderError }> {
    if (providerId === 'deepl') {
      const key = apiKey ?? this.settings.providers.deepl?.apiKey ?? '';
      if (!key) return { ok: false, message: '缺少 API Key' };
      const { DeepLProvider } = await import('@/providers/deepl');
      const p = new DeepLProvider({ apiKey: key });
      if (p.test) return await p.test();
    }
    if (providerId === 'flowtranslate-free') {
      const p = createProvider({ ...this.settings, providerId: 'flowtranslate-free' }, {}).provider;
      if (p?.test) return await p.test();
    }
    if (providerId === 'chrome-translator') {
      const { isChromeTranslatorAvailable } = await import('@/providers/registry');
      const ok = await isChromeTranslatorAvailable();
      return {
        ok,
        message: ok ? '本地翻译可用' : '当前环境不可用（需 Chrome 语言包）',
      };
    }
    return { ok: false, message: '不支持的供应商' };
  }
}
