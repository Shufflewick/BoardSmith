import type { Game } from '../engine/index.js';
import { dueSeatOffers } from '../engine/flow/seat-activity.js';
import { GameRunner } from '../runtime/index.js';
import { FROZEN_NOW } from '../runtime/runner.js';
import { ClockWaits } from '../runtime/clock-waits.js';
import { createBot, type BotStrategy, type Objective } from '../bot/index.js';
import { playSeatMove } from '../bot/seat-move.js';
import type { GameClass, GameOptions } from '../engine/index.js';
import type { ObjectiveWeight } from './types.js';
import { projectColorOptions, projectGameOptions } from '#testing/project-game-options';

export interface BenchmarkConfig {
  gameCount?: number;
  game?: number;
  timeout?: number;
  maxActions?: number;
  seed?: string;
  // Seeds each search and drops its clock bound so the same seed gives the same result move for move; without it results vary between runs (#699).
  reproducible?: boolean;
  mctsIterations?: number;
}

export interface BenchmarkResult {
  wins: number;
  losses: number;
  draws: number;
}

export async function benchmarkBot<G extends Game>(
  GameClass: GameClass<G>,
  gameType: string,
  bot: BotStrategy | undefined,
  weights: ObjectiveWeight[],
  config: BenchmarkConfig = {}
): Promise<BenchmarkResult> {
  const timeout = gameTimeout(config);
  const reproducible = config.reproducible === true;
  const gameCount = config.gameCount ?? 100;
  const maxActions = config.maxActions ?? 300;
  const seed = config.seed ?? 'benchmark';
  const mctsIterations = config.mctsIterations ?? 100;
  const trainedBot = weightedBot(GameClass, gameType, bot, weights);

  // Split games evenly between the seats so first-player advantage is not scored as skill; an odd count gives the extra game to seat 0.
  const halfCount = Math.floor(gameCount / 2);
  const schedule: Array<{ trainedPlayerIndex: number; seed: string }> = [
    ...Array.from({ length: halfCount }, (_, i) => ({ trainedPlayerIndex: 0, seed: `${seed}-p0-${i}` })),
    ...Array.from({ length: halfCount }, (_, i) => ({ trainedPlayerIndex: 1, seed: `${seed}-p1-${i}` })),
    ...(gameCount % 2 !== 0 ? [{ trainedPlayerIndex: 0, seed: `${seed}-extra` }] : []),
  ];
  const played = config.game === undefined ? schedule : [schedule[scheduledGame(config.game, gameCount)]];

  const tally: Record<GameOutcome, number> = { win: 0, loss: 0, draw: 0, incomplete: 0 };
  const failures = new Set<string>();

  for (const { trainedPlayerIndex, seed: gameSeed } of played) {
    const { outcome, reason } = await runBenchmarkGame(GameClass, gameType, {
      trainedPlayerIndex,
      trainedBot,
      mctsIterations,
      timeout,
      maxActions,
      seed: gameSeed,
      reproducible,
    });

    tally[outcome]++;
    if (reason) failures.add(reason);
  }

  // Fail the run rather than hand back a win rate the caller will treat as skill (#37).
  if (tally.incomplete > 0) {
    const gamesPlayed = tally.win + tally.loss + tally.draw;
    const winRate = gamesPlayed > 0 ? tally.win / gamesPlayed : 0;
    throw new Error(
      `Benchmark aborted: ${tally.incomplete} of ${played.length} games did not finish, so the ` +
      `${(winRate * 100).toFixed(1)}% win rate describes only the ${gamesPlayed} that did.\n` +
      `  ${[...failures].map((f) => `- ${f}`).join('\n  ')}\n` +
      `  Fix the bot or the game.`
    );
  }

  return { wins: tally.win, losses: tally.loss, draws: tally.draw };
}

