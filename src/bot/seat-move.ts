import type { Game } from '../engine/index.js';
import { picksFromSeat } from '../engine/element/seat-placeholders.js';
import type { MCTSBot } from './mcts-bot.js';
import type { BotMove } from './types.js';

export async function searchSeat(
  bot: MCTSBot,
): Promise<{ move: BotMove } | { wait: { until?: number } } | { stall: string | undefined }> {
  const move = await bot.play();
  if (move) return { move };
  if (bot.lastWait) return { wait: bot.lastWait };
  return { stall: bot.lastStallReason };
}

export async function playSeatMove(
  bot: MCTSBot,
  game: Game,
  seat: number,
): Promise<{ action: string; args: Record<string, unknown> } | { waitUntil: number | undefined } | { stall: string }> {
  const found = await searchSeat(bot);
  if ('wait' in found) return { waitUntil: found.wait.until };
  if (!('move' in found)) return { stall: bot.lastStallReason ?? 'no reason recorded' };
  // The bot names a card its seat cannot see by that seat's placeholder, as a client would (#715).
  return { action: found.move.action, args: picksFromSeat(game, found.move.action, found.move.args, seat) };
}
