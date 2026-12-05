import type { Game, GameClass } from '../engine/index.js';
import { MCTSBot } from './mcts-bot.js';
import type { BotConfig, BotStrategy, DifficultyLevel } from './types.js';
import { DIFFICULTY_PRESETS } from './types.js';

export { MCTSBot } from './mcts-bot.js';
export type {
  BotConfig,
  BotMove,
  BotMoveStats,
  BotStrategy,
  DeterminizeSampler,
  Objective,
  ThreatResponse,
  DifficultyLevel,
} from './types.js';
export { DIFFICULTY_PRESETS, DEFAULT_CONFIG } from './types.js';
// Exported so a game can test its own sampler and afterRestore hooks on the search copy without standing up an MCTSBot (#1362).
export { DeterminizationError } from './determinization.js';
export { searchCopyForSeat } from './search-copy.js';
export type { WorldSample } from './search-copy.js';

/**
 * Create an MCTS bot for a game.
 *
 * @param playerIndex - The seat this bot plays (1-indexed)
 * @param difficulty - A preset name, or a number of search iterations. A
 *   preset uses the search size `botStrategy.levels` sets for it, if any.
 * @param reproducible - `{ seed }` makes the search pick the same move every
 *   time it is given the same position. The seed also turns off the
 *   difficulty's wall-clock `timeout`, so the search runs exactly the
 *   difficulty's `iterations`, however long that takes. Without it the bot
 *   draws from a fresh random seed.
 *
 * @example
 * ```typescript
 * const bot = createBot(
 *   game,
 *   CheckersGame,
 *   'checkers',
 *   1,
 *   'hard'
 * );
 * const move = await bot.play();
 * ```
 */
export function createBot<G extends Game>(
  game: G,
  GameClass: GameClass<G>,
  gameType: string,
  playerIndex: number,
  difficulty: DifficultyLevel | number = 'medium',
  botStrategy?: BotStrategy,
  reproducible?: { seed: string }
): MCTSBot<G> {
  const config: Partial<BotConfig> = {
    ...(typeof difficulty === 'number'
      ? { iterations: difficulty }
      : { ...DIFFICULTY_PRESETS[difficulty], ...gameLevel(difficulty, botStrategy) }),
    ...(reproducible && { seed: reproducible.seed, timeout: Infinity }),
  };

  return new MCTSBot(
    game,
    GameClass,
    gameType,
    playerIndex,
    config,
    botStrategy
  );
}

function gameLevel(difficulty: DifficultyLevel, botStrategy: BotStrategy | undefined) {
  const level = botStrategy?.levels?.[difficulty];
  const iterations = level?.iterations;
  if (iterations !== undefined && !(Number.isInteger(iterations) && iterations >= 1 && iterations <= MAX_BOT_ITERATIONS)) {
    throw new Error(
      `The bot's ${difficulty} level asks for ${iterations} search iterations. ` +
        `Set levels.${difficulty}.iterations in the game's bot strategy to a whole number from 1 to ${MAX_BOT_ITERATIONS}.`,
    );
  }
  const parallel = level?.parallel;
  if (parallel !== undefined && !(Number.isInteger(parallel) && parallel >= 1)) {
    throw new Error(
      `The bot's ${difficulty} level asks for ${parallel} searches. ` +
        `Set levels.${difficulty}.parallel in the game's bot strategy to a whole number of at least 1.`,
    );
  }
  // A field set to undefined must keep the preset, and a spread would copy the undefined over it.
  return Object.fromEntries(Object.entries(level ?? {}).filter(([, value]) => value !== undefined));
}

/**
 * The most search iterations a numeric bot level may ask for. A seeded search
 * (`boardsmith simulate`, `reproducible`) has no time limit, so this count is
 * the only bound on its memory and time.
 */
export const MAX_BOT_ITERATIONS = 100_000;

/**
 * Parse bot level from string (CLI argument).
 *
 * Accepts a preset name or a whole iteration count from 1 to
 * {@link MAX_BOT_ITERATIONS}. Anything else throws: a level nobody recognises
 * is a typo, and quietly playing at medium hides it for the whole session.
 */
export function parseBotLevel(level: string): DifficultyLevel | number {
  if (Object.hasOwn(DIFFICULTY_PRESETS, level)) {
    return level as DifficultyLevel;
  }

  if (/^\d+$/.test(level) && Number(level) > 0) {
    if (Number(level) > MAX_BOT_ITERATIONS) {
      throw new Error(
        `Bot level ${level} asks for more search iterations than the most a bot runs, ${MAX_BOT_ITERATIONS}. ` +
          `Use a count from 1 to ${MAX_BOT_ITERATIONS}, or a preset such as hard.`,
      );
    }
    return Number(level);
  }

  const presets = Object.keys(DIFFICULTY_PRESETS).join(', ');
  throw new Error(
    `Unknown bot level "${level}". Use one of: ${presets}, or a positive iteration count such as 750.`
  );
}
