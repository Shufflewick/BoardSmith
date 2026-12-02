import { describe, it, expect } from 'vitest';
import { execFile } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import { build } from 'esbuild';

import { cliBuildOptions } from '../cli/lib/build-cli.js';
import { REPO_ROOT } from '../cli/spawn-cli.test-helper.js';
import { INSTALLED_MODULES } from '../testing/installed-modules.test-helper.js';
import { tempTree } from '../testing/temp-tree.test-helper.js';
// These tests start the worker by its path; this links them to it, loading nothing (#1415).
import.meta.glob('./benchmark-worker.ts');

const ENGINE = join(REPO_ROOT, 'src/engine/index.ts');

// Hidden hands work only when the bot and the game share one engine copy (#697).
const RULES = `
import { Game, Player, Piece, Space, Action, eachPlayer, actionStep, type GameOptions } from ${JSON.stringify(ENGINE)};
import { objectives } from './bot.js';

class Card extends Piece<HighCardGame> {
  rank!: number;
}

class Hand extends Space<HighCardGame> {}

class HighCardGame extends Game<HighCardGame, Player> {
  picks: number[] = [];

  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Card, Hand]);
    for (const player of this.all(Player)) {
      const hand = this.create(Hand, \`hand-\${player.seat}\`);
      hand.player = player;
      hand.contentsVisibleToOwner();
      for (const rank of [1, 2]) hand.create(Card, \`card-\${player.seat}-\${rank}\`, { rank });
    }
    this.registerAction(
      Action.create<HighCardGame>('pick')
        .chooseFrom('value', { choices: [1, 2] })
        .validate((args, ctx) =>
          this.first(Hand, \`hand-\${ctx.player.seat}\`)!.all(Card).some((card) => card.rank === args.value),
        )
        .execute((args, ctx) => {
          const game = ctx.game as HighCardGame;
          game.picks.push(args.value as number);
          if (game.picks.length === game.players.length) {
            const [first, second] = game.picks;
            game.finish(first === second ? [...game.players] : [game.players[first > second ? 0 : 1]]);
          }
          return { success: true };
        }),
    );
    this.setFlow({ root: eachPlayer({ do: actionStep({ actions: ['pick'] }) }) });
  }
}

export const gameDefinition = {
  gameClass: HighCardGame,
  gameType: 'high-card',
  displayName: 'High Card',
  minPlayers: 2,
  maxPlayers: 2,
  bot: { objectives },
};
`;

const BOT = [
  'export const objectives = () => ({',
  "  'always': { checker: (game, playerIndex) => true, weight: 5 },",
  '});',
  '',
].join('\n');

const NIM_RULES = `
import { Game, Player, Action, loop, eachPlayer, actionStep, type GameOptions } from ${JSON.stringify(ENGINE)};
import { objectives } from './bot.js';

class NimGame extends Game<NimGame, Player> {
  stones = 21;

  constructor(options: GameOptions) {
    super(options);
    this.registerAction(
      Action.create<NimGame>('take')
        .chooseFrom('count', { choices: () => [1, 2, 3].filter((n) => n <= this.stones) })
        .execute((args, ctx) => {
          const game = ctx.game as NimGame;
          game.stones -= args.count as number;
          if (game.stones === 0) game.finish([ctx.player]);
        }),
    );
    this.setFlow({ root: loop({ maxIterations: 30, do: eachPlayer({ do: actionStep({ actions: ['take'] }) }) }) });
  }
}

export const gameDefinition = {
  gameClass: NimGame,
  gameType: 'nim',
  displayName: 'Nim',
  minPlayers: 2,
  maxPlayers: 2,
  bot: { objectives },
};
`;

const NIM_BOT = [
  'export const objectives = (game) => ({',
  "  'multiple-of-four': { checker: () => game.stones % 4 === 0, weight: 1 },",
  '});',
  '',
].join('\n');

