import { secureRandomHex } from '../utils/secure-random.js';
import { NOTHING_CHANGED, rulesErrorSentence, withDevDetail } from '../engine/action/rules-error.js';
import { evaluateConditionWithTrace } from '../engine/action/action.js';
import {
  createActionCheckpoint,
  checkpointAt,
  checkpointCount,
  FlowHaltedError,
  canSeatAct,
  availableActionsForSeat,
  followUpForSeat,
  type Game,
  type GameOptions,
  type Player,
  isSeatExpiry,
  isExternalResult,
  type ActionResult,
  type FlowState,
  type ActionCheckpointWindow,
  type HeadCheckpoint,
  type PendingActionState,
  type CheckpointPolicy,
  type UndoPolicy,
  type PendingExternalWork,
} from '../engine/index.js';
import type { ExternalAccepted, ExternalRefusal } from '../engine/flow/external-result.js';
import {
  serializeAction,
  deserializeAction,
  createRunnerSnapshot,
  snapshotTree,
  snapshotFlowState,
  createPlayerView,
  createAllPlayerViews,
  type GameStateSnapshot,
  type PlayerStateView,
} from '../engine/utils/index.js';
import { isDebugEdit } from '../engine/action/types.js';
import type {
  SerializedAction,
  SerializedSeatExpiry,
  SerializedSeatUndo,
  SerializedExternalResult,
  DebugEdit,
  HistoryEntry,
} from '../engine/action/types.js';
import type { LogEviction, RandomnessPolicy } from '../engine/element/game.js';
import { ErrorCode, type GameOptionDefinition } from '../types/protocol.js';
import { fillGameOptionDefaults } from '../session/game-option-selection.js';
import { PlayerFacingError } from '../engine/errors.js';
import { constructGame, animationFloorOf, type AnimationFloor } from '../engine/element/game.js';
import { acceptsSubmission } from '../engine/utils/enumerate-moves.js';
import type { RandomState } from '../utils/random.js';
import type { MessageEntry } from '../engine/index.js';
import { withHeldFollowUp } from '../engine/flow/engine.js';
import type { OpenPicks, SeatUndoStack, SeatUndoState } from '../engine/utils/snapshot.js';
import { checkpointWithTree, dropOldest, pushHead, replaceHead, startChain, type CheckpointChain } from '../engine/utils/checkpoint-chain.js';
import { executeDebugEdit, type DebugEditResult } from './debug-edit.js';
import { seatUndoStepStart, treeWithSeatRestored, watchSeatOp, type SeatOp } from './seat-undo.js';

/**
 * A game's `CheckpointPolicy` plus the one retention choice that belongs to the
 * HOST, never to the game: how much history to keep below the hard cap.
 *
 * - `'turn'` (the default): keep checkpoints back to the start of the current
 *   action-step frame, the oldest point any seat's undo can restore, and drop
 *   everything older. A saved game then stops growing with the action count.
 * - `'full'`: keep every checkpoint, so debug time travel and rewind reach the
 *   first action. `boardsmith dev` runs this way
 *   (`ExecuteOpHostOptions.fullHistory`).
 *
 * A game's `max` caps either.
 */
export interface RunnerCheckpointPolicy extends CheckpointPolicy {
  history?: 'turn' | 'full';
}

/**
 * Options for creating a game runner.
 *
 * `O` is the options type the game class itself declares, inferred from
 * `GameClass`'s constructor, so a game's own options (Hex's `boardSize`, say)
 * can be set in `gameOptions`. `gameOptions` is checked against it and never
 * widens it.
 */
export interface GameRunnerOptions<G extends Game, O extends GameOptions = GameOptions> {
  /** Game class constructor */
  GameClass: new (options: O) => G;
  /** Game type identifier */
  gameType: string;
  /** Options passed to game constructor */
  gameOptions: NoInfer<O>;
  /** Per-action undo checkpoint retention. Default: back to the turn start. */
  checkpoints?: RunnerCheckpointPolicy;
  /**
   * Whether this session may consume randomness at all. Default: `'allowed'`.
   *
   * `'forbidden'` makes every draw throw `RandomnessForbiddenError`, for
   * order-entry or intent-capture play (`hostOptions.randomness`). It applies to
   * the whole session, not one action, because only drawing zero times stops a
   * player re-rolling by undo and redo, or by starting a new session.
   *
   * A snapshot does not carry it, so every restore must pass it again: a restore
   * without it allows draws for the rest of the session.
   */
  randomness?: RandomnessPolicy;
  /**
   * The game's declared undo policy (`GameDefinition.undo`). Default: no
   * random fence. A host building a replacement runner reads it back from
   * `undoPolicy`.
   */
  undo?: UndoPolicy;
  /**
   * The game's option declarations (boardsmith.json's `gameOptions`), when the
   * host has them: a new game starts with every declared option it was not
   * given at its default. A restore (`fromSnapshot`) never passes them, so a
   * save keeps the options it started with.
   */
  declaredGameOptions?: Readonly<Record<string, GameOptionDefinition>>;
  /**
   * Whoever runs this runner throws it away when an op fails and keeps the
   * game from before the op, as a host does. A failed action then tells the
   * player nothing was changed, even where the runner itself could not undo
   * it.
   */
  discardsFailedOps?: boolean;
}

/** The policies every restore re-supplies, since no snapshot carries them. */
export type RestorePolicies = Pick<GameRunnerOptions<Game>, 'checkpoints' | 'randomness' | 'undo'>;

/**
 * Result of performing an action through the runner
 */
export interface ActionExecutionResult {
  /** Whether the action succeeded */
  success: boolean;
  /** Error message if failed */
  error?: string;
  /**
   * Structured error code when a failure originates inside the runner.
   * Set at the point the error is detected so callers never have to re-infer
   * it from the message prose.
   */
  errorCode?: ErrorCode;
  /** The serialized action (for history) */
  serializedAction?: SerializedAction;
  /** Updated flow state */
  flowState?: FlowState;
  /**
   * `ActionResult.data` returned by the action's `execute()`: the only way an
   * action returns a computed value to the seat that took it. Private to that
   * seat: it is returned to this op's caller and is not part of `flowState` or
   * the seats' views, which go to the whole table.
   */
  data?: Record<string, unknown>;
  /** `ActionResult.message` returned by the action's `execute()`. */
  message?: string;
  /** `execute()` threw part way, so `runPickOp` says what it undid. */
  partiallyApplied?: boolean;
}

// The restored tree takes the live eviction count, since the log handed back is a slice of the live log (#803).
function checkpointWithLiveLog(
  checkpoint: HeadCheckpoint,
  log: MessageEntry[],
  live: LogEviction,
): { state: HeadCheckpoint['state']; messageLog: MessageEntry[] } {
  const state = {
    ...checkpoint.state,
    messagesEvicted: live.messagesEvicted,
    messagesEvictedPublic: live.messagesEvictedPublic,
    messagesEvictedTo: live.messagesEvictedTo,
    messagesShownFrom: live.messagesShownFrom,
  };
  const evicted = live.messagesEvicted ?? 0;
  // Negative when every line since the boundary was evicted, which restores nothing rather than guessing.
  return { state, messageLog: log.slice(0, Math.max(0, checkpoint.messageCount - evicted)) };
}

// Every live completion route logs halts here: nothing logs a halt when it is made, which keeps bot search copies quiet (#31, #1120).
function reportHalt(actionName: string, halt: FlowHaltedError): ActionExecutionResult {
  console.error(`[BoardSmith] The flow failed after action '${actionName}' was committed:`, halt.cause);
  return { success: false, error: halt.message, errorCode: ErrorCode.ENGINE_ERROR };
}

function failureCode(result: ActionResult | undefined): ErrorCode {
  return result?.rulesError ? ErrorCode.ENGINE_ERROR : ErrorCode.ACTION_EXECUTION_ERROR;
}

export function pickFailureCode(refused: { rulesError?: boolean }): ErrorCode {
  return refused.rulesError ? ErrorCode.ENGINE_ERROR : ErrorCode.INVALID_PICK;
}

