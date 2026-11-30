/** The guard scans' tracked-file lister reads git's NUL-separated list, so a name git would quote is listed as written (#1729, #1846). */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempTree } from '../src/testing/temp-tree.test-helper.ts';
import { trackedFiles } from './tracked-files.test-helper.mjs';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes; nothing loads (#1504).
import.meta.glob('/scripts/**/*.mjs');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('trackedFiles', () => {
  it('lists a tracked name holding a quote and a tab as written, and leaves out an untracked one', () => {
    const root = tempTree('bs-tracked-files-');
    mkdirSync(join(root, 'src'));
    const names = ['src/plain.ts', 'src/say "hi".ts', 'src/tab\there.ts'];
    for (const name of [...names, 'src/scratch.ts']) writeFileSync(join(root, name), '');
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', ...names], { cwd: root });
    expect(trackedFiles(['src'], root).sort()).toEqual([...names].sort());
  });

  it('is how every script lists tracked paths, so none reads a name git quoted', () => {
    const listers = trackedFiles(['scripts'])
      .filter((path) => path.endsWith('.mjs'))
      .flatMap((path) =>
        readFileSync(join(ROOT, path), 'utf-8')
          .split('\n')
          .flatMap((line, i) => (/'ls-files'/.test(line) && !(/'-z'/.test(line) && /'--others'/.test(line)) ? [`${path}:${i + 1}`] : [])),
      )
      .filter((site) => !site.startsWith('scripts/tracked-files.test-helper.mjs:'));
    expect(listers, 'List tracked paths with trackedFiles from scripts/tracked-files.test-helper.mjs, which reads git with -z.').toEqual([]);
  });
});
