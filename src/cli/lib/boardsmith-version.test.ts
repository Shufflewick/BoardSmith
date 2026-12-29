import { describe, it, expect, vi } from 'vitest';
import { promises as fs, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { boardsmithInstallKind, readBoardsmithVersion } from './boardsmith-version.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';

// Links the files this test reads by path, so --changed runs it when one alone changes (#1418).
import.meta.glob(['../cli.ts', '../pipeline-cli.ts']);

const denyNextRead = vi.hoisted(() => ({ on: false }));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const readFileSync = ((...args: Parameters<typeof actual.readFileSync>) => {
    if (!denyNextRead.on) return actual.readFileSync(...args);
    denyNextRead.on = false;
    throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
  }) as typeof actual.readFileSync;
  return { ...actual, readFileSync };
});

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, '..', '..', '..');

describe('readBoardsmithVersion', () => {
  it('returns the version field of the repo\'s own package.json', async () => {
    const pkgRaw = await fs.readFile(join(REPO_ROOT, 'package.json'), 'utf-8');
    const pkg = JSON.parse(pkgRaw);
    expect(readBoardsmithVersion()).toBe(pkg.version);
  });

  it('matches a semver-shaped string', () => {
    expect(readBoardsmithVersion()).toMatch(/^\d+\.\d+\.\d+/);
  });

  it.each(['cli.ts', 'pipeline-cli.ts'])('src/cli/%s contains no hardcoded quoted semver literal passed to .version()', async (file) => {
    const cliSource = await fs.readFile(join(REPO_ROOT, 'src', 'cli', file), 'utf-8');
    expect(cliSource).not.toMatch(/\.version\(['"]\d/);
  });

  it('names a package.json it cannot read rather than walking past it (#1174)', async () => {
    vi.resetModules();
    // Dynamic import: a fresh copy of the module, whose found package is not cached yet.
    const { readBoardsmithVersion: fresh } = await import('./boardsmith-version.js');
    denyNextRead.on = true;
    expect(() => fresh()).toThrow(/Could not read .*package\.json \(EACCES\)/);
  });
});

describe('boardsmithInstallKind (#942, #1007)', () => {
  const packageAt = (parts: string[], options: { git: boolean }) => {
    const tree = tempTree('bs-install-kind-');
    const dir = join(tree, ...parts);
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@boardsmith/engine', version: '0.0.0' }));
    if (options.git) mkdirSync(join(dir, '.git'));
    return dir;
  };

  it('calls a git clone outside node_modules a source checkout', () => {
    expect(boardsmithInstallKind(packageAt(['BoardSmith'], { git: true }))).toBe('checkout');
  });

  it('calls a worktree, whose .git is a file, a source checkout', () => {
    const dir = packageAt(['BoardSmith'], { git: false });
    writeFileSync(join(dir, '.git'), 'gitdir: elsewhere\n');
    expect(boardsmithInstallKind(dir)).toBe('checkout');
  });

  it('calls a copy in a game\'s node_modules an installed copy, even with a .git', () => {
    expect(boardsmithInstallKind(packageAt(['my-game', 'node_modules', '@boardsmith/engine'], { git: true }))).toBe('installed');
  });

  it('calls an unpacked package with no .git an installed copy', () => {
    expect(boardsmithInstallKind(packageAt(['boardsmith'], { git: false }))).toBe('installed');
  });

  it('calls a copy in npm\'s _npx cache the npx cache', () => {
    expect(boardsmithInstallKind(packageAt(['.npm', '_npx', 'a1b2', 'node_modules', '@boardsmith/engine'], { git: false }))).toBe('npx-cache');
  });

  it('calls this repository a source checkout', () => {
    expect(boardsmithInstallKind(REPO_ROOT)).toBe('checkout');
  });
});