// Harnesses with no wall clock start every game here, so no step deadline runs out unless every seat waits on the clock (#1535, #1541).
export const FROZEN_NOW = 0;

// A hang guard for settleExternalWork: an advance that never reaches a result would otherwise loop forever.
const MAX_SETTLE_ADVANCES = 100_000;

const PARTIAL_CHANGES_KEPT =
  'The action failed part way through, and the game may still hold its partial changes, ' +
  'because per-action checkpoints are turned off for this session so it could not be undone. ' +
  'Check the board before playing on, or restart the game from a save.';

function historyBefore(snapshot: GameStateSnapshot, actionIndex: number): HistoryEntry[] {
  const base = snapshot.actionHistoryBase ?? 0;
  if (actionIndex < base) {
    throw new Error(
      `This snapshot has a checkpoint at action ${actionIndex} but its history starts at action ${base}. ` +
      'The runner keeps both itself, so this is a BoardSmith bug; please report it.',
    );
  }
  return snapshot.actionHistory.slice(0, actionIndex - base);
}

/** Why a seat may not take an action now, as a pick or a submission is answered. */
type Refusal = { error: string; errorCode: ErrorCode };

function refusalNotYourTurn(flowState: FlowState | undefined, seat: number): Refusal | undefined {
  return canSeatAct(flowState, seat) ? undefined : { error: "It's not your turn.", errorCode: ErrorCode.NOT_YOUR_TURN };
}

/**
 * GameRunner manages game execution with action history tracking
 * and provides serialization utilities for client-server sync
 */
export class GameRunner<G extends Game = Game, O extends GameOptions = GameOptions> {
  /** The game instance */
  readonly game: G;

  /** Game type identifier */
  readonly gameType: string;

  /**
   * The game's history: every action taken, and every seat the host closed at
   * a deadline. Entry `i` is action `actionHistoryBase + i`.
   */
  readonly actionHistory: HistoryEntry[] = [];

  /**
   * How many actions `checkpoints: { actionHistory: 'undo' }` has dropped from
   * the front of `actionHistory`.
   */
  actionHistoryBase = 0;

  /** How many actions this game has recorded, dropped ones included: every action index counts from here. */
  get actionCount(): number {
    return this.actionHistoryBase + this.actionHistory.length;
  }

  private checkpoints: CheckpointChain | undefined;

  private openPicks: OpenPicks | undefined;

  private readonly checkpointPolicy_: Required<RunnerCheckpointPolicy>;

  private readonly undoPolicy_: Required<UndoPolicy>;

  /**
   * The action-history length when the most recent
   * `execute({ irreversible: true })` flow node completed. Undo and rewind may
   * not cross it. An ordinary `execute()` never moves it, since a checkpoint
   * restore reproduces its effects (see `ExecuteConfig.irreversible`). Carried
   * through `getSnapshot` and `fromSnapshot`, and clamped to the restore point
   * by `fromCheckpoint`.
   */
  executeBarrierIndex = 0;

  /**
   * How many restores (undo, rewind, host-driven restore) this timeline has
   * undergone. Advanced only by `fromCheckpoint` and `restoreEarlierSnapshot`,
   * and carried through snapshots by `fromSnapshot`.
   *
   * Published to every seat as `PlayerGameState.restoreEpoch`: a change tells
   * the client that every element id it captured is stale. See
   * `GameStateSnapshot.restoreEpoch`.
   */
  restoreEpoch = 0;

  /**
   * How many times each seat took back its own action in a step that undoes
   * per seat, keyed by seat. Seat N is told `restoreEpochFor(N)`. See
   * `GameStateSnapshot.seatRestoreEpochs`.
   */
  seatRestoreEpochs: Record<string, number> = {};

  /**
   * How many other seats' undos in steps that undo per seat changed what each
   * seat (0 for the spectator) sees, keyed by seat. Seat N is told
   * `othersUndoEpochs[N]`. See `GameStateSnapshot.othersUndoEpochs`.
   */
  othersUndoEpochs: Record<string, number> = {};

  /**
   * Each seat's own undo in the open step that undoes per seat. Read it
   * through {@link seatUndoStack}, which drops it once its step is over.
   * Carried through `getSnapshot`/`fromSnapshot`; a checkpoint restore starts
   * without it, since it belongs to the position being left.
   */
  seatUndo: SeatUndoState | undefined;

  /** The restore count `seat` is told: every restore, and its own undos in steps that undo per seat. */
  restoreEpochFor(seat: number): number {
    return this.restoreEpoch + (this.seatRestoreEpochs[String(seat)] ?? 0);
  }

  /** How many other seats' undos changed what `seat` sees. */
  othersUndoEpochFor(seat: number): number {
    return this.othersUndoEpochs[String(seat)] ?? 0;
  }

  /** `seat`'s own undo in the open step that undoes per seat, or none when no such step is open. */
  seatUndoStack(seat: number): SeatUndoStack | undefined {
    const stepStart = seatUndoStepStart(this.game, this.actionCount);
    return stepStart !== undefined && this.seatUndo?.stepStart === stepStart ? this.seatUndo.seats[String(seat)] : undefined;
  }

  /**
   * Run `seat`'s cancel of the action it started, checked for the open step's
   * per-seat undo like its picks are.
   * @internal
   */
  runCancelOp(seat: number, actionName: string | undefined, run: () => void): void {
    this.asSeatOp(seat, { action: actionName, cancel: true }, run);
    const seats = this.openPicks?.seats.filter((s) => s !== seat) ?? [];
    this.openPicks = seats.length > 0 ? { ...this.openPicks!, seats } : undefined;
  }

  private asSeatOp<R>(seat: number, op: SeatOp, run: () => R): R {
    const settle = this.checkpointPolicy_.enabled ? watchSeatOp(this, seat, op) : undefined;
    const result = run();
    settle?.();
    return result;
  }

  /**
   * Take back `seat`'s last action in the open step that undoes per seat: put
   * the seat's own `Player` and follow-up back as they were before it, and the
   * board elements a `.seatUndoable()` action changed, withdraw the log lines
   * it wrote to the seat, and leave everything else as it is. Recorded as a
   * history entry, and told to `seat` through its restore epoch and to each
   * other seat that sees the change through its `othersUndoEpoch`. Throws
   * when the seat has nothing to take back.
   */
  undoSeatAction(seat: number): void {
    const stack = this.seatUndoStack(seat);
    const entry = stack?.entries.pop();
    if (!stack || !entry) {
      throw new Error(`Seat ${seat} has no action of its own to take back in the open step.`);
    }
    this.game.withdrawMessages(stack.opening?.lines ?? []);
    delete stack.opening;
    this.ensureHeadCheckpoint();
    const viewers = [0, ...this.game.players.map((player) => player.seat)].filter((viewer) => viewer !== seat);
    const view = (viewer: number) => JSON.stringify(this.game.toJSONForPlayer(viewer));
    const viewsBefore = viewers.map(view);
    const tree = treeWithSeatRestored(this.game, seat, entry);
    const flow = withHeldFollowUp(this.game.getFlowState()!, seat, entry.followUp);
    this.game.withdrawMessages(entry.lines);
    this.restoreGame(tree, this.game.messages, flow, this.game._ctx.sequence, this.game.getRandomState());
    // Compared before the reopen, which can end the step and run the flow on: those changes are moves, not the undo.
    viewers.forEach((viewer, i) => {
      if (view(viewer) !== viewsBefore[i]) this.othersUndoEpochs[String(viewer)] = this.othersUndoEpochFor(viewer) + 1;
    });
    this.game.reopenSimultaneousSeat(seat);
    this.actionHistory.push({ kind: 'seatUndo', player: seat });
    this.seatRestoreEpochs[String(seat)] = (this.seatRestoreEpochs[String(seat)] ?? 0) + 1;
  }

