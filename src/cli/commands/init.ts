import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync, rmSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { styleText } from 'node:util';
import ora from 'ora';
import {
  generateScaffoldFiles,
  getRequiredDirectories,
  boardsmithDependencySpec,
  toPascalCase,
  toDisplayName,
  type GeneratedFile,
  type ProjectConfig,
  generateSmokeSpecTs,
  tableUiFiles,
} from '../lib/project-scaffold.js';
import {
  generateWorldA11yTestTs,
  generateWorldBoardVue,
  generateWorldElementsTs,
  generateWorldGameTs,
  generateWorldUisTs,
  generateWorldReadme,
  generateWorldRulesIndexTs,
  generateWorldTestTs,
  generateWorldTs,
  worldScaffoldStatus,
} from '../lib/world-scaffold.js';
import { worldEntryFiles } from '../lib/world-entry.js';
import { realtimeScaffoldFiles } from '../lib/realtime-scaffold.js';
import { nextScaffoldFiles } from '../lib/next-scaffold.js';
import { SMOKE_SPEC_PATH } from '../../testing/browser-smoke-verdict.js';
import { ingestArchiveCommand, rulebookArchivePaths } from './ingest-archive.js';
import { ingestHookAdvice, installIngestHook } from '../lib/ingest-hook.js';
import { assertGameName } from '../lib/user-name.js';
import { gitOutput } from '../lib/git-output.js';
import { boardsmithInstallKind, boardsmithPackageRoot } from '../lib/boardsmith-version.js';

export interface InitOptions {
  // A flag on init, not a separate step: sessions always run init but skipped every separate archive step tried.
  rulebook?: string;
  edition?: string;
  additionalSource?: string[];
  withoutRulebook?: boolean;
  // A flag, not a prompt: init mostly runs from subagents and CI with no TTY, where a prompt hangs or needs a silent default.
  world?: boolean;
  intoExisting?: boolean;
  sim?: boolean;
  realtime?: boolean;
  next?: boolean;
}

interface ProjectScaffold {
  config(name: string): ProjectConfig;
  sources(config: ProjectConfig): GeneratedFile[];
  printNextSteps(firstSteps: string[]): void;
}

const TABLE_SCAFFOLD: ProjectScaffold = {
  config: (name) => ({
    name,
    backend: 'table',
    displayName: toDisplayName(name),
    description: 'A fun game for 2-4 players',
    playerCount: { min: 2, max: 4 },
    audience: 'casual',
    tags: ['card-game'],
  }),

  sources: (config) => [...tableRulesFiles(config), ...tableUiFiles(config, ['draw', 'play'])],

  printNextSteps: (firstSteps) => {
    console.log(`
${styleText('cyan', 'Next steps:')}

${firstSteps.map((step) => `  ${step}`).join('\n')}
  boardsmith dev

${styleText('dim', 'This will start the development server and open player tabs in your browser.')}

${styleText('cyan', 'Everything else runs through the same CLI:')}

  ${styleText('dim', 'boardsmith test')}      ${styleText('dim', "- run your game's tests")}
  ${styleText('dim', 'boardsmith simulate')}  ${styleText('dim', '- play seeded games headlessly and report their balance')}
  ${styleText('dim', 'boardsmith lint')}      ${styleText('dim', '- check for BoardSmith pitfalls')}
  ${styleText('dim', 'boardsmith build')}     ${styleText('dim', '- build the publishable bundle')}
  ${styleText('dim', 'boardsmith validate')}  ${styleText('dim', '- run pre-publish checks; a table game needs a bot first (/bs-build-bot)')}
  ${styleText('dim', 'boardsmith --help')}    ${styleText('dim', '- see every command')}
`);
  },
};

