import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROBE_MARKER } from './temp-tree.probe.test.js';
import { VITEST_SCRIPT } from './installed-modules.test-helper.js';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes; nothing loads (#1504).
import.meta.glob(['/src/**/*.test.ts', '/docs/**/*.test.ts', '/scripts/**/*.test.mjs']);

// Links the files this test reads by path, so `--changed` runs it when one alone changes; nothing loads (#1418).
import.meta.glob('../../vitest.config.ts');

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const OWN_FILES = [
  'src/testing/temp-tree.test-helper.test.ts',
  'src/testing/temp-tree.probe.test.ts',
];

const includeGlobs = (): { root: string; suffix: string }[] => {
  const config = readFileSync(join(REPO, 'vitest.config.ts'), 'utf-8');
  const block = config.slice(config.indexOf('include: ['), config.indexOf(']', config.indexOf('include: [')));
  const globs = [...block.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  if (globs.length === 0) {
    throw new Error(
      "no include globs found in vitest.config.ts. The `include: [...]` array moved or changed "
      + 'quoting, and this gate went quiet rather than failing.',
    );
  }
  return globs.map((glob) => {
    const [root, suffix] = glob.split('/**/*');
    return { root, suffix };
  });
};

const walk = (dir: string): string[] => {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (name === 'node_modules' || name === 'dist') return [];
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
};

const testFiles = (): string[] =>
  includeGlobs()
    .flatMap(({ root, suffix }) => walk(join(REPO, root)).filter((f) => f.endsWith(suffix)))
    .map((f) => relative(REPO, f).split(sep).join('/'))
    .filter((f) => !OWN_FILES.includes(f))
    .sort();

const read = (file: string) => readFileSync(join(REPO, file), 'utf-8');

const filesUsingTempTrees = () =>
  testFiles().filter((file) => /mkdtemp|tempTree/.test(read(file)));

describe('#236: the temp tree has one owner', () => {
  it('removes the tree a bare test body made', () => {
    const output = execFileSync(
      process.execPath,
      // Named, since under a coding agent vitest picks a reporter that hides a passing test's logs.
      [VITEST_SCRIPT, 'run', '--reporter=default', 'src/testing/temp-tree.probe.test.ts'],
      { cwd: REPO, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] },
    );

    const marked = output.split('\n').find((line) => line.includes(PROBE_MARKER));
    expect(
      marked,
      `the probe run printed no "${PROBE_MARKER}" line, so it did not reach its `
      + `assertion and this test proved nothing. Its output was:\n${output}`,
    ).toBeDefined();

    const tree = (marked as string).slice((marked as string).indexOf(PROBE_MARKER) + PROBE_MARKER.length).trim();
    expect(tree).toContain('bs-temp-tree-probe-');
    expect(
      existsSync(tree),
      `${tree} outlived the run that made it. tempTree() recorded it but the `
      + 'afterAll in temp-tree.test-helper.ts did not remove it, which is #236 '
      + 'reopened.',
    ).toBe(false);
  });

  it('finds the test files to check', () => {
    // A derived list: a low count means the globs or the walk changed and every assertion below went quiet.
    expect(testFiles().length).toBeGreaterThanOrEqual(300);
    expect(filesUsingTempTrees().length).toBeGreaterThanOrEqual(40);
  });

  it.each(filesUsingTempTrees())('%s makes its temp trees through tempTree()', (file) => {
    expect(
      read(file),
      `${file} must get its temp directory from tempTree() in `
      + 'src/testing/temp-tree.test-helper.ts, which removes it when the file '
      + 'finishes. A hand-rolled mkdtemp makes the removal this file\'s job to '
      + 'remember, and that is what #236 was: two of 46 files had forgotten.',
    ).not.toMatch(/\bmkdtemp(Sync)?\s*\(/);
  });

  it.each(filesUsingTempTrees())('%s does not remove a temp tree itself', (file) => {
    const source = read(file);
    const trees = [...source.matchAll(/(?:const|let|var)?\s*([A-Za-z_$][\w$]*)\s*=\s*tempTree\(/g)]
      .map((m) => m[1]);
    expect(trees.length, `${file} calls tempTree() without naming the result`).toBeGreaterThan(0);
    for (const tree of new Set(trees)) {
      expect(
        source,
        `${file} removes ${tree} itself. tempTree() already owns it; a second `
        + 'removal is the half-ownership #236 was made of.',
      ).not.toMatch(new RegExp(String.raw`\brm(Sync|dir)?\(\s*${tree}\s*[,)]`));
    }
  });

  it('runs each test file in its own module registry', () => {
    // The owner's afterAll binds to the first importing file, so a module shared across files leaves trees unowned.
    expect(
      readFileSync(join(REPO, 'vitest.config.ts'), 'utf-8'),
      'temp-tree.test-helper.ts owns a temp tree per test FILE, which relies on '
      + "Vitest's default per-file module registry. Turning isolation off would "
      + 'leave every file after the first one leaking again.',
    ).not.toMatch(/isolate:\s*false/);
  });
});
