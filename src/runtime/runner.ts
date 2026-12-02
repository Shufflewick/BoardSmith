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
  type ActionResult,
  type FlowState,
  type ActionCheckpoint,
  type ActionCheckpointWindow,
  type PendingActionState,
  type CheckpointPolicy,
  type UndoPolicy,
} from '../engine/index.js';
import {
  serializeAction,
  deserializeAction,
  createRunnerSnapshot,
  snapshotTree,
  createPlayerView,
  createAllPlayerViews,
  type GameStateSnapshot,
  type PlayerStateView,
} from '../engine/utils/index.js';
import type {
  SerializedAction,
  SerializedSeatExpiry,
  SerializedSeatUndo,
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
 * `O` is the OPTIONS TYPE THE GAME CLASS ITSELF DECLARES, inferred from
 * `GameClass`'s constructor. A game that widens `GameOptions` with its own
 * rules knobs (Hex's `boardSize`, say) can therefore be constructed through the
 * runner with those knobs set. Typing `gameOptions` as the bare `GameOptions`
 * instead rejected every such option as an excess property (TS2353), which left
 * a game no way to start its own game through the runner.
 *
 * `NoInfer` on `gameOptions` keeps the object literal from being a second
 * inference source: the game class is the one declaration of what this game
 * accepts, and the literal is checked against it rather than widening it.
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
   * `'forbidden'` makes EVERY draw throw `RandomnessForbiddenError` — the
   * order-entry / intent-capture policy (`hostOptions.randomness`). It is a
   * whole-session property rather than a per-action one because the exploit it
   * closes (undo, reorder, redo to re-roll — or abandon the session and start a
   * new one, which mints a new seed) is only shut by drawing zero times.
   *
   * Every runner construction path takes it, so a restore that forgets it
   * silently re-enables draws for the rest of the session.
   */
  randomness?: RandomnessPolicy;
  /**
   * The game's declared undo policy (`GameDefinition.undo`). Default: no
   * random fence.
   *
   * Carried on the runner — like `checkpoints` — so every host path that
   * builds a REPLACEMENT runner can read it off the runner it is replacing
   * instead of re-threading it from the game definition at each call site.
   */
  undo?: UndoPolicy;
  /**
   * The game's option declarations (boardsmith.json's `gameOptions`), when the
   * host has them: a new game starts with every declared option it was not
   * given at its default (#701, #708). A restore (`fromSnapshot`) never passes
   * them, so a save keeps the options it started with.
   */
  declaredGameOptions?: Readonly<Record<string, GameOptionDefinition>>;
  /**
   * Whoever runs this runner throws it away when an op fails and keeps the
   * game from before the op, as a host does. A failed action then tells the
   * player nothing was changed, even where the runner itself could not undo
   * it (#1254).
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
   * `ActionResult.data` returned by the action's `execute()` (BUG-017) — the
   * only channel by which an action returns a computed value to the seat that
   * took it. Private to that seat: it is returned to this op's caller and is
   * NOT part of `flowState` or the seats' views, which fan out to the whole table.
   */
  data?: Record<string, unknown>;
  /** `ActionResult.message` returned by the action's `execute()` (BUG-012). */
  message?: string;
  /** `execute()` threw part way, so `runPickOp` says what it undid. */
  partiallyApplied?: boolean;
}

// The restored tree takes the live eviction count, since the log handed back is a slice of the live log (#803).
function checkpointWithLiveLog(
  checkpoint: ActionCheckpoint,
  log: MessageEntry[],
  live: LogEviction,
): { state: ActionCheckpoint['state']; messageLog: MessageEntry[] } {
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
   * the front of `actionHistory`. Public like `executeBarrierIndex`.
   */
  actionHistoryBase = 0;

  /** How many actions this game has recorded, dropped ones included: every action index counts from here. */
  get actionCount(): number {
    return this.actionHistoryBase + this.actionHistory.length;
  }

  private actionCheckpoints: ActionCheckpoint[] = [];

  private checkpointBaseIndex = 0;

  private openPicks: OpenPicks | undefined;

  private readonly checkpointPolicy_: Required<RunnerCheckpointPolicy>;

  private readonly undoPolicy_: Required<UndoPolicy>;

  /**
   * The durable commitment fence (UNDO-02, 155-02): the action-history length
   * at the moment the MOST RECENT `execute({ irreversible: true })` flow node
   * completed. An ordinary bookkeeping `execute()` never moves it -- its
   * effects are game state, and a checkpoint restore reproduces them exactly,
   * so undo may cross it freely (see `ExecuteConfig.irreversible`).
   * Read by the session layer's shared `undoRefusal` guard
   * (`session/utils.ts`) to refuse an undo/rewind that would cross it.
   * Public (like `actionHistory`) rather than accessed via a getter -- there
   * is nothing to compute on read; the invariant lives entirely in how this
   * field is WRITTEN (see `#recordExecuteBarrierAdvance`, `getSnapshot`,
   * `fromSnapshot`, `fromCheckpoint`).
   *
   * Mirrors `actionCheckpoints`'s plumbing exactly: seeded on construction,
   * refreshed after every history append, carried through `getSnapshot` /
   * `fromSnapshot`, and clamped on `fromCheckpoint`.
   */
  executeBarrierIndex = 0;

  /**
   * How many RESTORES (undo / rewind / host-driven restore) this timeline has
   * undergone. Advanced only by the two sanctioned restores —
   * `fromCheckpoint` and `restoreEarlierSnapshot` — and adopted from the
   * snapshot by `fromSnapshot`, so it is durable across the stateless
   * boundary exactly like `executeBarrierIndex`.
   *
   * Published to every seat as `PlayerGameState.restoreEpoch`: it is the
   * client's "the runner was replaced, every element id you captured is
   * stale" signal. See `GameStateSnapshot.restoreEpoch`.
   */
  restoreEpoch = 0;

  /**
   * How many times each seat took back its own action in a step that undoes
   * per seat (#1526), keyed by seat. Seat N is told `restoreEpochFor(N)`. See
   * `GameStateSnapshot.seatRestoreEpochs`.
   */
  seatRestoreEpochs: Record<string, number> = {};

  /**
   * Each seat's own undo in the open step that undoes per seat (#1526). Read
   * it through {@link seatUndoStack}, which drops it once its step is over.
   * Carried through `getSnapshot`/`fromSnapshot`; a checkpoint restore starts
   * without it, since it belongs to the position being left.
   */
  seatUndo: SeatUndoState | undefined;

  /** The restore count `seat` is told: every restore, and its own undos in steps that undo per seat. */
  restoreEpochFor(seat: number): number {
    return this.restoreEpoch + (this.seatRestoreEpochs[String(seat)] ?? 0);
  }

  /** `seat`'s own undo in the open step that undoes per seat, or none when no such step is open. */
  seatUndoStack(seat: number): SeatUndoStack | undefined {
    const stepStart = seatUndoStepStart(this.game, this.actionCount);
    return stepStart !== undefined && this.seatUndo?.stepStart === stepStart ? this.seatUndo.seats[String(seat)] : undefined;
  }

  /**
   * Run `seat`'s cancel of the action it started, checked for the open step's
   * per-seat undo like its picks are.
   * @internal The session's PendingActionManager is its only caller.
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
   * Take back `seat`'s last action in the open step that undoes per seat
   * (#1526): put the seat's own `Player` and follow-up back as they were before
   * it, and the board elements a `.seatUndoable()` action changed (#1787),
   * withdraw the log lines it wrote to the seat, and leave everything else
   * as it is. Recorded as a history entry, and told to `seat` alone through
   * its restore epoch. `decideUndo` (session) is what allows it; throws when
   * the seat has nothing to take back.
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
    const tree = treeWithSeatRestored(this.game, seat, entry);
    const flow = withHeldFollowUp(this.game.getFlowState()!, seat, entry.followUp);
    this.game.withdrawMessages(entry.lines);
    this.restoreGame(tree, this.game.messages, flow, this.game._ctx.sequence, this.game.getRandomState());
    this.game.reopenSimultaneousSeat(seat);
    this.actionHistory.push({ kind: 'seatUndo', player: seat });
    this.seatRestoreEpochs[String(seat)] = (this.seatRestoreEpochs[String(seat)] ?? 0) + 1;
  }

  /**
   * WHICH GAME THIS IS (#356). Minted the first time it is read, adopted
   * from the snapshot by `fromSnapshot`, and carried by `fromCheckpoint` — an
   * undo is the same game, and `restoreEpoch` is what says it moved.
   *
   * Published to every seat as `PlayerGameState.gameInstanceId`. With
   * `restoreEpoch` it names the game tree a client's element ids came from: a
   * new game starts at epoch 0 like the one it replaced, so without this a
   * client could not tell "New game" from an ordinary re-broadcast.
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
   * Random seed (for deterministic replay). Captured from the passed
   * `gameOptions.seed` when supplied; otherwise read back from the game's
   * effective (auto-generated) seed after construction, so any run —
   * including one that let the Game auto-generate its own seed — is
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
   * Stamp the host's instant, epoch ms, on the ops that follow (#1532): what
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
   * since the last {@link setNow} answers differently (#1536), or undefined
   * when none answered "not yet". Read after building the views: an offer an
   * action's `disabled` greyed by the step clock is out of date from then.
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
   * The checkpoint at action count `k` holds the latest authoritative state
   * observed while `k` actions are recorded. Retained entries below the head
   * stay frozen; the head entry is overwritten with the current state; entries
   * ahead of it (redo state left by an undo) are dropped. Calling this after
   * every state change — each recorded action AND each trailing
   * pending/selection mutation — makes the head capture the complete
   * turn-boundary state, which undo restores authoritatively. The executor
   * calls it via `getSnapshot`, and `PendingActionManager` calls it after
   * every pick that changes the game. A pick is not part of that state: once
   * the count moves on, the entry it leaves is the state before the first
   * pick taken at it (`openPicks`, #1796). Build a seat's state only after it
   * has run for the op: `canUndo` reads the window it leaves (#385).
   *
   * Then the window is trimmed oldest first: back to the turn start unless
   * the host keeps full history, and to `checkpoints.max` when the game sets
   * one. What remains is the range undo can reach. See
   * `RunnerCheckpointPolicy` and `docs/state-size.md`.
   */
  captureCheckpoint(): void {
    // Recorded before the disabled-checkpoints return: the barrier fences undo, it is not part of undo's payload.
    this.recordExecuteBarrierAdvance();

    const len = this.actionCount;
    const undoReach = this.undoReach();
    this.dropUnreadHistory(undoReach);
    if (!this.checkpointPolicy_.enabled) return;

    const headOffset = len - this.checkpointBaseIndex;
    if (headOffset < 0) {
      this.checkpointBaseIndex = len;
      this.actionCheckpoints = [createActionCheckpoint(this.game)];
      this.openPicks = undefined;
      return;
    }
    const lastOffset = this.actionCheckpoints.length - 1;
    if (this.openPicks && headOffset !== lastOffset) {
      if (headOffset > lastOffset) this.actionCheckpoints[lastOffset] = this.openPicks.before;
      this.openPicks = undefined;
    }
    this.actionCheckpoints = this.actionCheckpoints.slice(0, headOffset);
    this.actionCheckpoints[headOffset] = createActionCheckpoint(this.game);

    const keepFrom = undoReach ?? this.checkpointBaseIndex;
    const excess = Math.max(
      keepFrom - this.checkpointBaseIndex,
      this.actionCheckpoints.length - this.checkpointPolicy_.max,
    );
    if (excess > 0) {
      this.actionCheckpoints = this.actionCheckpoints.slice(excess);
      this.checkpointBaseIndex += excess;
    }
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
   * definition of what undo cannot cross: under `'turn'` history the retained
   * window starts at `undoFloor(frame start)`, and `undoRefusal`
   * (session/utils.ts) refuses any target below `undoFloor(target)`.
   */
  undoFloor(from: number): number {
    for (let i = this.actionHistory.length - 1; i >= from - this.actionHistoryBase && i >= 0; i--) {
      if (this.actionHistory[i].undoable === false) return Math.max(i + 1 + this.actionHistoryBase, this.executeBarrierIndex);
    }
    return Math.max(from, this.executeBarrierIndex);
  }

  /**
   * This runner's resolved checkpoint retention policy.
   *
   * Exposed so every host path that builds a REPLACEMENT runner (undo, rewind,
   * HMR reload, new-game reset) can carry the same policy forward by reading it
   * off the runner it is replacing, instead of re-threading it from the game
   * definition at each call site. A path that forgets silently drops the
   * game's cap or the host's history choice from that point on, one call site
   * at a time.
   */
  get checkpointPolicy(): Required<RunnerCheckpointPolicy> {
    return this.checkpointPolicy_;
  }

  /**
   * This runner's resolved undo policy.
   *
   * Exposed for the same reason as `checkpointPolicy`: every path that builds
   * a replacement runner (undo, rewind, HMR reload) reads it off the runner it
   * replaces, so the fence cannot be silently dropped one call site at a time.
   */
  get undoPolicy(): Required<UndoPolicy> {
    return this.undoPolicy_;
  }

  /**
   * The seeded RNG position recorded at the checkpoint for `actionIndex`, or
   * `undefined` when this runner holds no checkpoint there (never captured, or
   * dropped by the retention policy — ask `describeCheckpointAbsence` which).
   *
   * Exists for the undo random fence (`UndoPolicy.fenceRandomRewind`): compare
   * it with `game.getRandomState()` and any difference means a draw was
   * consumed in the span being rewound. The generator advances on draws and on
   * nothing else, so this comparison IS "did anything draw here", in O(1),
   * from data every checkpoint already carries.
   */
  randomStateAt(actionIndex: number): RandomState | undefined {
    return checkpointAt(this.checkpointWindow(), actionIndex).checkpoint?.randomState;
  }

  /**
   * The retained checkpoint window, in the shape a snapshot carries it.
   *
   * Public because a caller that finds nothing at an action index must be able
   * to ask `describeCheckpointAbsence` WHY — pruned by policy, or never
   * captured because checkpointing is off — rather than assert a cause.
   */
  checkpointWindow(): ActionCheckpointWindow {
    return { baseIndex: this.checkpointBaseIndex, entries: [...this.actionCheckpoints], ...(this.openPicks && { openPicks: structuredClone(this.openPicks) }) };
  }

  private get headOffset(): number {
    return this.actionCount - this.checkpointBaseIndex;
  }

  private ensureHeadCheckpoint(): void {
    if (this.checkpointPolicy_.enabled && !this.actionCheckpoints[this.headOffset]) {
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
    const checkpoint = this.actionCheckpoints[this.headOffset];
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
   * nothing (#1169): a host saves nothing for a failed op, so the game and the
   * open action stay as they were before it, and here the game is put back to
   * the head checkpoint, refreshed as the op begins. An op that recorded the
   * action (one whose flow then halted) is not undone, nor is one that changed
   * the game with checkpoints turned off, whose error then says the game may
   * still hold its changes. The op changed the game when game code ran in it
   * before `execute()` (the state version moved) or something threw part way
   * (`partiallyApplied`): an `execute()` that refuses cleanly changed nothing,
   * as `performAction` takes it. `undone` says the game is as before the op;
   * the caller then puts the seat's pending action back as it was.
   * @internal The pick-by-pick state machine's runner half: the session's PendingActionManager is its only caller (#1231).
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
    const before = this.openPicks?.before ?? this.actionCheckpoints[this.headOffset];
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
        ? Object.fromEntries(Object.keys(sent).filter((name) => name in resolved).map((name) => [name, resolved[name]]))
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
   * Execute a fully-collected pending action, the completion step of
   * `PendingActionManager`: record it and advance the flow when it succeeds. Run it inside `runPickOp`, which
   * puts the game back when it fails (#44, #801, #1169). A flow that halts
   * after the action is refused, as in `performAction`, rather than thrown (#1120).
   * A pick that is no longer on offer, or the action's `validate`, refuses it
   * before anything runs (#1169).
   * @internal The pick-by-pick state machine's runner half: the session's PendingActionManager is its only caller (#1231).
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
   * game or as another seat's move (#492).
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
   * or `undefined` when the pick about to be processed starts the action.
   * `PendingActionManager` asks this before any pick is processed, then calls `markStalePicks`;
   * `takePick` calls `notePickTaken` after each pick that leaves the action open.
   *
   * The flow must await the seat and offer it the action (`refusalToAct`); at
   * a later pick, the step need only list the action for the seat, since
   * another seat's move that ends its condition or its choices drops it from
   * the seat's offer (#1551), and the rules below and its stale picks (#767)
   * say which of those refuse it. Its `condition` is evaluated as hosts
   * evaluate it to show the action (with no args), against the game as it
   * stands (#493):
   *
   * - At the first pick it must hold, as for a whole submission.
   * - At a later pick (the last one completes the action) the action is
   *   refused only when the condition held right after the seat's own previous
   *   pick and does not hold now. Between those two moments nothing of this
   *   action ran, so something else, another seat's move, took it away. A
   *   whole action replays at its place in the history after that move, with
   *   its condition checked first, so letting it complete would record a move
   *   that is not legal where it is recorded.
   * - When the condition already failed right after the seat's own previous
   *   pick, the pick is not refused: its picks are part of the action, and the condition was
   *   checked before they ran.
   *
   * Limit: once the action's own picks have ended the condition, nothing here
   * can tell whether another seat's move would also have ended it, because the
   * game as other seats alone would have left it no longer exists. Until the
   * condition holds again after one of the action's picks, such an action is
   * NOT refused even if another seat's move would have taken the condition
   * away. This is a known gap, not a guarantee that other seats' moves are
   * always caught. A pending state without `conditionHeld` (a host resuming
   * from `initialArgs` alone, or one persisted before the field existed) is
   * treated as the first pick.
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

  /**
   * Record, after `seat` made a pick that leaves its pending action open,
   * whether the action's condition still holds, so the next pick's
   * `refusalToPick` can tell what took it away.
   */
  notePickTaken(pending: PendingActionState, seat: number): void {
    pending.conditionHeld = this.failedConditionLabels(pending.actionName, seat).length === 0;
    pending.picksOnOffer = this.picksOnOffer(pending, seat);
  }

  /**
   * Before `seat`'s next pick of `pending`, mark each of its own picks that was
   * on offer right after its latest pick and is not now, for
   * `executePendingAction` to re-check (#767). Only another action can have
   * taken it in between.
   * @internal The pick-by-pick state machine's runner half: the session's PendingActionManager is its only caller (#1231).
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
   * A host closing a seat whose deadline passed, on any step, timed or not
   * (#494: host deadlines always win). When `seat` holds a follow-up and the
   * step does not offer `seat` the idle action `actionName`, the follow-up is
   * dropped and the seat's part ends, and the new flow state is returned.
   * Otherwise returns `undefined`, and the host runs the idle action as the
   * seat's own action, which, when the step offers it, also drops the seat's
   * follow-up. The stateless `expireSeat` op is the one caller.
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

  /**
   * The args `seat`'s held follow-up was published with, when it holds one
   * naming `actionName`; otherwise none. They are the engine's: a client never
   * sends them (#662).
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
   * @internal The pick-by-pick state machine's runner half: the session's PendingActionManager is its only caller (#1231).
   */
  bindFollowUpArgs(pendingState: PendingActionState, seat: number): void {
    Object.assign(pendingState.collectedArgs, this.followUpArgsFor(pendingState.actionName, seat));
  }

  /**
   * Take one pick of a seat's open pick-by-pick action for
   * `PendingActionManager`: check it
   * is the pick the action is at, make it, and say whether the action is now
   * complete. It does not run the action: the caller does, with
   * `executeCollectedAction`.
   * @internal The pick-by-pick state machine's runner half: the session's PendingActionManager is its only caller (#1231).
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
   * checkpoints.
   *
   * The checkpoint at action count `k` holds the latest authoritative state
   * observed while `k` actions were recorded. Retained entries stay frozen and
   * the head is refreshed to the current state on every call: that captures any
   * trailing pending/selection mutations (e.g. `Piece.putInto`, recorded in
   * neither command nor action history) that ran AFTER the k-th action but
   * before the (k+1)-th, so undoing a later turn restores the true turn-start
   * state, less any pick made since (`ActionCheckpointWindow.openPicks`). Entries ahead of the head are dropped (e.g. after an undo rewinds
   * the history), and entries older than `checkpoints.max` are dropped from the
   * front.
   */
  getSnapshot(): GameStateSnapshot {
    this.captureCheckpoint();
    return {
      ...createRunnerSnapshot(this.game, this.gameType, this.actionHistory, this.seed, this.checkpointWindow()),
      ...(this.actionHistoryBase > 0 && { actionHistoryBase: this.actionHistoryBase }),
      executeBarrierIndex: this.executeBarrierIndex,
      restoreEpoch: this.restoreEpoch,
      ...(Object.keys(this.seatRestoreEpochs).length > 0 && { seatRestoreEpochs: { ...this.seatRestoreEpochs } }),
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
   * Restore a game from a snapshot — fully STATE-AUTHORITATIVE, NO replay.
   *
   * The snapshot already carries the complete authoritative state: the element
   * tree (`snapshotTree(snapshot)` = `game.toJSON()`), the flow engine state
   * (`snapshot.flowState`), the element sequence counter (`snapshot.sequence`),
   * and — since RNG-state capture was added — the seeded RNG position
   * (`snapshot.randomState`). We reconstruct the game directly from those rather
   * than replaying action history.
   *
   * This deliberately does NOT call `start()` or re-run the
   * actionHistory through `continueFlow`. The previous replay-based restore was
   * only ever a way to re-derive the tree, flow position, and RNG advance — all
   * three of which are now restored authoritatively below. Crucially, replay was
   * also unsound: selection-step / pending-completed actions are not recorded
   * in action history, so replaying an incomplete actionHistory
   * mis-positioned the flow and crashed real games (e.g. a bot sheriff
   * Day-1 turn: "Player N is not awaiting action"). Restoring state directly
   * sidesteps that entire class of bug.
   *
   * `actionHistory` is still preserved on the runner because the undo op reads
   * `runner.actionHistory` — it is just no longer replayed here.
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
    runner.checkpointBaseIndex = usable ? window.baseIndex : runner.actionCount;
    runner.actionCheckpoints = usable ? [...window.entries] : [];
    runner.openPicks = usable ? window.openPicks : undefined;

    runner.executeBarrierIndex = snapshot.executeBarrierIndex ?? 0;

    // Not advanced here: only real restores bump the epoch, so reloading a snapshot never looks like a restore to clients.
    runner.restoreEpoch = snapshot.restoreEpoch ?? 0;
    runner.seatRestoreEpochs = { ...snapshot.seatRestoreEpochs };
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

    if (snapshot.flowState) {
      runner.game.restoreFlowState(snapshot.flowState);
    }

    // Re-baselined to the fresh engine's counter, or the next append compares against a prior runner's count and misreads an advance.
    runner.lastSeenIrreversibleCommits = runner.game.getIrreversibleCommitCount();

    runner.game._afterRestoreSubtree();
    return runner;
  }

  /**
   * Restore a runner at a historical action index from an enclosing snapshot's
   * per-action checkpoints — the SINGLE sanctioned way to restore a checkpoint.
   *
   * `actionCheckpoints[k]` is a LEAN `ActionCheckpoint` (element tree, flow
   * position, sequence, RNG only). Restoring it requires the snapshot-wide
   * invariants (`gameType`, `seed`, `gameOptions`, `version`) and the
   * action-history PREFIX — none of which are duplicated per entry. This method
   * rehydrates them from the enclosing `snapshot` and hands a full, restorable
   * `GameStateSnapshot` to `fromSnapshot`. Keeping that rehydration here (instead
   * of at each call site) is what makes the lean checkpoints safe: a lean entry
   * can never be passed to `fromSnapshot` directly.
   *
   * The restored runner carries the checkpoint prefix `[0..actionIndex]` forward
   * so subsequent undos/rewinds from it still resolve authoritatively, and its
   * `actionHistory` is the kept part of the matching prefix `[0..actionIndex)`.
   *
   * Returns `null` when no checkpoint exists at `actionIndex`. Callers that
   * report the failure should ask `describeCheckpointAbsence` why — an entry
   * dropped by the game's retention policy and an entry that was never captured
   * are different problems with different fixes.
   *
   * `discardBufferedAnimations` drops the events the checkpoint buffered, so a
   * game-wide undo redraws the restored state without playing them again (#1855).
   */
  static fromCheckpoint<G extends Game>(
    snapshot: GameStateSnapshot,
    actionIndex: number,
    GameClass: new (options: GameOptions) => G,
    { discardBufferedAnimations, ...policies }: RestorePolicies & { discardBufferedAnimations?: boolean } = {}
  ): GameRunner<G> | null {
    const window = snapshot.actionCheckpoints;
    const found = checkpointAt(window, actionIndex);
    if (!found.checkpoint) return null;
    const checkpoint = found.checkpoint;

    // Taken from the live snapshot, not the checkpoint, so animation ids never regress and no undo caller has to pass it.
    const liveTree = snapshotTree(snapshot);
    const animationFloor = animationFloorOf(liveTree);

    // Clamped: a barrier ahead of the restore point belongs to a timeline this runner no longer has.
    const executeBarrierIndex = Math.min(snapshot.executeBarrierIndex ?? 0, actionIndex);

    // Slicing to the watermark is what makes undo drop the lines the undone action wrote; a checkpoint without one keeps the whole log.
    const fullLog = snapshot.messageLog ?? [];
    const { state: logged, messageLog } = checkpointWithLiveLog(checkpoint, fullLog, liveTree);
    const { animationEvents: _buffered, ...unbuffered } = logged;
    const state = discardBufferedAnimations ? unbuffered : logged;

    return GameRunner.fromSnapshot<G>(
      {
        version: snapshot.version,
        gameType: snapshot.gameType,
        messageLog,
        flowState: checkpoint.flowState,
        winners: checkpoint.winners,
        draw: checkpoint.draw,
        places: checkpoint.places,
        actionHistory: historyBefore(snapshot, actionIndex),
        actionHistoryBase: snapshot.actionHistoryBase,
        seed: snapshot.seed,
        now: snapshot.now,
        sequence: checkpoint.sequence,
        randomState: checkpoint.randomState,
        gameOptions: snapshot.gameOptions,
        actionCheckpoints: {
          baseIndex: window!.baseIndex,
          entries: [...window!.entries.slice(0, actionIndex - window!.baseIndex), { ...checkpoint, state }],
        },
        executeBarrierIndex,
        restoreEpoch: (snapshot.restoreEpoch ?? 0) + 1,
        seatRestoreEpochs: snapshot.seatRestoreEpochs,
        gameInstanceId: snapshot.gameInstanceId,
      },
      GameClass,
      { ...policies, animationFloor },
    );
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
    { ...earlier, restoreEpoch: (live.restoreEpoch ?? 0) + 1, seatRestoreEpochs: live.seatRestoreEpochs },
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
