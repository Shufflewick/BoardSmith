import { normalizeRunOutcome, PLACES_REMEDY, placesProblem, seatList, serializeForSeat, type Game, type MessageEntry, type RunOutcome, type SeatViewJSON } from '../element/game.js';
import { Player } from '../player/player.js';
import type { HistoryEntry } from '../action/types.js';
import type { ElementJSON } from '../element/types.js';
import type { FlowState } from '../flow/types.js';
import type { TutorialStepView } from '../tutorial/types.js';
import { SeededRandom, type RandomState } from '../../utils/random.js';
import { getActiveTutorialStepView } from '../tutorial/gate.js';
import { canSeatAct, availableActionsForSeat } from '../flow/seat-activity.js';

/** The element tree a snapshot or checkpoint holds: the exact `game.toJSON()` payload. */
export type SnapshotTree = ReturnType<Game['toJSON']>;

/**
 * Complete game state snapshot for persistence/transmission.
 *
 * It holds the element tree and the flow state exactly once, in one of two
 * places, and the type admits neither both nor none:
 *
 * - `actionCheckpoints`: a runner that keeps checkpoints refreshes the newest
 *   one (`head`) to the current state on every snapshot, so its tree and flow
 *   state ARE the snapshot's.
 * - `state` and `flowState`: everything else (checkpoints disabled, `createSnapshot`, `createSeatSnapshot`).
 *
 * Read them only through {@link snapshotTree} and {@link snapshotFlowState}.
 */
export type GameStateSnapshot = SnapshotFields & (
  | { state: SnapshotTree; flowState?: FlowState; actionCheckpoints?: never }
  | {
    state?: never;
    flowState?: never;
    /**
     * Per-action checkpoints for undo and debug time travel, as a retained window
     * over action counts (see `ActionCheckpointWindow`). The checkpoint for action
     * count `k` is the latest state observed while `k` actions were recorded,
     * refreshed on every op, though never a pick's (`openPicks`). Undo and rewind
     * restore that entry directly instead of replaying history.
     *
     * The snapshot-wide fields and the action history are read from the
     * enclosing snapshot. Maintained by `GameRunner`, never nested. Its newest
     * checkpoint's tree is the snapshot's tree.
     */
    actionCheckpoints: ActionCheckpointWindow;
  }
);

interface SnapshotFields {
  /** Version for compatibility checking */
  version: number;

  /** Game class name for reconstruction */
  gameType: string;

  /**
   * The game's message log, stored once per snapshot, not inside `state`. Each
   * checkpoint carries an `ActionCheckpoint.messageCount` watermark instead, so
   * undo still drops the lines the undone action wrote.
   *
   * This is the unfiltered log on every persistence path, and must stay that
   * way: a filtered copy would destroy other seats' history on the next restore.
   * Only `createSeatSnapshot`'s redacted clone filters it, through the same
   * `messageTo` audience gate that redacts the tree.
   */
  messageLog?: MessageEntry[];

  /**
   * The seats `game.getWinners()` named when the snapshot was taken: the
   * winners of a finished game, `[]` for a draw or a game still running, or
   * whatever a game that overrides `getWinners()` reports mid-game.
   *
   * A record for hosts that cannot run the game's code (a platform whose rules
   * run in a separate executor), so the snapshot alone states the outcome.
   * `fromSnapshot` does not read it back: the engine keeps asking the game.
   */
  winners: number[];

  /**
   * Whether the game is finished and declared a draw (`game.isDraw()`): a
   * finished game with no winners and no draw is a loss for everyone.
   * Recorded for the same hosts as `winners`, and likewise not read back.
   */
  draw: boolean;

  /**
   * The seats in each finishing place of a finished game (`game.getPlaces()`),
   * best first, tied seats sharing a place; `places[0]` is `winners`.
   * `[]` while the game is running. Recorded for the same hosts as `winners`,
   * and likewise not read back.
   */
  places: number[][];

