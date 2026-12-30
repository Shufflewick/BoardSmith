import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildSite } from './pages.js';
import { boardsmithPackageRoot } from '../cli/lib/boardsmith-version.js';
import { tempTree } from '../testing/temp-tree.test-helper.js';

// Links what the build reads by path, so `--changed` runs this when one alone changes.
import.meta.glob(['/docs/**/*.md', '/docs/motion/*', '/docs/brand/*', './home.html', './site.css', './site.js'], { query: '?raw' });

const out = tempTree('bs-site-');
await buildSite(boardsmithPackageRoot(), out);

const files = readdirSync(out, { recursive: true, encoding: 'utf8' }).map((file) => file.replaceAll('\\', '/'));
const pages = files.filter((file) => file.endsWith('.html'));
const read = (file: string) => readFileSync(join(out, file), 'utf8');
const motionIn = (page: string) => [...read(page).matchAll(/data-motion="([^"]+)"/g)].map((found) => found[1]);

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

  it('keeps one place for each motion graphic', () => {
    expect(motionIn('index.html')).toEqual(['write-a-move-once', 'playable-before-its-pretty', 'from-rulebook-to-game', 'three-kinds-of-game']);
    expect(motionIn('docs/rules.html')).toEqual(['life-of-a-move', 'two-players-at-once', 'hidden-information', 'undo-and-its-limits']);
    const places = pages.flatMap(motionIn);
    expect(new Set(places).size).toBe(places.length);
    const films = readdirSync(join(boardsmithPackageRoot(), 'docs', 'motion')).filter((file) => file.endsWith('.js') && file !== 'stage.js').map((file) => file.slice(0, -'.js'.length));
    expect(places).toEqual(expect.arrayContaining(films));
  });

  it('holds no script or style inside a page, which its own security policy would block', () => {
    for (const page of pages) expect(read(page), page).not.toMatch(/<style|\sstyle="|<script(?! src="\/)|\son\w+="/);
    expect(read('_headers')).toContain("Content-Security-Policy: default-src 'none'");
  });
});
