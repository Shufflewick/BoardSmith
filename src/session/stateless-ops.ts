import type { Game, GameClass, GameTutorial, RunOutcome, TutorialChoice, TutorialDefinition, TutorialOutcome, TutorialScriptedMove, Annotation, ElementRef, FlowState, FollowUpOffer, PendingExternalWork } from '../engine/index.js';
import type { ExternalRefusal } from '../engine/flow/external-result.js';
import type { ExternalWork } from '../engine/flow/types.js';
import { refuseUnlistedWork } from './external-report.js';
import type { BotMove, BotStrategy } from '../bot/types.js';
import type { DebugEdit, HistoryEntry } from '../engine/action/types.js';
import { ErrorCode, type ChoiceWithRefs, type MultiSelectBounds, type OrderedListBounds, type ValidElement } from '../types/protocol.js';
import { canSeatAct, availableActionsForSeat, flowBoundaryKey, PlayerFacingError, toPublicFlowState } from '../engine/index.js';
import { withDevDetail } from '../engine/action/rules-error.js';
import { dueSeatOffers, describeRefused } from '../engine/flow/seat-activity.js';
import { gameStatus } from './game-status.js';
import { measureSnapshotSize, type SnapshotSizeMeasurement } from '../engine/utils/snapshot-size.js';
import type { BoundaryKeyState } from '../engine/index.js';
import type { HeatmapEntry, SerializedFlowDebugInfo, SeatPendingAction, WarningEntry } from './types.js';
import { autoAdvanceTutorial, exitTutorial } from '../engine/tutorial/progress.js';
import { tutorialOutcome } from '../engine/tutorial/lesson.js';
import { startTutorialMode, scriptedTutorialMove, tutorialToPlay, type ChosenTutorial } from '../engine/tutorial/start.js';
import type { DebugEditable, GameElement } from '../engine/element/game-element.js';
import { isRecord } from '../utils/is-record.js';
import {
  GameRunner,
  type GameStateSnapshot,
  type CheckpointPolicy,
  type RunnerCheckpointPolicy,
  type UndoPolicy,
} from '../runtime/index.js';
import { restoreEarlierSnapshot, describeCheckpointAbsence } from '../runtime/runner.js';
import { debugEditableOf } from '../runtime/debug-edit.js';
import type { RandomnessPolicy } from '../engine/element/game.js';
import { snapshotFlowState, snapshotTree } from '../engine/utils/index.js';
import { createBot, parseBotLevel } from '../bot/index.js';
import { searchSeat } from '../bot/seat-move.js';
import { searchPositionForSeat, type SearchPosition } from '../bot/search-position.js';
import { suggestion } from './bot-position.js';
import { describeMoveForHint, describeMoveForNarration, DEST_KEYS } from './move-summary.js';
import { shipsBot } from './capabilities.js';
import { PERSIST_KEY, PERSIST_PRIVATE_KEY, type PersistCommit } from '../persistence/persistence.js';
import { PickHandler } from './pick-handler.js';
import { picksFromSeat } from '../engine/element/seat-placeholders.js';
import { missingFieldMessage } from './parse-executor-op.js';
import { restorePolicies, runnerFromSnapshot as restoreRunner, withHostState } from './runner-from-snapshot.js';
import { declaredGameOptionsOf } from './game-option-selection.js';
import { setUpScenario, type GameScenarios } from './scenarios.js';
import {
  offerFollowUp,
  buildPlayerState,
  buildPlayerStates,
  computeElementDiff,
  type ElementChanges,
  serializeFlowDebugInfo,
  undoRefusal,
  decideUndo,
  debuggingOffMessage,
  pendingActionForSeat,
  type SeatView,
} from './utils.js';

/**
 * The staleness token a submission carries: the identity of the flow position
 * the submission was composed against ({@link flowBoundaryKey}).
 * Specification: `docs/simultaneous-and-interrupt-semantics.md`.
 *
 * Required: an optional token would let a submission that names no round land
 * in whichever round the game is in when it arrives. An absent key is
 * refused, never defaulted.
 *
 * The engine minted this value (it goes out on every broadcast as
 * `meta.turnBoundary.key`) and is handed it back. It is compared for equality
 * and nothing else, never parsed. It can only reject: `canPlayerAct`,
 * `dueSeats` and the game's conditions remain the sole authorities on
 * legality, so a correct key buys nothing.
 */
export interface BoundaryStamped {
  boundaryKey: string;
}

/**
 * The ops a platform executor runs: everything a deployed game needs, and
 * nothing that only `boardsmith dev` sends. A platform receives these over a
 * wire and validates them with {@link parseExecutorOp}.
 */
export type ExecutorOp =
  // Tutorial mode is fixed at creation, so no op enters or leaves it later.
  | { type: 'start'; tutorial?: TutorialChoice }
  | ({
      type: 'action';
      actionName: string;
      player: number;
      args: Record<string, unknown>;
    } & BoundaryStamped)
  // Only a host composes it, stamped with its timer's boundary so a round a human already closed refuses it as stale.
  | ({
      type: 'expireSeat';
      player: number;
      idleAction: string;
      args: Record<string, unknown>;
    } & BoundaryStamped)
  | ({
      type: 'selectionStep';
      player: number;
      selectionName: string;
      /**
       * The choice for this selection: any value but `undefined`, which a JSON
       * hop would drop. `null` skips an optional selection.
       */
      value: {} | null;
      actionName?: string;
      initialArgs?: Record<string, unknown>;
    } & BoundaryStamped)
  | {
      type: 'resolveChoices';
      actionName: string;
      player: number;
      selectionName: string;
      args: Record<string, unknown>;
    }
  | { type: 'cancelAction'; player: number }
  | { type: 'undo'; player: number }
  | { type: 'reoffer' }
  // Ends the game: a tutorial game is played for its tutorial.
  | { type: 'exitTutorial'; player: number }
  | { type: 'botSuggest'; seats: Array<{ seat: number; level?: string }> }
  // The due seat's position goes to another machine to search; its move comes back as an action op.
  | { type: 'botPosition'; seats: number[] }
  // The external-result ops: a host checks and applies reports, or computes the result itself, for the work status.external names.
  | { type: 'externalCheck'; id: string; report: {} | null }
  | { type: 'externalApply'; id: string; report: {} | null }
  | { type: 'externalAdvance'; id: string };

/**
 * The ops only `boardsmith dev` sends. `executeOp` runs them: the debug ops
 * need `hostOptions.debug`, and the teaching ops are refused when
 * `hostOptions.teachingDisabled` is set. A platform executor does not accept
 * them ({@link parseExecutorOp} refuses every one).
 */
export type DevOp =
  | { type: 'debugHistory' }
  | { type: 'debugStateAt'; actionIndex: number; player: number }
  | { type: 'debugStateDiff'; fromIndex: number; toIndex: number; player: number }
  | { type: 'debugActionTraces'; player: number }
  | { type: 'debugFlowState'; player: number }
  | { type: 'debugCustomData'; player: number }
  | { type: 'debugRewind'; actionIndex: number }
  | { type: 'debugReorder'; cardId: number; targetIndex: number }
  | { type: 'debugTransfer'; cardId: number; targetDeckId: number; position: 'first' | 'last' }
  | { type: 'debugShuffle'; deckId: number }
  // The value comes off the wire unchecked; the edit refuses one the attribute cannot hold.
  | { type: 'debugSetAttribute'; elementId: number; attribute: string; value: unknown }
  | { type: 'debugEditOptions' }
  | { type: 'debugSaveState' }
  // A state the designer loads from a file, checked before it replaces the game in play.
  | { type: 'debugLoadState'; state: unknown }
  | { type: 'debugDeckView' }
  | { type: 'debugDeckViewAt'; actionIndex: number }
  | { type: 'restoreEarlier'; snapshot: unknown }
  | { type: 'hint'; seat: number }
  | { type: 'heatmapToggle'; seat: number; visible: boolean };

/**
 * The lifecycle ops `SnapshotSessionHost.handleOp` handles itself. They need
 * the host's broadcast adapter, its bot pump or a cancellable async lifetime,
 * none of which the stateless executor has, so `executeOp` does not accept
 * them.
 */
export type HostOp =
  | { type: 'demoStart'; delay?: number }
  | { type: 'demoStop' }
  | { type: 'demoControl'; control: 'pause' | 'play' | 'step' | 'back'; delay?: number }
  // Carries no level on purpose: the setBotSeats roster is the one statement of bot levels, and a second could disagree.
  | { type: 'convertSeatToBot'; seat: number };

/** Every op a `SnapshotSessionHost` accepts through `handleOp`. */
export type Op = ExecutorOp | DevOp | HostOp;

/**
 * The op of type `T`. Functions that answer each op with its own result take
 * their op as this rather than as a type parameter of the op itself, so `T` is
 * inferred from the op's `type` and an object literal is still checked for
 * fields its op does not declare.
 */
export type OpOfType<T extends Op['type']> = { [K in T]: Extract<Op, { type: K }> }[T];

/** The ops `executeOp` runs: every op except the host's own lifecycle ops. */
export type ExecutableOp = ExecutorOp | DevOp;

/** The op types that carry a player's intent, and therefore a boundary key. */
export type SubmissionOpType = Extract<ExecutorOp, BoundaryStamped>['type'];

const SUBMISSION_OP_TYPE_MAP: Record<SubmissionOpType, true> = {
  action: true,
  selectionStep: true,
  expireSeat: true,
};

/**
 * Whether `op` ends a seat's part of the open step, by its own action or by
 * the host closing it at a deadline. A host treats both the same way after the
 * op runs: the seat's half-made picks are dropped, its hint cleared, and the
 * bot seats asked whether the step is now theirs.
 */
export function closesSeat(op: Op): op is Extract<Op, { type: 'action' | 'expireSeat' }> {
  return op.type === 'action' || op.type === 'expireSeat';
}
export const SUBMISSION_OP_TYPES: ReadonlySet<Op['type']> = new Set(
  Object.keys(SUBMISSION_OP_TYPE_MAP) as SubmissionOpType[],
);

