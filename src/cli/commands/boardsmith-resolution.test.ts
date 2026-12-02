import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { boardsmithSourceEntries, cliMonorepoRoot } from './game-runtime.js';
import { PLATFORM_ENTRYPOINTS } from '../../contract/fingerprint.js';

function declaredSpecifiers(): string[] {
  const manifest = JSON.parse(readFileSync(join(cliMonorepoRoot, 'package.json'), 'utf-8')) as {
    exports: Record<string, unknown>;
  };
  return Object.keys(manifest.exports).map((subpath) =>
    subpath === '.' ? 'boardsmith' : `boardsmith/${subpath.replace(/^\.\//, '')}`,
  );
}

describe('boardsmith/* resolution is derived from the package exports', () => {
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

  it('resolves boardsmith/world, the entry whose absence was the trap', () => {
    expect(boardsmithSourceEntries().get('boardsmith/world')).toBe(
      resolve(cliMonorepoRoot, 'src/world/index.ts'),
    );
  });

  it('resolves a nested subpath the old layout guess could not reach', () => {
    expect(boardsmithSourceEntries().get('boardsmith/ui/auto-ui')).toBe(
      resolve(cliMonorepoRoot, 'src/ui/components/auto-ui/index.ts'),
    );
  });

  it('resolves the CSS exports, which are files rather than modules', () => {
    expect(boardsmithSourceEntries().get('boardsmith/ui/animation/drag-drop.css')).toBe(
      resolve(cliMonorepoRoot, 'src/ui/animation/drag-drop.css'),
    );
  });

  it('invents nothing for a specifier the package does not export', () => {
    expect(boardsmithSourceEntries().has('boardsmith/wrold')).toBe(false);
  });

  it('exports every entrypoint the contract fingerprints', () => {
    const entries = boardsmithSourceEntries();
    const unexported = PLATFORM_ENTRYPOINTS.map((entry) => entry.specifier).filter(
      (specifier) => !entries.has(specifier),
    );
    expect(unexported).toEqual([]);
  });
});
