// Reading the project's file takes Node, and a game compiles boardsmith/testing without Node types (#701).
import type { GameOptionDefinition } from '../types/protocol.js';
import type { GameDefinition } from '../session/types.js';

export function projectGameOptions(): Record<string, GameOptionDefinition> | undefined;

export function projectColorOptions(playerCount: number): { colors?: string[]; colorLabels?: Record<string, string> };

/**
 * The options `createTestGame` takes to start a game as `boardsmith dev
 * --preset` and the dev lobby's preset picker start it (#1565): the preset's
 * game options and each seat's player options, colour and bot, as the start op
 * carries them (`playerOptions`, `exclusiveSeats`, `playerIsBot`,
 * `playerConfigs`, `colors`, `colorLabels`). The player options and palette are the game's
 * and the same `boardsmith.json`'s, as dev reads them.
 *
 * @example
 * ```typescript
 * const { game } = createTestGame(MyGame, presetStartOptions(gameDefinition, 'Play as Sheriff'));
 * ```
 *
 * Each seat a preset gives no `botLevel` plays at dev's default level, as
 * `boardsmith dev` without `--bot-level` gives it, and every game option the
 * project declares that the preset leaves out is at its default.
 *
 * @throws When the game declares no preset `name`, when it sets up no seats or
 * more or fewer than the game seats, and when dev would refuse it.
 */
export function presetStartOptions(
  gameDefinition: Pick<GameDefinition, 'presets' | 'playerOptions' | 'colorPalette' | 'minPlayers' | 'maxPlayers'>,
  name: string,
): { playerCount: number } & Record<string, unknown>;
