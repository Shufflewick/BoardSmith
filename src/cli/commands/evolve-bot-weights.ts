import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { styleText } from 'node:util';
import ora from 'ora';
import type { ObjectiveWeight, TrainingProgress, WeightEvolutionResult } from '../../bot-trainer/index.js';
import type { BotStrategy } from '../../bot/index.js';
import { requireGameProject, resolveRulesDir, requireRulesIndex } from '../lib/game-project.js';
import { withCommandBuildDir } from '../lib/command-build-dir.js';
import { parsePositiveWholeNumber } from '../../utils/positive-whole-number.js';
import { EVOLUTION_DEFAULTS } from '../../bot-trainer/weight-evolver.js';
import { defaultWorkerCount } from '../../bot-trainer/parallel-benchmark.js';
import { packageSourceFile, importRuntimeBundle, toPosix } from './game-runtime.js';
import { getProjectContext } from '../lib/project-context.js';

interface EvolveBotWeightsOptions {
  generations?: string;
  population?: string;
  mcts?: string;
  workers?: string;
  seed?: string;
  verbose?: boolean;
}

export async function evolveBotWeightsCommand(options: EvolveBotWeightsOptions): Promise<void> {
  const cwd = process.cwd();

  const configPath = requireGameProject(cwd);

  const config = JSON.parse(readFileSync(configPath, 'utf-8'));
  const gameName = config.displayName || config.name;

  // Where the rules live is `resolveRulesDir`'s to decide, so a project cannot
  // be laid out one way for `dev` and another for weight evolution. Deriving it
  // here also joined an absolute `paths.rules` onto cwd (#239).
  const rulesDir = resolveRulesDir(cwd, config);
  requireRulesIndex(rulesDir);
  const botPath = join(rulesDir, 'bot.ts');

  // Require existing bot.ts
  if (!existsSync(botPath)) {
    console.error(styleText('red', 'Error: bot.ts not found'));
    console.error(styleText('dim', `Expected at: ${botPath}`));
    console.error();
    console.error(styleText('yellow', 'This command optimizes weights for an existing bot.'));
    console.error(styleText('yellow', 'To create a new bot, use the /bs-build-bot skill in Claude Code:'));
    console.error(styleText('dim', '  boardsmith claude install'));
    console.error(styleText('dim', '  Then in Claude Code: /bs-build-bot'));
    process.exit(1);
  }

  console.log(styleText('cyan', `\nOptimizing bot weights for ${gameName}...\n`));

  const { workerCount, generations, population, mctsIterations } = evolutionSettings(options);

  console.log(styleText('dim', `  bot file: ${botPath}`));
  console.log(styleText('dim', `  Generations: ${generations}`));
  console.log(styleText('dim', `  Population: ${population}`));
  console.log(styleText('dim', `  MCTS iterations: ${mctsIterations}`));
  console.log(styleText('cyan', `  Workers: ${workerCount}`));
  if (options.seed !== undefined) console.log(styleText('dim', `  Seed: ${options.seed} (reproducible, no clock bound)`));
  console.log();

  const spinner = ora('Bundling the game rules...').start();

  // This run's own build directory (#543), removed below; never `.boardsmith/`
  // itself (#391). The rules are bundled from source here rather than read from
  // some earlier build, so the weights are tuned against the rules as they are
  // now (#399). The bundle stays until the evolution ends: the worker threads
  // load the game from it. The benchmark is built into it beside the rules, so
  // the bot plays on the engine the rules are built with (#697).
  await withCommandBuildDir(cwd, 'evolve-bot-weights', async (tempDir) => {
    try {
      const { gameDefinition, bundlePath: modulePath } = await importRuntimeBundle({
        rulesPath: rulesDir,
        tempDir,
        name: 'evolve',
        context: getProjectContext(cwd),
        gameOptions: config.gameOptions,
        exports: [
          `export { benchmarkBot, weightedBot } from ${JSON.stringify(toPosix(packageSourceFile('bot-trainer/benchmark.ts')))};`,
        ],
      });

      const gameType = gameDefinition.gameType || config.name;
      requireBotObjectives(gameDefinition.bot);

      spinner.succeed('Game rules bundled');

      // Import trainer
      spinner.start('Initializing weight optimizer...');

      const { WeightEvolver, readObjectiveWeights, updateBotWeights } = await import('../../bot-trainer/index.js');

      spinner.succeed('Weight optimizer initialized');

      // Parse existing bot
      spinner.start('Parsing existing bot.ts...');
      const existingObjectives = readObjectiveWeights(readFileSync(botPath, 'utf-8'));

      if (existingObjectives.length === 0) {
        throw new Error(
          `${botPath} has no objectives to optimize. Use /bs-build-bot to create a bot with objectives first.`,
        );
      }

      spinner.succeed(`Found ${existingObjectives.length} objectives to optimize`);

      if (options.verbose) printExistingObjectives(existingObjectives);

      // Run evolution
      spinner.start(`Evolving weights (${generations} generations x ${population} population)...`);
      const startTime = Date.now();

      const evolver = new WeightEvolver(modulePath, gameType, {
        workerCount,
        evolutionGenerations: generations,
        evolutionLambda: population,
        benchmarkMCTSIterations: mctsIterations,
        seed: options.seed,
        onProgress: (progress: TrainingProgress) => {
          spinner.text = styleText('cyan', progress.message);
        },
      });

      const result = await evolver.evolve(existingObjectives);

      const duration = ((Date.now() - startTime) / 1000).toFixed(1);
      spinner.succeed(`Evolution complete in ${duration}s`);

      printEvolutionResult(result);
      const { confirmation } = result;
      if (!confirmation?.accepted) {
        console.log(styleText('yellow', `\nNo improvement confirmed, so ${botPath} is unchanged.\n`));
        return;
      }

      spinner.start('Updating bot.ts with optimized weights...');

      const originalCode = readFileSync(botPath, 'utf-8');
      const updatedCode = updateBotWeights(originalCode, result.objectives, {
        evolutionStats: {
          generations,
          population,
          initialWinRate: confirmation.originalWinRate,
          finalWinRate: confirmation.candidateWinRate,
        },
      });

      writeFileSync(botPath, updatedCode, 'utf-8');
      spinner.succeed(`Updated ${botPath}`);

      printNextSteps();
    } catch (error) {
      spinner.fail('Weight evolution failed');
      // THROWN, NOT PRINTED (#240): `cli.ts`'s handler renders one clean line.
      // `--verbose` used to add the stack on top of the printed error object, and
      // it is gone rather than kept behind a flag: CLAUDE.md's rule that a stack
      // trace never reaches a user has no opt-out, and a flag that turns the
      // forbidden output back on is the rule with a hole in it.
      throw new Error(
        `Evolving this bot's weights failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  });
}

/**
 * Refuse a game whose bot wires up no objectives: the weights
 * tuned are those of the objectives the game's bot plays with (#523).
 */
function requireBotObjectives(bot: BotStrategy | undefined): void {
  if (!bot?.objectives) {
    throw new Error(
      "the game's gameDefinition has no bot.objectives, so there are no objectives to weigh. " +
        'Set gameDefinition.bot.objectives to the objectives function bot.ts exports.',
    );
  }
}

/** The run's settings, from the flags or their defaults. */
function evolutionSettings(options: EvolveBotWeightsOptions) {
  return {
    workerCount: options.workers === undefined ? defaultWorkerCount() : parsePositiveWholeNumber('--workers', options.workers),
    generations: options.generations === undefined ? EVOLUTION_DEFAULTS.evolutionGenerations : parsePositiveWholeNumber('--generations', options.generations),
    population: options.population === undefined ? EVOLUTION_DEFAULTS.evolutionLambda : parsePositiveWholeNumber('--population', options.population),
    mctsIterations: options.mcts === undefined ? EVOLUTION_DEFAULTS.benchmarkMCTSIterations : parsePositiveWholeNumber('--mcts', options.mcts),
  };
}

/** `--verbose`: the first few objectives the evolution starts from. */
function printExistingObjectives(objectives: readonly ObjectiveWeight[]): void {
  console.log(styleText('dim', '\nExisting objectives:'));
  for (const obj of objectives.slice(0, 5)) {
    console.log(styleText('dim', `  ${obj.id}: weight=${obj.weight}`));
  }
  if (objectives.length > 5) {
    console.log(styleText('dim', `  ... and ${objectives.length - 5} more`));
  }
}

function printEvolutionResult(result: WeightEvolutionResult): void {
  const percent = (rate: number) => `${(rate * 100).toFixed(1)}%`;
  console.log(styleText('green', '\n=== Evolution Results ===\n'));
  console.log(`  Search: original ${percent(result.initialFitness)}, best candidate ${percent(result.bestFitness)}`);
  const { confirmation } = result;
  if (!confirmation) {
    console.log('  No improvement confirmed: no candidate scored above the original in the search.');
    return;
  }
  const rematch = `${percent(confirmation.candidateWinRate)} against the original ${percent(confirmation.originalWinRate)} over ${confirmation.games} fresh games each`;
  if (!confirmation.accepted) {
    console.log(`  No improvement confirmed: the best candidate scored ${rematch}, within chance.`);
    return;
  }
  console.log(`  Improvement: +${percent(confirmation.candidateWinRate - confirmation.originalWinRate)} (${rematch})`);

  if (result.objectives.length > 0) {
    console.log(styleText('cyan', '\nOptimized weights:'));
    for (const obj of result.objectives.slice(0, 5)) {
      const sign = obj.weight > 0 ? '+' : '';
      console.log(styleText('dim', `  ${obj.id}: ${sign}${obj.weight}`));
    }
  }
}

function printNextSteps(): void {
  console.log(styleText('green', '\n=== Done ===\n'));
  console.log(styleText('dim', 'The bot.ts file has been updated with optimized weights.'));
  console.log(styleText('dim', 'All code structure (checker functions, imports) is preserved.\n'));

  console.log(styleText('cyan', 'Next steps:'));
  console.log(styleText('dim', '  1. Review the weight changes in bot.ts'));
  console.log(styleText('dim', '  2. Test with: boardsmith dev --bot 1'));
  console.log(styleText('dim', '  3. Run again with more generations for further optimization\n'));
}