function scheduledGame(game: number, gameCount: number): number {
  if (Number.isInteger(game) && game >= 0 && game < gameCount) return game;
  throw new Error(`There is no benchmark game ${game}: a benchmark of ${gameCount} games has games 0 to ${gameCount - 1}.`);
}

function gameTimeout({ reproducible, timeout }: BenchmarkConfig): number {
  if (reproducible !== true) return timeout ?? 60000;
  if (timeout !== undefined) {
    throw new Error(
      `A reproducible benchmark cannot also have a ${timeout}ms game timeout: a game cut short by the ` +
        'clock would make the result differ from run to run. Drop the timeout and bound games with ' +
        'maxActions, or drop reproducible.',
    );
  }
  return Infinity;
}

interface BenchmarkGameOptions {
  trainedPlayerIndex: number;
  trainedBot: BotStrategy | undefined;
  mctsIterations: number;
  timeout: number;
  maxActions: number;
  seed: string;
  reproducible: boolean;
}

type GameOutcome = 'win' | 'loss' | 'draw' | 'incomplete';

interface BenchmarkGameResult {
  outcome: GameOutcome;
  reason?: string;
}

async function runBenchmarkGame<G extends Game>(
  GameClass: GameClass<G>,
  gameType: string,
  options: BenchmarkGameOptions
): Promise<BenchmarkGameResult> {
  const { trainedPlayerIndex, timeout, maxActions, seed } = options;
  const randomPlayerIndex = trainedPlayerIndex === 0 ? 1 : 0;
  const startTime = Date.now();

  const incomplete = (reason: string): BenchmarkGameResult => ({ outcome: 'incomplete', reason });

  try {
    const runner = benchmarkRunner(GameClass, gameType, seed);
    let flowState = runner.start();

    let actionCount = 0;
    const waits = new ClockWaits();

    while (!flowState.complete && actionCount < maxActions) {
      if (Date.now() - startTime > timeout) {
        return incomplete(`A game hit the ${timeout}ms timeout after ${actionCount} actions.`);
      }
      if (runner.pendingExternalWork()) {
        runner.settleExternalWork();
        flowState = runner.getFlowState() ?? flowState;
        continue;
      }
      if (!flowState.awaitingInput) {
        return incomplete('A game stopped awaiting input before it completed.');
      }

      // currentPlayer is a 1-indexed seat while trainedPlayerIndex is 0-indexed.
      const seats = waits.seatsToAsk(runner, () => dueSeatOffers(flowState, runner.game).filter((offer) => offer.canMove));
      if (typeof seats === 'string') return incomplete(seats);
      const currentPlayer = seats[0]?.seat;
      if (currentPlayer === undefined) {
        return incomplete('A game was awaiting input with no seat that could act (no due seat had an enabled action or a follow-up), and the game was not over.');
      }

      const isTrainedSeat = currentPlayer === trainedPlayerIndex + 1;
      const bot = moveBot(runner, GameClass, gameType, currentPlayer, isTrainedSeat, actionCount, options);

      const botName = `The ${isTrainedSeat ? 'trained' : 'baseline'} bot`;
      const choice = await chooseMove(bot, runner.game, currentPlayer, botName);
      if ('incomplete' in choice) return incomplete(choice.incomplete);
      if ('waitUntil' in choice) {
        waits.add(currentPlayer, choice.waitUntil, `${botName} for seat ${currentPlayer}`);
        continue;
      }
      const { action, args } = choice;

      const result = runner.performAction(action, currentPlayer, args);
      if (!result.success) {
        return incomplete(
          `Seat ${currentPlayer}'s "${action}" could not be completed: ${result.error ?? 'no reason given'}`
        );
      }

      actionCount++;
      waits.clear();
      flowState = runner.getFlowState() ?? flowState;
    }

    if (!flowState.complete) {
      return incomplete(`A game hit the ${maxActions}-action cap without finishing.`);
    }

    if (runner.game.isDraw()) {
      return { outcome: 'draw' };
    }

    const winners = runner.game.getWinners().map(p => p.seat);

    const trainedPosition = trainedPlayerIndex + 1;
    const randomPosition = randomPlayerIndex + 1;

    if (winners.includes(trainedPosition)) {
      return { outcome: winners.includes(randomPosition) ? 'draw' : 'win' };
    }

    return { outcome: 'loss' };
  } catch (error) {
    return incomplete(
      `A game crashed: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

function benchmarkRunner<G extends Game>(GameClass: GameClass<G>, gameType: string, seed: string): GameRunner<G> {
  const runner = new GameRunner({
    GameClass,
    gameType,
    gameOptions: { ...projectColorOptions(2), playerCount: 2, seed },
    declaredGameOptions: projectGameOptions(),
  });
  runner.setNow(FROZEN_NOW);
  return runner;
}

async function chooseMove(
  bot: ReturnType<typeof createBot>,
  game: Game,
  seat: number,
  botName: string,
): Promise<{ action: string; args: Record<string, unknown> } | { waitUntil: number | undefined } | { incomplete: string }> {
  try {
    const move = await playSeatMove(bot, game, seat);
    if ('stall' in move) return { incomplete: `${botName} had no searchable move for seat ${seat}: ${move.stall}` };
    return move;
  } catch (error) {
    return {
      incomplete: `${botName} could not choose a move for seat ${seat}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function moveBot<G extends Game>(
  runner: GameRunner<G>,
  GameClass: GameClass<G>,
  gameType: string,
  seat: number,
  isTrainedSeat: boolean,
  actionCount: number,
  { trainedBot, mctsIterations, seed, reproducible }: BenchmarkGameOptions,
) {
  return createBot(
    runner.game,
    GameClass,
    gameType,
    seat,
    isTrainedSeat ? mctsIterations : 0,
    isTrainedSeat ? trainedBot : undefined,
    reproducible ? { seed: `${seed}-move-${actionCount}` } : undefined,
  );
}

export function weightedBot<G extends Game>(
  GameClass: GameClass<G>,
  gameType: string,
  bot: BotStrategy | undefined,
  weights: ObjectiveWeight[],
): BotStrategy | undefined {
  if (weights.length === 0) return bot;
  if (!bot?.objectives) {
    throw new Error(
      `There are weights for the objectives ${quoteIds(weights.map((w) => w.id))}, but this game's ` +
        'gameDefinition has no bot.objectives to weigh. Export the objectives function from bot.ts and ' +
        'set it as gameDefinition.bot.objectives, the way the game\'s bot uses it in play.',
    );
  }
  const objectives = weightedObjectives(bot.objectives, weights);
  const runner = benchmarkRunner(GameClass, gameType, 'objective-check');
  runner.start();
  objectives(runner.game, 1);
  return { ...bot, objectives };
}

export function weightedObjectives(
  gameObjectives: NonNullable<BotStrategy['objectives']>,
  weights: ObjectiveWeight[],
): NonNullable<BotStrategy['objectives']> {
  const weightById = new Map(weights.map((w) => [w.id, w.weight]));
  return (game: Game, playerIndex: number) => {
    const objectives = gameObjectives(game, playerIndex);
    const unknown = [...weightById.keys()].filter((id) => !(id in objectives));
    if (unknown.length > 0) {
      throw new Error(
        `bot.ts has weights for ${quoteIds(unknown)}, which the game's objectives function does not ` +
          `return (it returns ${quoteIds(Object.keys(objectives))}). Rename the weight to the id the ` +
          'objectives function uses, or add that objective to it.',
      );
    }
    const weighted: Record<string, Objective> = {};
    for (const [id, objective] of Object.entries(objectives)) {
      weighted[id] = { ...objective, weight: weightById.get(id) ?? objective.weight };
    }
    return weighted;
  };
}

function quoteIds(ids: string[]): string {
  return ids.length === 0 ? 'none' : ids.map((id) => `'${id}'`).join(', ');
}
