import type { Game, PlayerOf } from '../element/game.js';
import type { GameElement } from '../element/game-element.js';
import type { ActionResult, FollowUpAction } from '../action/types.js';

/**
 * Flow node types
 */
export type FlowNodeType =
  | 'sequence'
  | 'loop'
  | 'repeat'
  | 'each-player'
  | 'for-each'
  | 'action-step'
  | 'simultaneous-action-step'
  | 'switch'
  | 'if'
  | 'execute'
  | 'external-result'
  | 'phase';

/**
 * Serialized flow position for pause/resume
 */
export interface FlowPosition {
  /** Stack of node indices (path through nested flows) */
  path: number[];
  /** Per-frame execution metadata needed for accurate restore */
  frameData?: Record<string, Record<string, unknown>>;
  /** Current player index for eachPlayer */
  playerIndex?: number;
  /** Variables stored in flow context */
  variables: Record<string, unknown>;
  /** How many external-result steps this game has entered, so each entry's pending identity is new. */
  externalEntries?: number;
  /**
   * The acting seat's run of committed actions, so a `turnScope: 'continue'`
   * step entered after a restore carries the same count it would have carried
   * without one. See {@link TurnRun}.
   */
  turnRun?: TurnRun;
}

/**
 * Context passed to flow nodes during execution
 */
export interface FlowContext<G extends Game = Game> {
  /** The game instance */
  game: G;
  /**
   * Current player (if in a player-scoped flow), typed as the game's own
   * Player subclass -- see {@link PlayerOf}.
   */
  player?: PlayerOf<G>;
  /** Variables stored during flow execution */
  variables: Record<string, unknown>;
  /** Set a variable */
  set: (name: string, value: unknown) => void;
  /** Get a variable */
  get: <T = unknown>(name: string) => T | undefined;
  /** Result of the last action */
  lastActionResult?: ActionResult;
}

/**
 * Base configuration for all flow nodes
 */
export interface BaseFlowConfig {
  /** Optional name for this flow node (for serialization) */
  name?: string;
}

/**
 * Configuration for sequence flow
 */
export interface SequenceConfig<G extends Game = Game> extends BaseFlowConfig {
  /** Steps to execute in order */
  steps: FlowNode<G>[];
}

/**
 * Configuration for loop flow
 */
export type LoopConfig<G extends Game = Game> = BaseFlowConfig & LoopBound & {
  /** Condition to continue looping (evaluated before each iteration) */
  while?: (context: FlowContext<G>) => boolean;
  /** Body of the loop */
  do: FlowNode<G>;
};

/**
 * How a loop is bounded: exactly one of a numeric `maxIterations` safety cap,
 * or an explicit `unbounded: true` opt-in for a genuinely unbounded game.
 * Giving neither, or both, does not compile (and `loop()` refuses either at
 * construction, for rules compiled without the type check).
 */
export type LoopBound =
  | {
      /** Maximum iterations (safety limit) */
      maxIterations: number;
      unbounded?: false;
    }
  | {
      /**
       * Opt-in for a genuinely unbounded game, in place of `maxIterations`.
       * The high global whole-flow safety tripwire (DEFAULT_MAX_ITERATIONS)
       * still applies, so a genuinely stuck loop still fails loud instead of
       * hanging the process.
       */
      unbounded: true;
      maxIterations?: undefined;
    };

/**
 * Configuration for repeat flow
 */
export interface RepeatNodeConfig<G extends Game = Game> extends BaseFlowConfig {
  /** Number of iterations to run */
  times: number;
  /** Body of the repeat */
  do: FlowNode<G>;
}

/**
 * Configuration for each-player flow
 */
export interface EachPlayerConfig<G extends Game = Game> extends BaseFlowConfig {
  /** Filter which players to include */
  filter?: (player: PlayerOf<G>, context: FlowContext<G>) => boolean;
  /** Direction of rotation */
  direction?: 'forward' | 'backward';
  /** Starting player (defaults to the first seat in `direction` order; `ctx => ctx.game.currentPlayer!` starts from the current player) */
  startingPlayer?: (context: FlowContext<G>) => PlayerOf<G>;
  /** Body to execute for each player */
  do: FlowNode<G>;
}

