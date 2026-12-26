/**
 * The UI guide's phone section names only theme tokens that exist, links only pages and headings that exist,
 * and keeps the bar getting-started.md puts up front (#1613, #2023).
 */
import { describe, it, expect } from 'vitest';
import guide from './ui.md?raw';
import gettingStarted from './getting-started.md?raw';
import { themeCSS } from '../src/ui/theme.js';
import playShell from '../src/ui/components/PlayShell.vue?raw';

const docs = import.meta.glob<string>('/docs/*.md', { query: '?raw', import: 'default', eager: true });

const section = guide.split(/^## /m).find((part) => part.startsWith('Playing on a Phone\n'));
const subsection = (title: string) =>
  (section ?? '').split(/^### /m).find((part) => part.startsWith(`${title}\n`))?.replace(/\s+/g, ' ') ?? '';

/** GitHub's heading anchor. */
const slug = (heading: string) => heading.trim().toLowerCase().replace(/[^\w\- ]/g, '').replace(/ /g, '-');
const anchorsOf = (text: string) => new Set([...text.matchAll(/^#+ (.+)$/gm)].map(([, heading]) => slug(heading)));

/** Why a relative link from docs/ does not resolve, or null when it does. */
function brokenLink(target: string, from: string): string | null {
  const [path, anchor] = target.split('#');
  const text = path === '' ? from : docs[`/docs/${path.replace(/^\.\//, '')}`];
  if (text === undefined) return 'no such page in docs/';
  return anchor === undefined || anchorsOf(text).has(anchor) ? null : 'no such heading';
}

describe('ui.md "Playing on a Phone"', () => {
  it('links only pages and headings that exist', () => {
    const targets = [...(section ?? '').matchAll(/\]\((\.\/[^)\s]+|#[^)\s]+)\)/g)].map(([, target]) => target);
    expect(targets.flatMap((target) => brokenLink(target, guide) ?? [])).toEqual([]);
  });

  it('designs for portrait and one thumb first, and gates a launch on five unfamiliar players (#2023)', () => {
    const flat = (section ?? '').replace(/\s+/g, ' ');
    expect(flat).toMatch(/one hand/i);
    expect(flat).toMatch(/one thumb/i);
    expect(flat).toMatch(/390 by 844/);
    const realPhone = subsection('Check it on a real phone');
    expect(realPhone).toMatch(/five players who do not know it/i);
    expect(realPhone).toMatch(/say nothing/i);
    expect(realPhone).toMatch(/two or more/i);
  });
});

describe('getting-started.md mobile-first bar (#2023)', () => {
  it('puts Portrait, one thumb and the five-person gate up front and links the phone section', () => {
    const flat = gettingStarted.replace(/\s+/g, ' ');
    expect(flat).toMatch(/Portrait, One Thumb/i);
    expect(flat).toMatch(/five/i);
    expect(gettingStarted).toContain('./ui.md#playing-on-a-phone');
    expect(brokenLink('./ui.md#playing-on-a-phone', gettingStarted)).toBeNull();
  });
});

describe('ui.md names the selectors the page theme uses for each scheme (#2059)', () => {
  it('names each media query and attribute selector themeCSS has, so a game sets its tokens where the page does', () => {
    const selectors = [...themeCSS.matchAll(/^\s*(@media \([^)]*\)|html\[data-theme="\w+"\]|:root:not\(\[data-theme\]\))/gm)].map((m) => m[1]);
    expect(selectors.length).toBeGreaterThan(0);
    for (const selector of selectors) expect(guide).toContain(selector);
  });
});

const samples = {
  ...docs,
  ...import.meta.glob<string>('/src/cli/slash-command/**/*.md', { query: '?raw', import: 'default', eager: true }),
};

// What the shell measures and sets on the board for it to read, beside the theme's tokens (#2169).
const boardTokens = ['--bsg-board-visible-height', '--bsg-rail-toggle-overhang'];
const defined = (token: string) =>
  themeCSS.includes(`${token}:`) || (boardTokens.includes(token) && (playShell.includes(`'${token}':`) || playShell.includes(`${token}:`)));

describe('docs and skills name only theme tokens the page defines (#1613, #2059, #2169)', () => {
  it.each(Object.keys(samples))('%s', (file) => {
    const tokens = [...samples[file].matchAll(/var\(\s*(--bsg-[\w-]*\w)(?![\w-])/g)].map(([, token]) => token);
    expect(tokens.filter((token) => !defined(token))).toEqual([]);
  });
});

describe('a board sample that makes a non-button element pressable also makes it reachable by keyboard (#2059)', () => {
  const pressable = Object.entries(samples).flatMap(([file, text]) =>
    [...text.matchAll(/<(?!button\b)\w+\b[^>]*role="button"[^>]*>/g)].map(([tag]) => [file, tag.replace(/\s+/g, ' ')] as const),
  );

  it.each(pressable)('%s: %s takes focus and Enter and Space', (_file, tag) => {
    expect(tag).toMatch(/tabindex="0"/);
    expect(tag).toMatch(/@keydown\.enter/);
    expect(tag).toMatch(/@keydown\.space/);
  });
});
