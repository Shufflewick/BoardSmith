/**
 * #399: evolve-bot-weights bundles the project's rules itself, from source,
 * into a `makeCommandBuildDir` of its own run, the way simulate does, and hands that bundle
 * to the weight evolver's workers. It used to look for three prebuilt files,
 * one of which (`.boardsmith/rules-bundle.mjs`) no command writes.
 *
 * The evolver is replaced here, because a real evolution plays hundreds of
 * games in worker threads. What is under test is where the rules come from:
 * the path the evolver is given, that the file exists and loads while the
 * evolution runs, and that it is gone afterwards with the rest of
 * `.boardsmith/` untouched. And that bot.ts is rewritten only when the
 * evolution's confirmation accepted the new weights, with the confirmation's
 * win rates rather than the search's best score (#870).
 *
 * Both runs happen while the file is collected, where no test timeout applies
 * (#354, #355, #363, #417): a run bundles the rules and loads the bot trainer's
 * module graph, several seconds on a busy machine. The tests assert what each
 * run recorded.
 */
import { describe, it, expect, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { scratchDir } from '../lib/project-paths.js';
import { commandBuildDirPrefix } from '../lib/command-build-dir.js';
import { commandBuildDirs } from '../lib/command-build-dirs.test-helper.js';

interface EvolverCall {
  gameType: string;
  modulePath: string;
  bundleExistedDuringEvolution: boolean;
  bundleExportedGameClass: boolean;
}
const evolverCalls: EvolverCall[] = [];
/** What the next evolution's confirmation reports. */
let nextConfirmation: { games: number; originalWinRate: number; candidateWinRate: number; accepted: boolean };

vi.mock('../../bot-trainer/weight-evolver.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../bot-trainer/weight-evolver.js')>();
  class RecordingEvolver {
    constructor(
      private readonly modulePath: string,
      private readonly gameType: string,
    ) {}
    async evolve(objectives: Array<{ id: string; weight: number }>) {
      const bundleExistedDuringEvolution = existsSync(this.modulePath);
      let bundleExportedGameClass = false;
      if (bundleExistedDuringEvolution) {
        // Dynamic import: the bundle the command under test just wrote.
        const loaded = (await import(`${pathToFileURL(this.modulePath).href}?probe=${evolverCalls.length}`)) as {
          gameDefinition?: { gameClass?: unknown };
        };
        bundleExportedGameClass = typeof loaded.gameDefinition?.gameClass === 'function';
      }
      evolverCalls.push({
        gameType: this.gameType,
        modulePath: this.modulePath,
        bundleExistedDuringEvolution,
        bundleExportedGameClass,
      });
      // The search's lucky best score: 0.7, far above either confirmed rate.
      const evolved = objectives.map((o) => ({ ...o, weight: o.weight + 1.23456 }));
      return {
        initialFitness: 0.5,
        bestFitness: 0.7,
        objectives: nextConfirmation.accepted ? evolved : objectives,
        confirmation: nextConfirmation,
      };
    }
  }
  return { ...original, WeightEvolver: RecordingEvolver };
});

const { evolveBotWeightsCommand } = await import('./evolve-bot-weights.js');

const fixture = resolve(dirname(fileURLToPath(import.meta.url)), 'simulate.fixture.ts');
// These tests run the fixture by its path; this links them to it, loading nothing (#1415).
import.meta.glob('./simulate.fixture.ts');

const BOT = [
  'export const objectives = () => ({',
  "  'always': { checker: (game, playerIndex) => true, weight: 5 },",
  '});',
  '',
].join('\n');

/** A game project whose rules index is `rules` and whose rules directory holds a bot. */
function projectWith(rules: string): string {
  const dir = tempTree('boardsmith-evolve-399-');
  writeFileSync(join(dir, 'boardsmith.json'), JSON.stringify({ name: 'fixture', backend: 'table' }));
  mkdirSync(join(dir, 'src', 'rules'), { recursive: true });
  writeFileSync(join(dir, 'src', 'rules', 'index.ts'), rules);
  writeFileSync(join(dir, 'src', 'rules', 'bot.ts'), BOT);
  return dir;
}

interface EvolveRun {
  /** The project's directory, as the command saw it as its cwd. */
  projectDir: string;
  evolverCalls: EvolverCall[];
  /** What the command threw, or undefined when it finished. */
  error: unknown;
  /** Everything the command logged. */
  output: string;
  /** bot.ts after the run. */
  bot: string;
}

/** Runs the command from inside `dir`, then moves the cwd back. */
async function evolveIn(dir: string, options: Parameters<typeof evolveBotWeightsCommand>[0]): Promise<EvolveRun> {
  const originalCwd = process.cwd();
  evolverCalls.length = 0;
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  process.chdir(dir);
  const projectDir = process.cwd();
  let error: unknown;
  let output = '';
  try {
    await evolveBotWeightsCommand(options);
  } catch (thrown) {
    error = thrown;
  } finally {
    process.chdir(originalCwd);
    output = log.mock.calls.map((call) => call.join(' ')).join('\n');
    log.mockRestore();
  }
  return { projectDir, evolverCalls: [...evolverCalls], error, output, bot: readFileSync(join(dir, 'src', 'rules', 'bot.ts'), 'utf-8') };
}

const fixtureRules = (): string =>
  [
    `import { DeadEndGame } from ${JSON.stringify(fixture)};`,
    `import { objectives } from './bot.js';`,
    `export const gameDefinition = { gameClass: DeadEndGame, gameType: 'dead-end', displayName: 'Fixture',`,
    `  minPlayers: 3, maxPlayers: 4, bot: { objectives } };`,
  ].join('\n');
