// Built on toJSONForPlayer, the wire's own path, so tests never drift from what a client receives.

import type { GameElement, ElementJSON } from '../engine/index.js';
import { isHiddenPlaceholder } from '../engine/element/hidden-placeholder.js';
import { findElementJSONById } from '../session/utils.js';

export function visibleNode(element: GameElement, seat: number): ElementJSON | undefined {
  const node = findElementJSONById(element.game.toJSONForPlayer(seat), element.id);
  return node === undefined || isHiddenPlaceholder(node) ? undefined : node;
}

/**
 * Whether `element` is visible to `seat` in the final per-seat view, `game.toJSONForPlayer(seat)`,
 * the same bytes a client receives.
 *
 * Use this in tests rather than `element.isVisibleTo(seat)`: that checks only the engine's
 * visibility filter, and a game's `static playerView` hook can strip more after it.
 *
 * Visible means the element's node is present and not a `__hidden` placeholder. A placeholder or an
 * absent node is not visible.
 *
 * @param seat - Use 0 for a spectator.
 */
export function isElementVisible(element: GameElement, seat: number): boolean {
  return visibleNode(element, seat) !== undefined;
}
