import { Player, canSeatAct, availableActionsForSeat, followUpForSeat, toPublicFlowState, isSeatUndo, type FlowState, type Game, type ActionDefinition, type PendingActionState, type FollowUpAction, type FollowUpOffer } from '../engine/index.js';
import { baseActionMetadata, buildActionMetadata, buildPickMetadata } from '../engine/element/action-metadata.js';
import { formatElementCandidates, type AnnotatedCandidate } from '../engine/element/pick-candidates.js';
import { getActiveTutorialStepView } from '../engine/tutorial/gate.js';
import { devWarn } from '../utils/dev.js';
import { describeCheckpointAbsence } from '../runtime/runner.js';
import { notUndoableMessage } from '../runtime/seat-undo.js';
import { ErrorCode } from '../types/protocol.js';
import type { GameRunner } from '../runtime/index.js';
import type { HistoryEntry, SerializedSeatUndo } from '../engine/action/types.js';
import type { PlayerGameState, ActionMetadata, SerializedFlowDebugInfo, SeatPendingAction } from './types.js';
import type { ElementJSON } from '../engine/index.js';
import { ownValue, setOwnValue } from '../utils/own-key.js';

export { buildActionMetadata } from '../engine/element/action-metadata.js';

export function findElementJSONById(json: ElementJSON, id: number): ElementJSON | undefined {
  if (json.id === id) return json;
  if (!json.children) return undefined;
  for (const child of json.children) {
    const found = findElementJSONById(child, id);
    if (found) return found;
  }
  return undefined;
}

// describe() is a method and does not survive serialization, so it is captured as a plain string here.
export function serializeFlowDebugInfo(game: Game): SerializedFlowDebugInfo {
  const info = game.getFlowDebugInfo();
  return {
    phase: info.phase,
    step: info.step,
    path: info.path,
    awaiting: info.awaiting,
    description: info.describe(),
  };
}

export interface SeatActionRefusal {
  success: false;
  error: string;
  errorCode: ErrorCode;
}

export function actionForSeat(
  game: Game,
  seat: number,
  actionName: string,
): { action: ActionDefinition } | { refusal: SeatActionRefusal } {
  const playerCount = game.players.length;
  if (seat < 1 || seat > playerCount) {
    return {
      refusal: {
        success: false,
        error: `Invalid player: ${seat}. Player seats are 1-indexed (1 to ${playerCount}).`,
        errorCode: ErrorCode.INVALID_PLAYER,
      },
    };
  }
  const action = game.getAction(actionName);
  if (!action) {
    return { refusal: { success: false, error: `Action not found: ${actionName}`, errorCode: ErrorCode.ACTION_NOT_FOUND } };
  }
  return { action };
}

// Copied so a caller never watches the live pending state change under later picks (CR-01); seats see pendingActionForSeat instead (#1204).
export function serializePendingActionState(s: PendingActionState): PendingActionState {
  return { ...s, collectedArgs: { ...s.collectedArgs } };
}

export function deserializePendingState(s: PendingActionState | Record<string, unknown>): PendingActionState {
  return serializePendingActionState(s as unknown as PendingActionState);
}

// Pick names only, never values, which can be a blind pick's real element (#1204); built field by field so unknown saved fields never show (#1878).
export function pendingActionForSeat(pending: Record<string, unknown>): SeatPendingAction {
  const s = serializePendingActionState(pending as unknown as PendingActionState);
  return {
    actionName: s.actionName,
    playerPosition: s.playerPosition,
    currentSelectionIndex: s.currentSelectionIndex,
    conditionHeld: s.conditionHeld,
    picksOnOffer: s.picksOnOffer,
    stalePicks: s.stalePicks,
    heldPicks: Object.keys(s.collectedArgs),
  };
}

