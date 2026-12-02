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
