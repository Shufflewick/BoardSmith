import { ElementCollection, isElementClass, knownName } from './element-collection.js';
import { childrenChanged } from './cell-index.js';
import type {
  ElementClass,
  ElementContext,
  ElementTree,
  ElementJSON,
  ElementFinder,
  ElementAttributes,
  ImageRef,
} from './types.js';
import type { Player } from '../player/player.js';
import type { Game } from './game.js';
import { PersistentMap } from './persistent-map.js';
import { HIDDEN_PLACEHOLDER_ATTRIBUTE } from './hidden-placeholder.js';
import { PLAYER_IDENTITY_ATTRIBUTES, engineOwnedAttributeNames } from './engine-attributes.js';
import type { VisibilityMode, VisibilityState } from './visibility.js';
import {
  canPlayerSee,
  copyVisibilityState,
  grantSeats,
  hideSeats,
  resolveVisibility,
  visibilityFromMode,
} from './visibility.js';
import { devWarn, isDevMode } from '../../utils/dev.js';
import { RedactedAttributeError, type RedactionReason } from '../errors.js';
import {
  decodeTypedArray,
  encodeTypedArray,
  isEncodableTypedArray,
  TYPED_ARRAY_MARKER,
  type SerializedTypedArray,
} from './typed-array-codec.js';

// The one write path for classRegistry, so a name collision can never be silently reintroduced.
export function registerElementClass(
  ctx: ElementContext,
  name: string,
  cls: ElementClass,
): void {
  const existing = ctx.classRegistry.get(name);

  if (!existing) {
    ctx.classRegistry.set(name, cls);
    return;
  }

  if (existing === cls) {
    return;
  }

  if (ctx._builtinSeededNames?.has(name)) {
    ctx.classRegistry.set(name, cls);
    ctx._builtinSeededNames.delete(name);
    return;
  }

  // A minifier collapses distinct class names to short ones, so a short name is no collision signal.
  const MINIFIED_NAME_MAX_LENGTH = 2;
  const looksMinified = name.length <= MINIFIED_NAME_MAX_LENGTH;
  if (isDevMode() && !looksMinified) {
    throw new Error(
      `Element class name collision: two different classes are both named "${name}". ` +
      `Rename one of them so every registered element class has a unique name.`
    );
  }

  ctx.classRegistry.set(name, cls);
}

// After setup a restore would not see an unregistered class, so refuse here rather than on the next undo.
export function registerCreatedElementClass(
  ctx: ElementContext,
  cls: ElementClass,
): void {
  // A subclass named like a built-in would be swapped in live but come back as the built-in on restore.
  const registered = ctx.classRegistry.get(cls.name);
  const heldByBuiltInSeed = registered !== cls && ctx._builtinSeededNames?.has(cls.name);
  if (ctx._setupComplete && (!registered || heldByBuiltInSeed)) {
    throw new Error(
      `Element class '${cls.name}' is created after setup but was never registered. ` +
      `Call this.registerElements([${cls.name}]) in your game's constructor.`
    );
  }
  registerElementClass(ctx, cls.name, cls);
}

function recordQueriedClassIfActive(ctx: ElementContext, classNameOrFinder: unknown): void {
  if (!ctx._pit02RecordingActive) return;
  if (!isElementClass(classNameOrFinder)) return;
  ctx._pit02RecordedClasses!.add(classNameOrFinder);
}

// The store restores every partition root directly under the game, so a root moved elsewhere snaps back.
function assertPartitionRootStays(element: GameElement, destination: GameElement): void {
  if (!element._ctx?._partitionRoots?.has(element._t.id) || destination === element._ctx.game) return;
  throw new Error(
    `"${element.name ?? element.constructor.name}" (id: ${element._t.id}) is a world partition root, ` +
    `and a partition's root must stay directly under the game. Move what is inside it ` +
    `instead (its pieces and spaces, with putInto() or reparent()), and leave the root where it is.`
  );
}

function markNearestPartition(
  from: GameElement,
  roots: ReadonlyMap<number, GameElement>,
  touched: Set<number>,
): void {
  for (let el: GameElement | undefined = from; el; el = el._t.parent) {
    if (roots.has(el._t.id)) {
      touched.add(el._t.id);
      return;
    }
  }
}

function markTouchedPartition(element: GameElement): void {
  const roots = element._ctx?._partitionRoots;
  if (!roots || roots.size === 0) return;
  element._ctx._touchedPartitions ??= new Set<number>();
  markNearestPartition(element, roots, element._ctx._touchedPartitions);
}

// Deliberately blunt: a partition merely looked at becomes a candidate; under-marking would lose a write.
export function reachPartition<T extends GameElement | undefined>(from: T): T {
  if (!from) return from;
  const ctx = from._ctx;
  const reached = ctx?._reachedPartitions;
  if (!reached) return from;
  markNearestPartition(from, reached.roots, reached.partitions);
  return from;
}

export const PILE_BRANCH = 'pile';

// A pile position would tell the seat how many elements were removed before it, and in what order.
export const WITHHELD_PILE_BRANCH = `${PILE_BRANCH}/removed`;

export function lookUpId(from: GameElement, id: number): GameElement | undefined {
  const indexed = from._ctx._elementsById.get(id);
  let underFrom = false;
  for (let el = indexed; el; el = el._t.parent) {
    if (el === from) underFrom = true;
    if (el === from._ctx.game) {
      if (underFrom) return indexed;
      break;
    }
  }
  return walkForId(from, id);
}

function walkForId(from: GameElement, id: number): GameElement | undefined {
  if (from._t.id === id) return from;
  for (const child of from._t.children) {
    const found = walkForId(child, id);
    if (found) return found;
  }
  return undefined;
}

export function forEachInSubtree(element: GameElement, visit: (element: GameElement) => void): void {
  visit(element);
  for (const child of element._t.children) forEachInSubtree(child, visit);
}

// Ids are sent in pile order, so any id that stayed would show where a card went in or which one left.
export function reissuePlaceholders(pile: GameElement): void {
  for (const child of pile._t.children) {
    forEachInSubtree(child, (reissued) => {
      reissued._t.placeholderToken = reissued._ctx.ids.mint(reissued._ctx.sequence++);
      markTouchedPartition(reissued);
    });
  }
}

function concealsFromSomeSeat(state: VisibilityState | undefined): boolean {
  return state !== undefined && (state.mode !== 'all' || (state.exceptPlayers?.length ?? 0) > 0);
}

function hiddenFromSomeSeat(place: GameElement): boolean {
  for (let at: GameElement | undefined = place; at; at = at._t.parent) {
    if (concealsFromSomeSeat(at._visibility)) return true;
    if (hasZoneVisibility(at) && concealsFromSomeSeat(at.getZoneVisibility())) return true;
  }
  return false;
}

function reachAll<T extends Iterable<GameElement>>(owner: GameElement, found: T): T {
  const reached = owner._ctx?._reachedPartitions;
  if (!reached) return found;
  for (const element of found) {
    markNearestPartition(element, reached.roots, reached.partitions);
  }
  return found;
}

// `id` keys every reference, snapshot entry and lookup, and `_t`/`_ctx` are internals; setting one breaks identity.
const RESERVED_ELEMENT_KEYS: ReadonlySet<string> = new Set(['id', '_t', '_ctx']);

class ReservedAttributeError extends Error {
  constructor(
    readonly key: string,
    readonly className: string,
    readonly elementName: string | undefined,
  ) {
    super(
      `Cannot set reserved property "${key}" on ${className} "${elementName ?? '(unnamed)'}".\n` +
      `  "${key}" is owned by the engine: ${RESERVED_KEY_REASONS[key] ?? 'it is element internals'}.\n` +
      `  Fix: rename the attribute (for example "${key}" -> "${key}Value"), or set it on your own ` +
      `class field in the element's constructor.`
    );
    this.name = 'ReservedAttributeError';
  }
}