export function buildSingleActionMetadata(
  game: Game,
  player: Player,
  actionName: string,
  knownArgs?: Record<string, unknown>
): ActionMetadata | undefined {
  const actionDef = game.getAction(actionName);

  if (!actionDef) {
    console.warn(`[buildSingleActionMetadata] Action "${actionName}" is not registered`);
    return undefined;
  }

  const pickMetas = actionDef.selections.map((selection) => buildPickMetadata(game, player, actionName, selection, knownArgs));
  return baseActionMetadata(actionName, actionDef, pickMetas, { game, player, args: knownArgs ?? {} });
}

function elementArgLabels(game: Game, player: Player, followUp: FollowUpAction): Record<string, string> {
  const action = game.getAction(followUp.action);
  if (!action || !followUp.args) return {};
  const executor = game.getActionExecutor();
  const labels: Record<string, string> = {};
  executor.resolveArgs(action, followUp.args, player, undefined, (selection, pick, before) => {
    if (selection.type !== 'element' && selection.type !== 'elements') return;
    const candidates = executor.getChoices(selection, player, before) as AnnotatedCandidate[];
    const shown = formatElementCandidates(candidates, selection, { game, player, args: before }, []);
    const at = [pick].flat().map((element) => candidates.findIndex((candidate) => candidate.value === element));
    if (at.length === 0 || at.includes(-1)) return;
    setOwnValue(labels, selection.name, at.map((index) => shown[index]!.display).join(', '));
  });
  return labels;
}

export function offerFollowUp(game: Game, flowState: FlowState | undefined, seat: number): FollowUpOffer | undefined {
  const owned = followUpForSeat(flowState, seat);
  if (!owned) return undefined;
  const followUp: FollowUpAction = { action: owned.action };
  if (owned.args !== undefined) followUp.args = owned.args;
  const player = game.getPlayer(seat);
  const display = { ...owned.display };
  for (const [name, label] of Object.entries(player ? elementArgLabels(game, player, followUp) : {})) {
    if (ownValue(display, name) == null) setOwnValue(display, name, label);
  }
  if (Object.keys(display).length > 0) followUp.display = display;
  const metadata = player ? buildSingleActionMetadata(game, player, followUp.action, followUp.args) : undefined;
  return { ...followUp, metadata };
}

// Entry i is action actionHistoryBase + i, because undo-only history drops entries no undo reads (#997).
export interface KeptHistory {
  readonly actionHistory: ReadonlyArray<{ player: number; undoable?: boolean }>;
  readonly actionHistoryBase: number;
}

interface UndoFlowState {
  currentPlayer?: number;
  moveCount?: number;
  awaitingPlayers?: Array<{ playerIndex: number; completed: boolean; availableActions?: string[] }>;
  // moveCount is 0 here for a structural reason, not because the seat has not acted.
  turnScopeUndeclared?: string;
  seatUndo?: true;
  undoEachAction?: true;
  handoffUndo?: true;
}

// A seat re-prompted right after acting also reads 0, so an undeclared turnScope is named instead of 'No actions to undo'.
function undoUnavailableMessage(flowState: UndoFlowState | undefined): string {
  const step = flowState?.turnScopeUndeclared;
  if (!step) return 'No actions to undo';
  return (
    `Undo is unavailable here because flow step '${step}' does not say whether re-entering ` +
    `it continues the same turn. Add turnScope: 'continue' to that actionStep if the seat is ` +
    `still taking one turn (undo then reaches back over the whole run), or turnScope: 'restart' ` +
    `if each entry starts a new turn (undo is then correctly unavailable at its start).`
  );
}

// Not canSeatAct: that turns false the instant a seat commits, which is exactly the seat whose undo must be allowed.
function isSimultaneousParticipant(flowState: UndoFlowState | undefined, seat: number): boolean {
  return !!flowState?.awaitingPlayers?.some((p) => p.playerIndex === seat);
}

