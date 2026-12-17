import type { Game, PlayerOf } from '../element/game.js';
import type { VisibilityState } from '../element/visibility.js';
import { GameElement, hasZoneVisibility, withheldFromSeat, WITHHELD_PILE_BRANCH } from '../element/game-element.js';
import { Player } from '../player/player.js';
import { devWarn, isDevMode } from '../../utils/dev.js';
import { PlayerFacingError, orNoMoveWhenWithheld } from '../errors.js';
import { withDevDetail } from '../action/rules-error.js';
import { changing, flowStateRead } from '../element/state-version.js';
import type { ActionResult, FollowUpAction } from '../action/types.js';
import type { AcceptedArgs } from '../action/action.js';
import type {
  FlowNode,
  FlowContext,
  FlowPosition,
  TurnRun,
  FlowState,
  PublishedFollowUp,
  FlowDefinition,
  SequenceConfig,
  LoopConfig,
  RepeatNodeConfig,
  EachPlayerConfig,
  ForEachConfig,
  ActionStepConfig,
  SimultaneousActionStepConfig,
  SwitchConfig,
  IfConfig,
  ExecuteConfig,
  ExternalResultConfig,
  ExternalWork,
  JsonValue,
  PhaseConfig,
  PlayerAwaitingState,
} from './types.js';
import { flowChildCount, flowNodeName, resolveFlowChild, SWITCH_DEFAULT_KEY } from './flow-navigation.js';
import { resolveWatchSeconds, timedStepFields } from './timed-step.js';
import { canonicalJson, digestOf, STALE_EXTERNAL_RESULT, type ExternalAccepted, type ExternalRefusal } from './external-result.js';
import { ownValue, setOwnValue } from '../../utils/own-key.js';

interface StepResult {
  awaitingInput: boolean;
}

const DEFAULT_MAX_ITERATIONS = 10000;

// A live element is not structured-cloneable, so flow state holds this marker to cross postMessage and RPC.
interface SerializedFlowElement {
  __flowElementId: number;
  className: string;
  // One scalar ancestor id, so a redacted restore can relink without leaking a hidden zone's child count (#726).
  __hiddenContainerId?: number;
}

const WITHHELD_FLOW_ELEMENT = { __elementRef: WITHHELD_PILE_BRANCH } as const;

// Outermost, not nearest: anything below a concealing ancestor may itself be missing from the view.
function hiddenContainerIdOf(element: GameElement): number | undefined {
  let found: number | undefined;
  for (let ancestor = element.parent; ancestor; ancestor = ancestor.parent) {
    const zoneVisibility = hasZoneVisibility(ancestor) ? ancestor.getZoneVisibility() : undefined;
    if (!isPublic(ancestor.getEffectiveVisibility()) || (zoneVisibility && !isPublic(zoneVisibility))) {
      found = ancestor.id;
    }
  }
  return found;
}

function isPublic(visibility: VisibilityState): boolean {
  return visibility.mode === 'all' && !visibility.exceptPlayers?.length;
}

function isSerializedFlowElement(value: unknown): value is SerializedFlowElement {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as SerializedFlowElement).__flowElementId === 'number' &&
    typeof (value as SerializedFlowElement).className === 'string'
  );
}

function encodeFlowValue(value: unknown): unknown {
  if (value instanceof GameElement) {
    if (withheldFromSeat(value)) return WITHHELD_FLOW_ELEMENT;
    const marker: SerializedFlowElement = { __flowElementId: value.id, className: value.constructor.name };
    const hiddenContainerId = hiddenContainerIdOf(value);
    if (hiddenContainerId !== undefined) {
      marker.__hiddenContainerId = hiddenContainerId;
    }
    return marker;
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(encodeFlowValue);
  }
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    setOwnValue(result, key, encodeFlowValue(entry));
  }
  return result;
}

function resolveFlowElement(
  marker: SerializedFlowElement,
  game: Game,
  idRemap: Map<number, number> | undefined,
  name: string,
): GameElement {
  const live = game.getElementById(marker.__flowElementId);
  if (live && live.constructor.name === marker.className) return live;
  // A full restore holds every element the marker was written against, so a miss there is a real mismatch (#947).
  if (idRemap) {
    const syntheticId = idRemap.get(marker.__flowElementId);
    const resolved =
      (syntheticId !== undefined ? game.getElementById(syntheticId) : undefined) ??
      (marker.__hiddenContainerId !== undefined ? game.getElementById(marker.__hiddenContainerId) : undefined);
    if (resolved) return resolved;
  }
  throw new Error(
    `Flow ${name} references element id ${marker.__flowElementId} (${marker.className}), but it no longer ` +
    `exists in the game: it is neither in the tree nor in game.pile. An element the flow holds must stay in ` +
    `the game; remove() it or move it instead of detaching it, or restore the flow with the state it was saved with.`
  );
}

function relinkFlowValue(
  value: unknown,
  game: Game,
  idRemap: Map<number, number> | undefined,
  kind: string,
  path?: string,
): unknown {
  if (value === null || typeof value !== 'object' || value instanceof GameElement) {
    return value;
  }
  if (isSerializedFlowElement(value)) {
    return resolveFlowElement(value, game, idRemap, `${kind} '${path}'`);
  }
  if ((value as { __elementRef?: unknown }).__elementRef === WITHHELD_PILE_BRANCH) {
    return undefined;
  }
  if (Array.isArray(value)) {
    return value.map((entry, i) => relinkFlowValue(entry, game, idRemap, kind, `${path}[${i}]`));
  }
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    setOwnValue(result, key, relinkFlowValue(entry, game, idRemap, kind, path === undefined ? key : `${path}.${key}`));
  }
  return result;
}

function createContext<G extends Game>(
  game: G,
  player?: PlayerOf<G>,
  variables: Record<string, unknown> = {}
): FlowContext<G> {
  return {
    game,
    player,
    variables,
    set: (name: string, value: unknown) => {
      setOwnValue(variables, name, value);
    },
    get: <T = unknown>(name: string): T | undefined => {
      if (!Object.hasOwn(variables, name)) {
        devWarn(
          `flow-get-unset:${name}`,
          `ctx.get('${name}') read a flow variable that was never set.\n` +
          `  It returns undefined, and an idiomatic '?? default' fallback will silently mask this\n` +
          `  (e.g. a counter that resets every turn) instead of failing loud.\n` +
          `  Fix one of:\n` +
          `    - Spelling: make the key match the one passed to setVar(...) / forEach({ as: ... }).\n` +
          `    - Initialization: setVar('${name}', <initial>) before reading it (e.g. in flow setup).`
        );
      }
      return ownValue(variables, name) as T | undefined;
    },
  };
}

interface ExecutionFrame<G extends Game = Game> {
  node: FlowNode<G>;
  index: number;
  completed: boolean;
  data?: Record<string, unknown> & { waitingForActions?: Record<number, true> };
}

// Input and progress are kept as their JSON text, so a restore's element relinking never reads inside them.
interface ExternalFrameData {
  id: string;
  version: number;
  input: string;
  progress?: string;
}

type ExternalFrame<G extends Game> = ExecutionFrame<G> & {
  node: { type: 'external-result'; config: ExternalResultConfig<G> };
  data: { external: ExternalFrameData };
};

/**
 * Thrown when the flow throws AFTER the triggering action has already
 * committed game state (e.g. a switchOn immediately following an action step
 * whose `on` yields a value with no matching case and no default).
 *
 * Failing loud is correct — the flow definition cannot continue — but callers
 * that maintain an action history (GameRunner) MUST catch this error class
 * and record the committed action, otherwise action history diverges from
 * applied game state and replay/undo/snapshot become inconsistent.
 */
export class FlowHaltedError extends PlayerFacingError {
  constructor(cause: unknown) {
    super(withDevDetail(
      'Game halted: the flow failed after the action was committed. ' +
      'This is a flow-definition bug, not a retryable player error; the game cannot continue until the flow definition is fixed.',
      cause,
    ));
    this.name = 'FlowHaltedError';
    // The message carries the cause only in dev, so whoever reports the halt logs it from here (#1120).
    this.cause = cause;
  }
}

function openFrameKey(state: FlowState): string {
  return `__frame_${state.position.path.length - 1}`;
}

export function heldFollowUpIn(state: FlowState, seat: number): unknown {
  const followUps = state.position.frameData?.[openFrameKey(state)]?.followUps as Record<string, unknown> | undefined;
  return followUps?.[String(seat)];
}

export function withHeldFollowUp(state: FlowState, seat: number, followUp: unknown): FlowState {
  const key = openFrameKey(state);
  const { followUps, ...data } = state.position.frameData?.[key] ?? {};
  const held = { ...(followUps as Record<string, unknown> | undefined) };
  if (followUp === undefined) delete held[String(seat)];
  else held[String(seat)] = followUp;
  const frame = Object.keys(held).length > 0 ? { ...data, followUps: held } : data;
  return { ...state, position: { ...state.position, frameData: { ...state.position.frameData, [key]: frame } } };
}

function accepted(step: string, result: unknown): ExternalAccepted {
  const json = canonicalJson(result, `The result of step '${step}'`);
  return { ok: true, digest: digestOf(json), result: JSON.parse(json) as JsonValue };
}

