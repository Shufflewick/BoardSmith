import { describe, expect, it } from 'vitest';
import { renderMarkdown } from './markdown.js';

const html = (source: string) => renderMarkdown('docs/a.md', source, (href) => `[${href}]`).html;

describe('the docs as HTML', () => {
  it('writes headings with the ids GitHub gives them, so a link works in both places', () => {
    const { headings } = renderMarkdown('docs/a.md', '# The page\n\n## The game\'s own UI: `src/ui/index.ts`\n\n## Undo\n\n## Undo\n', (href) => href);
    expect(headings.map(({ id }) => id)).toEqual(['the-page', 'the-games-own-ui-srcuiindexts', 'undo', 'undo-1']);
  });

  it('escapes what the author wrote as text and as code', () => {
    expect(html('Use a & b\\<c.\n\n```vue\n<b>"x"</b>\n```')).toBe('<p>Use a &amp; b&lt;c.</p>\n<pre tabindex="0"><code>&lt;b&gt;&quot;x&quot;&lt;/b&gt;</code></pre>');
  });

  it('writes a table, with code and links in its cells', () => {
    expect(html('| Page | Say |\n|---|---|\n| [Rules](./rules.md) | `a \\| b` |')).toBe(
      '<div class="table" tabindex="0"><table><thead><tr><th>Page</th><th>Say</th></tr></thead><tbody><tr><td><a href="[./rules.md]">Rules</a></td><td><code>a | b</code></td></tr></tbody></table></div>',
    );
  });

  it('writes lists without a paragraph in each item, unless its items are spaced apart', () => {
    expect(html('- one\n- two')).toBe('<ul>\n<li>one</li>\n<li>two</li>\n</ul>');
    expect(html('3. one\n\n4. two')).toBe('<ol start="3">\n<li><p>one</p></li>\n<li><p>two</p></li>\n</ol>');
  });

  it('leaves comments out, and keeps a place for a motion graphic', () => {
    const { html: page, motion } = renderMarkdown('docs/a.md', '<!-- typecheck: game src/a.ts -->\n\n<!-- motion: life-of-a-move -->', (href) => href);
    expect(page).toBe('<div data-motion="life-of-a-move"></div>');
    expect(motion).toEqual(['life-of-a-move']);
  });

  it.each(['<b>bold</b>', '<!-- a --><b>bold</b><!-- b -->', '![a picture](x.png)', 'See [the docs][docs].\n\n[docs]: ./rules.md'])('refuses %s, which it cannot show, rather than dropping it', (source) => {
    expect(() => html(source)).toThrow(/line 1 of docs\/a\.md/);
  });
});