/**
 * Configuration for for-each flow.
 *
 * Items are restricted to `GameElement | string | number | boolean | null` because the loop
 * snapshots the collection on entry and that snapshot must round-trip through checkpoint/restore.
 * `forEach()` throws at runtime on any other item.
 */
export interface ForEachConfig<
  T extends GameElement | string | number | boolean | null = GameElement | string | number | boolean | null,
  G extends Game = Game,
> extends BaseFlowConfig {
  /** Items to iterate over */
  collection: T[] | ((context: FlowContext<G>) => T[]);
  /** Variable name to store current item */
  as: string;
  /** Body to execute for each item */
  do: FlowNode<G>;
}

/**
 * Configuration for action step
 */
export interface ActionStepConfig<G extends Game = Game> extends BaseFlowConfig {
  /** Player who should act (defaults to context.player). Asked once on entry and again after each move, so the seat may change mid-step. */
  player?: (context: FlowContext<G>) => PlayerOf<G>;
  /** Actions available to the player */
  actions: string[] | ((context: FlowContext<G>) => string[]);
  /** Continue until this returns true */
  repeatUntil?: (context: FlowContext<G>) => boolean;
  /** Skip the step if this returns true. Asked once, on entry, so a move never cuts the step short. */
  skipIf?: (context: FlowContext<G>) => boolean;
  /** Maximum number of moves allowed (auto-completes after this many) */
  maxMoves?: number;
  /**
   * What a fresh entry into this step means for the seat that just acted: the continuation of the
   * turn it is already taking, or the start of a new one.
   *
   * Undo reach is counted per action-step frame, and a step re-entered from a `loop`, or reached as
   * the next step of a `sequence`, gets a new frame.
   *
   * - `'continue'`: this entry continues the same turn. The frame starts with the run's move count,
   *   so undo reaches back over the whole run, and `maxMoves`, if declared, bounds the run rather
   *   than the single entry.
   * - `'restart'`: this entry is a new turn. The frame starts at 0 and undo does not reach behind
   *   it.
   *
   * Consulted only when the engine is about to prompt the same seat that committed the preceding
   * action, in a new frame. Left out there, the engine warns in dev and publishes {@link
   * FlowState.turnScopeUndeclared}, so an undo attempted there is refused with that reason. It does
   * not throw, because only the author knows whether a `sequence` of same-seat steps is one turn or
   * several.
   */
  turnScope?: TurnScope;
  /**
   * How much one Undo takes back while this step is open.
   *
   * - `'turn'` (the default) -- everything the seat did since its turn began
   *   (see {@link turnScope} for where that is).
   * - `'action'` -- the seat's last action alone. The seat can then undo the
   *   action before it, one at a time, back to its turn start, and never past a
   *   `.notUndoable()` action, an irreversible `execute()` or, under
   *   `undo: { fenceRandomRewind: true }`, an action that drew a random number.
   *   Pair it with `repeatUntil` or `turnScope: 'continue'`: each action of a
   *   `turnScope: 'restart'` step is its own turn already.
   */
  undo?: 'turn' | 'action';
  /**
   * While this step waits on a seat that has not yet picked or acted in it, the seat that took the
   * last action may undo that action. The undo restores the game from just before it and puts the
   * flow back in the step it was taken in. The usual fences still apply: a `.notUndoable()` action,
   * an irreversible `execute()`, `undo: { fenceRandomRewind: true }`.
   *
   * The window closes at the waiting seat's first accepted pick or action, a bot's move or an
   * expired step deadline included. Opt-in because the waiting seat may already have seen its new
   * view and offer when the undo takes them away.
   */
  handoffUndo?: boolean;
  /**
   * The host closes this step when the table's time per turn runs out. The table chooses how long,
   * from the game's `defaultTimePerTurn` in `boardsmith.json`, and the host runs the only clock.
   * The engine publishes the mark as {@link FlowState.timed}, and the host closes the step by
   * submitting the game's `idleAction` for each seat that has not acted. The deadline always wins
   * over a held follow-up: a seat the step does not offer the idle action has its follow-up dropped
   * and its part ended instead, which the action history records as a seat expiry. A game that
   * declares a timed step must therefore declare `idleAction` in `boardsmith.json`; `boardsmith
   * validate` and `boardsmith build` refuse it otherwise. See
   * docs/simultaneous-and-interrupt-semantics.md section 5.
   *
   * `{ watchSeconds }` times the step the same way, after a stretch everyone watches before they
   * can act, such as a battle replay. See {@link StepTiming}.
   */
  timed?: StepTiming<G>;
}