  /**
   * Which game this is. Minted the first time it is read, adopted from the
   * snapshot by `fromSnapshot`, and kept by `fromCheckpoint`, since an undo is
   * the same game and `restoreEpoch` is what says it moved.
   *
   * Published to every seat as `PlayerGameState.gameInstanceId`. With
   * `restoreEpoch` it names the game tree a client's element ids came from, so
   * a client can tell "New game" from an ordinary re-broadcast.
   */
  get gameInstanceId(): string {
    this.#gameInstanceId ??= secureRandomHex(16, "name a new game's instance", 'restore the game from a snapshot that carries its gameInstanceId');
    return this.#gameInstanceId;
  }

  set gameInstanceId(id: string) {
    this.#gameInstanceId = id;
  }

  #gameInstanceId: string | undefined;

  // Not persisted: a fresh FlowEngine counts from 0, so fromSnapshot re-baselines this after every restore.
  private lastSeenIrreversibleCommits = 0;

  // Called from captureCheckpoint, where the whole op has settled, since a trailing execute() can run after history was pushed.
  private recordExecuteBarrierAdvance(): void {
    const completions = this.game.getIrreversibleCommitCount();
    if (completions !== this.lastSeenIrreversibleCommits) {
      this.lastSeenIrreversibleCommits = completions;
      this.executeBarrierIndex = this.actionCount;
    }
  }

  /**
   * Random seed, for deterministic replay: `gameOptions.seed` when given,
   * otherwise the seed the game generated for itself, so every run is
   * replayable.
   */
  readonly seed?: string;

  readonly #discardsFailedOps: boolean;

  constructor(options: GameRunnerOptions<G, O>) {
    this.#discardsFailedOps = options.discardsFailedOps ?? false;
    this.gameType = options.gameType;
    this.checkpointPolicy_ = {
      max: options.checkpoints?.max ?? Number.POSITIVE_INFINITY,
      enabled: options.checkpoints?.enabled ?? true,
      history: options.checkpoints?.history ?? 'turn',
      actionHistory: options.checkpoints?.actionHistory ?? 'all',
    };
    this.undoPolicy_ = {
      fenceRandomRewind: options.undo?.fenceRandomRewind ?? false,
    };
    if (this.checkpointPolicy_.max < 1) {
      throw new Error(
        `checkpoints.max must be at least 1 (got ${this.checkpointPolicy_.max}). ` +
        `Use checkpoints: { enabled: false } to turn checkpointing off entirely.`,
      );
    }

    // Passed as constructor options because games draw randomness in their constructors, before any later setting could forbid it.
    this.game = constructGame(options.GameClass, {
      ...fillGameOptionDefaults(options.declaredGameOptions, options.gameOptions),
      randomness: options.randomness,
    });

    this.seed =
      options.gameOptions.seed ??
      (this.game.getConstructorOptions().seed as string | undefined);
  }

  /**
   * Stamp the host's instant, epoch ms, on the ops that follow: what
   * `game.stepOpenFor()` measures with, and when a step opened by them
   * opened. A host stamps each op from its own clock as it runs it; a test
   * stamps whatever instant it needs. It starts a fresh {@link reofferAt}.
   */
  setNow(now: number): void {
    this.game._hostNow = now;
    this.game._reofferAt = undefined;
  }

  /**
   * The earliest host instant, epoch ms, at which a `game.stepOpenFor()` read
   * since the last {@link setNow} answers differently, or undefined when none
   * answered "not yet". Read after building the views: an offer an action's
   * `disabled` greyed by the step clock is out of date from then.
   */
  reofferAt(): number | undefined {
    return this.game._reofferAt;
  }

  /**
   * Start the game flow
   */
  start(): FlowState {
    const flowState = this.game.startFlow();
    this.captureCheckpoint();
    return flowState;
  }

  /**
   * Refresh the per-action undo checkpoint for the current action count, and
   * apply the retention policy.
   *
   * The checkpoint at action count `k` holds the latest state observed while
   * `k` actions are recorded: entries below the head stay frozen, the head is
   * overwritten with the current state, and entries ahead of it (redo state
   * left by an undo) are dropped. Call it after every state change, including
   * each pick that changes the game, so the head holds the complete
   * turn-boundary state undo restores. Once the count moves on, the entry left
   * holds the state before the first pick taken at it (`openPicks`). Build a
   * seat's state only after it has run for the op: `canUndo` reads the window
   * it leaves.
   *
   * Then the window is trimmed oldest first: back to the turn start unless
   * the host keeps full history, and to `checkpoints.max` when the game sets
   * one. See `RunnerCheckpointPolicy` and `docs/state-size.md`.
   */
  captureCheckpoint(): void {
    // Recorded before the disabled-checkpoints return: the barrier fences undo, it is not part of undo's payload.
    this.recordExecuteBarrierAdvance();

    const len = this.actionCount;
    const undoReach = this.undoReach();
    this.dropUnreadHistory(undoReach);
    if (!this.checkpointPolicy_.enabled) return;

    const head = createActionCheckpoint(this.game);
    const next = this.checkpoints && this.extendedChain(this.checkpoints, len, head);
    if (!next) {
      this.checkpoints = startChain(len, head);
      this.openPicks = undefined;
      return;
    }

    const keepFrom = undoReach ?? next.baseIndex;
    const excess = Math.max(keepFrom - next.baseIndex, next.older.length + 1 - this.checkpointPolicy_.max);
    this.checkpoints = excess > 0 ? dropOldest(next, excess) : next;
  }

  // The count only moves forward one action at a time, so any other step means no window to extend.
  private extendedChain(chain: CheckpointChain, actionCount: number, head: HeadCheckpoint): CheckpointChain | undefined {
    const step = actionCount - chain.baseIndex - chain.older.length;
    if (step === 0) return replaceHead(chain, head);
    if (step !== 1) return undefined;
    const before = this.openPicks?.before;
    this.openPicks = undefined;
    return pushHead(before ? replaceHead(chain, before) : chain, head);
  }

  private undoReach(): number | undefined {
    if (this.checkpointPolicy_.history === 'full') return undefined;
    const flow = this.getFlowState();
    if (flow?.seatUndo) return this.actionCount;
    return this.undoFloor(this.actionCount - (flow?.handoffUndo ? 1 : flow?.moveCount ?? 0));
  }

  private dropUnreadHistory(undoReach: number | undefined): void {
    if (undoReach === undefined || this.checkpointPolicy_.actionHistory !== 'undo') return;
    const drop = undoReach - 1 - this.actionHistoryBase;
    if (drop <= 0) return;
    this.actionHistory.splice(0, drop);
    this.actionHistoryBase += drop;
  }

  /**
   * The oldest action count at or after `from` that an undo may restore: the
   * action after the last `.notUndoable()` entry since `from`, or
   * `executeBarrierIndex`, whichever is later, and never before `from`. The one
   * definition of what undo cannot cross.
   */
  undoFloor(from: number): number {
    for (let i = this.actionHistory.length - 1; i >= from - this.actionHistoryBase && i >= 0; i--) {
      if (this.actionHistory[i].undoable === false) return Math.max(i + 1 + this.actionHistoryBase, this.executeBarrierIndex);
    }
    return Math.max(from, this.executeBarrierIndex);
  }

  /**
   * This runner's resolved checkpoint retention policy. A host building a
   * replacement runner (undo, rewind, HMR reload, new game) reads it from the
   * runner it replaces; one that does not loses the game's cap or the host's
   * history choice.
   */
  get checkpointPolicy(): Required<RunnerCheckpointPolicy> {
    return this.checkpointPolicy_;
  }

  /**
   * This runner's resolved undo policy. Carry it to a replacement runner as
   * with `checkpointPolicy`, or the random fence is lost.
   */
  get undoPolicy(): Required<UndoPolicy> {
    return this.undoPolicy_;
  }

  /**
   * The seeded RNG position recorded at the checkpoint for `actionIndex`, or
   * `undefined` when this runner holds no checkpoint there (never captured, or
   * dropped by the retention policy; ask `describeCheckpointAbsence` which).
   *
   * For the undo random fence (`UndoPolicy.fenceRandomRewind`): the generator
   * advances on draws and nothing else, so any difference from
   * `game.getRandomState()` means a draw was made in the span being rewound.
   */
  randomStateAt(actionIndex: number): RandomState | undefined {
    return checkpointAt(this.checkpoints, actionIndex).checkpoint?.randomState;
  }

