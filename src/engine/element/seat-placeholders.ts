// A seat gets per-seat placeholder ids for cards hidden by what they sit in, reissued when a pile changes (#715).
import type { Game } from './game.js';
import type { GameElement } from './game-element.js';
import type { ElementJSON } from './types.js';
import type { Selection } from '../action/types.js';
import { outermostConcealer } from './concealed-refs.js';
import { isSerializedElement } from '../action/choice-matching.js';
import { answersWithList } from '../action/action-builder.js';
import { ownValue, setOwnValue } from '../../utils/own-key.js';

function namedByPlaceholder(element: GameElement, seat: number): boolean {
  return !element.isVisibleTo(seat) && outermostConcealer(element, seat) !== undefined;
}

export function placeholderIdOf(element: GameElement, seat: number): number {
  // A game restored from a seat's view (a bot's search) already holds that seat's placeholders as ids.
  if (element._t.id < 0) return element._t.id;
  return element._ctx.ids.placeholder(seat, element._t.placeholderToken ?? element._t.id);
}

export type SharedElementJSON = Omit<ElementJSON, 'id' | 'children'>
  & ({ id: number } | { placeholder: number })
  & { children?: SharedElementJSON[] };

export function sharePlaceholders(
  view: ElementJSON,
  shownAs: ReadonlyMap<number, number>,
  game: Game,
): { view: SharedElementJSON; cards: GameElement[] } {
  const realIdOf = new Map([...shownAs].map(([real, shown]) => [shown, real]));
  const cards: GameElement[] = [];
  const shared = mapPlaceholders<ElementJSON, SharedElementJSON>(view, (node) => {
    const real = realIdOf.get(node.id);
    return real === undefined ? undefined : renamed(node, 'id', 'placeholder', cards.push(game._ctx._elementsById.get(real)!) - 1);
  });
  return { view: shared, cards };
}

export function fillPlaceholders(view: SharedElementJSON, ids: readonly number[]): ElementJSON {
  let holes = 0;
  const filled = mapPlaceholders<SharedElementJSON, ElementJSON>(view, (node) => {
    if (!('placeholder' in node)) return undefined;
    holes += 1;
    return renamed(node, 'placeholder', 'id', ids[node.placeholder]);
  });
  if (holes !== ids.length) {
    throw new Error(
      `This view has ${holes} placeholders and was handed ${ids.length} ids for them. ` +
        "A seat's ids come in the same viewsFor answer as the body it holds; fill that body with exactly those.",
    );
  }
  return filled;
}

/**
 * One seat's view out of a `viewsFor` answer: the body it holds, with its own
 * placeholder ids put back. A body several seats share carries none of them,
 * so call this before reading a world view.
 */
export function seatView(body: unknown, placeholders: readonly number[]): unknown {
  if (placeholders.length === 0) return body;
  const { state } = (body ?? {}) as { state?: unknown };
  if (typeof state !== 'object' || state === null) {
    throw new Error(`This view holds no board, and was handed ${placeholders.length} placeholder ids for it.`);
  }
  return { ...(body as object), state: fillPlaceholders(state as SharedElementJSON, placeholders) };
}

function mapPlaceholders<From extends { children?: From[] }, To>(
  node: From,
  replace: (node: From) => To | undefined,
): To {
  const replaced = replace(node);
  if (replaced !== undefined) return replaced;
  if (node.children === undefined) return node as unknown as To;
  const children = node.children.map((child) => mapPlaceholders(child, replace));
  return (children.every((child, i) => (child as unknown) === node.children![i]) ? node : { ...node, children }) as unknown as To;
}

function renamed<To>(node: object, from: string, to: string, value: unknown): To {
  return Object.fromEntries(Object.entries(node).map(([key, held]) => (key === from ? [to, value] : [key, held]))) as To;
}

export function seatIdOf(element: GameElement, seat: number): number {
  return namedByPlaceholder(element, seat) ? placeholderIdOf(element, seat) : element.id;
}

export function picksFromSeat(
  game: Game,
  actionName: string | undefined,
  picks: Readonly<Record<string, unknown>>,
  seat: number,
): Record<string, unknown> {
  const out = { ...picks };
  const action = actionName === undefined ? undefined : game.getAction(actionName);
  if (action === undefined) return out;
  const read = seatReader(game, seat);
  for (const selection of action.selections) {
    const value = ownValue(picks, selection.name);
    if (value === undefined) continue;
    setOwnValue(out, selection.name, Array.isArray(value) && (selection.type !== 'choice' || answersWithList(selection))
      ? value.map((one) => itemFromSeat(selection, one, read))
      : itemFromSeat(selection, value, read));
  }
  return out;
}

function itemFromSeat(selection: Selection, item: unknown, read: (id: number) => number): unknown {
  const isElementPick = selection.type === 'element' || selection.type === 'elements';
  if (isElementPick && typeof item === 'number') return read(item);
  const ref = item as { id?: unknown } | null;
  const isRef = selection.type === 'choice' ? isSerializedElement(item) : isElementPick && typeof ref?.id === 'number';
  return isRef ? { ...ref, id: read(ref!.id as number) } : item;
}

const NAMES_NOTHING = Number.MIN_SAFE_INTEGER;

export function namesNothing(id: unknown): boolean {
  return id === NAMES_NOTHING;
}

function seatReader(game: Game, seat: number): (id: number) => number {
  const index = game._ctx._elementsById;
  let reissued: Map<number, GameElement> | undefined;
  const reissuedTo = (token: number) => {
    reissued ??= new Map([...index.values()].flatMap((e) => (e._t.placeholderToken === undefined ? [] : [[e._t.placeholderToken, e] as const])));
    return reissued.get(token);
  };
  return (id) => {
    if (!(id < 0)) {
      const element = index.get(id);
      return element && namedByPlaceholder(element, seat) ? NAMES_NOTHING : id;
    }
    const token = game._ctx.ids.tokenOf(seat, id);
    if (token === undefined) return id;
    const created = index.get(token);
    const element = created !== undefined && created._t.placeholderToken === undefined ? created : reissuedTo(token);
    return element && namedByPlaceholder(element, seat) ? element.id : id;
  };
}