/**
 * How a step the host times opens: `true`, or `{ watchSeconds }`, a function of the flow context
 * resolved once when the step is entered, giving how many seconds of watching the turn starts with.
 * The host adds that watch time, capped at `maxWatchSeconds` in `boardsmith.json`, to the table's
 * time per turn, and tells screens when the watching ends. A move, an undo or a restore inside the
 * step never resolves it again. It must be a finite number of seconds, 0 or more; 0 means no
 * watching this turn.
 */
export type StepTiming<G extends Game = Game> = true | { watchSeconds: (context: FlowContext<G>) => number };

/**
 * Whether a fresh entry into an action step continues the acting seat's
 * current turn or begins a new one. See {@link ActionStepConfig.turnScope}.
 */
export type TurnScope = 'continue' | 'restart';

/**
 * The acting seat's run of committed actions, carried across the frame boundaries a `loop` or a
 * `sequence` of steps creates.
 *
 * Lives on {@link FlowPosition} so a restore that lands between two frames still carries the run
 * into a `'continue'` step.
 */
export interface TurnRun {
  /** Seat number of the player whose run this is. */
  player: number;
  /**
   * Moves in the run so far, a follow-up chain counting as one: the moves a
   * `turnScope: 'continue'` step starts from.
   */
  count: number;
  /**
   * Committed actions in the run so far, every link of a follow-up chain
   * counted: how far undo reaches back.
   */
  actions: number;
}

/**
 * Configuration for simultaneous action step (multiple players act at once)
 */
export interface SimultaneousActionStepConfig<G extends Game = Game> extends BaseFlowConfig {
  /**
   * Players who can act (defaults to all players). Read at step entry, and again
   * by `game.refreshAwaitingActions()` to decide which absent seats may join; a
   * refresh never removes a seat already awaited because this changed.
   */
  players?: (context: FlowContext<G>) => PlayerOf<G>[];
  /** Actions available to each player */
  actions: string[] | ((context: FlowContext<G>, player: PlayerOf<G>) => string[]);
  /** Condition to check if a player is done (per-player) */
  playerDone?: (context: FlowContext<G>, player: PlayerOf<G>) => boolean;
  /** Condition to check if the entire step is complete */
  allDone?: (context: FlowContext<G>) => boolean;
  /** Skip this player if returns true */
  skipPlayer?: (context: FlowContext<G>, player: PlayerOf<G>) => boolean;
  /** The host closes this step when the table's time per turn runs out. See {@link ActionStepConfig.timed}. */
  timed?: StepTiming<G>;
  /**
   * Each seat's undo takes back its own last action, one at a time, whatever the other seats did
   * since. Without it, only the seat that acted last may undo, and its undo rewinds the whole game
   * to the start of its run.
   *
   * A seat's action is undoable on its own only when it changed nothing but that seat's own
   * `Player` (its attributes and the elements inside it), drew no random number, and wrote only log
   * lines and animations addressed to that seat alone. Any other action, and a `.notUndoable()`
   * one, is where that seat's undo stops. The other seats' undo is never affected, and no seat is
   * sent anything when another seat acts in secret or undoes.
   *
   * An action declared `.seatUndoable()` may also change the shared board: its undo puts back the
   * board elements it changed, until another seat's action changes or picks one of them. That is
   * the one way another seat's action ends a seat's undo.
   */
  seatUndo?: boolean;
}