  /**
   * Optional compact run outcome reported by a finished game (`game.getRunOutcome()`):
   * score, short summary, and/or per-seat scores. Absent while the game runs or
   * when the game reports none. Recorded for the same hosts as `winners`, and
   * likewise not read back.
   */
  outcome?: RunOutcome;

  /**
   * Action history: every action taken and every seat the host closed at a
   * deadline, for undo and replay. Entry `i` is action `actionHistoryBase + i`.
   */
  actionHistory: HistoryEntry[];

  /**
   * How many actions were dropped from the front of `actionHistory`, under a
   * game's `checkpoints: { actionHistory: 'undo' }`. Absent while none were:
   * the history then starts at action 0. Every action index (the checkpoint
   * window, `executeBarrierIndex`, undo targets) counts these too.
   */
  actionHistoryBase?: number;

  /** Random seed for deterministic replay */
  seed?: string;

  /**
   * The host's instant for the op that took this snapshot, epoch ms, so a
   * restore or a bot's search copy reads `game.stepOpenFor()` as that op did.
   * Absent when the host stamped none. The next op's own stamp replaces it.
   */
  now?: number;

  /**
   * The host's instant, epoch ms, at which an offer in the views built with
   * this snapshot goes out of date: the earliest instant a `game.stepOpenFor()`
   * read made while building them answers differently. Absent when no read
   * answered "not yet". The executor sets it once the views are built; a host
   * runs the `reoffer` op then.
   */
  reofferAt?: number;

  /** Element sequence counter (`game._ctx.sequence`) captured at snapshot time.
   *  Restored after the tree is loaded so new-element ids stay aligned between
   *  dev and the executor. Without this, ids drift
   *  on the next created element and can trip the deletion-detector warning. */
  sequence?: number;

  /**
   * Seeded RNG state (`game.getRandomState()`) at snapshot time, restored via
   * `game.setRandomState()` so the next `game.random()` draw matches the live
   * game. Required: a snapshot without it would deal from the seed again, so
   * restoring one is refused.
   */
  randomState: RandomState;

  /** Original constructor options (for full game restoration including custom options like playerConfigs) */
  gameOptions?: Record<string, unknown>;

  /**
   * The action-history length when the most recent `execute()` flow node
   * completed. An undo or rewind to a turn start before it is refused, since it
   * would roll back a committed side effect (scoring, dealing, revealing hidden
   * info). Clamped to the restore point on `fromCheckpoint`. Absent: read as `0`.
   */
  executeBarrierIndex?: number;

  /**
   * Count of restores this timeline has undergone (undo, rewind, host-driven
   * restore). Bumped only by `GameRunner.fromCheckpoint` and
   * `restoreEarlierSnapshot`, and carried through `getSnapshot`/`fromSnapshot`.
   *
   * After a restore every element id captured from the old runner is stale. It is
   * published as `PlayerGameState.restoreEpoch` so clients can drop such state on
   * a `!==` comparison, which also catches a restore that does not move
   * `actionCount` backward.
   *
   * Absent: read as `0`.
   */
  restoreEpoch?: number;

  /**
   * How many times each seat took back its own action in a step that undoes
   * per seat, keyed by seat. Such an undo restores that seat's part alone, so
   * only that seat is told: it is published to seat N as
   * `restoreEpoch + seatRestoreEpochs[N]`. Never reset, so neither sum ever
   * repeats. Absent: no seat has undone this way.
   */
  seatRestoreEpochs?: Record<string, number>;

  /**
   * How many times another seat's undo in a step that undoes per seat changed
   * what each seat (0 for the spectator) sees, keyed by seat. Published to
   * seat N as `PlayerGameState.othersUndoEpoch`. A seat that cannot see the
   * change is not counted, so a secret round stays secret. Never reset.
   * Absent: no such undo yet.
   */
  othersUndoEpochs?: Record<string, number>;

  /**
   * Each seat's own undo in the open simultaneous step that undoes per seat.
   * Server-side state: no seat or bot copy is sent it. Absent when no such step
   * is open.
   */
  seatUndo?: SeatUndoState;

