// FlowTranslate content script (on-demand / manifest).
// - Two-phase extract: viewport first, then idle remaining.
// - MutationObserver only scans added roots (100–200ms merge).
// - textContent writeback; full-page restore; one-shot error toast.
// - Never touches API keys.

import {
  createBlockScanSession,
  extractFromRoots,
  filterTranslatable,
} from '@/extraction/extractor';
import { observePriority, splitViewportBlocks } from '@/extraction/priority';
import { blocksToSegments, segmentIdFor } from '@/segmentation/segmenter';
import { TranslationRenderer } from '@/rendering/writer';
import {
  contentPrepareTranslator,
  contentProbeTranslator,
  contentTranslateSegments,
} from '@/providers/chrome-translator';
import { debounce, isMostlyEnglish } from '@/shared/util';
import { DOM, EXTRACT_BUDGET_MS, MUTATION_DEBOUNCE_MS } from '@/shared/constants';
import { MSG, type RuntimeMessage, isRuntimeMessage } from '@/shared/messages';
import type { Block } from '@/extraction/types';
import type { BlockScanSession } from '@/extraction/extractor';
import type { ProviderError, Segment, SegmentPriority } from '@/shared/types';

export default defineContentScript({
  matches: ['http://*/*', 'https://*/*'],
  runAt: 'document_idle',
  cssInjectionMode: 'manifest',
  // Prefer on-demand; still listed in manifest for reliability of inject + CSS.
  main() {
    const runtime = new ContentRuntime();
    runtime.init();
  },
});

class ContentRuntime {
  private renderer = new TranslationRenderer();
  private known = new Set<string>();
  private blocks = new Map<string, Block>();
  private priorityObserver?: ReturnType<typeof observePriority>;
  private mutationObserver?: MutationObserver;
  private pendingRoots: Element[] = [];
  private active = false;
  private pageUrl = location.href;
  private localAborts = new Map<string, AbortController>();
  private errorToast: HTMLElement | null = null;
  private scanSession?: BlockScanSession;

  init(): void {
    this.setupMessageListener();
    document.documentElement.setAttribute('data-ft-content-ready', '1');
    void chrome.runtime.sendMessage({ type: MSG.CONTENT_READY, url: location.href });
  }

