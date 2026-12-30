import { describe, it, expect, vi } from 'vitest';
import { generateScaffoldFiles } from './project-scaffold.js';
import { REGISTRY } from './project-paths.js';

vi.mock('./boardsmith-version.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./boardsmith-version.js')>()),
  boardsmithInstallKind: () => 'npx-cache',
  readBoardsmithVersion: () => '4.5.6',
}));

describe('a game made with a released BoardSmith (#2234)', () => {
  const files = Object.fromEntries(
    generateScaffoldFiles({ name: 'my-game', displayName: 'My Game', description: 'A game', backend: 'table' }, '/tmp/my-game').map(({ path, content }) => [path, content]),
  );

  it('installs exactly that version, from the registry its .npmrc names', () => {
    expect(JSON.parse(files['package.json']!).dependencies['@boardsmith/engine']).toBe('4.5.6');
    expect(files['.npmrc']).toBe(`@boardsmith:registry=${REGISTRY}\n`);
  });

  it('needs no paths in its TypeScript config, since it holds the only copy of each package', () => {
    expect(Object.keys(JSON.parse(files['tsconfig.json']!))).toEqual(['extends', 'include']);
  });
});
