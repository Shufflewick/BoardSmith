import { Space } from './space.js';
import { mintElementIdKey, opaqueElementIds, worldElementIds } from './element-ids.js';
import {
  GameElement,
  decodeValue,
  encodeValue,
  forEachInSubtree,
  hasZoneVisibility,
  isElement,
  isPlayerElement,
  isPlayerIdentityAttribute,
  lookUpId,
  ownGrantAllows,
  ownVisibilityAllows,
  viewOwner,
  PILE_BRANCH,
  WITHHELD_PILE_BRANCH,
  readDynamicAttribute,
  registerElementClass,
  registerCreatedElementClass,
} from './game-element.js';
import { HIDDEN_PLACEHOLDER_ATTRIBUTE } from './hidden-placeholder.js';
import { concealRefsForSeat, nameableFor } from './concealed-refs.js';
import { placeholderIdOf } from './seat-placeholders.js';
import { childrenChanged } from './cell-index.js';
import { oncePerState, stateChanged } from './state-version.js';
import { Piece } from './piece.js';
import { Card } from './card.js';
import { Hand } from './hand.js';
import { Deck } from './deck.js';
import { Die } from './die.js';
import { DicePool } from './dice-pool.js';
import { Grid, GridCell } from './grid.js';
import { HexGrid, HexCell } from './hex-grid.js';
import { hexCoordinateNames } from './hex-coordinates.js';
import type { ElementAttributes, ElementContext, ElementClass, ElementJSON } from './types.js';

// Built-ins count as registered so a query by a base class (all(Die)) never trips the unregistered-class guard.
const BUILTIN_ELEMENT_CLASSES: ReadonlyArray<ElementClass> = [
  GameElement, Space, Piece, Card, Hand, Deck, Die, DicePool,
  Grid, GridCell, HexGrid, HexCell,
];
import { Player } from '../player/player.js';
import {
  canPlayerSee,
  redactVisibilityForSeat,
  redactedVisibilityFor,
  type VisibilityMode,
  type VisibilityState,
} from './visibility.js';
import type { ActionDefinition, ActionResult, ActionTrace, ActionDebugInfo, PickTrace, PickDebugInfo, AnnotatedChoice } from '../action/types.js';
import { ActionExecutor, offering, readingCondition, runningExecute, type AcceptedArgs, type PerformOptions } from '../action/action.js';
import { hasActionTemp, settingsForSeat } from '../action/helpers.js';
import type { FlowDefinition, FlowState, FlowDebugInfo } from '../flow/types.js';
import type { TutorialDefinition, TutorialProgress } from '../tutorial/types.js';
import type { MetricSink } from '../metrics.js';
import { getActionLevelDisabledReasons } from '../tutorial/gate.js';
import { availableActionsForSeat } from '../flow/index.js';
import { walkFlowNodes } from '../flow/walk-flow-nodes.js';
import { refuseUnknownFlowKeys } from '../flow/flow-definition-keys.js';
import { describeFlowPosition } from '../flow/describe-flow-position.js';
import { buildActionMetadata, buildPickMetadata, evaluatePrompt } from './action-metadata.js';
import type { ActionMetadata, PickMetadata } from '../../types/protocol.js';
import { devWarn, isDevMode } from '../../utils/dev.js';
import { SeededRandom, mintSeed, type RandomState } from '../../utils/random.js';
import { PlayerFacingError, StaleAllocationStampError, orNoMoveWhenWithheld } from '../errors.js';

/**
 * A ready-to-submit argument template for one action.
 * - Optional selections → `null`  (valid to omit)
 * - Required selections → `{ __required: true }`  (must be filled before submit)
 *
 * Design decision D-01: the sentinel object for required picks makes the
 * template self-describing — any tool inspecting it can identify unfilled
 * required slots without re-reading the PickMetadata array.
 */
export type ArgTemplate = Record<string, null | { __required: true }>;

/**
 * Schema view for a single legal action: static metadata + a D-01 arg template.
 * Plain JSON-serializable — safe to send over WebSocket / postMessage.
 */
export interface ActionSchemaView {
  name: string;
  prompt?: string;
  help?: string;
  /** Ordered list of static selection metadata (choices fetched on-demand) */
  selections: PickMetadata[];
  /**
   * Ready-to-submit argument template — one key per selection.
   * Placeholder values: null = optional, { __required: true } = required.
   */
  argTemplate: ArgTemplate;
}

/**
 * The full action space for one seat: every legal action with its schema.
 * Plain JSON-serializable.
 */
export interface ActionSpaceView {
  /** Only the actions this seat can legally execute right now */
  actions: ActionSchemaView[];
}

import { FlowEngine } from '../flow/engine.js';
import { canSeatAct, followUpForSeat } from '../flow/seat-activity.js';
import { checkForVolatileState } from './volatile-state.js';
import { PersistentMap } from './persistent-map.js';
import { PERSIST_KEY, PERSIST_PRIVATE_KEY } from '../../persistence/persistence.js';
import { ENGINE_OWNED_GAME_FIELDS, describeEngineFieldShadow } from './engine-owned-fields.js';
import { DEFAULT_COLOR_PALETTE, DEFAULT_COLOR_LABELS, seatDisplayName } from './seat-defaults.js';

export const PARTITION_ROOT_RULE =
  'a partition root must be a direct child of the game. A world stores and wakes every ' +
  'partition there, so a root anywhere else would be stored twice, inside its parent\'s ' +
  'partition as well as on its own, or come back directly under the game at the next wake.';

function collectJsonIds(json: ElementJSON, ids: number[], tokens: number[]): void {
  ids.push(json.id);
  if (json.placeholderToken !== undefined) tokens.push(json.placeholderToken);
  if (json.children) {
    for (const child of json.children) collectJsonIds(child, ids, tokens);
  }
}

function savedStateIds(pile: GameElement, json: ElementJSON & { pile?: ElementJSON[] }): number[] {
  const ids = [pile._t.id];
  for (const root of [json, ...(json.pile ?? [])]) collectJsonIds(root, ids, []);
  return ids;
}

function refuseRepeatedId(ids: readonly number[], what: () => string, fix: string): void {
  const seen = new Set<number>();
  for (const id of ids) {
    if (seen.has(id)) {
      throw new Error(
        `${what()} holds more than one element with id ${id}, so a lookup by that id would answer either one.\n` +
          `  Fix: the state is damaged; ${fix}.`
      );
    }
    seen.add(id);
  }
}

function nearestPartition(
  from: GameElement,
  roots: ReadonlyMap<number, GameElement>,
): number | undefined {
  for (let el: GameElement | undefined = from; el; el = el._t.parent) {
    if (roots.has(el._t.id)) return el._t.id;
  }
  return undefined;
}

/**
 * Options for creating a new game
 */
export type GameOptions = {
  /** Number of players */
  playerCount: number;
  /** Player names (optional) */
  playerNames?: string[];
  /** Random seed for deterministic gameplay */
  seed?: string;
  /**
   * The secret that turns this game's creation counter into element ids
   * (#447): 16 lowercase hex digits. Leave it out and the engine mints one from
   * the platform's cryptographic random source. Either way it is recorded with
   * the constructor options, so every snapshot carries it and every restore
   * uses it. Pass it only to rebuild a game whose key you hold (a restore from
   * a snapshot, a test that wants the same ids twice).
   *
   * A HOST MUST NEVER ACCEPT IT FROM A PLAYER, or from any client, and must
   * never send it to one: whoever holds the key can decode every id a seat
   * sees back into the creation count, which is the leak the key closes. The
   * session layer refuses it in a player's option selection
   * (`selectGameOptions`) and the stateless executor refuses it on a `start`
   * op; a host that builds its own options must keep it out of anything a
   * client can write.
   *
   * A WORLD'S KEY IS REQUIRED AND IS ITS HOST'S (#482): 24 lowercase hex
   * digits, minted once when the world is created (`mintWorldElementIdKey`
   * from `boardsmith/world`), stored with the world and passed on every wake.
   * The engine never mints one for a world, because a world's ids outlive the
   * process that built it and a key minted per construction would orphan every
   * stored id. `createWorld` passes it from `WorldRunnerOptions.elementIdKey`.
   * A world's key is not recorded with the constructor options: a world keeps
   * no snapshot, so nothing needs it from there.
   */
  elementIdKey?: string;
  /** Available color palette for players (hex strings) */
  colors?: string[];
  /**
   * Human-readable name per hex (e.g. `{ '#e74c3c': 'Red' }`), used to set
   * `player.colorLabel` so player-facing text can say "Red" instead of a hex.
   * Defaults to {@link DEFAULT_COLOR_LABELS} for any hex not covered here.
   */
  colorLabels?: Record<string, string>;
  /**
   * Tutorial definition (static config, never serialized).
   *
   * Threaded un-serialized from `GameDefinition.tutorial` by the `start` op
   * (`executeOp`). Mirrors how `bot` / `_actions` / flow definitions
   * live on the instance. Stored in `Game.tutorialDefinition` (listed in
   * `unserializableAttributes`).
   */
  tutorial?: TutorialDefinition;
  /**
   * Whether this session may consume randomness at all (host policy, never
   * serialized). Default: `'allowed'`.
   *
   * Threaded here from `GameRunnerOptions.randomness` /
   * `hostOptions.randomness` by `GameRunner`, and NOT declarable by a game:
   * it is a property of the session the host opened, so `GameRunner` writes it
   * onto the options it passes down on every construction path.
   *
   * It arrives through the CONSTRUCTOR rather than a method called afterwards
   * because a subclass constructor body runs after `Game`'s and real games draw
   * there — picking a dealer, deriving a map seed. Forbidding after
   * `new GameClass(...)` returned would let exactly those draws through.
   */
  randomness?: RandomnessPolicy;
  /**
   * Whether this game runs in WORLD MODE: the residency model where only named
   * partitions are resident and the engine reports which a move dirtied.
   * Default: `false` -- every published board game is a snapshot game.
   *
   * It arrives through the CONSTRUCTOR for the same reason `randomness` does,
   * and with a worse failure if it does not. A subclass constructor body runs
   * after `Game`'s and real games BUILD THERE -- a board, a deck, a map. In
   * snapshot mode an element reference serializes as a positional branch path,
   * which resolves to the WRONG element once a partition is not resident, so a
   * world switched on after `new GameClass(...)` returned has already built the
   * half of itself most likely to hold references.
   *
   * The two things it changes:
   *
   *   Element references serialize as `{ __elementId }` rather than a branch
   *   path, which is what makes a partition adoptable at all.
   *
   *   The colour palette CYCLES rather than capping the seat count. A table's
   *   palette is a legend a person reads; a world of hundreds renders no
   *   legend, and refusing to construct one would be the engine declining to
   *   run the mode it offers.
   *
   * There is deliberately no way back out, and no way in afterwards. A tree
   * that emitted id refs and then started emitting branch refs would carry both
   * formats, and the branch half would resolve against whatever happened to be
   * resident.
   */
  worldMode?: boolean;
  /**
   * Internal (#556): where this game's author metrics go. Only the balance
   * simulator sets it, for the one game it plays, and never declarable by a
   * game or a player.
   *
   * It arrives through the CONSTRUCTOR for the same reason `randomness` does:
   * games deal in their constructor, and a record made there must reach the
   * simulator. It is kept out of the constructor options, like `randomness`,
   * so no snapshot, restore, MCTS clone or scratch copy inherits it.
   */
  metricSink?: MetricSink;
};

/**
 * Every field of {@link GameOptions}: the options the engine or the host
 * mints for a game, as opposed to the options a game declares for its players
 * to choose. A player's selection may never name one of these (the session's
 * `selectGameOptions` refuses it), and a game may not declare an option with
 * one of these names. The type below holds the list complete: adding a field
 * to `GameOptions` without listing it here does not compile.
 */
export const ENGINE_OWNED_GAME_OPTION_KEYS = [
  'playerCount',
  'playerNames',
  'seed',
  'elementIdKey',
  'colors',
  'colorLabels',
  'tutorial',
  'randomness',
  'worldMode',
  'metricSink',
] as const satisfies readonly (keyof GameOptions)[];

type UnlistedGameOption = Exclude<keyof GameOptions, (typeof ENGINE_OWNED_GAME_OPTION_KEYS)[number]>;
type Complete<T extends true> = T;
type EngineOwnedGameOptionKeysAreComplete = Complete<[UnlistedGameOption] extends [never] ? true : UnlistedGameOption>;

/**
 * A game's class, as the session, the runner's callers and the bots take it:
 * something to construct a fresh `G` from {@link GameOptions}.
 */
export type GameClass<G extends Game = Game> = new (options: GameOptions) => G;

/**
 * Whether a session may consume randomness at all.
 *
 * `'forbidden'` is the order-entry / intent-capture policy: every draw throws
 * {@link RandomnessForbiddenError}. Defined here, beside `GameOptions`, so the
 * engine, `boardsmith/runtime` and `boardsmith/session` all name one type.
 */
export type RandomnessPolicy = 'allowed' | 'forbidden';

/**
 * How many message-log lines have been evicted, as `toJSON()` writes it; each
 * field is absent while zero. See `docs/state-size.md` § the message log.
 */
export interface LogEviction {
  /** Every evicted line (#25): what turns a checkpoint's watermark into a position. */
  messagesEvicted?: number;
  /** Evicted lines with no audience (#903). */
  messagesEvictedPublic?: number;
  /** Evicted private lines, by each seat they were addressed to (#903). */
  messagesEvictedTo?: Record<string, number>;
  /**
   * Each audience's first shown line, as an absolute position, where `keepLast`
   * cut it past the stored front (#1067); `0` is the spectator.
   */
  messagesShownFrom?: Record<string, number>;
}

/**
 * Where a restore must not take the animation numbering below: the live
 * game's counters, read with {@link animationFloorOf}.
 */
export interface AnimationFloor {
  /** The game-wide event counter. */
  seq: number;
  /** Each recipient's own counter, by seat (`0` is the spectator). */
  bySeat: Record<string, number>;
}

/**
 * The animation counters a serialized game (`toJSON()`) holds, as the floor a
 * restore of an earlier point in the same game must stay above.
 */
export function animationFloorOf(state: unknown): AnimationFloor {
  const json = state as { animationEventSeq?: number; animationSeqBySeat?: Record<string, number> };
  return { seq: json.animationEventSeq ?? 0, bySeat: { ...(json.animationSeqBySeat ?? {}) } };
}

/**
 * The root less the fields only the authoritative `toJSON()` carries, for
 * restores, which `toJSONForPlayer` removes from every seat's view (#671):
 *
 * - `messagesEvicted`, the log's eviction offset (#25), is engine bookkeeping
 *   with no meaning to a client, and an ever-growing number in every payload.
 *   `messagesEvictedPublic` and `messagesEvictedTo` count the same evictions by
 *   audience (#903); the second holds every seat's private count, so a seat
 *   gets only its own total, as `PlayerStateView.messageOffset`.
 *   `messagesShownFrom` holds where `keepLast` cut each audience (#1067).
 * - `animationEventSeq` counts EVERY seat's events, `animateTo` ones included,
 *   so a seat watching it rise would learn another seat played a private
 *   animation, and be pushed a changed view when nothing it may see changed
 *   (#487). `animationSeqBySeat` holds every seat's own counter (#489).
 * - `pile`, the removed elements (#655), is hidden from every seat, count
 *   included: a card a game cut from a hidden deck must stay unseen. A seat's
 *   serialization already leaves it out (`serializeForSeat`); it is listed
 *   here so no view type has it. A reference to an element in the pile reaches
 *   a seat without its position, as `WITHHELD_PILE_BRANCH`.
 *
 * This destructure is the one list of those fields: `SeatViewJSON` and
 * `RestoreOnlyRootField` are derived from it. The object is rebuilt rather
 * than `delete`d from, which would move it into dictionary mode; this runs once
 * per seat per broadcast and once per MCTS playout, and a deoptimized shape
 * here is measurable in bot search time.
 */
function withoutRestoreOnlyFields(root: ReturnType<Game['toJSON']>) {
  const { messagesEvicted: _evicted, messagesEvictedPublic: _public, messagesEvictedTo: _to, messagesShownFrom: _shownFrom, animationEventSeq: _seq, animationSeqBySeat: _seqBySeat, pile: _pile, ...seatView } = root;
  return seatView;
}

function savedPile(game: Game): { pile?: ElementJSON[] } {
  const piled = game.pile._t.children;
  if (game._ctx._worldMode || game._ctx._seatView || piled.length === 0) return {};
  return { pile: piled.map((child) => child.toJSON()) };
}

export function serializeForSeat<T>(ctx: ElementContext, write: () => T): T {
  const outer = ctx._seatView;
  ctx._seatView = true;
  try {
    return write();
  } finally {
    ctx._seatView = outer;
  }
}

/** A seat's view of the game: the root as `toJSONForPlayer` writes it, without the restore-only fields. */
export type SeatViewJSON = ReturnType<typeof withoutRestoreOnlyFields>;

/** The root fields `toJSON()` writes for restores and no seat's view carries. */
export type RestoreOnlyRootField = Exclude<keyof ReturnType<Game['toJSON']>, keyof SeatViewJSON>;

/**
 * Game phase
 */
export type GamePhase = 'setup' | 'started' | 'finished';

export const PLACES_REMEDY =
  'Give every seat exactly one place, best place first, with tied seats (a team, say) in the same place.';

export function placesProblem(places: readonly (readonly number[])[], seats: readonly number[]): string | null {
  const empty = places.findIndex(group => group.length === 0);
  if (empty >= 0) return `with an empty place (place ${empty + 1})`;
  const placed = places.flat();
  const twice = placed.find((seat, i) => placed.indexOf(seat) !== i);
  if (twice !== undefined) return `that place seat ${twice} more than once`;
  const missing = seats.filter(seat => !placed.includes(seat));
  if (missing.length > 0) return `that leave out ${seatList(missing)}`;
  const foreign = placed.filter(seat => !seats.includes(seat));
  if (foreign.length === 0) return null;
  return `that name ${seatList(foreign)}, which ${foreign.length === 1 ? 'is not a seat' : 'are not seats'} of this game`;
}

export function seatList(seats: readonly number[]): string {
  return seats.length === 1 ? `seat ${seats[0]}` : `seats ${seats.join(', ')}`;
}

/**
 * Animation event emitted during game execution.
 * These are UI hints, NOT state mutations. They flow through the session
 * layer to UI consumers who play them back asynchronously.
 */
export interface AnimationEvent {
  /**
   * Monotonically increasing id. In the game's own buffer and in `toJSON()` it
   * numbers every event in the game; in a seat's payload (`toJSONForPlayer`) it
   * is that seat's own number for the event, counting only the events that
   * seat may see, so a seat cannot count another seat's private events from
   * the gaps (#489).
   */
  id: number;
  /**
   * Each recipient's own number for this event, by seat (`0` is the
   * spectator). Kept in the game's buffer and in `toJSON()` only: a seat's
   * payload carries its own number as `id` instead.
   */
  seatIds?: Record<string, number>;
  /** Event type (e.g., 'combat', 'score', 'cardFlip') */
  type: string;
  /**
   * Event-specific data payload. Live in the game's buffer; `toJSON()` writes
   * an element in it as `{ __elementRef }` and a player as `{ __playerRef, seat,
   * color, name }`, and a seat's payload names an element it cannot see by the
   * outermost container concealing it (#752, #1043, `concealRefsForSeat`).
   */
  data: Record<string, unknown>;
  /**
   * Seats allowed to receive this event. Absent means everyone, exactly like
   * `MessageEntry.to` (#23).
   *
   * Enforced SERVER-SIDE, in `toJSONForPlayer` — a non-audience seat's payload
   * never carries the event at all. This is not a UI filter, and a client
   * cannot opt out of it.
   */
  to?: number[];
  /** Optional group ID for batching related events */
  group?: string;
}

/**
 * Function to transform game state for a specific player's view.
 * Runs AFTER zone-based visibility filtering.
 * Use for attribute-level filtering that zone visibility can't handle.
 *
 * @param state - The zone-filtered state
 * @param playerSeat - The player seat (null for spectators)
 * @param game - The game instance
 * @returns The transformed state
 */
export type PlayerViewFunction<G extends Game = Game> = (
  state: ElementJSON,
  playerSeat: number | null,
  game: G
) => ElementJSON;

/**
 * A seeded random function whose entire internal state is exposed so it can be
 * serialized and restored exactly. The state is a {@link RandomState} string
 * (the generator's 256-bit key and its position, #483); `getState`/`setState`
 * read and write it so a snapshot can round-trip the RNG position without
 * replaying the actions that advanced it.
 */
export interface GameRandom {
  (): number;
  /** Read the generator's current state. */
  getState(): RandomState;
  /** Restore the generator to a previously captured state. */
  setState(state: RandomState): void;
}

function createGameRandom(seed: string, drawn: () => void): GameRandom {
  const generator = new SeededRandom(seed);
  const random = (() => {
    drawn();
    return generator.next();
  }) as GameRandom;
  random.getState = () => generator.getState();
  random.setState = (state: RandomState) => {
    drawn();
    generator.setState(state);
  };
  return random;
}

/**
 * Thrown by every random draw once {@link Game.forbidRandomness} has been
 * applied to a game — the host declared this session an INTENT-CAPTURE session
 * (`hostOptions.randomness: 'forbidden'`), which must consume no randomness at
 * all.
 *
 * Why the whole session, rather than a per-action rule: a player alone in a
 * private session can undo, reorder their actions, and redo to re-roll any draw
 * that has not been fenced — and can abandon the session entirely and start a
 * new one, which mints a new seed. Both channels close only if the session
 * never draws. A session that draws zero times is provably immune to both,
 * because the generator's state advances on draws and nothing else.
 */
export class RandomnessForbiddenError extends PlayerFacingError {
  constructor() {
    super(
      'This session forbids randomness (order-entry mode): every random draw ' +
      "must happen in the round's resolution session. Replace this draw with " +
      'an order the resolver executes.',
    );
    this.name = 'RandomnessForbiddenError';
  }
}