function gameProject(rules = RULES, bot = BOT): string {
  const dir = tempTree('bs-benchmark-worker-401-');
  writeFileSync(join(dir, 'boardsmith.json'), JSON.stringify({ name: 'evolve-fixture', backend: 'table' }));
  mkdirSync(join(dir, 'src', 'rules'), { recursive: true });
  writeFileSync(join(dir, 'src', 'rules', 'index.ts'), rules);
  writeFileSync(join(dir, 'src', 'rules', 'bot.ts'), bot);
  return dir;
}

// Built at the top of the file, where no test timeout applies.
const INSTALLED = tempTree('bs-benchmark-worker-401-install-');
mkdirSync(join(INSTALLED, 'bin'));
copyFileSync(join(REPO_ROOT, 'bin', 'boardsmith.js'), join(INSTALLED, 'bin', 'boardsmith.js'));
copyFileSync(join(REPO_ROOT, 'package.json'), join(INSTALLED, 'package.json'));
symlinkSync(join(REPO_ROOT, 'src'), join(INSTALLED, 'src'), 'dir');
symlinkSync(INSTALLED_MODULES, join(INSTALLED, 'node_modules'), 'dir');
await build(cliBuildOptions(INSTALLED));

async function evolveWith(
  bin: string,
  flags: string[] = [],
  cwd = gameProject(),
): Promise<{ status: number | null; output: string; botTs: string }> {
  // Not spawnSync: vitest 3 fails the run when a test holds its worker for over a minute (#1333).
  const run = await promisify(execFile)(
    process.execPath,
    [bin, 'evolve-bot-weights', '--generations', '1', '--population', '2', '--mcts', '5', '--workers', '1', ...flags],
    { cwd, encoding: 'utf-8', env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' } },
  ).then(
    ({ stdout, stderr }) => ({ status: 0, stdout, stderr }),
    (error: { code?: unknown; stdout?: string; stderr?: string }) => ({
      status: typeof error.code === 'number' ? error.code : null,
      stdout: error.stdout ?? '',
      stderr: error.stderr ?? '',
    }),
  );
  return {
    status: run.status,
    output: stripVTControlCharacters(`${run.stdout}${run.stderr}`),
    botTs: readFileSync(join(cwd, 'src', 'rules', 'bot.ts'), 'utf-8'),
  };
}

function expectEvolvedInRealWorkers({ status, output }: { status: number | null; output: string }): void {
  // A 'Benchmark worker error' still lets the evolution finish, scoring 0, so the exit code alone would miss it.
  expect(output).not.toContain('Benchmark worker');
  expect(status, output).toBe(0);
  expect(output).toContain('Evolution complete');
  expect(output).toContain('Search: original ');
}

describe('evolve-bot-weights benchmarks in real workers, on the engine the game is built with (#401, #697)', () => {
  it('from this checkout, where the CLI runs the TypeScript sources', async () => {
    expectEvolvedInRealWorkers(await evolveWith(join(REPO_ROOT, 'bin', 'boardsmith.js')));
  }, 180_000);

  it('from an installed package, where the CLI runs the built bundle', async () => {
    expectEvolvedInRealWorkers(await evolveWith(join(INSTALLED, 'bin', 'boardsmith.js')));
  }, 180_000);
});

describe('evolve-bot-weights --seed is reproducible whatever the worker count (#699)', () => {
  async function decided(bin: string, flags: string[]): Promise<string> {
    const run = await evolveWith(bin, flags, gameProject(NIM_RULES, NIM_BOT));
    expectEvolvedInRealWorkers(run);
    const results = run.output.slice(run.output.indexOf('=== Evolution Results'), run.output.search(/=== Done|No improvement confirmed, so/));
    return `${results}\n${run.botTs.replace(/^\/\/ Weight Evolution \(.*\):$/m, '')}`;
  }

  it('evolves the same weights from the same seed, on one worker or three', async () => {
    const bin = join(REPO_ROOT, 'bin', 'boardsmith.js');
    const flags = ['--population', '4', '--mcts', '10', '--seed', 'repeatable'];
    const onOne = await decided(bin, flags);
    expect(onOne).toContain('Search: original ');
    expect(await decided(bin, flags)).toBe(onOne);
    expect(await decided(bin, [...flags, '--workers', '3'])).toBe(onOne);
  }, 300_000);
});