  /**
   * Which game this is: minted when a runner begins a new game, and the same
   * for every snapshot of that game, undo included. Published as
   * `PlayerGameState.gameInstanceId`; see `GameRunner.gameInstanceId`.
   *
   * Absent on a snapshot no runner wrote (a hand-built fixture, an old saved
   * position): `fromSnapshot` then names it a new game.
   */
  gameInstanceId?: string;

  /**
   * `originalId -> syntheticId` remap for fungible hidden-zone children
   * anonymized by `toJSONForPlayer`, so a restore can relink an element-typed
   * flow variable that pointed at a now-hidden element to its redacted
   * placeholder. Present on every redacted snapshot (`createSeatSnapshot`), even
   * when empty, since its presence is what lets a restore relink a missing
   * element to its concealing ancestor. Always absent from `createSnapshot`.
   */
  hiddenIdRemap?: Map<number, number>;
}

/**
 * What one seat's undo takes back in a step that undoes per seat: how the
 * seat stood before one of its actions.
 */
export interface SeatUndoEntry {
  /** The seat's `Player` element as `toJSON()` wrote it, as JSON text. */
  player: string;
  /** The follow-up the seat held, as the flow position stores it. */
  followUp?: unknown;
  /** The absolute log positions of the lines the action wrote to the seat alone. */
  lines: number[];
  /**
   * How each board element a `.seatUndoable()` action changed stood before it,
   * keyed by element id (`root` for the game's own record, `pile` for the
   * removed elements' list): its JSON with its children's ids in place of its
   * children, or `null` for one the action created.
   */
  board?: Record<string, string | null>;
}

/** One seat's undo in a step that undoes per seat. */
export interface SeatUndoStack {
  /** Its actions an undo can take back, oldest first. */
  entries: SeatUndoEntry[];
  /** Why the seat's undo stops where it does, once an action ended its reach. */
  fence?: string;
  /** How the seat stood before the first pick of an action it has not finished. */
  opening?: SeatUndoEntry & { fence?: SeatUndoFence };
}

/**
 * Why an action cannot be taken back on its own: it changed what another seat
 * can see, or (`board`) another seat's action since changed or picked an
 * element its picks changed.
 */
export type SeatUndoFence = 'outside' | 'random' | 'log' | 'animation' | 'board';

/** Every seat's undo in the open step that undoes per seat. */
export interface SeatUndoState {
  /** The action count the step opened at: the stacks belong to that step alone. */
  stepStart: number;
  /** Each seat's undo, keyed by seat. */
  seats: Record<string, SeatUndoStack>;
}

/**
 * How many per-action undo checkpoints a game retains.
 *
 * The newest checkpoint holds the whole element tree and each older one what
 * changed since it. By default a hosted game keeps them only back to the
 * start of the current turn, the oldest point any seat's undo can restore,
 * so its saved size does not grow with the action count. `boardsmith dev` keeps every one, for time travel
 * (`RunnerCheckpointPolicy` in `boardsmith/runtime`).
 *
 * Most games declare nothing. `max` is a hard cap on top of that, for a game
 * whose single turns are long enough to matter:
 *
 * ```ts
 * import type { CheckpointPolicy } from 'boardsmith';
 *
 * export const gameDefinition = {
 *   // ...
 *   checkpoints: { max: 20 } satisfies CheckpointPolicy,
 * };
 * ```
 *
 * A turn longer than `max` actions cannot be undone back to its start: an
 * undo reaching past the retained window is refused (with a message naming
 * the policy) rather than silently replaying or approximating.
 */
