import { describe, it, expect } from 'vitest';
import { createVitest } from 'vitest/node';
import { execFileSync } from 'node:child_process';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// Links this guard to the code and tests it checks, so `--changed` runs it when one changes; nothing loads.
import.meta.glob(['/src/**', '!/src/**/*.md', '/docs/**/*.test.ts', '/scripts/**/*.test.mjs']);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// Vite keys its module graph by paths written with /, on Windows too.
const viteKey = (path) => path.split(sep).join('/');
const GUARD = viteKey(fileURLToPath(import.meta.url));

// Untracked files too, so a new file is checked before its first commit.
const source = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'src', ':!*.md', ':!*.test.ts', ':!*.d.ts'], { cwd: ROOT, encoding: 'utf-8' })
  .split('\0')
  .filter(Boolean);

// Walks every test's imports the way `--changed` does, here where no test timeout applies (#354).
const vitest = await createVitest('test', { watch: false, related: source.map((file) => join(ROOT, file)) }, { root: ROOT });
const tests = new Set((await vitest.getRelevantTestSpecifications()).map((spec) => spec.moduleId));
const { moduleGraph } = vitest.projects[0].vite;
const linkedToATest = (file) => {
  const queue = [...(moduleGraph.getModulesByFile(viteKey(join(ROOT, file))) ?? [])];
  const seen = new Set(queue);
  for (const mod of queue) {
    if (tests.has(mod.file)) return true;
    for (const importer of mod.importers) {
      if (importer.file !== GUARD && !seen.has(importer)) {
        seen.add(importer);
        queue.push(importer);
      }
    }
  }
  return false;
};
const unlinked = source.filter((file) => !linkedToATest(file));
await vitest.close();

describe('src/ files and the tests that check them (#1414, #1415, #1416)', () => {
  it('has every file under src/ imported at run time by a test', () => {
    expect(
      unlinked,
      'No test imports these at run time, so a change to one alone runs no test and cannot pass verify. ' +
        "For a file that holds only types, add `import './<file>.js';` beside the `import type` in a test " +
        "that checks them. For a file tests run, read or serve by its path, add `import.meta.glob('./<file>');` " +
        'to each test that does. Otherwise import it from the test that checks it.',
    ).toEqual([]);
  });
});
