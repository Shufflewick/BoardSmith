import type { Game, GameClass, TutorialDefinition, Annotation, ElementRef, FlowState, FollowUpOffer } from '../engine/index.js';
import type { BotMove, BotStrategy } from '../bot/types.js';
import type { HistoryEntry } from '../engine/action/types.js';
import { ErrorCode, type ChoiceWithRefs, type MultiSelectBounds, type OrderedListBounds, type ValidElement } from '../types/protocol.js';
import { canSeatAct, availableActionsForSeat, flowBoundaryKey, PlayerFacingError, toPublicFlowState } from '../engine/index.js';
import { withDevDetail } from '../engine/action/rules-error.js';
import { dueSeatOffers, describeRefused } from '../engine/flow/seat-activity.js';
import type { BoundaryKeyState } from '../engine/index.js';
import type { HeatmapEntry, SerializedFlowDebugInfo, SeatPendingAction, WarningEntry } from './types.js';
import { validateTutorialDefinition, autoAdvanceTutorial } from '../engine/tutorial/progress.js';
import { learnerSeatRefusal, startTutorial } from '../engine/tutorial/start.js';
import { executeDebugCommand, type GameCommand } from './debug-command.js';
import {
  GameRunner,
  type GameStateSnapshot,
  type CheckpointPolicy,
  type RunnerCheckpointPolicy,
  type UndoPolicy,
} from '../runtime/index.js';
import { restoreEarlierSnapshot, describeCheckpointAbsence } from '../runtime/runner.js';
import type { RandomnessPolicy } from '../engine/element/game.js';
import { snapshotTree } from '../engine/utils/index.js';
import { createBot, parseBotLevel } from '../bot/index.js';
import { searchSeat } from '../bot/seat-move.js';
import { describeMoveForHint, DEST_KEYS } from './move-summary.js';
import { PERSIST_KEY, PERSIST_PRIVATE_KEY, type PersistCommit } from '../persistence/persistence.js';
import { PickHandler } from './pick-handler.js';
import { picksFromSeat } from '../engine/element/seat-placeholders.js';
import { missingFieldMessage } from './parse-executor-op.js';
import { restorePolicies, runnerFromSnapshot, withHostState } from './runner-from-snapshot.js';
import { declaredGameOptionsOf } from './game-option-selection.js';
import {
  offerFollowUp,
  buildPlayerState,
  buildSpectatorView,
  computeElementDiff,
  type ElementChanges,
  serializeFlowDebugInfo,
  undoRefusal,
  decideUndo,
  debuggingOffMessage,
  pendingActionForSeat,
} from './utils.js';

/**
 * The staleness token a SUBMISSION carries: the identity of the flow position
 * the submission was composed against ({@link flowBoundaryKey}).
 *
 * Specification: `docs/simultaneous-and-interrupt-semantics.md`.
 *
 * **REQUIRED, deliberately.** An optional token is a bypass that every
 * un-updated caller takes by default and silently, which is the exact defect
 * this field exists to close: a submission that names no round lands in
 * whichever round the game happens to be in when it arrives. The compile error
 * at each caller IS the migration.
 *
 * The engine MINTED this value (it rides out on every broadcast as
 * `meta.turnBoundary.key`) and is being handed it back. It is compared for
 * **equality and nothing else** — never parsed, never derived from. Equality or
 * refusal.
 *
 * It can only ever REJECT. `canPlayerAct`/`dueSeats`/the game author's
 * conditions remain the sole authorities on legality; a correct key buys
 * nothing. There is no `?? flowBoundaryKey(current)` fallback anywhere, on any
 * path — an absent key is refused, never defaulted.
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
  | { type: 'start' }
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
       * hop would drop. `null` skips an optional selection (#594).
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
  | { type: 'botSuggest'; seats: Array<{ seat: number; level?: string }> };

/**
 * The ops only `boardsmith dev` sends. `executeOp` runs them, each behind its
 * own gate: the debug family needs `hostOptions.debug`, and the teaching ops
 * are refused when `hostOptions.teachingDisabled` is set. A platform executor
 * does not accept them ({@link parseExecutorOp} refuses every one).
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
  | { type: 'debugDeckView' }
  | { type: 'debugDeckViewAt'; actionIndex: number }
  | { type: 'restoreEarlier'; snapshot: unknown }
  | { type: 'startTutorial'; player: number }
  | { type: 'exitTutorial'; player: number }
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

// The Record makes an unlisted debug op a compile error, so none slips past the debug gate (#481).
const DEBUG_OP_TYPE_MAP: Record<DebugOpType, true> = {
  debugHistory: true,
  debugStateAt: true,
  debugStateDiff: true,
  debugActionTraces: true,
  debugFlowState: true,
  debugCustomData: true,
  debugRewind: true,
  debugReorder: true,
  debugTransfer: true,
  debugShuffle: true,
  debugDeckView: true,
  debugDeckViewAt: true,
};
export const DEBUG_OP_TYPES: ReadonlySet<Op['type']> = new Set(Object.keys(DEBUG_OP_TYPE_MAP) as DebugOpType[]);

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
  debugDeckView: true,
  debugDeckViewAt: true,
  botSuggest: true,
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
   * CHOICES_EVALUATION_ERROR for a pick's refusal), and a code is never invented for one that gave
   * none. The engine's own protocol refusals carry their own code
   * (STALE_SUBMISSION), and an op that crashed carries ENGINE_ERROR (#1045).
   */
  errorCode?: ErrorCode;
  category: OpFailureCategory;
}