// Bounded to the current step's window so a seat's undo never reaches back into an earlier step where it also acted.
export function simultaneousUndoBoundary(
  history: KeptHistory,
  moveCount: number | undefined,
  seat: number,
): { turnStartActionIndex: number; actionsThisTurn: number } | undefined {
  const { actionHistory, actionHistoryBase: base } = history;
  if (moveCount === undefined || actionHistory.length === 0) return undefined;

  // A run reaching past the kept history crosses the entry that fences undo, so it is refused either way.
  const windowStart = Math.max(0, actionHistory.length - moveCount);

  // Anchored on the seat's trailing run, so only the last actor undoes and no co-decider's action is discarded (F-05).
  const last = actionHistory.length - 1;
  if (actionHistory[last].player !== seat) return undefined;

  let runStart = last;
  while (runStart - 1 >= windowStart && actionHistory[runStart - 1].player === seat) {
    runStart -= 1;
  }

  return { turnStartActionIndex: base + runStart, actionsThisTurn: actionHistory.length - runStart };
}

// eligible is seat identity only, kept apart from actionsThisTurn so 'not your turn' and 'no actions to undo' stay distinct.
function computeUndoEligibility(
  runner: GameRunner,
  flowState: UndoFlowState | undefined,
  seat: number,
): { eligible: boolean; turnStartActionIndex: number; actionsThisTurn: number } {
  const history: KeptHistory = runner;
  const count = history.actionHistoryBase + history.actionHistory.length;
  const isSimultaneousStep = (flowState?.awaitingPlayers?.length ?? 0) > 0;

  if (isSimultaneousStep) {
    if (!isSimultaneousParticipant(flowState, seat)) {
      return { eligible: false, turnStartActionIndex: count, actionsThisTurn: 0 };
    }

    if (flowState?.seatUndo) {
      return { eligible: true, turnStartActionIndex: count, actionsThisTurn: runner.seatUndoStack(seat)?.entries.length ?? 0 };
    }

    const boundary = simultaneousUndoBoundary(history, flowState?.moveCount, seat);
    if (!boundary) {
      return { eligible: true, turnStartActionIndex: count, actionsThisTurn: 0 };
    }

    return { eligible: true, ...boundary };
  }

  const actionsThisTurn = flowState?.currentPlayer === undefined || count === 0 ? 0 : flowState.moveCount ?? 0;
  const turnStartActionIndex = Math.max(0, count - actionsThisTurn);
  const eligible = flowState?.currentPlayer === seat;
  if (!eligible && flowState?.handoffUndo && history.actionHistory.at(-1)?.player === seat) {
    return { eligible: true, turnStartActionIndex: count - 1, actionsThisTurn: 1 };
  }
  if (flowState?.undoEachAction && actionsThisTurn > 0) return { eligible, turnStartActionIndex: count - 1, actionsThisTurn };
  return { eligible, turnStartActionIndex, actionsThisTurn };
}

const FINISHED_UNDO_REFUSAL = 'Cannot undo: the game is finished.';

function notUndoableBelow(runner: GameRunner, floor: number): Exclude<HistoryEntry, SerializedSeatUndo> | undefined {
  const below = runner.actionHistory[floor - 1 - runner.actionHistoryBase];
  return below?.undoable === false && !isSeatUndo(below) ? below : undefined;
}

