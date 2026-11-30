/**
 * The repository's own test files, for the scans that hold one rule across the
 * whole suite: no wall-clock budget (#360), no unexplained in-test module load
 * (#365), no fixture program writing outside a sandbox (#430).
 *
 * `trackedTestFiles(['src', 'scripts'])` is every tracked `*.test.ts` and
 * `*.test.mjs` under those directories, with its text. Tracked, so a scratch
 * file a person has not added yet is not a finding.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { trackedFiles } from './tracked-files.test-helper.mjs';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes; nothing loads (#1504).
import.meta.glob('/{src,docs,scripts}/**/*.test.{ts,mjs}');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export function trackedTestFiles(dirs) {
  return trackedFiles(dirs)
    .filter((path) => /\.test\.(?:ts|mjs)$/.test(path))
    .map((path) => ({ path, text: readFileSync(join(ROOT, path), 'utf-8') }));
}
