// Not always <checkout>/node_modules: a worktree resolves packages from the main checkout's install (#287).
import { mkdirSync, readdirSync, symlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PACKAGE_NAME } from '../cli/lib/project-paths.js';

const MARKER = `${sep}node_modules${sep}`;

function installedModules(): string {
  let entry: string;
  try {
    entry = createRequire(import.meta.url).resolve('typescript');
  } catch {
    throw new Error(
      'BoardSmith\'s packages are not installed where Node can find them from this checkout. ' +
        'Run `npm install` in the BoardSmith checkout (for a worktree, in the main checkout it was made from).',
    );
  }
  return entry.slice(0, entry.lastIndexOf(MARKER) + MARKER.length - 1);
}

export const INSTALLED_MODULES = installedModules();

// Run as `node <script>`: node_modules/.bin/vitest is a shell script, which Windows cannot run.
export const VITEST_SCRIPT = join(INSTALLED_MODULES, 'vitest', 'vitest.mjs');

const CHECKOUT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// npm makes the @boardsmith folder first, which a symlink into it needs.
export function linkBoardsmith(modules: string, target: string): void {
  const link = join(modules, PACKAGE_NAME);
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(target, link, 'junction');
}

export function linkGameModules(projectDir: string): void {
  const modules = join(projectDir, 'node_modules');
  mkdirSync(modules, { recursive: true });
  for (const name of readdirSync(INSTALLED_MODULES)) symlinkSync(join(INSTALLED_MODULES, name), join(modules, name), 'dir');
  linkBoardsmith(modules, CHECKOUT);
}