/** Every debug op: the op types whose name starts with `debug`. */
export type DebugOpType = Extract<Op['type'], `debug${string}`>;

interface DebugOpContext {
  def: RunnerDef;
  gameOptions: { playerCount: number; [key: string]: unknown };
  snap: GameStateSnapshot;
  pendingState: Record<string, unknown> | null;
}

// One handler per debug op: an unlisted op is a compile error, so none slips past the debug gate (#481) or goes unrun.
const DEBUG_OP_HANDLERS: { [T in DebugOpType]: (ctx: DebugOpContext, op: OpOfType<T>) => OpResultFor<T> } = {
  debugHistory: ({ def, gameOptions, snap }) => handleDebugHistory(def, gameOptions, snap),
  debugStateAt: ({ def, gameOptions, snap }, op) => handleDebugStateAt(def, gameOptions, snap, op),
  debugStateDiff: ({ def, gameOptions, snap }, op) => handleDebugStateDiff(def, gameOptions, snap, op),
  debugActionTraces: ({ def, gameOptions, snap }, op) => handleDebugActionTraces(def, gameOptions, snap, op),
  debugFlowState: ({ def, gameOptions, snap, pendingState }, op) => handleDebugFlowState(def, gameOptions, snap, pendingState, op),
  debugCustomData: ({ def, gameOptions, snap }, op) => handleDebugCustomData(def, gameOptions, snap, op),
  debugRewind: ({ def, gameOptions, snap }, op) => handleDebugRewind(def, gameOptions, snap, op),
  debugReorder: ({ def, gameOptions, snap }, op) =>
    handleDebugEdit(def, gameOptions, snap, { type: 'reorder', elementId: op.cardId, targetIndex: op.targetIndex }),
  debugTransfer: ({ def, gameOptions, snap }, op) =>
    handleDebugEdit(def, gameOptions, snap, { type: 'move', elementId: op.cardId, destinationId: op.targetDeckId, position: op.position }),
  debugShuffle: ({ def, gameOptions, snap }, op) => handleDebugEdit(def, gameOptions, snap, { type: 'shuffle', spaceId: op.deckId }),
  debugSetAttribute: ({ def, gameOptions, snap }, op) => handleDebugSetAttribute(def, gameOptions, snap, op),
  debugEditOptions: ({ def, gameOptions, snap }) => handleDebugEditOptions(def, gameOptions, snap),
  debugSaveState: ({ def, gameOptions, snap }) => handleDebugSaveState(def, gameOptions, snap),
  debugLoadState: ({ def, gameOptions }, op) => handleDebugLoadState(def, gameOptions, op),
  debugDeckView: ({ def, gameOptions, snap }) => handleDebugDeckView(def, gameOptions, snap),
  debugDeckViewAt: ({ def, gameOptions, snap }, op) => handleDebugDeckViewAt(def, gameOptions, snap, op),
};
export const DEBUG_OP_TYPES: ReadonlySet<Op['type']> = new Set(Object.keys(DEBUG_OP_HANDLERS) as DebugOpType[]);

/**
 * The ops that report without changing the game: a choices query, the
 * read-only debug ops, and a bot's search. A host runs them without
 * applying, publishing or persisting anything.
 */
const READ_ONLY_OP_TYPE_MAP = {
  resolveChoices: true,
  debugHistory: true,
  debugStateAt: true,
  debugStateDiff: true,
  debugActionTraces: true,
  debugFlowState: true,
  debugCustomData: true,
  debugEditOptions: true,
  debugSaveState: true,
  debugDeckView: true,
  debugDeckViewAt: true,
  botSuggest: true,
  botPosition: true,
  externalCheck: true,
} as const satisfies Partial<Record<Op['type'], true>>;
export type ReadOnlyOpType = keyof typeof READ_ONLY_OP_TYPE_MAP;
export const READ_ONLY_OP_TYPES: ReadonlySet<Op['type']> = new Set(Object.keys(READ_ONLY_OP_TYPE_MAP) as ReadOnlyOpType[]);

/** Whether `op` reports without changing the game ({@link ReadOnlyOpType}). */
export function isReadOnlyOp(op: Op): op is Extract<Op, { type: ReadOnlyOpType }> {
  return READ_ONLY_OP_TYPES.has(op.type);
}

/** Where a refusal came from: the game's own rules, the executor, or the op itself. */
export type OpFailureCategory = 'bundle' | 'executor' | 'protocol';

/**
 * Every refused op, whatever its type. A refusal changed nothing, so it
 * carries no state: the caller keeps the state it already holds.
 */
export interface OpFailure {
  success: false;
  error: string;
  /**
   * Structured error code. A failure forwarded from the runner or the pick
   * handler carries the code they gave (e.g. NOT_YOUR_TURN, ENGINE_ERROR,
   * CHOICES_EVALUATION_ERROR for a pick's refusal), and a code is never invented
   * for one that gave none. The engine's own protocol refusals carry their own
   * code (STALE_SUBMISSION), and an op that crashed carries ENGINE_ERROR.
   */
  errorCode?: ErrorCode;
  category: OpFailureCategory;
}

/**
 * The engine's authoritative answer to "whose move is it, and in which turn?",
 * carried on every broadcast's `meta`.
 *
 * **A consumer must never reconstruct this from a player view.** Each per-seat
 * view carries its own cut of the flow state, holding only that seat's
 * available actions, so `playerViews[0].flowState` is seat 1's view of the
 * turn, not the game's. Read `meta`. Likewise, never derive "who is up" from
 * `flowState.currentPlayer`: it is `undefined` for the entire life of a
 * simultaneous step.
 */
export interface TurnBoundary {
  /**
   * The identity of the turn or round this broadcast belongs to.
   *
   * **Compared for equality only.** Two different keys tell you the round
   * moved, never which came first. A consumer that needs ordering keeps its own
   * counter and advances it when this value changes.
   *
   * A re-broadcast (a heatmap toggle, a demo frame, a reconnect) republishes
   * the key unchanged and must not re-stamp a round clock or re-notify a seat.
   * The same seats are due on both sides of a 2-seat simultaneous round
   * boundary, so no comparison of `dueSeats` can substitute for this.
   */
  key: string;
  /**
   * The seats that owe a move right now, in canonical order. Empty in a
   * finished game.
   */
  dueSeats: number[];
  /**
   * Present when the open step is declared `timed: true` on
   * `actionStep`/`simultaneousActionStep`. Absent when it is not, and in a
   * finished game.
   *
   * The step says nothing about how long it stays open: the host times it with
   * the table's time per turn, on its own clock. It is republished unchanged
   * on every broadcast inside the same boundary, so a host arms its deadline
   * once, when `key` changes, and closes the step when it elapses by
   * submitting the game's `idleAction` for every seat still due, stamped with
   * the `key` it armed under. It does not take part in `key`.
   */
  timed?: true;
  /**
   * Seconds of watching the open timed step started with, as the step reported
   * when it opened. Absent when it reported none. Resolved once, so it is
   * republished unchanged inside the same boundary. The host sets the deadline
   * with `timedStepDeadline`: turn start + min(watch time, boardsmith.json's
   * `maxWatchSeconds`) + time per turn.
   */
  watchSeconds?: number;
  /**
   * The host's instant, epoch ms, at which an offer in these views goes out
   * of date: an action whose `disabled` rule read `game.stepOpenFor()` and was
   * told "not yet" answers differently then. Absent when no offer waits on the
   * step clock, and in a finished game.
   *
   * Unlike `timed` and `watchSeconds` it can change inside one boundary. A host
   * arms a timer for it on its own clock, beside the step's deadline, and calls
   * `SnapshotSessionHost.reoffer` when it comes, which builds the views
   * again at that instant and publishes them with the next `reofferAt`, if
   * any. It does not take part in `key`.
   */
  reofferAt?: number;
}

/**
 * What a host reads about the game after an op, as plain values. The engine
 * that ran the op reports it, so a host never reads inside `snapshot`, which
 * the engine copy a game's bundle carries may lay out differently.
 */
export interface GameStatus {
  turnBoundary: TurnBoundary;
  isComplete: boolean;
  /**
   * The seats the game names as winners: empty for a draw or a game still
   * running, unless the game overrides `getWinners()` to name a leader mid-game.
   */
  winners: number[];
  /** Whether the game finished as a draw. A finished game with no winners and no draw is a loss for everyone. */
  isDraw: boolean;
  /** The seats in each finishing place, best first, tied seats sharing a place: `[]` while the game runs. */
  places: number[][];
  /** Optional compact run outcome reported by a finished game (`score`, `summary`, and/or per-seat `scores`). Absent while running or when the game reports none. */
  outcome?: RunOutcome;
  /** The due seats of an open simultaneous step that have not moved in it yet; empty outside one. */
  yetToMove: number[];
  /** How many actions the kept history holds, and the action number of its first (more than 0 once the front was dropped). */
  history: { kept: number; base: number };
  /**
   * The work an open external-result step waits on. No seat is due while it is present: the host
   * applies a reported result with `externalApply`, or computes it with `externalAdvance`.
   */
  external?: PendingExternalWork;
  /**
   * How a tutorial-mode game stands for its learner, and the lesson it plays when its tutorial is a
   * course. Only `outcome: 'completed'` earns a lesson's completion. Absent outside tutorial mode.
   */
  tutorial?: { lesson?: string; outcome: TutorialOutcome };
}

/**
 * The game after an op, on every op that runs the game (all but a choices
 * query). `snapshot` is the engine's own to read: a host stores it and hands
 * it back, and reads the game from `status` instead.
 *
 * `playerViews` (indexed by seat - 1) and `spectatorView` are for the host to
 * publish. Neither is a reply to the seat that sent the op: a host shapes its
 * reply from the op's own fields.
 */
