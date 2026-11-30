/**
 * The one way a guard scan lists tracked paths. It has no `import.meta.glob`, so importing it links
 * a scan to nothing beyond what that scan globs itself, and `vitest run --changed` does not run it
 * on every test edit (#1846).
 */
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Every tracked path matching `pathspecs` (all of them when empty), read with `-z` so git never quotes a name (#834, #1692). */
export function trackedFiles(pathspecs, cwd = ROOT) {
  return execFileSync('git', ['ls-files', '-z', '--', ...pathspecs], { cwd, encoding: 'utf-8' }).split('\0').filter(Boolean);
}