export interface CheckpointPolicy {
  /**
   * Maximum checkpoints retained; the oldest are dropped first.
   * Default: no cap beyond the turn-start retention.
   */
  max?: number;
  /**
   * Capture checkpoints at all. `false` disables undo and debug time-travel
   * entirely. Default: `true`.
   */
  enabled?: boolean;
  /**
   * How much of the action history to keep. Default: `'all'`.
   *
   * `'undo'` keeps only what undo reads: the actions from the oldest point any
   * seat's undo may restore, and the one before it, which fences undo there.
   * A step of `.notUndoable()` moves that a seat may repeat without limit then
   * keeps one entry, so the saved game stays a fixed size. Undo is unchanged.
   * The cost: `GameRunner.replay` refuses a history that no longer starts at
   * action 0, and the debug History tab lists only the kept actions. A host
   * keeping full history (`boardsmith dev`) keeps every action anyway.
   */
  actionHistory?: 'all' | 'undo';
}

/** A game's declared undo policy: what undo is allowed to take back. */
export interface UndoPolicy {
  /**
   * Refuse an undo whose span contains a random draw. Default: `false`.
   *
   * Undo restores the RNG position along with the state, so redoing the same
   * action cannot re-roll. Reordering can: undo, take a different action first,
   * then take the drawing action again, and the draw lands on a different
   * generator position. A player alone with unlimited undo can repeat that
   * until the draw suits them.
   *
   * ```ts
   * import type { UndoPolicy } from 'boardsmith';
   *
   * export const gameDefinition = {
   *   // ...
   *   undo: { fenceRandomRewind: true } satisfies UndoPolicy,
   * };
   * ```
   *
   * Set it on any competitive game, above all a persistent world. Each draw then
   * happens exactly once no matter how the actions around it are ordered.
   *
   * Conservative inside a simultaneous step: another seat's draw since your turn
   * began also fences your undo.
   */
  fenceRandomRewind?: boolean;
}

/**
 * What a per-action checkpoint records besides the board, for undo and debug
 * time travel: the state that varies per recorded action. `gameType`, `seed`,
 * `gameOptions`, `version` and the action-history prefix come from the
 * enclosing `GameStateSnapshot` when `GameRunner.fromCheckpoint` restores it.
 *
 * Kept whole on every checkpoint, so reading one (`checkpointAt`) never
 * rebuilds a board.
 */
export interface ActionCheckpoint {
  /** Flow engine position at this checkpoint (if flow is active). */
  flowState?: FlowState;

  /** The seats `game.getWinners()` named at this checkpoint (see `GameStateSnapshot.winners`). */
  winners: number[];

  /** Whether the game was a declared draw at this checkpoint (see `GameStateSnapshot.draw`). */
  draw: boolean;

  /** The finishing places at this checkpoint (see `GameStateSnapshot.places`). */
  places: number[][];

  /** Optional run outcome at this checkpoint (see `GameStateSnapshot.outcome`). */
  outcome?: RunOutcome;

  /** Element sequence counter (`game._ctx.sequence`) at this checkpoint. */
  sequence: number;

  /** Seeded RNG internal state (`game.getRandomState()`) at this checkpoint. */
  randomState: RandomState;

  /**
   * The log's absolute length at this action-count boundary: entries ever
   * written, including any since evicted. `GameRunner.fromCheckpoint` resolves
   * it against how many lines have been evicted, so undo drops the lines the
   * undone action wrote even after the log is pruned (see
   * `GameStateSnapshot.messageLog`).
   */
  messageCount: number;
}

/** A checkpoint holding its whole element tree: the newest in a window, and `OpenPicks.before`. */
export interface HeadCheckpoint extends ActionCheckpoint {
  /** Full element tree state at this action-count boundary (`game.toJSON()`). */
  state: SnapshotTree;
}

/**
 * A checkpoint older than the newest, holding its tree as the change from the
 * next newer checkpoint's tree rather than whole.
 */
export interface OlderCheckpoint extends ActionCheckpoint {
  /** Turns the next newer checkpoint's tree into this checkpoint's. */
  changes: TreeChanges;
  /**
   * SHA-256, in hex, of this checkpoint's tree as `JSON.stringify` writes it.
   * A restore refuses a rebuilt tree that does not match it.
   */
  fingerprint: string;
}