const RESERVED_KEY_REASONS: Record<string, string> = {
  id: 'every element reference, snapshot entry and atId() lookup keys on it',
  _t: "it holds the element's tree position (parent and children)",
  _ctx: 'it holds the shared game context (sequence counter, class registry)',
};

/**
 * One entry of `static seatAttributes` (#269): the value of that attribute for
 * the seat this element is being serialized for.
 *
 * `element` is the live element, so the whole game is reachable from it
 * (`element.game`, `element.first(...)`, a parent's contents). `seat` is the
 * receiving seat, or `null` for a spectator. Returning `undefined` leaves the
 * attribute out of that seat's view.
 *
 * The element parameter defaults to `any` so a class can type its own
 * derivations against ITSELF (`(character: Character) => ...`), which is what
 * makes the hook readable at the declaration site.
 */
export type SeatAttributeDerivation<E extends GameElement = any> = (
  element: E,
  seat: number | null,
) => unknown;

function assertSeatAttributeName(element: GameElement, name: string, className: string): void {
  const engineOwned = engineOwnedAttributes(element);
  if (name.startsWith('_') || name.startsWith('$') || engineOwned.has(name)) {
    throw new Error(
      `${className}.seatAttributes.${name} names an attribute the engine owns.\n` +
      `  Engine-owned names (${[...engineOwned].join(', ')}) and names starting with "_" or "$" ` +
      `are structure the engine reads for itself.\n` +
      `  Fix: derive a different name (for example "${name}Readout").`
    );
  }
  if (Object.prototype.hasOwnProperty.call(element, name)) {
    throw new Error(
      `${className}.seatAttributes.${name} is also stored on this element.\n` +
      `  A derived attribute is computed at projection time and never stored, so a stored attribute of ` +
      `the same name would be a second, silently-ignored source for one value.\n` +
      `  Fix: delete the stored "${name}" field (the derivation replaces it), or derive a different name.`
    );
  }
}

function assertSeatAttributeSerializable(value: unknown, path: string, describe: () => string): void {
  const type = typeof value;
  if (type === 'function' || type === 'symbol' || type === 'bigint') {
    throw new Error(
      `${describe()} returned a value JSON cannot carry at '${path}': a ${type}.\n` +
      `  Fix: derive a plain serializable value (string, number, boolean, null, array, or plain object), ` +
      `or a GameElement, which serializes to a stable reference.`
    );
  }
  if (value === null || type !== 'object') return;
  if (Array.isArray(value)) {
    value.forEach((item, i) => assertSeatAttributeSerializable(item, `${path}[${i}]`, describe));
    return;
  }
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    assertSeatAttributeSerializable(nested, `${path}.${key}`, describe);
  }
}

export function isPlayerIdentityAttribute(element: GameElement, key: string): boolean {
  return isPlayerElement(element) && PLAYER_IDENTITY_ATTRIBUTES.has(key);
}

function engineOwnedAttributes(element: GameElement): ReadonlySet<string> {
  return engineOwnedAttributeNames((element as Partial<Pick<Player, '$type'>>).$type);
}

function notAFieldMessage(className: string, name: string, key: string): string {
  return (
    `Cannot create ${className} "${name}": "${key}" is not a field of ${className}, so a new ${className} has no "${key}".\n` +
    `  A seat's copy of the game rebuilds an element it cannot see from a new ${className}, so it could not tell that ` +
    `"${key}" is unknown, and a bot's search would read undefined instead.\n` +
    `  Naming an attribute with \`declare\` gives the class no field, because TypeScript erases \`declare\`.\n` +
    `  Fix: give ${className} the field with an initializer, \`${key} = <default>;\`, which is a field under every compiler setting, ` +
    `not \`declare ${key}: <type>;\`.`
  );
}

export function savedAttributeKeys(element: GameElement): string[] {
  const unserializable = (element.constructor as typeof GameElement).unserializableAttributes;
  return Object.keys(element).filter((key) => {
    const value = readDynamicAttribute(element, key);
    return !key.startsWith('_') && !unserializable.includes(key) && value !== undefined && !(value instanceof PersistentMap);
  });
}

export class GameElement<G extends Game = any, P extends Player = any> {
  /** Element name for identification and queries */
  name?: string = undefined;

  /** Player who owns this element (affects "mine" queries and visibility) */
  player?: P = undefined;

  /** Row position in grid layout */
  row?: number = undefined;

  /** Column position in grid layout */
  column?: number = undefined;

  /**
   * Image for single-sided elements (boards, mats, tokens).
   * For multi-sided elements (cards, dice), use $images instead.
   * System property - $ prefix indicates this is for the rendering system.
   */
  $image?: ImageRef = undefined;

  /**
   * Images for multi-sided elements, keyed by side name.
   * Common keys: 'face', 'back' for cards; 'side1'-'side6' for dice.
   * System property - $ prefix indicates this is for the rendering system.
   */
  $images?: Record<string, ImageRef> = undefined;

  /** Reference to the root game */
  game: G = undefined!;

  /** Shared context for all elements in the tree */
  _ctx: ElementContext = undefined!;

  /** Internal tree structure */
  _t: ElementTree<GameElement> = undefined!;

  readonly #live = true;

  /** Internal: whether `value` is the element itself, which a walk may write its dev-mode visit stamp onto, rather than a proxy over one. */
  static _isLive(value: GameElement): boolean {
    return #live in value;
  }

  /** Visibility state for this element */
  _visibility?: VisibilityState = undefined;

  /**
   * Attributes this copy of the element was never told (#19).
   *
   * Populated only on a restore from a per-seat REDACTED serialization, where
   * `visibleAttributes` withheld the value. Each name in here is also an own,
   * non-enumerable accessor on this element that THROWS
   * {@link RedactedAttributeError} on read, so a withheld attribute cannot be
   * mistaken for its class-field default. Non-enumerable is what keeps
   * `toJSON` and `resolveElementReferences` (both walk `savedAttributeKeys`,
   * an `Object.keys` filter) from reading it back.
   */
  _redactedAttributes?: Set<string> = undefined;

  /**
   * How many children the per-seat view this element was restored from said it
   * holds (`childCount`, #1108). A count-only element the seat cannot see
   * arrives with its count and no children, so this is the only place the
   * count survives. Read once, when a sampler fills the restored sandbox; not
   * written back by `toJSON`, since moves made in the sandbox would leave it stale.
   */
  _viewChildCount?: number = undefined;

  /** Static flag to identify GameElement classes */
  static isGameElement = true;

  /** Attributes that should not be serialized */
  static unserializableAttributes = ['_ctx', '_t', 'game', '_visibility'];

  /** Maximum nesting depth allowed when serializing an attribute value. */
  static MAX_SERIALIZE_DEPTH = 100;

  /** Attributes visible to all players (undefined = all visible) */
  static visibleAttributes: string[] | undefined = undefined;