function isRefusedVerdict(verdict: unknown): verdict is { refused: string } {
  return typeof verdict === 'object' && verdict !== null && typeof (verdict as { refused?: unknown }).refused === 'string';
}

function isAcceptedVerdict(verdict: unknown): verdict is { result: unknown } {
  return typeof verdict === 'object' && verdict !== null && 'result' in verdict;
}

export class FlowEngine<G extends Game = Game> {
  private game: G;
  private definition: FlowDefinition<G>;
  private stack: ExecutionFrame<G>[] = [];
  private variables: Record<string, unknown> = {};
  private currentPlayer?: PlayerOf<G>;
  private awaitingInput = false;
  private availableActions: string[] = [];
  private complete = false;
  private lastActionResult?: ActionResult;
  private actionError?: string;
  private actionPartiallyApplied = false;
  private awaitingPlayers: PlayerAwaitingState[] = [];
  private currentPhase?: string;
  // Throws, not warns: registered actions are fixed at construction, so a missing name never becomes available.
  private requireRegisteredActions(actionNames: string[], stepName: string): void {
    for (const actionName of actionNames) {
      if (this.game.getAction(actionName)) continue;
      const registered = this.game.getActionNames();
      throw new Error(
        `Flow step '${stepName}' references unknown action '${actionName}'.\n` +
        `  Registered actions: ${registered.length ? registered.join(', ') : '(none)'}\n` +
        `  Fix: define it with Action.create('${actionName}') and register it via ` +
        `this.registerActions(...) in your game's constructor, or correct the name in the flow.`
      );
    }
  }

  private offeredActions(declared: string[], player: Player, stepName: string): string[] {
    this.requireRegisteredActions(declared, stepName);
    const executor = this.game.getActionExecutor();
    return declared.filter((name) => orNoMoveWhenWithheld(
      name, player.seat, () => executor.isActionAvailable(this.game.getAction(name)!, player), () => false,
    ));
  }

  private seatEligibility(
    config: SimultaneousActionStepConfig<G>,
    context: FlowContext<G>,
    player: Player,
    frame: ExecutionFrame<G>,
  ): 'skipped' | 'done' | 'awaited' {
    if (this.heldFollowUp(frame, player.seat) !== undefined) return 'awaited';
    if (config.skipPlayer?.(context, player as never)) return 'skipped';
    if (config.playerDone?.(context, player as never)) return 'done';
    return 'awaited';
  }

  private offeredSequentialActions(config: ActionStepConfig<G>, context: FlowContext<G>, player: Player): string[] {
    return this.offeredActions(this.declaredSequentialActions(config, context), player, config.name ?? 'action-step');
  }

  private offeredSimultaneousActions(
    config: SimultaneousActionStepConfig<G>,
    context: FlowContext<G>,
    player: Player,
  ): string[] {
    return this.offeredActions(this.declaredSimultaneousActions(config, context, player), player, config.name ?? 'simultaneous-action-step');
  }

  private declaredSequentialActions(config: ActionStepConfig<G>, context: FlowContext<G>): string[] {
    return typeof config.actions === 'function' ? config.actions(context) : config.actions;
  }

  private declaredSimultaneousActions(
    config: SimultaneousActionStepConfig<G>,
    context: FlowContext<G>,
    player: Player,
  ): string[] {
    return typeof config.actions === 'function' ? config.actions(context, player as never) : config.actions;
  }

  /**
   * Whether the open step, awaiting `seat`, lists `actionName` for it, whether
   * or not the seat can take it now: what a pending action already started
   * must still be, once another seat's move has ended its condition or its
   * choices and so dropped it from the seat's offer.
   */
  declaresAction(seat: number, actionName: string): boolean {
    const frame = this.stack[this.stack.length - 1];
    const player = this.game.getPlayer(seat);
    if (!this.awaitingInput || !frame || !player) return false;
    const context = this.createContext();
    if (frame.node.type === 'action-step') {
      return this.currentPlayer?.seat === seat
        && this.declaredSequentialActions(frame.node.config as ActionStepConfig<G>, context).includes(actionName);
    }
    if (frame.node.type !== 'simultaneous-action-step') return false;
    const config = frame.node.config as SimultaneousActionStepConfig<G>;
    return this.awaitingPlayers.some((p) => p.playerIndex === seat && !p.completed)
      && this.declaredSimultaneousActions(config, context, player).includes(actionName);
  }

  private moveCount = 0;
  private externalEntries = 0;
  // Carries a seat's run across frames so a turnScope 'continue' step keeps its undo reach.
  private turnRun?: TurnRun;
  private currentActionConfig?: ActionStepConfig<G>;
  /**
   * Count of completed irreversible `execute()` flow nodes, those declared
   * `{ irreversible: true }`. An ordinary `execute()` does not advance it.
   *
   * Read it after each action to detect an advance. It is not itself the
   * durable undo fence: a fresh `FlowEngine`, built on every restore, starts
   * it at 0.
   */
  irreversibleCommitCount = 0;

  constructor(game: G, definition: FlowDefinition<G>) {
    this.game = game;
    this.definition = definition;
  }

  /**
   * Start the flow from the beginning: run the flow's `setup`, then every node
   * from the root until the flow needs input or completes.
   */
  start(): FlowState {
    const context = this.createContext();
    if (this.definition.setup) {
      changing(this.game._ctx, () => this.definition.setup!(context));
    }
    this.resetToRoot(context.variables);
    return this.run();
  }

  private resetToRoot(variables: Record<string, unknown>): void {
    this.stack = [{ node: this.definition.root, index: 0, completed: false }];
    this.variables = { ...variables };
    this.currentPlayer = this.game.firstPlayer;
    this.awaitingInput = false;
    this.availableActions = [];
    this.awaitingPlayers = [];
    this.complete = false;
    this.currentActionConfig = undefined;
    this.moveCount = 0;
    this.externalEntries = 0;
    this.turnRun = undefined;
    this.lastActionResult = undefined;
    this.actionError = undefined;
    this.actionPartiallyApplied = false;
    this.currentPhase = undefined;
  }

  /**
   * Resume flow after player action
   * @param playerIndex For simultaneous actions; defaults to the current player
   * @param onAccepted Handed the action's args once its checks accept them
   * (`PerformOptions.onAccepted`)
   */
  resume(actionName: string, args: Record<string, unknown>, playerIndex?: number, onAccepted?: AcceptedArgs): FlowState {
    if (!this.awaitingInput) {
      throw new Error('Flow is not awaiting input');
    }

    const currentFrame = this.stack[this.stack.length - 1];

    if (currentFrame?.node.type === 'simultaneous-action-step') {
      return this.resumeSimultaneousAction(actionName, args, playerIndex, currentFrame, onAccepted);
    }

    const player = this.currentPlayer!;

    const followUp = currentFrame && this.heldFollowUp(currentFrame, player.seat);
    if (followUp?.action === actionName) {
      return this.resumeAfterExternalAction(this.performFollowUp(followUp, player, args, onAccepted), player.seat);
    }

    if (currentFrame?.node.type === 'action-step' && !this.availableActions.includes(actionName)) {
      this.actionError = `Action ${actionName} is not available in the current flow step`;
      return this.getState();
    }

    return this.resumeAfterExternalAction(this.game.performAction(actionName, player, args, { onAccepted }), player.seat);
  }

  // A follow-up's condition is not rechecked and it runs with its published args; client args name only picks (#662).
  private performFollowUp(
    followUp: FollowUpAction,
    player: PlayerOf<G>,
    args: Record<string, unknown>,
    onAccepted: AcceptedArgs | undefined,
  ): ActionResult {
    return this.game.performAction(followUp.action, player, args, { followUp, onAccepted });
  }

  /**
   * Resume flow after an action was executed externally (e.g., via pending action).
   * This is like resume() but skips the action execution since it already happened.
   * @param seat The seat that took the action: the owner of any follow-up it returned
   */
  resumeAfterExternalAction(result: ActionResult, seat: number): FlowState {
    if (!this.awaitingInput) {
      throw new Error('Flow is not awaiting input');
    }

    const frame = this.stack[this.stack.length - 1];
    if (frame?.node.type === 'simultaneous-action-step') return this.settleExternalSimultaneousAction(frame, seat, result);

    if (frame?.node.type === 'action-step' && this.currentPlayer?.seat !== seat) {
      throw new Error(
        `Seat ${seat} took an action, but the open action step is awaiting seat ${this.currentPlayer?.seat}, ` +
          `so it cannot be settled there. Ask GameRunner.refusalToPick(action, seat, pending) before running a pending action.`,
      );
    }

    if (!this.recordActionResult(result, seat)) return this.getState();
    this.awaitingInput = false;
    return this.continueAfterCommittedAction(result);
  }

  private settleExternalSimultaneousAction(frame: ExecutionFrame<G>, seat: number, result: ActionResult): FlowState {
    const playerState = this.awaitingPlayers.find((p) => p.playerIndex === seat && !p.completed);
    const player = this.game.getPlayer(seat);
    if (!playerState || !player) {
      throw new Error(
        `Seat ${seat} is not awaited by the open simultaneous step, so its action cannot be settled there. ` +
          `Ask GameRunner.refusalToPick(action, seat, pending) before running a pending action.`,
      );
    }
    return this.settleSimultaneousAction(frame, playerState, player, result);
  }

