// No import.meta.glob here, so importing this links a scan to nothing beyond its own globs (#1846).
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// Read with -z so git never quotes a name (#834, #1692).
export function trackedFiles(pathspecs, cwd = ROOT) {
  return execFileSync('git', ['ls-files', '-z', '--', ...pathspecs], { cwd, encoding: 'utf-8' }).split('\0').filter(Boolean);
}
