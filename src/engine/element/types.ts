import type { GameElement } from './game-element.js';
import type { Game } from './game.js';
import type { Player } from '../player/player.js';
import type { VisibilityState } from './visibility.js';
import type { ElementIds, WorldElementIds } from './element-ids.js';
import type { MetricSink } from '../metrics.js';

/**
 * Reference to an image for rendering game elements.
 * Can be a simple path string or an object for sprite sheets.
 * Sprite sheets use CSS background-position and work with any image format (SVG, PNG, JPG, etc.)
 */
export type ImageRef =
  | string
  | {
      /** Path to sprite sheet file */
      sprite: string;
      /** X position in sprite sheet (pixels) */
      x: number;
      /** Y position in sprite sheet (pixels) */
      y: number;
      /** Width of the sprite (pixels) */
      width: number;
      /** Height of the sprite (pixels) */
      height: number;
      /** Width of the whole sprite sheet image (pixels) */
      sheetWidth: number;
      /** Height of the whole sprite sheet image (pixels) */
      sheetHeight: number;
    };

/**
 * Constructor type for GameElement subclasses
 */
export type ElementClass<T extends GameElement = GameElement> = {
  new (ctx: Partial<ElementContext>): T;
  isGameElement: boolean;
};

/**
 * Shared context for all elements in a game tree
 */
export type ElementContext = {
  /** Root game element */
  game: Game;
  /**
   * The creation counter: how many elements this game has ever created. Never
   * an id itself: {@link ElementContext.ids} turns it into one.
   */
  sequence: number;
  /** Turns a creation-counter value into the element's id. */
  ids: ElementIds;
  /**
   * Internal: every element in the game's tree, by id, so `atId` can look an
   * element up instead of walking the tree. Derived, never serialized: the tree
   * is the source of truth. Not public API.
   */
  _elementsById: Map<number, GameElement>;
  /**
   * Internal: the state version, advanced by every change to the game. A pick's
   * choices are reused only while it stands still. Derived, never serialized.
   * Not public API.
   */
  _stateVersion: number;
  /**
   * Internal: how many calls into game code that may change the game are
   * running. No answer is reused while one is. Not public API.
   */
  _changingDepth: number;
  /** Internal: the seat whose action's own code is running, if any. Not public API. */
  _actingSeat?: number;
  /**
   * Internal: how many reads of the flow's state there have been, to tell
   * whether a pick's callbacks made one. Not public API.
   */
  _flowStateReads: number;
  /**
   * Internal: where author metrics go. Without it recording does nothing. Never
   * serialized, and never on a copy of the game. Not public API.
   */
  _metricSink?: MetricSink;
  /** Registry of element classes by name for deserialization and commands */
  classRegistry: Map<string, ElementClass>;
  /** Random number generator (seeded for replay) */
  random: () => number;
  /**
   * Internal: true once the game's constructor is done and its flow has
   * started or been restored. From then on `create()` refuses a class that is
   * not in `classRegistry`. Not part of the public API.
   */
  _setupComplete?: boolean;
  /**
   * Internal: true while `startFlow()`'s first traversal is recording
   * element-class queries made through the `GameElement` finder methods
   * (all/first/firstN/last/lastN). Not part of the public API.
   */
  _pit02RecordingActive?: boolean;
  /**
   * Internal: element classes queried through the `GameElement` finder methods
   * while `_pit02RecordingActive` is true, to catch classes queried but never
   * registered. Not part of the public API.
   */
  _pit02RecordedClasses?: Set<ElementClass>;
  /**
   * Internal: names of built-in framework element classes seeded into
   * `classRegistry` at construction (e.g. Die, Card, Hand). These are defaults
   * so polymorphic base-class queries resolve; a game that actually
   * registers/instantiates its OWN class of the same name overrides the default
   * (the seed name is removed from this set on override). Not public API.
   */
  _builtinSeededNames?: Set<string>;
  /**
   * Internal: true when the game was constructed with `GameOptions.worldMode`.
   * An element reference held in an attribute then serializes as
   * `{ __elementId }` rather than the positional `{ __elementRef: branch }`,
   * because partitions that are not resident are absent from the tree. Set once,
   * at construction. Not public API: read it through `Game#worldMode`.
   */
  _worldMode?: boolean;
  /**
   * Internal: true while `Game` serializes for a seat (a view, or a seat's
   * message log), so a reference into the pile is written without its
   * position. Not public API.
   */
  _seatView?: boolean;
  /**
   * Internal: on the bot's search copy of a game, the seat whose view it holds.
   * A pick the search makes is speculative, so a refused one is no player's
   * refused pick and logs nothing. Not public API.
   */
  _searchCopySeat?: number;
  /**
   * Internal: the elements the platform has declared partition roots
   * (`Game#definePartition` for a root built in memory, `Game#adoptSubtree`
   * for one grafted from storage), by id. Absent in snapshot mode. Not public API.
   */
  _partitionRoots?: Map<number, GameElement>;
  /**
   * Set once a host has handed over a durable id allocation stamp. It turns on
   * the refusal in `adoptSubtree`: a world whose allocation is durable must
   * never quietly raise its counter to meet adopted bytes, because that is how a
   * stale stamp goes unnoticed until a collision.
   */
  _worldIdAllocationDeclared?: boolean;
  /**
   * Internal: a world's ids, which can be read back to counter values. The same
   * object as `ids`, set only in world mode, for the comparisons against the
   * allocation stamp and the construction floor that adoption makes. Not public API.
   */
  _worldIds?: WorldElementIds;
  /**
   * Internal: partition roots whose subtree has been physically re-parented
   * since the last `Game#takeTouchedPartitions()`, plus marks preserved for
   * partitions that were content-dirty at eviction time. This is part of the
   * platform's dirty set the platform cannot compute for itself, because it
   * never sees a move. Not public API — read it through
   * `Game#takeTouchedPartitions`.
   */
  _touchedPartitions?: Set<number>;
  /**
   * Internal: each resident partition root's serialized form, captured at
   * `definePartition`/`adoptSubtree` and re-captured by
   * `Game#takeTouchedPartitions()`, which compares the live serialization
   * against this to report ATTRIBUTE changes -- writes that never re-parent
   * anything and so never pass through `moveToInternal`. It is also the
   * pre-command copy `Game#partitionBaseline` hands the platform to roll a
   * refused command back to, so nothing has to serialize the resident set a
   * second time to get one. Not public API.
   */
  _partitionBaselines?: Map<number, string>;
  /**
   * Internal: the open reach window: partition roots whose elements have been
   * handed out since the last `Game#takeTouchedPartitions()`, beside the root
   * table to attribute them against. A partition no door handed out cannot have
   * changed, so the dirty-set comparison skips it. Doors are
   * `Game#reachPartition`, every query and tree accessor an element hands out,
   * and the element references a compared partition holds.
   *
   * Its presence is the switch. Absent in snapshot mode, and absent for the
   * duration of `Game#readingOnly`. Not public API.
   */
  _reachedPartitions?: {
    readonly roots: ReadonlyMap<number, GameElement>;
    readonly partitions: Set<number>;
  };
  /**
   * Internal: for each resident partition root, the OTHER partitions its live
   * element-reference attributes point into, harvested from the same
   * serialization the comparison already does.
   *
   * An element reference is the one way to reach another partition without
   * asking the engine for it -- `roomA.exit.visits += 1` goes through no door
   * at all -- so a partition that is a candidate makes everything it points at
   * a candidate too, transitively. A world that names its neighbours by
   * PARTITION NAME (which is what a declaration is for) has none of these and
   * pays for its room; a world whose partitions hold live references into each
   * other pays for the component it reached, which is what it built.
   * Not public API.
   */
  _partitionReferences?: Map<number, ReadonlySet<number>>;
};