  /**
   * Attributes COMPUTED for the seat receiving this element (#269).
   *
   * `visibleAttributes` is a whitelist over attributes the element already
   * stores, so a value whose visibility depends on a fact that can change has
   * to be stored already-gated, and every write path that can change the
   * gating fact has to remember to rewrite it. Miss one -- another character
   * takes the item, an event destroys it -- and the stale gated value is
   * served until that seat happens to issue a command that rewrites it.
   *
   * A derivation here runs when the element is serialized FOR A SEAT, reads
   * live state, and is never stored, so there is nothing to keep in step:
   *
   * ```ts
   * class Character extends Space<MyGame> {
   *   cell = 'AB-2';
   *   static seatAttributes = {
   *     // present only while this character carries a GPS unit
   *     coordinates: (character: Character) =>
   *       character.first(Gps) ? character.cell : undefined,
   *   };
   * }
   * ```
   *
   * - Returning `undefined` leaves the attribute out of that seat's view
   *   entirely: that is how a gate closes.
   * - The name may not be one the element also stores, nor one the engine owns
   *   -- a derived name that shadowed a stored one would be two sources for one
   *   attribute, which is the hazard this removes. Both are refused loudly.
   * - The derivation runs only where the seat can see the element at all: a
   *   hidden element's placeholder carries no derived attributes.
   * - The value is the seat's own, so `visibleAttributes` does not filter it --
   *   the derivation is the gate, and it already knew the seat.
   */
  static seatAttributes: Record<string, SeatAttributeDerivation> | undefined = undefined;

  constructor(ctx: Partial<ElementContext>) {
    this._ctx = ctx as ElementContext;

    if (!this._ctx.classRegistry) {
      this._ctx.classRegistry = new Map();
    }

    if (this._ctx.ids === undefined) {
      throw new Error(
        `Cannot construct ${this.constructor.name} outside a game: an element takes its id from ` +
          `the game it belongs to. Create it through the game instead, for example ` +
          `game.create(${this.constructor.name}, 'name') or space.create(${this.constructor.name}, 'name').`,
      );
    }
    const id = this._ctx.ids.mint(this._ctx.sequence++);
    this._t = {
      children: [],
      id,
      order: 'normal',
    };
  }

  /**
   * String representation of the element
   */
  toString(): string {
    return this.name ?? this.constructor.name.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  }

  /**
   * Get the parent element
   */
  get parent(): GameElement | undefined {
    return reachPartition(this._t.parent);
  }

  /**
   * Get all direct children
   */
  get children(): ElementCollection<GameElement> {
    return reachAll(this, ElementCollection.from(this._t.children) as ElementCollection<GameElement>);
  }

  /**
   * Check if this element has no children
   */
  isEmpty(): boolean {
    return this._t.children.length === 0;
  }

  /**
   * Check if this element belongs to the current player context
   */
  isMine(): boolean {
    if (!this._ctx.player) return false;
    return this.player === this._ctx.player;
  }

  /**
   * Get the branch path from root to this element (e.g., "0/2/1"). An element
   * in `game.pile` has a path under `pile` (e.g., "pile/1"), so it can never be
   * read as the path of an element in the tree (#655).
   */
  branch(): string {
    const path: (number | string)[] = [];
    let current: GameElement = this as GameElement;

    while (current._t.parent) {
      const parent: GameElement = current._t.parent;
      path.unshift(siblingIndexOf(parent._t.children, current));
      current = parent;
    }
    if (current === this.game?.pile) path.unshift(PILE_BRANCH);

    return path.join('/');
  }

  /**
   * Find an element by its branch path
   */
  atBranch(branch: string): GameElement | undefined {
    if (!branch) return this;

    const indices = branch.split('/').map(Number);
    let current: GameElement = this;

    for (const index of indices) {
      const child = current._t.children[index];
      if (!child) return undefined;
      current = child;
    }

    return reachPartition(current);
  }

  /**
   * Find an element by its immutable ID, in this element's subtree. A lookup
   * from the game's id index when it can be one (see {@link lookUpId}).
   */
  atId(id: number): GameElement | undefined {
    return reachPartition(lookUpId(this, id));
  }

  /**
   * Create a child element within this container.
   *
   * The new element becomes a child of this element in the tree structure.
   * Use this to build your game's element hierarchy during setup.
   *
   * @param elementClass - The element class to instantiate (e.g., `Card`, `Piece`)
   * @param name - Name for the element (used in queries and display)
   * @param attributes - Optional initial attribute values
   * @returns The created element
   *
   * @example
   * ```typescript
   * // Create a simple element
   * const piece = board.create(Piece, 'pawn');
   *
   * // Create with attributes
   * const card = deck.create(Card, 'Fireball', {
   *   damage: 5,
   *   cost: 3,
   *   $image: 'cards/fireball.png'
   * });
   *
   * // Create player-owned element
   * const hand = game.create(Hand, 'hand', { player: currentPlayer });
   * ```
   */
  create<T extends GameElement>(
    elementClass: ElementClass<T>,
    name: string,
    attributes?: ElementAttributes<T>
  ): T {
    return this.createInternal(elementClass, name, attributes);
  }

