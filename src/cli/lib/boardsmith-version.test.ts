import { describe, it, expect, vi } from 'vitest';
import { promises as fs, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { isRelease, readBoardsmithVersion } from './boardsmith-version.js';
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

describe('isRelease (#942, #2234)', () => {
  it.each([
    [['my-game', 'node_modules', '@boardsmith/engine'], true],
    [['.npm', '_npx', 'a1b2', 'node_modules', '@boardsmith/engine'], true],
    [['BoardSmith'], false],
  ])('answers for a copy at %j: %s', (parts, release) => {
    expect(isRelease(join('/home', ...parts))).toBe(release);
  });

  it('calls this repository no release', () => {
    expect(isRelease(REPO_ROOT)).toBe(false);
  });
});