function tableRulesFiles(config: ProjectConfig): GeneratedFile[] {
  const pascal = toPascalCase(config.name);
  return [
    { path: join('src', 'rules', 'game.ts'), content: generateGameTs(pascal) },
    { path: join('src', 'rules', 'elements.ts'), content: generateElementsTs() },
    { path: join('src', 'rules', 'actions.ts'), content: generateActionsTs(pascal) },
    { path: join('src', 'rules', 'flow.ts'), content: generateFlowTs(pascal) },
    { path: join('src', 'rules', 'metrics.ts'), content: generateMetricsTs(pascal) },
    { path: join('src', 'rules', 'data', 'cards.csv'), content: generateCardsCsv() },
    { path: join('src', 'sim', 'index.ts'), content: generateSimTs(pascal) },
    { path: join('tests', 'game.test.ts'), content: generateTestTs(pascal) },
    { path: join('tests', 'greedy.sim.test.ts'), content: generateSimTestTs() },
  ];
}

const SIM_SCAFFOLD: ProjectScaffold = {
  config: TABLE_SCAFFOLD.config,
  sources: tableRulesFiles,
  printNextSteps: (firstSteps) => {
    console.log(`
${styleText('cyan', 'Next steps:')}

${firstSteps.map((step) => `  ${step}`).join('\n')}
  boardsmith simulate --policy greedy

${styleText('dim', 'This plays seeded games of your rules and reports their balance. The game has no UI yet.')}

${styleText('cyan', 'Everything else runs through the same CLI:')}

  ${styleText('dim', 'boardsmith test')}      ${styleText('dim', "- run your game's tests")}
  ${styleText('dim', 'boardsmith lint')}      ${styleText('dim', '- check for BoardSmith pitfalls')}
  ${styleText('dim', 'boardsmith add-ui')}    ${styleText('dim', '- add the UI, to play the game in a browser')}
  ${styleText('dim', 'boardsmith --help')}    ${styleText('dim', '- see every command')}
`);
  },
};

const WORLD_SCAFFOLD: ProjectScaffold = {
  config: (name) => ({
    name,
    backend: 'world',
    displayName: toDisplayName(name),
    description: 'A persistent world: a place that keeps going while nobody is looking.',
    // No playerCount: a world has no table roster; its seats are a lifetime count in its compiled rules (#171).
    audience: 'casual',
    tags: ['persistent-world'],
  }),

  sources: (config) => {
    const pascal = toPascalCase(config.name);
    return [
      { path: join('src', 'rules', 'game.ts'), content: generateWorldGameTs(pascal) },
      { path: join('src', 'rules', 'elements.ts'), content: generateWorldElementsTs() },
      { path: join('src', 'rules', 'world.ts'), content: generateWorldTs(pascal) },
      { path: join('src', 'rules', 'index.ts'), content: generateWorldRulesIndexTs(config) },
      { path: join('tests', 'world.test.ts'), content: generateWorldTestTs(pascal) },
      { path: join('tests', 'a11y.example.test.ts'), content: generateWorldA11yTestTs() },
      { path: SMOKE_SPEC_PATH, content: generateSmokeSpecTs(['tend']) },
      ...worldEntryFiles(String(config.displayName || config.name)),
      { path: join('src', 'ui', 'uis.ts'), content: generateWorldUisTs() },
      { path: join('src', 'ui', 'components', 'WorldBoard.vue'), content: generateWorldBoardVue() },
      { path: 'README.md', content: generateWorldReadme(config) },
    ];
  },

  printNextSteps: (firstSteps) => {
    console.log(`
${styleText('cyan', 'Next steps:')}

${firstSteps.map((step) => `  ${step}`).join('\n')}
  boardsmith dev

${worldScaffoldStatus()
  .map((line) => styleText('dim', line))
  .join('\n')}

  ${styleText('dim', 'boardsmith --help')}    ${styleText('dim', '- see every command')}
`);
  },
};