  /**
   * A host deadline passed (a timed step's, or one the host keeps on any
   * step) while `seat` held a follow-up, and the step does not offer that
   * seat the game's idle action. Host deadlines always win: the follow-up is
   * dropped and the seat's part ends, as if it had finished. In an action step
   * that ends the step; in a simultaneous step the seat is marked done and the
   * step ends when its `allDone` says so.
   *
   * The runner records the expiry as an entry of the action history, so the
   * step counts it the way it counts an action: in the undo window (an action
   * step's `actionCount`, a simultaneous step's `moveCount`) and in the run a
   * `turnScope: 'continue'` step carries on from. It is not a move: the chain
   * it ended never completed, so move limits do not see it.
   *
   * Only for a host closing a seat at a deadline, after checking that the seat
   * holds a follow-up the step's idle action cannot replace.
   */
  expireHeldSeat(seat: number): FlowState {
    const frame = this.stack[this.stack.length - 1];
    if (!this.awaitingInput || !frame || !this.heldFollowUp(frame, seat)) {
      throw new Error(`Seat ${seat} holds no follow-up in the open step, so there is nothing to expire.`);
    }
    this.holdFollowUp(frame, seat, undefined);
    if (frame.node.type === 'simultaneous-action-step') return this.expireSimultaneousSeat(frame, seat);

    const actionCount = ((frame.data?.actionCount as number) ?? 0) + 1;
    frame.data = { ...frame.data, actionCount };
    this.turnRun = { player: seat, count: (frame.data.moveCount as number) ?? 0, actions: actionCount };
    this.completeActionStep(frame);
    this.awaitingInput = false;
    return this.run();
  }

  /**
   * Count a debug panel edit in the open step's undo window, as an expiry is
   * counted: the runner records it as an entry of the action history, and undo
   * maps the window onto the history. It is not a move, so move limits do not
   * see it.
   */
  countDebugEdit(): void {
    const frame = this.stack[this.stack.length - 1];
    if (!this.awaitingInput || !frame) return;
    if (frame.node.type === 'simultaneous-action-step') {
      this.countSimultaneousOp(frame);
      return;
    }
    if (frame.node.type !== 'action-step') return;
    const actionCount = ((frame.data?.actionCount as number) ?? 0) + 1;
    frame.data = { ...frame.data, actionCount };
    if (this.turnRun) this.turnRun = { ...this.turnRun, actions: actionCount };
  }

  private expireSimultaneousSeat(frame: ExecutionFrame<G>, seat: number): FlowState {
    const config = frame.node.config as SimultaneousActionStepConfig;
    const playerState = this.awaitingPlayers.find((p) => p.playerIndex === seat);
    if (playerState) playerState.completed = true;
    this.countSimultaneousOp(frame);
    return this.endSimultaneousStepIfAllDone(frame, config);
  }

  private countSimultaneousOp(frame: ExecutionFrame<G>, action?: { seat: number; delta: 1 | -1 }): void {
    const moveCount = ((frame.data?.moveCount as number) ?? 0) + 1;
    const counts = frame.data?.simultaneousActionCounts as FlowState['simultaneousActionCounts'];
    frame.data = { ...frame.data, moveCount };
    if (counts && action) {
      const { seat, delta } = action;
      frame.data.simultaneousActionCounts = { ...counts, [seat]: (counts[seat] ?? 0) + delta };
    }
    this.moveCount = moveCount;
  }

  private endSimultaneousStepIfAllDone(frame: ExecutionFrame<G>, config: SimultaneousActionStepConfig): FlowState {
    const allDone = config.allDone
      ? config.allDone(this.createContext())
      : this.awaitingPlayers.every((p) => p.completed);
    if (!allDone) {
      this.warnIfDeadlockedSimultaneousStep(config);
      return this.getState();
    }
    this.awaitingInput = false;
    this.awaitingPlayers = [];
    frame.completed = true;
    return this.run();
  }

  /**
   * `seat` took back its last action in the open step that undoes per seat,
   * and its own state is already restored: count the undo in the step's window,
   * as an expiry is counted, and settle the seat again from its restored state,
   * putting it back in the step when the undone action had ended its part, and
   * ending the step when the restored state is what its `allDone` waits for.
   */
  reopenSimultaneousSeat(seat: number): FlowState {
    const frame = this.stack[this.stack.length - 1];
    const playerState = this.awaitingPlayers.find((p) => p.playerIndex === seat);
    const player = this.game.getPlayer(seat);
    if (!this.awaitingInput || frame?.node.type !== 'simultaneous-action-step' || !playerState || !player) {
      throw new Error(`Seat ${seat} is not part of an open simultaneous step, so it has no action to take back there.`);
    }
    this.countSimultaneousOp(frame, { seat, delta: -1 });
    const config = frame.node.config as SimultaneousActionStepConfig;
    this.reevaluateSimultaneousSeat(frame, config, playerState, player, this.createContext());
    return this.endSimultaneousStepIfAllDone(frame, config);
  }

  // Taking another action is how a seat declines its follow-up.
  private recordActionResult(result: ActionResult, seat: number): boolean {
    this.lastActionResult = result;
    if (!result.success) {
      this.actionError = result.error;
      // The flow stays put, but the runner still has to roll back a failure that applied part of its changes (#325).
      this.actionPartiallyApplied = result.partiallyApplied === true;
      return false;
    }
    this.actionError = undefined;
    this.actionPartiallyApplied = false;
    this.holdFollowUp(this.stack[this.stack.length - 1], seat, result.followUp);
    return true;
  }

  private heldFollowUps(frame: ExecutionFrame<G> | undefined): Record<string, FollowUpAction> {
    return (frame?.data?.followUps as Record<string, FollowUpAction> | undefined) ?? {};
  }

  private heldFollowUp(frame: ExecutionFrame<G>, seat: number): FollowUpAction | undefined {
    return this.heldFollowUps(frame)[String(seat)];
  }

  private holdFollowUp(frame: ExecutionFrame<G> | undefined, seat: number, followUp: FollowUpAction | undefined): void {
    if (!frame) return;
    const held = { ...this.heldFollowUps(frame) };
    if (followUp) {
      held[String(seat)] = { ...followUp };
    } else if (held[String(seat)]) {
      delete held[String(seat)];
    } else {
      return;
    }
    const { followUps: _replaced, ...rest } = frame.data ?? {};
    frame.data = Object.keys(held).length > 0 ? { ...rest, followUps: held } : rest;
  }

  private warnIfFollowUpStalls(stepName: string, seat: number, followUp: FollowUpAction): void {
    if (!isDevMode()) return;
    const player = this.game.getPlayer(seat);
    const action = this.game.getAction(followUp.action);
    if (!player || !action) return;
    let stalls: boolean;
    let reason = 'that action has no valid choice for seat ' + seat + ' right now';
    try {
      stalls = !this.game.getActionExecutor().hasFollowUpChoices(action, player, followUp.args ?? {});
    } catch (error) {
      stalls = true;
      reason = `its args could not be read: ${error instanceof Error ? error.message : String(error)}`;
    }
    if (!stalls) return;
    devWarn(
      `follow-up-stall:${stepName}:${followUp.action}`,
      `Step "${stepName}" holds seat ${seat} for its follow-up '${followUp.action}', but ${reason}, ` +
        `so the seat cannot take it and the step will not move on. A follow-up holds its seat until it is ` +
        `taken or the seat takes another action the step offers: list such an action in the step (a 'done' ` +
        `or end action), give the follow-up a choice that is always valid, or return the follow-up only ` +
        `when it can be completed.`,
    );
  }

  // The action already committed, so a throw here is wrapped for the runner to record that action first.
  private continueAfterCommittedAction(result: ActionResult): FlowState {
    try {
      this.handleActionStepCompletion(result);
      return this.run();
    } catch (error) {
      if (error instanceof FlowHaltedError) throw error;
      throw new FlowHaltedError(error);
    }
  }

  private handleActionStepCompletion(result: ActionResult): boolean {
    const currentFrame = this.stack[this.stack.length - 1];
    if (currentFrame?.node.type !== 'action-step') {
      return false;
    }

    const config = currentFrame.node.config as ActionStepConfig;

    // Every committed action, each follow-up link included, counts toward undo reach (#495); moves count a chain once.
    const actionCount = ((currentFrame.data?.actionCount as number) ?? 0) + 1;
    currentFrame.data = { ...currentFrame.data, actionCount };

    // A follow-up chain counts as one move, so it never counts against a parent loop's maxIterations.
    if (result.followUp) {
      return true;
    }

    const currentMoveCount = (currentFrame.data?.moveCount as number) ?? 0;
    const newMoveCount = currentMoveCount + 1;
    currentFrame.data = { ...currentFrame.data, moveCount: newMoveCount };

    if (this.currentPlayer) {
      this.turnRun = { player: this.currentPlayer.seat, count: newMoveCount, actions: actionCount };
    }

    if (config.maxMoves && newMoveCount >= config.maxMoves) {
      this.completeActionStep(currentFrame);
    } else if (config.repeatUntil) {
      if (config.repeatUntil(this.createContext())) {
        this.completeActionStep(currentFrame);
      }
    } else if (!config.maxMoves) {
      this.completeActionStep(currentFrame);
    }

    return false;
  }

  private completeActionStep(frame: ExecutionFrame<G>): void {
    this.restorePlayerFromActionStep(frame);
    frame.completed = true;
    this.currentActionConfig = undefined;
    this.moveCount = 0;
  }