export interface StateEnvelope {
  snapshot: GameStateSnapshot;
  status: GameStatus;
  /**
   * Where `snapshot`'s bytes are, for a host that refuses or warns about a
   * snapshot past its budget. Present only when the host asked with
   * `hostOptions.measureSnapshot`: measuring serializes the snapshot again.
   */
  snapshotSize?: SnapshotSizeMeasurement;
  /**
   * How long the op spent in each phase, in ms: restoring the game from the
   * snapshot, building this envelope, and applying the op (everything else). Present only when
   * the host asked with `hostOptions.measurePhases`.
   */
  phaseMs?: { restore: number; apply: number; serialize: number };
  playerViews: unknown[];
  /**
   * Public observer view: seat 0, no hidden information, no action metadata.
   * The same `{ flowState, state }` shape as a player view.
   */
  spectatorView: unknown;
  /** The flow position for the debug panel, computed once for every seat. */
  flowDebugInfo: SerializedFlowDebugInfo;
  /**
   * What the game asked the host to store: the values of its reserved
   * `persist` and `persistPrivate` root attributes, read off the game root
   * after the op. No view carries either. A host commits this at game over;
   * `readPersistCommit` (`boardsmith/persistence`) validates it.
   */
  persistCommit: PersistCommit;
}

/** What a move that may chain on returns to the seat that made it. */
interface MoveOutcome {
  /** The follow-up the action chained to, with its action's metadata. */
  followUp?: FollowUpOffer;
  /**
   * `ActionResult.data` from the action this op executed: the acting seat's
   * return value. Reaches only the caller of this op, never a view.
   */
  data?: Record<string, unknown>;
  /** `ActionResult.message` from the action this op executed. */
  message?: string;
}

/**
 * The fields each op returns on success, beside the {@link StateEnvelope} when
 * it has one ({@link OpSuccess}). One entry per op type: an op added to `Op`
 * without one here does not compile.
 */
export interface OpSuccessFields {
  start: Record<never, never>;
  action: MoveOutcome;
  /**
   * The host closed the seat, so no seat is the caller: there is no follow-up
   * to offer and no return value to hand back.
   */
  expireSeat: Record<never, never>;
  selectionStep: MoveOutcome & {
    actionComplete?: boolean;
  } & (
    | {
        /** The acting seat's half-made selection, for the host to hand back with the seat's next pick. */
        pendingState: Record<string, unknown>;
        /** What the seat's own view shows of that selection: pick names only, never values. */
        pendingAction: SeatPendingAction;
      }
    | { pendingState: null; pendingAction: null }
  );
  resolveChoices: {
    choices?: ChoiceWithRefs[];
    validElements?: ValidElement[];
    multiSelect?: MultiSelectBounds;
    /**
     * The ordered-list bounds of the step this answered, resolved against the
     * selections already made. Absent on a step that is not an ordered list.
     */
    orderedList?: OrderedListBounds;
    /** Whether the step may be skipped, resolved against the selections already made. */
    optional?: boolean | string;
    warnings?: WarningEntry[];
  };
  cancelAction: Record<never, never>;
  reoffer: Record<never, never>;
  /**
   * `'seat'`: only the undoing seat's own part went back, in a step that undoes
   * per seat, and every other seat's state is as it was. `'game'`: the
   * whole game was restored, and what every seat held against it is stale.
   */
  undo: { undoScope: 'seat' | 'game' };
  /**
   * The game's kept action history, oldest first. Entry `i` is action
   * `actionHistoryBase + i`; the base is absent while no action was dropped
   * (`checkpoints: { actionHistory: 'undo' }`).
   */
  debugHistory: { actionHistory: DebugHistoryEntry[]; actionHistoryBase?: number };
  debugStateAt: { historicalState: unknown };
  debugStateDiff: { diff: ElementDiff };
  debugActionTraces: { traces: unknown[]; flowContext: unknown };
  /** The asking seat's own pending action, beside the envelope's `flowDebugInfo`. */
  debugFlowState: { pendingAction?: SeatPendingAction };
  /** Each `registerDebug()` name and what its function returned (or the error it threw). */
  debugCustomData: { customDebug: Record<string, unknown> };
  debugRewind: Record<never, never>;
  debugReorder: Record<never, never>;
  debugTransfer: Record<never, never>;
  debugShuffle: Record<never, never>;
  debugSetAttribute: Record<never, never>;
  /**
   * Each element class that lists attributes in `static debugEditable`, by
   * class name, with that list; and the seats an element can be given to.
   */
  debugEditOptions: { editable: Record<string, DebugEditable>; seats: Array<{ seat: number; name: string }> };
  /** The whole game state, unfiltered: the snapshot `boardsmith dev --seed` reads. */
  debugSaveState: { state: GameStateSnapshot };
  debugLoadState: Record<never, never>;
  /** The game as `toJSON()` writes it: every element, none hidden from any seat. */
  debugDeckView: { view: ReturnType<Game['toJSON']> };
  /** As `debugDeckView`, for the game as it stood after the action asked for. */
  debugDeckViewAt: { view: ReturnType<Game['toJSON']> };
  restoreEarlier: Record<never, never>;
  exitTutorial: Record<never, never>;
  /** The hint for one seat, which the host keeps as teaching state. */
  hint: { hintAnnotation: { seat: number; annotation: Annotation } };
  /** The heatmap for one seat, which the host keeps as teaching state. */
  heatmapToggle: { heatmapUpdate: { seat: number; visible: boolean; entries: HeatmapEntry[] } };
  /**
   * The move a due bot seat would make, found without making it. When no bot
   * seat is due there is no move and no stall: the bots have nothing to do.
   */
  botSuggest:
    | {
        botPlayer: number;
        suggestedAction: string;
        suggestedArgs: Record<string, unknown>;
        /** The move in words for every seat to read, naming only destination-like args, never element ids. */
        narration: string;
        botStalled?: undefined;
        botWaiting?: undefined;
      }
    | {
        botPlayer?: undefined;
        suggestedAction?: undefined;
        suggestedArgs?: undefined;
        narration?: undefined;
        /**
         * A bot seat that was due but could not choose a move: the bot failed, or
         * found nothing it could search from its seat's view. A host reports it and
         * holds the seat back until the game changes.
         */
        botStalled?: { seat: number; reason: string };
        /**
         * A bot seat that was due and chose to wait: the game's `candidateMoves`
         * returned no moves for it. `until` is the host instant, epoch ms, at which
         * its moves change by the step clock; a host asks the seat again then, or
         * when the game changes.
         */
        botWaiting?: { seat: number; until?: number };
      };
  /**
   * The due bot seat and what it may know, for `searchBotPosition` to search
   * on another machine. When no listed seat is due there is no position and
   * no stall: the bots have nothing to do.
   */
  botPosition:
    | { botPlayer: number; position: SearchPosition; suggestedAction?: undefined; botStalled?: undefined }
    | {
        /**
         * The move a tutorial step scripts for the due seat: it needs no
         * search, so send it back through the `action` op as `botSuggest`'s is.
         */
        botPlayer: number;
        position?: undefined;
        suggestedAction: string;
        suggestedArgs: Record<string, unknown>;
        narration: string;
        botStalled?: undefined;
      }
    | {
        botPlayer?: undefined;
        position?: undefined;
        suggestedAction?: undefined;
        /** A listed bot seat that was due, but no due seat can move. */
        botStalled?: { seat: number; reason: string };
      };
  /** The digest of the result's canonical JSON: two reports with one digest give the game one result. */
  externalCheck: { digest: string };
  /** The digest of the result applied, as `externalCheck` gives it. */
  externalApply: { digest: string };
  /** The digest of the result applied, when this advance reached it; absent while the work goes on. */
  externalAdvance: { digest?: string };
  demoStart: Record<never, never>;
  demoStop: Record<never, never>;
  demoControl: Record<never, never>;
  /**
   * The seat a `convertSeatToBot` op converted: the engine's ACKNOWLEDGEMENT
   * that it saw the conversion. An echo, not a record: the host stores
   * nothing about the conversion and the roster remains the adapter's.
   */
  convertSeatToBot: { convertedSeat: number };
}

/**
 * The ops whose success carries no {@link StateEnvelope}: a choices query, a
 * bot's search and a hint or heatmap change nothing and answer one caller,
 * and the host's lifecycle ops publish through the host itself.
 */
type StatelessOpType = 'resolveChoices' | 'botSuggest' | 'botPosition' | 'externalCheck' | 'hint' | 'heatmapToggle' | HostOp['type'];

/**
 * What every success shares. `error` and `errorCode` are named only to say they
 * are absent, so `result.error` reads as `undefined` on a success without
 * narrowing first.
 */
interface Succeeded {
  success: true;
  error?: undefined;
  errorCode?: undefined;
}

/** A successful `T` op: its own fields, and the game when the op runs it. */
export type OpSuccess<T extends Op['type']> = T extends Op['type']
  ? Succeeded & (T extends StatelessOpType ? Record<never, never> : StateEnvelope) & OpSuccessFields[T]
  : never;

/** What a `T` op answers: its success, or the shared refusal. */
export type OpResultFor<T extends Op['type']> = OpSuccess<T> | OpFailure;

/** What any op answers. Narrow it by the op that was sent with {@link OpResultFor}. */
export type OpResult = { [T in Op['type']]: OpResultFor<T> }[Op['type']];

/**
 * One entry of the `debugHistory` answer: a history entry, plus when its move
 * reached the session host. The engine's history and snapshot hold no time.
 * `executeOp` holds no clock, so its entries carry none; `SnapshotSessionHost`
 * adds the times it recorded.
 */
export type DebugHistoryEntry = HistoryEntry & { timestamp?: number };

/** What the `debugStateDiff` op answers: the elements that changed between two action indices. */
export interface ElementDiff extends ElementChanges {
  /** The from action index */
  fromIndex: number;
  /** The to action index */
  toIndex: number;
}

