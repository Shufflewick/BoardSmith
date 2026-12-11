import type { Game } from '../engine/index.js';
import { changing } from '../engine/element/state-version.js';

/**
 * A game's named start positions, by the name the dev-host lobby lists. Each
 * builds its position on the board the game's constructor dealt, before the
 * flow opens, so the flow opens on it.
 */
export type GameScenarios = Readonly<Record<string, (game: Game) => void>>;

/** Build the named scenario on a game whose flow has not opened, or say why it cannot. */
export function setUpScenario(game: Game, scenarios: GameScenarios | undefined, name: string): string | undefined {
  // Object.hasOwn, so a name like "toString" is not found on the prototype.
  const setup = scenarios !== undefined && Object.hasOwn(scenarios, name) ? scenarios[name] : undefined;
  if (typeof setup !== 'function') {
    const known = Object.keys(scenarios ?? {}).map((n) => `"${n}"`).join(', ');
    return `This game has no scenario named "${name}". ` +
      (known ? `Its scenarios are ${known}; start one of those.` : 'It declares no scenarios: add one to gameDefinition.scenarios.');
  }
  changing(game._ctx, () => setup(game));
  return undefined;
}