/**
 * One element of a tree as a flat record: its `toJSON()` object with its
 * children's ids in place of its children, and on the game's own record the
 * pile's ids in place of the pile. Keys keep their order, so a rebuilt tree
 * is the same text.
 */
export type ElementRecord = Omit<ElementJSON, 'children'> & { children?: number[]; pile?: number[]; [field: string]: unknown };

/**
 * The records, keyed by element id, that turn one tree into another: each
 * element whose record differs, as the other tree holds it, or `null` for an
 * element the other tree does not hold.
 */
export type TreeChanges = Record<string, ElementRecord | null>;

/**
 * The retained window of per-action checkpoints: a contiguous run of action
 * counts, not the whole history.
 *
 * Only the newest checkpoint (`head`) holds a whole tree. Each older one
 * holds the change from the tree after it, so a saved game is one tree plus
 * what each retained action changed (see `docs/state-size.md`).
 *
 * By default only the current turn is kept, and a game's `checkpoints: { max }`
 * caps it further. `baseIndex` keeps a range pruned by policy distinguishable
 * from one never captured, which need different errors. Read entries through
 * {@link checkpointAt}, never by raw index arithmetic.
 */
export interface ActionCheckpointWindow {
  /** The action count the oldest checkpoint was captured at. */
  baseIndex: number;
  /** Checkpoints for action counts `baseIndex` .. `baseIndex + older.length - 1`, oldest first. */
  older: OlderCheckpoint[];
  /** The checkpoint for action count `baseIndex + older.length`, the newest. */
  head: HeadCheckpoint;
  /**
   * Set while seats have picks open at the newest checkpoint's action count:
   * those seats, and the state just before the first of those picks. It
   * replaces the newest checkpoint once an action is recorded, since each
   * pick refreshes it and undo drops an open action.
   */
  openPicks?: OpenPicks;
}

/** The seats with picks open at an action count, and the state before the first of them (`ActionCheckpointWindow.openPicks`). */
export interface OpenPicks {
  seats: number[];
  before: HeadCheckpoint;
}

/** Why a checkpoint lookup found nothing — the two cases need different errors. */
export type CheckpointAbsence =
  | 'pruned'
  | 'uncaptured';

/**
 * The checkpoint recorded at action count `index`, or the reason there is none.
 *
 * The single sanctioned reader of an `ActionCheckpointWindow`. Callers that
 * surface a failure must distinguish the two absences: "you undid past the
 * retained window" is a policy outcome the author can change, while "no
 * checkpoint was ever captured here" is a bug or a disabled-checkpoints game.
 */
export function checkpointAt(
  window: ActionCheckpointWindow | undefined,
  index: number,
): { checkpoint: ActionCheckpoint } | { checkpoint: null; absence: CheckpointAbsence } {
  if (!window) {
    return { checkpoint: null, absence: 'uncaptured' };
  }
  if (index < window.baseIndex) {
    return { checkpoint: null, absence: 'pruned' };
  }
  const offset = index - window.baseIndex;
  const entry = offset === window.older.length ? window.head : window.older[offset];
  if (!entry) {
    return { checkpoint: null, absence: 'uncaptured' };
  }
  return { checkpoint: entry };
}

/** How many checkpoints a window retains (0 when absent). */
export function checkpointCount(window: ActionCheckpointWindow | undefined): number {
  return window ? window.older.length + 1 : 0;
}

/**
 * Per-player view of the game state
 */
export interface PlayerStateView {
  /** Player position */
  player: number;

  /** Filtered state (hidden elements obscured): the game root as `toJSONForPlayer` writes it */
  state: SeatViewJSON;

  /** Flow state relevant to this player */
  flowState?: {
    awaitingInput: boolean;
    isMyTurn: boolean;
    /** Empty when this player cannot act. */
    availableActions: string[];
  };

  /** Messages visible to this player */
  messages: Array<{ text: string; data?: Record<string, unknown> }>;