export interface GameDefinitionLike {
  /**
   * The author's game class, typed exactly as {@link GameDefinition.gameClass}
   * so a real game class is assignable with no cast.
   */
  gameClass: GameClass;
  gameType: string;
  /**
   * The table's seat range, optional for the same reason it is optional on
   * {@link GameDefinition}: a world game has no table roster. `executeOp`
   * refuses every op when either is absent.
   */
  minPlayers?: number;
  maxPlayers?: number;
  /**
   * Optional tutorial, one tutorial or a course of lessons, passed
   * un-serialized into every runner an op builds. A `start` op with
   * `tutorial: true` plays a single tutorial, and with `tutorial: { lesson }`
   * one lesson of a course.
   */
  tutorial?: GameTutorial;
  /**
   * Optional bot configuration, passed to `createBot` by every op that builds a
   * bot: botSuggest, hint and heatmapToggle. Provides the MCTS hooks
   * (`objectives`, `moveOrdering`, `playoutPolicy`, `threatResponseMoves`,
   * `candidateMoves`, `uctConstant`) plus `hintTargetFromMove` for board
   * highlights. A bot built without it searches with generic defaults and plays
   * a worse game than the one the author configured. Without `bot.objectives`,
   * hint and heatmap ops return a protocol error.
   */
  bot?: BotStrategy;
  /**
   * Optional per-action undo checkpoint retention policy, applied to every
   * runner an op builds. It is declared on the game definition, not carried in
   * the snapshot, so no op can drop it. Absent: checkpoints back to the turn
   * start (see `RunnerCheckpointPolicy`).
   */
  checkpoints?: CheckpointPolicy;
  /**
   * Optional undo policy, applied to every runner an op builds. Declared on the
   * game definition, not carried in the snapshot, for the same reason as
   * `checkpoints`. Absent: no random fence.
   */
  undo?: UndoPolicy;
  /** As {@link GameDefinition.externalWork}: every op that enters a step not listed here fails. */
  externalWork?: readonly ExternalWork[];
  /** As {@link GameDefinition.scenarios}: a start op's `hostOptions.scenario` names one. */
  scenarios?: GameScenarios;
}

// randomness is written from hostOptions every time, so a bundle can never declare or smuggle it.
type RunnerDef = GameDefinitionLike & {
  readonly randomness: RandomnessPolicy;
  readonly now?: number;
  readonly checkpoints: RunnerCheckpointPolicy & { readonly history: 'turn' | 'full' };
  readonly measureSnapshot?: boolean;
  readonly phaseClock?: PhaseClock;
};

interface PhaseClock {
  readonly startedAt: number;
  restore: number;
  serialize: number;
}

function timed<R>(clock: PhaseClock | undefined, phase: 'restore' | 'serialize', run: () => R): R {
  if (clock === undefined) return run();
  const began = Date.now();
  try {
    return run();
  } finally {
    clock[phase] += Date.now() - began;
  }
}

// Apply is what is left, so work a handler does after building the envelope (a follow-up offer) still counts.
function withPhaseMs(result: OpResult, clock: PhaseClock | undefined): OpResult {
  if (clock === undefined || !result.success || !('snapshot' in result)) return result;
  const { restore, serialize } = clock;
  return { ...result, phaseMs: { restore, apply: Date.now() - clock.startedAt - restore - serialize, serialize } };
}

function runnerFromSnapshot(snapshot: GameStateSnapshot, def: RunnerDef): GameRunner {
  return timed(def.phaseClock, 'restore', () => restoreRunner(snapshot, def));
}

/**
 * Every published view, over one serialization of the tree: each seat's,
 * indexed by seat - 1, and the spectator's (seat 0). A view is its cut of the
 * flow state and its state, with each action's opening pick answered where
 * answerOpeningPicks can, so opening it costs no round trip.
 */
export function buildViews(runner: GameRunner, playerCount: number): { playerViews: SeatView[]; spectatorView: SeatView } {
  const flowState = runner.getFlowState();
  const picks = new PickHandler(runner);
  const seats = Array.from({ length: playerCount }, (_, i) => i + 1);
  const states = buildPlayerStates(runner, [...seats, 0], { includeActionMetadata: true });
  const views = states.map((state, i) => {
    const seat = seats[i] ?? 0;
    picks.answerOpeningPicks(seat, state);
    return { flowState: toPublicFlowState(flowState, seat), state };
  });
  return { playerViews: views.slice(0, playerCount), spectatorView: views[playerCount]! };
}

function stateEnvelope(runner: GameRunner, playerCount: number, def: Pick<RunnerDef, 'measureSnapshot' | 'externalWork' | 'phaseClock'>): StateEnvelope {
  return timed(def.phaseClock, 'serialize', () => buildEnvelope(runner, playerCount, def));
}

function buildEnvelope(runner: GameRunner, playerCount: number, def: Pick<RunnerDef, 'measureSnapshot' | 'externalWork'>): StateEnvelope {
  // getSnapshot records the op's checkpoint, so it runs before any view reads canUndo (#385).
  const taken = runner.getSnapshot();
  refuseUnlistedWork(def, runner.game.pendingExternalStepWork());
  const { playerViews, spectatorView } = buildViews(runner, playerCount);
  const reofferAt = runner.reofferAt();
  const snapshot = reofferAt === undefined ? taken : { ...taken, reofferAt };
  const tutorial = tutorialOutcome(runner.game as Game);
  return {
    snapshot,
    status: { ...gameStatus(snapshot), ...(tutorial && { tutorial }) },
    ...(def.measureSnapshot === true ? { snapshotSize: measureSnapshotSize(snapshot) } : {}),
    playerViews,
    spectatorView,
    flowDebugInfo: serializeFlowDebugInfo(runner.game),
    persistCommit: persistCommitOf(snapshot),
  };
}

function persistCommitOf(snapshot: GameStateSnapshot): PersistCommit {
  const attributes = snapshotTree(snapshot).attributes;
  const commit: PersistCommit = {};
  if (attributes[PERSIST_KEY] !== undefined) commit.public = attributes[PERSIST_KEY];
  if (attributes[PERSIST_PRIVATE_KEY] !== undefined) commit.private = attributes[PERSIST_PRIVATE_KEY];
  return commit;
}

function errorResult(
  error: unknown,
  category: OpFailureCategory = 'bundle',
  errorCode?: ErrorCode,
): OpFailure {
  const message = error instanceof Error ? error.message : String(error);
  return {
    success: false,
    error: message,
    ...(errorCode === undefined ? {} : { errorCode }),
    category,
  };
}

function unexpectedErrorResult(error: unknown): OpFailure {
  if (error instanceof PlayerFacingError) return errorResult(error, 'executor');
  console.error('[BoardSmith] An op failed unexpectedly:', error);
  return errorResult(
    withDevDetail('The game could not process that request because of an error. Try again, or reload the page.', error),
    'executor',
    ErrorCode.ENGINE_ERROR,
  );
}

/**
 * The refusal for a debug op that may not run, or null when it may.
 * Every host asks this one question, so they cannot disagree about the answer.
 *
 * @param debug - whether the host turned debugging on for this session
 */
export function debugOpRefusal(op: Op, debug: boolean): OpFailure | null {
  if (!DEBUG_OP_TYPES.has(op.type)) return null;
  if (!debug) return errorResult(debuggingOffMessage(op.type), 'protocol');
  return null;
}

/**
 * The refusal a stale submission gets. Specification:
 * `docs/simultaneous-and-interrupt-semantics.md` §3.
 *
 * It names what happened and what to do, and nothing else: no frame path, no
 * file, no internal identifier. And it leaves the seat a way forward:
 * after this refusal the seat can still act in the CURRENT round.
 */
export const STALE_SUBMISSION_MESSAGE =
  'The round you acted in has closed; reload to see the current round.';

// Keyed on the presence of boundaryKey, so any op given one is guarded without a list to keep in step.
function refuseStaleSubmission(snapshot: GameStateSnapshot | null, op: ExecutableOp): OpFailure | undefined {
  if (!('boundaryKey' in op)) return undefined;
  if (op.boundaryKey === flowBoundaryKey((snapshot && snapshotFlowState(snapshot)) as BoundaryKeyState | undefined)) return undefined;
  // Its own error code, so a host can tell a normal stale refusal apart without reading the message (#535).
  return errorResult(STALE_SUBMISSION_MESSAGE, 'protocol', ErrorCode.STALE_SUBMISSION);
}

const TEACHING_LOCKED = 'Teaching features are disabled for this session.';

function selectDueBotSeat(
  flowState: FlowState,
  game: Game,
  botSeats: Set<number>,
): { seat: number } | { stalled: { seat: number; reason: string } } | undefined {
  const offers = dueSeatOffers(flowState, game);
  const movable = offers.find((offer) => offer.canMove && botSeats.has(offer.seat));
  if (movable) return { seat: movable.seat };
  const dueBot = offers.find((offer) => botSeats.has(offer.seat));
  if (!dueBot || offers.some((offer) => offer.canMove)) return undefined;
  const refused = describeRefused(offers);
  const reason =
    'No seat the game is waiting on can move: none has an enabled action or a follow-up.' +
    (refused.length > 0 ? ` Refused: ${refused.join('; ')}.` : '');
  return { stalled: { seat: dueBot.seat, reason } };
}

function handleStart(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  op: Extract<Op, { type: 'start' }>,
  hostOptions: ExecuteOpHostOptions | null | undefined,
): OpResultFor<'start'> {
  const seedSnapshot = hostOptions?.seedSnapshot;
  const mode = startMode(def, gameOptions.playerCount, op, hostOptions);
  if (typeof mode === 'string') return errorResult(mode, 'protocol');
  // A client that chose the element id key could decode every id it is sent (#447).
  if (gameOptions.elementIdKey !== undefined) {
    return errorResult(
      'A start op cannot carry gameOptions.elementIdKey: the engine mints a new game\'s element id ' +
        'key itself, and a key chosen outside the engine would let whoever chose it decode every ' +
        'element id. Remove it from the start options; to resume a saved game, pass its snapshot.',
      'protocol',
    );
  }

  // The seed rides hostOptions, not gameOptions, which persist into the snapshot; its gameInstanceId is dropped so a restart is a new game (#356).
  if (seedSnapshot) {
    const { gameInstanceId: _seedsGame, ...position } = seedSnapshot;
    const runner = runnerFromSnapshot(position, def);
    if (hostOptions?.keepStepClock !== true) runner.game.reopenStepClock();
    return {
      success: true,
      ...stateEnvelope(runner, gameOptions.playerCount, def),
    };
  }

  return startNewGame(def, gameOptions, mode.tutorial, mode.scenario);
}