  private restorePlayerFromActionStep(frame: ExecutionFrame<G>): void {
    if (frame.data?.playerSaved) {
      this.currentPlayer = frame.data.previousPlayer as PlayerOf<G> | undefined;
    }
  }

  private restoreActionStepTracking(): void {
    const currentFrame = this.stack[this.stack.length - 1];
    if (currentFrame?.node.type === 'action-step') {
      this.currentActionConfig = currentFrame.node.config as ActionStepConfig<G>;
      this.moveCount = (currentFrame.data?.moveCount as number) ?? 0;
      return;
    }

    // Rehydrate it too, or a restore mid-step resets the simultaneous step's undo window to 0.
    if (currentFrame?.node.type === 'simultaneous-action-step') {
      this.currentActionConfig = undefined;
      this.moveCount = (currentFrame.data?.moveCount as number) ?? 0;
      return;
    }

    this.currentActionConfig = undefined;
    this.moveCount = 0;
  }

  // Only warns: allDone stays authoritative because something outside the step may still flip it.
  private warnIfDeadlockedSimultaneousStep(
    config: SimultaneousActionStepConfig<G>
  ): void {
    const noEligibleActor =
      this.awaitingPlayers.length === 0 || this.awaitingPlayers.every(p => p.completed);
    if (!noEligibleActor) return;

    const stepName = config.name ?? 'simultaneous-action-step';
    devWarn(
      `simultaneous-deadlock:${stepName}`,
      `Simultaneous step "${stepName}": every awaiting seat has completed but ` +
        `allDone() returned false, so this step will not finalize on its own. ` +
        `This step is either (a) intentionally held open for an external resume() ` +
        `or a game-state change that flips allDone() to true, or (b) a deadlock bug ` +
        `where allDone() can never become true -- in which case this step hangs forever. ` +
        `Next step: ensure something resumes this step, or that allDone() eventually ` +
        `returns true for the current game state.`
    );
  }

  /**
   * Re-derive the awaiting set of the open simultaneous step, admitting seats
   * that have become eligible since it opened.
   *
   * Every seat's actions are worked out at step entry and again whenever an
   * action settles. A seat whose legal actions a change outside any action
   * alters keeps a stale list until this is called. The set can grow (a seat
   * that had nothing to do is admitted once it does) or shrink.
   *
   * `skipPlayer` and `playerDone` are honoured exactly as at entry, and a seat
   * that already completed this step is left alone: a refresh never
   * un-completes a commitment. The step's `players` filter decides which seats
   * not already in the set may join; it never removes a seat already in it.
   *
   * Inside an action's own code (its execute) the acting seat is left as it
   * is: settling that action re-checks it by the same rules.
   *
   * In an open sequential action step it offers that step's seat what it
   * would after a move.
   *
   * Called from outside game code, it then ends the step when `allDone` holds,
   * as settling an action does. Inside game code the running action's settling
   * makes that check, so the flow runs on once.
   *
   * @param seat - Refresh only this seat. Omit to refresh every seat.
   * @returns The flow's state, once a refresh outside game code has re-checked `allDone`.
   */
  refreshAwaitingActions(seat?: number): FlowState | undefined {
    if (this.complete) return;
    const frame = this.stack[this.stack.length - 1];
    if (frame?.node.type === 'action-step') return this.refreshActionStep(seat);
    if (!frame || frame.node.type !== 'simultaneous-action-step') return;
    const config = frame.node.config as SimultaneousActionStepConfig;

    const context = this.createContext();
    const players = this.game.players as Player[];

    if (seat !== undefined && !players.some((p) => p.seat === seat)) {
      throw new Error(
        `refreshAwaitingActions: there is no seat ${seat} in this game (it has ${players.length}). ` +
          `Seats are 1-indexed.`,
      );
    }

    this.rederiveSimultaneousSeats(frame, config, context, seat, this.game._ctx._actingSeat);

    if (this.game._ctx._changingDepth > 0) return;
    return this.endSimultaneousStepIfAllDone(frame, config);
  }

  private rederiveSimultaneousSeats(
    frame: ExecutionFrame<G>,
    config: SimultaneousActionStepConfig,
    context: FlowContext<G>,
    seat: number | undefined,
    exceptSeat: number | undefined,
  ): void {
    const admissible = config.players
      ? new Set(config.players(context).map((p) => p.seat))
      : undefined;

    for (const player of this.game.players as Player[]) {
      if (seat !== undefined && player.seat !== seat) continue;
      if (player.seat === exceptSeat) continue;
      const existing = this.awaitingPlayers.find((p) => p.playerIndex === player.seat);
      if (existing?.completed) {
        if (frame.data?.waitingForActions?.[player.seat]) {
          this.reevaluateSimultaneousSeat(frame, config, existing, player, context);
        }
        continue;
      }
      // The players filter decides who joins, never who is removed.
      if (!existing && admissible && !admissible.has(player.seat)) continue;

      if (this.seatEligibility(config, context, player, frame) !== 'awaited') {
        if (existing) this.awaitingPlayers = this.awaitingPlayers.filter((p) => p !== existing);
        continue;
      }

      const available = this.offeredSimultaneousActions(config, context, player);

      if (available.length === 0 && this.heldFollowUp(frame, player.seat) === undefined) {
        if (existing) this.awaitingPlayers = this.awaitingPlayers.filter((p) => p !== existing);
        continue;
      }

      if (existing) {
        existing.availableActions = available;
      } else {
        this.awaitingPlayers.push({
          playerIndex: player.seat,
          availableActions: available,
          completed: false,
        });
      }
    }
  }

  private refreshActionStep(seat: number | undefined): FlowState | undefined {
    if (this.game._ctx._changingDepth > 0 || (seat !== undefined && seat !== this.currentPlayer?.seat)) return;
    this.awaitingInput = false;
    return this.run();
  }

  private reevaluateSimultaneousSeat(
    frame: ExecutionFrame<G>,
    config: SimultaneousActionStepConfig,
    playerState: PlayerAwaitingState,
    player: Player,
    context: FlowContext<G>,
  ): void {
    const eligibility = this.seatEligibility(config, context, player, frame);
    const waiting = frame.data?.waitingForActions;
    if (eligibility === 'skipped') {
      // A blocked seat remains a participant for undo even while skipped.
      if (!waiting?.[player.seat]) this.awaitingPlayers = this.awaitingPlayers.filter((p) => p !== playerState);
      return;
    }
    if (waiting) delete waiting[player.seat];
    if (eligibility === 'done') {
      playerState.completed = true;
      return;
    }

    playerState.completed = false;
    playerState.availableActions = this.offeredSimultaneousActions(config, context, player);
    const followUp = this.heldFollowUp(frame, player.seat);
    if (followUp) {
      this.warnIfFollowUpStalls(config.name ?? 'simultaneous-action-step', player.seat, followUp);
    } else if (playerState.availableActions.length === 0) {
      playerState.completed = true;
      if (config.playerDone || config.allDone) {
        frame.data = { ...frame.data, waitingForActions: { ...waiting, [player.seat]: true } };
      }
    }
  }

  private resumeSimultaneousAction(
    actionName: string,
    args: Record<string, unknown>,
    playerIndex: number | undefined,
    frame: ExecutionFrame<G>,
    onAccepted: AcceptedArgs | undefined,
  ): FlowState {
    let actingPlayerIndex = playerIndex;
    if (actingPlayerIndex === undefined) {
      const firstAwaiting = this.awaitingPlayers.find(p => !p.completed);
      if (firstAwaiting) {
        actingPlayerIndex = firstAwaiting.playerIndex;
      }
    }

    if (actingPlayerIndex === undefined) {
      // Completes without consulting allDone on purpose: a stray resume after every seat is done must not hang.
      const noEligibleActor = this.awaitingPlayers.length === 0
        || this.awaitingPlayers.every(p => p.completed);
      if (noEligibleActor) {
        this.awaitingInput = false;
        this.awaitingPlayers = [];
        frame.completed = true;
        return this.run();
      }
      throw new Error('No player specified and no awaiting players found');
    }

    // Player-input races (double submits, stale clients) are rejected like resume(), not thrown as engine errors.
    const playerState = this.awaitingPlayers.find(p => p.playerIndex === actingPlayerIndex);
    if (!playerState) {
      this.actionError = `Player ${actingPlayerIndex} is not awaiting action`;
      return this.getState();
    }
    if (playerState.completed) {
      this.actionError = `Player ${actingPlayerIndex} has already completed their action`;
      return this.getState();
    }
    const followUp = this.heldFollowUp(frame, actingPlayerIndex);
    const takesFollowUp = followUp?.action === actionName;
    if (!takesFollowUp && !playerState.availableActions.includes(actionName)) {
      this.actionError = `Action ${actionName} is not available for player ${actingPlayerIndex}`;
      return this.getState();
    }

    const player = this.game.getPlayer(actingPlayerIndex);
    if (!player) {
      throw new Error(`Invalid player position: ${actingPlayerIndex}`);
    }
    const result = takesFollowUp
      ? this.performFollowUp(followUp, player, args, onAccepted)
      : this.game.performAction(actionName, player, args, { onAccepted });
    return this.settleSimultaneousAction(frame, playerState, player, result);
  }

