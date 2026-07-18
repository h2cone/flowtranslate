import { describe, expect, it } from 'vitest';
import { extractBlocks } from '@/extraction/extractor';
import { TranslationRenderer } from '@/rendering/writer';
import { OfflineProvider } from '@/providers/offline';
import { DOM } from '@/shared/constants';

describe('TranslationRenderer', () => {
  it('writes translation via textContent and can restore original', async () => {
    document.body.innerHTML = `
      <article>
        <h1>Hello World Title</h1>
        <p>This is a simple English paragraph for writer tests.</p>
      </article>
    `;
    const { blocks } = extractBlocks({ root: document.body });
    expect(blocks.length).toBeGreaterThan(0);

    const renderer = new TranslationRenderer(document.documentElement);
    for (const b of blocks) renderer.register(b);

    const provider = new OfflineProvider();
    for (const block of blocks) {
      const batch = await provider.translate(
        {
          requestId: block.id,
          sourceLang: 'en',
          targetLang: 'zh-CN',
          provider: 'offline',
          segments: [{ id: block.id, text: block.tokenText }],
        },
        new AbortController().signal,
      );
      const translated = batch.results[0]!.text;
      renderer.writeTranslation(block.id, translated);
    }

    const after = document.body.textContent ?? '';
    expect(after).toContain('[tr]');
    expect(document.documentElement.getAttribute(DOM.rootAttr)).not.toBeNull();

    // Original text should be restorable
    const originals = blocks.map((b) => b.rawText);
    renderer.restoreAll();
    const restored = document.body.textContent ?? '';
    for (const o of originals) {
      expect(restored).toContain(o.trim().slice(0, 12));
    }
    renderer.clear();
  });

  it('preserves links and inline formatting while mapping every translated text gap', () => {
    document.body.innerHTML = `
      <p id="rich">Read <a href="/story"><strong>the complete story</strong></a> and
      <em>share it today</em>.</p>
    `;
    const block = extractBlocks({ root: document.body }).blocks.find(
      (candidate) => candidate.element.id === 'rich',
    );
    expect(block).toBeTruthy();

    const boundaries = block!.slots
      .filter(
        (slot) => slot.kind === 'placeholder' && slot.placeholder.kind === 'boundary',
      )
      .map((slot) => (slot.kind === 'placeholder' ? slot.placeholder.token : ''));
    expect(boundaries).toHaveLength(4);

    const renderer = new TranslationRenderer(document.documentElement);
    renderer.register(block!);
    renderer.writeTranslation(
      block!.id,
      `阅读${boundaries[0]}完整报道${boundaries[1]}，并${boundaries[2]}今天分享${boundaries[3]}。`,
    );

    const rich = document.querySelector('#rich')!;
    expect(rich.textContent).toBe('阅读完整报道，并今天分享。');
    expect(rich.querySelector('a')?.textContent).toBe('完整报道');
    expect(rich.querySelector('a')?.getAttribute('href')).toBe('/story');
    expect(rich.querySelector('em')?.textContent).toBe('今天分享');

    renderer.restoreAll();
    expect(rich.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Read the complete story and share it today.',
    );
  });
});