// What a new game starts in, or why it cannot: a scenario places the board, so it cannot join a saved position or a tutorial.
function startMode(
  def: RunnerDef,
  playerCount: number,
  op: Extract<Op, { type: 'start' }>,
  hostOptions: ExecuteOpHostOptions | null | undefined,
): { tutorial?: ChosenTutorial; scenario?: string } | string {
  const tutorial = op.tutorial !== undefined ? tutorialModeTutorial(def, playerCount, op.tutorial, hostOptions) : undefined;
  if (typeof tutorial === 'string') return tutorial;
  const scenario = hostOptions?.scenario;
  if (scenario === undefined) return { tutorial };
  const other = hostOptions?.seedSnapshot !== undefined ? 'a saved position (seedSnapshot)'
    : tutorial !== undefined ? 'tutorial mode, whose setup places the board' : undefined;
  if (other === undefined) return { scenario };
  return `A game cannot start from scenario "${scenario}" and from ${other} at once. Start it from one of them.`;
}

function startNewGame(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  tutorial: ChosenTutorial | undefined,
  scenario: string | undefined,
): OpResultFor<'start'> {
  const effectiveOptions = {
    ...gameOptions,
    ...(def.tutorial && { tutorial: def.tutorial }),
    ...(tutorial?.lesson.seed !== undefined && { seed: tutorial.lesson.seed }),
  };
  const runner = new GameRunner({
    GameClass: def.gameClass,
    gameType: def.gameType,
    gameOptions: effectiveOptions,
    checkpoints: def.checkpoints,
    randomness: def.randomness,
    undo: def.undo,
    declaredGameOptions: declaredGameOptionsOf(def),
  });
  // Stamped before start(), so the opening step opens at this op's instant (#1532).
  withHostState(runner, def);
  if (scenario !== undefined) {
    const refusal = setUpScenario(runner.game as Game, def.scenarios, scenario);
    if (refusal) return errorResult(refusal, 'protocol');
  }

  runner.start();
  if (tutorial) {
    const refusal = startTutorialMode(runner.game as Game, tutorial.lesson, tutorial.lessonId);
    if (refusal) return errorResult(refusal, 'protocol');
  }

  return {
    success: true,
    ...stateEnvelope(runner, gameOptions.playerCount, def),
  };
}

// The tutorial a tutorial-mode game plays, or why this game cannot be created in tutorial mode.
function tutorialModeTutorial(
  def: RunnerDef,
  playerCount: number,
  choice: TutorialChoice,
  hostOptions: ExecuteOpHostOptions | null | undefined,
): ChosenTutorial | string {
  if (hostOptions?.teachingDisabled === true) {
    return TEACHING_LOCKED;
  }
  if (hostOptions?.seedSnapshot !== undefined) {
    return 'A tutorial-mode game starts from its tutorial\'s own setup, so it cannot start from a seed snapshot. Leave seedSnapshot out.';
  }
  if (!def.tutorial) {
    return `Game "${def.gameType}" defines no tutorial, so it cannot be created in tutorial mode. Add a tutorial to its game definition, or start it without tutorial.`;
  }
  if (playerCount > 1 && !shipsBot(def)) {
    return `Game "${def.gameType}" has no bot, so it cannot be created in tutorial mode: a bot plays every seat but the learner's. Add a bot to its game definition.`;
  }
  return tutorialToPlay(def.tutorial, choice);
}

function advanceRunningTutorials(game: Game): void {
  for (const [seat, progress] of game.tutorialProgress) {
    if (progress.status === 'running') {
      autoAdvanceTutorial(game, seat);
    }
  }
}

function handleAction(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: GameStateSnapshot,
  op: Extract<Op, { type: 'action' }>,
): OpResultFor<'action'> {
  const runner = runnerFromSnapshot(snapshot, def);
  const args = picksFromSeat(runner.game, op.actionName, op.args, op.player);
  const actionResult = runner.performAction(op.actionName, op.player, args);

  if (!actionResult.success) {
    return errorResult(actionResult.error ?? 'Action failed', 'bundle', actionResult.errorCode);
  }

  const game = runner.game as Game;
  advanceRunningTutorials(game);

  return {
    success: true,
    ...stateEnvelope(runner, gameOptions.playerCount, def),
    followUp: offerFollowUp(game, actionResult.flowState, op.player),
    data: actionResult.data,
    message: actionResult.message,
  };
}

function handleExpireSeat(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: GameStateSnapshot,
  op: Extract<Op, { type: 'expireSeat' }>,
): OpResultFor<'expireSeat'> {
  const runner = runnerFromSnapshot(snapshot, def);
  const expired = runner.closeExpiredHeldSeat(op.player, op.idleAction);
  if (!expired) {
    const actionResult = runner.performIdleAction(op.idleAction, op.player, op.args);
    if (!actionResult.success) {
      return errorResult(actionResult.error ?? 'Idle action failed', 'bundle', actionResult.errorCode);
    }
  }

  advanceRunningTutorials(runner.game as Game);
  return { success: true, ...stateEnvelope(runner, gameOptions.playerCount, def) };
}

async function handleSelectionStep(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: GameStateSnapshot,
  pendingState: Record<string, unknown> | null,
  op: Extract<Op, { type: 'selectionStep' }>,
): Promise<OpResultFor<'selectionStep'>> {
  // undefined is what a JSON hop makes of a missing value, so it is refused, never skipped (#594).
  if (op.value === undefined) return errorResult(missingFieldMessage('selectionStep', 'value'), 'protocol');
  const runner = runnerFromSnapshot(snapshot, def);

  const handler = new PickHandler(runner);
  const step = await handler.processSelectionStep(
    op.player,
    op.selectionName,
    op.value,
    op.actionName,
    op.initialArgs,
    pendingState,
  );

  if (!step.success) {
    return errorResult(step.error ?? 'Selection step failed', 'bundle', step.errorCode);
  }

  advanceRunningTutorials(runner.game as Game);

  return {
    success: true,
    ...stateEnvelope(runner, gameOptions.playerCount, def),
    ...(step.pendingState === null
      ? { pendingState: null, pendingAction: null }
      : { pendingState: step.pendingState, pendingAction: pendingActionForSeat(step.pendingState) }),
    actionComplete: step.actionComplete,
    followUp: step.followUp,
    data: step.data,
    message: step.message,
  };
}

function handleResolveChoices(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: GameStateSnapshot,
  pendingState: Record<string, unknown> | null,
  op: Extract<Op, { type: 'resolveChoices' }>,
): OpResultFor<'resolveChoices'> {
  const runner = runnerFromSnapshot(snapshot, def);

  const handler = new PickHandler(runner);
  const result = handler.getPickChoices(op.actionName, op.selectionName, op.player, op.args, pendingState);

  if (!result.success) {
    return errorResult(result.error ?? 'Failed to resolve choices', 'bundle', result.errorCode);
  }

  // The answer alone goes to the asking seat, never the snapshot or other seats' views (#450).
  return {
    success: true,
    choices: result.choices,
    validElements: result.validElements,
    multiSelect: result.multiSelect,
    orderedList: result.orderedList,
    optional: result.optional,
    warnings: result.warnings,
  };
}

function handleCancelAction(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: GameStateSnapshot,
  pendingState: Record<string, unknown> | null,
  op: Extract<Op, { type: 'cancelAction' }>,
): OpResultFor<'cancelAction'> {
  const runner = runnerFromSnapshot(snapshot, def);

  const handler = new PickHandler(runner);
  handler.cancelPendingAction(op.player, pendingState);

  return {
    success: true,
    ...stateEnvelope(runner, gameOptions.playerCount, def),
  };
}

function handleUndo(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: GameStateSnapshot,
  op: Extract<Op, { type: 'undo' }>,
): OpResultFor<'undo'> {
  const runner = runnerFromSnapshot(snapshot, def);

  if (op.player < 1 || op.player > gameOptions.playerCount) {
    return errorResult(
      `Invalid player: ${op.player}. Player seats are 1-indexed (1 to ${gameOptions.playerCount}).`,
      'protocol',
      ErrorCode.INVALID_PLAYER,
    );
  }

  const decision = decideUndo(runner, op.player);
  if (!decision.allowed) {
    const category = decision.errorCode === ErrorCode.UNDO_NOT_ALLOWED ? 'executor' : 'bundle';
    return errorResult(decision.error, category, decision.errorCode);
  }

  // Restored from the checkpoint, never replayed: replay loses pick-time mutations and misplaces the flow.
  if (decision.scope === 'seat') {
    runner.undoSeatAction(op.player);
    return { success: true, undoScope: 'seat', ...stateEnvelope(runner, gameOptions.playerCount, def) };
  }

  const restored = runnerFromCheckpoint(def, snapshot, decision.turnStartActionIndex, { discardBufferedAnimations: true });
  if (!restored) {
    throw new Error(
      'Undo was allowed but no checkpoint exists at the start of this turn. ' +
      `decideUndo checks for that checkpoint, so this is a BoardSmith bug; please report it.`,
    );
  }

  return {
    success: true,
    undoScope: 'game',
    ...stateEnvelope(restored, gameOptions.playerCount, def),
  };
}

