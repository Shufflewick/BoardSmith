// Built on toJSONForPlayer, the wire's own path, so tests never drift from what a client receives.

import type { GameElement, ElementJSON } from '../engine/index.js';
import { isHiddenPlaceholder } from '../engine/element/hidden-placeholder.js';
import { findElementJSONById } from '../session/utils.js';

export function visibleNode(element: GameElement, seat: number): ElementJSON | undefined {
  const node = findElementJSONById(element.game.toJSONForPlayer(seat), element.id);
  return node === undefined || isHiddenPlaceholder(node) ? undefined : node;
}

/**
 * Is `element` visible to `seat` — judged on the EXACT final per-seat wire
 * output, not just the per-element visibility rule.
 *
 * **What NOT to do:** Do not call `element.isVisibleTo(seat)` directly in
 * test code to decide "is this safe to assert on" — it judges the engine's
 * visibility filter, not what is sent: a game's `static playerView` hook can
 * strip more after the filter. `isElementVisible` always derives its verdict
 * from `game.toJSONForPlayer(seat)` itself — the same bytes a real client
 * receives.
 *
 * Three-state model: a node that is present and not `__hidden` is *visible*
 * (true); a node that is present but flagged `__hidden`, or a node that is
 * entirely absent from the final tree, is *not visible* (false).
 *
 * @param element - The live element to check
 * @param seat - The seat to check visibility for (use 0 for spectator)
 * @returns Whether `element`'s identity is visible to `seat` in the final tree
 */
export function isElementVisible(element: GameElement, seat: number): boolean {
  return visibleNode(element, seat) !== undefined;
}
