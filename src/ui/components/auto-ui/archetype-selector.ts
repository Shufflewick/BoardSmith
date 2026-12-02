// Grid detection runs before card dominance: a game with a grid and cards at the top must classify as grid-board.

import type { GameElement } from './auto-ui-helpers.js';

export type Archetype = 'grid-board' | 'card' | 'tableau' | 'unsupported';

export function isHand(el: GameElement): boolean {
  return el.attributes?.$type === 'hand';
}

export function selectArchetype(topLevelElements: GameElement[]): Archetype {
  const hasGridOrHex = topLevelElements.some(
    (el) =>
      el.attributes?.$layout === 'grid' || el.attributes?.$layout === 'hex-grid',
  );
  if (hasGridOrHex) return 'grid-board';

  const cardTypes = new Set(['card', 'deck']);
  const cardCount = topLevelElements.filter(
    (el) => isHand(el) || cardTypes.has(el.attributes?.$type as string),
  ).length;
  if (cardCount > 0 && cardCount >= topLevelElements.length / 2) return 'card';

  const hasFreeForm = topLevelElements.some(
    (el) => el.attributes?.$layout === 'free-form',
  );
  if (hasFreeForm) return 'unsupported';

  return 'tableau';
}