function moveTarget(bot: BotStrategy, move: BotMove): ElementRef | undefined {
  if (bot.hintTargetFromMove) return bot.hintTargetFromMove(move);
  for (const key of DEST_KEYS) {
    const val = (move.args as Record<string, unknown>)[key];
    if (typeof val === 'number') return { id: val };
    if (typeof val === 'string') return { notation: val };
  }
  return undefined;
}

function teachingBot(def: RunnerDef, runner: GameRunner, seat: number) {
  return createBot(runner.game as Game, def.gameClass, def.gameType, seat, parseBotLevel('medium'), def.bot);
}

async function handleHint(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: GameStateSnapshot,
  op: Extract<Op, { type: 'hint' }>,
  teachingDisabled: boolean,
): Promise<OpResultFor<'hint'>> {
  if (teachingDisabled) {
    return errorResult(TEACHING_LOCKED, 'protocol');
  }
  if (!def.bot?.objectives) {
    return errorResult('No bot configuration on this game — hint is unavailable.', 'protocol');
  }
  if (op.seat < 1 || op.seat > gameOptions.playerCount) {
    return errorResult(
      `Invalid seat ${op.seat}: must be between 1 and ${gameOptions.playerCount}.`,
      'protocol',
    );
  }

  const runner = runnerFromSnapshot(snapshot, def);

  if (!canSeatAct(runner.getFlowState(), op.seat)) {
    return errorResult(`Cannot hint: seat ${op.seat} is not awaiting input`, 'protocol');
  }

  const bot = teachingBot(def, runner, op.seat);

  const move = await bot.play();
  if (!move) {
    return errorResult(
      bot.lastStallReason ?? 'No hint is available: the bot found no move it could evaluate from this seat\'s view.',
      'bundle',
    );
  }

  const target = moveTarget(def.bot, move);

  const annotation: Annotation = {
    text: describeMoveForHint(move.args as Record<string, unknown>),
    ...(target ? { target: { kind: 'element' as const, ref: target } } : {}),
  };

  return {
    success: true,
    hintAnnotation: { seat: op.seat, annotation },
  };
}

async function handleHeatmapToggle(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: GameStateSnapshot,
  op: Extract<Op, { type: 'heatmapToggle' }>,
  teachingDisabled: boolean,
): Promise<OpResultFor<'heatmapToggle'>> {
  if (teachingDisabled) {
    return errorResult(TEACHING_LOCKED, 'protocol');
  }

  const runner = runnerFromSnapshot(snapshot, def);

  if (op.seat < 1 || op.seat > gameOptions.playerCount) {
    return errorResult(
      `Invalid seat ${op.seat}: must be between 1 and ${gameOptions.playerCount}.`,
      'protocol',
    );
  }

  if (!op.visible) {
    return {
      success: true,
      heatmapUpdate: { seat: op.seat, visible: false, entries: [] },
    };
  }

  if (!def.bot?.objectives) {
    return errorResult('No bot configuration on this game — heatmap is unavailable.', 'protocol');
  }

  if (!canSeatAct(runner.getFlowState(), op.seat)) {
    return errorResult(`Cannot show heatmap: seat ${op.seat} is not awaiting input`, 'protocol');
  }

  const bot = teachingBot(def, runner, op.seat);

  const { stats } = await bot.playWithStats();

  const byCell = new Map<string, HeatmapEntry>();
  for (const stat of stats) {
    const ref = moveTarget(def.bot, stat.move);
    if (!ref) continue;
    const cellKey = ref.id !== undefined ? `id:${ref.id}`
      : ref.notation !== undefined ? `notation:${ref.notation}`
      : `name:${(ref as { name?: string }).name}`;
    const existing = byCell.get(cellKey);
    if (!existing || stat.value > existing.normalizedValue) {
      byCell.set(cellKey, { cellRef: ref, normalizedValue: stat.value, isBest: false });
    }
  }
  const entries = [...byCell.values()];
  if (entries.length > 0) {
    const best = entries.reduce((a, b) => a.normalizedValue > b.normalizedValue ? a : b);
    best.isBest = true;
  }

  return {
    success: true,
    heatmapUpdate: { seat: op.seat, visible: true, entries },
  };
}

type DueBotSeat = { runner: GameRunner; seat: number } | { botStalled?: { seat: number; reason: string } };

function dueBotSeat(def: RunnerDef, snapshot: GameStateSnapshot, botSeats: Set<number>): DueBotSeat {
  const runner = runnerFromSnapshot(snapshot, def);
  const flowState = runner.getFlowState();
  if (!flowState?.awaitingInput || flowState.complete) return {};
  const due = selectDueBotSeat(flowState, runner.game as Game, botSeats);
  if (due === undefined) return {};
  if ('stalled' in due) return { botStalled: due.stalled };
  return { runner, seat: due.seat };
}

async function handleBotSuggest(
  def: RunnerDef,
  snapshot: GameStateSnapshot,
  op: Extract<Op, { type: 'botSuggest' }>,
): Promise<OpResultFor<'botSuggest'>> {
  const due = dueBotSeat(def, snapshot, new Set(op.seats.map((s) => s.seat)));
  if (!('runner' in due)) return { success: true, ...due };
  const { runner, seat } = due;
  const scripted = scriptedTutorialMove(runner.game as Game, seat);
  if (scripted) return { success: true, ...scriptedSuggestion(seat, scripted) };
  const seatLevel = op.seats.find((s) => s.seat === seat)?.level;
  return {
    success: true,
    ...await suggestion(seat, () => searchSeat(createBot(
      runner.game as Game,
      def.gameClass,
      def.gameType,
      seat,
      parseBotLevel(seatLevel ?? 'medium'),
      // def.bot carries the game's MCTS hooks; without it a bot treats resign as an ordinary move and can resign on move one.
      def.bot,
    ))),
  };
}

function scriptedSuggestion(seat: number, move: TutorialScriptedMove) {
  return {
    botPlayer: seat,
    suggestedAction: move.action,
    suggestedArgs: move.args,
    narration: describeMoveForNarration(seat, move.action, move.args),
  };
}

function handleBotPosition(
  def: RunnerDef,
  snapshot: GameStateSnapshot,
  op: Extract<Op, { type: 'botPosition' }>,
): OpResultFor<'botPosition'> {
  const due = dueBotSeat(def, snapshot, new Set(op.seats));
  if (!('runner' in due)) return { success: true, ...due };
  const scripted = scriptedTutorialMove(due.runner.game as Game, due.seat);
  if (scripted) return { success: true, ...scriptedSuggestion(due.seat, scripted) };
  try {
    return { success: true, botPlayer: due.seat, position: searchPositionForSeat(due.runner.game as Game, def.gameType, due.seat) };
  } catch (error) {
    // A seat whose view the game cannot restore stalls alone, as a bot that throws does (#29).
    console.error(`[BoardSmith] Seat ${due.seat}'s search position could not be built:`, error);
    return { success: true, botStalled: { seat: due.seat, reason: "The game could not restore this bot seat's view for its search." } };
  }
}

function externalRefusal(refused: ExternalRefusal): OpFailure {
  return refused.refusal === 'stale'
    ? errorResult(refused.reason, 'protocol', ErrorCode.STALE_SUBMISSION)
    : errorResult(refused.reason, 'bundle', ErrorCode.INVALID_REPORT);
}

function handleExternalCheck(
  def: RunnerDef,
  snapshot: GameStateSnapshot,
  op: Extract<Op, { type: 'externalCheck' }>,
): OpResultFor<'externalCheck'> {
  const checked = runnerFromSnapshot(snapshot, def).checkExternalResult(op.id, op.report);
  return checked.ok ? { success: true, digest: checked.digest } : externalRefusal(checked);
}

function handleExternalApply(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: GameStateSnapshot,
  op: Extract<Op, { type: 'externalApply' }>,
): OpResultFor<'externalApply'> {
  const runner = runnerFromSnapshot(snapshot, def);
  const applied = runner.applyExternalResult(op.id, op.report);
  if (!applied.ok) return externalRefusal(applied);
  advanceRunningTutorials(runner.game as Game);
  return { success: true, ...stateEnvelope(runner, gameOptions.playerCount, def), digest: applied.digest };
}

function handleExternalAdvance(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: GameStateSnapshot,
  op: Extract<Op, { type: 'externalAdvance' }>,
): OpResultFor<'externalAdvance'> {
  const runner = runnerFromSnapshot(snapshot, def);
  const advanced = runner.advanceExternalWork(op.id);
  if (!advanced.ok) return externalRefusal(advanced);
  // A step's advanceWhen may wait on the result, as it waits on a move.
  if (advanced.applied) advanceRunningTutorials(runner.game as Game);
  return {
    success: true,
    ...stateEnvelope(runner, gameOptions.playerCount, def),
    ...(advanced.applied && { digest: advanced.applied.digest }),
  };
}

function runnerFromCheckpoint(
  def: RunnerDef,
  snap: GameStateSnapshot,
  actionIndex: number,
  options?: { discardBufferedAnimations: true },
): GameRunner | null {
  const runner = timed(def.phaseClock, 'restore', () => GameRunner.fromCheckpoint(snap, actionIndex, def.gameClass, { ...restorePolicies(def), ...options }));
  return runner && withHostState(runner, def);
}

function missingCheckpoint(def: RunnerDef, snapshot: GameStateSnapshot, actionIndex: number): OpFailure {
  const why = describeCheckpointAbsence(snapshot.actionCheckpoints, actionIndex, 'debug', def.checkpoints.history);
  return errorResult(`No checkpoint at action index ${actionIndex}: ${why}`, 'executor');
}

function runnersAt(
  def: RunnerDef,
  snapshot: GameStateSnapshot,
  actionIndex: number,
): { current: GameRunner; at: GameRunner } | OpFailure {
  const current = runnerFromSnapshot(snapshot, def);
  const historyLength = current.actionCount;
  if (actionIndex < 0 || actionIndex > historyLength) {
    return errorResult(`Invalid action index: ${actionIndex}. History has ${historyLength} actions.`, 'protocol');
  }
  const at = runnerFromCheckpoint(def, snapshot, actionIndex);
  return at ? { current, at } : missingCheckpoint(def, snapshot, actionIndex);
}