  /**
   * The retained checkpoint window, in the shape a snapshot carries it. When it
   * holds nothing at an action index, ask `describeCheckpointAbsence` why.
   */
  checkpointWindow(): ActionCheckpointWindow | undefined {
    return this.checkpoints && { ...this.checkpoints, ...(this.openPicks && { openPicks: structuredClone(this.openPicks) }) };
  }

  private get headCheckpoint(): HeadCheckpoint | undefined {
    const chain = this.checkpoints;
    return chain && chain.baseIndex + chain.older.length === this.actionCount ? chain.head : undefined;
  }

  private ensureHeadCheckpoint(): void {
    if (this.checkpointPolicy_.enabled && !this.headCheckpoint) {
      this.captureCheckpoint();
    }
  }

  private rollbackToPreActionState(error: string | undefined): string {
    return this.undoneError(error, this.restoreHeadCheckpoint());
  }

  private undoneError(error: string | undefined, restored: boolean): string {
    const kept = error === undefined ? '' : `${error} `;
    return kept + (restored || this.#discardsFailedOps ? NOTHING_CHANGED : PARTIAL_CHANGES_KEPT);
  }

  private restoreHeadCheckpoint(): boolean {
    const checkpoint = this.headCheckpoint;
    if (!checkpoint) return false;
    if (!checkpoint.flowState) throw new Error('The checkpoint before the failed action holds no flow state, so the action cannot be rolled back.');
    const { state, messageLog } = checkpointWithLiveLog(checkpoint, this.game.messages ?? [], this.game.logEviction);
    this.restoreGame(state, messageLog, checkpoint.flowState, checkpoint.sequence, checkpoint.randomState);
    return true;
  }

  private restoreGame(
    tree: ReturnType<Game['toJSON']>,
    messageLog: MessageEntry[],
    flow: FlowState,
    sequence: number,
    random: RandomState,
  ): void {
    this.game.loadSerializedState(tree, { messageLog });
    this.game.rollBackFlow(flow);
    this.game._ctx.sequence = sequence;
    this.game.setRandomState(random);
    this.game._afterRestoreSubtree();
  }

  private versionBeforeExecute: number | undefined;

  /**
   * Run one op of a seat's pick-by-pick action so that, if it fails, it keeps
   * nothing: the game and the open action stay as they were before it, and
   * the game is put back to the head checkpoint, refreshed as the op begins.
   * An op that recorded the action (one whose flow then halted) is not undone,
   * nor is one that changed the game with checkpoints turned off, whose error
   * then says the game may still hold its changes. The op changed the game
   * when game code ran in it before `execute()` (the state version moved) or
   * something threw part way (`partiallyApplied`): an `execute()` that refuses
   * cleanly changed nothing, as `performAction` takes it. `undone` says the
   * game is as before the op; the caller then puts the seat's pending action
   * back as it was.
   * @internal
   */
  runPickOp<R extends { success: boolean; error?: string; partiallyApplied?: boolean }>(
    seat: number,
    pick: SeatOp,
    run: () => R,
  ): { result: R; undone: boolean } {
    const openPicks = this.openPicks;
    const done = this.asSeatOp(seat, pick, () => this.runPickOpUnwatched(seat, run));
    if (done.undone) this.openPicks = openPicks;
    return done;
  }

  private runPickOpUnwatched<R extends { success: boolean; error?: string; partiallyApplied?: boolean }>(seat: number, run: () => R): { result: R; undone: boolean } {
    const recorded = this.actionCount;
    this.captureCheckpoint();
    this.notePicksOpen(seat);
    const version = this.game._ctx._stateVersion;
    this.versionBeforeExecute = undefined;
    const result = run();
    if (result.success || this.actionCount !== recorded) return { result, undone: false };
    const changed = result.partiallyApplied || (this.versionBeforeExecute ?? this.game._ctx._stateVersion) !== version;
    if (!changed) return { result, undone: true };
    const restored = this.restoreHeadCheckpoint();
    const told = restored && !result.partiallyApplied ? result : { ...result, error: this.undoneError(result.error, restored) };
    return { result: told, undone: restored };
  }

  private notePicksOpen(seat: number): void {
    const before = this.openPicks?.before ?? this.headCheckpoint;
    if (!before) return;
    const seats = this.openPicks?.seats ?? [];
    this.openPicks = { before, seats: seats.includes(seat) ? seats : [...seats, seat] };
  }

  /**
   * Perform an action and record it in history
   */
  performAction(
    actionName: string,
    player: Player | number,
    args: Record<string, unknown>
  ): ActionExecutionResult {
    const seat = typeof player === 'number' ? player : player.seat;
    return this.asSeatOp(seat, { action: actionName, named: args }, () => this.performActionUnwatched(actionName, player, args));
  }

  private performActionUnwatched(
    actionName: string,
    player: Player | number,
    args: Record<string, unknown>
  ): ActionExecutionResult {
    const playerObj = typeof player === 'number'
      ? this.game.getPlayer(player)
      : player;

    if (!playerObj) {
      return {
        success: false,
        error: `Player not found`,
        errorCode: ErrorCode.INVALID_PLAYER,
      };
    }

    const playerIndex = playerObj.seat;

    if (!this.game.isAwaitingInput()) {
      return {
        success: false,
        error: 'Game is not awaiting input',
        errorCode: ErrorCode.NOT_AWAITING_INPUT,
      };
    }

    if (!this.game.canPlayerAct(playerIndex)) {
      return {
        success: false,
        error: `Not ${playerObj.name}'s turn`,
        errorCode: ErrorCode.NOT_YOUR_TURN,
      };
    }

    // Encoded before the move, so refs are pre-move positions, and only from picks the action's checks accepted (#1128).
    const unencodable = this.unencodableRefusal(actionName, playerObj, args);
    if (unencodable) return unencodable;
    const history = this.historyRecorder(actionName, playerObj, args);

    this.ensureHeadCheckpoint();
    const earlier = this.game.getLastActionResult();

    let flowState: FlowState;
    try {
      flowState = this.game.continueFlow(actionName, args, playerIndex, history.onAccepted);
    } catch (error) {
      if (error === history.failure) throw error;
      // A halt comes after the action committed, so it is recorded to keep history in step with the game state.
      if (error instanceof FlowHaltedError) {
        this.actionHistory.push(this.recorded(actionName, history.entry));
        return reportHalt(actionName, error);
      }
      // Only engine policy errors are written for players; other error text would leak internals (#47).
      if (!(error instanceof PlayerFacingError)) {
        console.error(`[BoardSmith] Flow failed during action '${actionName}':`, error);
      }
      return {
        success: false,
        error: error instanceof PlayerFacingError ? error.message : withDevDetail(rulesErrorSentence(actionName), error),
        errorCode: ErrorCode.ENGINE_ERROR,
      };
    }

    if (flowState.actionError) {
      // Read before the rollback, which restores a flow with no last action.
      const last = this.game.getLastActionResult();
      const failed = last === earlier ? undefined : last;
      // A throw out of execute() can leave partial changes the player is told never happened (#44).
      return {
        success: false,
        error: flowState.actionPartiallyApplied
          ? this.rollbackToPreActionState(flowState.actionError)
          : flowState.actionError,
        errorCode: failureCode(failed),
        flowState,
      };
    }

    const serializedAction = this.recorded(actionName, history.entry);
    this.actionHistory.push(serializedAction);

    // Read off the flow engine, not flowState, which is broadcast (BUG-017).
    const actionResult = this.game.getLastActionResult();

    return {
      success: true,
      serializedAction,
      flowState,
      data: actionResult?.data,
      message: actionResult?.message,
    };
  }

  private unencodableRefusal(
    actionName: string,
    player: Player,
    args: Record<string, unknown>
  ): ActionExecutionResult | undefined {
    const action = this.game.getAction(actionName);
    try {
      serializeAction(actionName, player, action ? this.game.getActionExecutor().picksOf(action, args) : args, this.game);
      return undefined;
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      if (acceptsSubmission(this.game, actionName, player.seat, args)) return undefined;
      return { success: false, error: error.message, errorCode: ErrorCode.INVALID_PICK };
    }
  }

  private historyRecorder(actionName: string, player: Player, args: Record<string, unknown>) {
    const history = {
      entry: undefined as SerializedAction | undefined,
      failure: undefined as unknown,
      onAccepted: (resolved: Record<string, unknown>): void => {
        try {
          history.entry = this.serializeForHistory(actionName, player, args, resolved);
        } catch (error) {
          history.failure = error;
          throw error;
        }
      },
    };
    return history;
  }

  private recorded(actionName: string, serializedAction: SerializedAction | undefined): SerializedAction {
    if (!serializedAction) {
      throw new Error(`Action '${actionName}' ran without its checks accepting its picks, so the move has no history entry.`);
    }
    return serializedAction;
  }

  private serializeForHistory(
    actionName: string,
    player: Player,
    args: Record<string, unknown>,
    resolved?: Record<string, unknown>
  ): SerializedAction {
    const actionDef = this.game.getAction(actionName);
    const isUndoable = actionDef?.undoable;

    let argsToSerialize = args;
    if (actionDef) {
      // Only the picks: a follow-up's other args are bound again by the engine on replay (#662).
      const executor = this.game.getActionExecutor();
      const sent = executor.picksOf(actionDef, args);
      argsToSerialize = resolved
        ? Object.fromEntries(Object.keys(sent).filter((name) => Object.hasOwn(resolved, name)).map((name) => [name, resolved[name]]))
        : executor.resolveArgs(actionDef, sent, player);
    }

    return serializeAction(
      actionName,
      player,
      argsToSerialize,
      this.game,
      isUndoable
    );
  }

  /**
   * Execute a fully collected pending action: record it and advance the flow
   * when it succeeds. Run it inside `runPickOp`, which puts the game back when
   * it fails. A flow that halts after the action is refused, as in
   * `performAction`, rather than thrown. A pick that is no longer on offer, or
   * the action's `validate`, refuses it before anything runs.
   * @internal
   */
  executeCollectedAction(pendingState: PendingActionState, playerPosition: number): ActionExecutionResult {
    const action = this.game.getAction(pendingState.actionName);
    const player = this.game.getPlayer(playerPosition);
    if (!action || !player) {
      throw new Error(`Cannot complete '${pendingState.actionName}' for seat ${playerPosition}: the game has no such action or seat.`);
    }
    const executor = this.game.getActionExecutor();
    const serializedAction = this.serializeForHistory(action.name, player, pendingState.collectedArgs);
    const refusal = executor.pendingActionRefusal(action, player, pendingState);
    if (refusal !== null) return { success: false, error: refusal, errorCode: ErrorCode.ACTION_EXECUTION_ERROR };
    this.versionBeforeExecute = this.game._ctx._stateVersion;
    const actionResult = executor.executePendingAction(action, player, pendingState);

    if (actionResult.success) {
      this.actionHistory.push(serializedAction);
      try {
        this.game.continueFlowAfterPendingAction(actionResult, playerPosition);
      } catch (error) {
        if (!(error instanceof FlowHaltedError)) throw error;
        return reportHalt(action.name, error);
      }
      return actionResult;
    }
    return { ...actionResult, errorCode: failureCode(actionResult) };
  }

  /**
   * Get the current flow state
   */
  getFlowState(): FlowState | undefined {
    return this.game.getFlowState() ?? undefined;
  }

  /**
   * Why `seat` may not take `actionName` right now, or `undefined` when the
   * flow currently offers it that action.
   *
   * A multi-step action is collected one selection at a time and runs when the
   * last arrives, without passing through the flow's own checks first. Every
   * pending-action path asks this, through `refusalToPick`, before any
   * selection is processed, so a pending action can never run on a finished
   * game or as another seat's move.
   *
   * A follow-up counts as offered only to the seat whose action published it
   * (`followUpForSeat`): that is how a chained action that the step does not
   * list is taken, and in a simultaneous step no other seat may take it.
   */
  refusalToAct(actionName: string, seat: number): Refusal | undefined {
    const flowState = this.getFlowState();
    return this.refusalToRun(actionName, flowState)
      ?? refusalNotYourTurn(flowState, seat)
      ?? this.refusalNotOffered(actionName, seat, flowState, false);
  }

  private refusalToRun(actionName: string, flowState: FlowState | undefined): Refusal | undefined {
    if (!this.game.getAction(actionName)) {
      return { error: `Action not found: ${actionName}`, errorCode: ErrorCode.ACTION_NOT_FOUND };
    }
    if (flowState?.complete || this.game.isFinished()) {
      return { error: 'The game is finished.', errorCode: ErrorCode.NOT_AWAITING_INPUT };
    }
    if (!flowState?.awaitingInput) {
      return { error: 'The game is not waiting for any action right now.', errorCode: ErrorCode.NOT_AWAITING_INPUT };
    }
    return undefined;
  }

  private refusalNotOffered(actionName: string, seat: number, flowState: FlowState | undefined, started: boolean): Refusal | undefined {
    const offered = availableActionsForSeat(flowState, seat).includes(actionName)
      || followUpForSeat(flowState, seat)?.action === actionName
      || (started && this.game.stepDeclaresAction(seat, actionName));
    if (offered) return undefined;
    return {
      error: `'${actionName}' is not one of your actions right now.`,
      errorCode: ErrorCode.ACTION_NOT_AVAILABLE,
    };
  }

  /**
   * Why `seat` may not take the next pick of its pending action `actionName`
   * now, or `undefined` when it may. `pending` is the seat's open pending state,
   * or `undefined` when the pick about to be processed starts the action. Ask
   * it before any pick is processed, then call `markStalePicks`; `takePick`
   * calls `notePickTaken` after each pick that leaves the action open.
   *
   * The flow must await the seat and offer it the action (`refusalToAct`); at
   * a later pick, the step need only list the action for the seat. Its
   * `condition` is evaluated as hosts evaluate it to show the action (with no
   * args), against the game as it stands:
   *
   * - At the first pick it must hold, as for a whole submission.
   * - At a later pick the action is refused only when the condition held right
   *   after the seat's own previous pick and does not hold now: another seat's
   *   move took it away, and completing it would record a move that is not
   *   legal where it is recorded.
   * - When the condition already failed right after the seat's own previous
   *   pick, the pick is not refused: the condition was checked before the
   *   action's own picks ran.
   *
   * Limit: once the action's own picks have ended the condition, another
   * seat's move that would also have ended it is not caught until the
   * condition holds again after one of the action's picks. A pending state
   * without `conditionHeld` is treated as the first pick.
   *
   * A held follow-up is offered by its chain, not its condition, so its
   * condition is not evaluated at all.
   */
  refusalToPick(
    actionName: string,
    seat: number,
    pending: PendingActionState | undefined,
  ): Refusal | undefined {
    const flowState = this.getFlowState();
    const blocked = this.refusalToRun(actionName, flowState);
    if (blocked) return blocked;
    const failed = this.failedConditionLabels(actionName, seat);
    const labels = failed.map((label) => `'${label}'`).join(' and ');
    if (pending?.conditionHeld === undefined) {
      const notYourTurn = refusalNotYourTurn(flowState, seat);
      if (notYourTurn) return notYourTurn;
      if (failed.length > 0) {
        return {
          error: `'${actionName}' is not available to you right now: ${labels} does not hold.`,
          errorCode: ErrorCode.ACTION_NOT_AVAILABLE,
        };
      }
      return this.refusalNotOffered(actionName, seat, flowState, false);
    }
    // Checked before the turn: the move that ended the condition can also have dropped the seat from the step (#1551).
    if (failed.length > 0 && pending.conditionHeld) {
      return {
        error: `'${actionName}' is no longer available to you: the game changed since your last choice, and ${labels} no longer holds.`,
        errorCode: ErrorCode.ACTION_NOT_AVAILABLE,
      };
    }
    return refusalNotYourTurn(flowState, seat) ?? this.refusalNotOffered(actionName, seat, flowState, true);
  }

  // Records whether the condition still holds after a pick, so the next pick's refusalToPick can tell what took it away.
  private notePickTaken(pending: PendingActionState, seat: number): void {
    pending.conditionHeld = this.failedConditionLabels(pending.actionName, seat).length === 0;
    pending.picksOnOffer = this.picksOnOffer(pending, seat);
  }

  /**
   * Before `seat`'s next pick of `pending`, mark each of its own picks that was
   * on offer right after its latest pick and is not now, for the action to
   * re-check when it runs. Only another action can have taken it in between.
   * @internal
   */
  markStalePicks(pending: PendingActionState, seat: number): void {
    if (!pending.picksOnOffer) return;
    const onOffer = this.picksOnOffer(pending, seat);
    const taken = pending.picksOnOffer.filter((name) => !onOffer.includes(name));
    if (taken.length > 0) pending.stalePicks = [...new Set([...(pending.stalePicks ?? []), ...taken])];
  }

  private picksOnOffer(pending: PendingActionState, seat: number): string[] {
    const action = this.game.getAction(pending.actionName)!;
    const executor = this.game.getActionExecutor();
    const player = this.game.getPlayer(seat)!;
    const bound = this.followUpArgsFor(pending.actionName, seat);
    const args = executor.resolveArgs(action, pending.collectedArgs, player);
    return action.selections
      .filter((selection) => args[selection.name] !== undefined
        && !Object.hasOwn(bound, selection.name)
        && executor.validateSelection(selection, args[selection.name], player, args, action.name).valid)
      .map((selection) => selection.name);
  }

  private failedConditionLabels(actionName: string, seat: number): string[] {
    const action = this.game.getAction(actionName);
    const player = this.game.getPlayer(seat);
    if (!action?.condition || !player) return [];
    if (followUpForSeat(this.getFlowState(), seat)?.action === actionName) return [];
    const { details } = evaluateConditionWithTrace(
      action.condition,
      { game: this.game, player, args: {} },
      `action '${actionName}'`,
    );
    return details.filter((detail) => !detail.passed).map((detail) => detail.label);
  }

  /**
   * A host closing a seat whose deadline passed, on any step, timed or not:
   * host deadlines always win. When `seat` holds a follow-up and the step does
   * not offer `seat` the idle action `actionName`, the follow-up is dropped and
   * the seat's part ends, and the new flow state is returned. Otherwise
   * returns `undefined`, and the host runs the idle action as the seat's own
   * action, which, when the step offers it, also drops the seat's follow-up.
   */
  closeExpiredHeldSeat(seat: number, actionName: string): FlowState | undefined {
    if (!followUpForSeat(this.getFlowState(), seat)) return undefined;
    if (this.refusalToAct(actionName, seat) === undefined) return undefined;
    return this.expireHeldSeat(seat);
  }

  /**
   * The host running the idle action `actionName` as `seat`'s own action because
   * the seat's time ran out. Recorded as never undoable, as a seat expiry is: the
   * seat did not choose it, and undoing it would hand back a step whose time is up.
   */
  performIdleAction(actionName: string, seat: number, args: Record<string, unknown>): ActionExecutionResult {
    return this.asSeatOp(seat, { action: actionName, named: args }, () => {
      const recorded = this.actionCount;
      const result = this.performActionUnwatched(actionName, seat, args);
      const entry = this.actionHistory.at(-1);
      if (this.actionCount > recorded && entry && 'name' in entry) {
        entry.undoable = false;
        entry.timedOut = true;
      }
      return result;
    });
  }

  private expireHeldSeat(seat: number): FlowState {
    return this.asSeatOp(seat, {}, () => {
      this.ensureHeadCheckpoint();
      const state = this.game.expireHeldSeat(seat);
      this.actionHistory.push({ kind: 'seatExpiry', player: seat, undoable: false });
      return state;
    });
  }

  /** The work an open external-result step waits on, or undefined when none is open. */
  pendingExternalWork(): PendingExternalWork | undefined {
    return this.getFlowState()?.external;
  }

  /** Check a reported result for the pending external work `id`, changing nothing. */
  checkExternalResult(id: string, report: unknown): ExternalAccepted | ExternalRefusal {
    return this.game.checkExternalResult(id, report);
  }

  /**
   * Apply a reported result to the pending external work `id` and run the flow on, recorded as never
   * undoable. Refused, changing nothing, when `id` is not the work pending now or the step's
   * `validate` refuses the report.
   */
  applyExternalResult(id: string, report: unknown): ExternalAccepted | ExternalRefusal {
    const step = this.pendingExternalWork()?.step;
    const applied = this.committingExternalResult(() => this.game.applyExternalResult(id, report));
    if (applied.ok) this.recordAndContinue(step!, id, applied);
    return applied;
  }

  /**
   * Run one unit of the pending external work `id`'s trusted computation, keeping its progress in the
   * game, and apply the result once the computation reaches it, as {@link applyExternalResult} does.
   */
  advanceExternalWork(id: string): { ok: true; applied?: ExternalAccepted } | ExternalRefusal {
    const step = this.pendingExternalWork()?.step;
    const advanced = this.committingExternalResult(() => this.game.advanceExternalWork(id));
    if (advanced.ok && advanced.applied) this.recordAndContinue(step!, id, advanced.applied);
    return advanced;
  }

  /** Run every pending external step's trusted computation to its result, as a host with no reports would. */
  settleExternalWork(): void {
    for (let work = this.pendingExternalWork(); work; work = this.pendingExternalWork()) {
      this.settleExternalStep(work);
    }
  }

  // Each settle also checks the browser's report against the trusted result, so a game's own tests catch the two disagreeing.
  private settleExternalStep(work: PendingExternalWork): void {
    const built = this.game.checkBuiltExternalReport(work.id);
    if (!built.ok) throw new Error(`Step '${work.step}' refuses the report its own report() builds: ${built.reason}`);
    for (let advances = 0; advances < MAX_SETTLE_ADVANCES; advances++) {
      const advanced = this.advanceExternalWork(work.id);
      if (!advanced.ok) throw new Error(advanced.reason);
      if (advanced.applied) return refuseDisagreement(work.step, advanced.applied, built);
    }
    throw new Error(
      `Step '${work.step}' was advanced ${MAX_SETTLE_ADVANCES} times without reaching a result. ` +
        'Its advance must reach a result in a bounded number of units.',
    );
  }

  // A throw from the game's own hooks keeps nothing: the game goes back to the head checkpoint, as a failed action's does.
  private committingExternalResult<R>(commit: () => R): R {
    this.ensureHeadCheckpoint();
    try {
      return commit();
    } catch (error) {
      this.restoreHeadCheckpoint();
      throw error;
    }
  }

  // Recorded before the flow runs on, so a flow that halts after the result keeps history in step with the game, as performAction does.
  private recordAndContinue(step: string, id: string, { result }: ExternalAccepted): void {
    this.actionHistory.push({ kind: 'externalResult', step, id, result, undoable: false });
    this.game.continueAfterExternalResult();
  }

  /**
   * Apply a debug panel edit and record it in the history, so an undo or rewind
   * to before it takes it back and a replay applies it again.
   */
  applyDebugEdit(edit: DebugEdit): DebugEditResult {
    // Captured first, so the checkpoint at the count before the edit holds the state the edit changes.
    this.captureCheckpoint();
    const result = executeDebugEdit(this.game, edit);
    if (!result.success) {
      this.restoreHeadCheckpoint();
      return result;
    }
    this.game.countDebugEdit();
    this.actionHistory.push({ kind: 'debugEdit', edit });
    return result;
  }

  private replayExternalResult(entry: SerializedExternalResult): void {
    const replayed = this.committingExternalResult(() => this.game.replayExternalResult(entry.id, entry.result));
    if (!replayed.ok) throw new Error(`Replay failed at the result of step '${entry.step}': ${replayed.reason}`);
    this.recordAndContinue(entry.step, entry.id, replayed);
  }

  /**
   * The args `seat`'s held follow-up was published with, when it holds one
   * naming `actionName`; otherwise none. They are the engine's: a client never
   * sends them.
   */
  followUpArgsFor(actionName: string, seat: number): Record<string, unknown> {
    const followUp = followUpForSeat(this.getFlowState(), seat);
    return followUp?.action === actionName ? followUp.args ?? {} : {};
  }

  /**
   * When `pendingState` is `seat`'s held follow-up, bind the args the follow-up
   * was published with before any client pick: a follow-up runs with those,
   * and a pick they answer is passed over, whatever the client sends for it.
   * Every pending action is started through this.
   * @internal
   */
  bindFollowUpArgs(pendingState: PendingActionState, seat: number): void {
    Object.assign(pendingState.collectedArgs, this.followUpArgsFor(pendingState.actionName, seat));
  }

  /**
   * Take one pick of a seat's open pick-by-pick action: check it is the pick
   * the action is at, make it, and say whether the action is now complete. It
   * does not run the action: the caller does, with `executeCollectedAction`.
   * @internal
   */
  takePick(pendingState: PendingActionState, playerPosition: number, selectionName: string, value: unknown) {
    const action = this.game.getAction(pendingState.actionName);
    if (!action) {
      return { success: false as const, error: `Action not found: ${pendingState.actionName}`, errorCode: ErrorCode.ACTION_NOT_FOUND };
    }
    const player = this.game.getPlayer(playerPosition);
    if (!player) {
      return { success: false as const, error: `Player not found: ${playerPosition}`, errorCode: ErrorCode.INVALID_PLAYER };
    }
    const selection = action.selections[pendingState.currentSelectionIndex];
    if (!selection) {
      return { success: false as const, error: 'No current selection', errorCode: ErrorCode.PICK_NOT_FOUND };
    }
    if (selection.name !== selectionName) {
      return {
        success: false as const,
        error: `Expected selection at index ${pendingState.currentSelectionIndex}, got ${selectionName} at index ${action.selections.findIndex(s => s.name === selectionName)}`,
        errorCode: ErrorCode.PICK_NOT_FOUND,
      };
    }

    const executor = this.game.getActionExecutor();
    const result = executor.processSelectionStep(action, player, pendingState, selectionName, value);
    if (!result.success) return { success: false as const, error: result.error, errorCode: pickFailureCode(result) };

    const complete = executor.isPendingActionComplete(action, pendingState);
    if (!complete) this.notePickTaken(pendingState, playerPosition);
    return { success: true as const, complete };
  }

  /**
   * Get a complete snapshot of the game state, including the per-action undo
   * checkpoints. The head checkpoint is refreshed first (see
   * `captureCheckpoint`), so it holds any change made since the latest action,
   * less any pick made since (`ActionCheckpointWindow.openPicks`).
   */
  getSnapshot(): GameStateSnapshot {
    this.captureCheckpoint();
    return {
      ...createRunnerSnapshot(this.game, this.gameType, this.actionHistory, this.seed, this.checkpointWindow()),
      ...(this.actionHistoryBase > 0 && { actionHistoryBase: this.actionHistoryBase }),
      executeBarrierIndex: this.executeBarrierIndex,
      restoreEpoch: this.restoreEpoch,
      ...(Object.keys(this.seatRestoreEpochs).length > 0 && { seatRestoreEpochs: { ...this.seatRestoreEpochs } }),
      ...(Object.keys(this.othersUndoEpochs).length > 0 && { othersUndoEpochs: { ...this.othersUndoEpochs } }),
      ...(this.seatUndo && seatUndoStepStart(this.game, this.actionCount) === this.seatUndo.stepStart && { seatUndo: structuredClone(this.seatUndo) }),
      gameInstanceId: this.gameInstanceId,
    };
  }

  /**
   * Get the game state from a player's perspective
   */
  getPlayerView(playerPosition: number): PlayerStateView {
    return createPlayerView(this.game, playerPosition);
  }

  /**
   * Get views for all players
   */
  getAllPlayerViews(): PlayerStateView[] {
    return createAllPlayerViews(this.game);
  }

  /**
   * Check if the game is complete
   */
  isComplete(): boolean {
    return this.game.getFlowState()?.complete ?? false;
  }

  /**
   * Get winners (if game is complete)
   */
  getWinners(): Player[] {
    return this.game.getWinners();
  }

  /**
   * Replay a game from its history: every action is performed again, and every
   * seat the host closed at a deadline is closed again, in order. Throws, naming the
   * entry, when the rules no longer accept one, and when the history no longer
   * starts at action 0 (`checkpoints: { actionHistory: 'undo' }`).
   */
  static replay<G extends Game>(
    options: GameRunnerOptions<G>,
    { actionHistory: history, actionHistoryBase }: Pick<GameStateSnapshot, 'actionHistory' | 'actionHistoryBase'>
  ): GameRunner<G> {
    if (actionHistoryBase) {
      throw new Error(
        `Cannot replay this game: its history starts at action ${actionHistoryBase}, because the game keeps only ` +
        `the history undo needs (checkpoints: { actionHistory: 'undo' }). Replay needs every action from the start.`,
      );
    }
    const runner = new GameRunner(options);
    runner.start();

    for (const entry of history) {
      if (isExternalResult(entry)) {
        runner.replayExternalResult(entry);
        continue;
      }
      if (isDebugEdit(entry)) {
        const edited = runner.applyDebugEdit(entry.edit);
        if (!edited.success) throw new Error(`Replay failed at a debug edit: ${edited.error}`);
        continue;
      }
      if (!('name' in entry)) {
        runner.replaySeatEntry(entry);
        continue;
      }
      const { actionName, player, args } = deserializeAction(entry, runner.game);
      const result = runner.performAction(actionName, player, args);

      if (!result.success) {
        throw new Error(`Replay failed at action ${entry.name}: ${result.error}`);
      }
    }

    return runner;
  }

  private replaySeatEntry(entry: SerializedSeatExpiry | SerializedSeatUndo): void {
    const expiry = isSeatExpiry(entry);
    try {
      if (expiry) this.expireHeldSeat(entry.player);
      else this.undoSeatAction(entry.player);
    } catch (error) {
      throw new Error(`Replay failed at seat ${entry.player}'s ${expiry ? 'expiry' : 'undo'}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Restore a game from a snapshot, state-authoritative: the element tree, flow
   * state, element sequence counter and seeded RNG position are loaded as
   * saved, and no action is replayed. `actionHistory` is still kept on the
   * runner, for undo.
   */
  static fromSnapshot<G extends Game>(
    snapshot: GameStateSnapshot,
    GameClass: new (options: GameOptions) => G,
    options?: RestorePolicies & { animationFloor?: AnimationFloor; discardsFailedOps?: boolean }
  ): GameRunner<G> {
    const tree = snapshotTree(snapshot);
    const gameOptions = snapshot.gameOptions ?? {
      playerCount: tree.settings.playerCount as number,
      playerNames: tree.settings.playerNames as string[],
      seed: snapshot.seed,
    };

    const runner = new GameRunner({
      GameClass,
      gameType: snapshot.gameType,
      gameOptions: gameOptions as GameOptions,
      // The retention policy is not in the snapshot, so every restore must re-supply it or lose the cap.
      checkpoints: options?.checkpoints,
      // Session policy is not in the snapshot either; a restore that drops it re-allows draws for the session.
      randomness: options?.randomness,
      undo: options?.undo,
      discardsFailedOps: options?.discardsFailedOps,
    });

    runner.actionHistory.push(...snapshot.actionHistory);
    if (snapshot.now !== undefined) runner.setNow(snapshot.now);
    runner.actionHistoryBase = snapshot.actionHistoryBase ?? 0;

    // A disabled policy inherits no window, or the carried entries would re-serialize forever and its snapshot size would grow.
    const window = snapshot.actionCheckpoints;
    const usable = runner.checkpointPolicy_.enabled && window !== undefined;
    runner.checkpoints = usable ? { baseIndex: window.baseIndex, older: window.older, head: window.head } : undefined;
    runner.openPicks = usable ? window.openPicks : undefined;

    runner.executeBarrierIndex = snapshot.executeBarrierIndex ?? 0;

    // Not advanced here: only real restores bump the epoch, so reloading a snapshot never looks like a restore to clients.
    runner.restoreEpoch = snapshot.restoreEpoch ?? 0;
    runner.seatRestoreEpochs = { ...snapshot.seatRestoreEpochs };
    runner.othersUndoEpochs = { ...snapshot.othersUndoEpochs };
    runner.seatUndo = snapshot.seatUndo && structuredClone(snapshot.seatUndo);

    if (snapshot.gameInstanceId !== undefined) runner.gameInstanceId = snapshot.gameInstanceId;

    // Only the two restore paths pass animationFloor, so an undo never moves animation-event ids backwards.
    runner.game.loadSerializedState(tree, {
      ...options,
      messageLog: snapshot.messageLog ?? [],
    });

    // The tree rebuild advances the sequence, so without this reset new element ids drift from what dev assigns.
    if (snapshot.sequence !== undefined) {
      runner.game._ctx.sequence = snapshot.sequence;
    }

    // Restoring the RNG state replaces replay, which missed draws made inside pending executes.
    runner.game.setRandomState(snapshot.randomState);

    const flowState = snapshotFlowState(snapshot);
    if (flowState) {
      runner.game.restoreFlowState(flowState);
    }

    // Re-baselined to the fresh engine's counter, or the next append compares against a prior runner's count and misreads an advance.
    runner.lastSeenIrreversibleCommits = runner.game.getIrreversibleCommitCount();

    runner.game._afterRestoreSubtree();
    return runner;
  }

  /**
   * Restore a runner at action `actionIndex` from `snapshot`'s per-action
   * checkpoints: the one sanctioned way to restore a checkpoint. A checkpoint
   * is lean, so this fills in the snapshot-wide fields and the action-history
   * prefix before handing it to `fromSnapshot`.
   *
   * The restored runner keeps the checkpoints up to `actionIndex`, so later
   * undos and rewinds from it still work, and its `actionHistory` is the kept
   * part of the actions before `actionIndex`.
   *
   * Returns `null` when no checkpoint exists at `actionIndex`. A caller that
   * reports it should ask `describeCheckpointAbsence` why: an entry dropped by
   * the retention policy and one never captured have different fixes.
   *
   * `discardBufferedAnimations` drops the events the checkpoint buffered, so a
   * game-wide undo redraws the restored state without playing them again.
   */
  static fromCheckpoint<G extends Game>(
    snapshot: GameStateSnapshot,
    actionIndex: number,
    GameClass: new (options: GameOptions) => G,
    { discardBufferedAnimations, ...policies }: RestorePolicies & { discardBufferedAnimations?: boolean } = {}
  ): GameRunner<G> | null {
    // Read first, since it is what refuses a window an older engine wrote.
    const liveTree = snapshotTree(snapshot);
    const window = snapshot.actionCheckpoints;
    const checkpoint = checkpointWithTree(window, actionIndex);
    if (!checkpoint) return null;

    // Taken from the live snapshot, not the checkpoint, so animation ids never regress and no undo caller has to pass it.
    const animationFloor = animationFloorOf(liveTree);

    // Clamped: a barrier ahead of the restore point belongs to a timeline this runner no longer has.
    const executeBarrierIndex = Math.min(snapshot.executeBarrierIndex ?? 0, actionIndex);

    // Slicing to the watermark is what makes undo drop the lines the undone action wrote; a checkpoint without one keeps the whole log.
    const fullLog = snapshot.messageLog ?? [];
    const { state: logged, messageLog } = checkpointWithLiveLog(checkpoint, fullLog, liveTree);
    const { animationEvents: _buffered, ...unbuffered } = logged;
    const state = discardBufferedAnimations ? unbuffered : logged;

    const runner = GameRunner.fromSnapshot<G>(
      {
        version: snapshot.version,
        gameType: snapshot.gameType,
        messageLog,
        flowState: checkpoint.flowState,
        winners: checkpoint.winners,
        draw: checkpoint.draw,
        places: checkpoint.places,
        ...(checkpoint.outcome !== undefined ? { outcome: checkpoint.outcome } : {}),
        actionHistory: historyBefore(snapshot, actionIndex),
        actionHistoryBase: snapshot.actionHistoryBase,
        seed: snapshot.seed,
        now: snapshot.now,
        sequence: checkpoint.sequence,
        randomState: checkpoint.randomState,
        gameOptions: snapshot.gameOptions,
        state,
        executeBarrierIndex,
        restoreEpoch: (snapshot.restoreEpoch ?? 0) + 1,
        seatRestoreEpochs: snapshot.seatRestoreEpochs,
        othersUndoEpochs: snapshot.othersUndoEpochs,
        gameInstanceId: snapshot.gameInstanceId,
      },
      GameClass,
      { ...policies, animationFloor },
    );
    // Kept as recorded, since the older checkpoints' changes lead back from that tree, then refreshed to the board loaded.
    if (runner.checkpointPolicy_.enabled) {
      runner.checkpoints = { baseIndex: window!.baseIndex, older: window!.older.slice(0, actionIndex - window!.baseIndex), head: checkpoint };
      runner.captureCheckpoint();
    }
    return runner;
  }
}

// Advances the epoch past live's; loading `earlier` with fromSnapshot would reuse animation ids clients already played.
export function restoreEarlierSnapshot<G extends Game>(
  live: GameStateSnapshot,
  earlier: GameStateSnapshot,
  GameClass: new (options: GameOptions) => G,
  options?: RestorePolicies
): GameRunner<G> {
  if (earlier.gameInstanceId !== live.gameInstanceId) {
    throw new Error(
      'Cannot restore that snapshot here: it is from a different game than the one being played. ' +
      'A restore only goes back in the same game; start a new game from it instead.',
    );
  }
  const runner = GameRunner.fromSnapshot(
    { ...earlier, restoreEpoch: (live.restoreEpoch ?? 0) + 1, seatRestoreEpochs: live.seatRestoreEpochs, othersUndoEpochs: live.othersUndoEpochs },
    GameClass,
    { ...options, animationFloor: animationFloorOf(snapshotTree(live)) },
  );
  runner.game.endFlowIfFinished();
  return runner;
}

// `audience` is required: a seat must not see indexes or window size, which count other seats' secret actions (#449).
export function describeCheckpointAbsence(
  window: ActionCheckpointWindow | undefined,
  actionIndex: number,
  audience: 'seat' | 'debug',
  history: 'turn' | 'full',
): string {
  const found = checkpointAt(window, actionIndex);
  if (found.checkpoint) return '';
  const debug = audience === 'debug';
  if (found.absence === 'pruned') {
    const where = debug
      ? `action ${actionIndex} is older than this game's retained undo window ` +
        `(it keeps ${checkpointCount(window)} checkpoint(s), back to action ${window!.baseIndex}). `
      : `the point being restored is older than this game's retained undo window. `;
    const turn = debug && history === 'turn'
      ? `This session keeps checkpoints only back to the start of the current turn, or to the ` +
        `last action or step since then that cannot be undone; a host that ` +
        `passes \`fullHistory\` (as boardsmith dev does) keeps them all. `
      : '';
    return where + turn + `Raise or remove \`checkpoints: { max }\` on the game definition to reach further back.`;
  }
  const where = debug
    ? `no checkpoint was captured at action ${actionIndex} (the retained window carries ${checkpointCount(window)}). `
    : `no checkpoint was captured at the point being restored. `;
  return (
    where +
    `Either the snapshot was not produced by GameRunner.getSnapshot, or this game sets ` +
    `\`checkpoints: { enabled: false }\`, which disables undo.`
  );
}

function refuseDisagreement(step: string, trusted: ExternalAccepted, built: ExternalAccepted): void {
  if (trusted.digest === built.digest) return;
  throw new Error(
    `Step '${step}' reaches ${JSON.stringify(trusted.result)} by advance, but validate takes ${JSON.stringify(built.result)} ` +
      "from its own report(), so a browser's report would disagree with the host. Make report() compute what advance does.",
  );
}
