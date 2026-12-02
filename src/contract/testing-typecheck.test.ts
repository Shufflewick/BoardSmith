// The test imports nothing else, notably not vitest, whose types pull in Node's and hide the fault (#411).
import { describe, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { generateSmokeSpecTs } from '../cli/lib/project-scaffold.js';
import { gameTsConfig } from '../cli/lib/game-tsconfig.test-helper.js';
import { consumerInstall } from './consumer-install.test-helper.js';
import { expectCleanCompile } from './vue-tsc-run.test-helper.js';

const GAME_TEST = `import { createTestGame, preloadSeatRenderer, renderAsSeat, type TestGame } from 'boardsmith/testing';
import type { Game } from 'boardsmith';

export async function renderSeatOne(game: TestGame<Game>): Promise<string> {
  await preloadSeatRenderer();
  const wrapper = await renderAsSeat(game, 1);
  return wrapper.html();
}

export const create = createTestGame;
`;

describe("`boardsmith/testing` type-checks under a game's browser tsconfig (#411, #1578)", () => {
  it('reports zero vue-tsc errors for a game test that imports it, with no @vue/test-utils in the game', () => {
    const root = consumerInstall({ entryPoints: [] });
    mkdirSync(join(root, 'tests'), { recursive: true });
    writeFileSync(join(root, 'tests', 'seat.test.ts'), GAME_TEST);
    writeFileSync(join(root, 'game.tsconfig.json'), gameTsConfig(['tests/**/*']));

    expectCleanCompile(
      root,
      'game.tsconfig.json',
      'a game test that imports boardsmith/testing under the tsconfig `boardsmith init` writes, which has no ' +
        'Node types, holding only our production closure and the toolchain a game brings',
      'A "Cannot find module \'node:...\'" or a missing `process` member means Node-only code is reachable from ' +
        'the entry\'s types: keep it behind a declaration, as package.json "imports" does for ' +
        '`#testing/project-test-utils` (see src/testing/project-test-utils.d.ts). A "Cannot find module" for a ' +
        'package means the entry imports something BoardSmith does not install for the game -- declare it in ' +
        '"dependencies" and refresh package-lock.json.',
    );
  }, 180_000);

  it('reports zero vue-tsc errors for a game holding only the smoke spec `boardsmith init` writes (#1306)', () => {
    const root = consumerInstall({ entryPoints: [] });
    mkdirSync(join(root, 'tests', 'browser'), { recursive: true });
    writeFileSync(join(root, 'tests', 'browser', 'smoke.spec.ts'), generateSmokeSpecTs(['move']));
    writeFileSync(join(root, 'game.tsconfig.json'), gameTsConfig(['tests/**/*']));

    expectCleanCompile(
      root,
      'game.tsconfig.json',
      'a game whose only file is the smoke spec importing boardsmith/testing/browser, under the tsconfig ' +
        '`boardsmith init` writes, which has no Node types',
      'A "Cannot find name \'process\'" means a file the entry reaches reads `process` without referencing ' +
        'src/types/node-globals.d.ts, so it compiles only when something else (the `boardsmith` entry) brings it in.',
    );
  }, 180_000);
});