const evolvedDir = projectWith(fixtureRules());
const scratchFile = join(scratchDir(evolvedDir), 'keep.txt');
mkdirSync(scratchDir(evolvedDir), { recursive: true });
writeFileSync(scratchFile, 'keep me\n');
nextConfirmation = { games: 400, originalWinRate: 0.5, candidateWinRate: 0.52, accepted: false };
const evolved = await evolveIn(evolvedDir, { generations: '1', population: '1', mcts: '1', workers: '1' });

nextConfirmation = { games: 400, originalWinRate: 0.5, candidateWinRate: 0.6, accepted: true };
const improved = await evolveIn(projectWith(fixtureRules()), { generations: '1', population: '1', mcts: '1', workers: '1', verbose: true });

const brokenDir = projectWith('export const gameDefinition = ;\n');
const broken = await evolveIn(brokenDir, { generations: '1', population: '1' });

const noBotDir = projectWith(
  [
    `import { DeadEndGame } from ${JSON.stringify(fixture)};`,
    `export const gameDefinition = { gameClass: DeadEndGame, gameType: 'dead-end', displayName: 'Fixture',`,
    `  minPlayers: 3, maxPlayers: 4 };`,
  ].join('\n'),
);
const noBot = await evolveIn(noBotDir, { generations: '1', population: '1' });

describe('evolve-bot-weights bundles the rules into its own build directory (#399)', () => {
  it('evolves against a fresh bundle of the source rules and removes only that bundle', () => {
    expect(evolved.error).toBeUndefined();
    expect(evolved.evolverCalls).toHaveLength(1);
    const [call] = evolved.evolverCalls;
    expect(call.gameType).toBe('dead-end');
    expect(dirname(dirname(call.modulePath))).toBe(join(evolved.projectDir, '.boardsmith'));
    expect(basename(dirname(call.modulePath))).toMatch(new RegExp(`^${commandBuildDirPrefix('evolve-bot-weights')}`));
    expect(call.bundleExistedDuringEvolution, 'the workers were handed a path with no file behind it').toBe(true);
    expect(call.bundleExportedGameClass, 'the bundle did not export the game class').toBe(true);

    expect(commandBuildDirs(evolvedDir, 'evolve-bot-weights'), 'the build directory was left behind').toEqual([]);
    expect(readFileSync(scratchFile, 'utf-8')).toBe('keep me\n');
  });

  it('removes its build directory when the rules fail to load, and says so readably', () => {
    expect(broken.error).toBeInstanceOf(Error);
    expect((broken.error as Error).message).toContain("Evolving this bot's weights failed");
    expect(broken.evolverCalls).toHaveLength(0);
    expect(commandBuildDirs(brokenDir, 'evolve-bot-weights')).toEqual([]);
  });

  it("refuses a game whose gameDefinition wires no bot objectives, before evolving anything (#523)", () => {
    expect(noBot.error).toBeInstanceOf(Error);
    expect((noBot.error as Error).message).toMatch(/no bot\.objectives/);
    expect(noBot.evolverCalls).toHaveLength(0);
  });
});

describe('evolve-bot-weights keeps bot.ts unless the confirmation accepts the new weights (#870)', () => {
  it('leaves bot.ts byte for byte and reports no improvement when the confirmation rejects the pick', () => {
    expect(evolved.error).toBeUndefined();
    expect(evolved.bot).toBe(BOT);
    expect(evolved.output).toContain('No improvement confirmed');
    expect(evolved.output).toContain('52.0% against the original 50.0% over 400 fresh games each');
    expect(evolved.output).not.toMatch(/Improvement: /);
  });

  it('writes the accepted weights, with the confirmation rates, not the search score, as the improvement', () => {
    expect(improved.error).toBeUndefined();
    expect(improved.bot).toContain('weight: 6.23456');
    expect(improved.output).toContain('Improvement: +10.0% (60.0% against the original 50.0% over 400 fresh games each)');
    expect(improved.output).not.toContain('+20.0%');
  });

  it('shows the weights exactly as bot.ts holds them, unrounded (#1307)', () => {
    expect(improved.output).toMatch(/^ {2}always: weight=5$/m);
    expect(improved.output).toMatch(/^ {2}always: \+6\.23456$/m);
  });
});

describe('evolve-bot-weights refuses a numeric option that is not a positive whole number (#844)', () => {
  // `parseInt('two')` was NaN, so no worker started and the run never settled.
  const refusedDir = projectWith('export const gameDefinition = {};\n');
  const flags = ['generations', 'population', 'mcts', 'workers'] as const;
  const badValues = ['two', '0', '-1', '1.5', ''];

  it.each(flags.flatMap((flag) => badValues.map((value) => [flag, value] as const)))(
    '--%s "%s" is refused by name before anything is built',
    async (flag, value) => {
      const run = await evolveIn(refusedDir, { [flag]: value });
      expect(run.error).toBeInstanceOf(Error);
      expect((run.error as Error).message).toBe(
        `--${flag} takes a positive whole number, got "${value}".`,
      );
      expect(run.evolverCalls).toHaveLength(0);
      expect(commandBuildDirs(refusedDir, 'evolve-bot-weights')).toEqual([]);
      expect(readFileSync(join(refusedDir, 'src', 'rules', 'bot.ts'), 'utf-8')).toBe(BOT);
    },
  );
});
