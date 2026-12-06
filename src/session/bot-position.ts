import type { Game } from '../engine/index.js';
import { createBot, parseBotLevel } from '../bot/index.js';
import { searchSeat } from '../bot/seat-move.js';
import { restoreSearchPosition, type SearchPosition } from '../bot/search-position.js';
import type { GameDefinitionLike, OpSuccessFields } from './stateless-ops.js';
import { describeMoveForNarration } from './move-summary.js';

export type { SearchPosition } from '../bot/search-position.js';

/**
 * Search a bot seat's position, produced on the host by the `botPosition` op,
 * and answer as `botSuggest` does: a move to send back through the `action`
 * op, a wait, or a stall. Runs anywhere the game's rules run, a browser Worker
 * included.
 *
 * The search runs exactly the level's iterations with no time limit, so the
 * same position, level and seed give the same move on any machine.
 *
 * @param definition - The game's class and bot strategy, as the host has them
 * @param position - The `position` a `botPosition` op answered with
 * @param level - A bot level: a preset name such as `easy`, or an iteration count
 * @param seed - The search's random seed
 * @throws {Error} if `level` is not a bot level
 */
export async function searchBotPosition(
  definition: Pick<GameDefinitionLike, 'gameClass' | 'bot'>,
  position: SearchPosition,
  level: string,
  seed: string,
): Promise<OpSuccessFields['botSuggest']> {
  const difficulty = parseBotLevel(level);
  return suggestion(position.seat, () => {
    const game = restoreSearchPosition(definition.gameClass, position);
    return searchSeat(createBot(game as Game, definition.gameClass, position.gameType, position.seat, difficulty, definition.bot, { seed }));
  });
}

// A bot that throws stalls its own seat, not the session (#29).
export async function suggestion(
  seat: number,
  search: () => ReturnType<typeof searchSeat>,
): Promise<OpSuccessFields['botSuggest']> {
  let found: Awaited<ReturnType<typeof searchSeat>>;
  try {
    found = await search();
  } catch (error) {
    console.error(`[BoardSmith] Bot for seat ${seat} failed to choose a move:`, error);
    return { botStalled: { seat, reason: 'The bot failed while choosing a move.' } };
  }
  if ('wait' in found) return { botWaiting: { seat, ...found.wait } };
  if ('stall' in found) {
    return { botStalled: { seat, reason: found.stall ?? 'The bot had no move it could search from this seat\'s view.' } };
  }
  const args = found.move.args as Record<string, unknown>;
  return { botPlayer: seat, suggestedAction: found.move.action, suggestedArgs: args, narration: describeMoveForNarration(seat, found.move.action, args) };
}
