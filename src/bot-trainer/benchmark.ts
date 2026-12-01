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

/**
 * Benchmark configuration
 */
export interface BenchmarkConfig {
  /** Number of games to run */
  gameCount?: number;
  /**
   * Play only this game (0-based) of the `gameCount` games, exactly as the whole benchmark
   * plays it, so a pool of workers can share one benchmark's games out (#1307).
   */
  game?: number;
  /**
   * Timeout per game in ms (default 60000). Only for a benchmark that is not
   * `reproducible`: a reproducible one has no clock bound, so passing both is refused.
   */
  timeout?: number;
  /** Maximum actions per game */
  maxActions?: number;
  /** Base seed the games are played from (default 'benchmark'): which games are played. */
  seed?: string;
  /**
   * Also seed every move's search from its game's seed (#699), through
   * createBot's `reproducible` option: each search runs exactly
   * `mctsIterations` iterations with no clock bound, so the same `seed` gives
   * the same result move for move. Otherwise each search draws a fresh random
   * seed and is clock-bounded, so results vary from run to run.
   */
  reproducible?: boolean;
  /** MCTS iterations for the trained bot (default 100 for quality evaluation) */
  mctsIterations?: number;
}

/**
 * The trained bot's record over the games played. Every game finished: one
 * that did not makes the benchmark throw (#37), since a win rate around that
 * hole would be noise.
 */
export interface BenchmarkResult {
  /** Number of wins */
  wins: number;
  /** Number of losses, including a finish with no winners and no declared draw */
  losses: number;
  /** Number of draws: a draw the game declares (`isDraw()`), or a win both seats share. */
  draws: number;
}

/**
 * Benchmark the game's own bot, with `weights` in place of its objectives'
 * weights, against a baseline that plays uniformly random legal moves.
 *
 * Plays games where the trained bot faces the baseline in both positions
 * to eliminate first-player advantage bias. The trained bot is `bot`, the
 * strategy the game's `gameDefinition.bot` declares, so what is scored is the
 * game's own objective checkers (#523); only their weights change.
 *
 * Throws before any game is played when a weight names an objective the game
 * does not define (see {@link weightedObjectives}), and after the games when
 * any of them did not finish, naming why.
 *
 * @param GameClass - The game class constructor
 * @param gameType - The game type identifier
 * @param bot - The game's bot strategy (`gameDefinition.bot`), or undefined
 *   for a game without one, which can only be benchmarked with no weights
 * @param weights - The weight to give each of the game's objectives, by id
 * @param config - Benchmark configuration
 * @returns The trained bot's wins, losses and draws
 */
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

  // Split games evenly between the two seats so first-player advantage is not
  // scored as skill; an odd count gives the extra game to seat 0.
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

  // Fail the run rather than hand back a rate the caller will treat as skill.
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

/** `game`, refused unless it is one of the benchmark's `gameCount` games. */
function scheduledGame(game: number, gameCount: number): number {
  if (Number.isInteger(game) && game >= 0 && game < gameCount) return game;
  throw new Error(`There is no benchmark game ${game}: a benchmark of ${gameCount} games has games 0 to ${gameCount - 1}.`);
}

/** Each game's clock bound: none for a reproducible benchmark, which refuses one. */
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
  /** Seed each move's search from `seed` (see {@link BenchmarkConfig.reproducible}). */
  reproducible: boolean;
}

type GameOutcome = 'win' | 'loss' | 'draw' | 'incomplete';

/** One game's result, plus why it did not finish when it did not. */
interface BenchmarkGameResult {
  outcome: GameOutcome;
  /** Present only for `incomplete` — what stopped the game. */
  reason?: string;
}

/**
 * Run a single benchmark game
 */