// Every argument is required: an optional fence is one a new call site forgets, and the undo silently succeeds.
export function undoRefusal(args: {
  runner: GameRunner;
  turnStartActionIndex: number;
  fenceRandomRewind: boolean;
}): string | undefined {
  const { runner, turnStartActionIndex, fenceRandomRewind } = args;
  const game = runner.game;

  if (game.isFinished()) return FINISHED_UNDO_REFUSAL;

  const floor = runner.undoFloor(turnStartActionIndex);
  if (floor > turnStartActionIndex) {
    // That entry is always kept (#997), so a game that drops old history gives the same refusal.
    const blocking = notUndoableBelow(runner, floor);
    if (blocking) return notUndoableMessage(blocking);
    return (
      `Cannot undo: a step marked execute({ irreversible: true }) has ` +
      `committed since the point being restored. If that step only ` +
      `changes game state (scoring, moving pieces, flow bookkeeping), drop the ` +
      `flag — state is restored by undo, and marking it needlessly blocks undo ` +
      `for the rest of the game.`
    );
  }

  if (!fenceRandomRewind) return undefined;

  const targetRandomState = runner.randomStateAt(turnStartActionIndex);
  if (targetRandomState === undefined) {
    // A missing checkpoint may be pruned or never captured, which need different fixes, so describeCheckpointAbsence names which.
    return (
      `Cannot undo: this game fences undo across random draws, so it needs ` +
      `the retained checkpoint at the point being restored to tell whether a ` +
      `draw was consumed — but ` +
      `${describeCheckpointAbsence(runner.checkpointWindow(), turnStartActionIndex, 'seat', runner.checkpointPolicy.history)}`
    );
  }
  if (targetRandomState !== game.getRandomState()) {
    return (
      `Cannot undo: a random draw was consumed since the point being ` +
      `restored, and this game fences undo across draws so a draw ` +
      `cannot be re-rolled by undoing and acting in a different order. ` +
      `Nothing is wrong with the move you made — the result is simply final.`
    );
  }
  return undefined;
}

type UndoDecision =
  | { allowed: true; scope: 'game'; turnStartActionIndex: number; actionsThisTurn: number }
  | { allowed: true; scope: 'seat'; actionsThisTurn: number }
  | { allowed: false; error: string; errorCode: ErrorCode };

// The undo op and canUndo both decide here, so the control offered and the undo taken cannot disagree (#373).
export function decideUndo(runner: GameRunner, seat: number): UndoDecision {
  if (runner.game.isFinished()) {
    return { allowed: false, error: FINISHED_UNDO_REFUSAL, errorCode: ErrorCode.UNDO_NOT_ALLOWED };
  }
  const flowState = runner.getFlowState();
  const { eligible, turnStartActionIndex, actionsThisTurn } = computeUndoEligibility(
    runner,
    flowState,
    seat,
  );
  if (!eligible) {
    return { allowed: false, error: "It's not your turn", errorCode: ErrorCode.NOT_YOUR_TURN };
  }
  if (flowState?.seatUndo) return decideSeatUndo(runner, seat, actionsThisTurn);
  if (actionsThisTurn === 0) {
    return { allowed: false, error: undoUnavailableMessage(flowState), errorCode: ErrorCode.NO_ACTIONS_TO_UNDO };
  }

  const refusal = undoRefusal({
    runner,
    turnStartActionIndex,
    fenceRandomRewind: runner.undoPolicy.fenceRandomRewind,
  });
  if (refusal) return { allowed: false, error: refusal, errorCode: ErrorCode.UNDO_NOT_ALLOWED };

  const absence = describeCheckpointAbsence(runner.checkpointWindow(), turnStartActionIndex, 'seat', runner.checkpointPolicy.history);
  if (absence) {
    return {
      allowed: false,
      error: `Cannot undo to the start of this turn: ${absence}`,
      errorCode: ErrorCode.UNDO_NOT_ALLOWED,
    };
  }

  return { allowed: true, scope: 'game', turnStartActionIndex, actionsThisTurn };
}

function decideSeatUndo(runner: GameRunner, seat: number, actionsThisTurn: number): UndoDecision {
  if (!runner.checkpointPolicy.enabled) {
    const absence = describeCheckpointAbsence(runner.checkpointWindow(), runner.actionCount, 'seat', runner.checkpointPolicy.history);
    return { allowed: false, error: `Cannot undo: ${absence}`, errorCode: ErrorCode.UNDO_NOT_ALLOWED };
  }
  if (actionsThisTurn > 0) return { allowed: true, scope: 'seat', actionsThisTurn };
  const fence = runner.seatUndoStack(seat)?.fence;
  return fence
    ? { allowed: false, error: fence, errorCode: ErrorCode.UNDO_NOT_ALLOWED }
    : { allowed: false, error: 'No actions to undo', errorCode: ErrorCode.NO_ACTIONS_TO_UNDO };
}