/**
 * Configuration for switch flow (branch based on condition)
 */
export interface SwitchConfig<G extends Game = Game> extends BaseFlowConfig {
  /** Value to switch on */
  on: (context: FlowContext<G>) => unknown;
  /** Cases to match */
  cases: Record<string, FlowNode<G>>;
  /** Default case if no match */
  default?: FlowNode<G>;
}

/**
 * Configuration for if flow (conditional execution)
 */
export interface IfConfig<G extends Game = Game> extends BaseFlowConfig {
  /** Condition to check */
  condition: (context: FlowContext<G>) => boolean;
  /** Execute if true */
  then: FlowNode<G>;
  /** Execute if false */
  else?: FlowNode<G>;
}

/**
 * Configuration for execute flow (run side effect)
 */
export interface ExecuteConfig<G extends Game = Game> extends BaseFlowConfig {
  /** Function to execute */
  fn: (context: FlowContext<G>) => void;
  /**
   * Whether this step commits something an undo cannot honestly take back.
   *
   * `false` or absent (the default): the step is undo-transparent. Its effects live in the game
   * state, which a checkpoint restore reproduces exactly, so undo and rewind may cross it.
   *
   * `true`: undo and rewind are fenced here; no restore may target an action before it. Use it when
   * the effect escapes the state model, chiefly information reaching a human, such as dealing or
   * revealing hidden cards or showing a secret role. Restoring un-deals the card but cannot un-see
   * it.
   *
   * Ask "if the engine restored the snapshot from just before this step, would anything be wrong?",
   * not "is this step important". Scoring, drawing into a face-down deck and moving pieces are all
   * state, and state restores.
   */
  irreversible?: boolean;
}

/** A value JSON carries unchanged. */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/**
 * The computation of an external-result step, defined apart from the game so a browser that has
 * only the rules bundle can run it: list it in the game definition's `externalWork` and use it in
 * the flow with {@link ExternalResultConfig.work}. See docs/actions-and-flow.md, "externalResult".
 *
 * Every function sees only the committed input as JSON and nothing of the game, so a browser
 * running the same code reaches the same result as the trusted path.
 */
export interface ExternalWork<
  Input extends JsonValue = JsonValue,
  Result extends JsonValue = JsonValue,
  Progress extends JsonValue = JsonValue,
> {
  /** Names the step to the host and in the pending work. */
  name: string;
  /** The version of the input and of the computation; raise it when either changes meaning. */
  version: number;
  /**
   * Check a reported result against the input and return the result `apply` will receive, keeping
   * only what it consumes. Its JSON is what two reports are compared by, so a field left out here is
   * one no report can disagree on.
   */
  validate(report: unknown, input: Input): ExternalVerdict<Result>;
  /**
   * One bounded unit of the trusted computation: from the progress so far (undefined at first), the
   * next progress, or the result. The host persists the progress between units.
   */
  advance(input: Input, progress: Progress | undefined): ExternalAdvance<Result, Progress>;
  /**
   * The report a player's browser sends: the whole computation from the input, which `validate`
   * must accept as the result `advance` reaches.
   */
  report(input: Input): JsonValue;
}

/**
 * A step whose result is computed outside the game: the flow stops at it with no seat due until the
 * host applies a result. See docs/actions-and-flow.md, "externalResult".
 */
export interface ExternalResultConfig<
  G extends Game = Game,
  Input extends JsonValue = JsonValue,
  Result extends JsonValue = JsonValue,
  Progress extends JsonValue = JsonValue,
> {
  /** The step's computation, made with `externalWork()`. */
  work: ExternalWork<Input, Result, Progress>;
  /**
   * The input, read once when the step is entered and then fixed. Every seat and spectator is sent
   * it, so put in it only what all of them may see.
   */
  input(context: FlowContext<G>): Input;
  /** Apply a validated result to the game. */
  apply(context: FlowContext<G>, result: Result): void;
}

/** What {@link ExternalWork.validate} says of a report. */
export type ExternalVerdict<Result extends JsonValue = JsonValue> = { result: Result } | { refused: string };

