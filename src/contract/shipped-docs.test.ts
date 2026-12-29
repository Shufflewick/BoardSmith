import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';

import { npmPackedFiles } from '../cli/lib/npm-packed-files.js';
import { REPO_ROOT } from '../cli/spawn-cli.test-helper.js';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes (#1504).
import.meta.glob(['/src/**/*.{ts,vue,js,mjs}', '!**/*.test.ts', '!**/*.test.mjs', '!**/*.test-helper.mjs']);

// Slow one-time setup lives here, where no test timeout applies.
const SHIPPED = new Set(npmPackedFiles(REPO_ROOT));

const DOC_PATH = /\bdocs\/[\w/.-]+\.md\b/g;
const INSTALLED = 'node_modules/@boardsmith/engine/';

const SKILL_TEXT = Object.entries(
  import.meta.glob<string>('/src/cli/slash-command/**/*.md', { query: '?raw', eager: true, import: 'default' }),
).map(([path, text]) => ({ file: path.slice('/src/cli/slash-command/'.length), text }));

const PACKABLE_MARKDOWN = import.meta.glob<string>(['/README.md', '/docs/*.md', '/docs/api/*.md'], { query: '?raw', eager: true, import: 'default' });
const NAMED_DOCS = new Set(SKILL_TEXT.flatMap(({ text }) => text.match(DOC_PATH) ?? []));

const DOC_LINKS = [...SHIPPED]
  .filter((path) => path.endsWith('.md') && !path.startsWith('src/'))
  .flatMap((doc) => {
    const text = PACKABLE_MARKDOWN[`/${doc}`];
    if (text === undefined) throw new Error(`${doc} is in the pack but not in PACKABLE_MARKDOWN; add its folder there.`);
    const prose = text.replace(/^```[\s\S]*?^```/gm, '');
    return [...prose.matchAll(/\]\(([^)\s]+)/g)]
      .map(([, target]) => target)
      .filter((target) => !/^[a-z]+:/i.test(target) && !target.startsWith('#'))
      .map((target) => ({ doc, target, path: posix.normalize(posix.join(posix.dirname(doc), target.split('#')[0])) }));
  });

const SOURCE_DOCS = [...SHIPPED]
  .filter((path) => path.startsWith('src/') && /\.(ts|mts|mjs|js|vue)$/.test(path))
  .flatMap((file) => (readFileSync(join(REPO_ROOT, file), 'utf8').match(DOC_PATH) ?? []).map((doc) => ({ file, doc })));

describe('shipped docs (#996)', () => {
  it('the skills name the docs investigation reads', () => {
    expect([...NAMED_DOCS]).toEqual(
      expect.arrayContaining(['docs/getting-started.md', 'docs/rules.md', 'docs/kit.md', 'docs/ui.md', 'docs/testing.md']),
    );
  });

  it('every doc a shipped skill names is in the pack', () => {
    expect([...NAMED_DOCS].filter((doc) => !SHIPPED.has(doc))).toEqual([]);
  });

  it('a skill names each doc where a game has it, under node_modules/@boardsmith/engine (#1306)', () => {
    const bare = SKILL_TEXT.flatMap(({ file, text }) =>
      [...text.matchAll(DOC_PATH)]
        .filter((match) => text.slice(match.index - INSTALLED.length, match.index) !== INSTALLED)
        .map((match) => `${file}: ${match[0]}`),
    );
    expect(bare, 'An agent in a game has no docs/ folder of its own; write each as node_modules/@boardsmith/engine/docs/<name>.md.').toEqual([]);
  });

  it('the docs index is in the pack, and no docs test file is', () => {
    expect(SHIPPED.has('docs/README.md')).toBe(true);
    expect([...SHIPPED].filter((path) => path.startsWith('docs/') && !path.endsWith('.md'))).toEqual([]);
  });

  it('every relative link in a shipped doc leads to a shipped file (#1306)', () => {
    expect(DOC_LINKS.length).toBeGreaterThan(0);
    const broken = DOC_LINKS.filter(({ path }) => !SHIPPED.has(path) && ![...SHIPPED].some((file) => file.startsWith(`${path.replace(/\/$/, '')}/`)));
    expect(broken.map(({ doc, target }) => `${doc} links to ${target}`)).toEqual([]);
  });

  it('every docs/ path shipped source names is in the pack (#1306)', () => {
    expect(SOURCE_DOCS.length).toBeGreaterThan(0);
    expect(SOURCE_DOCS.filter(({ doc }) => !SHIPPED.has(doc)).map(({ file, doc }) => `${file} names ${doc}`)).toEqual([]);
  });

  it('no shipped doc says something is not there yet and cites an issue, which goes stale when the issue closes (#2195)', () => {
    const pending = Object.entries(PACKABLE_MARKDOWN).flatMap(([doc, text]) =>
      text
        .split(/\n\s*\n|[.!?]\s/)
        .filter((sentence) => /\byet\b/i.test(sentence) && /#\d+/.test(sentence))
        .map((claim) => `${doc}: ${claim.trim()}`),
    );
    expect(pending, 'Say what works today, and leave what is missing to its issue.').toEqual([]);
  });
});
