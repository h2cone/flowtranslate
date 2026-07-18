import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  createBlockScanSession,
  extractBlocks,
  filterTranslatable,
} from '@/extraction/extractor';
import { blocksToSegments, restorePlaceholders } from '@/segmentation/segmenter';
import { DOM, PLACEHOLDER_CLOSE, PLACEHOLDER_OPEN } from '@/shared/constants';

function loadFixture(name: string): HTMLElement {
  const html = readFileSync(resolve(__dirname, `../fixtures/${name}`), 'utf8');
  document.documentElement.innerHTML = html;
  return document.body;
}

describe('extractBlocks', () => {
  it('extracts headings and paragraphs from tech-doc fixture', () => {
    const root = loadFixture('tech-doc.html');
    const { blocks, scanned } = extractBlocks({ root });
    expect(scanned).toBeGreaterThan(10);
    expect(blocks.length).toBeGreaterThan(5);
    const texts = blocks.map((b) => b.rawText);
    expect(texts.some((t) => t.includes('Getting Started'))).toBe(true);
    expect(texts.some((t) => t.includes('Batch size defaults'))).toBe(true);
  });

  it('skips code/pre subtrees and form controls', () => {
    const root = loadFixture('mixed-code.html');
    const { blocks } = extractBlocks({ root });
    const joined = blocks.map((b) => b.rawText).join('\n');
    expect(joined).not.toContain('should-not-translate');
    expect(joined).not.toContain('User notes stay untranslated');
    expect(joined).not.toContain('return { requestId');
  });

  it('translates descriptive links while protecting literal URLs and inline code', () => {
    const root = loadFixture('mixed-code.html');
    const { blocks } = extractBlocks({ root });
    const paragraph = blocks.find((b) => b.rawText.includes('HTTPS endpoint'));
    expect(paragraph).toBeTruthy();
    expect(paragraph!.tokenText).toContain('HTTPS endpoint');

    const withPh = blocks.find((b) => b.rawText.includes('TranslationProvider'));
    expect(withPh).toBeTruthy();
    const tokens = withPh!.slots
      .filter((s) => s.kind === 'placeholder')
      .map((s) => (s.kind === 'placeholder' ? s.placeholder.token : ''));
    expect(tokens.some((t) => t.startsWith(PLACEHOLDER_OPEN) && t.endsWith(PLACEHOLDER_CLOSE))).toBe(
      true,
    );
    // tokenText keeps placeholders; rawText keeps original protected text
    expect(withPh!.tokenText).toMatch(/⟦P\d+⟧/);

    document.body.innerHTML = `
      <p>Read the <a href="https://example.com/guide">installation guide</a> or visit
      <a href="https://example.com">example.com</a>.</p>
    `;
    const literalUrlBlock = extractBlocks({ root: document.body }).blocks.find((b) =>
      b.rawText.includes('installation guide'),
    );
    expect(literalUrlBlock).toBeTruthy();
    expect(literalUrlBlock!.tokenText).toContain('installation guide');
    expect(literalUrlBlock!.tokenText).not.toContain('example.com');
    expect(
      literalUrlBlock!.slots.some(
        (s) => s.kind === 'placeholder' && s.placeholder.original === 'example.com',
      ),
    ).toBe(true);
  });

  it('extracts linked headlines and metadata from a Hacker News-style table', () => {
    document.body.innerHTML = `
      <table>
        <tbody>
          <tr class="athing">
            <td class="title">
              <span class="titleline">
                <a href="item?id=1">LG monitors silently install software through Windows Update</a>
                <span class="sitebit">(<a href="from?site=example.com">example.com</a>)</span>
              </span>
            </td>
          </tr>
          <tr>
            <td class="subtext">
              <span class="score">255 points</span> by <a href="user?id=alice">alice</a>
              <span class="age"><a href="item?id=1">2 hours ago</a></span> |
              <a href="item?id=1">127 comments</a>
            </td>
          </tr>
        </tbody>
      </table>
    `;

    const { blocks } = extractBlocks({ root: document.body });
    const headline = blocks.find((b) => b.rawText.includes('LG monitors silently install'));
    const metadata = blocks.find((b) => b.rawText.includes('255 points'));

    expect(headline?.tokenText).toContain('LG monitors silently install software');
    expect(headline?.tokenText).not.toContain('example.com');
    expect(metadata?.tokenText).toContain('alice');
    expect(metadata?.tokenText).toContain('2 hours ago');
    expect(metadata?.tokenText).toContain('127 comments');
  });

  it('covers custom-element text and common visible controls', () => {
    document.body.innerHTML = `
      <news-card><span><a href="/story">A custom element headline</a></span></news-card>
      <form>
        <label>Account name <input value="private-value" /></label>
        <button type="button">Save changes</button>
        <select><option>Choose a region</option></select>
      </form>
      <p>Published <time datetime="2026-07-18T12:00:00Z">two hours ago</time></p>
      <p translate="no">Do not translate this sentence</p>
    `;

    const { blocks } = extractBlocks({ root: document.body });
    const joined = blocks.map((b) => b.tokenText).join('\n');

    expect(joined).toContain('A custom element headline');
    expect(joined).toContain('Account name');
    expect(joined).toContain('Save changes');
    expect(joined).toContain('Choose a region');
    expect(joined).toContain('two hours ago');
    expect(joined).not.toContain('private-value');
    expect(joined).not.toContain('Do not translate this sentence');
  });

  it('does not let the whole-page state marker suppress page extraction', () => {
    document.body.innerHTML = `
      <main><p>Visible page content remains translatable</p></main>
      <div data-flowtranslate><p>Extension overlay text stays private</p></div>
    `;
    document.documentElement.setAttribute(DOM.rootAttr, '');
    try {
      const { blocks } = extractBlocks({ root: document.body });
      const joined = blocks.map((b) => b.rawText).join('\n');
      expect(joined).toContain('Visible page content remains translatable');
      expect(joined).not.toContain('Extension overlay text stays private');
    } finally {
      document.documentElement.removeAttribute(DOM.rootAttr);
    }
  });

  it('resumes later slices instead of rescanning and losing the end of a long page', () => {
    document.body.innerHTML = Array.from(
      { length: 40 },
      (_, index) => `<p>Unique paragraph number ${index} with enough English text</p>`,
    ).join('');
    let clock = 0;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock++);
    try {
      const session = createBlockScanSession({ root: document.body });
      const collected: string[] = [];
      let slices = 0;
      while (!session.done) {
        const result = session.scan(3);
        collected.push(...result.blocks.map((block) => block.rawText));
        slices++;
        expect(slices).toBeLessThan(100);
      }

      expect(slices).toBeGreaterThan(1);
      expect(collected).toContain('Unique paragraph number 0 with enough English text');
      expect(collected).toContain('Unique paragraph number 39 with enough English text');
      expect(new Set(collected).size).toBe(collected.length);
    } finally {
      now.mockRestore();
    }
  });

  it('gives in-place SPA text updates a fresh segment id', () => {
    document.body.innerHTML = `<article><p id="live">First English status message</p></article>`;
    const live = document.querySelector('#live') as HTMLElement;
    const before = extractBlocks({ root: live }).blocks[0];

    live.textContent = 'Second English status message';
    const after = extractBlocks({ root: live }).blocks[0];

    expect(before?.rawText).toBe('First English status message');
    expect(after?.rawText).toBe('Second English status message');
    expect(after?.blockId).not.toBe(before?.blockId);
  });
});

describe('filterTranslatable + segmenter', () => {
  it('filters pure CJK and produces segments with stable ids', () => {
    document.body.innerHTML = `
      <h1>English Title</h1>
      <p>This paragraph is English and should remain.</p>
      <p>这是一段纯中文，应被过滤。</p>
    `;
    const { blocks } = extractBlocks({ root: document.body });
    const filtered = filterTranslatable(blocks);
    expect(filtered.every((b) => !/^[\u4e00-\u9fff\s，。]+$/.test(b.rawText.trim()))).toBe(true);
    const segs = blocksToSegments(filtered);
    expect(segs.length).toBeGreaterThan(0);
    expect(new Set(segs.map((s) => s.id)).size).toBe(segs.length);
  });

  it('restores placeholders after offline-style translation', () => {
    const placeholders = [
      {
        id: 'P0',
        token: `${PLACEHOLDER_OPEN}P0${PLACEHOLDER_CLOSE}`,
        original: 'HTTPS endpoint',
        kind: 'link' as const,
      },
    ];
    const translated = `配置 ${placeholders[0]!.token} 仅在后台使用。`;
    expect(restorePlaceholders(translated, placeholders)).toBe('配置 HTTPS endpoint 仅在后台使用。');
  });
});