/**
 * Build a player's view of the game state
 */
export function buildPlayerState(
  runner: GameRunner,
  playerPosition: number,
  options?: { includeActionMetadata?: boolean }
): PlayerGameState {
  const flowState = runner.getFlowState();

  const playerView = runner.getPlayerView(playerPosition);
  const truthView = playerView.state;

  const isMyTurn = canSeatAct(flowState, playerPosition);

  const availableActions = availableActionsForSeat(flowState, playerPosition);

  const { eligible: canUndoEligible, actionsThisTurn } = computeUndoEligibility(
    runner,
    flowState,
    playerPosition
  );

  const canUndo = decideUndo(runner, playerPosition).allowed;

  // Built from the filtered truthView, never player.toJSON(), which would send every hidden player attribute to every seat (SEC-03).
  const allPlayers = runner.game.players;
  const fullPlayerData = allPlayers.map((player: any) => {
    const node = findElementJSONById(truthView, player.id);
    if (node) {
      const flattened: { name: string; seat: number; [key: string]: unknown } = {
        ...node,
        name: node.name ?? player.name,
        ...(node.attributes || {}),
        seat: player.seat,
      };
      delete flattened.attributes;
      delete flattened.children;
      delete flattened.childCount;

      return flattened;
    }
    return { name: player.name, seat: player.seat };
  });

  // availableActions is narrowed to the metadata keys, or a seat could be offered an action it cannot start.
  let reconciledAvailableActions = availableActions;
  let actionMetadata: Record<string, ActionMetadata> | undefined;
  if (options?.includeActionMetadata && availableActions.length > 0 && playerPosition > 0) {
    const player = runner.game.getPlayer(playerPosition);
    if (player) {
      actionMetadata = buildActionMetadata(runner.game, player, availableActions);
      reconciledAvailableActions = Object.keys(actionMetadata);

      const dropped = availableActions.filter((a) => !Object.hasOwn(actionMetadata!, a));
      if (dropped.length > 0) {
        if (reconciledAvailableActions.length === 0 && isMyTurn) {
          devWarn(
            `stranded-seat-no-startable-action:${playerPosition}:${dropped.sort().join(',')}`,
            `Seat ${playerPosition} is on-turn but EVERY action the flow offered ` +
            `(${dropped.join(', ')}) fails its own condition() — the seat has no startable ` +
            `action and the flow is still awaiting it, stranding the board. An actionStep must ` +
            `only offer actions whose conditions can currently be satisfied (gate the actionStep, ` +
            `or fix the action conditions).`,
          );
        } else {
          devWarn(
            `condition-false-action-offered:${dropped.sort().join(',')}`,
            `The flow offered action(s) [${dropped.join(', ')}] to seat ${playerPosition}, but ` +
            `their condition() returned false, so they were dropped from the broadcast. This ` +
            `silent narrowing hides a game bug: an actionStep should not offer an action whose ` +
            `conditions are currently unsatisfiable. Gate the actionStep or fix the condition.`,
          );
        }
      }
    }
  }

  const state: PlayerGameState = {
    phase: runner.game.phase,
    players: fullPlayerData,
    currentPlayer: flowState?.currentPlayer,
    availableActions: reconciledAvailableActions,
    isMyTurn,
    view: truthView,
    canUndo,
    // Not isMyTurn: a seat that committed its simultaneous action is no longer due but can still undo it.
    actionsThisTurn: canUndoEligible ? actionsThisTurn : 0,
    messages: playerView.messages.length > 0 ? playerView.messages : undefined,
    messageOffset: playerView.messageOffset,
    restoreEpoch: runner.restoreEpochFor(playerPosition),
    gameInstanceId: runner.gameInstanceId,
    viewerSeat: playerPosition,
  };

  if (actionMetadata) {
    state.actionMetadata = actionMetadata;
  }

  if (options?.includeActionMetadata && playerPosition > 0) {
    const followUp = offerFollowUp(runner.game, flowState, playerPosition);
    if (followUp) state.followUp = followUp;
  }

  // Read from truthView, already cut to each event's audience, since the game's buffer holds every seat's private events (#487).
  const animationEvents = (truthView as { animationEvents?: PlayerGameState['animationEvents'] }).animationEvents ?? [];
  if (animationEvents.length > 0) {
    state.animationEvents = animationEvents;
    state.lastAnimationEventId = animationEvents[animationEvents.length - 1].id;
  }

  if (runner.game.tutorialDefinition?.learnerSeat === playerPosition) {
    state.hasTutorial = true;
  }

  if (playerPosition > 0) {
    const tutorial = getActiveTutorialStepView(runner.game, playerPosition);
    if (tutorial !== undefined) {
      state.tutorial = tutorial;
    }
    const disabled = runner.game.getDisabledActions(playerPosition);
    if (Object.keys(disabled).length > 0) {
      state.disabledActions = disabled;
    }
  }

  return state;
}