  private settleSimultaneousAction(
    frame: ExecutionFrame<G>,
    playerState: PlayerAwaitingState,
    player: PlayerOf<G>,
    result: ActionResult,
  ): FlowState {
    const config = frame.node.config as SimultaneousActionStepConfig;
    if (!this.recordActionResult(result, player.seat)) return this.getState();

    this.countSimultaneousOp(frame, { seat: player.seat, delta: 1 });

    try {
      if (this.game.isFinished()) return this.run();

      const context = this.createContext();
      this.reevaluateSimultaneousSeat(frame, config, playerState, player, context);
      this.rederiveSimultaneousSeats(frame, config, context, undefined, player.seat);

      return this.endSimultaneousStepIfAllDone(frame, config);
    } catch (error) {
      if (error instanceof FlowHaltedError) throw error;
      throw new FlowHaltedError(error);
    }
  }

  /**
   * The player whose turn it is: the seat the flow is running for (an
   * `eachPlayer` seat, an action step's player). None while a simultaneous
   * step is open (from the moment its conditions are first checked), since
   * every seat acts there, and none once the flow is complete.
   */
  getCurrentPlayer(): PlayerOf<G> | undefined {
    flowStateRead(this.game._ctx);
    const top = this.stack[this.stack.length - 1];
    const inSimultaneous = top?.node.type === 'simultaneous-action-step' && !top.completed;
    return inSimultaneous || this.complete ? undefined : this.currentPlayer;
  }

  /**
   * Get the current flow state
   */
  getState(): FlowState {
    flowStateRead(this.game._ctx);
    // Published only for an action step, or a simultaneous step offers every reader a stale prompt (#321).
    const awaitingActionStep =
      this.awaitingInput && this.stack[this.stack.length - 1]?.node.type === 'action-step';
    const state: FlowState = {
      position: this.getPosition(),
      complete: this.complete,
      awaitingInput: this.awaitingInput,
      currentPlayer: awaitingActionStep ? this.currentPlayer?.seat : undefined,
      availableActions: awaitingActionStep ? this.availableActions : undefined,
      // Deep copy: checkpoints keep this array uncloned, so a later in-place change would rewrite an earlier capture.
      awaitingPlayers: this.awaitingPlayers.length > 0
        ? this.awaitingPlayers.map(p => ({ ...p, availableActions: [...p.availableActions] }))
        : undefined,
      currentPhase: this.currentPhase,
    };

    this.publishMoveCounts(state);
    this.publishOpenStep(state);
    if (this.openStepUndoesPerSeat()) state.seatUndo = true;
    if (this.openStepUndoesEachAction()) state.undoEachAction = true;
    if (this.openStepAwaitsHandoffUndo()) state.handoffUndo = true;
    this.publishExternalWork(state);
    return state;
  }

  private publishExternalWork(state: FlowState): void {
    const external = this.pendingExternalFrame();
    if (!external) return;
    const { id, version, input } = external.data.external;
    state.external = { id, step: external.node.config.work.name, version, input: JSON.parse(input) };
  }

  private pendingExternalFrame(): ExternalFrame<G> | undefined {
    const top = this.stack[this.stack.length - 1];
    if (this.complete || top?.completed || top?.node.type !== 'external-result' || !top.data?.external) return undefined;
    return top as ExternalFrame<G>;
  }

  private pendingExternalWork(id: string): ExternalFrame<G> | undefined {
    const frame = this.pendingExternalFrame();
    if (!frame || frame.data.external.id !== id) return undefined;
    const { work } = frame.node.config;
    const saved = frame.data.external.version;
    if (saved !== work.version) {
      throw new Error(
        `The game waits on step '${work.name}' version ${saved}, but its rules now declare version ` +
          `${work.version}, which cannot read the input saved for it. Finish the game on the rules it was saved ` +
          'with, or start a new game.',
      );
    }
    return frame;
  }

  /** Check `report` against the pending work `id` without changing the game. */
  checkExternalResult(id: string, report: unknown): ExternalAccepted | ExternalRefusal {
    const frame = this.pendingExternalWork(id);
    if (!frame) return STALE_EXTERNAL_RESULT;
    const { work } = frame.node.config;
    let verdict: unknown;
    try {
      verdict = work.validate(report, JSON.parse(frame.data.external.input));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { ok: false, refusal: 'invalid', reason: `Step '${work.name}' could not read the report: ${reason}` };
    }
    if (isRefusedVerdict(verdict)) return { ok: false, refusal: 'invalid', reason: verdict.refused };
    if (!isAcceptedVerdict(verdict)) {
      throw new Error(`Step '${work.name}'s validate must return { result } or { refused: reason }, but it returned ${String(verdict)}.`);
    }
    return accepted(work.name, verdict.result);
  }

  /** The work of the open external-result step, or undefined when none is open. */
  pendingWork(): ExternalWork | undefined {
    return this.pendingExternalFrame()?.node.config.work;
  }

  /** Check the report the pending work `id`'s own `report` builds, as a browser's would be checked. */
  checkBuiltExternalReport(id: string): ExternalAccepted | ExternalRefusal {
    const frame = this.pendingExternalWork(id);
    if (!frame) return STALE_EXTERNAL_RESULT;
    return this.checkExternalResult(id, frame.node.config.work.report(JSON.parse(frame.data.external.input)));
  }

  /**
   * Apply `report`'s result to the pending work `id`, or refuse it and change nothing. The flow
   * stays at the step until {@link continueAfterExternalResult}.
   */
  applyExternalResult(id: string, report: unknown): ExternalAccepted | ExternalRefusal {
    const checked = this.checkExternalResult(id, report);
    if (checked.ok) this.applyToExternalStep(this.pendingExternalFrame()!, checked.result);
    return checked;
  }

  /** Apply a result the history recorded, as `validate` returned it, to the pending work `id`. */
  replayExternalResult(id: string, result: JsonValue): ExternalAccepted | ExternalRefusal {
    const frame = this.pendingExternalWork(id);
    if (!frame) return STALE_EXTERNAL_RESULT;
    const replayed = accepted(frame.node.config.work.name, result);
    this.applyToExternalStep(frame, replayed.result);
    return replayed;
  }

  /**
   * Run one unit of the pending work `id`'s trusted computation, keeping its progress in the step,
   * and apply the result once it is reached, as {@link applyExternalResult} does.
   */
  advanceExternalWork(id: string): { ok: true; applied?: ExternalAccepted } | ExternalRefusal {
    const frame = this.pendingExternalWork(id);
    if (!frame) return STALE_EXTERNAL_RESULT;
    const { work } = frame.node.config;
    const { input, progress } = frame.data.external;
    const step = work.advance(JSON.parse(input), progress === undefined ? undefined : JSON.parse(progress));
    if ('result' in step) {
      const applied = accepted(work.name, step.result);
      this.applyToExternalStep(frame, applied.result);
      return { ok: true, applied };
    }
    const saved = canonicalJson(step.progress, `The progress step '${work.name}' advanced to`);
    frame.data = { external: { ...frame.data.external, progress: saved } };
    return { ok: true };
  }

  private applyToExternalStep(frame: ExternalFrame<G>, result: JsonValue): void {
    const context = this.createContext();
    changing(this.game._ctx, () => frame.node.config.apply(context, structuredClone(result)));
    this.variables = { ...context.variables };
    frame.completed = true;
  }

  /** Run the flow on from an external-result step whose result was applied. */
  continueAfterExternalResult(): FlowState {
    try {
      return this.run();
    } catch (error) {
      throw error instanceof FlowHaltedError ? error : new FlowHaltedError(error);
    }
  }

  private publishMoveCounts(state: FlowState): void {
    if (!this.currentActionConfig && this.awaitingPlayers.length === 0) return;
    const top = this.stack[this.stack.length - 1];
    const data = top?.data ?? {};
    state.moveCount = top?.node.type === 'action-step' && typeof data.actionCount === 'number'
      ? data.actionCount
      : this.moveCount;
    const counts = data.simultaneousActionCounts as FlowState['simultaneousActionCounts'];
    if (counts) state.simultaneousActionCounts = { ...counts };
    // Published so the undo refusal can name the cause instead of saying "No actions to undo".
    const undeclared = data.turnScopeUndeclared;
    if (typeof undeclared === 'string') {
      state.turnScopeUndeclared = undeclared;
    }
  }

  /**
   * The host's instant when the open timed step opened: `undefined`
   * when the innermost frame is no step declared `timed`, `null` when the
   * host stamped no instant on the op that opened it. Not gated on
   * `awaitingInput`: a step's offers are read while it is being entered.
   */
  openTimedStepOpenedAt(): number | null | undefined {
    const data = this.stack[this.stack.length - 1]?.data;
    if (data?.timed !== true) return undefined;
    return typeof data.openedAt === 'number' ? data.openedAt : null;
  }

  /** Open the open timed step again at `now`, as a new game started from a saved position does. */
  reopenTimedStep(now: number): void {
    const frame = this.stack[this.stack.length - 1];
    if (frame?.data?.timed === true) frame.data = { ...frame.data, openedAt: now };
  }

  private openStepUndoesPerSeat(): boolean {
    const top = this.stack[this.stack.length - 1];
    return this.awaitingInput && top?.node.type === 'simultaneous-action-step'
      && (top.node.config as SimultaneousActionStepConfig).seatUndo === true;
  }

