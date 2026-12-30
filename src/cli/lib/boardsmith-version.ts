import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, parse, sep } from 'node:path';
import { PACKAGE_NAME } from './project-paths.js';
import { readIfExistsSync } from './read-if-exists.js';

// Walks up to BoardSmith's package.json because this module sits at a different depth in the source tree and the dist bundle (#723).

let cachedRoot: { dir: string; version: string } | undefined;

function findPackage(): { dir: string; version: string } {
  if (cachedRoot !== undefined) {
    return cachedRoot;
  }

  const startDir = dirname(fileURLToPath(import.meta.url));
  let dir = startDir;

  for (;;) {
    const raw = readIfExistsSync(join(dir, 'package.json'), (p) => readFileSync(p, 'utf-8'));
    let pkg: { name?: unknown; version?: unknown } | undefined;
    try {
      pkg = raw === undefined ? undefined : JSON.parse(raw);
    } catch {
      // Not JSON, so not BoardSmith's own: keep walking up.
    }
    if (pkg?.name === PACKAGE_NAME) {
      cachedRoot = { dir, version: pkg.version as string };
      return cachedRoot;
    }

    const parent = dirname(dir);
    if (parent === dir || parse(dir).root === dir) {
      throw new Error(
        `Could not find BoardSmith's own package.json in any folder above ${startDir}, so this ` +
          `copy of BoardSmith is incomplete. Reinstall BoardSmith and run the command again.`
      );
    }
    dir = parent;
  }
}

export function readBoardsmithVersion(): string {
  return findPackage().version;
}

export function boardsmithPackageRoot(): string {
  return findPackage().dir;
}

// npm installs a release under a node_modules folder, npx's cache included. A clone or a downloaded copy of the source is anywhere else.
export function isRelease(root: string): boolean {
  return root.split(sep).includes('node_modules');
}
