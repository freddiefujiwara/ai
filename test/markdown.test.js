import { describe, it, expect } from 'vitest';
import { renderMarkdown } from '../src/lib/markdown.js';

describe('renderMarkdown', () => {
  it('converts headings, bold, lists, code and tables', () => {
    expect(renderMarkdown('# 見出しです')).toContain('<h1');
    expect(renderMarkdown('## 小見出し')).toContain('<h2');
    expect(renderMarkdown('これは **太字** です')).toContain('<strong>太字</strong>');
    const list = renderMarkdown('- りんご\n- みかん');
    expect(list).toContain('<ul>');
    expect(list).toContain('<li>りんご</li>');
    expect(renderMarkdown('`code` を含む文')).toContain('<code>code</code>');
    const block = renderMarkdown('```\nconst x = 1;\n```');
    expect(block).toContain('<pre>');
    expect(block).toContain('<code>');
    const table = renderMarkdown('| a | b |\n|---|---|\n| 1 | 2 |');
    expect(table).toContain('<table>');
    expect(table).toContain('<td>1</td>');
  });

  it('renders blockquotes and keeps single line breaks (breaks: true)', () => {
    expect(renderMarkdown('> 引用です')).toContain('<blockquote>');
    expect(renderMarkdown('1行目\n2行目')).toContain('<br>');
  });

  it('opens links in a new tab with rel="noopener"', () => {
    const html = renderMarkdown('[例](https://example.com/page)');
    expect(html).toContain('href="https://example.com/page"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener"');
  });

  it('strips raw HTML: script, img and event handlers never survive', () => {
    const withScript = renderMarkdown('本文です\n\n<script>alert(1)</script>');
    expect(withScript).toContain('本文です');
    expect(withScript).not.toContain('<script');
    expect(withScript).not.toContain('alert');

    const withImg = renderMarkdown('![代替](https://example.com/x.png) と <img src="https://example.com/y.png" onerror="alert(1)">');
    expect(withImg).not.toContain('<img');

    const withHandler = renderMarkdown('<a href="https://example.com" onclick="alert(1)">リンク</a>');
    expect(withHandler).not.toContain('onclick');
    expect(withHandler).not.toContain('alert');
  });

  it('drops dangerous link schemes', () => {
    const html = renderMarkdown('[悪](javascript:alert(1))');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('alert');
  });

  // Slack 経由 (instinct) の返信は改行が空白に潰れて届く:
  // 段落は二重空白、箇条書きは「 • 」、太字は *...*。
  it('restores paragraphs, bullets and bold in flattened Slack text', () => {
    const html = renderMarkdown(
      '状況です。  *品物A* 1,000円 • いいね2件 • 経緯:   1. 質問がありました   2. 回答しました • 返信待ちです  *品物B* 2,000円 • コメント0件',
    );
    expect(html).toContain('<strong>品物A</strong>');
    expect(html).toContain('<strong>品物B</strong>');
    expect(html).toContain('<li>いいね2件</li>');
    expect(html).toContain('<li>返信待ちです</li>');
    expect(html).toContain('<ol>');
    expect(html).toContain('<li>質問がありました</li>');
    expect(html).toContain('<li>回答しました</li>');
    // 段落が分かれている (1段落に潰れていない)。
    expect(html.match(/<p>/g).length).toBeGreaterThan(1);
    expect(html).not.toContain('•');
  });

  it('restores flattened code fences, quotes and Slack links', () => {
    const html = renderMarkdown(
      '案です。  &gt; 引用の一行です。  全文: ``` 品物Aです。 ・本体 ・箱 初期化済みです。 ``` 詳しくは <https://example.com/item|出品ページ> を見てください。',
    );
    expect(html).toContain('<blockquote>');
    expect(html).toContain('引用の一行です');
    expect(html).toContain('<pre>');
    expect(html).toContain('・本体');
    expect(html).toContain('\n・箱');
    expect(html).toContain('href="https://example.com/item"');
    expect(html).toContain('出品ページ');
    expect(html).toContain('target="_blank"');
  });

  it('keeps normal markdown italics when line breaks are present', () => {
    const html = renderMarkdown('*斜体* です\n次の行です');
    expect(html).toContain('<em>斜体</em>');
    expect(html).not.toContain('<strong>斜体</strong>');
  });

  it('tolerates non-string input', () => {
    expect(renderMarkdown(null)).toBe('');
    expect(renderMarkdown(undefined)).toBe('');
    expect(renderMarkdown('')).toBe('');
  });
});

describe('link cards', () => {
  it('turns a bare URL link into a card with its host, but not a titled link', () => {
    const bare = renderMarkdown('https://www.example.invalid/path?q=1');
    expect(bare).toContain('class="link-card"');
    expect(bare).toContain('data-host="example.invalid"');
    const titled = renderMarkdown('[a title](https://example.invalid/x)');
    expect(titled).not.toContain('link-card');
  });
});