  /**
   * How many lines this player could see have been evicted from the front of
   * the log (`game.pruneMessages`): `messages[i]` is this seat's line number
   * `messageOffset + i`. Counts only its own lines, never other seats' private
   * ones. Absent while zero.
   */
  messageOffset?: number;

  /** Game phase */
  phase: string;

  /** Is game complete? */
  complete: boolean;

  /** Winners (if game is complete) */
  winners?: number[];

  /**
   * Static action metadata for the player's available actions. Set by the
   * executor, not by `createPlayerView`.
   */
  actionMetadata?: Record<string, unknown>;

  /**
   * Active tutorial step for this seat. `undefined` when no tutorial is running
   * for it. Mirrors `PlayerGameState.tutorial`.
   */
  tutorial?: TutorialStepView;

  /**
   * Why each disabled action is disabled, for this seat.
   *
   * Maps action name to a human-readable reason, from the action's own
   * `.disabled(ctx)` rule or the active tutorial step's gate. `undefined` when
   * nothing is disabled. Mirrors `PlayerGameState.disabledActions`.
   */
  disabledActions?: Record<string, string>;
}

// Written for the seat, so an element the flow holds in the pile is withheld (#655).
function flowStateFor(game: Game, forSeat: number | null | undefined): FlowState | undefined {
  return (forSeat === undefined ? game.getFlowState() : serializeForSeat(game._ctx, () => game.getFlowState())) ?? undefined;
}

// A seat's clone gets its own seed: the game's seed and position would reveal every future draw (#776).
function snapshotRandom(game: Game, seat: { reseed: string } | undefined): Pick<GameStateSnapshot, 'randomState' | 'gameOptions'> {
  if (seat === undefined) return { randomState: game.getRandomState(), gameOptions: game.getConstructorOptions() };
  return { randomState: new SeededRandom(seat.reseed).getState(), gameOptions: { ...game.getConstructorOptions(), seed: seat.reseed } };
}

function outcomeOf(game: Game): Pick<GameStateSnapshot, 'winners' | 'draw' | 'places' | 'outcome'> {
  const winners = game.getWinners().map((p) => p.seat);
  const draw = game.isFinished() && game.isDraw();
  if (draw && winners.length > 0) {
    throw new Error(
      `The game declares a draw (isDraw() is true) but getWinners() names ` +
        `${winners.length === 1 ? `seat ${winners[0]} as a winner` : `seats ${winners.join(', ')} as winners`}. ` +
        `A draw has no winners: return [] from getWinners() for a draw, or false from isDraw() when someone won.`,
    );
  }
  const finished = game.isFinished() || game.getFlowState()?.complete === true;
  const outcome = finished
    ? normalizeRunOutcome(game.getRunOutcome(), game.players.map((p) => p.seat), 'getRunOutcome()')
    : undefined;
  return { winners, draw, places: placesOf(game, winners), ...(outcome !== undefined ? { outcome } : {}) };
}

function placesOf(game: Game, winners: number[]): number[][] {
  const places = game.getPlaces().map((group) => group.map((p) => p.seat));
  if (places.length === 0) return places;
  const problem = placesProblem(places, game.players.map((p) => p.seat));
  if (problem) throw new Error(`getPlaces() returned places ${problem}. ${PLACES_REMEDY}`);
  const first = places[0];
  if (winners.length === 0 && places.length > 1) {
    throw new Error(
      `getWinners() names no winner, so every seat shares one place, but getPlaces() puts ` +
        `${seatList(first)} in first place. Name ${first.length === 1 ? 'that seat' : 'those seats'} ` +
        `as the winners, or put every seat in one place.`,
    );
  }
  if (winners.length > 0 && (first.length !== winners.length || first.some((seat) => !winners.includes(seat)))) {
    throw new Error(
      `getWinners() names ${seatList(winners)} as the winners, but getPlaces() puts ${seatList(first)} ` +
        `in first place. The winners are exactly the seats in first place.`,
    );
  }
  return places;
}