const REALTIME_SCAFFOLD: ProjectScaffold = {
  config: (name) => ({
    name,
    backend: 'realtime',
    displayName: toDisplayName(name),
    description: 'Move your pawn and paint the board before the others do.',
    audience: 'casual',
    tags: ['real-time'],
  }),

  sources: (config) => realtimeScaffoldFiles(config.displayName),

  printNextSteps: (firstSteps) => {
    console.log(`
${styleText('cyan', 'Next steps:')}

${firstSteps.map((step) => `  ${step}`).join('\n')}
  boardsmith dev

${styleText('dim', 'Open the address it prints in one browser tab per seat: each tab takes the lowest free seat.')}

${styleText('cyan', 'Everything else runs through the same CLI:')}

  ${styleText('dim', 'boardsmith test')}      ${styleText('dim', "- run your game's tests")}
  ${styleText('dim', 'boardsmith smoke')}     ${styleText('dim', '- press the controls in two browser pages and check both hold the result')}
  ${styleText('dim', 'boardsmith validate')}  ${styleText('dim', '- run pre-publish checks')}
  ${styleText('dim', 'boardsmith --help')}    ${styleText('dim', '- see every command')}
`);
  },
};

const NEXT_SCAFFOLD: ProjectScaffold = {
  config: (name) => ({ ...TABLE_SCAFFOLD.config(name), description: 'Take turns taking stones; whoever takes the last one wins.', playerCount: { min: 2, max: 2 }, tags: ['abstract'], next: true }),

  sources: (config) => nextScaffoldFiles(config.displayName),

  printNextSteps: (firstSteps) => {
    console.log(`
${styleText('cyan', 'Next steps:')}

${firstSteps.map((step) => `  ${step}`).join('\n')}
  boardsmith dev

${styleText('dim', 'Open the address it prints: each browser tab picks its seat, and saving the rules replays the moves so far.')}

${styleText('cyan', 'The game is src/rules/index.ts. Three commands take it to players:')}

  ${styleText('dim', 'boardsmith dev')}       ${styleText('dim', '- play it, a seat per tab')}
  ${styleText('dim', 'boardsmith test')}      ${styleText('dim', "- run its tests and the engine's checks of every game")}
  ${styleText('dim', 'boardsmith publish')}   ${styleText('dim', '- publish it (after `boardsmith verify`)')}
`);
  },
};

