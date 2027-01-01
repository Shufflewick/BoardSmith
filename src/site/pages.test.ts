import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { cpSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSite } from './pages.js';
import { boardsmithPackageRoot } from '../cli/lib/boardsmith-version.js';
import { tempTree } from '../testing/temp-tree.test-helper.js';

// Links what the build reads by path, so `--changed` runs this when one alone changes.
import.meta.glob(['/docs/**/*.md', '/docs/motion/*', '/docs/brand/*', './home.html', './site.css', './site.js', './motion.js'], { query: '?raw' });

const out = tempTree('bs-site-');
await buildSite(boardsmithPackageRoot(), out);

async function buildOtherCheckout(): Promise<string> {
  const other = tempTree('bs-site-checkout-');
  for (const folder of ['docs', 'src/site']) cpSync(join(boardsmithPackageRoot(), folder), join(other, folder), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: other });
  const change = (file: string, from: string, to: string) => {
    const was = readFileSync(join(other, file), 'utf8');
    expect(was).toContain(from);
    writeFileSync(join(other, file), was.replace(from, to));
  };
  change('docs/rules.md', '> **Hidden information.**', '> **Hidden in the other checkout.**');
  change('docs/motion/hidden-information.js', 'Nothing is under this card', 'Nothing in the other checkout is under this card');
  change('docs/motion/stage.css', '', '/* the other checkout */\n');
  const built = tempTree('bs-site-other-');
  await buildSite(other, built);
  return built;
}
const builtElsewhere = await buildOtherCheckout();

const files = readdirSync(out, { recursive: true, encoding: 'utf8' }).map((file) => file.replaceAll('\\', '/'));
const pages = files.filter((file) => file.endsWith('.html'));
const read = (file: string) => readFileSync(join(out, file), 'utf8');
const filmsIn = (page: string) => [...read(page).matchAll(/data-film="([^"]+)"/g)].map((found) => found[1]);

describe('the site built from another checkout than the one this runs from', () => {
  it('has the motion graphics of that checkout (#2269)', () => {
    const page = readFileSync(join(builtElsewhere, 'docs', 'rules.html'), 'utf8');
    expect(page).toContain('Hidden in the other checkout</span>');
    expect(page).toContain('<li>Nothing in the other checkout is under this card');
    expect(readFileSync(join(builtElsewhere, 'motion', 'stage.css'), 'utf8')).toContain('/* the other checkout */');
  });
});

describe('the site built from this repository', () => {
  it('has a page for every doc, and the menu on each lists them all', () => {
    const docs = readdirSync(join(boardsmithPackageRoot(), 'docs'), { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.md')).map((file) => file.replaceAll('\\', '/'));
    const addresses = docs.filter((file) => file !== 'README.md').map((file) => `/docs/${file.replace(/\.md$/, '')}`);
    for (const address of addresses) expect(files).toContain(`${address.slice(1)}.html`);
    for (const page of pages.filter((file) => file.startsWith('docs/'))) {
      for (const address of addresses) expect(read(page), page).toContain(`href="${address}"`);
    }
  });

  it('links only to pages and headings that are there', () => {
    const missing = pages.flatMap((page) => [...read(page).matchAll(/href="(\/[^"#]*)?(?:#([^"]+))?"/g)].flatMap(([link, path, id]) => {
      const file = path === undefined ? page : path.endsWith('/') ? `${path}index.html`.slice(1) : files.includes(path.slice(1)) ? path.slice(1) : `${path.slice(1)}.html`;
      return files.includes(file) && (id === undefined || read(file).includes(`id="${id}"`)) ? [] : [`${page}: ${link}`];
    }));
    expect(missing).toEqual([]);
  });

  it('shows the one start command on the home page', () => {
    const command = /<code id="start">(.*?)<\/code>/.exec(read('index.html'))?.[1];
    expect(command?.replaceAll(/<\/?span>/g, '')).toBe('npx --@boardsmith:registry=https://boardsmith.dev -p @boardsmith/engine boardsmith init my-game');
  });

  it('escapes a title once in the description of its page', () => {
    expect(read('docs/browser-testing.html')).toContain('content="BoardSmith docs: Browser regressions (BoardSmith&#39;s own)"');
  });

  it('shows on the home page the rules that command writes', () => {
    expect(read('index.html')).toContain('.number(&#39;count&#39;, ({ state }) =&gt; ({ min: 1, max: Math.min(3, state.stones) })');
  });

  it('shows each motion graphic once, on the page it explains', () => {
    const shown = Object.fromEntries(pages.map((page) => [page, filmsIn(page)] as const).filter(([, names]) => names.length > 0));
    expect(shown).toEqual({
      'index.html': ['write-a-move-once', 'playable-before-its-pretty', 'from-rulebook-to-game', 'three-kinds-of-game'],
      'docs/rules.html': ['life-of-a-move', 'two-players-at-once', 'hidden-information', 'undo-and-its-limits'],
      'docs/getting-started.html': ['edit-while-you-play'],
      'docs/ui.html': ['board-and-panel-in-sync'],
      'docs/testing.html': ['catching-a-leak'],
      'docs/bots.html': ['how-a-bot-thinks'],
      'docs/persistent-worlds.html': ['a-world-that-never-stops'],
      'docs/realtime-games.html': ['real-time-in-lockstep'],
    });
    const films = readdirSync(join(boardsmithPackageRoot(), 'docs', 'motion')).filter((file) => file.endsWith('.js') && file !== 'stage.js');
    expect(Object.values(shown).flat().map((name) => `${name}.js`).sort()).toEqual(films.sort());
    for (const film of films) expect(files).toContain(`motion/${film}`);
  });

  it('tells the story of a motion graphic in words, and lists its steps, without a script', () => {
    const page = read('docs/rules.html');
    expect(page).toMatch(/<figcaption>.*Hidden information.*Lifting that back on seat 2’s page shows nothing under it, because the king was never sent\./);
    expect(page).toContain('<li>Nothing is under this card: the king was never sent.</li>');
    expect(page).not.toContain('<strong>Hidden information.</strong>');
  });

  it('asks for nothing of the motion graphics on a page that has none', () => {
    const asks = /(?:src|href)="\/motion/;
    expect(read('docs/rules.html')).toMatch(asks);
    for (const page of pages.filter((one) => filmsIn(one).length === 0)) expect(read(page), page).not.toMatch(asks);
  });

  it('holds no script or style inside a page, which its own security policy would block', () => {
    for (const page of pages) expect(read(page), page).not.toMatch(/<style|\sstyle="|<script(?! src="\/)|\son\w+="/);
    expect(read('_headers')).toContain("Content-Security-Policy: default-src 'none'");
  });
});