function handleRestoreEarlier(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: GameStateSnapshot,
  op: Extract<Op, { type: 'restoreEarlier' }>,
): OpResultFor<'restoreEarlier'> {
  const earlier = restoreEarlierSnapshot(snapshot, op.snapshot as GameStateSnapshot, def.gameClass, restorePolicies(def));
  const runner = withHostState(earlier, def);
  return { success: true, ...stateEnvelope(runner, gameOptions.playerCount, def) };
}

function handleDebugHistory(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: GameStateSnapshot,
): OpResultFor<'debugHistory'> {
  const runner = runnerFromSnapshot(snapshot, def);
  return {
    success: true,
    ...stateEnvelope(runner, gameOptions.playerCount, def),
    actionHistory: [...runner.actionHistory],
    ...(runner.actionHistoryBase > 0 && { actionHistoryBase: runner.actionHistoryBase }),
  };
}

function handleDebugStateAt(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: GameStateSnapshot,
  op: Extract<Op, { type: 'debugStateAt' }>,
): OpResultFor<'debugStateAt'> {
  const runners = runnersAt(def, snapshot, op.actionIndex);
  if ('success' in runners) return runners;
  return {
    success: true,
    ...stateEnvelope(runners.current, gameOptions.playerCount, def),
    historicalState: buildPlayerState(runners.at, op.player, { includeActionMetadata: false }),
  };
}

function handleDebugStateDiff(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: GameStateSnapshot,
  op: Extract<Op, { type: 'debugStateDiff' }>,
): OpResultFor<'debugStateDiff'> {
  const current = runnerFromSnapshot(snapshot, def);
  const historyLength = current.actionCount;
  if (op.fromIndex < 0 || op.fromIndex > historyLength) {
    return errorResult(`Invalid fromIndex: ${op.fromIndex}`, 'protocol');
  }
  if (op.toIndex < 0 || op.toIndex > historyLength) {
    return errorResult(`Invalid toIndex: ${op.toIndex}`, 'protocol');
  }
  const fromRunner = runnerFromCheckpoint(def, snapshot, op.fromIndex);
  if (!fromRunner) return missingCheckpoint(def, snapshot, op.fromIndex);
  const toRunner = runnerFromCheckpoint(def, snapshot, op.toIndex);
  if (!toRunner) return missingCheckpoint(def, snapshot, op.toIndex);
  const fromView = buildPlayerState(fromRunner, op.player, { includeActionMetadata: false }).view;
  const toView = buildPlayerState(toRunner, op.player, { includeActionMetadata: false }).view;

  const { added, removed, changed } = computeElementDiff(fromView, toView);

  return {
    success: true,
    ...stateEnvelope(current, gameOptions.playerCount, def),
    diff: { added, removed, changed, fromIndex: op.fromIndex, toIndex: op.toIndex },
  };
}

function handleDebugActionTraces(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: GameStateSnapshot,
  op: Extract<Op, { type: 'debugActionTraces' }>,
): OpResultFor<'debugActionTraces'> {
  if (op.player < 1 || op.player > gameOptions.playerCount) {
    return errorResult(`Invalid player seat: ${op.player}.`, 'protocol');
  }
  const runner = runnerFromSnapshot(snapshot, def);
  const player = runner.game.getPlayer(op.player);
  const traces = player ? runner.game.getActionTraces(player) : [];

  const flowState = runner.getFlowState();

  const isMyTurn = canSeatAct(flowState, op.player);
  const flowAllowedActions = availableActionsForSeat(flowState, op.player);

  return {
    success: true,
    ...stateEnvelope(runner, gameOptions.playerCount, def),
    traces,
    flowContext: {
      flowAllowedActions,
      currentPlayer: flowState?.currentPlayer,
      isMyTurn,
      currentPhase: flowState?.currentPhase,
    },
  };
}

function handleDebugFlowState(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: GameStateSnapshot,
  pendingState: Record<string, unknown> | null,
  op: Extract<Op, { type: 'debugFlowState' }>,
): OpResultFor<'debugFlowState'> {
  if (op.player < 1 || op.player > gameOptions.playerCount) {
    return errorResult(`Invalid player seat: ${op.player}.`, 'protocol');
  }
  const runner = runnerFromSnapshot(snapshot, def);

  // pendingAction comes only from the asking seat's own pending state, never another seat's (T-123-10).
  const pendingAction = pendingState ? pendingActionForSeat(pendingState) : undefined;

  return {
    success: true,
    ...stateEnvelope(runner, gameOptions.playerCount, def),
    pendingAction,
  };
}

function handleDebugCustomData(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: GameStateSnapshot,
  op: Extract<Op, { type: 'debugCustomData' }>,
): OpResultFor<'debugCustomData'> {
  if (op.player < 1 || op.player > gameOptions.playerCount) {
    return errorResult(`Invalid player seat: ${op.player}.`, 'protocol');
  }
  const runner = runnerFromSnapshot(snapshot, def);
  return {
    success: true,
    ...stateEnvelope(runner, gameOptions.playerCount, def),
    customDebug: runner.game.getCustomDebugData(),
  };
}

function handleDebugDeckView(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: GameStateSnapshot,
): OpResultFor<'debugDeckView'> {
  const runner = runnerFromSnapshot(snapshot, def);
  return {
    success: true,
    ...stateEnvelope(runner, gameOptions.playerCount, def),
    view: (runner.game as Game).toJSON(),
  };
}

function handleDebugDeckViewAt(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: GameStateSnapshot,
  op: Extract<Op, { type: 'debugDeckViewAt' }>,
): OpResultFor<'debugDeckViewAt'> {
  const runners = runnersAt(def, snapshot, op.actionIndex);
  if ('success' in runners) return runners;
  return {
    success: true,
    ...stateEnvelope(runners.current, gameOptions.playerCount, def),
    view: (runners.at.game as Game).toJSON(),
  };
}

function handleDebugRewind(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: GameStateSnapshot,
  op: Extract<Op, { type: 'debugRewind' }>,
): OpResultFor<'debugRewind'> {
  const current = runnerFromSnapshot(snapshot, def);
  const historyLength = current.actionCount;
  if (op.actionIndex < 0) {
    return errorResult(
      `Invalid action index: ${op.actionIndex}. History has ${historyLength} actions.`,
      'protocol',
      ErrorCode.INVALID_ACTION_INDEX,
    );
  }
  if (op.actionIndex >= historyLength) {
    return errorResult(
      `Cannot rewind forward: target ${op.actionIndex} >= current ${historyLength}`,
      'protocol',
      ErrorCode.CANNOT_REWIND_FORWARD,
    );
  }

  // The same fence as undo, so debug rewind is no way around notUndoable or the finished phase.
  const refusal = undoRefusal({
    runner: current,
    turnStartActionIndex: op.actionIndex,
    // Not fenced against draws: debug ops never run deployed, and rewinding across a draw is the point.
    fenceRandomRewind: false,
  });
  if (refusal) return errorResult(refusal, 'executor', ErrorCode.UNDO_NOT_ALLOWED);

  const restored = runnerFromCheckpoint(def, snapshot, op.actionIndex);
  if (!restored) return missingCheckpoint(def, snapshot, op.actionIndex);
  return { success: true, ...stateEnvelope(restored, gameOptions.playerCount, def) };
}

function handleDebugEdit(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: GameStateSnapshot,
  edit: DebugEdit,
): OpResultFor<'debugReorder' | 'debugTransfer' | 'debugShuffle' | 'debugSetAttribute'> {
  const runner = runnerFromSnapshot(snapshot, def);
  const result = runner.applyDebugEdit(edit);
  if (!result.success) return errorResult(result.error);
  return { success: true, ...stateEnvelope(runner, gameOptions.playerCount, def) };
}

function handleDebugSetAttribute(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: GameStateSnapshot,
  { elementId, attribute, value }: Extract<Op, { type: 'debugSetAttribute' }>,
): OpResultFor<'debugSetAttribute'> {
  if (value !== null && typeof value !== 'number' && typeof value !== 'string' && typeof value !== 'boolean') {
    return errorResult(`The debug panel sets an attribute to a number, text, true/false or a seat, not ${JSON.stringify(value)}.`, 'protocol');
  }
  return handleDebugEdit(def, gameOptions, snapshot, { type: 'setAttribute', elementId, attribute, value });
}

function handleDebugEditOptions(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: GameStateSnapshot,
): OpResultFor<'debugEditOptions'> {
  const runner = runnerFromSnapshot(snapshot, def);
  const editable: Record<string, DebugEditable> = {};
  try {
    for (const [name, cls] of runner.game._ctx.classRegistry) {
      const listed = debugEditableOf(cls as typeof GameElement);
      if (Object.keys(listed).length) editable[name] = listed;
    }
  } catch (err) {
    return errorResult(err);
  }
  const seats = runner.game.players.map((player) => ({ seat: player.seat, name: player.name }));
  return { success: true, ...stateEnvelope(runner, gameOptions.playerCount, def), editable, seats };
}

function handleDebugSaveState(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: GameStateSnapshot,
): OpResultFor<'debugSaveState'> {
  const runner = runnerFromSnapshot(snapshot, def);
  return { success: true, ...stateEnvelope(runner, gameOptions.playerCount, def), state: snapshot };
}

const NOT_A_SAVED_STATE = 'That file is not a saved game state. Load a file the debug panel saved, or one boardsmith dev --seed reads.';