export function actionCountOf(snapshot: Pick<GameStateSnapshot, 'actionHistory' | 'actionHistoryBase'>): number {
  return (snapshot.actionHistoryBase ?? 0) + snapshot.actionHistory.length;
}

function snapshotFields(
  game: Game,
  gameType: string,
  actionHistory: HistoryEntry[],
  seed: string | undefined,
  opts: { forSeat?: number | null; reseed: string } | undefined,
): SnapshotFields {
  return {
    version: 1,
    gameType,
    // Same audience gate as the tree: the full log for restore, and only the seat's lines in a bot's clone.
    messageLog: game.serializeMessageLog(opts?.forSeat),
    ...outcomeOf(game),
    actionHistory: [...actionHistory],
    seed,
    ...(game._hostNow !== undefined && { now: game._hostNow }),
    sequence: game._ctx.sequence,
    ...snapshotRandom(game, opts),
  };
}

/**
 * Create a complete game state snapshot, carrying its tree as `state`: the
 * unfiltered authoritative truth (GameRunner and every persistence path).
 */
export function createSnapshot(
  game: Game,
  gameType: string,
  actionHistory: HistoryEntry[] = [],
  seed?: string,
): GameStateSnapshot {
  return { ...snapshotFields(game, gameType, actionHistory, seed, undefined), flowState: flowStateFor(game, undefined), state: game.toJSON() };
}

/**
 * A snapshot redacted for one seat: what that seat may see and nothing else.
 * It carries no action history, which would name hidden elements by their real place.
 */
export type SeatSnapshot = Omit<SnapshotFields, 'actionHistory' | 'actionHistoryBase'> & { actionHistory: []; state: SnapshotTree; flowState?: FlowState };

/**
 * Create a redacted clone of the game for `seat.forSeat` (`null` for the
 * spectator: public information only), the MCTS bot's search sandbox.
 * Reuses `toJSONForPlayer`'s redaction. `seat.reseed` is the clone's own
 * random seed, so its draws reveal nothing of the game's own.
 */
export function createSeatSnapshot(
  game: Game,
  gameType: string,
  seed: string | undefined,
  seat: { forSeat: number | null; reseed: string },
): SeatSnapshot {
  const copySeat = game._ctx._searchCopySeat;
  if (copySeat !== undefined) {
    if (copySeat !== seat.forSeat) {
      throw new Error(
        `A search copy holds only seat ${copySeat}'s view, so it cannot give ${seat.forSeat === null ? 'the spectator' : `seat ${seat.forSeat}`} theirs. ` +
          'Take that view from the game the copy was made from.',
      );
    }
    // Already redacted: redacting again would rerun the game's playerView and drop each animation event's seat numbers (#1943).
    return {
      ...snapshotFields(game, gameType, [], seed, { reseed: seat.reseed }),
      flowState: flowStateFor(game, undefined),
      actionHistory: [],
      state: game.toJSON(),
      hiddenIdRemap: new Map(),
    };
  }
  const hiddenIdRemap = new Map<number, number>();
  return {
    ...snapshotFields(game, gameType, [], seed, seat),
    flowState: flowStateFor(game, seat.forSeat),
    actionHistory: [],
    state: game.toJSONForPlayer(seat.forSeat, hiddenIdRemap),
    hiddenIdRemap,
  };
}

export function createRunnerSnapshot(
  game: Game,
  gameType: string,
  actionHistory: HistoryEntry[],
  seed: string | undefined,
  checkpoints: ActionCheckpointWindow | undefined,
): GameStateSnapshot {
  if (checkpoints === undefined) return createSnapshot(game, gameType, actionHistory, seed);
  return { ...snapshotFields(game, gameType, actionHistory, seed, undefined), actionCheckpoints: checkpoints };
}

/**
 * The element tree `snapshot` holds; the one way to read it.
 *
 * Throws a readable error for a snapshot an older engine wrote (the tree twice,
 * or a whole tree in every checkpoint) or one with no tree at all, rather
 * than restoring a guess.
 */