/** What one {@link ExternalWork.advance} unit reaches. */
export type ExternalAdvance<Result extends JsonValue = JsonValue, Progress extends JsonValue = JsonValue> =
  | { progress: Progress }
  | { result: Result };

/**
 * The work an open external-result step waits on. `id` names this entry into the step: a later
 * entry, or one reached again after a rewind with another input, has another id.
 */
export interface PendingExternalWork {
  id: string;
  step: string;
  version: number;
  /** The step's input as JSON carries it. Typed loosely: a recursive type here is too deep for Vue's ref unwrapping. */
  input: unknown;
}

/**
 * Configuration for phase flow (named game phase)
 */
export interface PhaseConfig<G extends Game = Game> extends BaseFlowConfig {
  /** Phase name (required, displayed in UI) */
  name: string;
  /** Body to execute during this phase */
  do: FlowNode<G>;
}

/**
 * Union of all flow node types
 */
export type FlowNode<G extends Game = Game> =
  | { type: 'sequence'; config: SequenceConfig<G> }
  | { type: 'loop'; config: LoopConfig<G> }
  | { type: 'repeat'; config: RepeatNodeConfig<G> }
  | { type: 'each-player'; config: EachPlayerConfig<G> }
  | { type: 'for-each'; config: ForEachConfig<GameElement | string | number | boolean | null, G> }
  | { type: 'action-step'; config: ActionStepConfig<G> }
  | { type: 'simultaneous-action-step'; config: SimultaneousActionStepConfig<G> }
  | { type: 'switch'; config: SwitchConfig<G> }
  | { type: 'if'; config: IfConfig<G> }
  | { type: 'execute'; config: ExecuteConfig<G> }
  | { type: 'external-result'; config: ExternalResultConfig<G> }
  | { type: 'phase'; config: PhaseConfig<G> };

/**
 * Per-player awaiting state for simultaneous actions
 */
export interface PlayerAwaitingState {
  /** Player position */
  playerIndex: number;
  /**
   * The step's actions this player may take. Empty only while the player holds
   * a follow-up (see `FlowState.followUps`), which is then all it can take.
   */
  availableActions: string[];
  /**
   * Whether this player is done with the step. Never true while it holds a
   * follow-up; a player that is not done is due to act.
   */
  completed: boolean;
}

/**
 * Flow execution state
 */
