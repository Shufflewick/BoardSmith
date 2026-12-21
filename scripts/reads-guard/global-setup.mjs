import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, matchesGlob, relative, resolve, sep } from 'node:path';

// Reads every tracked file; vite cannot load all kinds as modules, so a glob over them breaks --changed.
const UNLINKABLE = new Set(['scripts/check-no-control-bytes.test.mjs']);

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
    if (reads.length === 0) return;
    // Untracked too, so a new file is checked before its first commit.
    const files = new Set(
      execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0'),
    );
    const byTest = Map.groupBy(
      reads.filter(({ test, file }) => files.has(file) && !UNLINKABLE.has(rel(test)) && !rerunsAll(`${slashed(root)}/${file}`, project.config.forceRerunTriggers)),
      ({ test }) => test,
    );
    // An empty filter would make the walk below cover every test in the repository.
    if (byTest.size === 0) return;
    const unlinked = new Map();
    const { vitest } = project;
    const { related, changed } = vitest.config;
    const { lastFailed } = vitest.config.cliOptions;
    // The run's own narrowing (--lastFailed, a --changed run's cached failures) would change the walk's answer.
    vitest.config.changed = undefined;
    vitest.config.cliOptions.lastFailed = undefined;
    const unloadable = [];
    try {
      // vitest counts a module it cannot load as changed by every change, so such a test's links say nothing.
      vitest.config.related = [slashed(resolve(root, '.reads-guard-no-such-file'))];
      const everywhere = new Set((await vitest.getRelevantTestSpecifications([...byTest.keys()])).map((spec) => resolve(spec.moduleId)));
      for (const [test, read] of byTest) {
        if (everywhere.has(resolve(test))) {
          unloadable.push(test);
          continue;
        }
        const missing = [];
        for (const file of new Set(read.map((entry) => entry.file))) {
          if (resolve(root, file) === resolve(test)) continue;
          // vitest's own walk for `--changed`: does a change to this file alone rerun the test?
          vitest.config.related = [slashed(resolve(root, file))];
          const rerun = await vitest.getRelevantTestSpecifications([test]);
          if (!rerun.some((spec) => resolve(spec.moduleId) === resolve(test))) missing.push(file);
        }
        if (missing.length > 0) unlinked.set(test, missing);
      }
    } finally {
      Object.assign(vitest.config, { related, changed });
      vitest.config.cliOptions.lastFailed = lastFailed;
    }
    if (unloadable.length > 0) {
      throw new Error(
        'These tests link a file vite cannot load, so `vitest run --changed` (agent-policy verify) reruns them for every ' +
          `change and cannot tell what they read:\n${unloadable.map((test) => `  ${rel(test)} links a file vite cannot load`).join('\n')}\n` +
          "Link a file that is not a module as text: `import.meta.glob([...], { query: '?raw' })`.",
      );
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
        'which loads nothing, or import the file.',
    );
  };
}
