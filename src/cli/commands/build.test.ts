import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import { buildOutputDir, deriveRealtimeManifest, readBackend } from './build.js';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes; nothing loads (#1504).
import.meta.glob('/src/cli/commands/{dev,validate}.ts');

const __dirname = dirname(fileURLToPath(import.meta.url));

describe('readBackend', () => {
  it('refuses a manifest that declares no backend, naming every answer', () => {
    expect(() => readBackend({ name: 'fixture' })).toThrow(/"backend".*"table".*"world".*"realtime"/s);
  });

  it('refuses a backend name it does not run', () => {
    expect(() => readBackend({ name: 'fixture', backend: 'tables' })).toThrow(/Got "tables", which is not a backend this engine runs/);
  });

  it.each(['table', 'world', 'realtime'])('takes "%s"', (backend) => {
    expect(readBackend({ backend })).toBe(backend);
  });
});

describe('deriveRealtimeManifest - the game version', () => {
  const game = { seats: { min: 1, max: 4 } };
  const config = { name: 'fixture', backend: 'realtime' };

  it('takes the version from package.json', () => {
    expect(deriveRealtimeManifest(config, { name: 'fixture', version: '1.1.12' }, game).version).toBe('1.1.12');
  });

  it.each([
    ['states no version', { name: 'fixture' }],
    ['states an empty one', { name: 'fixture', version: '  ' }],
  ])('fails the build, naming the file and key, when package.json %s, never defaulting to 1.0.0', (_, pkg) => {
    expect(() => deriveRealtimeManifest(config, pkg, game)).toThrow(/package\.json.*"version"/s);
  });

  it('refuses a colorPalette, which no real-time host sends to the page (#2115)', () => {
    expect(() => deriveRealtimeManifest({ ...config, colorPalette: [] }, { name: 'fixture', version: '1.1.12' }, game)).toThrow(
      'boardsmith.json "colorPalette" is for a table or world game',
    );
  });

  it('refuses a boardsmith.json that declares a version of its own, even a matching one', () => {
    expect(() => deriveRealtimeManifest({ ...config, version: '1.1.12' }, { name: 'fixture', version: '1.1.12' }, game)).toThrow(
      /boardsmith\.json.*"version".*package\.json/s,
    );
  });
});

describe('command build directories (WR-02, #391)', () => {
  const madeBy = {
    build: 'withCommandBuildDir',
    dev: 'makeCommandBuildDir',
    validate: 'withCommandBuildDir',
  } as const;
  for (const [command, maker] of Object.entries(madeBy)) {
    const src = readFileSync(join(__dirname, `${command}.ts`), 'utf-8');

    it(`${command} builds into its own subdirectory of .boardsmith`, () => {
      expect(src).toContain(`${maker}(cwd, '${command}'`);
      expect(src).not.toMatch(/join\(cwd, '\.boardsmith'\)/);
    });

    it(`${command} only removes its own build directory`, () => {
      const rmTargets = [...src.matchAll(/rmSync\(([^,)]+)/g)].map((m) => m[1].trim());
      const extra: Record<string, string> = { build: 'outDir', validate: 'scratch' };
      const own = ['tempDir', 'viteCacheDir', ...(extra[command] ? [extra[command]] : [])];
      expect(rmTargets.filter((target) => !own.includes(target))).toEqual([]);
    });
  }
});

describe('buildOutputDir', () => {
  // On Windows an absolute POSIX path resolves onto the current drive, as C:\tmp\out.
  it('honours an absolute --out-dir', () => {
    expect(buildOutputDir('/game', '/tmp/out')).toBe(resolve('/tmp/out'));
  });

  it('resolves a relative --out-dir against the project root', () => {
    expect(buildOutputDir('/game', 'build/web')).toBe(resolve('/game/build/web'));
  });

  it('defaults to dist under the project root', () => {
    expect(buildOutputDir('/game', undefined)).toBe(resolve('/game/dist'));
  });
});