async function runBenchmarkGame<G extends Game>(
  GameClass: GameClass<G>,
  gameType: string,
  options: BenchmarkGameOptions
): Promise<BenchmarkGameResult> {
  const { trainedPlayerIndex, timeout, maxActions, seed } = options;
  const randomPlayerIndex = trainedPlayerIndex === 0 ? 1 : 0;
  const startTime = Date.now();

  /** A game that reached no outcome, and what stopped it. */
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
      if (!flowState.awaitingInput) {
        return incomplete('A game stopped awaiting input before it completed.');
      }

      // The first due seat that can move and is not waiting on the step clock: the one seat of an action
      // step, or the first co-decider with an enabled move in a simultaneous step (#321, #1133).
      // currentPlayer is a POSITION (1-indexed), trainedPlayerIndex is an INDEX (0-indexed)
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

    // A draw the game declares; no winners without one is a loss for everyone (#1625).
    if (runner.game.isDraw()) {
      return { outcome: 'draw' };
    }

    // The seats the game declares as winners (#503): seats are 1-indexed
    const winners = runner.game.getWinners().map(p => p.seat);

    const trainedPosition = trainedPlayerIndex + 1;
    const randomPosition = randomPlayerIndex + 1;

    if (winners.includes(trainedPosition)) {
      // A shared win is a tie, decided by the game.
      return { outcome: winners.includes(randomPosition) ? 'draw' : 'win' };
    }

    return { outcome: 'loss' };
  } catch (error) {
    // #37: `catch { return 'draw' }` made a crashing game look like a close one.
    return incomplete(
      `A game crashed: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

/** A two-seat game from `seed`, set up as a host sets it up, on the frozen benchmark clock. */
function benchmarkRunner<G extends Game>(GameClass: GameClass<G>, gameType: string, seed: string): GameRunner<G> {
  const runner = new GameRunner({
    GameClass,
    gameType,
    // Seats get boardsmith.json's colours, as a host gives them (#1560).
    gameOptions: { ...projectColorOptions(2), playerCount: 2, seed },
    // Every option the project's boardsmith.json declares, at its default:
    // the game every host starts (#701).
    declaredGameOptions: projectGameOptions(),
  });
  runner.setNow(FROZEN_NOW);
  return runner;
}

/**
 * The move `bot` makes for `seat`, the instant it waits for on the step clock
 * (#1541), undefined when it waits until the game changes (#1719), or why the
 * game cannot go on.
 */
async function chooseMove(
  bot: ReturnType<typeof createBot>,
  game: Game,
  seat: number,
  botName: string,
): Promise<{ action: string; args: Record<string, unknown> } | { waitUntil: number | undefined } | { incomplete: string }> {
  try {
    const move = await playSeatMove(bot, game, seat);
    // In a live game a stall holds one seat; in a benchmark the game cannot
    // proceed, and a game that cannot proceed is not a draw (#37).
    if ('stall' in move) return { incomplete: `${botName} had no searchable move for seat ${seat}: ${move.stall}` };
    return move;
  } catch (error) {
    // #37: this used to substitute a RANDOM bot for the crashing one and
    // play on. A trained bot whose objectives function threw on every call
    // therefore scored like a random player — roughly 50% against random —
    // and evolution optimized that noise. A bot that cannot move is the
    // result.
    return {
      incomplete: `${botName} could not choose a move for seat ${seat}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * The bot that makes move `actionCount` for `seat`. The trained bot searches;
 * the baseline is a bot that runs no iterations, so it picks uniformly at random
 * from the legal moves it enumerates (#734). In a reproducible benchmark each
 * move gets its own seed, derived from the game's.
 */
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

/**
 * The game's own `bot`, with its objectives reweighted by `weights`. Checks
 * the weights against the objectives the game returns at its starting
 * position, so a weight for an objective the game does not define fails
 * before a game is played. The evolver calls it for that check alone, before
 * it hands any work to a benchmark worker.
 */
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

/**
 * The game's objectives with each one's weight replaced by the weight
 * `weights` gives its id. An objective with no weight keeps the game's own.
 *
 * Throws, naming them, when `weights` names an objective the game's function
 * did not return: a weight for an objective that does not exist would be
 * tuned against nothing (#523).
 */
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