  private setupMessageListener(): void {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!isRuntimeMessage(msg)) return false;
      if (msg.type === MSG.PING) {
        sendResponse({ ok: true });
        return true;
      }
      if (msg.type === MSG.LOCAL_TRANSLATOR_PROBE) {
        void contentProbeTranslator().then((availability) => {
          sendResponse({ ok: true, availability });
        });
        return true;
      }
      if (msg.type === MSG.LOCAL_TRANSLATE) {
        void this.handleLocalTranslate(msg).then(sendResponse);
        return true;
      }
      if (msg.type === MSG.LOCAL_TRANSLATE_CANCEL) {
        const ac = this.localAborts.get(msg.requestId);
        ac?.abort();
        this.localAborts.delete(msg.requestId);
        sendResponse({ ok: true });
        return true;
      }
      void this.handle(msg);
      sendResponse({ ok: true });
      return true;
    });
  }

  private async handleLocalTranslate(msg: {
    requestId: string;
    segments: Array<{ id: string; text: string }>;
  }): Promise<{
    ok: boolean;
    results?: Array<{ id: string; text: string }>;
    error?: ProviderError;
  }> {
    const ac = new AbortController();
    this.localAborts.set(msg.requestId, ac);
    try {
      const results = await contentTranslateSegments(msg.segments, ac.signal);
      return { ok: true, results };
    } catch (e) {
      const pe = (e as { providerError?: ProviderError }).providerError ?? {
        kind: 'unknown' as const,
        message: e instanceof Error ? e.message : String(e),
        retryable: false,
      };
      return { ok: false, error: pe };
    } finally {
      this.localAborts.delete(msg.requestId);
    }
  }

  private async handle(msg: RuntimeMessage): Promise<void> {
    switch (msg.type) {
      case MSG.START:
        await this.start(msg.providerId === 'chrome-translator');
        break;
      case MSG.APPLY_RESULTS:
        this.applyResults(msg.results, msg.errors);
        break;
      case MSG.STOP:
        this.stop();
        break;
      case MSG.SHOW_ERROR:
        this.showErrorOnce(msg.message);
        break;
      default:
        break;
    }
  }

  private async start(useLocalTranslator: boolean): Promise<void> {
    // The toolbar action has already prepared the local translator with a real
    // user gesture. Reuse that document-scoped instance for every batch.
    if (useLocalTranslator) void contentPrepareTranslator().catch(() => {});

    // SPA navigations may keep the content script; cancel stale page work
    if (this.pageUrl !== location.href) {
      this.stop();
      this.pageUrl = location.href;
    }

    this.renderer.clear();
    this.known.clear();
    this.blocks.clear();
    this.priorityObserver?.disconnect();
    this.active = true;

    // Phase 1: viewport-fast extract and immediate enqueue
    const scanSession = createBlockScanSession();
    this.scanSession = scanSession;
    const first = scanSession.scan(EXTRACT_BUDGET_MS.hardCap);
    const firstTranslatable = filterTranslatable(first.blocks).filter((b) =>
      isMostlyEnglish(b.rawText),
    );
    const { viewport, remaining: partialRemaining } = splitViewportBlocks(firstTranslatable);

    // Prefer viewport; if empty (budget cut mid-page), use whatever we got
    const firstBatch = viewport.length > 0 ? viewport : firstTranslatable;
    this.registerBlocks(firstBatch);
    const firstSegs = blocksToSegments(firstBatch);
    if (firstSegs.length > 0) {
      this.sendEnqueue(firstSegs);
    }

    // Phase 2: idle remaining scan
    this.scheduleRemaining(scanSession, partialRemaining);

    this.setupObservers(firstBatch);
    this.setupMutationObserver();
  }

  private scheduleRemaining(scanSession: BlockScanSession, alreadyCollected: Block[]): void {
    const process = (blocks: Block[]) => {
      if (!this.active || this.scanSession !== scanSession) return;
      const fresh = filterTranslatable(blocks).filter(
        (b) => !this.known.has(segmentIdFor(b.blockId)) && isMostlyEnglish(b.rawText),
      );
      if (fresh.length === 0) return;
      this.registerBlocks(fresh);
      this.sendEnqueue(blocksToSegments(fresh));
      this.priorityObserver?.disconnect();
      this.setupObservers([...this.blocks.values()]);
    };

    let firstRemainder = alreadyCollected;
    const idle = (cb: () => void) => {
      if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(() => cb(), { timeout: 200 });
      } else {
        setTimeout(cb, 0);
      }
    };
    const scanNextSlice = () => {
      if (!this.active || this.scanSession !== scanSession) return;

      if (firstRemainder.length > 0) {
        process(firstRemainder);
        firstRemainder = [];
      }
      if (scanSession.done) return;

      const next = scanSession.scan(EXTRACT_BUDGET_MS.slice);
      process(next.blocks);
      if (!scanSession.done) idle(scanNextSlice);
    };
    idle(scanNextSlice);
  }

  private registerBlocks(blocks: Block[]): void {
    for (const b of blocks) {
      const id = segmentIdFor(b.blockId);
      b.id = id;
      this.known.add(id);
      this.blocks.set(id, b);
      this.renderer.register(b);
    }
  }

  private sendEnqueue(segments: Segment[]): void {
    if (segments.length === 0) return;
    void chrome.runtime.sendMessage({
      type: MSG.ENQUEUE,
      url: location.href,
      segments,
    });
  }

  private setupObservers(blocks: Block[]): void {
    this.priorityObserver = observePriority(blocks, (block) => {
      if (!this.known.has(block.id)) return;
      void chrome.runtime.sendMessage({
        type: MSG.BUMP_PRIORITY,
        ids: [block.id],
        priority: 0 as SegmentPriority,
      });
    });
  }

  private setupMutationObserver(): void {
    if (this.mutationObserver) return;
    const flush = debounce(() => this.flushMutations(), MUTATION_DEBOUNCE_MS);
    this.mutationObserver = new MutationObserver((records) => {
      for (const r of records) {
        for (const n of r.addedNodes) {
          if (n.nodeType === Node.ELEMENT_NODE) {
            this.pendingRoots.push(n as Element);
          } else if (
            n.nodeType === Node.TEXT_NODE &&
            (n.nodeValue ?? '').trim().length > 0 &&
            r.target instanceof Element
          ) {
            // Frameworks often update an existing card with element.textContent, which emits an
            // added Text node rather than an added Element. Rescan that card/container.
            this.pendingRoots.push(r.target);
          }
        }
      }
      if (this.pendingRoots.length > 0) flush();
    });
    this.mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
    });
  }

  private flushMutations(): void {
    if (!this.active || this.known.size === 0) {
      this.pendingRoots = [];
      return;
    }
    const roots = [...new Set(this.pendingRoots)];
    this.pendingRoots = [];
    if (roots.length === 0) return;
    const { blocks } = extractFromRoots(roots);
    const fresh = filterTranslatable(blocks).filter(
      (b) => !this.known.has(segmentIdFor(b.blockId)) && isMostlyEnglish(b.rawText),
    );
    if (fresh.length === 0) return;
    this.registerBlocks(fresh);
    this.sendEnqueue(blocksToSegments(fresh));
  }

  private applyResults(
    results: Array<{ id: string; text: string }>,
    errors: Array<{ id: string; error: { message: string } }>,
  ): void {
    for (const r of results) {
      this.renderer.writeTranslation(r.id, r.text);
    }
    for (const e of errors) {
      this.renderer.markFailed(e.id);
    }
    this.setupMutationObserver();
  }

  private stop(): void {
    for (const ac of this.localAborts.values()) ac.abort();
    this.localAborts.clear();
    this.active = false;
    this.renderer.clear();
    this.known.clear();
    this.blocks.clear();
    this.scanSession = undefined;
    this.pendingRoots = [];
    this.priorityObserver?.disconnect();
    this.mutationObserver?.disconnect();
    this.mutationObserver = undefined;
    this.hideError();
  }

  private showErrorOnce(message: string): void {
    this.hideError();
    const el = document.createElement('div');
    el.id = DOM.overlayId;
    el.setAttribute(DOM.rootAttr, '');
    el.setAttribute('role', 'alert');
    el.textContent = `FlowTranslate: ${message}`;
    el.style.cssText = [
      'position:fixed',
      'top:8px',
      'left:50%',
      'transform:translateX(-50%)',
      'z-index:2147483646',
      'max-width:min(480px,90vw)',
      'padding:8px 14px',
      'background:#1f2937',
      'color:#f9fafb',
      'font:13px/1.4 system-ui,sans-serif',
      'border-radius:8px',
      'box-shadow:0 4px 16px rgba(0,0,0,.25)',
      'pointer-events:none',
    ].join(';');
    document.documentElement.appendChild(el);
    this.errorToast = el;
    setTimeout(() => this.hideError(), 5000);
  }

  private hideError(): void {
    if (this.errorToast) {
      this.errorToast.remove();
      this.errorToast = null;
    }
  }
}
