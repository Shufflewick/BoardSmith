// A reference inside what a seat cannot see would reveal the element's place or identity, so it names the concealer.
import type { Game } from './game.js';
import { deepestRevealed, hidesContents, ownVisibilityAllows, WITHHELD_PILE_BRANCH, type GameElement } from './game-element.js';

export function concealRefsForSeat<T>(value: T, game: Game, position: number): T {
  if (value === null || typeof value !== 'object') return value;
  const concealed = concealedRef(value, game, position);
  if (concealed) return concealed as T;
  let copy: Record<string, unknown> | undefined;
  for (const key of Object.keys(value)) {
    const entry = (value as Record<string, unknown>)[key];
    const next = concealRefsForSeat(entry, game, position);
    if (next === entry) continue;
    copy ??= (Array.isArray(value) ? [...value] : { ...value }) as Record<string, unknown>;
    // defineProperty, so a `__proto__` key stays an own entry (#761).
    Object.defineProperty(copy, key, { value: next, writable: true, enumerable: true, configurable: true });
  }
  return (copy ?? value) as T;
}

function concealedRef(value: object, game: Game, position: number): object | undefined {
  const { __elementRef: branch, __elementId: id } = value as { __elementRef?: unknown; __elementId?: unknown };
  const element =
    typeof branch === 'string' ? inTreeAt(game, branch) : typeof id === 'number' ? game._ctx._elementsById.get(id) : undefined;
  // An unloaded world element cannot be checked, so no seat learns which it is (#1166).
  if (typeof id === 'number' && !element) return { __elementRef: WITHHELD_PILE_BRANCH };
  const concealer = element && outermostConcealer(element, position);
  if (!concealer) return undefined;
  return typeof branch === 'string' ? { __elementRef: concealer.branch() } : { __elementId: concealer.id };
}

function inTreeAt(game: Game, branch: string): GameElement | undefined {
  if (branch === '') return game;
  let element: GameElement | undefined = game;
  for (const index of branch.split('/')) element = element?._t.children[Number(index)];
  return element;
}

export function outermostConcealer(element: GameElement, position: number): GameElement | undefined {
  const ancestors: GameElement[] = [];
  for (let ancestor = element._t.parent; ancestor; ancestor = ancestor._t.parent) ancestors.unshift(ancestor);
  return ancestors.find((ancestor) => {
    const owner = ancestor.getEffectiveOwner()?.seat;
    return !ownVisibilityAllows(ancestor, position, owner) || hidesContents(ancestor, position, owner);
  });
}

export function nameableFor(element: GameElement, game: Game, position: number): GameElement {
  let top = element;
  while (top._t.parent) top = top._t.parent;
  if (top !== game && top !== game.pile) return game;
  const named = deepestRevealed(element, position);
  // The pile is in no seat's view, so its own name is not one a seat can see.
  return named && named !== game.pile ? named : game;
}
