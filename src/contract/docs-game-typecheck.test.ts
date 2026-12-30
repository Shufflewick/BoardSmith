import { describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { playRealtime, type RealtimeGame } from '../realtime/index.js';
import { checkGame, checkHostedWorld } from '../stepped/testing.js';
import type { GameRules } from '../stepped/index.js';
import { consumerInstall, declaredPeers } from './consumer-install.test-helper.js';
import { gameTsConfig } from '../cli/lib/game-tsconfig.test-helper.js';
import { gameBlockFiles, markedDocBlocks } from './doc-typecheck-blocks.test-helper.js';
import { expectCleanCompile } from './vue-tsc-run.test-helper.js';
import gettingStarted from '../../docs/getting-started.md?raw';

const blocks = markedDocBlocks('game');
// A new project installs @vue/test-utils for its board tests, which the docs teach.
const root = consumerInstall({ entryPoints: [], alsoInstalled: [...declaredPeers(), '@vue/test-utils'] });
for (const [path, code] of gameBlockFiles(blocks)) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, code);
}
writeFileSync(
  join(root, 'game.tsconfig.json'),
  gameTsConfig(['docs/**/*.ts', 'docs/**/*.vue', 'src/cli/**/*.ts', 'src/cli/slash-command/aspects/**/*.vue']),
);
// Dynamic import: the docs' files exist only once written above, and every call is at the top of this file, where no test timeout applies (#1069).
const rulesOf = <Rules>(doc: string): Promise<Rules> => import(join(root, doc, 'src/rules/index.ts'));
const { game } = await rulesOf<{ game: GameRules<unknown> }>('docs/getting-started');
const { game: tableExample } = await rulesOf<{ game: GameRules<unknown> }>('src/cli/new-game/table');
const { game: worldExample } = await rulesOf<{ game: GameRules<unknown> }>('src/cli/new-game/world');
const { realtimeGame } = await rulesOf<{ realtimeGame: RealtimeGame<{ run: number[] }, true> }>('src/cli/new-game/realtime');

const pathsOf = (doc: string) => blocks.filter((block) => block.doc === doc).map((block) => block.path);

describe('the game code the docs teach (#511)', () => {
  it('marks the whole getting-started game for compiling: its rules and its tests', () => {
    expect(pathsOf('docs/getting-started')).toEqual(['src/rules/index.ts', 'tests/game.test.ts']);
  });

  it('quotes in getting-started only lines its rules hold, since the reader is told to find and change them (#2239)', () => {
    const [rules] = blocks.filter((block) => block.doc === 'docs/getting-started');
    const quoted = [...gettingStarted.matchAll(/(?<!-->\n)```ts\n([\s\S]*?)```/g)].map(([, code]) => code!);
    expect(quoted.length).toBeGreaterThan(0);
    for (const line of quoted) expect(rules!.code).toContain(`\n${line}`);
  });

  it('marks the rules, board and UI file of every aspect template for compiling (#645)', () => {
    for (const aspect of ['dice', 'hex-grid', 'playing-cards', 'square-grid']) {
      expect(pathsOf(`src/cli/slash-command/aspects/${aspect}`), aspect).toEqual(['src/rules/index.ts', 'src/ui/Board.vue', 'src/ui/index.ts']);
    }
  });

  it('reports zero vue-tsc errors for every block the docs mark as game code', () => {
    expectCleanCompile(
      root,
      'game.tsconfig.json',
      'the game code the docs, the aspect templates and the pages of AGENTS.md mark with "<!-- typecheck: game <path> -->" ' +
        '(<doc>/<path> is that block of <doc>.md)',
      'Fix the doc, not this test: a block an author copies must compile in their game as written, with ' +
        'its imports and the types the rules give it.',
    );
  }, 180_000);

  it('plays the getting-started game at its fewest and most seats with no hidden information leaked', () => {
    expect(checkGame(game, { maxStateBytes: 1_000_000 }).positions).toBeGreaterThan(0);
  }, 60_000);

  it("plays the examples in a new game's AGENTS.md (#2234)", () => {
    expect(checkGame(tableExample, { maxStateBytes: 1_000_000 }).positions).toBeGreaterThan(0);
    expect(checkHostedWorld(worldExample).positions).toBeGreaterThan(0);
    const steps = Array.from({ length: 200 }, () => ({ inputs: { 2: true as const }, reveal: 0 }));
    const raced = playRealtime(realtimeGame, { seed: 'race', seats: 2, steps });
    expect(raced.run).toEqual([0, 100]);
    expect(realtimeGame.outcome(raced)).toEqual({ winners: [2] });
  }, 60_000);
});
