import { describe, it, expect } from 'vitest';
import { createVitest } from 'vitest/node';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// Links this guard to the code and tests it checks, so `--changed` runs it when one changes; nothing loads.
import.meta.glob(['/src/**', '!/src/**/*.md', '/docs/**/*.test.ts', '/scripts/**/*.test.mjs']);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const GUARD = fileURLToPath(import.meta.url);

// Untracked files too, so a new file is checked before its first commit.
const source = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'src', ':!*.md', ':!*.test.ts', ':!*.d.ts'], { cwd: ROOT, encoding: 'utf-8' })
  .split('\0')
  .filter(Boolean);

// Asks the walk `--changed` does which tests a change to each file alone reruns, here where no test timeout applies (#354).
const vitest = await createVitest('test', { watch: false }, { root: ROOT });
// vitest compares forward-slash paths, Windows ones included.
const rerunFor = async (file) => {
  vitest.config.related = [file.split(sep).join('/')];
  return new Set((await vitest.getRelevantTestSpecifications()).map((spec) => resolve(spec.moduleId)));
};
// Tests that check no file in particular: one linking a module vite cannot load reruns for every change, and one linking this guard reaches all of src/ through its glob.
const unspecific = new Set([...(await rerunFor(join(ROOT, 'src', '.no-such-file'))), ...(await rerunFor(GUARD))]);
const unlinked = [];
for (const file of source) {
  const reruns = await rerunFor(join(ROOT, file));
  if (![...reruns].some((test) => !unspecific.has(test))) unlinked.push(file);
}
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
