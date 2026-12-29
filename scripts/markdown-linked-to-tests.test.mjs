import { describe, it, expect } from 'vitest';
import { createVitest } from 'vitest/node';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import policy from '../.agent-policy.json';
import { trackedFiles } from './tracked-files.test-helper.mjs';

// Links this guard to the Markdown and tests it checks, so `--changed` runs it when one changes; nothing loads.
import.meta.glob(['/**/*.md', '/src/**/*.test.ts', '/docs/**/*.test.ts', '/scripts/**/*.test.mjs']);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { untested = [] } = policy;
// agent-policy matches a pattern with no `/` against the file's name in any folder.
const untestedPathspecs = untested.map((pattern) => `:(glob)${pattern.includes('/') ? '' : '**/'}${pattern}`);

const markdown = trackedFiles(['*.md']);
const untestedMarkdown = new Set(untestedPathspecs.length ? trackedFiles(untestedPathspecs).filter((file) => file.endsWith('.md')) : []);

// Vite and vitest key paths written with /, on Windows too.
const viteKey = (path) => path.split(sep).join('/');
// Walks every test's imports the way `--changed` does, here where no test timeout applies (#354).
const vitest = await createVitest('test', { watch: false, related: markdown.map((file) => viteKey(join(ROOT, file))) }, { root: ROOT });
await vitest.getRelevantTestSpecifications();
const { moduleGraph } = vitest.projects[0].vite;
// Guards that link every file they scan without reading it as a test would.
const SCANNERS = new Set([fileURLToPath(import.meta.url), ...['no-planning-folder', 'no-old-package-name'].map((name) => join(ROOT, 'scripts', `${name}.test.mjs`))].map(viteKey));
// A raw import's module lists itself among its importers, so it is left out.
const importedByATest = (file) =>
  [...(moduleGraph.getModulesByFile(viteKey(join(ROOT, file))) ?? [])].some((mod) => [...mod.importers].some((importer) => importer.file !== mod.file && !SCANNERS.has(importer.file)));
const imported = new Set(markdown.filter(importedByATest));
await vitest.close();

describe('Markdown and the tests that read it (#1370)', () => {
  it('has every tracked Markdown file imported by a test, or named by "untested"', () => {
    expect(
      markdown.filter((file) => !imported.has(file) && !untestedMarkdown.has(file)),
      'A test that reads one of these must import it (`import text from "./x.md?raw"`, or `import.meta.glob` ' +
        'for a folder) rather than read it from disk, so a change to it runs that test. Markdown no test ' +
        'reads goes in "untested" in .agent-policy.json.',
    ).toEqual([]);
  });

  it('names no Markdown a test imports as "untested"', () => {
    expect(
      [...untestedMarkdown].filter((file) => imported.has(file)),
      'A test imports these, so a change to one must run it. Narrow "untested" in .agent-policy.json to leave them out.',
    ).toEqual([]);
  });
});