/**
 * The game after an op, on every op that runs the game (all but a choices
 * query). It holds the state ONCE: the flow state and the winners the game
 * declared are read out of `snapshot` (`snapshot.flowState`,
 * `snapshot.winners`, or `flowStateOf`/`isCompleteOf`/`winnersOf` from
 * `boardsmith/session`), never reported a second time beside it (#536).
 *
 * `playerViews` (indexed by seat - 1) and `spectatorView` are for the host to
 * publish. Neither is a reply to the seat that sent the op: a host shapes its
 * reply from the op's own fields.
 */
export interface StateEnvelope {
  snapshot: GameStateSnapshot;
  playerViews: unknown[];
  /**
   * Public observer view: seat 0, no hidden information, no action metadata.
   * The same `{ flowState, state }` shape as a player view.
   */
  spectatorView: unknown;
  /**
   * The flow position for the debug panel, computed once for every seat (the
   * same serializer the session broadcast and `debugFlowState` use).
   */
  flowDebugInfo: SerializedFlowDebugInfo;
  /**
   * What the game asked the host to store (#527): the values of its reserved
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
   * return value (BUG-017). Reaches only the caller of this op, never a view.
   */
  data?: Record<string, unknown>;
  /** `ActionResult.message` from the action this op executed (BUG-012). */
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
    /** The acting seat's half-made selection, or `null` once the action completed or was dropped. */
    pendingState: Record<string, unknown> | null;
    actionComplete?: boolean;
  };
  resolveChoices: {
    choices?: ChoiceWithRefs[];
    validElements?: ValidElement[];
    multiSelect?: MultiSelectBounds;
    /**
     * The ordered-list bounds of the step this answered (#249, #480), resolved
     * against the selections already made. Absent on a step that is not an
     * ordered list.
     */
    orderedList?: OrderedListBounds;
    warnings?: WarningEntry[];
  };
  cancelAction: Record<never, never>;
  reoffer: Record<never, never>;
  /**
   * `'seat'`: only the undoing seat's own part went back, in a step that undoes
   * per seat (#1526), and every other seat's state is as it was. `'game'`: the
   * whole game was restored, and what every seat held against it is stale.
   */
  undo: { undoScope: 'seat' | 'game' };
  /**
   * The game's kept action history, oldest first. Entry `i` is action
   * `actionHistoryBase + i`; the base is absent while no action was dropped
   * (`checkpoints: { actionHistory: 'undo' }`, #997).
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
  /** The game as `toJSON()` writes it: every element, none hidden from any seat. */
  debugDeckView: { view: ReturnType<Game['toJSON']> };
  /** As `debugDeckView`, for the game as it stood after the action asked for. */
  debugDeckViewAt: { view: ReturnType<Game['toJSON']> };
  restoreEarlier: Record<never, never>;
  startTutorial: Record<never, never>;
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
    | { botPlayer: number; suggestedAction: string; suggestedArgs: Record<string, unknown>; botStalled?: undefined; botWaiting?: undefined }
    | {
        botPlayer?: undefined;
        suggestedAction?: undefined;
        suggestedArgs?: undefined;
        /**
         * A bot seat that was due but could not choose a move (#29): the bot
         * failed, or found nothing it could search from its seat's view. A
         * host reports it and holds the seat back until the game changes.
         */
        botStalled?: { seat: number; reason: string };
        /**
         * A bot seat that was due and chose to wait (#1537): the game's
         * `candidateMoves` returned no moves for it. `until` is the host
         * instant, epoch ms, at which its moves change by the step clock; a
         * host asks the seat again then, or when the game changes.
         */
        botWaiting?: { seat: number; until?: number };
      };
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
 * bot's search and a hint or heatmap change nothing and answer one caller
 * (#450, #675, #816), and the host's lifecycle ops publish through the host itself.
 */
type StatelessOpType = 'resolveChoices' | 'botSuggest' | 'hint' | 'heatmapToggle' | HostOp['type'];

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
 * reached the session host. The time is never part of the engine's history or
 * snapshot, which stay clock-free (#54). `executeOp` holds no clock, so its
 * entries carry none; `SnapshotSessionHost` adds the times it recorded (#547).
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
   * so a real game class is assignable with no cast (#138). The previous
   * `new (...args: unknown[]) => unknown` was satisfied by NO game class at
   * all — `unknown[]` is not assignable to a constructor's `GameOptions`
   * parameter — so every call site erased the class with an assertion, which
   * is the one thing this field exists to prevent.
   */
  gameClass: GameClass;
  gameType: string;
  /**
   * The TABLE's seat range, optional for the same reason it is optional on
   * {@link GameDefinition}: a world game has no table roster. Every op in this
   * module runs a table, so a caller that reaches one has already established
   * the counts exist.
   */
  minPlayers?: number;
  maxPlayers?: number;
  /**
   * Optional tutorial definition — threaded un-serialized into each runner
   * this module builds (`handleStart`, `runnerFromSnapshot`, `runnerFromCheckpoint`).
   * When present, `buildPlayerState` emits `hasTutorial: true` in the learner seat's broadcast.
   */
  tutorial?: TutorialDefinition;
  /**
   * Optional bot configuration — passed to `createBot` by EVERY op that builds a
   * bot: botSuggest, hint, and heatmapToggle. Provides the MCTS hooks
   * (`objectives`, `moveOrdering`, `playoutPolicy`, `threatResponseMoves`,
   * `candidateMoves`, `uctConstant`) plus `hintTargetFromMove` for per-game board-highlight
   * extraction. A bot built without it searches with generic defaults, so any op
   * that skips it plays a materially different (and worse) game than the one the
   * game author configured. When absent entirely, hint/heatmap ops return a
   * protocol error (fail-loud: no bot config → no hint available).
   */
  bot?: BotStrategy;
  /**
   * Optional per-action undo checkpoint retention policy — threaded into EVERY
   * runner this module builds (fresh, restored, and checkpoint-restored alike).
   * It is declared on the game definition rather than carried in the snapshot
   * precisely because every stateless op rebuilds its runner from scratch: a
   * policy that lived in the snapshot could be silently lost by any op that
   * forgot to copy it forward. Absent: checkpoints back to the turn start
   * (the default; see `RunnerCheckpointPolicy`).
   */
  checkpoints?: CheckpointPolicy;
  /**
   * Optional undo policy — read off the runner by `decideUndo`, the one undo
   * rule `handleUndo` and every seat's `canUndo` share. Declared on the game definition (never carried in the
   * snapshot) for the same reason as `checkpoints`: every stateless op rebuilds
   * its runner, and a policy living in the snapshot could be dropped by any op
   * that forgot to copy it forward. Absent: no random fence (the default).
   */
  undo?: UndoPolicy;
}

// randomness is written from hostOptions every time, so a bundle can never declare or smuggle it.
type RunnerDef = GameDefinitionLike & {
  readonly randomness: RandomnessPolicy;
  readonly now?: number;
  readonly checkpoints: RunnerCheckpointPolicy & { readonly history: 'turn' | 'full' };
};

/**
 * Each seat's published view, indexed by seat - 1: its cut of the flow state and
 * its state, with each action's opening element pick answered where the seat
 * sees every candidate, so opening it costs no round trip (#1615).
 */
export function buildViews(runner: GameRunner, playerCount: number): unknown[] {
  const flowState = runner.getFlowState();
  const picks = new PickHandler(runner);
  return Array.from({ length: playerCount }, (_, i) => {
    const state = buildPlayerState(runner, i + 1, { includeActionMetadata: true });
    picks.answerOpeningPicks(i + 1, state.actionMetadata);
    return { flowState: toPublicFlowState(flowState, i + 1), state };
  });
}

function stateEnvelope(runner: GameRunner, playerCount: number): StateEnvelope {
  // getSnapshot records the op's checkpoint, so it runs before any view reads canUndo (#385).
  const taken = runner.getSnapshot();
  const playerViews = buildViews(runner, playerCount);
  const spectatorView = buildSpectatorView(runner);
  const reofferAt = runner.reofferAt();
  const snapshot = reofferAt === undefined ? taken : { ...taken, reofferAt };
  return {
    snapshot,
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
 * The refusal for a debug op that may not run, or null when it may (#481).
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
 * It names what happened and what to do, and nothing else — no frame path, no
 * file, no internal identifier (T-68-14). And it leaves the seat a way forward:
 * after this refusal the seat can still act in the CURRENT round.
 */
export const STALE_SUBMISSION_MESSAGE =
  'The round you acted in has closed; reload to see the current round.';

// Keyed on the presence of boundaryKey, so any op given one is guarded without a list to keep in step.
function refuseStaleSubmission(snapshot: GameStateSnapshot | null, op: ExecutableOp): OpFailure | undefined {
  if (!('boundaryKey' in op)) return undefined;
  if (op.boundaryKey === flowBoundaryKey(snapshot?.flowState as BoundaryKeyState | undefined)) return undefined;
  // Its own error code, so a host can tell a normal stale refusal apart without reading the message (#535).
  return errorResult(STALE_SUBMISSION_MESSAGE, 'protocol', ErrorCode.STALE_SUBMISSION);
}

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
  seedSnapshot?: GameStateSnapshot,
  keepStepClock?: boolean,
): OpResultFor<'start'> {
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
    if (keepStepClock !== true) runner.game.reopenStepClock();
    return {
      success: true,
      ...stateEnvelope(runner, gameOptions.playerCount),
    };
  }

  const effectiveOptions = def.tutorial
    ? { ...gameOptions, tutorial: def.tutorial }
    : gameOptions;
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

  runner.start();

  return {
    success: true,
    ...stateEnvelope(runner, gameOptions.playerCount),
  };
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
    ...stateEnvelope(runner, gameOptions.playerCount),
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
  return { success: true, ...stateEnvelope(runner, gameOptions.playerCount) };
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
    ...stateEnvelope(runner, gameOptions.playerCount),
    pendingState: step.pendingState,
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
    ...stateEnvelope(runner, gameOptions.playerCount),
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
    return { success: true, undoScope: 'seat', ...stateEnvelope(runner, gameOptions.playerCount) };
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
    ...stateEnvelope(restored, gameOptions.playerCount),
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
    return errorResult('Teaching features are disabled for this session.', 'protocol');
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
    return errorResult('Teaching features are disabled for this session.', 'protocol');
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

function handleStartTutorial(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: GameStateSnapshot,
  op: Extract<Op, { type: 'startTutorial' }>,
  teachingDisabled: boolean,
): OpResultFor<'startTutorial'> {
  if (teachingDisabled) {
    return errorResult('Teaching features are disabled for this session.', 'protocol');
  }
  if (!def.tutorial) {
    return errorResult('No tutorial definition on this game.', 'protocol');
  }
  validateTutorialDefinition(def.tutorial);
  const seatRefusal = learnerSeatRefusal(def.tutorial.learnerSeat, op.player, gameOptions.playerCount);
  if (seatRefusal) return errorResult(seatRefusal, 'protocol');
  const runner = runnerFromSnapshot(snapshot, def);
  const refusal = startTutorial(runner.game as Game, def.tutorial, op.player);
  if (refusal) return errorResult(refusal, 'protocol');
  return { success: true, ...stateEnvelope(runner, gameOptions.playerCount) };
}

async function handleBotSuggest(
  def: RunnerDef,
  snapshot: GameStateSnapshot,
  op: Extract<Op, { type: 'botSuggest' }>,
): Promise<OpResultFor<'botSuggest'>> {
  const runner = runnerFromSnapshot(snapshot, def);
  const flowState = runner.getFlowState();
  if (!flowState?.awaitingInput || flowState.complete) return { success: true };
  const due = selectDueBotSeat(flowState, runner.game as Game, new Set(op.seats.map((s) => s.seat)));
  if (due === undefined) return { success: true };
  if ('stalled' in due) return { success: true, botStalled: due.stalled };
  const botPlayer = due.seat;

  const seatLevel = op.seats.find((s) => s.seat === botPlayer)?.level;
  // def.bot carries the game's MCTS hooks; without it a bot treats resign as an ordinary move and can resign on move one.
  const bot = createBot(
    runner.game as Game,
    def.gameClass,
    def.gameType,
    botPlayer,
    parseBotLevel(seatLevel ?? 'medium'),
    def.bot,
  );

  // A bot that throws stalls its own seat, not the session, or a simultaneous round could wait forever (#29).
  let found: Awaited<ReturnType<typeof searchSeat>>;
  try {
    found = await searchSeat(bot);
  } catch (error) {
    console.error(`[BoardSmith] Bot for seat ${botPlayer} failed to choose a move:`, error);
    return { success: true, botStalled: { seat: botPlayer, reason: 'The bot failed while choosing a move.' } };
  }
  if ('wait' in found) return { success: true, botWaiting: { seat: botPlayer, ...found.wait } };
  if ('stall' in found) {
    return {
      success: true,
      botStalled: {
        seat: botPlayer,
        reason: found.stall ?? 'The bot had no move it could search from this seat\'s view.',
      },
    };
  }
  return {
    success: true,
    botPlayer,
    suggestedAction: found.move.action,
    suggestedArgs: found.move.args as Record<string, unknown>,
  };
}

function runnerFromCheckpoint(
  def: RunnerDef,
  snap: GameStateSnapshot,
  actionIndex: number,
  options?: { discardBufferedAnimations: true },
): GameRunner | null {
  const runner = GameRunner.fromCheckpoint(snap, actionIndex, def.gameClass, { ...restorePolicies(def), ...options });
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
  return { success: true, ...stateEnvelope(runner, gameOptions.playerCount) };
}

function handleDebugHistory(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: GameStateSnapshot,
): OpResultFor<'debugHistory'> {
  const runner = runnerFromSnapshot(snapshot, def);
  return {
    success: true,
    ...stateEnvelope(runner, gameOptions.playerCount),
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
    ...stateEnvelope(runners.current, gameOptions.playerCount),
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
    ...stateEnvelope(current, gameOptions.playerCount),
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
    ...stateEnvelope(runner, gameOptions.playerCount),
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
    ...stateEnvelope(runner, gameOptions.playerCount),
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
    ...stateEnvelope(runner, gameOptions.playerCount),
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
    ...stateEnvelope(runner, gameOptions.playerCount),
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
    ...stateEnvelope(runners.current, gameOptions.playerCount),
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
  return { success: true, ...stateEnvelope(restored, gameOptions.playerCount) };
}

function handleDebugCommand(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: GameStateSnapshot,
  command: GameCommand,
): OpResultFor<'debugReorder' | 'debugTransfer' | 'debugShuffle'> {
  const runner = runnerFromSnapshot(snapshot, def);
  const result = executeDebugCommand(runner.game as Game, command);
  if (!result.success) {
    return errorResult(result.error ?? 'Debug command failed');
  }
  return { success: true, ...stateEnvelope(runner, gameOptions.playerCount) };
}

/**
 * Execute one operation against the given snapshot and return the new snapshot
 * plus result data. Pure: no I/O, no module-level mutable state.
 *
 * @param def          - Game definition (class + metadata)
 * @param gameOptions  - Options used to construct/restore the game (must include playerCount)
 * @param snapshot     - The current game state snapshot (null for `start`)
 * @param pendingState - The acting seat's persisted pending state (for multi-step selections)
 * @param op           - The operation to execute
 * @param hostOptions  - Host-level session policy, threaded SEPARATELY from
 *                       `gameOptions` (WR-04, phase 131). `teachingDisabled`
 *                       must never live in `gameOptions`: a game may name its
 *                       own option `teachingDisabled` (the D-01 collision),
 *                       and `gameOptions` flows into the Game constructor →
 *                       `_constructorOptions` → `snapshot.gameOptions`, which
 *                       would persist a transient host flag inside game state.
 *                       Mirrors how `pendingState` is threaded positionally.
 *                       `seedSnapshot` (FEAT-01/168-02) follows the same
 *                       rule: a `start` op with a seed threaded here returns
 *                       that seed's state envelope instead of a fresh start.
 *                       `randomness: 'forbidden'` (#18) declares an
 *                       ORDER-ENTRY session: pure intent capture, no draws.
 *                       Every random draw then throws
 *                       `RandomnessForbiddenError`, which surfaces as an error
 *                       OpResult with NO snapshot, so the prior state is
 *                       preserved. It belongs here, per op, because the host is
 *                       the only authority on what kind of session this is —
 *                       and a session that never draws is provably immune to
 *                       re-rolling by undo, by reordering, and by abandoning
 *                       the session and starting a new one (a fresh `start`
 *                       mints a new seed). An order-entry session is normally
 *                       paired with `seedSnapshot`: a fresh start whose setup
 *                       shuffles would (correctly) fail here.
 *                       `debug: true` (#481) allows the debug ops
 *                       (`DEBUG_OP_TYPES`); without it each is refused. The
 *                       executor cannot tell which seat asked, so a host that
 *                       allows debug ops must itself make sure a seat-view op's
 *                       `player` is the asking seat, as `SnapshotSessionHost`
 *                       does.
 */
export async function executeOp<T extends ExecutableOp['type']>(
  definition: GameDefinitionLike,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: unknown,
  pendingState: Record<string, unknown> | null,
  op: OpOfType<T>,
  hostOptions?: ExecuteOpHostOptions | null,
): Promise<OpResultFor<T>> {
  // TypeScript cannot carry the switch's narrowing out to a generic return type, so it is asserted once here.
  return (await runOp(definition, gameOptions, snapshot, pendingState, op, hostOptions)) as OpResultFor<T>;
}

/** The host's session policy for one op (see {@link executeOp}). */
export interface ExecuteOpHostOptions {
  teachingDisabled?: boolean;
  seedSnapshot?: GameStateSnapshot;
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
   * runs the op (#1532). It is what `game.stepOpenFor()` measures with, and
   * the instant a step this op opens opened at. Host options are the host's
   * alone, so no client can set it. Leave it out and a game whose rules read
   * the step clock refuses the op, saying so.
   */
  now?: number;
  /**
   * With `seedSnapshot`: the seed is the game in progress carried onto edited
   * rules (`boardsmith dev`'s rules reload, #343), not a new game, so its open
   * timed step keeps the instant it opened, as the host keeps its deadline
   * (#1535). Without it, the step opens again at `now`.
   */
  keepStepClock?: boolean;
}

function handleExitTutorial(
  def: RunnerDef,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snap: GameStateSnapshot,
  op: Extract<Op, { type: 'exitTutorial' }>,
): OpResultFor<'exitTutorial'> {
  if (!def.tutorial) {
    return errorResult('No tutorial definition on this game.', 'protocol');
  }
  if (op.player < 1 || op.player > gameOptions.playerCount) {
    return errorResult(
      `Invalid player seat ${op.player}: must be between 1 and ${gameOptions.playerCount}.`,
      'protocol',
    );
  }
  const runner = runnerFromSnapshot(snap, def);
  const current = runner.game.tutorialProgress.get(op.player);
  runner.game.tutorialProgress.set(op.player, {
    stepId: current?.stepId ?? null,
    status: 'exited',
  });
  return { success: true, ...stateEnvelope(runner, gameOptions.playerCount) };
}

async function runOp(
  definition: GameDefinitionLike,
  gameOptions: { playerCount: number; [key: string]: unknown },
  snapshot: unknown,
  pendingState: Record<string, unknown> | null,
  op: ExecutableOp,
  hostOptions: ExecuteOpHostOptions | null | undefined,
): Promise<OpResult> {
  try {
    // Debug ops read every seat's history and edit outside the rules, so they are off unless the host turns them on (#481).
    const debugRefused = debugOpRefusal(op, hostOptions?.debug === true);
    if (debugRefused) return debugRefused;
    const teachingDisabled = hostOptions?.teachingDisabled ?? false;
    const randomness: RandomnessPolicy = hostOptions?.randomness ?? 'allowed';
    const history = hostOptions?.fullHistory === true ? 'full' : 'turn';
    const def: RunnerDef = { ...definition, randomness, now: hostOptions?.now, checkpoints: { ...definition.checkpoints, history } };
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
      return handleStart(def, gameOptions, hostOptions?.seedSnapshot, hostOptions?.keepStepClock);
    }

    const snap = snapshot as GameStateSnapshot;

    const stale = refuseStaleSubmission(snap, op);
    if (stale) return stale;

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
        return { success: true, ...stateEnvelope(runner, gameOptions.playerCount) };
      }
      case 'undo':
        return handleUndo(def, gameOptions, snap, op);
      case 'debugHistory':
        return handleDebugHistory(def, gameOptions, snap);
      case 'debugStateAt':
        return handleDebugStateAt(def, gameOptions, snap, op);
      case 'debugStateDiff':
        return handleDebugStateDiff(def, gameOptions, snap, op);
      case 'debugActionTraces':
        return handleDebugActionTraces(def, gameOptions, snap, op);
      case 'debugFlowState':
        return handleDebugFlowState(def, gameOptions, snap, pendingState, op);
      case 'debugCustomData':
        return handleDebugCustomData(def, gameOptions, snap, op);
      case 'debugDeckView':
        return handleDebugDeckView(def, gameOptions, snap);
      case 'debugDeckViewAt':
        return handleDebugDeckViewAt(def, gameOptions, snap, op);
      case 'debugRewind':
        return handleDebugRewind(def, gameOptions, snap, op);
      case 'restoreEarlier':
        return handleRestoreEarlier(def, gameOptions, snap, op);
      case 'debugReorder':
        return handleDebugCommand(def, gameOptions, snap, {
          type: 'REORDER_CHILD',
          elementId: op.cardId,
          targetIndex: op.targetIndex,
        });
      case 'debugTransfer':
        return handleDebugCommand(def, gameOptions, snap, {
          type: 'MOVE',
          elementId: op.cardId,
          destinationId: op.targetDeckId,
          position: op.position,
        });
      case 'debugShuffle':
        return handleDebugCommand(def, gameOptions, snap, {
          type: 'SHUFFLE',
          spaceId: op.deckId,
        });
      case 'hint':
        return await handleHint(def, gameOptions, snap, op, teachingDisabled);
      case 'heatmapToggle':
        return await handleHeatmapToggle(def, gameOptions, snap, op, teachingDisabled);
      case 'botSuggest':
        // Refused up front: an MCTS playout draws thousands of times, and naming the mode makes it fixable.
        if (randomness === 'forbidden') {
          return errorResult(
            'bot turns are unavailable in an order-entry session: bot playouts ' +
            'consume randomness, which this session forbids.',
            'protocol',
          );
        }
        return await handleBotSuggest(def, snap, op);
      case 'startTutorial':
        return handleStartTutorial(def, gameOptions, snap, op, teachingDisabled);
      case 'exitTutorial':
        return handleExitTutorial(def, gameOptions, snap, op);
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