/**
 * Internal tree structure for elements
 */
export type ElementTree<T extends GameElement = GameElement> = {
  /** Child elements */
  children: T[];
  /** Parent element */
  parent?: GameElement;
  /** Unique immutable ID assigned at creation */
  id: number;
  /** Child ordering: 'normal' = append, 'stacking' = prepend (like card piles) */
  order: 'normal' | 'stacking';
  /**
   * The token this element's placeholders are made from since a shuffle, or a card entering or
   * leaving its hidden pile, reissued it; absent, its id is the token.
   */
  placeholderToken?: number;
  /**
   * Dev mode: the stamp of the last outermost query that visited this element, so a walk spots a
   * second visit. A fresh object per query, so no counter outlives an op.
   */
  visit?: object;
  /** Dev mode: the container that query first reached this element under (undefined: its roots), for a duplicate's report. */
  visitedUnder?: GameElement;
};

/**
 * JSON representation of an element for serialization
 */
export type ElementJSON = {
  className: string;
  id: number;
  name?: string;
  attributes: Record<string, unknown>;
  visibility?: VisibilityState;
  /**
   * Zone visibility mode for this element's contents (not the element itself),
   * set via `contentsHidden()`, `contentsVisibleToOwner()`,
   * `contentsCountOnly()`, `addZoneVisibleTo()` or `hideContentsFrom()`.
   * Only `Space` and its subclasses emit this field.
   */
  zoneVisibility?: VisibilityState;
  children?: ElementJSON[];
  /**
   * `ElementTree.order`. Absent in bytes from engines that did not save it: an element restored from them keeps
   * its constructor's default, and the game root, which a restore reuses, keeps the mode it holds.
   */
  order?: ElementTree['order'];
  /** For 'count-only' visibility mode, just show the count */
  childCount?: number;
  /** `ElementTree.placeholderToken`, in a full serialization only: no seat's view carries it. */
  placeholderToken?: number;
  /**
   * This node was filtered by `static visibleAttributes` for a seat that does
   * not own it, so every attribute absent from `attributes` was withheld
   * rather than unset. A restore turns each of those into an attribute that
   * throws on read instead of quietly holding its class-field default.
   *
   * A seat's view carries a flag, never a list: the withheld names would
   * themselves disclose which optional attributes the owner has set, and they
   * are recoverable from the class's own static whitelist at restore time.
   * A redacted copy's own `toJSON()` carries the list, because the copy may
   * since have learned an attribute as unset, which the flag cannot say.
   */
  redacted?: true | readonly string[];
};

/**
 * Query finder types - can be:
 * - string: match by name
 * - function: predicate filter
 * - object: match by properties
 */
export type ElementFinder<T extends GameElement = GameElement> =
  | string
  | ((element: T) => boolean)
  | Partial<Record<string, unknown>>;

/**
 * Sorter for element collections
 */
export type Sorter<T> = keyof T | ((element: T) => number | string);

/**
 * Extract settable attributes from an element class (excluding methods and internal props)
 */
export type ElementAttributes<T extends GameElement> = Partial<
  Pick<
    T,
    {
      [K in keyof T]: K extends keyof GameElement
        ? never
        : T[K] extends (...args: unknown[]) => unknown
          ? never
          : K;
    }[keyof T]
  > & {
    name?: string;
    player?: Player;
    row?: number;
    column?: number;
    $image?: ImageRef;
    $images?: Record<string, ImageRef>;
  }
>;
