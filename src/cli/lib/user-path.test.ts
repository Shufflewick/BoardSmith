import { readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

import { projectDirOption, resolveUserPath } from './user-path.js';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes (#1504).
import.meta.glob(['/src/cli/**/*.ts', '!**/*.test.ts']);

// On Windows an absolute POSIX path resolves onto the current drive, as C:\repo\root.
const onDisk = (path: string) => resolve(path);

describe('resolveUserPath', () => {
  it('honours an absolute path as given', () => {
    expect(resolveUserPath('/repo/root', '/tmp/out')).toBe(onDisk('/tmp/out'));
  });

  it('resolves a relative path against the base', () => {
    expect(resolveUserPath('/repo/root', 'dist')).toBe(onDisk('/repo/root/dist'));
    expect(resolveUserPath('/repo/root', '.boardsmith/tarballs')).toBe(onDisk('/repo/root/.boardsmith/tarballs'));
  });

  it('resolves a path that climbs out of the base', () => {
    expect(resolveUserPath('/repo/root', '../sibling/out')).toBe(onDisk('/repo/sibling/out'));
  });

  it('normalises redundant segments', () => {
    expect(resolveUserPath('/repo/root', './out/./sub/')).toBe(onDisk('/repo/root/out/sub'));
  });

  it('expands a leading ~ to the home directory', () => {
    // A quoted argument or config value arrives with a literal ~, which would make a directory named ~.
    expect(resolveUserPath('/repo/root', '~/out')).toBe(join(homedir(), 'out'));
    expect(resolveUserPath('/repo/root', '~')).toBe(homedir());
  });

  it('leaves a ~ that is part of a name alone', () => {
    expect(resolveUserPath('/repo/root', '~cache')).toBe(onDisk('/repo/root/~cache'));
  });

  it('rejects an empty path rather than silently returning the base', () => {
    expect(() => resolveUserPath('/repo/root', '')).toThrow(/empty/i);
    expect(() => resolveUserPath('/repo/root', '   ')).toThrow(/empty/i);
  });
});

describe('projectDirOption', () => {
  it('uses the invocation directory only when --project is omitted', () => {
    expect(projectDirOption(undefined)).toBe(process.cwd());
  });

  it('rejects an empty --project rather than running on the invocation directory', () => {
    expect(() => projectDirOption('')).toThrow(/empty/i);
  });

  it('expands a quoted leading ~ to the home directory', () => {
    expect(projectDirOption('~/game')).toBe(join(homedir(), 'game'));
  });

  it('resolves a relative --project against the invocation directory', () => {
    expect(projectDirOption('game')).toBe(join(process.cwd(), 'game'));
  });
});

describe('the CLI has one way to resolve a user-supplied path', () => {
  const cliDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

  const files = readdirSync(cliDir, { recursive: true, encoding: 'utf-8' })
    .filter((path) => path.endsWith('.ts'))
    .filter((path) => !path.endsWith('.test.ts') && !path.endsWith('.test-helper.ts'))
    .filter((path) => !path.includes('__fixtures__'))
    .map((path) => ({ path, text: readFileSync(join(cliDir, path), 'utf-8') }));

  it('reads the CLI tree it thinks it is reading', () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it('never joins an output directory onto the invocation directory', () => {
    const offenders = files
      .filter(({ text }) => /join\(\s*(?:cwd|process\.cwd\(\))\s*,\s*out(?:Dir|putDir)\b/.test(text))
      .map(({ path }) => path);
    expect(offenders).toEqual([]);
  });

  it('turns --project into a directory only through projectDirOption', () => {
    const offenders = files
      .filter(({ text }) => /options\.project\s*\?\?/.test(text))
      .map(({ path }) => path);
    expect(offenders).toEqual([]);
  });

  it('expands a leading ~ in exactly one place', () => {
    const offenders = files
      .filter(({ path }) => path !== 'lib/user-path.ts')
      .filter(({ text }) => /\/\^~/.test(text) || text.includes("startsWith('~')"))
      .filter(({ text }) => text.includes('homedir()') || text.includes('env.HOME'))
      .map(({ path }) => path);
    expect(offenders).toEqual([]);
  });
});