export interface FlowState {
  /** Current position in the flow */
  position: FlowPosition;
  /** Whether the flow is complete */
  complete: boolean;
  /** Whether awaiting player input */
  awaitingInput: boolean;
  /**
   * The seat an action step is awaiting. Present only while an action step is
   * the step awaiting input: absent in a simultaneous step (read
   * `awaitingPlayers`), and absent once the flow is complete. To ask "who may
   * act" across both kinds of step, use `dueSeats` (seat-activity).
   */
  currentPlayer?: number;
  /** The actions that action step offers `currentPlayer`. Present exactly when `currentPlayer` is. */
  availableActions?: string[];
  /** Every seat a simultaneous step is awaiting, with each seat's own actions. */
  awaitingPlayers?: PlayerAwaitingState[];
  /** Current named phase (for UI display) */
  currentPhase?: string;
  /**
   * Actions committed in the open step's frame, every link of a follow-up chain counted (move
   * limits count a chain once). Present while an action step or a simultaneous step awaits input,
   * whether or not it declares `maxMoves`. Undo reads it as the turn's reach: a missing value means
   * no undo, never a guess.
   */
  moveCount?: number;
  /** Committed actions still in effect, by seat, in the open simultaneous step. Server-side only. */
  simultaneousActionCounts?: Readonly<Partial<Record<number, number>>>;
  /**
   * Name of the action step whose fresh entry re-prompted the seat that had just acted without
   * declaring {@link ActionStepConfig.turnScope}.
   *
   * Present only while that frame is the active one. `moveCount` is 0 there for a structural reason
   * rather than because the seat has done nothing, so the undo refusal quotes this instead of "No
   * actions to undo".
   */
  turnScopeUndeclared?: string;
  /**
   * Present while the open step is a simultaneous step that undoes per seat
   * ({@link SimultaneousActionStepConfig.seatUndo}). Server-side only.
   */
  seatUndo?: true;
  /**
   * Present while the open step is an action step whose Undo takes back one
   * action at a time ({@link ActionStepConfig.undo}). Server-side only.
   */
  undoEachAction?: true;
  /**
   * Present while the open action step is declared
   * {@link ActionStepConfig.handoffUndo} and its seat has neither picked nor
   * acted in it yet. Server-side only.
   */
  handoffUndo?: true;
  /**
   * Present while a step declared {@link ActionStepConfig.timed} is awaiting
   * input. The host that receives it owns the clock and closes the step.
   */
  timed?: true;
  /**
   * Seconds of watching the open timed step started with, as its {@link StepTiming} `watchSeconds`
   * resolved when it was entered. Present only beside `timed` and only when more than 0.
   */
  watchSeconds?: number;
  /** Present while an external-result step waits on its result. No seat is due then. */
  external?: PendingExternalWork;
  /** Error from last action if it failed (cleared on success) */
  actionError?: string;
  /**
   * True when the failed action may have changed the game before it stopped: author code threw
   * inside `execute()`. A clean refusal or a validation rejection never sets it. The runner rolls
   * the game back to the pre-action checkpoint when it sees this.
   */
  actionPartiallyApplied?: boolean;
  /**
   * The follow-ups the open step holds, at most one per seat, ordered by seat.
   * Each belongs to the seat whose action returned it, and only that seat is
   * offered it or may take it (`followUpForSeat`). While a seat holds one, the
   * step does not end its part (turn-based) or mark it done (simultaneous); the
   * seat drops it only by taking another action the step offers. Absent when
   * none is held.
   */
  followUps?: PublishedFollowUp[];
  // ActionResult.data stays off FlowState, which goes to every seat, because data is the actor's private return (BUG-017).
}

/**
 * A follow-up as the flow holds it: the {@link FollowUpAction} an action
 * returned, plus the seat that took that action. `seat` is the follow-up's
 * owner, recorded by the flow when the action's result is recorded, so every
 * host and check reads the same owner.
 */
export interface PublishedFollowUp extends FollowUpAction {
  /** The seat whose action returned this follow-up: the only seat that may take it. */
  seat: number;
}

/**
 * Structured, human- and machine-readable description of "where in the flow
 * are we right now" — produced by `describeFlowPosition()` and exposed via
 * `Game.getFlowDebugInfo()`.
 */
export interface FlowDebugInfo {
  /** Current named phase, read directly from `FlowState.currentPhase`. */
  phase?: string;
  /** Most-specific named node reached by following the flow position's path; falls back to the node's `type` (e.g. `'action-step'`) when unnamed. */
  step?: string;
  /** Raw index path, for machine consumers that want the exact position. */
  path: number[];
  /** Seat(s) currently awaited, mirrors `FlowState.currentPlayer`/`awaitingPlayers`. */
  awaiting: {
    /** Current player seat if awaiting input (single-player action steps). */
    currentPlayer?: number;
    /** Seats awaiting input (simultaneous action steps). */
    awaitingPlayers?: number[];
  };
  /** Human-readable one-liner, e.g. "phase *pegging* -> step *player-turn*, waiting on seat 2". */
  describe(): string;
}

/**
 * Flow definition for a game: a plain object handed to `Game.setFlow()`.
 *
 * It says how play proceeds, not how it ends. The end and the winners are declared on `Game`:
 * `finish(winners)`, or overrides of `isFinished()` and `getWinners()`.
 */
export interface FlowDefinition<G extends Game = Game> {
  /** The root flow node */
  root: FlowNode<G>;
  /** Setup function called before flow starts */
  setup?: (context: FlowContext<G>) => void;
  /** Called when entering a named phase */
  onEnterPhase?: (phaseName: string, context: FlowContext<G>) => void;
  /** Called when exiting a named phase */
  onExitPhase?: (phaseName: string, context: FlowContext<G>) => void;
}