// Loaded as a new game, as a --seed start is: its gameInstanceId is dropped, so every seat drops what it held of the game it replaces.
function handleDebugLoadState(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  op: Extract<Op, { type: 'debugLoadState' }>,
): OpResultFor<'debugLoadState'> {
  const state = op.state;
  if (!isRecord(state) || !isRecord(state.gameOptions) || !Array.isArray(state.actionHistory) || state.randomState === undefined ||
    (state.state === undefined && state.actionCheckpoints === undefined)) {
    return errorResult(NOT_A_SAVED_STATE, 'protocol');
  }
  if (state.gameType !== def.gameType) {
    return errorResult(`That state was saved from ${JSON.stringify(state.gameType)}, not this game (${JSON.stringify(def.gameType)}). Load a state this game saved.`, 'protocol');
  }
  const saved = state.gameOptions.playerCount;
  if (saved !== gameOptions.playerCount) {
    return errorResult(
      `That state was saved in a ${String(saved)}-player game, and this table seats ${gameOptions.playerCount}. ` +
        `Deal a ${String(saved)}-player game first, then load it.`,
      'protocol',
    );
  }
  const { gameInstanceId: _savedGame, ...position } = state as unknown as GameStateSnapshot;
  const runner = runnerFromSnapshot(position as GameStateSnapshot, def);
  return { success: true, ...stateEnvelope(runner, gameOptions.playerCount, def) };
}

/**
 * Execute one operation against the given snapshot and return the new snapshot
 * plus result data. Pure: no I/O, no module-level mutable state.
 *
 * @param gameOptions - Options used to construct or restore the game (must include playerCount)
 * @param snapshot - The current game state snapshot (null for `start`)
 * @param pendingState - The acting seat's persisted pending state (for multi-step selections)
 * @param hostOptions - Host-level session policy, kept apart from `gameOptions`,
 *   which persists into the snapshot and may hold a game option of the same name.
 *   `seedSnapshot`: a `start` op returns that seed's state envelope instead of a
 *   fresh start.
 *   `randomness: 'forbidden'` declares an order-entry session: every random draw
 *   throws `RandomnessForbiddenError`, which surfaces as an error OpResult with no
 *   snapshot, so the prior state is kept. Pair it with `seedSnapshot`: a fresh
 *   start whose setup shuffles fails.
 *   `debug: true` allows the debug ops (`DEBUG_OP_TYPES`); without it each is
 *   refused. The executor cannot tell which seat asked, so a host that allows
 *   debug ops must itself make sure a seat-view op's `player` is the asking seat.
 */
export async function executeOp<T extends ExecutableOp['type']>(
  definition: GameDefinitionLike,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: unknown,
  pendingState: Record<string, unknown> | null,
  op: OpOfType<T>,
  hostOptions?: ExecuteOpHostOptions | null,
): Promise<OpResultFor<T>> {
  const clock = hostOptions?.measurePhases === true ? { startedAt: Date.now(), restore: 0, serialize: 0 } : undefined;
  const result = await runOp(definition, gameOptions, snapshot, pendingState, op, hostOptions, clock);
  // TypeScript cannot carry the switch's narrowing out to a generic return type, so it is asserted once here.
  return withPhaseMs(result, clock) as OpResultFor<T>;
}

/** The host's session policy for one op (see {@link executeOp}). */
export interface ExecuteOpHostOptions {
  teachingDisabled?: boolean;
  seedSnapshot?: GameStateSnapshot;
  /** A start op opens from the game's scenario of this name (see {@link GameDefinitionLike.scenarios}). */
  scenario?: string;
  randomness?: RandomnessPolicy;
  debug?: boolean;
  /**
   * Keep every per-action checkpoint instead of only those back to the turn
   * start, so debug time travel and rewind reach the first action.
   * `boardsmith dev` sets it on every op. A hosted table leaves it off, and
   * `debug` does not imply it: a debug op asking for an index older than the
   * turn start is refused with the reason.
   */
  fullHistory?: boolean;
  /**
   * The host's instant for this op, epoch ms, read from its own clock as it
   * runs the op. It is what `game.stepOpenFor()` measures with, and
   * the instant a step this op opens opened at. Host options are the host's
   * alone, so no client can set it. Leave it out and a game whose rules read
   * the step clock refuses the op, saying so.
   */
  now?: number;
  /**
   * With `seedSnapshot`: the seed is the game in progress carried onto edited
   * rules (`boardsmith dev`'s rules reload), not a new game, so its open
   * timed step keeps the instant it opened, as the host keeps its deadline.
   * Without it, the step opens again at `now`.
   */
  keepStepClock?: boolean;
  /** Report where the snapshot's bytes are (`snapshotSize`) on every op that runs the game. */
  measureSnapshot?: boolean;
  /**
   * Report how long each phase of the op took (`phaseMs`) on every op that runs
   * the game. Off by default: a deployed Cloudflare Worker's clock advances
   * only on I/O, so inside one op every phase reads 0 ms.
   */
  measurePhases?: boolean;
}

function handleExitTutorial(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snap: GameStateSnapshot,
  op: Extract<Op, { type: 'exitTutorial' }>,
): OpResultFor<'exitTutorial'> {
  const runner = runnerFromSnapshot(snap, def);
  const refusal = exitTutorial(runner.game as Game, op.player);
  if (refusal) return errorResult(refusal, 'protocol');
  return { success: true, ...stateEnvelope(runner, gameOptions.playerCount, def) };
}

type DebugOp = Extract<ExecutableOp, { type: DebugOpType }>;

function isDebugOp(op: ExecutableOp): op is DebugOp {
  return DEBUG_OP_TYPES.has(op.type);
}

function runDebugOp(ctx: DebugOpContext, op: DebugOp): OpResult {
  const handler = DEBUG_OP_HANDLERS[op.type] as (ctx: DebugOpContext, op: DebugOp) => OpResult;
  return handler(ctx, op);
}

async function runOp(
  definition: GameDefinitionLike,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: unknown,
  pendingState: Record<string, unknown> | null,
  op: ExecutableOp,
  hostOptions: ExecuteOpHostOptions | null | undefined,
  phaseClock: PhaseClock | undefined,
): Promise<OpResult> {
  try {
    // Debug ops read every seat's history and edit outside the rules, so they are off unless the host turns them on (#481).
    const debugRefused = debugOpRefusal(op, hostOptions?.debug === true);
    if (debugRefused) return debugRefused;
    const teachingDisabled = hostOptions?.teachingDisabled ?? false;
    const randomness: RandomnessPolicy = hostOptions?.randomness ?? 'allowed';
    const history = hostOptions?.fullHistory === true ? 'full' : 'turn';
    const def: RunnerDef = {
      ...definition,
      randomness,
      now: hostOptions?.now,
      checkpoints: { ...definition.checkpoints, history },
      measureSnapshot: hostOptions?.measureSnapshot,
      phaseClock,
    };
    const { playerCount } = gameOptions;
    // Checked by name since playerCount < undefined is false, which would pass every bound check (#354).
    if (def.minPlayers === undefined || def.maxPlayers === undefined) {
      return errorResult(
        `Game "${def.gameType}" declares no minPlayers/maxPlayers, so it has no table to seat ` +
          'anybody at. This is a world-only bundle: create a world of it instead of a session.',
        'protocol',
      );
    }
    if (playerCount < def.minPlayers || playerCount > def.maxPlayers) {
      return errorResult(
        `playerCount ${playerCount} is outside the allowed range (${def.minPlayers}-${def.maxPlayers})`,
        'protocol',
      );
    }

    if (op.type === 'start') {
      return handleStart(def, gameOptions, op, hostOptions);
    }

    const snap = snapshot as GameStateSnapshot;

    const stale = refuseStaleSubmission(snap, op);
    if (stale) return stale;
    if (isDebugOp(op)) return runDebugOp({ def, gameOptions, snap, pendingState }, op);

    switch (op.type) {
      case 'action':
        return handleAction(def, gameOptions, snap, op);
      case 'expireSeat':
        return handleExpireSeat(def, gameOptions, snap, op);
      case 'selectionStep':
        return await handleSelectionStep(def, gameOptions, snap, pendingState, op);
      case 'resolveChoices':
        return handleResolveChoices(def, gameOptions, snap, pendingState, op);
      case 'cancelAction':
        return handleCancelAction(def, gameOptions, snap, pendingState, op);
      case 'reoffer': {
        const runner = runnerFromSnapshot(snap, def);
        // The clock can change which actions a seat is offered, not only why one is greyed (#1545).
        runner.game.refreshAwaitingActions();
        return { success: true, ...stateEnvelope(runner, gameOptions.playerCount, def) };
      }
      case 'undo':
        return handleUndo(def, gameOptions, snap, op);
      case 'restoreEarlier':
        return handleRestoreEarlier(def, gameOptions, snap, op);
      case 'hint':
        return await handleHint(def, gameOptions, snap, op, teachingDisabled);
      case 'heatmapToggle':
        return await handleHeatmapToggle(def, gameOptions, snap, op, teachingDisabled);
      case 'botSuggest':
      case 'botPosition':
        // Refused up front: an MCTS playout draws thousands of times, and naming the mode makes it fixable.
        if (randomness === 'forbidden') {
          return errorResult(
            'bot turns are unavailable in an order-entry session: bot playouts ' +
            'consume randomness, which this session forbids.',
            'protocol',
          );
        }
        return op.type === 'botSuggest' ? await handleBotSuggest(def, snap, op) : handleBotPosition(def, snap, op);
      case 'exitTutorial':
        return handleExitTutorial(def, gameOptions, snap, op);
      case 'externalCheck':
        return handleExternalCheck(def, snap, op);
      case 'externalApply':
        return handleExternalApply(def, gameOptions, snap, op);
      case 'externalAdvance':
        return handleExternalAdvance(def, gameOptions, snap, op);
    }
    // op is never here, so an op without a case is a compile error; only a caller that bypassed the type arrives.
    const unhandled: never = op;
    return errorResult(
      `executeOp does not run '${(unhandled as { type: unknown }).type}' ops. A host lifecycle op ` +
        '(demoStart, demoStop, demoControl, convertSeatToBot) goes to SnapshotSessionHost.handleOp; ' +
        'any other op must be one ExecutorOp or DevOp names.',
      'protocol',
    );
  } catch (err) {
    return unexpectedErrorResult(err);
  }
}