/**
 * The added/removed/changed element IDs between two state views.
 * `ElementDiff` (the `debugStateDiff` op's answer) adds the action indices
 * they were taken at.
 */
export interface ElementChanges {
  added: number[];
  removed: number[];
  changed: number[];
}

interface ComparableElement {
  parentId: number | null;
  attrs: string;
}

function comparableAttrs(node: Record<string, unknown>): string {
  const attrs = node.attributes as Record<string, unknown> | undefined;
  if (!attrs) return '';
  const filtered: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'player' || key === 'game' || key.startsWith('_')) continue;
    filtered[key] = value;
  }
  return JSON.stringify(filtered);
}

function collectElements(
  node: unknown,
  map: Map<number, ComparableElement>,
  parentId: number | null = null,
): void {
  if (!node || typeof node !== 'object') return;
  const obj = node as Record<string, unknown>;
  if (typeof obj.id === 'number') {
    map.set(obj.id, { parentId, attrs: comparableAttrs(obj) });
    if (Array.isArray(obj.children)) {
      for (const child of obj.children) collectElements(child, map, obj.id);
    }
  } else if (Array.isArray(obj.children)) {
    for (const child of obj.children) collectElements(child, map, parentId);
  }
}

export function computeElementDiff(fromView: unknown, toView: unknown): ElementChanges {
  const fromElements = new Map<number, ComparableElement>();
  const toElements = new Map<number, ComparableElement>();
  collectElements(fromView, fromElements);
  collectElements(toView, toElements);

  const added: number[] = [];
  const removed: number[] = [];
  const changed: number[] = [];

  for (const [id, to] of toElements.entries()) {
    const from = fromElements.get(id);
    if (!from) {
      added.push(id);
    } else if (from.parentId !== to.parentId || from.attrs !== to.attrs) {
      changed.push(id);
    }
  }

  for (const id of fromElements.keys()) {
    if (!toElements.has(id)) removed.push(id);
  }

  return { added, removed, changed };
}

/** What a host says when it refuses a debug request because debugging is off. */
export function debuggingOffMessage(requestName: string): string {
  return `Debugging is not turned on for this session, so '${requestName}' was refused. ` +
    'Debug tools run only in a session whose host turns debugging on, such as `boardsmith dev`.';
}

// Seat 0 is the spectator sentinel: no player holds it, so only mode:'all' contents are visible.
export function buildSpectatorView(runner: GameRunner): unknown {
  return {
    flowState: toPublicFlowState(runner.getFlowState(), 0),
    state: buildPlayerState(runner, 0, { includeActionMetadata: false }),
  };
}