const gameAttributeWhitelists = new WeakMap<object, ReadonlySet<string>>();

function gameAttributeWhitelist(element: GameElement, isRoot: boolean): ReadonlySet<string> {
  const ElementClass = element.constructor as typeof GameElement;
  const cached = gameAttributeWhitelists.get(ElementClass);
  if (cached) return cached;

  const names = ElementClass.visibleAttributes ?? [];
  const engineName = names.find(
    (name) => isPlayerIdentityAttribute(element, name) || (isRoot && isEngineRootField(name)),
  );
  if (engineName !== undefined) {
    throw new Error(
      `${ElementClass.name}.visibleAttributes names "${engineName}", which the engine owns.\n` +
      `  ${isRoot
        ? "The game root's engine fields (phase, settings, tutorialProgress, ...) have an audience the engine settles"
        : "A player's identity (name, $type, seat, status, color, colorLabel) is sent to every seat"}, ` +
      `whatever the list says, so listing it decides nothing. visibleAttributes names only your ` +
      `game's own fields.\n` +
      `  Fix: remove "${engineName}" from ${ElementClass.name}.visibleAttributes.`,
    );
  }
  const whitelist = new Set(names);
  gameAttributeWhitelists.set(ElementClass, whitelist);
  return whitelist;
}

const SAFE_LAYOUT_KEYS = new Set([
  '$type', '$layout',
  '$direction', '$gap', '$overlap', '$fan', '$fanAngle', '$align',
  '$rowLabels', '$columnLabels', '$rowCoord', '$colCoord',
  '$hexOrientation', '$coordSystem', '$qCoord', '$rCoord',
  '$hexSize',
]);

function cellCoordinateNames(element: GameElement): (string | undefined)[] {
  const parent = element._t.parent;
  // Only cells, which are spaces: a piece placed straight in a grid would give away where it is (#1199).
  if (!(element instanceof Space)) return [];
  if (parent instanceof Grid) return [parent.$rowCoord, parent.$colCoord];
  if (parent instanceof HexGrid) return hexCoordinateNames(parent);
  return [];
}

function cellCoordinates(attrs: Record<string, unknown>, element: GameElement): Record<string, unknown> {
  const coordinates: Record<string, unknown> = {};
  for (const key of cellCoordinateNames(element)) {
    if (key !== undefined && typeof attrs[key] === 'number') coordinates[key] = attrs[key];
  }
  return coordinates;
}

function redactHiddenElementAttrs(attrs: Record<string, unknown>, element: GameElement): Record<string, unknown> {
  const safe = cellCoordinates(attrs, element);

  for (const [key, value] of Object.entries(attrs)) {
    if (key === '$image') continue;
    if (key === '$images') {
      const images = value as Record<string, unknown>;
      if (images?.back !== undefined) {
        safe.$images = { back: images.back };
      }
      continue;
    }
    if (SAFE_LAYOUT_KEYS.has(key)) {
      safe[key] = value;
    }
  }

  return safe;
}

/** One entry in a game's message log. `to` is the AUDIENCE — see `Game.messages`. */
export interface MessageEntry {
  /** The template, with its `{{key}}` placeholders. */
  text: string;
  data?: Record<string, unknown>;
  /**
   * The text each recipient reads, worked out when the line was written from
   * what that seat could see then, so it never changes afterwards (#1165). One
   * entry per distinct text, with the seats that read it (`0` is the
   * spectator). A seat's saved log keeps only its own.
   */
  readings: { text: string; seats: number[] }[];
  /** Seats allowed to receive this line. Absent means everyone. */
  to?: number[];
  /**
   * The game's own classification of this line, carried through to the client
   * so the log can render it distinctly (#21).
   *
   * Deliberately an OPEN string rather than a fixed union: the games that need
   * this have their own taxonomies, recorded as rules rather than decoration
   * (`notice` / `alert` / `event` / `advancement` / `shout` / `mail` ...), and
   * an engine-side list could only ever be a guess at them. `GameHistory`
   * renders it as a `log-type-<value>` class, styles a few well-known names,
   * and leaves the rest for a game's own CSS.
   *
   * Absent means unclassified — the log renders it in its default style.
   */
  type?: string;
}

/** Optional per-line settings for `Game.message` / `Game.messageTo`. */
export interface MessageOptions {
  /** The game's classification for this line — see `MessageEntry.type`. */
  type?: string;
}

/** One formatted log line as the client receives it. */
export interface FormattedMessage {
  text: string;
  /** Present only when the game classified the line — see `MessageEntry.type`. */
  type?: string;
}

// Deliberately not unserializableAttributes: these fields are still loaded and ref-resolved on restore.
/**
 * WHERE A WORLD'S OWN ELEMENTS START (#218).
 *
 * A game's construction spends the id counter -- a player is an element -- so
 * the same world built for four seats and for forty hands out different ids for
 * the same furniture. Everything a world STORES is minted from counter values
 * at or above this floor, so a seat count can change without a single stored
 * id colliding with one the wider construction just minted. See
 * `Game#reserveConstructionIdSpace`.
 *
 * It is a COUNTER value, not an id: a world's ids are the keyed cipher of the
 * counter (#482), so an id is compared with it only after being read back with
 * the world's key.
 */
export const WORLD_PARTITION_ID_FLOOR = 1_000_000;

function requireWorldElementIdKey(options: GameOptions): string {
  if (options.elementIdKey === undefined) {
    throw new Error(
      "A world needs its host's element id key (GameOptions.elementIdKey), and this one was " +
        'built without one. Mint it once, when the world is created, with ' +
        "`mintWorldElementIdKey()` from 'boardsmith/world', store it with the world, and pass " +
        'the same key on every wake (`createWorld` takes it as `elementIdKey`). A world\'s ids ' +
        'are read back with it, so a key minted afresh on a wake would make every stored id ' +
        'unreadable (#482).',
    );
  }
  return options.elementIdKey;
}

// Symbol.for, not a WeakMap: the CLI drives bundled rules with its own engine copy, and both must read this.
const CONSTRUCTION_BASELINE = Symbol.for('boardsmith.game.constructionBaseline');

type BaselineHolder = { [CONSTRUCTION_BASELINE]?: ReadonlyMap<string, unknown> };

function recordFixedEngineFields(game: Game): ReadonlyMap<string, unknown> {
  const values = new Map<string, unknown>();
  for (const [name, kind] of Object.entries(ENGINE_OWNED_GAME_FIELDS)) {
    if (kind === 'fixed') values.set(name, readDynamicAttribute(game, name));
  }
  return values;
}

// A PersistentMap serializes as {} and lives in settings; writing the field clobbered the live map on restore (#139).
function persistentMapFields(game: Game): ReadonlySet<string> {
  const names = new Set<string>();
  for (const key of Object.keys(game)) {
    if (readDynamicAttribute(game, key) instanceof PersistentMap) {
      names.add(key);
    }
  }
  return names;
}

function unavailableReason(trace: ActionTrace, selections: PickDebugInfo[]): string {
  const blocking = selections.find(s => !s.passed);
  if (blocking) {
    return blocking.note
      ? `Selection '${blocking.name}' has no valid choices (${blocking.note})`
      : `Selection '${blocking.name}' has no valid choices`;
  }
  const dependent = trace.selections.find(s => s.dependentOn !== undefined);
  return dependent
    ? `No value of '${dependent.dependentOn}' leaves '${dependent.name}' anything to pick`
    : 'No valid selection path found';
}

function describePickForDebug(sel: PickTrace): PickDebugInfo {
  if (sel.notYetAskable) {
    return {
      name: sel.name,
      choices: sel.choiceCount,
      passed: true,
      note: sel.dependentOn
        ? `Not asked yet - narrowed by '${sel.dependentOn}' once that is answered`
        : 'Not asked yet - evaluated when the player reaches it',
    };
  }
  return {
    name: sel.name,
    choices: sel.choiceCount,
    passed: !!sel.optional || sel.choiceCount !== 0,
    note: pickDebugNote(sel),
  };
}

function pickDebugNote(sel: PickTrace): string {
  if (sel.choiceCount === -1) return 'Free input (text/number) - always available';
  if (sel.optional) {
    return sel.choiceCount > 0
      ? `Optional with ${sel.choiceCount} choices`
      : 'Optional - can be skipped';
  }
  if (sel.choiceCount > 0) {
    return `${sel.choiceCount} valid choice${sel.choiceCount === 1 ? '' : 's'}`;
  }
  if (sel.dependentOn) return `Depends on '${sel.dependentOn}' - no valid combinations found`;
  if (sel.filterApplied) return 'Filter eliminated all choices';
  return 'No elements/choices available';
}

/**
 * Who may see each engine-owned field that reaches a serialized game ROOT.
 *
 * The root is visible to every seat, so the element-visibility pass never
 * touches its own attributes. Anything the ENGINE puts on `Game` (or inherits
 * onto it from `GameElement`/`Space`) therefore ships to every seat and to the
 * spectator by default, with nothing in the redaction path standing between it
 * and the wire. Two leaks came from exactly that, a week apart:
 *
 *   SEC-04  `messages`         — every seat received every private `messageTo` line.
 *   SEC-05  `tutorialProgress` — every seat received every other seat's progress.
 *
 * Neither was an author mistake; both were engine fields added without anyone
 * stating an audience. This map is where that decision is now recorded, and
 * `payload-duplication.test.ts` fails until a new field appears in it — so
 * "what may see this?" has to be answered when the field is added, not after it
 * has been shipping to everyone for a release.
 *
 *   'public'          — ships to everyone; identical for every seat. Choosing
 *                       this asserts the value holds NO per-seat data.
 *   'seat-scoped'     — ships, but `toJSONForPlayer` narrows it to the receiving
 *                       seat. Requires a companion assertion proving the
 *                       narrowing (see the SEC-05 block for the worked example);
 *                       the generic guard cannot synthesise per-seat data for an
 *                       arbitrary field.
 *   'self-serialized' — `Game` emits it outside the generic attribute bag, so
 *                       its audience is settled at that boundary instead.
 *                       `toJSON` strips these rows from the attribute bag.
 */
export const GAME_ROOT_FIELD_AUDIENCE: Record<string, 'public' | 'seat-scoped' | 'self-serialized'> = {
  name: 'public',
  player: 'public',
  row: 'public',
  column: 'public',
  $image: 'public',
  $images: 'public',
  $direction: 'public',
  $gap: 'public',
  $overlap: 'public',
  $fan: 'public',
  $fanAngle: 'public',
  $align: 'public',
  sealed: 'public',
  $type: 'public',

  phase: 'self-serialized',
  settings: 'self-serialized',
  messages: 'self-serialized',
  tutorialProgress: 'seat-scoped',
};

const GAME_SELF_SERIALIZED_FIELDS = Object.keys(GAME_ROOT_FIELD_AUDIENCE).filter(
  (field) => GAME_ROOT_FIELD_AUDIENCE[field] === 'self-serialized',
);

/** What the engine has decided about one of its own root fields. */
export type GameRootFieldAudience = (typeof GAME_ROOT_FIELD_AUDIENCE)[string];

/**
 * Is `key` a root field the ENGINE owns?
 *
 * This is the question a game asks while walking its own outgoing root
 * attribute bag in `static playerView` (#32): every key is either the game's,
 * which it must classify and redact itself, or the engine's, which it must pass
 * through untouched because the engine has already declared that field's
 * audience and narrows the seat-scoped ones inside `toJSONForPlayer`.
 *
 * Games used to hand-keep a mirror of this table, reconciled by hand on every
 * engine bump, because the constant was exported from its module but reached no
 * barrel. Deferring to the engine means a field the engine adds and classifies
 * is handled downstream automatically, rather than becoming a build break in
 * every project that redacts its root.
 *
 * Prefer this over reading {@link GAME_ROOT_FIELD_AUDIENCE} directly: it does
 * not commit a caller to the table's shape, so the engine stays free to
 * reclassify a field.
 */
export function isEngineRootField(key: string): boolean {
  return Object.hasOwn(GAME_ROOT_FIELD_AUDIENCE, key);
}

/**
 * The Player subclass a game declared, recovered from the game type itself.
 *
 * A game already names its player once, in `class MyGame extends Game<MyGame,
 * MyPlayer>`. Every context the engine hands back then derives the player from
 * that single declaration rather than asking the author to repeat it as a second
 * type argument on `ActionContext`, `FlowContext` and every flow builder. So
 * `ctx.player` is `MyPlayer` in a game's own callbacks with nothing extra
 * written, and stays the base `Player` for a game that never named a subclass.
 *
 * The `IsAny` guard is load-bearing, not defensive. `Game`'s own parameters
 * default to `any` (`Game<G extends Game = any, P extends Player = any>`), so a
 * bare `Game` infers `P = any` -- and `ctx.player: any` would be strictly worse
 * than what this replaces: every misspelled field would compile. The guard turns
 * that case back into `Player`, which is what the base game actually has.
 */
type IsAny<T> = 0 extends 1 & T ? true : false;

export type PlayerOf<G extends Game> = G extends Game<any, infer P>
  ? IsAny<P> extends true
    ? Player
    : P
  : Player;

/**
 * Base Game class. The root of the element tree and container for all game state.
 *
 * Extend this class to create your game. The Game class serves as:
 * - **Element tree root**: All game elements (boards, cards, pieces) are children of Game
 * - **Action registry**: Define and register player actions via `registerActions()`
 * - **Flow controller**: Define game flow via `setFlow()` and `startFlow()`
 * - **Player manager**: Access players via `game.all(Player)` or helper methods
 * - **Message log**: Record game events via `message()`
 *
 * @example
 * ```typescript
 * class MyGame extends Game<MyGame, MyPlayer> {
 *   static PlayerClass = MyPlayer;  // Optional: custom Player type
 *
 *   board!: Board;
 *   deck!: Deck;
 *
 *   constructor(options: GameOptions) {
 *     super(options);
 *
 *     // Register element classes for serialization
 *     this.registerElements([Board, Deck, Card, Piece]);
 *
 *     // Create the game board and components
 *     this.board = this.create(Board, 'board');
 *     this.deck = this.create(Deck, 'deck');
 *
 *     // Create cards in the deck
 *     for (const cardData of CARD_DATA) {
 *       this.deck.create(Card, cardData.name, cardData);
 *     }
 *
 *     // Deal to players (element methods mutate the tree directly)
 *     for (const player of this.players) {
 *       for (let i = 0; i < 5; i++) {
 *         this.deck.first(Card)?.putInto(player.hand);
 *       }
 *     }
 *
 *     // Register player actions
 *     this.registerActions(
 *       Action.create('playCard')
 *         .chooseElement('card', { filter: (c, ctx) => c.parent === ctx.player.hand })
 *         .execute(({ card }) => card.flip()),
 *     );
 *
 *     // Define game flow
 *     this.setFlow({
 *       root: loop({
 *         while: () => !this.isFinished(),
 *         do: eachPlayer({
 *           do: actionStep({ actions: ['playCard'] })
 *         })
 *       }),
 *     });
 *   }
 *
 *   // The end and the winners are declared here, on the game, and nowhere else.
 *   override isFinished(): boolean {
 *     return this.deck.count(Card) === 0;
 *   }
 *
 *   override getWinners(): MyPlayer[] {
 *     return this.isFinished() ? [this.getHighestScoringPlayer()] : [];
 *   }
 * }
 * ```
 *
 * @typeParam G - The concrete Game subclass type (for type-safe self-references)
 * @typeParam P - The Player subclass type used in this game
 */
export class Game<
  G extends Game = any,
  P extends Player = any