  private openStepUndoesEachAction(): boolean {
    const top = this.stack[this.stack.length - 1];
    return this.awaitingInput && top?.node.type === 'action-step'
      && (top.node.config as ActionStepConfig).undo === 'action';
  }

  private openStepAwaitsHandoffUndo(): boolean {
    const top = this.stack[this.stack.length - 1];
    return this.awaitingInput && top?.node.type === 'action-step'
      && (top.node.config as ActionStepConfig).handoffUndo === true
      && !top.data?.actionCount && !top.data?.picked;
  }

  /** The open step's seat made a pick, which closes a `handoffUndo` window as an action does. */
  notePick(): void {
    const top = this.stack[this.stack.length - 1];
    if (this.openStepAwaitsHandoffUndo()) top.data = { ...top.data, picked: true };
  }

  private publishOpenStep(state: FlowState): void {
    if (this.awaitingInput) Object.assign(state, timedStepFields(this.stack[this.stack.length - 1]?.data));

    if (this.actionError) {
      state.actionError = this.actionError;
      if (this.actionPartiallyApplied) state.actionPartiallyApplied = true;
    }

    // An action's data and message are not published here: they would fan out to every seat.
    if (this.awaitingInput && !this.complete) {
      const held = this.heldFollowUps(this.stack[this.stack.length - 1]);
      const seats = Object.keys(held).map(Number).sort((a, b) => a - b);
      if (seats.length > 0) {
        state.followUps = seats.map((seat): PublishedFollowUp => ({ ...held[String(seat)], seat }));
      }
    }
  }

  private restore(position: FlowPosition, idRemap?: Map<number, number>): void {
    this.variables = relinkFlowValue({ ...position.variables }, this.game, idRemap, 'variable') as Record<string, unknown>;
    this.stack = [];

    let currentNode = this.definition.root;
    for (let i = 0; i < position.path.length; i++) {
      const index = position.path[i];
      const restoredFrameData = relinkFlowValue(
        { ...(position.frameData?.[`__frame_${i}`] ?? {}) },
        this.game,
        idRemap,
        'step data',
      ) as Record<string, unknown>;

      this.stack.push({
        node: currentNode,
        index,
        completed: false,
        data: restoredFrameData,
      });

      const child = resolveFlowChild(currentNode, index, restoredFrameData);
      if (child) {
        currentNode = child;
      }
    }

    if (position.playerIndex !== undefined) {
      this.currentPlayer = this.game.getPlayer(position.playerIndex);
    }

    this.turnRun = position.turnRun ? { ...position.turnRun } : undefined;
    this.externalEntries = position.externalEntries ?? 0;

    this.restoreActionStepTracking();
  }

  private tryRestore(position: FlowPosition, idRemap?: Map<number, number>): { success: true } | { success: false; error: string; validPath: number[] } {
    const validationResult = this.validatePath(position.path, position.frameData);

    if (!validationResult.valid) {
      return {
        success: false,
        error: validationResult.error,
        validPath: validationResult.validPath,
      };
    }

    this.restore(position, idRemap);
    return { success: true };
  }

  /**
   * Restore the full flow state, including the awaiting state, so the flow is
   * exactly where it was.
   */
  restoreFullState(state: FlowState, idRemap?: Map<number, number>): { success: true } | { success: false; error: string; validPath: number[] } {
    const result = this.tryRestore(state.position, idRemap);
    if (!result.success) {
      return result;
    }

    this.awaitingInput = state.awaitingInput;
    this.complete = state.complete;

    if (state.currentPlayer !== undefined) {
      this.currentPlayer = this.game.getPlayer(state.currentPlayer);
    }

    this.availableActions = state.availableActions ? [...state.availableActions] : [];

    this.awaitingPlayers = state.awaitingPlayers
      ? state.awaitingPlayers.map(p => ({ ...p, availableActions: [...p.availableActions] }))
      : [];

    if (state.currentPhase !== undefined) {
      this.currentPhase = state.currentPhase;
    }

    this.actionError = state.actionError;
    this.actionPartiallyApplied = state.actionPartiallyApplied === true;
    this.lastActionResult = undefined;

    this.restoreActionStepTracking();

    return { success: true };
  }

  private validatePath(
    path: number[],
    frameData?: Record<string, Record<string, unknown>>
  ): { valid: true } | { valid: false; error: string; validPath: number[] } {
    if (path.length === 0) {
      return { valid: true };
    }

    let currentNode = this.definition.root;
    const validPath: number[] = [];

    for (let i = 0; i < path.length; i++) {
      const index = path[i];
      const child = resolveFlowChild(currentNode, index, frameData?.[`__frame_${i}`]);
      if (!child) {
        const childCount = flowChildCount(currentNode);
        const nodeName = flowNodeName(currentNode) ?? currentNode.type;
        // A sequence frame's index may equal its child count: it is one past the step in progress.
        if (childCount > 0 && index > childCount) {
          return {
            valid: false,
            error: `Path index ${index} out of bounds at depth ${i} (node "${nodeName}" has ${childCount} children)`,
            validPath,
          };
        }
        if (i < path.length - 1) {
          const branchKey = frameData?.[`__frame_${i}`]?.branchKey;
          const branch = currentNode.type === 'switch' && typeof branchKey === 'string'
            ? (branchKey === SWITCH_DEFAULT_KEY ? 'the default case' : `case ${JSON.stringify(branchKey)}`)
            : 'a branch';
          return {
            valid: false,
            error: `the save is inside ${branch} of ${currentNode.type} "${nodeName}" that the current rules no longer have. ` +
              'Restore it under the rules it was saved with, or start a new game',
            validPath,
          };
        }
      }
      validPath.push(index);
      if (child) {
        currentNode = child;
      }
    }

    return { valid: true };
  }

  /**
   * Check if the game is complete
   */
  isComplete(): boolean {
    return this.complete;
  }

  /**
   * The `ActionResult` the most recent action's `execute()` returned, verbatim.
   *
   * This is the only way `ActionResult.data`, an action's computed return value
   * to the seat that took it, reaches anything above the flow engine.
   * `FlowState` cannot carry it: that object goes to every seat and the
   * spectator, and `data` is private to the acting seat.
   *
   * Per-action and non-durable: replaced by the next action, cleared by
   * `start()`, and not reconstructed by `restoreFullState`. Read it
   * immediately after the `continueFlow`/`resume` call that produced it.
   */
  getLastActionResult(): ActionResult | undefined {
    flowStateRead(this.game._ctx);
    return this.lastActionResult;
  }

  private createContext(): FlowContext<G> {
    const context = createContext(this.game, this.currentPlayer, this.variables);
    context.lastActionResult = this.lastActionResult;
    return context;
  }

  private getPosition(): FlowPosition {
    const path: number[] = [];
    const frameData: Record<string, Record<string, unknown>> = {};

    for (let i = 0; i < this.stack.length; i++) {
      const frame = this.stack[i];
      path.push(frame.index);
      if (frame.data) {
        // One general path for all frame data; a special case per field name misses the next site that stores an element.
        const serializedData = encodeFlowValue({ ...frame.data }) as Record<string, unknown>;
        frameData[`__frame_${i}`] = serializedData;
      }
    }

    return {
      path,
      frameData: Object.keys(frameData).length > 0 ? frameData : undefined,
      playerIndex: this.currentPlayer?.seat,
      variables: encodeFlowValue({ ...this.variables }) as Record<string, unknown>,
      ...(this.externalEntries > 0 && { externalEntries: this.externalEntries }),
      turnRun: this.turnRun ? { ...this.turnRun } : undefined,
    };
  }

  private run(): FlowState {
    let iterations = 0;

    if (!this.complete && this.game.isFinished()) this.endFlow();

    while (!this.complete && !this.awaitingInput && !this.pendingExternalFrame()) {
      if (this.stack.length === 0) {
        this.endFlow();
        break;
      }

      iterations++;
      if (iterations > DEFAULT_MAX_ITERATIONS) {
        const frame = this.stack[this.stack.length - 1];
        const nodeName = (frame && flowNodeName(frame.node)) ?? frame?.node?.type ?? 'unknown';
        const nodeType = frame?.node?.type ?? 'unknown';
        const stackTrace = this.stack.map((f, i) =>
          `  ${i}: ${f.node.type}${flowNodeName(f.node) ? ` "${flowNodeName(f.node)}"` : ''} (index: ${f.index})`
        ).join('\n');

        throw new Error(
          `Flow exceeded ${DEFAULT_MAX_ITERATIONS} iterations - possible infinite loop.\n\n` +
          `Current node: ${nodeType}${nodeName !== nodeType ? ` "${nodeName}"` : ''}\n` +
          `Flow stack:\n${stackTrace}\n\n` +
          `Common causes:\n` +
          `- A while() condition that never becomes false\n` +
          `- Missing state update that should break the loop\n` +
          `- Condition references stale game state\n` +
          `- isFinished() never returns true\n\n` +
          `Fix: Check the while/repeatUntil conditions in the nodes above.`
        );
      }

      const frame = this.stack[this.stack.length - 1];

      if (frame.completed) {
        this.stack.pop();
        continue;
      }

      const result = this.executeNode(frame);

      if (result.awaitingInput) {
        this.awaitingInput = true;
      } else if (frame.completed) {
        this.stack.pop();
      }

      if (this.game.isFinished()) this.endFlow();
    }

    return this.getState();
  }