async function initVersionControl(projectPath: string): Promise<void> {
  try {
    await gitOutput(projectPath, ['init']);
    // Forces main whatever git's default is; --initial-branch would need git 2.28.
    await gitOutput(projectPath, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
    await gitOutput(projectPath, ['add', '-A']);
  } catch {
    console.log(
      styleText('dim', '  (skipped git init — git not available; run `git init` manually if you want version control)')
    );
    return;
  }

  try {
    await gitOutput(projectPath, ['commit', '-m', 'chore: scaffold project via boardsmith init']);
  } catch {
    console.log(
      styleText('dim', '  (git repo created but initial commit skipped — set `git config user.name` / `user.email`, then run `git commit`)')
    );
  }
}

async function installHookAndReport(projectPath: string): Promise<void> {
  const hook = await installIngestHook(projectPath);
  if (hook.result === 'installed') console.log(styleText('dim', `  (installed the ingest pre-commit hook at ${hook.path})`));
  else console.log(styleText('yellow', `  ${ingestHookAdvice(hook.hook)}`));
}

function assertGitTopFolder(projectPath: string): void {
  // A linked worktree's or submodule's .git is a file, not a folder (#1321).
  if (existsSync(join(projectPath, '.git'))) return;
  throw new Error(
    '--into-existing scaffolds into the git repository you run it from, and this folder is ' +
      'not the top folder of a git repository (it has no .git).\n' +
      "Run init from the repository's top folder, or run `git init` here first.",
  );
}

function refuseConflicts(projectPath: string, name: string, paths: string[]): void {
  const conflicts = paths.filter((path) => existsSync(path)).map((path) => relative(projectPath, path));
  if (conflicts.length === 0) return;
  throw new Error(
    `Scaffolding "${name}" would overwrite files that already exist here, so nothing was changed:\n` +
      conflicts.map((path) => `  ${path}`).join('\n') +
      '\nMove or rename them, run init again, then merge anything you still need back in.',
  );
}

const KIND_FLAGS = [
  ['sim', '--sim', 'a table game as a simulator'],
  ['world', '--world', 'a persistent world'],
  ['realtime', '--realtime', 'a real-time game'],
  ['next', '--next', 'a table game written with boardsmith/next'],
] as const;

function chooseScaffold(options: InitOptions): ProjectScaffold {
  const chosen = KIND_FLAGS.filter(([key]) => options[key]);
  if (chosen.length > 1) {
    throw new Error(
      `${chosen.map(([, flag]) => flag).join(' and ')} cannot be combined: ` +
        `${chosen.map(([, flag, starts]) => `${flag} starts ${starts}`).join(', ')}. Pass one of them.`,
    );
  }
  const scaffolds = { sim: SIM_SCAFFOLD, world: WORLD_SCAFFOLD, realtime: REALTIME_SCAFFOLD, next: NEXT_SCAFFOLD };
  return chosen.length === 0 ? TABLE_SCAFFOLD : scaffolds[chosen[0][0]];
}

export async function initCommand(name: string, options: InitOptions = {}): Promise<void> {
  // Before anything is created or interpolated: name is the directory, package, identifier and class prefix at once (#240).
  assertGameName(name);

  // The game links to the BoardSmith running init (#849), and npm clears its _npx cache (#1007).
  const boardsmithRoot = boardsmithPackageRoot();
  if (boardsmithInstallKind(boardsmithRoot) === 'npx-cache') {
    throw new Error(
      `This BoardSmith is running from npm's _npx cache (${boardsmithRoot}), which npm clears, and the new game would ` +
        'link to it. Install BoardSmith, or clone it and run `npm link` in the clone, then run `boardsmith init` again.',
    );
  }

  // --without-rulebook, not --no-rulebook: Commander reads --no-X as negating --rulebook instead of its own field.
  if (!options.rulebook && !options.withoutRulebook) {
    throw new Error(
      'init requires an explicit rulebook decision.\n' +
        '\nPass one of:\n' +
        `  --rulebook <path>   archive that source rulebook into ${name}/ and write\n` +
        '                      rulebook/INDEX.md provenance (edition via --edition)\n' +
        '  --without-rulebook  no rulebook exists; the structured interview will supply\n' +
        '                      the rulebook/ content instead\n' +
        '\nExample:\n' +
        `  boardsmith init ${name} --rulebook ~/path/to/rules.pdf`,
    );
  }

  if (options.additionalSource?.length && !options.rulebook) {
    throw new Error(
      '--additional-source needs --rulebook: it records a document alongside the primary rulebook.\n' +
        `Pass the rulebook too, e.g. boardsmith init ${name} --rulebook ~/path/to/rules.md --additional-source ~/path/to/reference.md`,
    );
  }

  const scaffold = chooseScaffold(options);
  const projectPath = options.intoExisting ? process.cwd() : join(process.cwd(), name);

  if (options.intoExisting) {
    assertGitTopFolder(projectPath);
  } else if (existsSync(projectPath)) {
    throw new Error(
      `Directory "${name}" already exists in the directory you ran init from.\n` +
        'Pass a different name, remove that directory first, or run init from inside it with ' +
        '--into-existing if it is a git repository the game should live in.',
    );
  }

  const config = scaffold.config(name);
  const files = [
    ...generateScaffoldFiles(config, projectPath),
    ...scaffold.sources(config),
    ...(options.intoExisting ? [] : [{ path: '.agent-policy.json', content: '{ "preset": "boardsmith-game" }\n' }]),
  ];
  const archive = options.rulebook
    ? {
        rulebook: options.rulebook,
        ...rulebookArchivePaths(projectPath, options.rulebook, options.additionalSource),
      }
    : undefined;
  if (options.intoExisting) {
    refuseConflicts(projectPath, name, [
      ...files.map((file) => join(projectPath, file.path)),
      ...(archive ? [...archive.archivePaths, archive.indexPath] : []),
    ]);
  }

  const spinner = ora(`Creating ${name}...`).start();

  // Only paths this run created, so the cleanup below never removes the user's own directory or files (#242).
  const created: string[] = [];
  const makeDir = async (dir: string): Promise<void> => {
    const first = await mkdir(dir, { recursive: true });
    if (first !== undefined) created.push(first);
  };

  try {
    await makeDir(projectPath);
    for (const dir of getRequiredDirectories()) {
      await makeDir(join(projectPath, dir));
    }

    for (const file of files) {
      const path = join(projectPath, file.path);
      await makeDir(dirname(path));
      created.push(path);
      await writeFile(path, file.content);
    }

    console.log(styleText('dim', `  boardsmith: ${boardsmithDependencySpec(projectPath)}`));

    if (!options.intoExisting) await initVersionControl(projectPath);

    if (archive) {
      // The spinner stops for the archive's own report and succeeds only after it, so a failed archive never prints success first (#242).
      spinner.stop();
      await makeDir(dirname(archive.archivePaths[0]));
      created.push(...archive.archivePaths, archive.indexPath);
      await ingestArchiveCommand(archive.rulebook, {
        project: projectPath,
        edition: options.edition,
        additionalSource: options.additionalSource,
        gameName: name,
      });
    }

    // Last, so a failed init never leaves a hook behind in a repository it did not create.
    await installHookAndReport(projectPath);

    spinner.succeed(styleText('green', `Created ${name} successfully!`));

    if (options.intoExisting) {
      console.log(styleText('dim', '  The scaffold is not committed: review it beside your own files, then commit it.'));
    }
    scaffold.printNextSteps(options.intoExisting ? ['npm install'] : [`cd ${name}`, 'npm install']);
  } catch (error) {
    // Rethrown, not printed: printing the Error leaks stack frames and install paths; cli.ts renders it as one clean line (#240).
    spinner.fail(styleText('red', 'Failed to create project'));

    // A half-scaffolded tree also trips the existence check on retry, so everything this run created is removed (#242).
    for (const path of created.reverse()) rmSync(path, { recursive: true, force: true });

    throw new Error(
      `Could not create the project "${name}": ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export function generateGameTs(pascal: string): string {
  return `import { Game, Player, parseCsv, type GameOptions } from 'boardsmith';
import { Card, Hand, Deck } from './elements.js';
import { createGameFlow } from './flow.js';
import { createDrawAction, createPlayAction } from './actions.js';
import cardsCsv from './data/cards.csv?raw';

// Each rank and the points it scores, from the card data. Edit the CSV to
// rebalance the game, or play another file in its place with
// \`boardsmith simulate --compare src/rules/data/cards.csv=<file>,<file>\`.
const ranks = parseCsv(
  cardsCsv,
  { rank: 'string', points: 'number' },
  { source: 'src/rules/data/cards.csv' },
);

export interface ${pascal}Options extends GameOptions {
  seed?: string;
}

// Declared before ${pascal}Game so the static PlayerClass initializer below can
// reference it (classes are not hoisted).
export class ${pascal}Player extends Player<${pascal}Game, ${pascal}Player> {
  hand!: Hand;
  score: number = 0;
  // The player's hand is created by the game's constructor after super()
  // (see ${pascal}Game) and assigned to this.hand there.
}

export class ${pascal}Game extends Game<${pascal}Game, ${pascal}Player> {
  // Tells the engine to construct each player as a ${pascal}Player. The engine
  // pre-creates players from options.playerCount during super().
  static PlayerClass = ${pascal}Player;

  deck!: Deck;

  constructor(options: ${pascal}Options) {
    super(options);

    // Create each player's hand. The engine pre-creates players from
    // options.playerCount during super(), so this.players is already populated.
    // Hands must be created here, not in the Player constructor: a Player is
    // constructed during super(), before the game can create elements.
    for (const player of this.players) {
      const hand = this.create(Hand, \`hand-\${player.seat}\`);
      // A hand shows its cards to its player alone.
      hand.player = player;
      player.hand = hand;
    }

    // Create deck
    this.deck = this.create(Deck, 'deck');

    // Create a 52-card deck: every rank in the card data, in each suit
    const suits = ['H', 'D', 'C', 'S'] as const;
    for (const suit of suits) {
      for (const { rank, points } of ranks) {
        this.deck.create(Card, \`\${rank}\${suit}\`, { suit, rank, points });
      }
    }

    // Shuffle and deal
    this.deck.shuffle();
    for (const player of this.players) {
      for (let i = 0; i < 5; i++) {
        const card = this.deck.first(Card);
        if (card) {
          const hand = this.getPlayerHand(player);
          card.putInto(hand);
        }
      }
    }

    // Register actions
    this.registerAction(createDrawAction());
    this.registerAction(createPlayAction());

    // Set up game flow
    this.setFlow(createGameFlow());
  }

  getPlayerHand(player: ${pascal}Player): Hand {
    return this.first(Hand, \`hand-\${player.seat}\`)!;
  }

  // The one place the game's end is declared: the flow stops as soon as this
  // is true, and players, bots and the benchmark all read getWinners().
  override isFinished(): boolean {
    return this.deck.count(Card) === 0;
  }

  // The highest score wins, and players tied for it share the win.
  override getWinners(): ${pascal}Player[] {
    if (!this.isFinished()) return [];
    const best = Math.max(...this.players.map((player) => player.score));
    return this.players.filter((player) => player.score === best);
  }
}
`;
}

export function generateElementsTs(): string {
  return `import { Card as BaseCard, Hand as BaseHand, Deck as BaseDeck, Space } from 'boardsmith';

export type Suit = 'H' | 'D' | 'C' | 'S';

export class Card extends BaseCard {
  suit!: Suit;
  /** A rank from src/rules/data/cards.csv, and the points playing it scores. */
  rank!: string;
  points!: number;
}

export class Hand extends BaseHand {
}

export class Deck extends BaseDeck {
}

export class PlayArea extends Space {
}
`;
}

export function generateActionsTs(pascal: string): string {
  return `import { Action, type ActionDefinition } from 'boardsmith';
import type { ${pascal}Game } from './game.js';
import { Card } from './elements.js';

// Action.create<${pascal}Game> types every callback by this game: ctx.game is a
// ${pascal}Game, ctx.player a ${pascal}Player, and each choice arrives as what
// its choices returned.
export function createDrawAction(): ActionDefinition {
  return Action.create<${pascal}Game>('draw')
    .prompt('Draw a card from the deck')
    // The game ends as the deck runs out, so there is always a card to draw.
    .execute((_args, ctx) => {
      ctx.game.deck.first(Card)!.putInto(ctx.player.hand);
    });
}

export function createPlayAction(): ActionDefinition {
  return Action.create<${pascal}Game>('play')
    .prompt('Play a card from your hand')
    .chooseFrom('card', {
      prompt: 'Select a card to play',
      choices: (ctx) => [...ctx.player.hand.all(Card)],
    })
    .execute(({ card }, ctx) => {
      ctx.player.score += card.points;
      card.remove();
    });
}
`;
}

export function generateFlowTs(pascal: string): string {
  return `import {
  loop,
  eachPlayer,
  actionStep,
  sequence,
  type FlowDefinition,
} from 'boardsmith';
import type { ${pascal}Game } from './game.js';

export function createGameFlow(): FlowDefinition<${pascal}Game> {
  // Player turn: draw a card, then play a card
  const playerTurn = sequence<${pascal}Game>(
    actionStep({
      name: 'draw-step',
      actions: ['draw'],
    }),
    actionStep({
      name: 'play-step',
      actions: ['play'],
      // The same seat acts again right after drawing. 'continue' says this is
      // still that seat's turn, so undo can reach back over the draw too.
      turnScope: 'continue',
    }),
  );

  // Turns repeat until the game is finished. The game declares its own end
  // and winners (isFinished/getWinners in game.ts), and the flow stops there.
  return {
    root: loop({
      name: 'game-loop',
      // boardsmith-mutate-equivalent: 100 -> 101 -- a safety cap: the deck runs out long before 100 rounds, so no game reaches it
      maxIterations: 100,
      do: eachPlayer({
        name: 'player-turns',
        do: playerTurn,
      }),
    }),
  };
}
`;
}

export function generateTestTs(pascal: string): string {
  return `import { describe, it, expect } from 'vitest';
import { createHeadlessSession, createTestGame, isElementVisible, type TestGame } from 'boardsmith/testing';
import { ${pascal}Game } from '../src/rules/game.js';
import { Card } from '../src/rules/elements.js';
import { gameDefinition } from '../src/rules/index.js';
import { pointsPlayed } from '../src/sim/index.js';

// Each seat in turn draws, then plays its first card, until the game ends.
function playToTheEnd(testGame: TestGame<${pascal}Game>): void {
  while (!testGame.isComplete()) {
    const seat = testGame.getCurrentPlayer()!.seat;
    testGame.doAction(seat, 'draw');
    if (testGame.isComplete()) return;
    testGame.doAction(seat, 'play', { card: testGame.game.getPlayer(seat)!.hand.first(Card)! });
  }
}

// The game builds the deck and deals opening hands in its constructor, so these
// invariants hold immediately after construction — no setup()/start() needed.
describe('${pascal}Game', () => {
  it('builds a full 52-card deck', () => {
    const game = new ${pascal}Game({ playerCount: 2, seed: 'test' });
    // all(Card) counts cards everywhere — deck plus dealt hands.
    expect(game.all(Card).length).toBe(52);
  });

  it('deals 5 cards to each player and leaves the rest in the deck', () => {
    const game = new ${pascal}Game({ playerCount: 2, seed: 'test' });
    expect(game.players.length).toBe(2);
    for (const player of game.players) {
      expect(player.hand.all(Card).length).toBe(5);
    }
    expect(game.deck.all(Card).length).toBe(52 - game.players.length * 5);
  });

  // doAction runs each verb through the engine, its selections and flow, the
  // way a player's move runs; \`boardsmith verify\` asks that some test does so
  // for every verb the game defines.
  it('draws a card, then plays one for its points', () => {
    const testGame = createTestGame(${pascal}Game, { playerCount: 2, seed: 'test' });
    const player = testGame.game.getPlayer(1)!;
    testGame.doAction(1, 'draw');
    expect(player.hand.all(Card).length).toBe(6);
    const card = player.hand.first(Card)!;
    testGame.doAction(1, 'play', { card });
    expect(player.score).toBe(card.points);
    expect(player.hand.all(Card).length).toBe(5);
  });

  it('seats two to four players', async () => {
    for (const playerCount of [2, 4]) {
      await createHeadlessSession(gameDefinition, { playerCount, seed: 'test' }).start();
    }
    for (const playerCount of [1, 5]) {
      await expect(createHeadlessSession(gameDefinition, { playerCount, seed: 'test' }).start()).rejects.toThrow('outside the allowed range');
    }
  });

  it('shuffles the deck, so each seed deals its own hands', () => {
    const hand = (seed: string) => new ${pascal}Game({ playerCount: 2, seed }).getPlayer(1)!.hand.all(Card).map((card) => card.name);
    expect(hand('one')).not.toEqual(hand('two'));
  });

  it("shows each player their own hand and nobody else's", () => {
    const game = new ${pascal}Game({ playerCount: 2, seed: 'test' });
    const card = game.getPlayer(1)!.hand.first(Card)!;
    expect(isElementVisible(card, 1)).toBe(true);
    expect(isElementVisible(card, 2)).toBe(false);
  });

  it('ends once the deck runs out, won by the highest score', () => {
    const testGame = createTestGame(${pascal}Game, { playerCount: 2, seed: 'test' });
    const { game } = testGame;
    expect(game.getWinners()).toEqual([]);
    playToTheEnd(testGame);
    expect(game.deck.count(Card)).toBe(0);
    const scores = game.players.map((player) => player.score);
    const best = Math.max(...scores);
    expect(game.getWinners().map((winner) => winner.score)).toEqual(scores.filter((score) => score === best));
  });

  it('lets players tied for the highest score share the win', () => {
    const testGame = createTestGame(${pascal}Game, { playerCount: 3, seed: 'test' });
    playToTheEnd(testGame);
    const [first, second, third] = testGame.game.players;
    first.score = 9;
    second.score = 9;
    third.score = 4;
    expect(testGame.game.getWinners()).toEqual([first, second]);
  });

  // The greedy policy \`boardsmith simulate --policy greedy\` plays (src/sim/index.ts).
  it('has greedy score a play by its card and a draw at nothing', () => {
    const game = new ${pascal}Game({ playerCount: 2, seed: 'test' });
    const card = game.getPlayer(1)!.hand.first(Card)!;
    expect(pointsPlayed(game, { action: 'play', args: { card } })).toBe(card.points);
    expect(pointsPlayed(game, { action: 'draw', args: {} })).toBe(0);
  });
});
`;
}

export function generateCardsCsv(): string {
  return ['rank,points', 'A,1', ...['2', '3', '4', '5', '6', '7', '8', '9', '10'].map((n) => `${n},${n}`), 'J,10', 'Q,10', 'K,10', ''].join('\n');
}

export function generateMetricsTs(pascal: string): string {
  return `import { defineMetrics } from 'boardsmith';
import { Card } from './elements.js';
import type { ${pascal}Game } from './game.js';

// What \`boardsmith simulate\` measures and reports: the simulator reads \`cardsLeft\`
// and \`score\` once per player when a game ends.
export const metrics = defineMetrics(({ sample, finalScore }) => ({
  cardsLeft: sample({ atEnd: (game: ${pascal}Game, player) => player.hand.count(Card) }),
  score: finalScore((game: ${pascal}Game, player) => player.score),
}));
`;
}

function generateSimTs(pascal: string): string {
  return `import { greedy, type PolicyMove } from 'boardsmith/sim';
import { Card } from '../rules/elements.js';
import type { ${pascal}Game } from '../rules/game.js';

// What greedy scores a move by: the points of the card it plays. A draw plays
// none, so greedy draws only when that is all it can do.
export function pointsPlayed(_game: ${pascal}Game, move: PolicyMove): number {
  return move.args.card instanceof Card ? move.args.card.points : 0;
}

// The policies \`boardsmith simulate --policy <name>\` can play a seat with, beside
// the built-in \`random\` and \`mcts:<level>\`. Greedy plays the card worth the most points.
export const policies = {
  greedy: greedy<${pascal}Game>(pointsPlayed),
};
`;
}

function generateSimTestTs(): string {
  return `import { describe, it, expect } from 'vitest';
import { playGame } from 'boardsmith/sim';
import { gameDefinition } from '../src/rules/index.js';
import { policies } from '../src/sim/index.js';

// Plays seeded games with the greedy policy in every seat, as
// \`boardsmith simulate --policy greedy\` does, and checks each one finishes.
describe('greedy simulation', () => {
  for (const seed of ['one', 'two', 'three']) {
    it(\`finishes the game seeded "\${seed}"\`, async () => {
      const result = await playGame(gameDefinition, {
        playerCount: 2,
        seed,
        policies: [policies.greedy, policies.greedy],
        maxActions: 1000,
      });
      expect(result.error).toBeUndefined();
      expect(result.completed).toBe(true);
    });
  }
});
`;
}
