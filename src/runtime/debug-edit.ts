import type { Game } from '../engine/element/game.js';
import type { DebugEditable, DebugEditableKind, GameElement } from '../engine/element/game-element.js';
import { Space } from '../engine/element/space.js';
import { childrenChanged } from '../engine/element/cell-index.js';
import { changing } from '../engine/element/state-version.js';
import type { DebugAttributeValue, DebugEdit } from '../engine/action/types.js';

export type DebugEditResult = { success: true } | { success: false; error: string };

export function executeDebugEdit(game: Game, edit: DebugEdit): DebugEditResult {
  try {
    const error = changing(game._ctx, () => applied(game, edit));
    return error === undefined ? { success: true } : { success: false, error };
  } catch (err) {
    // The thrown text is shown: debug edits run only where the host turned debugging on, for the author (#1045).
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function applied(game: Game, edit: DebugEdit): string | undefined {
  switch (edit.type) {
    case 'move':
      return move(game, edit);
    case 'shuffle':
      return shuffle(game, edit);
    case 'reorder':
      return reorder(game, edit);
    case 'setAttribute':
      return setAttribute(game, edit);
    default: {
      // `edit` is `never` here only while every DebugEdit has a case, so a new edit without one stops compiling (#52).
      const unhandled: never = edit;
      return `Unknown debug edit: ${(unhandled as DebugEdit).type}`;
    }
  }
}

function move(game: Game, edit: Extract<DebugEdit, { type: 'move' }>): string | undefined {
  const element = game.getElementById(edit.elementId);
  if (!element) return `Element not found: ${edit.elementId}`;
  const destination = game.getElementById(edit.destinationId);
  if (!destination) return `Destination not found: ${edit.destinationId}`;
  element.moveToInternal(destination, edit.position);
  return undefined;
}

function shuffle(game: Game, edit: Extract<DebugEdit, { type: 'shuffle' }>): string | undefined {
  const space = game.getElementById(edit.spaceId);
  if (!space) return `Space not found: ${edit.spaceId}`;
  if (!(space instanceof Space)) {
    return `Element ${space.id} ("${space.name}") is not a space, so it has no children to shuffle. Shuffle the space that holds it.`;
  }
  space.shuffleInternal();
  return undefined;
}

function reorder(game: Game, edit: Extract<DebugEdit, { type: 'reorder' }>): string | undefined {
  const element = game.getElementById(edit.elementId);
  if (!element) return `Element not found: ${edit.elementId}`;
  const parent = element.parent;
  if (!parent) return `Element has no parent`;
  const children = parent._t.children;
  const currentIndex = children.indexOf(element);
  if (currentIndex === -1) return `Element not found in parent's children`;
  const { targetIndex } = edit;
  if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= children.length) {
    return `Invalid target index: ${targetIndex}. Use a whole number from 0 to ${children.length - 1}.`;
  }
  children.splice(currentIndex, 1);
  children.splice(targetIndex, 0, element);
  childrenChanged(parent);
  return undefined;
}

const KIND_WORDS = { number: 'a number', text: 'text', boolean: 'true or false' } as const;
const KIND_TYPES = { number: 'number', text: 'string', boolean: 'boolean' } as const;

type Parsed = { value: unknown } | { refusal: string };

function setAttribute(game: Game, edit: Extract<DebugEdit, { type: 'setAttribute' }>): string | undefined {
  const element = game.getElementById(edit.elementId);
  if (!element) return `Element not found: ${edit.elementId}`;
  const listed = debugEditableOf(element.constructor as typeof GameElement);
  if (!Object.hasOwn(listed, edit.attribute)) return unlistedRefusal(element, edit.attribute, Object.keys(listed));
  const kind = listed[edit.attribute]!;
  const parsed = kind === 'seat' ? seatOf(game, edit.attribute, edit.value) : valueOf(kind, edit.attribute, edit.value);
  if ('refusal' in parsed) return `${element.constructor.name} ${element.name ? `"${element.name}"` : `#${element.id}`} ${parsed.refusal}`;
  (element as unknown as Record<string, unknown>)[edit.attribute] = parsed.value;
  return undefined;
}

function seatOf(game: Game, attribute: string, value: DebugAttributeValue): Parsed {
  if (value === null) return { value: undefined };
  const player = typeof value === 'number' ? game.getPlayer(value) : undefined;
  if (player) return { value: player };
  return { refusal: `takes a seat in ${attribute}, and this game has no seat ${JSON.stringify(value)}. Give a seat from 1 to ${game.players.length}, or none.` };
}

function valueOf(kind: Exclude<DebugEditableKind, 'seat'>, attribute: string, value: DebugAttributeValue): Parsed {
  if (typeof value === KIND_TYPES[kind] && (typeof value !== 'number' || Number.isFinite(value))) return { value };
  return { refusal: `takes ${KIND_WORDS[kind]} in ${attribute}, so it cannot be set to ${JSON.stringify(value)}. Give ${KIND_WORDS[kind]}.` };
}

function unlistedRefusal(element: GameElement, attribute: string, listed: string[]): string {
  return `${element.constructor.name} does not let the debug panel edit "${attribute}". ` + (listed.length
    ? `It lists ${listed.join(', ')} in static debugEditable; add "${attribute}" there to edit it.`
    : `It lists no attributes; add static debugEditable = { ${attribute}: <kind> } as const to the class, where the kind is ${KINDS_WORDS}.`);
}

const KINDS_WORDS = "'number', 'text', 'boolean' or 'seat'";

const KINDS: ReadonlySet<unknown> = new Set<DebugEditableKind>(['number', 'text', 'boolean', 'seat']);

/** The class's static debugEditable, or none; throws, naming the mistake, when a JS game or a cast lists a kind the panel does not know. */
export function debugEditableOf(cls: typeof GameElement): DebugEditable {
  const listed: unknown = cls.debugEditable ?? {};
  const example = `such as static debugEditable = { hp: 'number' } as const`;
  if (typeof listed !== 'object' || listed === null || Array.isArray(listed)) {
    throw new Error(`${cls.name} lists static debugEditable as ${JSON.stringify(listed)}. Name each attribute with one of the kinds ${KINDS_WORDS}, ${example}.`);
  }
  for (const [attribute, kind] of Object.entries(listed)) {
    if (!KINDS.has(kind)) {
      throw new Error(`${cls.name} lists ${JSON.stringify(kind)} as the kind of ${attribute} in static debugEditable. ` +
        `Give each attribute one of the kinds ${KINDS_WORDS}, ${example.replace('hp', attribute)}.`);
    }
  }
  return listed as DebugEditable;
}