  /**
   * End the flow if the game is finished, as `run()` would, and say whether it ended. A restore
   * puts the flow back without running it, so a position edited to a finished game, such as an
   * arranged one, still awaits a seat.
   */
  endIfOver(): boolean {
    if (this.complete || !this.game.isFinished()) return false;
    this.endFlow();
    return true;
  }

  /** End the flow now, whatever the game reads as finished. */
  end(): FlowState {
    this.endFlow();
    return this.getState();
  }

  private endFlow(): void {
    this.complete = true;
    this.awaitingInput = false;
    this.availableActions = [];
    this.awaitingPlayers = [];
  }

  private executeNode(frame: ExecutionFrame<G>): StepResult {
    const context = this.createContext();

    switch (frame.node.type) {
      case 'sequence':
        return this.executeSequence(frame, frame.node.config);
      case 'loop':
        return this.executeLoop(frame, frame.node.config, context);
      case 'repeat':
        return this.executeRepeat(frame, frame.node.config);
      case 'each-player':
        return this.executeEachPlayer(frame, frame.node.config, context);
      case 'for-each':
        return this.executeForEach(frame, frame.node.config, context);
      case 'action-step':
        return this.executeActionStep(frame, frame.node.config, context);
      case 'simultaneous-action-step':
        return this.executeSimultaneousActionStep(frame, frame.node.config, context);
      case 'switch':
        return this.executeSwitch(frame, frame.node.config, context);
      case 'if':
        return this.executeIf(frame, frame.node.config, context);
      case 'execute':
        return this.executeExecute(frame, frame.node.config, context);
      case 'external-result':
        return this.enterExternalResult(frame, frame.node.config, context);
      case 'phase':
        return this.executePhase(frame, frame.node.config, context);
      default:
        frame.completed = true;
        return { awaitingInput: false };
    }
  }

  private executeSequence(
    frame: ExecutionFrame<G>,
    config: SequenceConfig<G>
  ): StepResult {
    if (frame.index >= config.steps.length) {
      frame.completed = true;
      return { awaitingInput: false };
    }

    const nextStep = config.steps[frame.index];
    this.stack.push({ node: nextStep, index: 0, completed: false });
    frame.index++;

    return { awaitingInput: false };
  }

  private executeLoop(
    frame: ExecutionFrame<G>,
    config: LoopConfig<G>,
    context: FlowContext<G>
  ): StepResult {
    const iteration = (frame.data?.iteration as number) ?? 0;
    const maxIterations = config.maxIterations ?? (config.unbounded ? Infinity : DEFAULT_MAX_ITERATIONS);
    const loopName = config.name ?? 'unnamed';

    if (config.while && !config.while(context)) {
      frame.completed = true;
      return { awaitingInput: false };
    }

    // The cap is a tripwire for runaway loops, not a terminator, so it throws instead of completing.
    if (iteration >= maxIterations) {
      throw new Error(
        `Loop ${config.name ? `"${loopName}" ` : ''}hit its maxIterations safety cap ` +
        `(${maxIterations} iterations) without its 'while' condition becoming false.\n\n` +
        `maxIterations is a safety assertion to catch runaway loops, NOT a way to end a loop. ` +
        `A loop should always terminate because its 'while' condition returns false.\n\n` +
        `Common causes:\n` +
        `- The 'while' condition never becomes false (it should eventually return false)\n` +
        `- Using maxIterations as the intended terminator instead of a real condition\n` +
        `- A missing state update that should break the loop\n` +
        `- The condition references stale game state\n\n` +
        `Fix: Ensure the loop's 'while' condition becomes false before ${maxIterations} ` +
        `iterations${config.name ? `, or raise maxIterations on loop "${loopName}" if the cap is genuinely too low` : ''}. ` +
        `If this game is genuinely unbounded, use loop({ unbounded: true, ... }) instead of an ` +
        `arbitrary maxIterations cap — the global whole-flow safety tripwire still applies.`
      );
    }

    this.stack.push({ node: config.do, index: 0, completed: false });
    frame.data = { ...frame.data, iteration: iteration + 1 };
    frame.index++;

    return { awaitingInput: false };
  }

  private executeRepeat(
    frame: ExecutionFrame<G>,
    config: RepeatNodeConfig<G>
  ): StepResult {
    const iteration = (frame.data?.iteration as number) ?? 0;
    if (iteration >= config.times) {
      frame.completed = true;
      return { awaitingInput: false };
    }

    this.stack.push({ node: config.do, index: 0, completed: false });
    frame.data = { ...frame.data, iteration: iteration + 1 };
    frame.index++;

    return { awaitingInput: false };
  }

  private executeEachPlayer(
    frame: ExecutionFrame<G>,
    config: EachPlayerConfig<G>,
    context: FlowContext<G>
  ): StepResult {
    if (frame.data?.eligibleSeats === undefined) {
      const players: PlayerOf<G>[] = [...this.game.players];

      if (config.direction === 'backward') {
        players.reverse();
      }

      // Rotate before filtering, so a filtered-out starting seat starts the round at the next eligible seat.
      let startIndex = 0;
      if (config.startingPlayer) {
        const startPlayer = config.startingPlayer(context);
        const foundIndex = players.findIndex((p) => p.seat === startPlayer.seat);
        startIndex = foundIndex >= 0 ? foundIndex : 0;
      }

      let rotated = [...players.slice(startIndex), ...players.slice(0, startIndex)];

      if (config.filter) {
        rotated = rotated.filter((p) => config.filter!(p, context));
      }

      frame.data = {
        ...frame.data,
        eligibleSeats: rotated.map(p => p.seat),
        nextIndex: 0,
      };
    }

    const eligibleSeats = (frame.data.eligibleSeats as number[]) ?? [];
    let nextIndex = (frame.data.nextIndex as number) ?? 0;

    while (nextIndex < eligibleSeats.length) {
      const seat = eligibleSeats[nextIndex];
      nextIndex++;

      const player = this.game.getPlayer(seat);
      if (!player) {
        continue;
      }

      if (config.filter && !config.filter(player, this.createContext())) {
        continue;
      }

      this.currentPlayer = player;

      this.stack.push({ node: config.do, index: 0, completed: false });
      frame.data = { ...frame.data, nextIndex };
      frame.index++;

      return { awaitingInput: false };
    }

    frame.completed = true;
    return { awaitingInput: false };
  }

  private executeForEach(
    frame: ExecutionFrame<G>,
    config: ForEachConfig<GameElement | string | number | boolean | null, G>,
    context: FlowContext<G>
  ): StepResult {
    // Snapshot once so a body that moves or removes items still visits every original item.
    if (frame.data?.forEachItems === undefined) {
      const items = typeof config.collection === 'function'
        ? config.collection(context)
        : config.collection;

      for (const item of items) {
        const type = typeof item;
        if (!(item instanceof GameElement) && type !== 'string' && type !== 'number' && type !== 'boolean' && item !== null) {
          throw new Error(
            `forEach() collection item is not a GameElement or JSON primitive (got ${type}). ` +
            `Only GameElement instances and string/number/boolean values are supported, ` +
            `so the loop's per-item snapshot can round-trip through checkpoint/restore.`
          );
        }
      }

      frame.data = {
        ...frame.data,
        forEachItems: [...items],
        itemIndex: 0,
      };
    }

    const items = frame.data.forEachItems as unknown[];
    const itemIndex = (frame.data.itemIndex as number) ?? 0;

    if (itemIndex >= items.length) {
      frame.completed = true;
      return { awaitingInput: false };
    }

    setOwnValue(this.variables, config.as, items[itemIndex]);

    this.stack.push({ node: config.do, index: 0, completed: false });
    frame.data = { ...frame.data, itemIndex: itemIndex + 1 };
    frame.index++;

    return { awaitingInput: false };
  }

  // The flow's shape cannot tell one turn from several, so the author declares it with turnScope.
  private entryRun(config: ActionStepConfig<G>, player: Player, frame: ExecutionFrame<G>): { moves: number; actions: number } {
    const none = { moves: 0, actions: 0 };
    const run = this.turnRun;
    if (!run || run.player !== player.seat || run.actions === 0) return none;

    if (config.turnScope === 'continue') return { moves: run.count, actions: run.actions };

    if (config.turnScope === 'restart') {
      this.turnRun = undefined;
      return none;
    }

    // Warns rather than throws: the shape shows only at runtime, and in games without undo it is harmless.
    const stepName = config.name ?? 'action-step';
    const where = config.name
      ? `'${stepName}'`
      : `'${stepName}' at flow path ${this.stack.map((f) => f.index).join('.')}`;
    devWarn(
      // Keyed on identity, not path: a loop's path index moves every iteration and would re-warn per move.
      `turn-scope:${stepName}:${this.stack.length}`,
      `Flow step ${where} is about to prompt seat ${player.seat} again, in a new ` +
      `action-step frame, right after that same seat committed an action. Undo reach is ` +
      `measured per action-step frame, so undo is OFF at this point until the step says ` +
      `whether the seat is still taking the same turn:\n` +
      `  turnScope: 'continue'  -- one continuing turn (a multi-jump, an extra turn, the ` +
      `next step of a multi-step turn). Undo reaches back over the whole run.\n` +
      `  turnScope: 'restart'   -- a new turn starts here. Undo does not reach behind it.\n` +
      `Add one of those to actionStep({ name: '${stepName}', ... }).`
    );
    frame.data = { ...frame.data, turnScopeUndeclared: stepName };
    this.turnRun = undefined;
    return none;
  }