export function snapshotTree(snapshot: GameStateSnapshot): SnapshotTree {
  return currentState(snapshot).state;
}

/** The flow state `snapshot` holds; the one way to read it. Throws as {@link snapshotTree} does. */
export function snapshotFlowState(snapshot: GameStateSnapshot): FlowState | undefined {
  return currentState(snapshot).flowState;
}

// The snapshot itself, or the newest checkpoint when it has checkpoints: whichever holds the current tree and flow state.
function currentState(snapshot: GameStateSnapshot): { state: SnapshotTree; flowState?: FlowState } {
  const window = snapshot.actionCheckpoints;
  if (snapshot.state !== undefined) {
    if (window !== undefined) {
      throw new Error(
        'This saved game was written by an older version of BoardSmith, which stored the board twice, ' +
        'and this version cannot load it. Load it with the build of the game it was saved with, or start a new game.',
      );
    }
    return snapshot;
  }
  if (window !== undefined && 'entries' in window) {
    throw new Error(
      'This saved game was written by an older version of BoardSmith, which stored a whole board for every undo step, ' +
      'and this version cannot load it. Load it with the build of the game it was saved with, or start a new game.',
    );
  }
  if (window?.head === undefined) {
    throw new Error('This saved game holds no element tree (no board state and no checkpoint), so it cannot be loaded.');
  }
  return window.head;
}

/**
 * Capture the game's per-action checkpoint, with its whole tree, for undo and
 * debug time travel.
 *
 * Captures only the per-action state; the snapshot-wide fields and the
 * action history are read from the enclosing snapshot by
 * `GameRunner.fromCheckpoint`. Once a newer checkpoint is captured, the window
 * keeps only what changed (`OlderCheckpoint`); see `docs/state-size.md`.
 */
export function createActionCheckpoint(game: Game): HeadCheckpoint {
  const flowState = game.getFlowState();

  return {
    state: game.toJSON(),
    flowState: flowState ?? undefined,
    ...outcomeOf(game),
    sequence: game._ctx.sequence,
    randomState: game.getRandomState(),
    // Absolute count of entries ever written, so undo can still drop an action's lines after the log is pruned.
    messageCount: game.messageCount,
  };
}

/**
 * Create a player-specific view of the game state
 */
export function createPlayerView(
  game: Game,
  playerPosition: number
): PlayerStateView {
  return createPlayerViews(game, [playerPosition])[0]!;
}

export function createPlayerViews(game: Game, seats: readonly number[]): PlayerStateView[] {
  const flowState = game.getFlowState();
  const trees = game.toJSONForPlayers(seats);
  return seats.map((playerPosition, i) => {
    const tutorial = playerPosition > 0
      ? getActiveTutorialStepView(game, playerPosition)
      : undefined;
    const disabledActions = playerPosition > 0
      ? game.getDisabledActions(playerPosition)
      : undefined;
    const messageOffset = game.messageOffsetFor(playerPosition);

    return {
      player: playerPosition,
      state: trees[i]!,
      flowState: flowState ? {
        awaitingInput: flowState.awaitingInput,
        isMyTurn: canSeatAct(flowState, playerPosition),
        availableActions: availableActionsForSeat(flowState, playerPosition),
      } : undefined,
      // This is the wire payload, so other seats' messageTo lines must be withheld here, not in the UI.
      messages: game.getFormattedMessageEntries(playerPosition),
      ...(messageOffset > 0 && { messageOffset }),
      phase: game.phase,
      complete: flowState?.complete ?? false,
      winners: flowState?.complete ? game.getWinners().map(p => p.seat) : undefined,
      ...(tutorial !== undefined ? { tutorial } : {}),
      ...(disabledActions !== undefined && Object.keys(disabledActions).length > 0 ? { disabledActions } : {}),
    };
  });
}

export function createAllPlayerViews(game: Game): PlayerStateView[] {
  return createPlayerViews(game, [...game.all(Player)].map((p) => p.seat));
}