> extends Space<G, P> {
  /**
   * Optional function to transform state for each player's view.
   * Override in subclass for custom attribute-level filtering.
   */
  static playerView?: PlayerViewFunction = undefined;

  /**
   * Optional custom Player class to use when creating players.
   * Set this in subclasses that need custom Player types.
   * Using `any` to avoid TypeScript generic variance issues with subclass assignments.
   *
   * @example
   * ```typescript
   * class MyGame extends Game<MyGame, MyPlayer> {
   *   static PlayerClass = MyPlayer;
   * }
   * ```
   */
  static PlayerClass?: ElementClass<Player> = undefined;

  /** Container for removed elements */
  pile: GameElement = undefined!;

  /** Current game phase */
  phase: GamePhase = 'setup';

  /** Seeded random number generator */
  random: GameRandom = undefined!;

  /**
   * Message log.
   *
   * `to` is the message's AUDIENCE — the seats allowed to receive it. Absent
   * means everyone, which is what `message()` writes and what nearly every game
   * should be writing. Only `messageTo()` sets it. The audience is enforced
   * server-side, in `createSeatSnapshot` and `getFormattedMessages`,
   * so an unaddressed seat never receives the bytes; this array itself is the
   * unfiltered truth and must stay that way (undo restores from it, so a
   * filtered copy here would silently destroy other seats' history).
   *
   * NOT part of `toJSON()`. The log is a SNAPSHOT-level sibling
   * (`GameStateSnapshot.messageLog`), stored ONCE per snapshot, with each
   * retained checkpoint carrying only an `ActionCheckpoint.messageCount`
   * watermark into it. Inside the tree it was copied per retained checkpoint,
   * making persisted state `(checkpoints.max + 1) x (model + log)` — measured at
   * 95% of a narration-heavy game's bytes, and over a 2 MB host ceiling at four
   * seats. See `docs/state-size.md`.
   */
  messages: MessageEntry[] = [];

  /**
   * Game settings. Public: every seat and spectator receives them, except each
   * seat's `actionTempState` values, which go only to that seat. Never keep a
   * seat's secret here.
   */
  settings: Record<string, unknown> = {};

  private _actions: Map<string, ActionDefinition> = new Map();

  private _actionExecutor: ActionExecutor = undefined!;

  private _flowDefinition?: FlowDefinition<G> = undefined;

  private _flowEngine?: FlowEngine<G> = undefined;

  /**
   * The host's instant for the op being run, epoch ms (#1532), read by
   * {@link stepOpenFor}. Stamped by `GameRunner.setNow`, carried on the
   * snapshot, never in the tree.
   * @internal
   */
  _hostNow?: number = undefined;

  /**
   * The earliest host instant at which a {@link stepOpenFor} read since the
   * last `GameRunner.setNow` would answer differently (#1536), reported by
   * `GameRunner.reofferAt`.
   * @internal
   */
  _reofferAt?: number = undefined;

  private _debugRegistry: Map<string, () => unknown> = new Map();

  private _persistentMaps: Map<string, PersistentMap<string, unknown>> = new Map();

  private _animationEvents: AnimationEvent[] = [];

  private _animationEventSeq: number = 0;

  private _animationSeqBySeat: Map<number, number> = new Map();
  // A checkpoint stores the log's absolute length; a restore subtracts this to find its place after pruning (#25).
  private _messagesEvicted: number = 0;

  // Counted per audience: a seat sent the total would learn how many private lines other seats had (#903).
  private _messagesEvictedPublic: number = 0;
  private _messagesEvictedTo: Map<number, number> = new Map();
  private _messagesShownFrom: Map<number, number> = new Map();

  private _constructorOptions: Record<string, unknown> = {};

  /**
   * Per-seat tutorial progress (serialized).
   *
   * PLAIN PUBLIC FIELD — required for `toJSON()` to include it via
   * `Object.keys(this)`. A `#private` field or getter would silently fail to
   * round-trip (RESEARCH Pitfall 1). Initialized to an empty Map so it is
   * present as an own-enumerable key even before any tutorial is started.
   *
   * Keys are seat numbers (1-indexed integers). `Map<number, …>` is chosen
   * over `Record<number, …>` so `encodeValue` encodes it as
   * `{ __map: [[1, …]] }` and `decodeValue` restores numeric keys
   * intact — JSON object-key coercion would turn `1` into `"1"`.
   */
  tutorialProgress: Map<number, TutorialProgress> = new Map();

  /**
   * Tutorial definition (NOT serialized).
   *
   * Static config threaded from `GameDefinition.tutorial` via the `start` op
   * (`executeOp`) → `GameOptions.tutorial` → constructor. Listed in
   * `unserializableAttributes` so `toJSON()` / `loadSerializedState()` skip
   * it — the definition is re-supplied each time a runner is constructed,
   * mirroring how `_actions` and flow definitions live on the instance.
   */
  tutorialDefinition?: TutorialDefinition = undefined;

  static override unserializableAttributes = [
    ...Space.unserializableAttributes,
    'pile',
    'random',
    '_actions',
    '_actionExecutor',
    '_flowDefinition',
    '_flowEngine',
    '_debugRegistry',
    '_constructorOptions',
    'tutorialDefinition',
  ];

  /**
   * Create a new game instance.
   *
   * @param options - Configuration for the new game
   * @param options.playerCount - Number of players (creates Player 1 through Player N)
   * @param options.playerNames - Optional custom names for players
   * @param options.seed - Optional random seed for deterministic gameplay (for replays/testing)
   *
   * @example
   * ```typescript
   * // Create a 4-player game
   * const game = new MyGame({ playerCount: 4 });
   *
   * // With custom names
   * const game = new MyGame({
   *   playerCount: 2,
   *   playerNames: ['Alice', 'Bob']
   * });
   *
   * // With seed for reproducible randomness
   * const game = new MyGame({
   *   playerCount: 4,
   *   seed: 'my-test-seed'
   * });
   * ```
   */
  constructor(options: GameOptions) {
    const seed = options.seed ?? mintSeed();
    // A draw changes the game (#631): a candidate callback that draws must rerun every time, never be reused.
    const random = createGameRandom(seed, () => stateChanged(ctx as ElementContext));

    // Ids are keyed by their own secret, never the seed, so they reveal no count of hidden creations (#447).
    const worldIds = options.worldMode === true ? worldElementIds(requireWorldElementIdKey(options)) : undefined;
    const elementIdKey = worldIds === undefined ? (options.elementIdKey ?? mintElementIdKey()) : undefined;

    const ctx: Partial<ElementContext> = {
      sequence: 0,
      ids: worldIds ?? opaqueElementIds(elementIdKey as string),
      ...(worldIds === undefined ? {} : { _worldIds: worldIds }),
      classRegistry: new Map(),
      _elementsById: new Map(),
      _stateVersion: 0,
      _changingDepth: 0,
      _flowStateReads: 0,
      random,
    };

    super(ctx);
    this._ctx._elementsById.set(this._t.id, this);

    this.random = random;
    this.game = this as unknown as G;
    this._ctx.game = this;

    // Before any subclass body runs: games draw during construction, and a later switch would miss those draws.
    if (options.randomness === 'forbidden') this.forbidRandomness();

    if (options.worldMode === true) this._ctx._worldMode = true;

    if (options.metricSink) this._ctx._metricSink = options.metricSink;

    // Tutorial and randomness are re-supplied by the host on every op, so a snapshot must never carry them.
    const {
      tutorial: _tutorialOption,
      randomness: _randomnessOption,
      metricSink: _metricSinkOption,
      elementIdKey: _elementIdKeyOption,
      ...restOptions
    } = options;
    this._constructorOptions = { ...restOptions, seed, ...(elementIdKey !== undefined && { elementIdKey }) };

    if (_tutorialOption) {
      this.tutorialDefinition = _tutorialOption;
    }

    this._ctx._builtinSeededNames = new Set<string>();
    for (const cls of BUILTIN_ELEMENT_CLASSES) {
      this._ctx.classRegistry.set(cls.name, cls);
      this._ctx._builtinSeededNames.add(cls.name);
    }

    this.pile = this.createElement(Space, '__pile__');
    this.pile._t.parent = undefined;

    this.settings.playerCount = options.playerCount;
    const playerNames = Array.from(
      { length: options.playerCount },
      (_, i) => seatDisplayName(i + 1, options.playerNames?.[i])
    );
    this.settings.playerNames = playerNames;

    this._ctx.classRegistry.set('Player', Player);

    const PlayerClassToUse = (this.constructor as typeof Game).PlayerClass ?? Player;
    if (PlayerClassToUse !== Player) {
      this._ctx.classRegistry.set(PlayerClassToUse.name, PlayerClassToUse);
    }

    const colorPalette = options.colors ?? DEFAULT_COLOR_PALETTE;

    // World mode wraps colours instead: a world shows no legend, and every seat also has a colorLabel.
    if (!this.worldMode && options.playerCount > colorPalette.length) {
      throw new Error(
        options.colors
          ? `Cannot create ${options.playerCount} players: gameOptions.colors supplies only ${colorPalette.length} colors. ` +
            `Add ${options.playerCount - colorPalette.length} more, or drop gameOptions.colors to use the built-in ` +
            `${DEFAULT_COLOR_PALETTE.length}-color palette.`
          : `Cannot create ${options.playerCount} players: the default palette covers ${DEFAULT_COLOR_PALETTE.length} seats, ` +
            `which is the maximum any BoardSmith host supports. Reduce playerCount, or pass a longer gameOptions.colors ` +
            `array if you are running this game outside a host.`
      );
    }

    const colorLabels = options.colorLabels;

    for (let i = 0; i < options.playerCount; i++) {
      // Typed against the concrete Player first so a renamed seat fails here; the generic mapped type would hide it.
      const playerAttributes: Partial<Pick<Player, 'seat'>> = { seat: i + 1 };
      const player = this.create(
        PlayerClassToUse as ElementClass<P>,
        playerNames[i],
        playerAttributes as ElementAttributes<P>,
      );
      const hex = colorPalette[i % colorPalette.length];
      player.color = hex;
      player.colorLabel = colorLabels?.[hex] ?? DEFAULT_COLOR_LABELS[hex];
    }

    this.settings.colors = colorPalette;

    this._actionExecutor = new ActionExecutor(this);

    Object.defineProperty(this, CONSTRUCTION_BASELINE, {
      value: recordFixedEngineFields(this),
      configurable: true,
    });

    // A microtask, so the check runs after the subclass constructor has finished.
    if (isDevMode()) {
      queueMicrotask(() => {
        try {
          checkForVolatileState(this);
        } catch (e) {
          this._initError = e as Error;
        }
      });
    }
  }

  /**
   * Stored initialization error from checkForVolatileState (for testing).
   * @internal
   */
  _initError?: Error = undefined;

  /**
   * Wait for initialization to complete. Throws if there was an error during setup.
   * Useful for testing to catch async initialization errors.
   */
  async ready(): Promise<this> {
    await Promise.resolve();
    if (this._initError) {
      throw this._initError;
    }
    return this;
  }

  /**
   * Create a persistent Map that survives HMR (Hot Module Replacement).
   *
   * Unlike regular Maps, PersistentMaps store their data in game.settings,
   * so they're preserved when game rules are hot-reloaded during development.
   *
   * @param name - Unique name for this map (used as key in game.settings)
   * @returns A Map-like object that persists through HMR
   *
   * @example
   * ```typescript
   * // In your game class
   * pendingLoot = this.persistentMap<string, LootOption[]>('pendingLoot');
   *
   * // Use like a normal Map
   * this.pendingLoot.set(sectorId, options);
   * const options = this.pendingLoot.get(sectorId);
   * ```
   *
   * Public: the map rides in `game.settings`, which every seat and spectator
   * receives. Never keep a seat's secret here; put it in an element that seat
   * alone can see.
   *
   * Limitations:
   * - Keys must be serializable (strings, numbers)
   * - Values must be JSON-serializable (no element references)
   * - For element references, use element children instead
   */
  protected persistentMap<K extends string, V>(name: string): PersistentMap<K, V> {
    if (this._persistentMaps.has(name)) {
      return this._persistentMaps.get(name) as PersistentMap<K, V>;
    }

    const map = new PersistentMap<K, V>(this, name);
    this._persistentMaps.set(name, map as PersistentMap<string, unknown>);
    return map;
  }

  /**
   * Register element classes for serialization/deserialization.
   * Call this in your game constructor before creating elements.
   *
   * @example
   * ```typescript
   * constructor(options: MyGameOptions) {
   *   super(options);
   *   this.registerElements([Card, Hand, Deck, DiscardPile]);
   *   // ... create elements
   * }
   * ```
   */
  protected registerElements(
    classes: (new (...args: any[]) => GameElement)[]
  ): void {
    for (const cls of classes) {
      registerElementClass(this._ctx, cls.name, cls as ElementClass);
    }
  }

  /**
   * Create an element without adding it to the tree (internal use)
   */
  protected createElement<T extends GameElement>(
    elementClass: ElementClass<T>,
    name: string
  ): T {
    const element = new elementClass(this._ctx);
    this._ctx._elementsById.set(element._t.id, element);
    element.name = name;
    element.game = this;

    registerCreatedElementClass(this._ctx, elementClass as ElementClass);

    return element;
  }

  /**
   * Find an element by its branch path, in the tree or, for a path under
   * `pile`, in the pile (#655). The reference a seat's view writes for an
   * element in the pile finds nothing.
   */
  override atBranch(branch: string): GameElement | undefined {
    if (branch === WITHHELD_PILE_BRANCH) return undefined;
    const [first, ...rest] = branch.split('/');
    if (first === PILE_BRANCH) return this.pile.atBranch(rest.join('/'));
    return super.atBranch(branch);
  }

  /**
   * Find an element by its ID anywhere in the game tree
   */
  getElementById(id: number): GameElement | undefined {
    const found = this.atId(id);
    if (found) return found;

    return this.pile.atId(id);
  }

  /** True when this game was constructed with `GameOptions.worldMode`. */
  get worldMode(): boolean {
    return this._ctx._worldMode === true;
  }

  /**
   * PART THE ID SPACE: construction below, the durable world above (#218).
   *
   * Element ids come from one bare counter, and a game's CONSTRUCTION spends
   * it: a player is an element, so a world built for four seats and the same
   * world built for forty hand out different ids for the same furniture. Every
   * partition a world stores was minted after that, so raising
   * `world.maxPlayers` on a live world made the wider game's own construction
   * mint ids its stored partitions already held -- and the world came back as
   * "element id 6 is already resident", with no statement anywhere that a seat
   * count is a thing you cannot change.
   *
   * So the two are separated by construction rather than by luck. Everything
   * built before this call is below the floor; everything a world stores is
   * above it. A seat count can then move without touching a single stored id.
   *
   * Called ONCE, by `createWorld`, after the subclass constructor body has
   * built the game's furniture and before genesis builds any partition.
   */
  reserveConstructionIdSpace(): void {
    this._requireWorldMode('reserveConstructionIdSpace');
    if (this._ctx.sequence === undefined) this._ctx.sequence = 0;
    if (this._ctx.sequence >= WORLD_PARTITION_ID_FLOOR) {
      throw new Error(
        `This world's id counter already stands at ${this._ctx.sequence}, at or past the ` +
          `${WORLD_PARTITION_ID_FLOOR} ids reserved for construction. Either the space has ` +
          `already been reserved -- \`createWorld\` does it once, and doing it again would drop ` +
          `the counter back onto ids the world has since minted -- or the game's constructor ` +
          `built that many elements, which takes the separation away. Build the world's contents ` +
          `in \`world.genesis\` rather than in the game's constructor.`,
      );
    }
    this._ctx.sequence = WORLD_PARTITION_ID_FLOOR;
    this._ctx._setupComplete = true;
  }

  /**
   * THE NEXT ELEMENT ID THIS WORLD WILL MINT (ShufflewickPub #377).
   *
   * A world's ids are DURABLE: every partition it has ever stored holds ones
   * that were minted from this counter, and the world outlives the process that
   * minted them. The counter therefore cannot be rebuilt from what happens to
   * be resident -- a host that hydrated one room out of five would restart the
   * counter beneath the other four and mint their identities a second time.
   *
   * So the host persists this number beside the partitions it was minted for
   * and hands it back at the next wake ({@link adoptWorldIdAllocation}). It is
   * the ONE piece of a world's state the engine cannot derive from the
   * partitions themselves without loading all of them.
   */
  worldIdAllocation(): number {
    this._requireWorldMode('worldIdAllocation');
    return this._ctx.sequence ?? 0;
  }

  /**
   * TAKE UP A DURABLE ALLOCATION STAMP, from a host that persisted one (#377).
   *
   * Raises the counter so the next id minted stands above every id this world
   * has ever stored, whether or not that partition is resident. Raises only:
   * a stamp beneath where the counter already stands would be a host telling
   * the engine to re-mint ids the engine can see are taken, so it is refused
   * rather than quietly ignored.
   */
  adoptWorldIdAllocation(next: number): void {
    this._requireWorldMode('adoptWorldIdAllocation');
    if (!Number.isSafeInteger(next) || next < WORLD_PARTITION_ID_FLOOR) {
      throw new Error(
        `A world's id allocation stamp must be a whole number at or above the ` +
          `${WORLD_PARTITION_ID_FLOOR} reserved for construction; this host handed over ` +
          `${String(next)}. Persist the \`nextElementId\` the runner reports after genesis and ` +
          `after every partition it creates, and hand that number back on the next wake.`
      );
    }
    const standing = this._ctx.sequence ?? 0;
    if (next < standing) {
      throw new Error(
        `This world's id counter already stands at ${standing}, so an allocation stamp of ` +
          `${next} would mint ids that are already taken. The stamp a host persists must be the ` +
          `\`nextElementId\` the runner last reported, and it only ever goes up.`
      );
    }
    this._ctx.sequence = next;
    this._ctx._worldIdAllocationDeclared = true;
  }

  /**
   * Declare a resident element a PARTITION ROOT: a subtree the platform loads,
   * checkpoints and evicts as one unit. It must be a direct child of the game.
   *
   * The engine keeps no partition contents and no partition names — the
   * platform already knows what it hydrated. All the engine owes it is the
   * other half of the dirty set, the partitions a MOVE touched, which the
   * platform cannot see. Registering a root is what makes those moves
   * attributable.
   *
   * This is for a root built in memory (world genesis, or one made on
   * demand); {@link adoptSubtree} registers the root it grafts itself.
   */
  definePartition(id: number): void {
    this._requireWorldMode('definePartition');
    const element = this.getElementById(id);
    if (!element) {
      throw new Error(
        `Cannot define partition ${id}: no element with that id is resident. ` +
          `Hydrate the partition (Game#adoptSubtree) before declaring it a partition root.`
      );
    }
    if (element === this) {
      throw new Error(
        `Cannot define the game root (id ${id}) as a partition: a partition is a subtree ` +
          `that can be evicted, and evicting the game would evict the world.`
      );
    }
    const parent = element._t.parent;
    if (parent !== this) {
      throw new Error(
        `Cannot define "${element.name ?? element.constructor.name}" (id ${id}) as a partition: it ` +
          (!parent || parent === this.pile
            ? `has been removed from the game`
            : `sits inside "${parent.name ?? parent.constructor.name}" (id ${parent._t.id})`) +
          `, and ${PARTITION_ROOT_RULE} Create the root with game.create(...), or leave it ` +
          `undeclared and let it travel inside the partition that holds it.`
      );
    }
    this._partitionRootTable().set(id, element);
    this._baselinePartition(id);
  }

  /**
   * The partition roots CHANGED since the last take, RE-BASELINED in the same
   * pass — by either of the two ways a partition can change:
   *
   * - **A move.** `moveToInternal` marks BOTH endpoints, source and
   *   destination, because a cross-partition move dirties a destination the
   *   command's reads never hydrated. The move record is also the only carrier
   *   for a partition ROOT reordered under the game (the one root move
   *   `moveToInternal` allows, #1170): its own serialized bytes stay identical
   *   (a subtree does not serialize its parent), so the comparison below
   *   cannot see it.
   * - **An attribute change**, detected by comparing each resident partition's
   *   serialized form against the baseline captured at
   *   `definePartition`/`adoptSubtree`/the previous take. There is no write
   *   chokepoint to instrument instead: an attribute is a bare instance
   *   property, and its value can be mutated deeper still
   *   (`token.tags.push(...)`) with no assignment to the element at all. The
   *   serialized form is the one thing every persistable change must alter --
   *   a change it cannot see is a change no checkpoint could have carried.
   *
   * Combine it with the partitions the platform hydrated to get the
   * checkpoint's dirty set.
   *
   * ## WHY THIS CONSUMES, AND WHY IT IS ONE CALL (ShufflewickPub #316)
   *
   * It used to be two: an idempotent `touchedPartitions` getter and a
   * `clearTouchedPartitions()` that re-baselined. Both serialized every
   * resident partition, and the platform called both once per command --
   * so a single command paid TWO whole-residency serializations before its
   * own rollback snapshot paid a third, and per-command CPU was O(the whole
   * resident world) rather than O(what the command touched). Measured on the
   * platform's own instrument at 500 resident partitions that was 19 ms per
   * command against a 5 ms budget.
   *
   * The two calls always ran back to back over the same tree, and the second
   * one recomputed exactly what the first had just computed. Folding them
   * into one call that reports AND re-baselines from the fingerprints it has
   * in hand is what makes that impossible to pay for twice — a getter that
   * looks free is what invited the second pass, so there is deliberately no
   * non-consuming read left to reintroduce it.
   */
  takeTouchedPartitions(): ReadonlySet<number> {
    const touched = this._ctx._touchedPartitions ?? new Set<number>();
    this._ctx._touchedPartitions = new Set<number>();
    // Cleared in place: every door holds a route to this object, so replacing it would orphan their marks.
    const window = this._ctx._reachedPartitions;
    const reached = window ? [...window.partitions] : [];
    window?.partitions.clear();

    const roots = this._ctx._partitionRoots;
    if (!roots || roots.size === 0) return touched;

    if (!this._ctx._partitionBaselines) this._ctx._partitionBaselines = new Map<number, string>();
    if (!this._ctx._partitionReferences) {
      this._ctx._partitionReferences = new Map<number, ReadonlySet<number>>();
    }
    const baselines = this._ctx._partitionBaselines;
    const references = this._ctx._partitionReferences;

    const queue: number[] = [];
    const queued = new Set<number>();
    const consider = (id: number): void => {
      if (!roots.has(id) || queued.has(id)) return;
      queued.add(id);
      queue.push(id);
    };
    for (const id of reached) consider(id);
    for (const id of touched) consider(id);
    for (const id of this._coreReferences(roots)) consider(id);

    const seenIds = new Map<number, number | undefined>();
    while (queue.length > 0) {
      const id = queue.shift() as number;
      // Before comparing: a command may follow a reference then delete it, and that partition still needs comparing.
      for (const target of references.get(id) ?? []) consider(target);

      const root = roots.get(id) as GameElement;
      const json = root.toJSON();
      const fingerprint = JSON.stringify(json);
      const outward = this._referencedPartitions(json, roots, seenIds);
      references.set(id, outward);
      for (const target of outward) consider(target);
      // No baseline counts as dirty: "not compared" and "unchanged" are different facts.
      if (baselines.get(id) !== fingerprint) touched.add(id);
      baselines.set(id, fingerprint);
    }

    return touched;
  }

  // Walks the object, not the text: a string attribute that looks like {"__elementId":5} is not a reference.
  private _referencedPartitions(
    json: ElementJSON,
    roots: ReadonlyMap<number, GameElement>,
    resolved: Map<number, number | undefined>,
  ): ReadonlySet<number> {
    const own = new Set<number>();
    const referenced = new Set<number>();
    const collectElement = (node: ElementJSON): void => {
      own.add(node.id);
      for (const value of Object.values(node.attributes)) collectValue(value);
      for (const child of node.children ?? []) collectElement(child);
    };
    const collectValue = (value: unknown): void => {
      if (value === null || typeof value !== 'object') return;
      if (Array.isArray(value)) {
        for (const item of value) collectValue(item);
        return;
      }
      const record = value as Record<string, unknown>;
      if (typeof record.__elementId === 'number') {
        referenced.add(record.__elementId);
        return;
      }
      for (const item of Object.values(record)) collectValue(item);
    };
    collectElement(json);

    const partitions = new Set<number>();
    for (const id of referenced) {
      if (own.has(id)) continue;
      if (!resolved.has(id)) {
        const target = lookUpId(this, id) ?? lookUpId(this.pile, id);
        resolved.set(id, target === undefined ? undefined : nearestPartition(target, roots));
      }
      const partition = resolved.get(id);
      if (partition !== undefined) partitions.add(partition);
    }
    return partitions;
  }

  private _coreReferences(roots: ReadonlyMap<number, GameElement>): ReadonlySet<number> {
    const partitions = new Set<number>();
    const visit = (element: GameElement): void => {
      const unserializable = new Set(
        (element.constructor as typeof GameElement).unserializableAttributes,
      );
      for (const [key, value] of Object.entries(element)) {
        if (unserializable.has(key) || key.startsWith('_')) continue;
        collect(value, 0);
      }
      for (const child of element._t.children) {
        if (!roots.has(child._t.id)) visit(child);
      }
    };
    const collect = (value: unknown, depth: number): void => {
      if (value === null || typeof value !== 'object') return;
      if (depth > GameElement.MAX_SERIALIZE_DEPTH) return;
      if (value instanceof GameElement) {
        const partition = nearestPartition(value, roots);
        if (partition !== undefined) partitions.add(partition);
        return;
      }
      if (value instanceof Map) {
        for (const [key, item] of value) {
          collect(key, depth + 1);
          collect(item, depth + 1);
        }
        return;
      }
      if (value instanceof Set || Array.isArray(value)) {
        for (const item of value as Iterable<unknown>) collect(item, depth + 1);
        return;
      }
      if (Object.getPrototypeOf(value) !== Object.prototype) return;
      for (const item of Object.values(value)) collect(item, depth + 1);
    };
    visit(this);
    return partitions;
  }

  /**
   * One resident partition's bytes AS OF THE LAST TAKE (ShufflewickPub #316).
   *
   * The platform needs a pre-command copy of every resident partition to roll
   * a refused command back to, and used to serialize the whole resident set
   * itself to get one. That was a third whole-residency pass over a tree this
   * engine had ALREADY serialized twice on the same command — the baselines
   * below are exactly those bytes, captured at exactly the moment the platform
   * wants them (the end of the previous command), so handing them over costs
   * nothing and cannot disagree with what the next take compares against.
   *
   * A root always hangs from the game, which is where `adoptSubtree` puts it
   * back. `undefined` when `id` is not a partition root or nothing has
   * baselined it.
   */
  partitionBaseline(id: number): string | undefined {
    if (!this._ctx._partitionRoots?.has(id)) return undefined;
    return this._ctx._partitionBaselines?.get(id);
  }

  /**
   * A partition root by id, without searching the tree.
   *
   * `getElementById` was a depth-first walk of the whole resident world
   * (before #632), so a caller that looked up one root per resident partition
   * paid O(world) per lookup and O(world²) per pass. A partition root is the
   * one element this engine already holds a direct reference to.
   */
  partitionRoot(id: number): GameElement | undefined {
    return this._ctx._partitionRoots?.get(id);
  }

  /**
   * SAY THAT THESE PARTITIONS' CURRENT BYTES ARE THE ONES THE HOST HOLDS
   * (ShufflewickPub #407).
   *
   * A partition's baseline is "what is durable", and every ordinary write path
   * re-baselines on its own: a command's changes go out through
   * {@link takeTouchedPartitions}, which reports and re-baselines in one pass.
   * A MIGRATION does not: it transforms roots outside any dispatch, and
   * nothing takes the marks afterwards. The change is real and it is written,
   * but the engine goes on believing those roots differ from what storage
   * holds -- so {@link evictSubtree} keeps a touch-mark for each one, and the
   * world's next command finds a mark it cannot name and refuses every command
   * from then on.
   *
   * So the caller says it, at the line where it has just taken the bytes the
   * host will write. Both halves are needed and neither is enough alone: the
   * baseline moves so a later eviction sees nothing outstanding, and the mark
   * this migration itself left -- a hook that moved an element between roots
   * marks both endpoints -- is dropped, because those bytes are in the answer
   * too.
   *
   * A LIST, and every id must be a resident partition root: re-baselining a
   * root whose bytes are NOT in the write is how a change gets lost, so a name
   * the engine cannot answer for is a throw rather than a skip.
   */
  rebaselinePartitions(ids: readonly number[]): void {
    this._requireWorldMode('rebaselinePartitions');
    const roots = this._ctx._partitionRoots ?? new Map<number, GameElement>();
    if (!this._ctx._partitionBaselines) this._ctx._partitionBaselines = new Map<number, string>();
    if (!this._ctx._partitionReferences) {
      this._ctx._partitionReferences = new Map<number, ReadonlySet<number>>();
    }
    const seenIds = new Map<number, number | undefined>();
    for (const id of ids) {
      const root = roots.get(id);
      if (!root) {
        throw new Error(
          `Cannot re-baseline partition ${id}: no element with that id is a resident partition ` +
            `root. Only a partition whose current bytes have just been written may be ` +
            `re-baselined: doing it for one that was not is how a change is lost.`
        );
      }
      const json = root.toJSON();
      this._ctx._partitionBaselines.set(id, JSON.stringify(json));
      this._ctx._partitionReferences.set(id, this._referencedPartitions(json, roots, seenIds));
      this._ctx._touchedPartitions?.delete(id);
    }
  }

  /**
   * SAY THAT A PARTITION HAS BEEN HANDED TO GAME CODE (ShufflewickPub #295).
   *
   * `takeTouchedPartitions` compares only the partitions a command could have
   * written, and it knows that set because it owns every door into the tree --
   * every query and tree accessor an element hands out. The one door the
   * ENGINE cannot see is the platform's own: a command's `partition(name)`
   * answers with a root the platform looked up, and game code can write an
   * attribute straight onto it without touching another accessor.
   *
   * So the platform says so, at the line where it hands the root over. It is
   * deliberately NOT folded into {@link partitionRoot}: that is the reader the
   * platform's own bookkeeping uses -- serializing a checkpoint, resolving an
   * event's audience, both AFTER the command has finished -- and marking there
   * would make every partition a command wrote a candidate for the NEXT
   * command, which is comparison work with a known answer.
   */
  reachPartition(id: number): void {
    const reached = this._ctx._reachedPartitions;
    if (!reached || !reached.roots.has(id)) return;
    reached.partitions.add(id);
  }

  /**
   * Run a read that CANNOT WRITE, with reach-marking off (ShufflewickPub
   * #295).
   *
   * The platform answers a command's `partitions()` and a world's `view()`
   * against the live tree, and hands both a projection that REFUSES every
   * write (`games/src/world-readonly.ts`, #219). Two things follow, and they
   * are the whole reason this exists:
   *
   *   Nothing such a call reaches can become dirty, so marking what it touched
   *     would put every partition a declaration merely LOOKED at into the next
   *     command's comparison -- which is the O(resident) cost #295 removed.
   *   The projection would refuse the mark anyway. `_reachedPartitions` is
   *     reached through the projected element, so `add` on it is a write like
   *     any other and the declaration would fail with a refusal about a set no
   *     bundle author has heard of.
   *
   * Suspending is therefore both the cheap answer and the correct one -- but
   * ONLY for a call that genuinely cannot write. A write made in here is a
   * write the next comparison will not look for.
   */
  readingOnly<T>(read: () => T): T {
    const suspended = this._ctx._reachedPartitions;
    this._ctx._reachedPartitions = undefined;
    try {
      return read();
    } finally {
      this._ctx._reachedPartitions = suspended;
    }
  }

  // Created together: every door checks the window's presence, so a table without one would mark nothing.
  private _partitionRootTable(): Map<number, GameElement> {
    let roots = this._ctx._partitionRoots;
    if (!roots) {
      roots = new Map<number, GameElement>();
      this._ctx._partitionRoots = roots;
      this._ctx._reachedPartitions = { roots, partitions: new Set<number>() };
    }
    return roots;
  }

  private _partitionFingerprint(id: number): string | undefined {
    const root = this._ctx._partitionRoots?.get(id);
    if (!root) return undefined;
    return JSON.stringify(root.toJSON());
  }

  private _baselinePartition(id: number): void {
    if (!this._ctx._partitionBaselines) this._ctx._partitionBaselines = new Map<number, string>();
    const fingerprint = this._partitionFingerprint(id);
    if (fingerprint !== undefined) this._ctx._partitionBaselines.set(id, fingerprint);
  }

  /**
   * Graft one serialized subtree into the resident tree, under the game: a
   * partition root hangs only from the game. Whether the bytes were minted
   * under this world's element id key is checked where they are read (#482).
   *
   * This is the same restore path a snapshot uses (`GameElement.fromJSON`),
   * pointed at one subtree instead of the whole game, so an adopted
   * element is indistinguishable from one that was never evicted.
   *
   * One pass of `loadSerializedState` is deliberately NOT repeated here:
   * `resolveElementReferences(this)` over the whole game. It runs over the
   * GRAFTED SUBTREE only. Whole-game resolution is the O(world) pass this
   * mode exists to remove, and every attribute outside the graft already
   * holds live objects. References pointing OUT of the graft into a
   * partition that is not resident stay as `{ __elementId }` ref objects
   * rather than becoming `undefined`, so they survive to the next
   * checkpoint (see `decodeValue`).
   *
   * @returns the grafted subtree's root, now a partition root.
   */
  adoptSubtree(json: ElementJSON): GameElement {
    this._requireWorldMode('adoptSubtree');

    const adoptedIds: number[] = [];
    const adoptedTokens: number[] = [];
    collectJsonIds(json, adoptedIds, adoptedTokens);
    const worldIds = this._ctx._worldIds!;

    refuseRepeatedId(adoptedIds, () => `Partition "${json.name ?? json.className}"`, 'adopt the partition from an earlier checkpoint');
    const clash = adoptedIds.find((id) => this._ctx._elementsById.has(id));
    if (clash !== undefined) {
      throw new Error(
        `Cannot adopt partition "${json.name ?? json.className}": element id ${clash} is already ` +
          `resident in this game. A partition may only be adopted once — evict the resident copy ` +
          `(Game#evictSubtree) before adopting it again.` +
          (worldIds.cursorOf(clash) < WORLD_PARTITION_ID_FLOOR
            ? ` It is one of the ids this world's own construction mints (the game and its ` +
              `players), which no stored partition can hold: these bytes were not written by ` +
              `this world under this element id key.`
            : '')
      );
    }

    // A stored id at or above the counter proves the stamp stale; advancing quietly let a host mint over roots (#377).
    let maxAdoptedCursor = -1;
    let maxAdoptedId = -1;
    for (const id of [...adoptedIds, ...adoptedTokens]) {
      const cursor = worldIds.cursorOf(id);
      if (cursor > maxAdoptedCursor) {
        maxAdoptedCursor = cursor;
        maxAdoptedId = id;
      }
    }
    if (this._ctx.sequence <= maxAdoptedCursor) {
      if (this._ctx._worldIdAllocationDeclared) {
        throw new StaleAllocationStampError(
          `Cannot adopt partition "${json.name ?? json.className}": it holds element id or placeholder token ` +
            `${maxAdoptedId}, minted at or above this world's id allocation stamp of ` +
            `${this._ctx.sequence}. The stamp is stale, so the next id this world minted would ` +
            `collide with one it has already stored. This is a host defect: the host lost or ` +
            `lowered the \`nextElementId\` a checkpoint reported, and every world a current host ` +
            `can open was written with its stamp. The world stops here rather than mint over its ` +
            `own ids; report the defect against the host that ran it.`
        );
      }
      this._ctx.sequence = maxAdoptedCursor + 1;
    }

    // fromJSON spends a counter value per element; put it back, or every wake burns id space creating nothing (#482).
    const sequenceBeforeAdoption = this._ctx.sequence;
    const element = GameElement.fromJSON(json, this._ctx, this._ctx.classRegistry);
    this._ctx.sequence = sequenceBeforeAdoption;
    element._t.parent = this;
    element.game = this;
    this._t.children.push(element);
    childrenChanged(this);
    forEachInSubtree(element, (adopted) => this._ctx._elementsById.set(adopted._t.id, adopted));

    element.resolveElementReferences(this);
    this._runAdoptedRestoreHooks(element);

    this._partitionRootTable().set(element._t.id, element);
    this._baselinePartition(element._t.id);

    return element;
  }

  private _runAdoptedRestoreHooks(element: GameElement): void {
    try {
      element._afterRestoreSubtree();
    } catch (error) {
      this.evictSubtree(element._t.id);
      throw error;
    }
  }

  /**
   * Detach a subtree from the resident tree.
   *
   * The subtree simply stops being in the tree, so nothing after this pays to
   * traverse it. Deliberately NOT routed through `moveToInternal`: eviction is
   * a residency change, not a game move.
   *
   * A move-touch already recorded against this partition is kept. The
   * partition was dirtied while it was resident; dropping the mark because it
   * left memory would lose a checkpoint.
   */
  evictSubtree(id: number): void {
    this._requireWorldMode('evictSubtree');

    if (id === this._t.id) {
      throw new Error(
        `Cannot evict the game root (id ${id}): it is the tree every partition hangs from. ` +
          `Evict the individual partitions instead.`
      );
    }

    const element = this.getElementById(id);
    if (!element) {
      throw new Error(
        `Cannot evict partition ${id}: no element with that id is resident. It was either never ` +
          `hydrated or has already been evicted.`
      );
    }

    const parent = element._t.parent;
    if (!parent) {
      throw new Error(
        `Cannot evict element ${id} ("${element.name ?? element.constructor.name}"): it has no ` +
          `parent, so it is not attached to the resident tree.`
      );
    }

    const baseline = this._ctx._partitionBaselines?.get(id);
    if (baseline !== undefined && this._partitionFingerprint(id) !== baseline) {
      if (!this._ctx._touchedPartitions) this._ctx._touchedPartitions = new Set<number>();
      this._ctx._touchedPartitions.add(id);
    }

    const index = parent._t.children.indexOf(element);
    parent._t.children.splice(index, 1);
    element._t.parent = undefined;
    childrenChanged(parent);

    forEachInSubtree(element, (evicted) => this._ctx._elementsById.delete(evicted._t.id));
    this._ctx._partitionRoots?.delete(id);
    this._ctx._partitionBaselines?.delete(id);
    this._ctx._partitionReferences?.delete(id);
  }

  private _requireWorldMode(method: string): void {
    if (this._ctx._worldMode) return;
    throw new Error(
      `Game#${method}() is world mode only, and this game is in snapshot mode. ` +
        `Construct it with \`new GameClass({ ..., worldMode: true })\`: snapshot mode records ` +
        `element references as positional branch paths, which resolve to the wrong element ` +
        `once a partition is not resident. It is a construction option and not a switch ` +
        `because a subclass constructor builds the game's furniture before any switch could run.`
    );
  }

  /**
   * Work out a fact about the position once per game state, however many
   * callers ask for it (#673).
   *
   * The first call in a state runs `workOut` and keeps its value under `key`;
   * every later call with the same key, until the game changes, is answered
   * with that value without running `workOut`. Use it for a whole-position
   * fact that several rules read, such as every legal move, which a pick's
   * `filter` would otherwise work out once per candidate:
   *
   * ```typescript
   * legalMoves(player: ChessPlayer): Move[] {
   *   return this.oncePerState(`legalMoves:${player.seat}`, () => this.workOutLegalMoves(player));
   * }
   * ```
   *
   * - **`workOut` must only read the game.** A change the engine sees (an
   *   element created, moved or removed, a draw from `game.random`, a write
   *   through `actionTempState`) throws, in every mode. Any other write, such
   *   as an attribute used as a lazy cache or a counter, is not seen: it would
   *   happen once per state in production but on every call in development
   *   mode, so the saved game would depend on reuse. Never write from it.
   * - **The key names everything the value depends on besides the game's
   *   state**, such as the seat it is for. A `mine` query and `isVisible()`
   *   read the player context, which is not always the seat passed in, so a
   *   value that uses either needs the context's seat
   *   (`getPlayerContext()?.seat`) in its key. Two calls with one key in one
   *   state get one value.
   * - **The game changing drops every kept value.** It is the same game state
   *   version that a pick's candidates are kept by (docs/actions-and-flow.md,
   *   "A pick's candidates are worked out once per game state"), so the same
   *   writes are seen: element changes, random draws, restores, and everything
   *   game code writes in an `execute` or flow step. An attribute
   *   written anywhere else is not seen until one of those happens.
   * - **Nothing is reused** in development mode, in world mode, or while game
   *   code that may change the game is running (an `execute`, a flow step);
   *   `workOut` runs on every call there. A value whose `workOut` read the
   *   flow's state (`getFlowState()`, `getLastActionResult()`) is not kept.
   * - **The value is shared** by every caller in the state, so an array or
   *   plain object it returns is frozen and changing it throws; copy it first
   *   to sort it (`[...moves].sort(...)`). Return a new array or object,
   *   never one the game holds (`() => this.turnOrder` would freeze the
   *   game's own list). An element, `Map`, `Set` or other class instance is
   *   handed back as it is; do not change it either.
   * - **Nothing kept is part of the game's state**: it is never serialized and
   *   is not shared with any other game, including a bot's copies.
   */
  oncePerState<T>(key: string, workOut: () => T): T {
    return oncePerState(this._ctx, key, workOut);
  }

  /**
   * Register a single action definition.
   *
   * Prefer `registerActions()` for registering multiple actions at once.
   *
   * @param action - The action definition to register
   */
  registerAction(action: ActionDefinition): void {
    if (action.handlerless) {
      throw new Error(
        `Action '${action.name}' has no execute handler — end the chain with .execute(fn) before registering it. ` +
          `.build() alone produces a handler-less definition for inspection only; it must not be registered directly.`,
      );
    }
    this._actions.set(action.name, action);
  }

  /**
   * Register multiple action definitions.
   *
   * Actions define what players can do during the game. Each action has a name,
   * optional selections (choices the player must make), and an effect.
   *
   * @param actions - Action definitions created with the `Action.create()` builder
   *
   * @example
   * ```typescript
   * // In your game's constructor, before startFlow()
   * this.registerActions(
   *   Action.create('drawCard')
   *     .execute((args, ctx) => this.deck.first(Card)?.putInto(ctx.player.hand)),
   *
   *   Action.create('playCard')
   *     .chooseElement('card', { filter: (c, ctx) => c.parent === ctx.player.hand })
   *     .chooseElement('target', { filter: c => c instanceof Space })
   *     .execute(({ card, target }) => card.putInto(target)),
   * );
   * ```
   */
  registerActions(...actions: ActionDefinition[]): void {
    for (const action of actions) {
      this.registerAction(action);
    }
  }

  /**
   * Get an action definition by name
   */
  getAction(name: string): ActionDefinition | undefined {
    return this._actions.get(name);
  }

  /**
   * Re-derive the awaiting set of the currently open `simultaneousActionStep`,
   * admitting seats that have become eligible since it opened (#28).
   *
   * Every seat's list is worked out again whenever any seat's action settles
   * (#1551). Call this after something OUTSIDE any action changes what a seat
   * may legally do — a host setting state, a resource that arrives from
   * elsewhere. Without it the seat keeps its last list until an action settles
   * or the step is entered again.
   *
   * The awaiting set can grow as well as shrink. A seat that already committed
   * this step is left alone. The step's `players` filter is re-evaluated and
   * only seats it includes are admitted; a seat already awaited stays even if
   * the filter has since dropped it. In an open `actionStep`, called from
   * outside game code (a host's re-offer, #1545), the step's seat is offered
   * what it would be after a move, and the step ends when that is nothing.
   * No-op when neither step is open.
   * Inside a seat's own action (its `execute`) that
   * seat is left for the action's settling to decide (#973).
   *
   * When every seat is then done (the step's `allDone`), the step ends: at
   * once when called from outside game code, and when the running action
   * settles when called from inside one (its `execute`).
   *
   * @param seat - Refresh only this seat (1-indexed). Omit for every seat.
   *
   * @example
   * ```typescript
   * // In an action's execute(), while the simultaneous step is open: the
   * // arriving seat is admitted now, and if no seat is left to wait on, the
   * // step ends once this action settles, not inside execute().
   * Action.create('summon').execute(() => {
   *   placeCharacter(game, arrivingSeat);
   *   game.refreshAwaitingActions(arrivingSeat);
   * });
   * ```
   */
  refreshAwaitingActions(seat?: number): void {
    const state = this._flowEngine?.refreshAwaitingActions(seat);
    if (state) this.#applyFlowCompletion(state);
  }

  /**
   * Whether the open step, awaiting `seat`, lists `actionName` for it, whether
   * or not the seat can take it now. `GameRunner.refusalToPick` asks this at a
   * later pick of a pending action (#1551).
   * @internal
   */
  stepDeclaresAction(seat: number, actionName: string): boolean {
    return this._flowEngine?.declaresAction(seat, actionName) ?? false;
  }

  /**
   * Get all registered action names
   */
  getActionNames(): string[] {
    return [...this._actions.keys()];
  }

  /**
   * Get available actions for a player
   */
  getAvailableActions(player: P): ActionDefinition[] {
    const available: ActionDefinition[] = [];
    for (const action of this._actions.values()) {
      if (this._actionExecutor.isActionAvailable(action, player)) {
        available.push(action);
      }
    }
    return available;
  }

  /**
   * Get the reason each action the seat is offered right now (its step's
   * actions and a follow-up it holds) is disabled. An action it is not offered
   * is not checked, so its rules never run (#1432).
   *
   * Returns a `Record<actionName, reason>` covering both sources of a
   * disabled action, in one place so the UI has a single channel to render:
   *   1. the action's own `.disabled(ctx)` rule, and
   *   2. the active tutorial step's gate.
   *
   * Returns `{}` when nothing is disabled (the overwhelmingly common case).
   *
   * Unlike `getAvailableActions` (which remains binary), a disabled action is
   * NOT removed from availability — it stays visible precisely so the UI can
   * grey it out and say why. That is the whole point: a vanished button
   * teaches the player nothing.
   *
   * The tutorial reason wins when both apply: a tutorial is a stronger, more
   * immediate instruction ("use Move for this step") than a standing rule.
   *
   * @param seat - The player seat number (1-indexed).
   */
  getDisabledActions(seat: number): Record<string, string> {
    const player = this.getPlayer(seat);
    if (!player) return {};

    const flowState = this.getFlowState();
    const followUp = followUpForSeat(flowState, seat)?.action;
    const reasons: Record<string, string> = {};
    for (const name of [...availableActionsForSeat(flowState, seat), ...(followUp ? [followUp] : [])]) {
      const action = this._actions.get(name);
      if (!action) continue;
      const reason = orNoMoveWhenWithheld(
        name,
        seat,
        () => (name === followUp || this._actionExecutor.isActionAvailable(action, player) ? this.getActionRefusalReason(action, player) : null),
        (error) => error.message.split('\n')[0],
      );
      if (reason) reasons[name] = reason;
    }
    return reasons;
  }

  /**
   * Evaluate a single action's own `.disabled(ctx)` rule.
   *
   * Returns the reason string when the action is disabled, or `null` when it
   * is not (or declares no rule). Evaluated with EMPTY args, matching
   * `condition`'s availability-time contract.
   *
   * Reached through `getActionRefusalReason`, which `getDisabledActions`
   * (projection) and `performAction` (enforcement) both call, so the button a
   * player sees and the gate the server applies can never disagree.
   *
   * PUBLIC because a THIRD caller needs it (#169). A persistent world builds a
   * seat's offer one action at a time, hydrating each one's declaration as it
   * goes, so it cannot use `getDisabledActions` -- that reads the offer from a
   * table's flow, which a world does not run (see `world/engine.ts:viewsFor`).
   * Reaching the shared evaluator is what stops the world growing a fourth
   * opinion about what "disabled" means.
   */
  getActionDisabledReason(
    action: ActionDefinition,
    player: P,
    reading?: Game,
  ): string | null {
    if (!action.disabled) return null;
    // A world's offer passes a read-only game: an offer has no rollback, so a rule's write would vanish silently.
    const disabled = action.disabled;
    const reason = offering(() => disabled({ game: reading ?? this, player, args: {} }));
    return reason === false ? null : reason;
  }

  /**
   * Why `player` may not take `action` at all right now, or `null` when it may:
   * the active tutorial step's gate (which wins) or the action's own
   * `.disabled(ctx)` rule. A bare `{ action: 'move' }` gate refuses 'pass' and
   * 'endTurn' here, not just annotates them for the UI.
   *
   * The one check of a disabled action: `getDisabledActions` projects it for
   * the panel, `performAction` refuses with it, and `enumerateActionMoves`
   * leaves out what it refuses (#690), so an enumerated move is never answered
   * "Action X is disabled".
   *
   * Ask it only once the action's condition holds: a false condition guards
   * the disabled rule, which may read what only that condition makes safe (#1129).
   */
  getActionRefusalReason(action: ActionDefinition, player: P): string | null {
    return getActionLevelDisabledReasons(this, player.seat, [action.name])[action.name]
      ?? this.getActionDisabledReason(action, player);
  }

  /**
   * Get the action executor (for advanced usage like building action metadata)
   */
  getActionExecutor(): ActionExecutor {
    return this._actionExecutor;
  }

  /**
   * Get the choices for a selection (for UI).
   * Returns AnnotatedChoice[] with each item annotated with disabled status.
   * Tutorial gate disabled reasons are included so the UI can surface them.
   */
  getSelectionChoices(
    actionName: string,
    selectionName: string,
    player: P,
    args: Record<string, unknown> = {}
  ): AnnotatedChoice<unknown>[] {
    const action = this._actions.get(actionName);
    if (!action) return [];

    const selection = action.selections.find(s => s.name === selectionName);
    if (!selection) return [];

    return this._actionExecutor.getChoices(selection, player, args, actionName);
  }

  /**
   * Return every action this seat can legally execute right now, each with its
   * static selection metadata and a D-01 `argTemplate`.
   *
   * Implementation order (locked — do NOT call evaluateCondition directly):
   *   1. availableActionsForSeat(this.getFlowState(), seat) → string[]
   *   2. resolve Player for seat; return { actions: [] } if absent
   *   3. buildActionMetadata(this, player, actionNames) → condition-checked metadata
   *   4. map each ActionMetadata → ActionSchemaView, deriving argTemplate per D-01
   *
   * The returned object is plain JSON-serializable (no element refs).
   *
   * @param seat - Player seat (1-indexed)
   */
  getActionSpace(seat: number): ActionSpaceView {
    const player = this.getPlayer(seat);
    if (!player) return { actions: [] };

    const actionNames = availableActionsForSeat(this.getFlowState(), seat);

    const metadata = buildActionMetadata(this, player, actionNames);

    const actions: ActionSchemaView[] = Object.values(metadata).map((m: ActionMetadata) => {
      const argTemplate: ArgTemplate = {};
      for (const sel of m.selections) {
        argTemplate[sel.name] = sel.optional ? null : { __required: true };
      }
      return {
        name: m.name,
        ...(m.prompt !== undefined && { prompt: m.prompt }),
        ...(m.help !== undefined && { help: m.help }),
        selections: m.selections,
        argTemplate,
      };
    });

    return { actions };
  }

  /**
   * Return the static `ActionMetadata` for one action name from this seat's
   * perspective, or `undefined` if the action is unknown or the seat has no
   * player.
   *
   * Unlike `getActionSpace`, this does NOT filter by availability — it returns
   * the schema even for actions whose condition is currently false. Use
   * `getActionSpace` when you need condition-checked actions only.
   *
   * Intentionally skips condition evaluation so callers can inspect registered
   * actions regardless of their current legality (e.g. for grayed-out UI,
   * tutorial overlays, or agent introspection of the full action space).
   *
   * @param actionName - Registered action name
   * @param seat - Player seat (1-indexed)
   */
  getActionSchema(actionName: string, seat: number): ActionMetadata | undefined {
    const player = this.getPlayer(seat);
    if (!player) return undefined;

    const actionDef = this._actions.get(actionName);
    if (!actionDef) return undefined;

    const selections = actionDef.selections.map(sel =>
      buildPickMetadata(this, player, actionName, sel)
    );
    return {
      name: actionName,
      prompt: evaluatePrompt(actionName, actionDef, { game: this, player, args: {} }),
      help: actionDef.help,
      selections,
    };
  }

  /**
   * Perform an action with the given arguments.
   *
   * `args` name the action's picks and nothing else; any other key is
   * refused (#662). `options.followUp` is for the flow engine alone: the
   * action is the seat's held follow-up, whose condition is not checked and
   * whose args are bound over `args`.
   */
  performAction(
    actionName: string,
    player: P,
    args: Record<string, unknown>,
    options?: PerformOptions,
  ): ActionResult {
    const action = this._actions.get(actionName);
    if (!action) {
      return { success: false, error: `Unknown action: ${actionName}` };
    }

    if (!options?.followUp && !this._actionExecutor.conditionHolds(action, player)) {
      return { success: false, error: 'Action is not available' };
    }

    const disabledReason = this.getActionRefusalReason(action, player);
    if (disabledReason) {
      return {
        success: false,
        error: `Action '${actionName}' is disabled: ${disabledReason}`,
      };
    }

    // A refused action is not a new batch, so the buffer is cleared only once the checks accept the submission (#1128).
    const onAccepted = (accepted: Record<string, unknown>): void => {
      options?.onAccepted?.(accepted);
      this._animationEvents = [];
    };
    return this._actionExecutor.executeAction(action, player, args, { ...options, onAccepted });
  }

  /**
   * Register a custom debug entry.
   * The provided function will be called when debug data is requested.
   * Use this to expose game-specific debug information in the debug panel.
   *
   * Debug payloads are dev-only and never part of a seat's state (SEC-04).
   * The Debug panel asks for them with the `debugCustomData` op, which a host
   * answers only while it has debugging on (`boardsmith dev`), and only to the
   * seat that asked (#547). The platform runs with debugging off, so a
   * published game's players never receive them. Even so, prefer non-secret
   * diagnostics like element counts, tree shape, or public derived state: in
   * `boardsmith dev --debug` the person at any seat can read them.
   *
   * @example
   * ```typescript
   * // In game setup
   * this.registerDebug('Sector Stats', () =>
   *   this.all(Sector).map(s => ({
   *     name: s.sectorName,
   *     explored: s.explored,
   *     itemCount: s.stash.length
   *   }))
   * );
   * ```
   */
  registerDebug(name: string, fn: () => unknown): void {
    this._debugRegistry.set(name, fn);
  }

  /**
   * Get all custom debug data.
   * Calls each registered debug function and collects the results.
   */
  getCustomDebugData(): Record<string, unknown> {
    const data: Record<string, unknown> = {};
    for (const [name, fn] of this._debugRegistry) {
      try {
        data[name] = fn();
      } catch (error) {
        data[name] = { error: error instanceof Error ? error.message : String(error) };
      }
    }
    return data;
  }

  /**
   * Get action availability traces for a player.
   * Returns detailed information about why each action is or isn't available.
   * Used by the debug interface to show action condition status.
   */
  getActionTraces(player: P): ActionTrace[] {
    const traces: ActionTrace[] = [];
    for (const action of this._actions.values()) {
      traces.push(this._actionExecutor.traceActionAvailability(action, player));
    }
    return traces;
  }

  /**
   * Debug why an action is or isn't available for a player.
   * Returns human-readable information explaining the availability status.
   *
   * This is the recommended method for debugging action availability issues.
   * It provides clear explanations rather than just raw trace data.
   *
   * @example
   * ```typescript
   * const debug = game.debugActionAvailability('equipItem', player);
   * console.log(debug.reason);
   * // "Selection 'equipment' has no valid choices"
   *
   * // For more detail:
   * for (const sel of debug.details.selections) {
   *   console.log(`${sel.name}: ${sel.choices} choices`);
   *   if (sel.note) console.log(`  └─ ${sel.note}`);
   * }
   * ```
   *
   * @param actionName - Name of the action to debug
   * @param player - Player to check availability for
   * @returns Human-readable debug information
   */
  debugActionAvailability(actionName: string, player: P): ActionDebugInfo {
    const action = this._actions.get(actionName);

    if (!action) {
      return {
        actionName,
        available: false,
        reason: `Action '${actionName}' does not exist`,
        details: {
          conditionPassed: false,
          conditionNote: `No action registered with name '${actionName}'. Check for typos or ensure the action is registered.`,
          selections: [],
        },
      };
    }

    const trace = this._actionExecutor.traceActionAvailability(action, player);
    return this._formatActionDebugInfo(trace);
  }

  /**
   * Debug all actions for a player.
   * Returns human-readable information for every registered action.
   *
   * @example
   * ```typescript
   * const allDebug = game.debugAllActions(player);
   * for (const debug of allDebug) {
   *   if (!debug.available) {
   *     console.log(`${debug.actionName}: ${debug.reason}`);
   *   }
   * }
   * ```
   */
  debugAllActions(player: P): ActionDebugInfo[] {
    return this.getActionTraces(player).map(trace => this._formatActionDebugInfo(trace));
  }

  private _formatActionDebugInfo(trace: ActionTrace): ActionDebugInfo {
    const selections: PickDebugInfo[] = trace.selections.map(describePickForDebug);

    let reason: string;
    const conditionPassed = trace.conditionResult !== false;
    let conditionNote: string | undefined;

    if (trace.conditionError) {
      reason = `Condition threw an error: ${trace.conditionError}`;
      conditionNote = trace.conditionError;
    } else if (!conditionPassed) {
      if (trace.conditionDetails && trace.conditionDetails.length > 0) {
        const failedChecks = trace.conditionDetails.filter(d => !d.passed);
        if (failedChecks.length > 0) {
          conditionNote = failedChecks.map(d => `${d.label} = ${JSON.stringify(d.value)}`).join(', ');
          reason = `Condition failed: ${conditionNote}`;
        } else {
          reason = 'Condition returned false';
          conditionNote = 'Condition returned false (use object-based condition for details)';
        }
      } else {
        reason = 'Condition returned false';
        conditionNote = 'Condition returned false (use object-based condition for automatic tracing)';
      }
    } else if (!trace.available) {
      reason = unavailableReason(trace, selections);
    } else {
      if (selections.length === 0) {
        reason = 'Action is available (no selections required)';
      } else {
        const firstSel = selections[0];
        reason = `Action is available with ${firstSel.choices} choice${firstSel.choices === 1 ? '' : 's'} for '${firstSel.name}'`;
      }
    }

    return {
      actionName: trace.actionName,
      available: trace.available,
      reason,
      details: {
        conditionPassed,
        conditionNote,
        selections,
      },
    };
  }

  /**
   * Set the flow definition for this game.
   *
   * The flow defines the structure of your game: the order of turns and
   * phases. Build its nodes with the flow builder functions (`loop`,
   * `eachPlayer`, `actionStep`, etc.). The flow does not decide when the game
   * ends or who won: declare that on the game with `finish(winners)` or by
   * overriding `isFinished()` and `getWinners()`. The flow ends as soon as
   * `isFinished()` is true.
   *
   * @param definition - The flow definition: a plain object with a `root` node
   *
   * @example
   * ```typescript
   * // In your game's constructor
   * this.setFlow({
   *   root: loop({
   *     while: () => !this.isFinished(),
   *     do: eachPlayer({
   *       do: sequence(
   *         actionStep({ actions: ['draw'] }),
   *         actionStep({ actions: ['play', 'endTurn'] })
   *       )
   *     })
   *   }),
   * });
   * ```
   */
  setFlow(definition: FlowDefinition<G>): void {
    refuseUnknownFlowKeys(definition);
    this._flowDefinition = definition;
  }

  /**
   * Get the flow definition
   */
  getFlow(): FlowDefinition<G> | undefined {
    return this._flowDefinition;
  }

  #validateActionReachability(): void {
    if (!this._flowDefinition) return;

    const referencedNames = new Set<string>();
    const referencedBy = new Map<string, string>();
    let hasDynamicActionStep = false;

    for (const node of walkFlowNodes(this._flowDefinition.root)) {
      if (node.type !== 'action-step' && node.type !== 'simultaneous-action-step') {
        continue;
      }
      const { actions } = node.config;
      if (typeof actions === 'function') {
        hasDynamicActionStep = true;
        continue;
      }
      const stepName = node.config.name ?? node.type;
      for (const name of actions) {
        referencedNames.add(name);
        if (!referencedBy.has(name)) referencedBy.set(name, stepName);
      }
    }

    for (const name of referencedNames) {
      if (!this.getAction(name)) {
        const registered = this.getActionNames();
        throw new Error(
          `Flow step '${referencedBy.get(name)}' references action '${name}' that is not registered.\n` +
          `  Registered actions: ${registered.length ? registered.join(', ') : '(none)'}\n` +
          `  Fix: call this.registerActions(Action.create('${name}')...) in your game's constructor ` +
          `before startFlow(), or correct the name in the actionStep(...) that references it.`
        );
      }
    }

    // Function-valued actions could offer any registered action, so an unreachable-action warning would be guesswork.
    if (hasDynamicActionStep) return;

    for (const name of this.getActionNames()) {
      if (!referencedNames.has(name)) {
        devWarn(
          `unreachable-action:${name}`,
          `Action '${name}' is registered but referenced by no actionStep() in the flow. ` +
          `It will never be offered to a player unless invoked another way (e.g. as a follow-up action, ` +
          `or from another action's .execute()). If that's unintentional, add it to an actionStep(...), ` +
          `or remove the registration.`
        );
      }
    }
  }

  /**
   * Start the game flow. A game starts once: a second call is refused, because
   * it would run the flow's `setup` and opening `execute` nodes again on a game
   * already in play (#502). A tutorial that needs the turn back on its learner
   * uses {@link restartFlowForTutorial}.
   */
  startFlow(): FlowState {
    if (!this._flowDefinition) {
      throw new Error('No flow definition set');
    }
    if (this._flowEngine) {
      throw new Error(
        'This game has already started, and starting it again would run its opening a second time. ' +
        'Start a game once: call startFlow() or GameRunner.start() a single time per game. ' +
        'In a test, createTestGame starts the game for you: remove the extra .start() call, or pass autoStart: false.'
      );
    }

    this.#validateActionReachability();

    this._ctx._setupComplete = true;

    this._flowEngine = new FlowEngine(this.game, this._flowDefinition);

    this._ctx._pit02RecordingActive = true;
    this._ctx._pit02RecordedClasses = new Set();
    let state: FlowState;
    try {
      state = this._flowEngine.start();
    } finally {
      this._ctx._pit02RecordingActive = false;
    }

    for (const queriedClass of this._ctx._pit02RecordedClasses) {
      if (!this._ctx.classRegistry.has(queriedClass.name)) {
        throw new Error(
          `Element class '${queriedClass.name}' was queried (e.g. via game.all(${queriedClass.name})) ` +
          `but was never registered. Call this.registerElements([${queriedClass.name}]) in your game's ` +
          `constructor before startFlow(), or fix the typo if this was meant to reference a different class.`
        );
      }
    }

    if (this.phase === 'setup') {
      this.phase = 'started';
      stateChanged(this._ctx);
    }
    // start() can complete the flow, and winners must publish or the host derives a false draw.
    this.#applyFlowCompletion(state);

    return state;
  }

  /**
   * Put the flow back at its beginning so a tutorial opens on its learner's
   * turn, whatever turn the live game was on: every round entered on the way
   * is joined at `seat`, the tutorial's `learnerSeat`, skipping the seats
   * before it in that round, so later rounds keep their usual order (see
   * `FlowEngine.restartWithoutOpening`). Runs none of the game's opening:
   * not the flow's `setup`, and not the `execute` nodes before the first step
   * that needs input. The flow's variables are kept.
   * Phase hooks are not skipped: `onEnterPhase` runs again for each phase
   * entered before the first step that needs input, and the phase the game
   * was in when it restarted is abandoned without its `onExitPhase`.
   *
   * The `startTutorial` op calls this after the tutorial's own `setup` has set
   * the board (#546), and refuses the tutorial, keeping the game as it was,
   * when the restarted flow still does not prompt the learner's seat (a step
   * that names its own player, or a round filter that leaves the seat out).
   */
  restartFlowForTutorial(seat: number): FlowState {
    if (!this._flowEngine) {
      throw new Error('This game has not started yet, so there is no turn to hand back to a tutorial. Start the game first.');
    }
    const state = this._flowEngine.restartWithoutOpening(seat);
    this.#applyFlowCompletion(state);
    return state;
  }

  #applyFlowCompletion(state: FlowState): void {
    if (!state.complete) return;
    this.phase = 'finished';
    stateChanged(this._ctx);
  }

  /**
   * Resume flow after player action
   * @param actionName Action name to perform
   * @param args Action arguments
   * @param playerIndex Optional player index for simultaneous actions
   * @param onAccepted Handed the action's args once its checks accept them (`PerformOptions.onAccepted`)
   */
  continueFlow(actionName: string, args: Record<string, unknown>, playerIndex?: number, onAccepted?: AcceptedArgs): FlowState {
    if (!this._flowEngine) {
      throw new Error('Flow not started');
    }

    const state = this._flowEngine.resume(actionName, args, playerIndex, onAccepted);

    this.#applyFlowCompletion(state);

    return state;
  }

  /**
   * Continue flow after a pending action was executed externally.
   * Used when an action picked step by step completes via the action executor.
   * @param result The result of the executed action
   * @param seat The seat that took the action: the owner of any follow-up it returned
   */
  continueFlowAfterPendingAction(result: ActionResult, seat: number): FlowState {
    if (!this._flowEngine) {
      throw new Error('Flow not started');
    }

    const state = this._flowEngine.resumeAfterExternalAction(result, seat);

    this.#applyFlowCompletion(state);

    return state;
  }

  /**
   * End a seat's part in the open step when a host deadline passed while it
   * held a follow-up the step offers no idle action beside (#494: host
   * deadlines always win). See `FlowEngine.expireHeldSeat`; hosts reach it through
   * `GameRunner.closeExpiredHeldSeat`.
   */
  expireHeldSeat(seat: number): FlowState {
    if (!this._flowEngine) {
      throw new Error('Flow not started');
    }
    const state = this._flowEngine.expireHeldSeat(seat);
    this.#applyFlowCompletion(state);
    return state;
  }

  /**
   * The open step's seat made a pick: see `FlowEngine.notePick`. The session's
   * `PendingActionManager` is the caller.
   * @internal
   */
  notePick(): void {
    this._flowEngine?.notePick();
  }

  /**
   * Settle `seat` again in the open simultaneous step once its own state is
   * restored by an undo of its last action (#1526). See
   * `FlowEngine.reopenSimultaneousSeat`; `GameRunner.undoSeatAction` is the caller.
   * @internal
   */
  reopenSimultaneousSeat(seat: number): FlowState {
    if (!this._flowEngine) {
      throw new Error('Flow not started');
    }
    const state = this._flowEngine.reopenSimultaneousSeat(seat);
    this.#applyFlowCompletion(state);
    return state;
  }

  /**
   * Withdraw the log lines at absolute positions `positions` (as
   * `messageCount` counts them) from every audience, for an undo that takes
   * back the action that wrote them while later lines stay (#1526). The lines
   * keep their place, so every checkpoint's watermark still names the same
   * boundary; a line already evicted is gone already.
   * @internal
   */
  withdrawMessages(positions: readonly number[]): void {
    for (const position of positions) {
      const index = position - this._messagesEvicted;
      if (index >= 0 && index < this.messages.length) this.messages[index] = { ...this.messages[index], to: [] };
    }
  }

  /**
   * Whether the open timed step has been open for at least `ms` milliseconds
   * (#1532): the host's instant for the op being run, less the host's instant
   * for the op that opened the step. Read it in the rules of an `actionStep`
   * or `simultaneousActionStep` declared `timed: true` -- an action's
   * `disabled`, `validate` or `execute` -- to refuse something during part of
   * the window:
   *
   * ```ts
   * .disabled((ctx) => !ctx.game.stepOpenFor(30_000) && 'The battle is still playing back.')
   * ```
   *
   * It answers a threshold rather than a number so the engine knows when the
   * answer changes: each "not yet" is recorded, and the host is told the
   * earliest such instant (`TurnBoundary.reofferAt`) to offer the actions
   * again then, so an action greyed by the clock lights up on its own (#1536).
   * A `condition` may not read it: it decides which actions a step offers and
   * is not asked again as time passes, so an action it hid would stay hidden.
   *
   * The engine reads no clock: the host stamps every op with its own
   * (`executeOp`'s `hostOptions.now`), so a client cannot move it. The opening
   * instant is kept on the step's frame, and the last stamp on the snapshot, so
   * a restore, an undo and a bot's search copy all measure the same way.
   *
   * @throws when read in a condition, when no timed step is open, or when the host stamped no instant.
   */
  stepOpenFor(ms: number): boolean {
    if (readingCondition()) {
      throw new Error(
        'stepOpenFor() was read in a condition. A condition decides which actions a step offers when it ' +
          'opens and after each move, and is not asked again as time passes, so an action it hides would ' +
          'stay hidden once the time is up. Grey the action with .disabled() and a reason, or refuse the ' +
          'submission in .validate().',
      );
    }
    const { openedAt, elapsed } = this.timedStepClock('stepOpenFor', "its actions' disabled, validate or execute");
    if (elapsed >= ms) return true;
    this._reofferAt = Math.min(this._reofferAt ?? Infinity, openedAt + ms);
    return false;
  }

  /**
   * How many milliseconds the open timed step has been open (#1550), measured
   * as {@link stepOpenFor} measures, for an action's `execute` to record in
   * the game: say, the tick a vote changes the playback speed at, clamped so
   * a seat cannot claim a tick earlier than the host has reached.
   *
   * ```ts
   * .execute(({ tick }, ctx) => { ctx.game.speedUpAt = Math.max(tick, ctx.game.stepOpenMs()); })
   * ```
   *
   * Only `execute` may read it. An offer worked out from a number would never
   * be worked out again as time passes; `disabled` and `validate` read the
   * threshold {@link stepOpenFor}, which tells the host when to offer again.
   *
   * @throws when read outside an action's execute, when no timed step is open, or when the host stamped no instant.
   */
  stepOpenMs(): number {
    if (!runningExecute()) {
      throw new Error(
        "stepOpenMs() was read outside an action's execute. An offer worked out from it would not be worked " +
          'out again as time passes, so in .disabled() or .validate() read game.stepOpenFor(ms), which ' +
          'tells the host when its answer changes.',
      );
    }
    return this.timedStepClock('stepOpenMs', "its actions' execute").elapsed;
  }

  private timedStepClock(reader: string, where: string): { openedAt: number; elapsed: number } {
    const openedAt = this._flowEngine?.openTimedStepOpenedAt();
    if (openedAt === undefined) {
      throw new Error(
        `${reader}() measures how long the open timed step has been open, but no step declared timed: true ` +
          'is open now. Read it only in the rules of an actionStep or simultaneousActionStep declared ' +
          `timed: true: ${where}.`,
      );
    }
    if (openedAt === null || this._hostNow === undefined) {
      throw new Error(
        `${reader}() needs the host's instant, and this game has no instant for ${openedAt === null ? "the op that opened the step" : 'this op'}. ` +
          "A host stamps every op with its own clock (executeOp's hostOptions.now; GameRunner.setNow in a test). " +
          'A replay of the move history (GameRunner.replay) has none, because the history records no instants.',
      );
    }
    return { openedAt, elapsed: Math.max(0, this._hostNow - openedAt) };
  }

  /**
   * Open the open timed step again at the host's instant for this op: a new
   * game started from a saved position starts its clock then, not when the
   * position was saved (#1532).
   * @internal
   */
  reopenStepClock(): void {
    if (this._hostNow !== undefined) this._flowEngine?.reopenTimedStep(this._hostNow);
  }

  /**
   * Get current flow state
   */
  getFlowState(): FlowState | undefined {
    return this._flowEngine?.getState();
  }

  /**
   * The `ActionResult` the most recent action's `execute()` returned, verbatim
   * — including `data`, an action's private return value to the seat that took
   * it (BUG-017). Deliberately kept off `FlowState`, which fans out to every
   * seat; see `FlowEngine.getLastActionResult()` for the lifetime rules.
   */
  getLastActionResult(): ActionResult | undefined {
    return this._flowEngine?.getLastActionResult();
  }

  /**
   * Read the live `FlowEngine`'s monotonic count of completed IRREVERSIBLE
   * `execute()` nodes -- those declared `{ irreversible: true }` (UNDO-02,
   * 155-02). Ordinary bookkeeping `execute()` nodes never advance it. `0` when
   * there is no active flow engine yet (matches the counter's own starting
   * value). `GameRunner` is the only consumer -- it compares this against its
   * own last-seen value after every recorded action to detect an advance and
   * set/extend its durable `executeBarrierIndex`. This counter itself resets to
   * 0 on every flow engine rebuild (restore); it is NOT durable on its own.
   */
  getIrreversibleCommitCount(): number {
    return this._flowEngine?.irreversibleCommitCount ?? 0;
  }

  /**
   * Get a structured, human- and machine-readable description of "where in
   * the flow are we right now" — phase, step, raw path, and who's being
   * awaited. Mirrors the `debugActionAvailability()` facade pattern: gather
   * raw data (flow definition root + current position/state), then delegate
   * to a dedicated formatter (`describeFlowPosition()`).
   *
   * Never throws and never returns `undefined` — when there is no active
   * flow (no flow definition set, or the flow hasn't started/has no
   * position yet), returns a well-formed `FlowDebugInfo` whose `describe()`
   * states there is no active flow.
   *
   * @example
   * ```typescript
   * const info = game.getFlowDebugInfo();
   * console.log(info.describe());
   * // "phase *pegging* -> step *player-turn*, waiting on seat 2"
   * ```
   */
  getFlowDebugInfo(): FlowDebugInfo {
    const flowState = this.getFlowState();
    const root = this._flowDefinition?.root;

    if (!root || !flowState) {
      return {
        phase: undefined,
        step: undefined,
        path: [],
        awaiting: { currentPlayer: undefined, awaitingPlayers: undefined },
        describe: () => 'no active flow',
      };
    }

    return describeFlowPosition(root, flowState.position, flowState);
  }

  /**
   * Restore full flow state including awaiting state.
   * Used for HMR where we want to restore exactly where we were.
   * Throws if the position is invalid (e.g., flow structure changed), leaving
   * the flow that was running in place.
   *
   * @param idRemap - CR-02 (159): optional `originalId -> syntheticId` map (produced
   *   by `toJSONForPlayer`) for callers restoring a REDACTED clone. Lets an
   *   element-typed flow variable that pointed at a now-anonymized hidden-zone
   *   child relink to its correct redacted placeholder instead of being left as a
   *   dead serialized marker. Pass it exactly when restoring a redacted clone,
   *   even if empty: only then may a missing element relink to its concealing
   *   ancestor. Absent (a full restore), a missing element throws (#947).
   */
  restoreFlowState(state: FlowState, idRemap?: Map<number, number>): void {
    if (!this._flowDefinition) {
      throw new Error('No flow definition set');
    }
    this._ctx._setupComplete = true;
    const flowEngine = new FlowEngine(this.game, this._flowDefinition);
    const result = flowEngine.restoreFullState(state, idRemap);

    if (!result.success) {
      throw new Error(
        `Flow position invalid: ${result.error}. ` +
        `Valid path prefix: [${result.validPath.join(', ')}]`
      );
    }
    this._flowEngine = flowEngine;
  }

  /**
   * Put the running flow back to `state`, after `loadSerializedState` rebuilt
   * the tree in place to the same moment (a failed action's rollback, #679,
   * #972): the open step's awaiting seats come back with the elements, and
   * every element the flow holds is relinked to the rebuilt tree. The flow
   * engine itself is kept, so its count of irreversible steps carries on.
   */
  rollBackFlow(state: FlowState): void {
    const result = this._flowEngine?.restoreFullState(state);
    if (!result?.success) {
      throw new Error(`The flow could not be rolled back to its state before the failed action: ${result?.error ?? 'no flow is running'}.`);
    }
  }

  /**
   * End a restored flow whose game is finished, and finish the game with it,
   * so no seat is offered an action the host refuses (#1427). A host calls it
   * once a restore of a position it did not record (an arranged one) is
   * complete, `afterRestore` included.
   * @internal `restoreEarlierSnapshot` is its only caller.
   */
  endFlowIfFinished(): void {
    if (this._flowEngine?.endIfOver()) this.#applyFlowCompletion(this._flowEngine.getState());
  }

  /**
   * Read the seeded RNG's state so it can be captured in a snapshot. It is a
   * {@link RandomState} string; restoring it makes the next `game.random()` draw
   * identical to the live game's (see setRandomState).
   */
  getRandomState(): RandomState {
    return this.random.getState();
  }

  /**
   * Restore the seeded RNG's internal state from a snapshot value. After this the
   * next `game.random()` draw matches where the live game left off, so a
   * state-authoritative restore needs no action replay to re-advance the RNG.
   * A state this engine did not write, including the number a game saved
   * before #483 holds, is refused with an error saying so.
   */
  setRandomState(state: RandomState): void {
    this.random.setState(state);
  }

  // Constructor-only: a later switch misses draws already made, and one cosmetic shuffle reopens RNG scumming.
  private forbidRandomness(): void {
    const real = this.random;
    const forbidden = function (): number {
      throw new RandomnessForbiddenError();
    } as GameRandom;
    forbidden.getState = () => real.getState();
    forbidden.setState = (state: RandomState) => real.setState(state);

    this.random = forbidden;
    this._ctx.random = forbidden;
  }

  /**
   * Check if flow is awaiting player input
   */
  isAwaitingInput(): boolean {
    return this._flowEngine?.getState().awaitingInput ?? false;
  }

  /**
   * The seat an `actionStep` is prompting right now, or none.
   *
   * Not the same as {@link Game.currentPlayer}, whose turn it is: while the
   * flow runs (or has stopped in) an `execute`, the turn still belongs to a
   * seat but no step is prompting anyone, so this says none (#1428).
   */
  getCurrentFlowPlayer(): P | undefined {
    const state = this._flowEngine?.getState();
    if (state?.currentPlayer !== undefined) {
      return this.getPlayer(state.currentPlayer);
    }
    return undefined;
  }

  /**
   * Check if a player can act (either as current player or in simultaneous action)
   */
  canPlayerAct(playerIndex: number): boolean {
    return canSeatAct(this._flowEngine?.getState(), playerIndex);
  }

  /**
   * Get all players in the game.
   *
   * Returns players in seat order (Player 1, Player 2, etc.).
   * This is the preferred way to iterate over all players.
   *
   * @example
   * ```typescript
   * // Deal to all players
   * for (const player of game.players) {
   *   for (let i = 0; i < 5; i++) {
   *     deck.first(Card)?.putInto(player.hand);
   *   }
   * }
   *
   * // Find richest player
   * const richest = game.players.reduce((max, p) =>
   *   p.gold > max.gold ? p : max
   * );
   * ```
   */
  get players(): P[] {
    return (this._t.children as GameElement[])
      .filter((el): el is P => isPlayerElement<P>(el))
      .sort((a, b) => a.seat - b.seat);
  }

  /**
   * Get the current player (the player whose turn it is).
   *
   * Read from the flow, which moves the turn: each seat of an `eachPlayer`
   * round in turn, or the player an `actionStep` names. Seat 1 holds it when
   * the flow starts. There is no current player before the flow starts,
   * after it completes, or while a `simultaneousActionStep` awaits input
   * (every seat acts there; use `ctx.player`).
   *
   * @returns The current player, or `undefined` if no player is current
   *
   * @example
   * ```typescript
   * eachPlayer({
   *   do: sequence(
   *     execute(() => { game.currentPlayer!.gold += 10; }),
   *     actionStep({ actions: ['takeTurn'] }),
   *   ),
   * })
   * ```
   *
   * @see {@link Player.isCurrent} - Check if a specific player is current
   */
  get currentPlayer(): P | undefined {
    const seat = this._flowEngine?.getCurrentPlayer()?.seat;
    return seat === undefined ? undefined : this.getPlayer(seat);
  }

  /**
   * Get the first player (seat 1).
   *
   * Shorthand for `game.getPlayer(1)`. Useful for first-player-related logic.
   *
   * @returns Player at seat 1, or `undefined` if no players
   *
   * @example
   * ```typescript
   * // Give first player advantage
   * if (player === game.firstPlayer) {
   *   player.gold += 5;
   * }
   *
   * // Start the round with the first player
   * eachPlayer({ startingPlayer: (ctx) => ctx.game.firstPlayer!, do: turn });
   * ```
   *
   * @see {@link getPlayer} - Get player by any seat
   * @see {@link Player.isFirstPlayer} - Check if a player is first
   */
  get firstPlayer(): P | undefined {
    return this.getPlayer(1);
  }

  /**
   * Get a player by their seat (1-indexed).
   *
   * Seats are assigned at game creation and remain constant. Use seat
   * as a stable identifier for players across serialization/deserialization.
   *
   * @param seat - Player seat (1 = first player, 2 = second player, etc.)
   * @returns The player at that seat, or `undefined` if not found
   *
   * @example
   * ```typescript
   * // Get specific players
   * const player1 = game.getPlayer(1);
   * const player2 = game.getPlayer(2);
   *
   * // With custom Player type (type assertion needed for custom properties)
   * const player = game.getPlayer(1) as MyPlayer;
   * console.log(player.customProperty);
   * ```
   *
   * @see {@link getPlayerOrThrow} - Throws if player not found (use in actions)
   * @see {@link Player.seat} - The seat property on players
   */
  getPlayer(seat: number): P | undefined {
    return this._t.children.find(
      (el): el is P => isPlayerElement<P>(el) && el.seat === seat
    );
  }

  /**
   * Get a player by seat, throwing an error if not found.
   *
   * Use this in action handlers and flow logic where a player MUST exist.
   * The error message includes diagnostic info to help debug the issue.
   *
   * **Prefer this over `getPlayer()` when the player must exist** - it fails
   * loudly rather than silently returning undefined.
   *
   * @param seat - Player seat (1-indexed)
   * @returns The player at that seat
   * @throws Error if no player exists at that seat
   *
   * @example
   * ```typescript
   * // In an action - player seat comes from serialized action
   * const targetPlayer = game.getPlayerOrThrow(targetSeat);
   * targetPlayer.health -= damage;
   *
   * // In flow logic
   * actionStep({ player: (ctx) => ctx.game.getPlayerOrThrow(1), actions: ['bid'] });
   * ```
   *
   * @see {@link getPlayer} - Returns undefined instead of throwing
   */
  getPlayerOrThrow(seat: number): P {
    const player = this.getPlayer(seat);
    if (!player) {
      throw new Error(
        `No player at seat ${seat}. ` +
        `This game has ${this.players.length} players.`
      );
    }
    return player;
  }

  /**
   * Get the next player after a specific player (circular seat order).
   *
   * This is seat order, not turn order: it ignores `eachPlayer`'s direction,
   * starting player and filter. For the order the flow will take, use
   * `turnSequence(flowState)`.
   *
   * @param player - The reference player
   * @returns The next player after the given player, or `undefined` if player not found
   *
   * @example
   * ```typescript
   * // Find who's clockwise from a specific player
   * const leftNeighbor = game.nextAfter(player);
   *
   * // Pass cards to the left
   * for (const player of game.all(Player)) {
   *   const recipient = game.nextAfter(player);
   *   player.hand.first(Card)?.putInto(recipient.incoming);
   * }
   *
   * // Visit every seat once, starting from a specific player
   * let current = startingPlayer;
   * for (let i = 0; i < game.all(Player).length; i++) {
   *   doSomething(current);
   *   current = game.nextAfter(current)!;
   * }
   * ```
   */
  nextAfter(player: P): P | undefined {
    const players = this.players;
    const idx = players.findIndex(p => p.seat === player.seat);
    if (idx === -1) return undefined;
    const nextIdx = (idx + 1) % players.length;
    return players[nextIdx] as P | undefined;
  }

  /**
   * Get all players other than the specified player.
   *
   * Useful for targeting opponents or excluding a player from a selection.
   *
   * @param player - The player to exclude
   * @returns Array of all other players
   *
   * @example
   * ```typescript
   * // Get all opponents
   * const opponents = game.others(currentPlayer);
   *
   * // Deal damage to all other players
   * for (const opponent of game.others(attacker)) {
   *   opponent.health -= 1;
   * }
   *
   * // Create choices for target selection (other players only)
   * Action.create('attack')
   *   .chooseFrom('target', {
   *     prompt: 'Choose target',
   *     choices: ctx => game.others(ctx.player).map(p => ({
   *       value: p.seat,
   *       label: p.name
   *     }))
   *   })
   * ```
   *
   * @see {@link playerChoices} - Build choice arrays for actions
   */
  others(player: P): P[] {
    return this.players.filter(p => p.seat !== player.seat);
  }

  /**
   * Get player choices formatted for use with `chooseFrom` selection.
   *
   * Returns an array of `{ value, label }` choices with the player's seat as
   * `value` (stable across serialization) and name as `label`. Every callback,
   * and `execute`, receives the seat number.
   *
   * @param options - Configuration options
   * @param options.excludeSelf - If true, excludes the current player from choices
   * @param options.filter - Optional predicate to filter which players appear
   * @param options.currentPlayer - The player making the choice (required if excludeSelf is true)
   * @returns Array of choice objects for use with `chooseFrom`
   *
   * @example
   * ```typescript
   * // Choose any other player as target
   * Action.create('attack')
   *   .chooseFrom('target', {
   *     prompt: 'Choose a player to attack',
   *     choices: ctx => game.playerChoices({
   *       excludeSelf: true,
   *       currentPlayer: ctx.player
   *     }),
   *   })
   *   .execute(({ target }) => {
   *     const targetPlayer = game.getPlayerOrThrow(target);
   *     targetPlayer.health -= 1;
   *   })
   *
   * // Choose from players meeting a condition
   * Action.create('heal')
   *   .chooseFrom('target', {
   *     prompt: 'Choose a wounded player',
   *     choices: ctx => game.playerChoices({
   *       filter: p => p.health < p.maxHealth
   *     }),
   *   })
   *
   * // Choose any player including self
   * Action.create('inspect')
   *   .chooseFrom('target', {
   *     prompt: 'Choose a player',
   *     choices: () => game.playerChoices(),
   *   })
   * ```
   *
   * @see {@link others} - Get array of other players directly
   * @see {@link getPlayerOrThrow} - Convert seat back to player
   */
  playerChoices(options: {
    excludeSelf?: boolean;
    filter?: (player: P) => boolean;
    currentPlayer?: Player;
  } = {}): { value: number; label: string }[] {
    let players = this.players;

    if (options.excludeSelf && options.currentPlayer) {
      players = players.filter(p => p.seat !== options.currentPlayer!.seat);
    }

    if (options.filter) {
      players = players.filter(options.filter);
    }

    return players.map(p => ({
      value: p.seat,
      label: seatDisplayName(p.seat, p.name),
    }));
  }

  /**
   * Start the game (called after setup).
   *
   * Transitions the game from 'setup' phase to 'started' phase.
   * Typically called automatically by the flow engine.
   *
   * @throws Error if the game has already started
   */
  start(): void {
    if (this.phase !== 'setup') {
      throw new Error('Game has already started');
    }
    this.phase = 'started';
    stateChanged(this._ctx);
  }

  /**
   * End the game with optional winners, or as a draw.
   *
   * Transitions the game to 'finished' phase. Once finished, no more
   * actions can be taken. Use `getWinners()` to retrieve the winners and
   * `isDraw()` to ask whether it was a draw.
   *
   * @param result - The winning players, `'draw'`, or `{ places }`: every
   *                 player's finishing place, best first, with tied players
   *                 (a team, say) sharing a place; the first place is the
   *                 winners (#1724). If not provided, the game names no
   *                 winners unless it overrides `getWinners()`, which is a
   *                 loss for everyone, not a draw (#1625).
   *
   * @example
   * ```typescript
   * // End with a single winner
   * this.finish([player]);
   *
   * // End with multiple winners (tie)
   * this.finish([player1, player2]);
   *
   * // End in a draw
   * this.finish('draw');
   *
   * // End with every player's place: seat 2 wins, seats 1 and 3 tie for second
   * this.finish({ places: [[p2], [p1, p3], [p4]] });
   *
   * // End with nobody winning (a solo game lost, a cooperative game lost)
   * this.finish();
   * ```
   */
  finish(result?: P[] | 'draw' | { places: P[][] }): void {
    const places = result === undefined || result === 'draw' || Array.isArray(result)
      ? null
      : result.places.map(group => group.map(p => p.seat));
    if (places) {
      const problem = placesProblem(places, this.players.map(p => p.seat));
      if (problem) throw new Error(`finish() was given places ${problem}. ${PLACES_REMEDY}`);
    }
    this.phase = 'finished';
    stateChanged(this._ctx);
    this.settings.winners = places ? places[0] : Array.isArray(result) ? result.map(p => p.seat) : [];
    this.settings.declaredDraw = result === 'draw';
    this.settings.declaredPlaces = places;
  }

  /**
   * Every player's finishing place once the game is finished, best first:
   * players who tie share a place, and the first place is exactly
   * `getWinners()` (#1724). `[]` while the game is running.
   *
   * Override it to declare the places from the game's own state, beside
   * `getWinners()`; otherwise it returns the places `finish({ places })` named,
   * or, when the game named only winners, the winners sharing first place and
   * everyone else sharing the next. A draw, or a game nobody won, has every
   * player share one place.
   */
  getPlaces(): P[][] {
    if (!this.isFinished()) return [];
    const declared = this.settings.declaredPlaces as number[][] | null | undefined;
    if (declared) return declared.map(group => group.map(seat => this.getPlayer(seat)!));
    const winners = new Set(this.getWinners());
    const rest = this.players.filter(p => !winners.has(p));
    return [[...winners], rest].filter(group => group.length > 0);
  }

  /**
   * Whether the game ended in a draw. A draw is declared, never inferred from
   * an empty `getWinners()`: a game nobody won is a loss for everyone (#1625).
   *
   * Override it to declare a draw from the game's own state, beside
   * `isFinished()` and `getWinners()`; otherwise it is true once
   * `finish('draw')` was called. Read only once the game is finished, and a
   * draw names no winners.
   */
  isDraw(): boolean {
    return this.settings.declaredDraw === true;
  }

  /**
   * Check if the game is finished.
   *
   * Override it to declare the end from the game's own state; the flow ends as
   * soon as it returns true. Together with `getWinners()` and `finish()` it is
   * the one place a game's end is declared (#503).
   *
   * @returns `true` if the game phase is 'finished'
   *
   * @example
   * ```typescript
   * // In a flow condition
   * loop({
   *   while: () => !this.isFinished(),
   *   do: eachPlayer({ ... })
   * })
   * ```
   */
  isFinished(): boolean {
    return this.phase === 'finished';
  }

  /**
   * Get the winners of the game.
   *
   * Every reader of the result takes it from here: the host's snapshot, the
   * bot's search and the benchmark (#503). Override it to declare the winners
   * from the game's own state; otherwise it returns the players `finish()`
   * named.
   *
   * @returns Array of winning players, or empty array if no winners set
   *
   * @example
   * ```typescript
   * if (game.isFinished()) {
   *   const winners = game.getWinners();
   *   if (winners.length === 1) {
   *     console.log(`${winners[0].name} wins!`);
   *   } else if (winners.length > 1) {
   *     console.log(`Tie between ${winners.map(p => p.name).join(' and ')}!`);
   *   }
   * }
   * ```
   */
  getWinners(): P[] {
    const winnerSeats = this.settings.winners as number[] | undefined;
    if (!winnerSeats) return [];
    return winnerSeats.map(seat => this.getPlayer(seat)).filter((p): p is P => p !== undefined);
  }

  /**
   * Get the original constructor options.
   * Used by snapshot/restore to preserve all options (including custom ones like playerConfigs).
   */
  getConstructorOptions(): Record<string, unknown> {
    return this._constructorOptions;
  }

  /**
   * Set the current player context for "mine" queries
   * @param player - Player object or 1-indexed seat
   */
  setPlayerContext(player: P | number | undefined): void {
    if (player === undefined) {
      this._ctx.player = undefined;
    } else if (typeof player === 'number') {
      this._ctx.player = this.getPlayer(player);
    } else {
      this._ctx.player = player;
    }
  }

  /**
   * Get the current player context
   */
  getPlayerContext(): P | undefined {
    return this._ctx.player as P | undefined;
  }

  /**
   * Add a message to the game log.
   *
   * Messages are stored and can be displayed in the UI to show game history.
   * Supports template substitution with `{{key}}` placeholders.
   *
   * @param text - Message text, optionally with `{{key}}` placeholders
   * @param data - Optional data for template substitution. GameElement and Player
   *               values are automatically converted to their display names. A seat
   *               that cannot see an element reads the nearest container whose name it
   *               can see (the game's name at the top), fixed when the line is written,
   *               so write the line after the move it describes (#1165).
   *
   * @example
   * ```typescript
   * // Simple message
   * this.message('Game started!');
   *
   * // With template substitution
   * this.message('{{player}} played {{card}}', {
   *   player: currentPlayer,
   *   card: playedCard
   * });
   *
   * // In an action
   * Action.create('attack')
   *   .chooseElement('target', { filter: t => t instanceof Piece })
   *   .execute(({ target }, ctx) => {
   *     target.remove();
   *     this.message('{{player}} destroyed {{target}}', {
   *       player: ctx.player,
   *       target
   *     });
   *   })
   * ```
   */
  message(text: string, data?: Record<string, unknown>, options?: MessageOptions): void {
    this.addMessageInternal(text, data, undefined, options?.type);
  }

  /**
   * Add a message that ONLY the given seats may receive.
   *
   * **Almost no game should use this.** `message()` is the log: a shared record
   * of what happened, which every player and spectator can read, and which is
   * what makes a game reviewable and its history meaningful. Reach for
   * `messageTo()` only when the game's rules make a fact genuinely private —
   * an RPG where a character perceives something the others do not, a hidden
   * -role game where a night action must not name its actor. If you are using
   * it to reduce clutter, or because a line "isn't relevant" to other seats,
   * use `message()`: irrelevant is not the same as secret, and a log that
   * omits public events is a log players cannot trust.
   *
   * The audience is enforced on the SERVER. An unaddressed seat never receives
   * the message in its state payload at all — this is not a UI filter, and
   * there is no client-side copy to inspect. Spectators (no seat) see only
   * unaddressed messages.
   *
   * The shell's log itself is always rendered and cannot be turned off; this
   * controls what goes INTO a given seat's copy of it.
   *
   * @param audience - Seat(s) allowed to see this message: a Player, a seat
   *                   number, or an array of either. An empty array addresses
   *                   no one and is refused.
   * @param text - Message text, optionally with `{{key}}` placeholders
   * @param data - Optional data for template substitution, same as `message()`
   *
   * @example
   * ```typescript
   * // Only this character hears it.
   * this.messageTo(ctx.player, 'You hear footsteps to the north.');
   *
   * // Two seats share a private exchange.
   * this.messageTo([thief, victim], '{{thief}} lifts your purse', { thief });
   *
   * // WRONG — this is public information, and every seat should have it.
   * this.messageTo(ctx.player, '{{p}} drew a card', { p: ctx.player });
   * ```
   */
  messageTo(
    audience: P | number | Array<P | number>,
    text: string,
    data?: Record<string, unknown>,
    options?: MessageOptions,
  ): void {
    const seats = this.resolveAudience(audience, `messageTo("${text}")`);
    this.addMessageInternal(text, data, seats, options?.type);
  }

  private addMessageInternal(
    text: string,
    data?: Record<string, unknown>,
    to?: number[],
    type?: string,
  ): void {
    const readings: MessageEntry['readings'] = [];
    for (const seat of to ?? [0, ...this.players.map((p) => p.seat)]) {
      const reading = this.readMessageAs(text, data, seat === 0 ? -1 : seat);
      const same = readings.find((r) => r.text === reading);
      if (same) same.seats.push(seat);
      else readings.push({ text: reading, seats: [seat] });
    }
    this.messages.push({
      text,
      data,
      readings,
      ...(to ? { to } : {}),
      ...(type !== undefined ? { type } : {}),
    });
  }

  /**
   * Cap the message log by dropping its OLDEST entries.
   *
   * `docs/state-size.md` tells a game the log is uncapped and theirs to prune,
   * and a long-running game has to. This is the supported way (#25), and the
   * only safe one: each per-action checkpoint records the log's ABSOLUTE length
   * at its boundary, and the engine tracks how many entries have been evicted,
   * so a restore still names exactly the lines that existed at that boundary.
   *
   * Eviction is FRONT-ONLY, and that is deliberate rather than a limitation.
   * A checkpoint's watermark is a position in a chronological log; removing an
   * entry from the middle moves lines across boundaries that were recorded
   * before the removal, which is the corruption this exists to prevent. Keeping
   * "the most recent N" and "everything after the round that ended" are both
   * front evictions; "only the interesting lines" is not, and there is no way
   * to ask for it here.
   *
   * Splicing `game.messages` by hand is not equivalent and never was — it moves
   * entries past a boundary the checkpoint no longer describes.
   *
   * @param policy.keepLast - Each audience (each seat, and spectators) keeps
   *   its own most recent N lines and is shown no older ones (#1067), so a
   *   seat's log after the cut does not depend on other seats' private lines.
   *   The log drops lines from the front up to the earliest line any audience
   *   still keeps.
   * @param policy.dropWhile - Drop entries from the front while this returns
   *   true. Stops at the first entry it declines, so what remains is always a
   *   suffix of the log.
   *
   * @example
   * ```typescript
   * // A flat cap, at a round boundary in the game's own upkeep:
   * game.pruneMessages({ keepLast: 400 });
   *
   * // Or by age, which is still a front eviction:
   * game.pruneMessages({ dropWhile: (entry) => entry.data?.round as number < currentRound - 2 });
   * ```
   */
  pruneMessages(policy: {
    keepLast?: number;
    dropWhile?: (entry: MessageEntry) => boolean;
  }): void {
    if (policy.keepLast !== undefined) {
      if (!Number.isInteger(policy.keepLast) || policy.keepLast < 0) {
        throw new Error(
          `pruneMessages: keepLast must be a non-negative integer, got ${JSON.stringify(policy.keepLast)}.`,
        );
      }
      this.#keepLastPerAudience(policy.keepLast);
    }
    if (policy.dropWhile) {
      let drop = 0;
      while (drop < this.messages.length && policy.dropWhile(this.messages[drop])) drop++;
      this.#evictFront(drop);
    }
  }

  #keepLastPerAudience(n: number): void {
    let front = this.messageCount;
    for (const key of [0, ...this.players.map((p) => p.seat)]) {
      let from = this.messages.length;
      for (let kept = 0; from > 0 && kept < n; ) {
        if (this.canSeeMessage(this.messages[--from], key === 0 ? null : key)) kept++;
      }
      const shownFrom = Math.max(this._messagesEvicted + from, this._messagesShownFrom.get(key) ?? 0);
      if (shownFrom > this._messagesEvicted) this._messagesShownFrom.set(key, shownFrom);
      front = Math.min(front, shownFrom);
    }
    this.#evictFront(front - this._messagesEvicted);
  }

  #dropCutsAtFront(): void {
    for (const [key, from] of this._messagesShownFrom) {
      if (from <= this._messagesEvicted) this._messagesShownFrom.delete(key);
    }
  }

  #shownTo(seat: number | null | undefined): MessageEntry[] {
    const from = this.#cutIndex(seat);
    return this.messages.filter((m, i) => i >= from && this.canSeeMessage(m, seat));
  }

  #cutIndex(seat: number | null | undefined): number {
    return (this._messagesShownFrom.get(seat ?? 0) ?? this._messagesEvicted) - this._messagesEvicted;
  }

  #evictFront(count: number): void {
    if (count <= 0) return;
    for (let i = 0; i < count; i++) {
      const { to } = this.messages[i];
      if (!to) this._messagesEvictedPublic++;
      else for (const seat of new Set(to)) this._messagesEvictedTo.set(seat, (this._messagesEvictedTo.get(seat) ?? 0) + 1);
    }
    this.messages = this.messages.slice(count);
    this._messagesEvicted += count;
    this.#dropCutsAtFront();
  }

  /**
   * The log's ABSOLUTE length: entries ever written, including those since
   * evicted. This is the watermark a checkpoint records (#25).
   * @internal
   */
  get messageCount(): number {
    return this._messagesEvicted + this.messages.length;
  }

  /**
   * How many entries have been evicted from the front of the log. A restore
   * subtracts this from a checkpoint's watermark to locate the boundary in the
   * log as it stands now.
   * @internal
   */
  get messagesEvicted(): number {
    return this._messagesEvicted;
  }

  /**
   * How many of the lines `seat` may see it no longer receives, evicted or
   * before its `keepLast` cut: the absolute position, among that seat's own
   * lines, of the first one it still receives (#903, #1067). Same audience
   * rule as `canSeeMessage`.
   * @internal
   */
  messageOffsetFor(seat: number | null | undefined): number {
    const cut = this.messages.slice(0, this.#cutIndex(seat)).filter((m) => this.canSeeMessage(m, seat)).length;
    if (seat === null || seat === undefined) return this._messagesEvictedPublic + cut;
    return this._messagesEvictedPublic + (this._messagesEvictedTo.get(seat) ?? 0) + cut;
  }

  #restoreLogEviction(json: LogEviction): void {
    this._messagesEvicted = json.messagesEvicted ?? 0;
    this._messagesEvictedPublic = json.messagesEvictedPublic ?? 0;
    this._messagesEvictedTo = new Map(
      Object.entries(json.messagesEvictedTo ?? {}).map(([seat, n]) => [Number(seat), n] as const),
    );
    this._messagesShownFrom = new Map(
      Object.entries(json.messagesShownFrom ?? {}).map(([key, from]) => [Number(key), Math.min(from, this.messageCount)] as const),
    );
    this.#dropCutsAtFront();
  }

  /**
   * The eviction counts as `toJSON()` writes them, each absent while zero. A
   * checkpoint restore takes these live values over the checkpoint's own (#803).
   * @internal
   */
  get logEviction(): LogEviction {
    return {
      ...(this._messagesEvicted > 0 && { messagesEvicted: this._messagesEvicted }),
      ...(this._messagesEvictedPublic > 0 && { messagesEvictedPublic: this._messagesEvictedPublic }),
      ...(this._messagesEvictedTo.size > 0 && { messagesEvictedTo: Object.fromEntries(this._messagesEvictedTo) }),
      ...(this._messagesShownFrom.size > 0 && { messagesShownFrom: Object.fromEntries(this._messagesShownFrom) }),
    };
  }

  private canSeeMessage(
    message: { to?: number[] },
    seat: number | null | undefined,
  ): boolean {
    if (!message.to) return true;
    if (seat === null || seat === undefined) return false;
    return message.to.includes(seat);
  }

  /**
   * Get formatted messages (with template substitution).
   *
   * @param seat - The seat receiving these messages. Messages addressed to
   *   other seats via `messageTo()` are withheld. Omitting it (or passing
   *   null) is the SPECTATOR view: public messages only. There is deliberately
   *   no "all messages" mode here — the unfiltered log is `this.messages`, and
   *   a caller that wants it should be explicit about reading the truth.
   */
  getFormattedMessages(seat?: number | null): string[] {
    return this.getFormattedMessageEntries(seat).map((m) => m.text);
  }

  /**
   * The same seat-filtered, template-substituted log as
   * {@link getFormattedMessages}, but keeping each line's `type` (#21).
   *
   * This is what `createPlayerView` puts on the wire, so a game's own
   * classification survives the trip to `GameHistory` instead of being
   * flattened away at the last hop.
   */
  getFormattedMessageEntries(seat?: number | null): FormattedMessage[] {
    const key = seat ?? 0;
    return this.#shownTo(seat)
      .map((m) => {
        const text = this.readingFor(m, key);
        return m.type === undefined ? { text } : { text, type: m.type };
      });
  }

  private readingFor(message: MessageEntry, seat: number): string {
    const reading = message.readings?.find((r) => r.seats.includes(seat));
    if (!reading) {
      throw new Error(
        `The game log line "${message.text}" has no text for ${seat === 0 ? 'spectators' : `seat ${seat}`}: it was saved ` +
          `by an older version of the game engine, or this is another seat's copy of the log. Start a new game to clear it.`
      );
    }
    return reading.text;
  }

  private readMessageAs(text: string, data: Record<string, unknown> | undefined, position: number): string {
    const shown = (value: unknown): unknown =>
      isElement(value) ? nameableFor(value, this, position) : Array.isArray(value) ? value.map(shown) : value;
    let processed = text;
    for (const [key, value] of Object.entries(data ?? {})) {
      processed = processed.split(`{{${key}}}`).join(String(shown(value)));
    }
    return processed;
  }

  /**
   * Emit an animation event for UI playback.
   *
   * Animation events are pure data signals -- they do NOT capture mutations
   * or affect game state. The UI layer registers handlers to play them back.
   *
   * @param type - Event type identifier (e.g., 'combat', 'score-item')
   * @param data - Event-specific data payload: plain data, elements and
   *   players. Each seat receives an element as `{ __elementRef: branch }` (in
   *   a world, `{ __elementId }`) naming the element, or for one the seat cannot
   *   see, the outermost container concealing it (#1043). Pass the element, not
   *   `card.id`: a raw id reaches every seat as it is.
   * @param callback - Optional callback to advance truth (convenience).
   *   Runs immediately as normal game code, after the event is buffered. Its
   *   mutations change the game like any other code; they are not recorded
   *   in the event.
   *
   * @example
   * ```typescript
   * // Pure data event
   * game.animate('score', { player: player.name, points: 15 });
   *
   * // With truth-advancing callback
   * game.animate('combat', { attacker: a.id, defender: d.id, damage: 5 }, () => {
   *   defender.hp -= 5;
   *   if (defender.hp <= 0) defender.remove();
   * });
   * ```
   */
  animate(type: string, data: Record<string, unknown>, callback?: () => void): void {
    this.pushAnimationEvent(type, data);
    if (callback) {
      callback();
    }
  }

  /**
   * Emit an animation event that ONLY the given seats may receive.
   *
   * The audience counterpart to {@link messageTo} (#23). `animate()` puts its
   * event in the game-wide buffer, which is serialized into EVERY seat's
   * payload until the dispatch that produced it drains — so a game whose every
   * line is per-seat private had no equivalent channel for animation, and the
   * only defence was keeping the payload deliberately uninformative.
   *
   * As with `messageTo`, the audience is enforced where the payload is built,
   * not in the UI: a non-audience seat's `toJSONForPlayer` carries no trace of
   * the event. The authoritative `toJSON()` keeps it, so it survives a restore
   * with its audience intact.
   *
   * @param audience - Seat(s) allowed to see this event: a Player, a seat
   *   number (from 1; spectators see only `animate()`'s public events), or an
   *   array of either.
   * @param type - Event type identifier, same as `animate()`
   * @param data - Event-specific data payload, encoded as `animate()`'s is
   *
   * @example
   * ```typescript
   * // Only the two combatants see the exchange play out.
   * game.animateTo([attacker, defender], 'combat-exchange', { damage: 3 });
   * ```
   */
  animateTo(
    audience: P | number | Array<P | number>,
    type: string,
    data: Record<string, unknown>,
  ): void {
    const seats = this.resolveAudience(audience, `animateTo("${type}")`);
    if (seats.includes(0)) {
      throw new Error(
        `animateTo("${type}") was given seat 0, but seat 0 is no player: seats start at 1. ` +
          `Spectators see only public events, so use animate() for an event they should see.`,
      );
    }
    this.pushAnimationEvent(type, data, seats);
  }

  private resolveAudience(
    audience: P | number | Array<P | number>,
    what: string,
  ): number[] {
    const list = Array.isArray(audience) ? audience : [audience];
    const seats = list.map((a) => (typeof a === 'number' ? a : a.seat));

    if (seats.length === 0) {
      throw new Error(
        `${what} was given an empty audience — no seat would ever receive it. ` +
          `Pass at least one player/seat, or use the public form if it is not private.`,
      );
    }
    for (const seat of seats) {
      if (!Number.isInteger(seat) || seat < 0) {
        throw new Error(
          `${what} received an invalid seat (${JSON.stringify(seat)}). ` +
            `Pass a Player or a non-negative seat number.`,
        );
      }
    }
    return seats;
  }

  private pushAnimationEvent(eventType: string, data: Record<string, unknown>, to?: number[]): void {
    // Encoded now only to refuse data `toJSON` cannot write inside the action that sent it, where it rolls back.
    encodeValue(data, this._ctx, `animation event "${eventType}"`, 'data');
    this._animationEventSeq++;
    const recipients = to ?? [0, ...this.players.map((player) => player.seat)];
    const seatIds: Record<string, number> = {};
    for (const seat of recipients) {
      const next = (this._animationSeqBySeat.get(seat) ?? 0) + 1;
      this._animationSeqBySeat.set(seat, next);
      seatIds[seat] = next;
    }
    this._animationEvents.push({
      id: this._animationEventSeq,
      type: eventType,
      data,
      ...(to ? { to } : {}),
      seatIds,
    });
  }

  /**
   * Get animation events that have not yet been acknowledged.
   *
   * UI consumers read this to get events to play back. Events remain in the
   * buffer until cleared at the start of the next `performAction()` call.
   *
   * @returns Array of pending animation events (copy - modifications don't affect buffer)
   */
  get pendingAnimationEvents(): AnimationEvent[] {
    return [...this._animationEvents];
  }

  /**
   * Serialize the complete game state
   */
  override toJSON(): ElementJSON & {
    phase: GamePhase;
    isFinished: boolean;
    settings: Record<string, unknown>;
    animationEvents?: AnimationEvent[];
    animationEventSeq?: number;
    /** Each recipient's animation event counter (#489) — see AnimationEvent.seatIds. */
    animationSeqBySeat?: Record<string, number>;
    /** The elements in `game.pile`, when there are any (#655). Never in a seat's view. */
    pile?: ElementJSON[];
  } & LogEviction {
    // Copies, never live references: checkpoints store this as-is, so a shared object would corrupt them (CR-02).
    const base = super.toJSON();
    for (const key of GAME_SELF_SERIALIZED_FIELDS) {
      delete base.attributes[key];
    }

    return {
      ...base,
      phase: this.phase,
      isFinished: this.isFinished(),
      settings: encodeValue(this.settings, this._ctx, this.constructor.name, 'settings') as Record<string, unknown>,
      // Kept even when the buffer is empty, or a restore resets it to 0 and animation ids collide (UNDO-04).
      ...(this._animationEventSeq > 0 && { animationEventSeq: this._animationEventSeq }),
      ...(this._animationSeqBySeat.size > 0 && {
        animationSeqBySeat: Object.fromEntries(this._animationSeqBySeat),
      }),
      ...this.logEviction,
      ...savedPile(this),
      ...(this._animationEvents.length > 0 && {
        animationEvents: this._animationEvents.map((e) => ({
          ...e,
          data: encodeValue(e.data, this._ctx, `animation event "${e.type}"`, 'data') as Record<string, unknown>,
          ...(e.seatIds && { seatIds: { ...e.seatIds } }),
        })),
      }),
    };
  }

  /**
   * Serialize the message log for storage in `GameStateSnapshot.messageLog`.
   *
   * Separate from `toJSON()` on purpose: the log is stored ONCE per snapshot,
   * while the tree is copied into every retained checkpoint. Keeping the two
   * apart is what makes persisted state flat in the log's size instead of
   * multiplying it by `checkpoints.max`.
   *
   * Deep-copies and tags element/player refs inside each entry's `data`
   * (CR-02 — a snapshot must never alias the live array). The matching
   * rehydration happens in `loadSerializedState`, whose closing
   * `resolveElementReferences` pass walks `this.messages` like any other
   * own property.
   *
   * @param forSeat - Audience filter. Supply a seat to get only the lines that
   *   seat is allowed to see; `null` for the spectator view (public lines only).
   *   Omit for the unfiltered truth — the ONLY correct choice for a snapshot
   *   that will be persisted or restored, since a filtered copy silently
   *   destroys other seats' history.
   */
  serializeMessageLog(forSeat?: number | null): MessageEntry[] {
    if (forSeat === undefined) return encodeValue(this.messages, this._ctx, this.constructor.name, 'messages') as MessageEntry[];
    const key = forSeat ?? 0;
    const source = this.#shownTo(forSeat)
      .map((m) => ({ ...m, readings: [{ text: this.readingFor(m, key), seats: [key] }] }));
    const encoded = serializeForSeat(this._ctx, () => encodeValue(source, this._ctx, this.constructor.name, 'messages'));
    return concealRefsForSeat(encoded, this, forSeat ?? -1) as MessageEntry[];
  }

  /**
   * Get the game state from the perspective of a specific player
   * (hides elements that player shouldn't see based on zone visibility)
   * @param player - Player, player seat, or null for spectator view
   * @param idRemap - CR-02 (159): optional out-param. When supplied, populated with
   *   `originalId -> syntheticId` for every fungible hidden-zone child that gets an
   *   anonymized negative id (the `hidden`/`count-only`/`owner`-zone branches below).
   *   Lets a caller that also holds the ORIGINAL (un-redacted) flow state relink an
   *   element-typed flow variable pointing at a now-hidden element to its correct
   *   redacted placeholder instead of losing it — see `relinkFlowValue` in
   *   `flow/engine.ts`. Individually-hidden single elements (the two branches above
   *   this comment) keep their real id already, so they need no remap entry.
   */
  toJSONForPlayer(player: P | number | null, idRemap?: Map<number, number>): SeatViewJSON {
    return this.redactTreeForSeat(serializeForSeat(this._ctx, () => this.toJSON()), player, idRemap);
  }

  /**
   * WHICH SEATS OF THIS AUDIENCE HOLD THE SAME `toJSONForPlayer` TREE
   * (ShufflewickPub #408, widened by #411, regrouped by #413).
   *
   * One string per seat, in the order asked. Seats whose strings are equal are
   * given byte-identical projections, but for their placeholder ids (below);
   * `null` for the whole audience means the
   * tree consults something about a seat that this cannot summarise, so no two
   * seats may be assumed alike.
   *
   * Sharing one serialization under a fan-out removed the repeated pass. It did
   * not make two seats' answers equal, and equal is what a host needs before it
   * can encode a fan-out once: a 500-seat announcement in a public room is 500
   * identical projections, and was 500 separate `JSON.stringify` calls over
   * 18.5 MB, because nothing could say they were identical.
   *
   * ANSWERED FROM WHAT THE TREE DECLARES, NOT BY COMPARING BYTES. Encoding 500
   * bodies to find out they match costs the encoding this exists to remove, so
   * this is one walk over the tree collecting what each element has DECLARED
   * about who may see it, and then one mode per seat per declaration. An
   * element that has declared nothing resolves to `DEFAULT_VISIBILITY` --
   * `mode: 'all'`, no rosters -- and so does every descendant of one, which
   * makes the walk local: no ancestor resolution, no `getEffectiveVisibility`
   * per node.
   *
   * A SIGNATURE RATHER THAN ONE BOOLEAN (#413). #411 answered "does this whole
   * audience agree?", so an audience that did NOT agree fell all the way back
   * to one body per seat -- a room granted to half of 500 seats was two answers
   * sent as 500 encodings and 53 MB. The seats that agree are exactly the seats
   * `redactVisibilityForSeat` writes the same mode for at every declared state,
   * so those modes ARE the key, and a partly granted room is the two bodies it
   * really has.
   *
   * WHY THE SIGNATURE IS COMPLETE, which is the whole of its safety. The mode
   * is the ENTIRETY of what the redaction writes for a seat -- the roster is
   * dropped and the seat is never named (#411) -- and it also decides what
   * `canPlayerSee` answered that seat, since 'all' is written exactly where the
   * answer was yes. An element that declares nothing inherits the nearest
   * declaring ancestor's state, which is already in the signature. So every
   * remaining input the per-seat serializer consults against the seat is
   * refused outright, and refusing is what `null` is for:
   *
   *   an element or zone whose mode is 'owner' unless every asking seat is
   *     granted past it, since ownership is a fact about the element and not
   *     about the state (`redactedVisibilityFor`);
   *   a class withholding attributes from non-owners (`visibleAttributes`,
   *     likewise decided against the viewer's ownership);
   *   a class COMPUTING attributes for the receiving seat (`seatAttributes`,
   *     #269), which is author code handed the seat;
   *   `static playerView`, which is author code handed the seat;
   *   any tutorial progress, which is scoped to the receiving seat (SEC-05);
   *   any `actionTempState` value, which only its own seat receives (#716);
   *   any animation event addressed to an audience (#23), or numbered
   *     differently for two asking seats (#489).
   *
   * EXCEPT THE PLACEHOLDER IDS. A seat shown a card it cannot see knows it by
   * a placeholder id of its own (#715), so two seats with equal strings hold
   * the same projection once those ids are taken out (`sharePlaceholders`),
   * and each is sent its own ids beside it (#1207).
   */
  projectionSignaturesFor(seats: readonly number[]): readonly string[] | null {
    if (this.rootDiffersBySeat(seats)) return null;

    const declared: VisibilityState[] = [];
    const collect = (element: GameElement): boolean => {
      const ElementClass = element.constructor as typeof GameElement;
      if (ElementClass.visibleAttributes !== undefined) return false;
      if (ElementClass.seatAttributes !== undefined) return false;
      if (element._visibility !== undefined) declared.push(element._visibility);
      if (hasZoneVisibility(element)) {
        const zone = element.getZoneVisibility();
        if (zone !== undefined) declared.push(zone);
      }
      return element._t.children.every(collect);
    };
    if (!collect(this)) return null;

    const signatures: string[] = [];
    for (const seat of seats) {
      const spelled: VisibilityMode[] = [];
      for (const state of declared) {
        const mode = redactedVisibilityFor(state, seat);
        if (mode === null) return null;
        spelled.push(mode);
      }
      signatures.push(spelled.join(','));
    }
    return signatures;
  }

  private rootDiffersBySeat(seats: readonly number[]): boolean {
    const GameClass = this.constructor as typeof Game;
    return (
      GameClass.playerView !== undefined ||
      this.tutorialProgress.size > 0 ||
      hasActionTemp(this.settings) ||
      this._animationEvents.some((event) => event.to !== undefined) ||
      this._animationEvents.some((event) => new Set(seats.map((seat) => event.seatIds?.[seat])).size > 1)
    );
  }

  /**
   * The same view, for a whole audience, over ONE serialization of the tree
   * (ShufflewickPub #408).
   *
   * `toJSONForPlayer` is two passes and only the second is about the seat:
   * `toJSON()` writes the tree in full fidelity with no viewer anywhere in it,
   * and `filterElement` then reads that tree and builds one viewer's redacted
   * copy from it. Asking seat by seat repeated the first pass for every member
   * of the audience. Measured on a 500-seat plaza of 200 public stalls (37 KB a
   * view): 213 ms to describe the world to everybody, 181 ms of it in
   * `toJSONForPlayer`, and 148 ms of THAT in the shared serialization -- seven
   * tenths of a fan-out spent recomputing one answer.
   *
   * A BATCH RATHER THAN A CACHE, deliberately. Reusing a serialization across
   * separate calls means claiming nothing changed in between, and `world/
   * contract.ts` retires guessing at mutation as INCORRECT for this engine: a
   * write through an attribute value (`player.at[HEALTH] = x`) changes the tree
   * and trips no setter, so a cache keyed on observed writes would serve stale
   * bytes rather than merely stale-looking ones. One call carrying the whole
   * audience makes the claim structural instead -- there is no await, no
   * dispatch and no bundle callback between the serialization and the last
   * redaction below.
   *
   * THE REDACTION IS NOT SHARED, only the pass underneath it: each seat still
   * gets its own `filterElement` walk, so per-seat secrets stay per-seat and
   * this is a saving for every game rather than only for one with nothing to
   * hide.
   *
   * A game that declares `static playerView` is projected the old way, seat at
   * a time. That hook is author code handed the filtered tree and free to
   * rewrite it in place, and a batch shares every attribute bag it had no
   * reason to redact -- so one seat's rewrite would reach the next seat's view.
   * Nothing the engine can read decides whether a hook writes.
   *
   * `idRemaps`, when given, is `toJSONForPlayer`'s `idRemap` for each player in turn.
   */
  toJSONForPlayers(players: readonly (P | number | null)[], idRemaps?: readonly Map<number, number>[]): SeatViewJSON[] {
    const GameClass = this.constructor as typeof Game;
    if (GameClass.playerView !== undefined) {
      return players.map((player, i) => this.toJSONForPlayer(player, idRemaps?.[i]));
    }
    const fullJson = serializeForSeat(this._ctx, () => this.toJSON());
    return players.map((player, i) => this.redactTreeForSeat(fullJson, player, idRemaps?.[i]));
  }

  private redactTreeForSeat(
    fullJson: ReturnType<Game['toJSON']>,
    player: P | number | null,
    idRemap?: Map<number, number>,
  ): SeatViewJSON {
    const playerSeat = player === null ? null : (typeof player === 'number' ? player : player.seat);
    const visibilityPosition = playerSeat ?? -1;

    const grantedBelowHidden = (element: GameElement, json: ElementJSON, owner: number | undefined): ElementJSON[] =>
      (json.children ?? []).flatMap((childJson, i) => {
        const child = element._t.children[i]!;
        return ownGrantAllows(child, visibilityPosition, viewOwner(child, owner))
          ? [filterElement(childJson, child, owner, true)]
          : grantedBelowHidden(child, childJson, undefined);
      });

    const withOnly = (json: ElementJSON, children: ElementJSON[]): ElementJSON => {
      const { children: _omittedRealChildren, ...rest } = json;
      return children.length > 0 ? { ...rest, children } : rest;
    };

    const placeholderChildren = (json: ElementJSON, element: GameElement, owner: number | undefined): ElementJSON[] => {
      const placeholders: ElementJSON[] = [];
      const nested: ElementJSON[] = [];
      for (const [i, childJson] of (json.children ?? []).entries()) {
        const childElement = element._t.children[i]!;
        if (ownVisibilityAllows(childElement, visibilityPosition, viewOwner(childElement, owner))) {
          placeholders.push(filterElement(childJson, childElement, owner));
          continue;
        }
        nested.push(...grantedBelowHidden(childElement, childJson, undefined));
        const syntheticId = placeholderIdOf(childElement, visibilityPosition);
        idRemap?.set(childElement.id, syntheticId);
        placeholders.push({
          className: childJson.className,
          id: syntheticId,
          attributes: { [HIDDEN_PLACEHOLDER_ATTRIBUTE]: true, ...redactHiddenElementAttrs(childJson.attributes ?? {}, childElement) },
        });
      }
      return [...placeholders, ...nested];
    };

    const filterElement = (json: ElementJSON, element: GameElement, ownerAbove: number | undefined, belowHidden = false): ElementJSON => {
      const visibility = element.getEffectiveVisibility();
      const owner = viewOwner(element, ownerAbove);

      if (visibility.mode === 'count-only' && !ownVisibilityAllows(element, visibilityPosition, owner)) {
        return {
          className: json.className,
          id: json.id,
          attributes: { [HIDDEN_PLACEHOLDER_ATTRIBUTE]: true, ...redactHiddenElementAttrs(json.attributes ?? {}, element) },
          childCount: element._t.children.length,
          visibility: { mode: 'count-only', explicit: true },
        };
      }

      if (!ownVisibilityAllows(element, visibilityPosition, owner)) {
        // Keeps the real id, unlike zone placeholders: FLIP animation needs one stable id across face-down and face-up.
        return {
          className: json.className,
          id: json.id,
          attributes: { [HIDDEN_PLACEHOLDER_ATTRIBUTE]: true, ...redactHiddenElementAttrs(json.attributes ?? {}, element) },
          visibility: { mode: 'hidden', explicit: true },
        };
      }

      // Must run before the zone branches below, which return ownJson early (CR-01).
      const ElementClass = element.constructor as typeof GameElement;
      let ownJson: ElementJSON = json;
      if (json.placeholderToken !== undefined) {
        const { placeholderToken: _token, ...seen } = json;
        ownJson = seen;
      }
      if (ElementClass.visibleAttributes !== undefined) {
        // Not instanceof (bundlers can copy Player) nor a numeric seat (a per-seat board has one too, #149).
        const isOwner = isPlayerElement(element)
          ? element.seat === visibilityPosition
          : owner === visibilityPosition;
        const isRoot = element === this;
        const whitelist = gameAttributeWhitelist(element, isRoot);
        if (!isOwner) {
          const filteredAttrs: Record<string, unknown> = {};
          for (const [key, value] of Object.entries(json.attributes ?? {})) {
            if (
              whitelist.has(key) ||
              isPlayerIdentityAttribute(element, key) ||
              (isRoot && isEngineRootField(key))
            ) {
              filteredAttrs[key] = value;
            }
          }
          // Marks why attributes are missing, so a restored search copy does not read class defaults as facts (#19).
          ownJson = { ...ownJson, attributes: filteredAttrs, redacted: true };
        }
      }

      const seatAttributes = element._seatAttributesFor(playerSeat);
      if (seatAttributes !== undefined && Object.keys(seatAttributes).length > 0) {
        ownJson = { ...ownJson, attributes: { ...(ownJson.attributes ?? {}), ...seatAttributes } };
      }

      if (ownJson.zoneVisibility) {
        ownJson = {
          ...ownJson,
          zoneVisibility: redactVisibilityForSeat(ownJson.zoneVisibility, visibilityPosition),
        };
      }
      if (ownJson.visibility) {
        ownJson = {
          ...ownJson,
          visibility: redactVisibilityForSeat(ownJson.visibility, visibilityPosition),
        };
      }

      const zoneVisibility = hasZoneVisibility(element) ? element.getZoneVisibility() : undefined;

      if (belowHidden && !zoneVisibility) return withOnly(ownJson, grantedBelowHidden(element, json, owner));

      const seatCanSeeZone = zoneVisibility
        ? canPlayerSee(zoneVisibility, visibilityPosition, owner)
        : true;

      if (zoneVisibility && !seatCanSeeZone) {
        if (zoneVisibility.mode === 'hidden') {
          // No children or childCount key at all: even a count would tell an empty hidden zone from a full one.
          const granted = (json.children ?? []).flatMap((childJson, i) => {
            const child = element._t.children[i]!;
            return ownVisibilityAllows(child, visibilityPosition, viewOwner(child, owner))
              ? [filterElement(childJson, child, owner)]
              : grantedBelowHidden(child, childJson, undefined);
          });
          return withOnly(ownJson, granted);
        }
        const hiddenChildren = placeholderChildren(json, element, owner);
        return {
          ...ownJson,
          children: hiddenChildren.length > 0 ? hiddenChildren : undefined,
          childCount: element._t.children.length,
        };
      }

      const filteredChildren: ElementJSON[] = [];
      if (ownJson.children) {
        for (let i = 0; i < ownJson.children.length; i++) {
          const childJson = ownJson.children[i];
          const childElement = element._t.children[i];
          filteredChildren.push(filterElement(childJson, childElement, owner));
        }
      }

      return {
        ...ownJson,
        children: filteredChildren.length > 0 ? filteredChildren : undefined,
      };
    };

    let filteredState = concealRefsForSeat(filterElement(fullJson, this, undefined), this, visibilityPosition);

    const GameClass = this.constructor as typeof Game;
    if (GameClass.playerView) {
      filteredState = GameClass.playerView(filteredState, playerSeat, this);
    }

    // Never add a messages field here: the log is gated at its own boundaries, and SEC-04 leaked from this payload.
    const view = withoutRestoreOnlyFields(filteredState as ReturnType<Game['toJSON']>);

    // The root is visible to all, so tutorialProgress is scoped by hand or every seat sees the others' progress.
    if (view.attributes.tutorialProgress !== undefined) {
      const own = playerSeat === null ? undefined : this.tutorialProgress.get(playerSeat);
      const scoped = own === undefined ? new Map() : new Map([[playerSeat, own]]);
      view.attributes = {
        ...view.attributes,
        tutorialProgress: encodeValue(scoped, this._ctx, this.constructor.name, 'tutorialProgress'),
      };
    }

    view.settings = settingsForSeat(view.settings, playerSeat);

    if (view.animationEvents) {
      const recipient = playerSeat ?? 0;
      const visible = view.animationEvents
        .filter((event) => !event.to || (playerSeat !== null && event.to.includes(playerSeat)))
        .map(({ seatIds, ...event }) => {
          const own = seatIds?.[recipient];
          if (own === undefined) {
            throw new Error(
              `Animation event "${event.type}" has no number for seat ${recipient}, so it cannot be sent to that seat ` +
                `without the game-wide id, which counts every seat's events. The game state was saved by an engine ` +
                `that did not number events per seat: start the game again under this engine.`,
            );
          }
          return { ...event, id: own };
        });
      if (visible.length === 0) delete view.animationEvents;
      else view.animationEvents = visible;
    }

    // Removed after playerView so no hook can put the host's persistence commit back into a view (#527).
    if (PERSIST_KEY in view.attributes || PERSIST_PRIVATE_KEY in view.attributes) {
      const { [PERSIST_KEY]: _public, [PERSIST_PRIVATE_KEY]: _sealed, ...attributes } = view.attributes;
      view.attributes = attributes;
    }

    return view;
  }

  /**
   * Load a serialized state payload (a `game.toJSON()` result) into THIS existing
   * game instance, replacing the element tree, phase, messages, settings and
   * animation buffer with the serialized values. The pile is replaced too: it
   * is part of the state, so a removed element a reference points at is still
   * there (#655), and one the state holds in the tree is not also in the pile.
   *
   * The game's registered actions, flow definition and seeded RNG live on the
   * instance (not in the JSON) and are preserved. This is the authoritative way
   * to adopt a serialized tree without replaying history — used by every
   * state-authoritative restore (runner, bot, scratch copies), so that direct
   * tree mutations (e.g. `Piece.putInto` inside a completed pending action,
   * which is not recorded in actionHistory) survive a snapshot round-trip.
   *
   * It does not run the elements' `afterRestore` hooks: the caller runs
   * `_afterRestoreSubtree()` once it has also put back the sequence, random
   * state and flow, so every hook sees the whole restored game (#1352).
   */
  loadSerializedState(
    json: ReturnType<Game['toJSON']>,
    options?: { animationFloor?: AnimationFloor; messageLog?: MessageEntry[] }
  ): void {
    // The root is the first element created, so a different root id means the tree was minted under another key.
    if (json.id !== this._t.id) {
      throw new Error(
        `This game state was minted under a different element id key: its root element has id ` +
          `${json.id}, and this game numbers its root ${this._t.id}. Elements created after this ` +
          `restore could take ids the state already holds.\n` +
          `  Fix: restore it into a game constructed with the options it was created with, ` +
          `elementIdKey included (a snapshot carries them as gameOptions). A state saved by an ` +
          `engine whose ids were plain creation counts cannot be restored; start that game again.`
      );
    }

    refuseRepeatedId(savedStateIds(this.pile, json), () => 'This game state', 'restore an earlier one, or start the game again');

    stateChanged(this._ctx);
    this.phase = json.phase;
    this.settings = json.settings;

    // Assigned unconditionally: a stale log grafted onto a restored tree is worse than an honestly empty one.
    this.messages = options?.messageLog ?? [];
    this.#restoreLogEviction(json);

    // A checkpoint's counters may be behind the live ones; moving them back drops replayed beats (UNDO-04).
    const jsonWithEvents = json as {
      animationEvents?: AnimationEvent[];
      animationEventSeq?: number;
      animationSeqBySeat?: Record<string, number>;
    };
    const savedBySeat = new Map(
      Object.entries(jsonWithEvents.animationSeqBySeat ?? {}).map(([seat, n]) => [Number(seat), n] as const),
    );
    const floor = options?.animationFloor;
    if (floor !== undefined) {
      this._animationEventSeq = Math.max(jsonWithEvents.animationEventSeq ?? 0, floor.seq);
      for (const [seat, n] of Object.entries(floor.bySeat)) {
        const key = Number(seat);
        savedBySeat.set(key, Math.max(savedBySeat.get(key) ?? 0, n));
      }
      this._animationSeqBySeat = savedBySeat;
      this._animationEvents = (jsonWithEvents.animationEvents ?? []).map((e) => {
        const seatIds: Record<string, number> = {};
        for (const seat of Object.keys(e.seatIds ?? {})) {
          const next = (this._animationSeqBySeat.get(Number(seat)) ?? 0) + 1;
          this._animationSeqBySeat.set(Number(seat), next);
          seatIds[seat] = next;
        }
        return { ...e, id: ++this._animationEventSeq, seatIds };
      });
    } else {
      // Always adopt, even when toJSON omitted them, or a rolled-back action's events survive (#751).
      this._animationEvents = (jsonWithEvents.animationEvents ?? []).map((e) => ({
        ...e,
        ...(e.seatIds && { seatIds: { ...e.seatIds } }),
      }));
      this._animationEventSeq = jsonWithEvents.animationEventSeq ?? 0;
      this._animationSeqBySeat = savedBySeat;
    }

    for (const [container, children] of [[this, json.children], [this.pile, json.pile]] as const) {
      container._t.children = [];
      for (const childJson of children ?? []) {
        const child = GameElement.fromJSON(childJson, this._ctx, this._ctx.classRegistry);
        child._t.parent = container;
        child.game = this;
        container._t.children.push(child);
      }
    }
    const builtFor = this.getConstructorOptions().playerCount;
    if (this.players.length !== builtFor) {
      throw new Error(
        `This game state holds ${this.players.length} players, but this game was built for ${builtFor}. ` +
          `The state is truncated, or belongs to a game with a different player count.\n` +
          `  Fix: restore it into a game constructed with the options it was created with ` +
          `(a snapshot carries them as gameOptions), or start the game again if the state is damaged.`
      );
    }
    this._ctx._elementsById.clear();
    for (const root of [this, this.pile]) {
      forEachInSubtree(root, (element) => this._ctx._elementsById.set(element._t.id, element));
    }

    const unserializable = new Set(
      (this.constructor as typeof GameElement).unserializableAttributes
    );
    // Known, not withheld: otherwise the redaction pass below replaces a live map with a throwing accessor (#139).
    const handledKeys = new Set<string>([
      ...GAME_SELF_SERIALIZED_FIELDS,
      ...persistentMapFields(this),
      ...Object.keys((this.constructor as typeof GameElement).seatAttributes ?? {}),
    ]);
    for (const [key, value] of Object.entries(json.attributes)) {
      if (!unserializable.has(key) && !key.startsWith('_') && !handledKeys.has(key)) {
        Object.assign(this, { [key]: value });
      }
    }

    // The root is rebuilt here, not through fromJSON, so a withheld root field would keep its constructor value.
    if (json.redacted) {
      const whitelist = new Set(
        (this.constructor as typeof GameElement).visibleAttributes ?? []
      );
      GameElement._restoreRedaction(
        this,
        json,
        'game-root',
        (key) => whitelist.has(key) || isEngineRootField(key) || handledKeys.has(key),
      );
    }

    this.resolveElementReferences(this);
    this.pile.resolveElementReferences(this);
    for (const event of this._animationEvents) event.data = decodeValue(event.data, this) as Record<string, unknown>;
  }

  /** Runs `afterRestore` over the tree and the pile; the caller of `loadSerializedState` calls it last, once everything it restores is back (#1352). */
  override _afterRestoreSubtree(): void {
    super._afterRestoreSubtree();
    this.pile._afterRestoreSubtree();
  }
}

// Checked here, not in Game's constructor: a subclass's fields and body run only after that returns (#346).
export function constructGame<G extends Game, O extends GameOptions>(
  GameClass: new (options: O) => G,
  options: O,
): G {
  const game = new GameClass(options);
  const holder = game as unknown as BaselineHolder;
  const baseline = holder[CONSTRUCTION_BASELINE];
  if (!baseline) {
    throw new Error(
      `${GameClass.name}'s constructor returned something other than the game the Game ` +
        `constructor built. A game class must extend Game, call super(options), and not return ` +
        `a different object from its constructor.`,
    );
  }
  delete holder[CONSTRUCTION_BASELINE];
  for (const [name, value] of baseline) {
    if (readDynamicAttribute(game, name) !== value) {
      throw new Error(describeEngineFieldShadow(GameClass.name, name));
    }
  }
  return game;
}
