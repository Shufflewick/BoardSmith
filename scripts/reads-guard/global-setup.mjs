import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, matchesGlob, relative, resolve, sep } from 'node:path';

// Reads every tracked file; vite cannot load all kinds as modules, so a glob over them breaks --changed.
const UNLINKABLE = new Set(['scripts/check-no-control-bytes.test.mjs']);
// Files vite cannot load as modules, so no glob can link them: tsconfig.json is JSON with comments.
const UNLINKABLE_FILES = new Set(['tsconfig.json']);

// picomatch's `dir/**` also matches `dir`.
const rerunsAll = (file, triggers) => triggers.some((glob) => matchesGlob(file, glob) || matchesGlob(file, glob.replace(/\/\*\*$/, '')));

export function setup(project) {
  if (project.config.watch) return undefined;

  const root = project.config.root;
  const logDir = mkdtempSync(join(tmpdir(), 'bs-reads-guard-'));
  const log = join(logDir, 'reads.jsonl');
  writeFileSync(log, '');
  project.provide('readsGuard', { root, log });

  // vitest names files with / on Windows too, so paths are compared resolved and reported with /.
  const slashed = (path) => path.split(sep).join('/');
  const rel = (path) => slashed(relative(root, path));
  return async () => {
    const reads = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
    rmSync(logDir, { recursive: true, force: true });
    // Untracked too, so a new file is checked before its first commit.
    const files = new Set(
      execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0'),
    );
    const byTest = Map.groupBy(
      reads.filter(({ test, file }) => files.has(file) && !UNLINKABLE_FILES.has(file) && !UNLINKABLE.has(rel(test)) && !rerunsAll(`${slashed(root)}/${file}`, project.config.forceRerunTriggers)),
      ({ test }) => test,
    );
    const unlinked = new Map();
    for (const [test, read] of byTest) {
      // vitest's own walk for `--changed`: it loads modules no test loaded and drops `?raw` and other query imports.
      const linked = await project.vitest.specifications.getTestDependencies(project.createSpecification(test)).catch((error) => {
        throw new Error(
          `${rel(test)} links a file vite cannot load as a module, so \`vitest run --changed\` fails for every change ` +
            `(${error.id ? rel(error.id) : 'a linked file'}: ${error.message}). Take it out of the test's glob, and if the test ` +
            'reads it, add it to UNLINKABLE_FILES in scripts/reads-guard/global-setup.mjs.',
        );
      });
      const deps = new Set([...linked].map((dep) => resolve(dep)));
      const missing = read.map(({ file }) => file).filter((file) => resolve(root, file) !== resolve(test) && !deps.has(resolve(root, file)));
      if (missing.length > 0) unlinked.set(test, missing);
    }
    if (unlinked.size === 0) return;

    const lines = [...unlinked].map(([test, read]) => {
      const sorted = read.sort();
      const shown = sorted.length > 5 ? `${sorted.slice(0, 5).join(', ')} and ${sorted.length - 5} more` : sorted.join(', ');
      return `  ${rel(test)} reads ${sorted.length} ${sorted.length === 1 ? 'file' : 'files'} it does not link: ${shown}`;
    });
    throw new Error(
      'These tests read repository files they do not import, so `vitest run --changed` (agent-policy verify) does ' +
        `not run them when only those files change:\n${lines.join('\n')}\n` +
        "Link what each test reads with `import.meta.glob(['/<folder>/**/*.<ext>'])` over the files it scans, " +
        "which loads nothing (a glob with `{ query: '?raw' }` does not link), or import the file.",
    );
  };
}
