import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, matchesGlob, relative, resolve, sep } from 'node:path';

// Reads every tracked file; vite cannot load all kinds as modules, so a glob over them breaks --changed.
const UNLINKABLE = new Set(['scripts/check-no-control-bytes.test.mjs']);

// picomatch's `dir/**` also matches `dir`.
const rerunsAll = (file, triggers) => triggers.some((glob) => matchesGlob(file, glob) || matchesGlob(file, glob.replace(/\/\*\*$/, '')));

// vitest names files with / on Windows too, so paths are compared resolved and reported with /.
const slashed = (path) => path.split(sep).join('/');

// vitest's own walk for `--changed`: which of these tests does a change to this file alone rerun?
async function rerunFor(vitest, file, tests) {
  vitest.config.related = [slashed(file)];
  return new Set((await vitest.getRelevantTestSpecifications(tests)).map((spec) => resolve(spec.moduleId)));
}

// The run's own narrowing (--lastFailed, a --changed run's cached failures) would change the walk's answer.
async function withPlainWalk(vitest, walk) {
  const { related, changed } = vitest.config;
  const { lastFailed } = vitest.config.cliOptions;
  vitest.config.changed = undefined;
  vitest.config.cliOptions.lastFailed = undefined;
  try {
    return await walk();
  } finally {
    Object.assign(vitest.config, { related, changed });
    vitest.config.cliOptions.lastFailed = lastFailed;
  }
}

async function judgeLinks(vitest, root, byTest) {
  const unloadable = [];
  const unlinked = new Map();
  // vitest counts a module it cannot load as changed by every change, so such a test's links say nothing.
  const everywhere = await rerunFor(vitest, resolve(root, '.reads-guard-no-such-file'), [...byTest.keys()]);
  for (const [test, read] of byTest) {
    if (everywhere.has(resolve(test))) {
      unloadable.push(test);
      continue;
    }
    const missing = [];
    for (const file of new Set(read.map((entry) => entry.file))) {
      if (resolve(root, file) !== resolve(test) && !(await rerunFor(vitest, resolve(root, file), [test])).has(resolve(test))) missing.push(file);
    }
    if (missing.length > 0) unlinked.set(test, missing);
  }
  return { unloadable, unlinked };
}

function unlinkedLine(test, read) {
  const sorted = read.sort();
  const shown = sorted.length > 5 ? `${sorted.slice(0, 5).join(', ')} and ${sorted.length - 5} more` : sorted.join(', ');
  return `  ${test} reads ${sorted.length} ${sorted.length === 1 ? 'file' : 'files'} it does not link: ${shown}`;
}

export function setup(project) {
  if (project.config.watch) return undefined;

  const root = project.config.root;
  const logDir = mkdtempSync(join(tmpdir(), 'bs-reads-guard-'));
  const log = join(logDir, 'reads.jsonl');
  writeFileSync(log, '');
  project.provide('readsGuard', { root, log });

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
    // An empty filter would make the walk cover every test in the repository.
    if (byTest.size === 0) return;
    const { unloadable, unlinked } = await withPlainWalk(project.vitest, () => judgeLinks(project.vitest, root, byTest));
    if (unloadable.length > 0) {
      throw new Error(
        'These tests link a file vite cannot load, so `vitest run --changed` (agent-policy verify) reruns them for every ' +
          `change and cannot tell what they read:\n${unloadable.map((test) => `  ${rel(test)} links a file vite cannot load`).join('\n')}\n` +
          "Link a file that is not a module as text: `import.meta.glob([...], { query: '?raw' })`.",
      );
    }
    if (unlinked.size === 0) return;
    throw new Error(
      'These tests read repository files they do not import, so `vitest run --changed` (agent-policy verify) does ' +
        `not run them when only those files change:\n${[...unlinked].map(([test, read]) => unlinkedLine(rel(test), read)).join('\n')}\n` +
        "Link what each test reads with `import.meta.glob(['/<folder>/**/*.<ext>'])` over the files it scans, " +
        'which loads nothing, or import the file.',
    );
  };
}