  /**
   * Internal creation method called by command executor
   */
  createInternal<T extends GameElement>(
    elementClass: ElementClass<T>,
    name: string,
    attributes?: Record<string, unknown>
  ): T {
    if (!elementClass) {
      throw new Error(
        `Cannot create element: elementClass is ${elementClass}.\n` +
        `Parent: ${this.constructor.name} "${this.name}"\n` +
        `Hint: Make sure you imported the element class correctly.`
      );
    }

    if (typeof elementClass !== 'function') {
      const given: unknown = elementClass;
      throw new Error(
        `Cannot create element: expected a class constructor, got ${typeof elementClass}.\n` +
        `Parent: ${this.constructor.name} "${this.name}"\n` +
        (isElement(given)
          ? `Value: the ${given.constructor.name} "${given.name}", an element; pass its class instead.`
          : `Hint: Pass a GameElement subclass, such as Piece or Space.`)
      );
    }

    registerCreatedElementClass(this._ctx, elementClass as ElementClass);

    let element: T;
    try {
      element = new elementClass(this._ctx);
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Failed to instantiate ${elementClass.name}:\n` +
        `  Error: ${errMsg}\n` +
        `  Parent: ${this.constructor.name} "${this.name}"\n` +
        `  Hint: Check that ${elementClass.name} constructor accepts a context parameter.`
      );
    }

    element.name = name;
    element.game = this.game;

    if (attributes) {
      const unknownKey = Object.keys(attributes).find((key) => !(key in element));
      if (unknownKey !== undefined) throw new Error(notAFieldMessage(elementClass.name, name, unknownKey));
      try {
        for (const [key, value] of Object.entries(attributes)) {
          if (RESERVED_ELEMENT_KEYS.has(key)) {
            throw new ReservedAttributeError(key, elementClass.name, name);
          }
          Object.assign(element, { [key]: value });
        }
      } catch (error) {
        if (error instanceof ReservedAttributeError) throw error;
        const errMsg = error instanceof Error ? error.message : String(error);
        throw new Error(
          `Failed to set attributes on ${elementClass.name} "${name}":\n` +
          `  Error: ${errMsg}\n` +
          `  Attributes: ${Object.keys(attributes).join(', ')}`
        );
      }
    }

    if (this._ctx._elementsById.get(this._t.id) === this) {
      forEachInSubtree(element, (built) => this._ctx._elementsById.set(built._t.id, built));
    }
    this.addChild(element);

    return element;
  }

  /**
   * Create multiple child elements
   */
  createMany<T extends GameElement>(
    count: number,
    elementClass: ElementClass<T>,
    name: string,
    attributes?: ElementAttributes<T> | ((index: number) => ElementAttributes<T>)
  ): ElementCollection<T> {
    const elements = new ElementCollection<T>();

    for (let i = 0; i < count; i++) {
      const attrs = typeof attributes === 'function' ? attributes(i) : attributes;
      elements.push(this.create(elementClass, name, attrs));
    }

    return elements;
  }

  /**
   * Add a child element to this element
   */
  protected addChild(element: GameElement): void {
    element._t.parent = this;
    childrenChanged(this);

    if (this._t.order === 'stacking') {
      this._t.children.unshift(element);
    } else {
      this._t.children.push(element);
    }
  }

  /**
   * Remove a child element from this element
   */
  protected removeChild(element: GameElement): void {
    const index = this._t.children.indexOf(element);
    if (index !== -1) {
      this._t.children.splice(index, 1);
      element._t.parent = undefined;
      childrenChanged(this);
    }
  }

  /**
   * Set the ordering mode for children
   */
  setOrder(order: 'normal' | 'stacking'): void {
    this._t.order = order;
  }

  /**
   * Internal move method shared by every element that can relocate in the
   * tree (`Piece.putInto`/`remove`, `Space.reparent`/`remove`). Lifted
   * verbatim from the former `Piece.moveToInternal` (163-01/D22-D23) so
   * there is exactly ONE splice+cycle-guard path — the
   * sealed-old-parent check below cannot be bypassed by a new caller.
   */
  moveToInternal(destination: GameElement, position?: 'first' | 'last'): void {
    // Must run before any mutation: moving into a descendant would leave a detached cycle.
    if (destination === this) {
      throw new Error(
        `Cannot move "${this.name ?? this.constructor.name}" into itself ` +
        `(an element is trivially its own descendant). ` +
        `putInto() destination must not be the element being moved.`
      );
    }
    for (let el: GameElement | undefined = destination._t.parent; el; el = el._t.parent) {
      if (el === this) {
        throw new Error(
          `Cannot move "${this.name ?? this.constructor.name}" into its own descendant ` +
          `"${destination.name ?? destination.constructor.name}". This would create a ` +
          `detached cycle in the element tree.`
        );
      }
    }

    // A closure holding a constructor-local element points at the discarded tree after a restore, so the move vanishes.
    if (isDevMode()) {
      for (let el: GameElement = destination; el._t.parent; el = el._t.parent) {
        if (!el._t.parent._t.children.includes(el)) {
          devWarn(
            `detached-destination:${destination.name ?? destination.constructor.name}`,
            `putInto() destination "${destination.name ?? destination.constructor.name}" is detached ` +
            `from the live element tree — the moved element will NOT appear in the serialized game. ` +
            `This usually means a closure built in the game constructor (an action or flow step) is holding ` +
            `a stale reference to an element from before a snapshot restore. Reach elements via game attributes ` +
            `(this.scorePile) or queries (element.game.first(...)), never via captured local variables.`
          );
          break;
        }
      }
    }

    assertPartitionRootStays(this, destination);

    const oldParent = this._t.parent;

    // Must run before the splice, so a rejected removal leaves the tree untouched; adding into a sealed Space is fine.
    if (oldParent && isSealableContainer(oldParent) && oldParent.sealed) {
      throw new Error(
        `Cannot remove "${this.name ?? this.constructor.name}" from "${oldParent.name ?? oldParent.constructor.name}": ` +
        `this Space is sealed (append-only) and does not allow elements to be removed from it. ` +
        `Elements may still be added to a sealed Space.`
      );
    }

    // Both ends: a cross-partition move dirties a destination never hydrated; after the guards, before the splice.
    markTouchedPartition(this);
    markTouchedPartition(destination);

    if (oldParent) {
      const index = oldParent._t.children.indexOf(this);
      if (index === -1) {
        const elementName = `"${this.name ?? this.constructor.name}" (id: ${this.id})`;
        const parentName = `"${oldParent.name ?? oldParent.constructor.name}" (id: ${oldParent.id})`;
        throw new Error(
          `Cannot move ${elementName}: its parent ${parentName} does not list it among its children.\n` +
          `  Either a closure built in the game constructor holds this element from before a snapshot ` +
          `restore (reach it via a game attribute or query instead), or something wrote _t.children ` +
          `directly (use putInto()/moveTo(), which keep the parent reference and the children array in step).`
        );
      }
      oldParent._t.children.splice(index, 1);
      childrenChanged(oldParent);
    }

    this._t.parent = destination;
    childrenChanged(destination);

    const pos = position ?? (destination._t.order === 'stacking' ? 'first' : 'last');
    if (pos === 'first') {
      destination._t.children.unshift(this);
    } else {
      destination._t.children.push(this);
    }

    // Ids that stayed would show a seat where a card went in or which one left (#715).
    if (hiddenFromSomeSeat(destination)) reissuePlaceholders(destination);
    if (oldParent && oldParent !== destination && hiddenFromSomeSeat(oldParent)) reissuePlaceholders(oldParent);
  }

  /**
   * Find all matching descendant elements.
   *
   * Searches this element's entire subtree (children, grandchildren, etc.)
   * for elements matching the given class and/or filter conditions.
   *
   * @param className - Element class to filter by (e.g., `Card`, `Piece`)
   * @param finders - Additional filters: attribute objects or predicate functions
   * @returns ElementCollection of matching elements
   *
   * @example
   * ```typescript
   * // Find all Cards anywhere in the game
   * const allCards = game.all(Card);
   *
   * // Find Cards with specific attributes
   * const redCards = game.all(Card, { color: 'red' });
   *
   * // Find Cards matching a condition
   * const playableCards = hand.all(Card, c => c.cost <= player.mana);
   *
   * // Combine class and condition
   * const cheapRedCards = game.all(Card, { color: 'red' }, c => c.cost < 3);
   * ```
   */
  all<F extends GameElement>(
    className: ElementClass<F>,
    ...finders: ElementFinder<F>[]
  ): ElementCollection<F>;
  all(...finders: ElementFinder<GameElement>[]): ElementCollection<GameElement>;
  all<F extends GameElement>(
    classNameOrFinder?: ElementClass<F> | ElementFinder<F>,
    ...finders: ElementFinder<F>[]
  ): ElementCollection<F> {
    recordQueriedClassIfActive(this._ctx, classNameOrFinder);
    return reachAll(this, ElementCollection._finder(this._t.children, classNameOrFinder, finders, Infinity, false, new ElementCollection<F>()));
  }

  /**
   * Find the first matching descendant element.
   *
   * Returns the first element found in depth-first order that matches
   * the given class and/or filter conditions.
   *
   * @param className - Element class to filter by
   * @param finders - Additional filters
   * @returns First matching element, or `undefined` if none found
   *
   * @example
   * ```typescript
   * // Get top card from deck (first child)
   * const topCard = deck.first(Card);
   *
   * // Find first unoccupied space
   * const emptySpace = board.first(Space, s => s.isEmpty());
   *
   * // Find player's first piece
   * const myPiece = game.first(Piece, { player: currentPlayer });
   * ```
   */
  first<F extends GameElement>(
    className: ElementClass<F>,
    ...finders: ElementFinder<F>[]
  ): F | undefined;
  first(...finders: ElementFinder<GameElement>[]): GameElement | undefined;
  first<F extends GameElement>(
    classNameOrFinder?: ElementClass<F> | ElementFinder<F>,
    ...finders: ElementFinder<F>[]
  ): F | undefined {
    recordQueriedClassIfActive(this._ctx, classNameOrFinder);
    return reachPartition(ElementCollection._finder<F, F[]>(this._t.children, classNameOrFinder, finders, 1, false, [])[0]);
  }

  /**
   * Find the first N matching descendant elements.
   *
   * @param n - Maximum number of elements to return
   * @param className - Element class to filter by
   * @param finders - Additional filters
   * @returns ElementCollection with up to N matching elements
   *
   * @example
   * ```typescript
   * // Draw 3 cards from deck
   * const drawnCards = deck.firstN(3, Card);
   *
   * // Get first 5 pieces in play area
   * const pieces = playArea.firstN(5, Piece);
   * ```
   */
  firstN<F extends GameElement>(
    n: number,
    className: ElementClass<F>,
    ...finders: ElementFinder<F>[]
  ): ElementCollection<F>;
  firstN(n: number, ...finders: ElementFinder<GameElement>[]): ElementCollection<GameElement>;
  firstN<F extends GameElement>(
    n: number,
    classNameOrFinder?: ElementClass<F> | ElementFinder<F>,
    ...finders: ElementFinder<F>[]
  ): ElementCollection<F> {
    recordQueriedClassIfActive(this._ctx, classNameOrFinder);
    return reachAll(this, ElementCollection._finder(this._t.children, classNameOrFinder, finders, n, false, new ElementCollection<F>()));
  }

  /**
   * Find the last matching descendant element.
   *
   * Returns the last element found that matches the given conditions.
   * Useful for "bottom of deck" or most recently added elements.
   *
   * @param className - Element class to filter by
   * @param finders - Additional filters
   * @returns Last matching element, or `undefined` if none found
   *
   * @example
   * ```typescript
   * // Get bottom card from deck
   * const bottomCard = deck.last(Card);
   *
   * // Get most recently played card
   * const lastPlayed = discardPile.last(Card);
   * ```
   */
  last<F extends GameElement>(
    className: ElementClass<F>,
    ...finders: ElementFinder<F>[]
  ): F | undefined;
  last(...finders: ElementFinder<GameElement>[]): GameElement | undefined;
  last<F extends GameElement>(
    classNameOrFinder?: ElementClass<F> | ElementFinder<F>,
    ...finders: ElementFinder<F>[]
  ): F | undefined {
    recordQueriedClassIfActive(this._ctx, classNameOrFinder);
    return reachPartition(ElementCollection._finder<F, F[]>(this._t.children, classNameOrFinder, finders, 1, true, [])[0]);
  }

  /**
   * Find the last N matching descendant elements.
   *
   * @param n - Maximum number of elements to return
   * @param className - Element class to filter by
   * @param finders - Additional filters
   * @returns ElementCollection with up to N matching elements
   *
   * @example
   * ```typescript
   * // Get bottom 3 cards from deck
   * const bottomCards = deck.lastN(3, Card);
   * ```
   */
  lastN<F extends GameElement>(
    n: number,
    className: ElementClass<F>,
    ...finders: ElementFinder<F>[]
  ): ElementCollection<F>;
  lastN(n: number, ...finders: ElementFinder<GameElement>[]): ElementCollection<GameElement>;
  lastN<F extends GameElement>(
    n: number,
    classNameOrFinder?: ElementClass<F> | ElementFinder<F>,
    ...finders: ElementFinder<F>[]
  ): ElementCollection<F> {
    recordQueriedClassIfActive(this._ctx, classNameOrFinder);
    return reachAll(this, ElementCollection._finder(this._t.children, classNameOrFinder, finders, n, true, new ElementCollection<F>()));
  }

  /**
   * Check if any matching descendant elements exist.
   *
   * More efficient than `all().length > 0` because it stops at first match.
   *
   * @param className - Element class to filter by
   * @param finders - Additional filters
   * @returns `true` if at least one matching element exists
   *
   * @example
   * ```typescript
   * // Check if player has any cards
   * if (hand.has(Card)) { ... }
   *
   * // Check if player can afford any card
   * if (shop.has(Card, c => c.cost <= player.gold)) { ... }
   *
   * // Check for specific card type
   * if (hand.has(Card, { type: 'attack' })) { ... }
   * ```
   */
  has<F extends GameElement>(
    className: ElementClass<F>,
    ...finders: ElementFinder<F>[]
  ): boolean;
  has(...finders: ElementFinder<GameElement>[]): boolean;
  has<F extends GameElement>(
    classNameOrFinder?: ElementClass<F> | ElementFinder<F>,
    ...finders: ElementFinder<F>[]
  ): boolean {
    recordQueriedClassIfActive(this._ctx, classNameOrFinder);
    return ElementCollection._finder<F, F[]>(this._t.children, classNameOrFinder, finders, 1, false, []).length > 0;
  }

  /**
   * Count matching descendant elements.
   *
   * @param className - Element class to filter by
   * @param finders - Additional filters
   * @returns Number of matching elements
   *
   * @example
   * ```typescript
   * // Count cards in hand
   * const handSize = hand.count(Card);
   *
   * // Count damage tokens on a unit
   * const damage = unit.count(DamageToken);
   * ```
   */
  count<F extends GameElement>(
    className: ElementClass<F>,
    ...finders: ElementFinder<F>[]
  ): number;
  count(...finders: ElementFinder<GameElement>[]): number;
  count<F extends GameElement>(
    classNameOrFinder?: ElementClass<F> | ElementFinder<F>,
    ...finders: ElementFinder<F>[]
  ): number {
    return this.all(classNameOrFinder as ElementClass<F>, ...finders).length;
  }

  /**
   * Get effective visibility (own or inherited from parent zone)
   */
  getEffectiveVisibility(): VisibilityState {
    if (this._visibility?.explicit) {
      return this._visibility;
    }
    return resolveVisibility(this._visibility, this.getParentZoneVisibility());
  }

  /**
   * Get the zone visibility from the nearest parent Space
   */
  protected getParentZoneVisibility(): VisibilityState | undefined {
    const parent = this._t.parent;
    if (!parent) return undefined;

    if (hasZoneVisibility(parent)) {
      const zoneVis = parent.getZoneVisibility();
      if (zoneVis) return zoneVis;
    }

    return parent.getParentZoneVisibility?.();
  }

  /**
   * Whether the seat's view carries this element (#1062, #961): its own
   * visibility allows the seat, and so does every ancestor's, except the
   * hidden ones between it and a concealed zone the seat can see, since a
   * granted element below a zone's hidden child is sent inside that zone.
   */
  isVisibleTo(player: Player | number): boolean {
    return deepestRevealed(this, typeof player === 'number' ? player : player.seat) === this;
  }

  /**
   * The nearest `player` up the tree: this element's, else its parent's
   * owner. This is the real owner. A seat's view may read ownership
   * differently: past an element the seat is not sent, only an element's own
   * player counts (#1209). Ask `isVisibleTo` what a seat sees, not this.
   */
  getEffectiveOwner(): Player | undefined {
    if (this.player) return this.player;
    return this._t.parent?.getEffectiveOwner();
  }

  /**
   * Check if this element is visible in the current context
   */
  isVisible(): boolean {
    if (!this._ctx.player) return true;
    return this.isVisibleTo(this._ctx.player);
  }

  /**
   * Explicitly set this element's visibility, overriding the zone default it
   * would otherwise inherit from its parent Space.
   *
   * On a Space this governs the SPACE ITSELF, not its contents — use
   * `contentsHidden()` / `addZoneVisibleTo()` for those.
   */
  setVisibility(mode: VisibilityMode): void {
    this._visibility = visibilityFromMode(mode);
  }

  /**
   * Make this element visible to all (overrides zone default)
   */
  showToAll(): void {
    this.setVisibility('all');
  }

  /**
   * Make this element visible only to its owner (overrides zone default)
   */
  showToOwner(): void {
    this.setVisibility('owner');
  }

  /**
   * Hide this element from all (overrides zone default)
   */
  hideFromAll(): void {
    this.setVisibility('hidden');
  }

  /**
   * Add specific players who can see this element (beyond inherited visibility)
   */
  addVisibleTo(...players: (Player | number)[]): void {
    const positions = players.map((p) => (typeof p === 'number' ? p : p.seat));
    this.addVisibleToInternal(positions);
  }

  /**
   * Show this element only to a specific player (hide from all others)
   */
  showOnlyTo(player: Player | number): void {
    const seat = typeof player === 'number' ? player : player.seat;
    this._visibility = {
      mode: 'hidden',
      addPlayers: [seat],
      explicit: true,
    };
  }

  /**
   * Hide this element from specific players. With a setting of its own, this
   * adds to it: seats hidden earlier stay hidden and no seat gains sight.
   * Without one, it becomes visible to all but these seats, overriding its zone.
   * For one seat, the later of `hideFrom` and `addVisibleTo` wins.
   */
  hideFrom(...players: (Player | number)[]): void {
    const positions = players.map((p) => (typeof p === 'number' ? p : p.seat));
    this._visibility = hideSeats(this._visibility?.explicit ? this._visibility : { mode: 'all', explicit: true }, positions);
  }

  /**
   * Clear explicit visibility, reverting to inherited zone visibility
   */
  clearVisibility(): void {
    this._visibility = undefined;
  }

  /**
   * Internal method to add players to visibility list
   */
  addVisibleToInternal(players: number[]): void {
    this._visibility = grantSeats(this._visibility ?? { mode: 'hidden', explicit: false }, players);
  }

  /**
   * Does this copy of the game know `key`, or was it withheld (#19)?
   *
   * `false` everywhere except inside a per-seat redacted clone (a bot's MCTS
   * search sandbox is the one the engine builds itself), so a rule that asks
   * costs nothing in the authoritative game and stays honest in the sandbox.
   *
   * @example
   * ```typescript
   * if (opponent.isAttributeRedacted('pack')) return [];  // nothing to offer
   * return opponent.pack.filter(...)                       // safe to read
   * ```
   */
  isAttributeRedacted(key: string): boolean {
    return this._redactedAttributes?.has(key) ?? false;
  }

  /** Every attribute withheld from this copy of the element (#19). */
  get redactedAttributes(): readonly string[] {
    return this._redactedAttributes ? [...this._redactedAttributes] : [];
  }

  // The setter lets a search write a value it learns; a getter-only property would fail every sandbox write.
  private _redactAttributes(keys: Iterable<string>, reason: RedactionReason): void {
    for (const key of keys) {
      (this._redactedAttributes ??= new Set()).add(key);
      Object.defineProperty(this, key, {
        configurable: true,
        enumerable: false,
        get: () => {
          throw new RedactedAttributeError(key, this.constructor.name, this._t.id, reason);
        },
        set: (value: unknown) => {
          this._redactedAttributes?.delete(key);
          Object.defineProperty(this, key, {
            value, writable: true, enumerable: true, configurable: true,
          });
        },
      });
    }
  }

  /**
   * Take away every attribute a REDACTED serialization did not carry, and make
   * reading one throw (#19, #147, #148).
   *
   * The constructor that just ran filled each of them in with its class-field
   * initializer, which is the whole defect: `0` is a real map square, `[]` is a
   * real empty pack, `undefined` is a real "nobody set this". The withheld
   * NAMES are not on the wire (a name list would disclose which optional
   * attributes the owner has set), so they are derived here from what this
   * copy's own class declares against what the JSON actually carries.
   *
   * `isKnown` answers, for a key the JSON does not carry, whether this copy was
   * told it anyway: the class's `visibleAttributes` whitelist for a whitelist
   * redaction, nothing at all for a hidden placeholder (which carries no game
   * attributes by construction), and additionally the engine's own root fields
   * on the game root, whose audience the engine settles for itself.
   *
   * Engine-owned structure is never withheld: it holds no secret, and taking it
   * away would take the tree apart. The one exception is a hidden placeholder's
   * `name`, which no tree operation reads and which names the card (#1782).
   *
   * @internal Engine-internal. Called by `fromJSON` and `Game.loadSerializedState`.
   */
  static _restoreRedaction(
    element: GameElement,
    json: ElementJSON,
    reason: RedactionReason,
    isKnown: (key: string) => boolean,
  ): void {
    const Class = element.constructor as typeof GameElement;
    const unserializable = new Set(Class.unserializableAttributes);
    const engineOwned = engineOwnedAttributes(element);
    const withheld = Object.keys(element).filter((key) => (
      !key.startsWith('_') &&
      !unserializable.has(key) &&
      !engineOwned.has(key) &&
      !isKnown(key) &&
      !(key in json.attributes)
    ));
    if (reason === 'hidden-element' && json.name === undefined) withheld.push('name');
    element._redactAttributes(withheld, reason);
  }

  /**
   * What `static seatAttributes` derives for ONE seat (#269).
   *
   * Returns the already-serialized values to merge into that seat's node, or
   * `undefined` when the class declares no derivations. Nothing is written to
   * the element: a derived attribute exists only in the projection that asked
   * for it, which is what makes it impossible to serve stale.
   *
   * @internal Engine-internal. Called by `Game`'s per-seat redaction.
   */
  _seatAttributesFor(seat: number | null): Record<string, unknown> | undefined {
    const derivations = (this.constructor as typeof GameElement).seatAttributes;
    if (derivations === undefined) return undefined;

    const className = this.constructor.name;
    const derived: Record<string, unknown> = {};
    for (const [name, derive] of Object.entries(derivations)) {
      const describe = () =>
        `${className}.seatAttributes.${name} (projecting for ${seat === null ? 'a spectator' : `seat ${seat}`})`;

      assertSeatAttributeName(this, name, className);

      let value: unknown;
      try {
        value = derive(this, seat);
      } catch (cause) {
        throw new Error(
          `${describe()} threw: ${cause instanceof Error ? cause.message : String(cause)}\n` +
          `  A derivation runs while the element is being serialized for a seat, so it must read state and ` +
          `return a value -- it may not write, and it may not assume state a seat can reach is present.`,
          { cause },
        );
      }

      if (value === undefined) continue;

      const serialized = encodeValue(value, this._ctx, className, name);
      assertSeatAttributeSerializable(serialized, name, describe);
      derived[name] = serialized;
    }
    return derived;
  }

  /**
   * Serialize this element and its descendants to JSON
   */
  toJSON(): ElementJSON {
    const className = this.constructor.name;
    const attributes: Record<string, unknown> = {};
    for (const key of savedAttributeKeys(this)) {
      attributes[key] = encodeValue((this as Record<string, unknown>)[key], this._ctx, className, key);
    }

    // Getters live on the prototype, so the own-key loop misses notation, which board refs are matched on.
    if (attributes.notation === undefined) {
      try {
        const notation = (this as { notation?: unknown }).notation;
        if (typeof notation === 'string' && notation.length > 0) {
          attributes.notation = notation;
        }
      } catch {
        // A notation getter that depends on not-yet-set state may throw; ignore.
      }
    }

    // An MCTS clone re-serializes a redacted sandbox, and without the marker restore hands back class defaults (#147).
    if (readDynamicAttribute(this, HIDDEN_PLACEHOLDER_ATTRIBUTE) === true) {
      attributes[HIDDEN_PLACEHOLDER_ATTRIBUTE] = true;
    }

    const json: ElementJSON = {
      className,
      id: this._t.id,
      attributes,
    };

    const name = knownName(this);
    if (name) json.name = name;

    if (this._redactedAttributes && this._redactedAttributes.size > 0) {
      json.redacted = true;
    }

    // A copy: a snapshot sharing the live object would be corrupted by later mutations.
    if (this._visibility) {
      json.visibility = copyVisibilityState(this._visibility);
    }

    if (this._t.placeholderToken !== undefined) json.placeholderToken = this._t.placeholderToken;

    if (this._t.children.length > 0) {
      json.children = this._t.children.map((child) => child.toJSON());
    }

    return json;
  }

  /**
   * Resolve element references in this element's attributes after deserialization.
   * Called after the entire element tree is restored to convert
   * { __elementRef: "path" } objects back to actual element references.
   */
  resolveElementReferences(game: Game): void {
    for (const key of savedAttributeKeys(this)) {
      (this as Record<string, unknown>)[key] = decodeValue((this as Record<string, unknown>)[key], game);
    }

    for (const child of this._t.children) {
      child.resolveElementReferences(game);
    }
  }

  /**
   * Runs on this element each time a restore rebuilds it from saved state
   * (#1349): a cold restore, undo, rewind, a bot's search copy, and a world
   * partition adopted from storage. It runs last, once the whole restored tree
   * is decoded and the turn order and random state are back, and in a bot's
   * search copy once its `determinize` sampler has filled in the hidden values
   * (#1352). So element references, other elements' attributes, the flow and
   * the random state hold their real values, except that in a world a reference
   * into a partition that is not resident stays unresolved. It does not run on
   * construction or on replay, where the game's own code writes every value again.
   *
   * Use it to re-apply what the saved bytes cannot carry, such as freezing an
   * attribute the game never edits in place (`deepFreeze` is the game's own helper):
   *
   * ```ts
   * protected override afterRestore(): void {
   *   if (!this.isAttributeRedacted('data') && this.data) deepFreeze(this.data);
   * }
   * ```
   *
   * - It must not change any saved value: a restore that wrote state would
   *   make the restored game differ from the one that was saved.
   * - In a per-seat copy, reading an attribute the seat was not told throws
   *   {@link RedactedAttributeError}, so ask {@link isAttributeRedacted} first.
   */
  protected afterRestore(): void {}

  /** Runs `afterRestore` on every element of this subtree; engine-internal, called once a restore is complete. */
  _afterRestoreSubtree(): void {
    forEachInSubtree(this, (element) => element.afterRestore());
  }

  /**
   * Create an element tree from JSON
   */
  static fromJSON<T extends GameElement>(
    json: ElementJSON,
    ctx: ElementContext,
    classRegistry: Map<string, ElementClass>
  ): T {
    const ElementClass = classRegistry.get(json.className);
    if (!ElementClass) {
      const registeredClasses = Array.from(classRegistry.keys()).join(', ');
      throw new Error(
        `Unknown element class: "${json.className}"\n\n` +
        `This error occurs when deserializing game state (e.g., after restart, undo, or bot move).\n\n` +
        `Registered classes: ${registeredClasses || '(none)'}\n\n` +
        `To fix this, register the class in your Game constructor:\n` +
        `  this.registerElements([${json.className}, ...]);\n\n` +
        `Or check that "${json.className}" is spelled correctly and imported.`
      );
    }

    const element = new ElementClass(ctx);
    if (ctx.game) (element as GameElement).game = ctx.game;
    element._t.id = json.id;
    if (json.placeholderToken !== undefined) element._t.placeholderToken = json.placeholderToken;

    if (json.name) {
      element.name = json.name;
    }
    if (json.childCount !== undefined) element._viewChildCount = json.childCount;

    if (json.visibility) {
      element._visibility = copyVisibilityState(json.visibility);
    }

    if (json.zoneVisibility) {
      if (isZoneVisibilityRestorer(element)) {
        element._restoreZoneVisibility(json.zoneVisibility);
      }
    }

    const derivedNames = new Set(
      Object.keys((element.constructor as typeof GameElement).seatAttributes ?? {}),
    );
    for (const [key, value] of Object.entries(json.attributes)) {
      if (derivedNames.has(key)) continue;
      let getterOnly = false;
      for (let proto: object | null = element; proto; proto = Object.getPrototypeOf(proto)) {
        const desc = Object.getOwnPropertyDescriptor(proto, key);
        if (desc) {
          getterOnly = !!desc.get && !desc.set;
          break;
        }
      }
      if (getterOnly) continue;
      Object.assign(element, { [key]: value });
    }

    // Class field defaults are a lie for a withheld attribute (0 is a real square), so reading one must throw.
    const hiddenPlaceholder = json.attributes[HIDDEN_PLACEHOLDER_ATTRIBUTE] === true;
    if (hiddenPlaceholder || json.redacted) {
      const Class = element.constructor as typeof GameElement;
      const whitelist = new Set(Class.visibleAttributes ?? []);
      GameElement._restoreRedaction(
        element,
        json,
        hiddenPlaceholder ? 'hidden-element' : 'attribute-whitelist',
        hiddenPlaceholder ? () => false : (key) => whitelist.has(key),
      );
    }

    if (json.children) {
      for (const childJson of json.children) {
        const child = GameElement.fromJSON(childJson, ctx, classRegistry);
        child._t.parent = element;
        element._t.children.push(child);
      }
    }

    return element as T;
  }

  /**
   * Get the immutable ID
   */
  get id(): number {
    return this._t.id;
  }

  /**
   * Compare this element to another by ID.
   * Use this instead of === or .includes() which fail due to object reference issues.
   *
   * @example
   * // WRONG: card1 === card2 (fails - different object instances)
   * // CORRECT: card1.equals(card2)
   */
  equals(other: GameElement | null | undefined): boolean {
    if (!other) return false;
    return this._t.id === other._t.id;
  }
}

const siblingHints = new WeakMap<GameElement, number>();

function siblingIndexOf(siblings: readonly GameElement[], child: GameElement): number {
  let index = siblingHints.get(child);
  if (index === undefined || siblings[index] !== child) {
    siblings.forEach((sibling, i) => siblingHints.set(sibling, i));
    index = siblingHints.get(child);
  }
  return index !== undefined && siblings[index] === child ? index : -1;
}

export function withheldFromSeat(element: GameElement): boolean {
  return element._ctx?._seatView === true && element.branch().startsWith(PILE_BRANCH);
}

// Assignment would turn a `__proto__` key into a prototype change and lose the entry (#761).
function setOwnKey(target: Record<string, unknown>, key: string, value: unknown): void {
  if (key === '__proto__') {
    Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
  } else {
    target[key] = value;
  }
}

export function encodeValue(
  value: unknown,
  ctx: ElementContext | undefined,
  subject: string,
  path: string,
): unknown {
  return encodeAt(value, ctx, subject, path, new Set(), 0);
}

function encodeElementRef(value: GameElement, ctx: ElementContext | undefined): object {
  if (isPlayerElement(value)) {
    const player: Player = value;
    return { __playerRef: player.seat, seat: player.seat, color: player.color, name: player.name };
  }
  // In a world, branches shift with non-resident partitions and would resolve to another element; ids do not move.
  if (withheldFromSeat(value)) {
    return { __elementRef: WITHHELD_PILE_BRANCH };
  }
  if (ctx?._worldMode) {
    return { __elementId: value.id };
  }
  return { __elementRef: value.branch() };
}

function encodeAt(
  value: unknown,
  ctx: ElementContext | undefined,
  subject: string,
  path: string,
  ancestors: Set<object>,
  depth: number,
): unknown {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }

  // isElement, not instanceof: an action argument can come from a game bundled with its own engine copy.
  if (isElement(value)) {
    return encodeElementRef(value, ctx);
  }

  if (ancestors.has(value)) {
    throw new Error(
      `Cannot serialize ${subject}: circular reference detected at property '${path}'. ` +
        `Saved state must be a tree of serializable values, not an object graph with back-references. ` +
        `Store an element reference (a GameElement, which serializes to a stable ref) or a plain serializable shape instead.`
    );
  }
  if (depth > GameElement.MAX_SERIALIZE_DEPTH) {
    throw new Error(
      `Cannot serialize ${subject}: nesting exceeded ${GameElement.MAX_SERIALIZE_DEPTH} levels at property '${path}'. ` +
        `Use element children or a flatter serializable shape instead of deeply nested objects.`
    );
  }

  const encode = (child: unknown, childPath: string) =>
    encodeAt(child, ctx, subject, childPath, ancestors, depth + 1);
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((v, i) => encode(v, `${path}[${i}]`));
    }

    // Object.entries is empty for a Map or Set, so a plain-object pass would lose every entry.
    if (value instanceof Map) {
      return {
        __map: [...value.entries()].map(([k, v], i) => [encode(k, `${path}.<key:${i}>`), encode(v, `${path}.<val:${i}>`)]),
      };
    }
    if (value instanceof Set) {
      return { __set: [...value].map((v, i) => encode(v, `${path}.<item:${i}>`)) };
    }

    if (isEncodableTypedArray(value)) {
      return encodeTypedArray(value as ArrayBufferView, path);
    }

    if (value instanceof ArrayBuffer || value instanceof DataView) {
      const kind = value instanceof ArrayBuffer ? 'ArrayBuffer' : 'DataView';
      throw new Error(
        `Cannot serialize ${subject}: ${kind} at property '${path}' has no serializable form. ` +
          `Store a typed array over the buffer instead (e.g. new Uint8Array(buffer)), which round-trips with its type intact.`
      );
    }

    const proto: unknown = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      const kind = (proto as { constructor?: { name?: string } }).constructor?.name || 'class instance';
      throw new Error(
        `Cannot serialize ${subject}: ${kind} at property '${path}' would be restored as a plain object, losing its type and methods. ` +
          `Store a plain object, array, Map or Set instead (for a Date, store its getTime() number).`
      );
    }

    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (CODEC_MARKER_KEYS.includes(k) && !keptWorldRefs.has(value)) {
        throw new Error(
          `Cannot serialize ${subject}: property '${path}' has the key '${k}', which the state codec reserves as a type marker. ` +
            `Rename the key, or keep player-supplied keys in a Map.`
        );
      }
      setOwnKey(result, k, encode(v, `${path}.${k}`));
    }
    return result;
  } finally {
    ancestors.delete(value);
  }
}

const keptWorldRefs = new WeakSet<object>();

const TAG_DECODERS: Record<string, (value: object, game: Game) => unknown> = {
  __elementRef: (value, game) => game.atBranch((value as { __elementRef: string }).__elementRef),
  __elementId: (value, game) => {
    const resolved = game.getElementById((value as { __elementId: number }).__elementId);
    if (!resolved && game._ctx._worldMode) {
      keptWorldRefs.add(value);
      return value;
    }
    return resolved;
  },
  __playerRef: (value, game) => game.getPlayer((value as { __playerRef: number }).__playerRef),
  __map: (value, game) =>
    new Map((value as { __map: [unknown, unknown][] }).__map.map(([k, v]) => [decodeValue(k, game), decodeValue(v, game)])),
  __set: (value, game) => new Set((value as { __set: unknown[] }).__set.map((item) => decodeValue(item, game))),
  [TYPED_ARRAY_MARKER]: (value) => decodeTypedArray(value as SerializedTypedArray),
};

export const CODEC_MARKER_KEYS: readonly string[] = Object.keys(TAG_DECODERS);

export function decodeValue(value: unknown, game: Game): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  // A PersistentMap is a view onto settings; rebuilt as a plain object it would lose its methods (#139).
  if (isElement(value) || value instanceof PersistentMap || ArrayBuffer.isView(value)) {
    return value;
  }
  const marker = CODEC_MARKER_KEYS.find((key) => key in value);
  if (marker) {
    return TAG_DECODERS[marker](value, game);
  }
  if (Array.isArray(value)) {
    return value.map((item) => decodeValue(item, game));
  }
  const result: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    setOwnKey(result, k, decodeValue(v, game));
  }
  return result;
}

// Structural: instanceof fails across bundled copies, and a numeric seat is also on per-seat boards.
export function isPlayerElement<P extends Player = Player>(el: GameElement): el is P {
  const playerType: Player['$type'] = 'player';
  return (el as Partial<Pick<Player, '$type'>>).$type === playerType;
}

export function readDynamicAttribute(element: GameElement, key: string): unknown {
  const bag: object = element;
  return (bag as Record<string, unknown>)[key];
}

interface SealableContainer {
  sealed: boolean;
}

function isSealableContainer(value: unknown): value is SealableContainer {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Partial<SealableContainer>).sealed === 'boolean'
  );
}

interface ZoneVisibilityRestorer {
  _restoreZoneVisibility(state: NonNullable<ElementJSON['zoneVisibility']>): void;
}

export function isZoneVisibilityRestorer(value: unknown): value is ZoneVisibilityRestorer {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Partial<ZoneVisibilityRestorer>)._restoreZoneVisibility === 'function'
  );
}

// Duck-typed: a bundler can make a second copy of the class; id and _t are reserved, so nothing impersonates one.
export function isElement(value: unknown): value is GameElement {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { id?: unknown; _t?: unknown };
  return typeof candidate.id === 'number' && typeof candidate._t === 'object' && candidate._t !== null;
}

export interface ZoneVisibilityOwner {
  getZoneVisibility(): VisibilityState | undefined;
}

export function viewOwner(element: GameElement, above: number | undefined): number | undefined {
  return element.player?.seat ?? above;
}

export function ownVisibilityAllows(element: GameElement, seat: number, owner: number | undefined): boolean {
  return canPlayerSee(element.getEffectiveVisibility(), seat, owner);
}

export function hidesContents(element: GameElement, seat: number, owner: number | undefined): boolean {
  const zone = hasZoneVisibility(element) ? element.getZoneVisibility() : undefined;
  return zone !== undefined && !canPlayerSee(zone, seat, owner);
}

export function ownGrantAllows(element: GameElement, seat: number, owner: number | undefined): boolean {
  const own = element._visibility;
  if (!own) return false;
  return own.explicit ? canPlayerSee(own, seat, owner) : own.addPlayers?.includes(seat) === true;
}

export function deepestRevealed(element: GameElement, seat: number): GameElement | undefined {
  const chain: GameElement[] = [];
  for (let at: GameElement | undefined = element; at; at = at._t.parent) chain.unshift(at);
  let revealed: GameElement | undefined;
  let state: RevealWalk = 'open';
  let carriedOwner: number | undefined;
  for (const at of chain) {
    const owner = viewOwner(at, carriedOwner);
    const allowed = state === 'below-hidden' ? ownGrantAllows(at, seat, owner) : ownVisibilityAllows(at, seat, owner);
    if (allowed) {
      revealed = at;
      carriedOwner = owner;
      state = walkBelow(at, seat, state, owner);
    } else if (state === 'open') {
      break;
    } else {
      state = 'below-hidden';
      carriedOwner = undefined;
    }
  }
  return revealed;
}

type RevealWalk = 'open' | 'in-concealed-zone' | 'below-hidden';

function walkBelow(at: GameElement, seat: number, state: RevealWalk, owner: number | undefined): RevealWalk {
  if (state === 'below-hidden' && !(hasZoneVisibility(at) && at.getZoneVisibility())) return state;
  return hidesContents(at, seat, owner) ? 'in-concealed-zone' : 'open';
}

export function hasZoneVisibility(value: unknown): value is ZoneVisibilityOwner {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Partial<ZoneVisibilityOwner>).getZoneVisibility === 'function'
  );
}
