import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';

import { boardsmithSourceEntries, cliMonorepoRoot } from './game-runtime.js';

function declaredSpecifiers(): string[] {
  const manifest = JSON.parse(readFileSync(join(cliMonorepoRoot, 'package.json'), 'utf-8')) as {
    exports: Record<string, unknown>;
  };
  return Object.keys(manifest.exports).map((subpath) =>
    posix.join('@boardsmith/engine', subpath),
  );
}

describe('@boardsmith/engine/* resolution is derived from the package exports', () => {
  it('serves every entrypoint the package declares', () => {
    const entries = boardsmithSourceEntries();
    const missing = declaredSpecifiers().filter((specifier) => !entries.has(specifier));
    expect(missing).toEqual([]);
  });

  it('points every one of them at a file that is really there', () => {
    const absent = [...boardsmithSourceEntries()]
      .filter(([, file]) => !existsSync(file))
      .map(([specifier, file]) => `${specifier} -> ${file}`);
    expect(absent).toEqual([]);
  });

  it('resolves @boardsmith/engine/stepped', () => {
    expect(boardsmithSourceEntries().get('@boardsmith/engine/stepped')).toBe(
      resolve(cliMonorepoRoot, 'src/stepped/index.ts'),
    );
  });

  it('resolves a nested subpath the old layout guess could not reach', () => {
    expect(boardsmithSourceEntries().get('@boardsmith/engine/stepped/ui')).toBe(
      resolve(cliMonorepoRoot, 'src/stepped/ui/index.ts'),
    );
  });

  it('invents nothing for a specifier the package does not export', () => {
    expect(boardsmithSourceEntries().has('@boardsmith/engine/wrold')).toBe(false);
  });
});