  // Once per frame: a seat's move must not move the opening it is acting inside.
  private openStepWindow(
    frame: ExecutionFrame<G>,
    config: ActionStepConfig<G> | SimultaneousActionStepConfig<G>,
    context: FlowContext<G>,
    stepType: 'action-step' | 'simultaneous-action-step',
  ): void {
    if (!config.timed || frame.data?.timed === true) return;
    const watchSeconds = config.timed === true ? 0 : resolveWatchSeconds(config.timed, context, config.name ?? stepType);
    const openedAt = this.game._hostNow;
    frame.data = {
      ...frame.data,
      timed: true,
      ...(watchSeconds > 0 && { watchSeconds }),
      ...(openedAt !== undefined && { openedAt }),
    };
  }

  private executeActionStep(
    frame: ExecutionFrame<G>,
    config: ActionStepConfig<G>,
    context: FlowContext<G>
  ): StepResult {
    const [heldSeat] = Object.keys(this.heldFollowUps(frame)).map(Number);
    if (heldSeat !== undefined) return this.awaitHeldSeat(frame, config, context, heldSeat);

    // skipIf is settled on entry only, so a later move cannot skip the rest of the step.
    const entering = frame.data?.moveCount === undefined;
    if (entering && config.skipIf?.(context)) {
      this.completeActionStep(frame);
      return { awaitingInput: false };
    }

    let player: PlayerOf<G> | undefined;
    if (entering) {
      player = this.actionStepPlayer(config, context);
      // Resolved before the spread: entryRun may also mark the frame, and spreading first would drop that mark.
      const start = this.entryRun(config, player, frame);
      frame.data = { ...frame.data, moveCount: start.moves, actionCount: start.actions };
    }
    const moveCount = (frame.data as { moveCount: number }).moveCount;

    if (config.player && !frame.data?.playerSaved) {
      frame.data = { ...frame.data, playerSaved: true, previousPlayer: this.currentPlayer };
    }

    if (config.maxMoves && moveCount >= config.maxMoves) {
      this.completeActionStep(frame);
      return { awaitingInput: false };
    }

    player ??= this.actionStepPlayer(config, context);

    this.currentPlayer = player;
    this.openStepWindow(frame, config, context, 'action-step');
    const available = this.offeredSequentialActions(config, context, player);

    if (available.length === 0) {
      this.completeActionStep(frame);
      return { awaitingInput: false };
    }

    this.currentActionConfig = config;
    this.moveCount = moveCount;

    this.availableActions = available;

    return { awaitingInput: true };
  }

  private actionStepPlayer(config: ActionStepConfig<G>, context: FlowContext<G>): PlayerOf<G> {
    const player = config.player ? config.player(context) : context.player;
    if (!player) {
      throw new Error('ActionStep requires a player');
    }
    return player;
  }

  private awaitHeldSeat(
    frame: ExecutionFrame<G>,
    config: ActionStepConfig<G>,
    context: FlowContext<G>,
    seat: number,
  ): StepResult {
    const player = this.game.getPlayer(seat) as PlayerOf<G> | undefined;
    if (!player) {
      throw new Error(`Action step holds a follow-up for seat ${seat}, but this game has no seat ${seat}.`);
    }
    this.currentPlayer = player;
    this.openStepWindow(frame, config, context, 'action-step');
    const available = this.offeredSequentialActions(config, context, player);

    this.warnIfFollowUpStalls(config.name ?? 'action-step', seat, this.heldFollowUp(frame, seat)!);
    this.currentActionConfig = config;
    this.moveCount = frame.data?.moveCount as number;
    this.availableActions = available;
    return { awaitingInput: true };
  }

  private executeSimultaneousActionStep(
    frame: ExecutionFrame<G>,
    config: SimultaneousActionStepConfig<G>,
    context: FlowContext<G>
  ): StepResult {
    const players: PlayerOf<G>[] = config.players
      ? config.players(context)
      : [...this.game.players];

    this.awaitingPlayers = [];

    // A step-scoped counter, so per-seat undo cannot reach into the seat's actions from a prior step.
    frame.data = { ...frame.data, moveCount: 0, simultaneousActionCounts: {} };
    this.moveCount = 0;
    this.turnRun = undefined;
    this.openStepWindow(frame, config, context, 'simultaneous-action-step');

    for (const player of players) {
      if (this.seatEligibility(config, context, player, frame) !== 'awaited') continue;

      const available = this.offeredSimultaneousActions(config, context, player);

      if (available.length > 0) {
        this.awaitingPlayers.push({
          playerIndex: player.seat,
          availableActions: available,
          completed: false,
        });
      }
    }

    if (config.allDone?.(context)) {
      this.awaitingPlayers = [];
      frame.completed = true;
      return { awaitingInput: false };
    }

    // A custom allDone that said no is authoritative: a seat may only lack a legal move for now.
    if (this.awaitingPlayers.length === 0) {
      if (config.allDone) {
        this.warnIfDeadlockedSimultaneousStep(config);
        return { awaitingInput: true };
      }
      frame.completed = true;
      return { awaitingInput: false };
    }

    return { awaitingInput: true };
  }

  private executeSwitch(
    frame: ExecutionFrame<G>,
    config: SwitchConfig<G>,
    context: FlowContext<G>
  ): StepResult {
    if (frame.data?.branchPushed) {
      frame.completed = true;
      return { awaitingInput: false };
    }

    const value = config.on(context);
    const stringValue = String(value);

    const hasCase = Object.prototype.hasOwnProperty.call(config.cases, stringValue);
    const branch = hasCase ? config.cases[stringValue] : config.default;
    if (!branch) {
      const availableCases = Object.keys(config.cases).join(', ');
      const namePrefix = config.name ? `switchOn "${config.name}"` : 'switchOn';
      throw new Error(
        `${namePrefix} got ${JSON.stringify(stringValue)} — no matching case (${availableCases}) and no default. ` +
        `Add a case for this value or a default branch: the on() callback must be handled for every value it can yield.`
      );
    }

    this.stack.push({ node: branch, index: 0, completed: false });
    frame.data = {
      ...frame.data,
      branchPushed: true,
      branchKey: hasCase ? stringValue : SWITCH_DEFAULT_KEY,
    };

    return { awaitingInput: false };
  }

  private executeIf(
    frame: ExecutionFrame<G>,
    config: IfConfig<G>,
    context: FlowContext<G>
  ): StepResult {
    if (frame.data?.branchPushed) {
      frame.completed = true;
      return { awaitingInput: false };
    }

    const condition = config.condition(context);

    if (condition) {
      this.stack.push({ node: config.then, index: 0, completed: false });
      frame.data = { ...frame.data, branchPushed: true, branchIndex: 0 };
    } else if (config.else) {
      this.stack.push({ node: config.else, index: 0, completed: false });
      frame.data = { ...frame.data, branchPushed: true, branchIndex: 1 };
    } else {
      frame.completed = true;
    }

    return { awaitingInput: false };
  }

  private executeExecute(
    frame: ExecutionFrame<G>,
    config: ExecuteConfig<G>,
    context: FlowContext<G>
  ): StepResult {
    changing(this.game._ctx, () => config.fn(context));
    this.variables = { ...context.variables };
    frame.completed = true;
    // frame.completed does not survive a restore, so the runner reads this counter to fence undo.
    if (config.irreversible) this.irreversibleCommitCount++;
    return { awaitingInput: false };
  }

  // Entry fences undo like an irreversible execute: the input has reached every seat.
  private enterExternalResult(
    frame: ExecutionFrame<G>,
    config: ExternalResultConfig<G>,
    context: FlowContext<G>
  ): StepResult {
    const { work } = config;
    const input = canonicalJson(config.input(context), `The input of step '${work.name}'`);
    this.externalEntries++;
    const id = digestOf(canonicalJson({
      step: work.name,
      version: work.version,
      path: this.stack.map((f) => f.index),
      entry: this.externalEntries,
      input: JSON.parse(input),
    }, 'The pending work'));
    const external: ExternalFrameData = { id, version: work.version, input };
    frame.data = { external };
    this.turnRun = undefined;
    this.irreversibleCommitCount++;
    return { awaitingInput: false };
  }

  private executePhase(
    frame: ExecutionFrame<G>,
    config: PhaseConfig<G>,
    context: FlowContext<G>
  ): StepResult {
    if (!frame.data?.entered) {
      const previousPhase = this.currentPhase;
      this.currentPhase = config.name;

      if (this.definition.onEnterPhase) {
        changing(this.game._ctx, () => this.definition.onEnterPhase!(config.name, context));
      }

      this.stack.push({ node: config.do, index: 0, completed: false });
      frame.data = { entered: true, previousPhase };

      return { awaitingInput: false };
    }

    if (this.definition.onExitPhase) {
      changing(this.game._ctx, () => this.definition.onExitPhase!(config.name, context));
    }

    this.currentPhase = frame.data.previousPhase as string | undefined;
    frame.completed = true;

    return { awaitingInput: false };
  }
}
