/**
 * PendingActionManager - Encapsulates pending action state machine
 *
 * Handles the step-by-step processing of actions picked one selection at a time.
 */

import type { PendingActionState, Game, FollowUpOffer } from '../engine/index.js';
import type { GameRunner } from '../runtime/index.js';
import { pickFailureCode } from '../runtime/runner.js';
import { ErrorCode } from './types.js';
import { actionForSeat, deserializePendingState, offerFollowUp, serializePendingActionState } from './utils.js';

/**
 * Result from processing a pick step.
 * A "pick" represents a choice the player must make during action resolution.
 */
export interface PickStepResult {
  success: boolean;
  error?: string;
  /**
   * Structured error code, forwarded from the underlying failure when one
   * exists (e.g. ACTION_NOT_FOUND from an auto-create). Undefined when no
   * upstream errorCode was produced — never fabricated.
   */
  errorCode?: ErrorCode;
  actionComplete?: boolean;
  /**
   * `ActionResult.data` from the completed multi-step action (BUG-017), so a
   * pick-driven action returns its computed value exactly like a single-step
   * one does.
   */
  data?: Record<string, unknown>;
  /** `ActionResult.message` from the completed multi-step action (BUG-012). */
  message?: string;
  /** `execute()` threw part way, so `runPickOp` says what it undid. */
  partiallyApplied?: boolean;
  /** The follow-up the completed action chained to, with its action's metadata. */
  followUp?: FollowUpOffer;
}

/** A pick as the runner's per-seat undo is told it: the action it is for, and every element its action has been handed so far. */
function pickOp(pending: PendingActionState | undefined, value: unknown, actionName: string | undefined, initialArgs: Record<string, unknown> | undefined) {
  return { action: actionName ?? pending?.actionName, named: [value, pending?.collectedArgs, initialArgs] };
}

/**
 * Manages pending actions for players.
 *
 * Handles the state machine for actions picked step by step,
 * tracking progress through multi-step action flows.
 *
 * Every step that changes the game records the op's checkpoint
 * (`runner.captureCheckpoint()`). It builds no seat view: the caller builds
 * every view once, after the step (#813).
 *
 * `PickHandler` builds one per selection step, seeded with the seat's pending
 * state, and the host persists what is left of it.
 */
export class PendingActionManager<G extends Game = Game> {
  readonly #runner: GameRunner<G>;
  readonly #pendingActions: Map<number, PendingActionState> = new Map();

  constructor(runner: GameRunner<G>) {
    this.#runner = runner;
  }

  /**
   * Start a pending action for a player.
   * Used when an action is picked step by step on the server.
   */
  startPendingAction(actionName: string, playerPosition: number): {
    success: boolean;
    error?: string;
    errorCode?: ErrorCode;
    pendingState?: PendingActionState;
  } {
    const found = actionForSeat(this.#runner.game, playerPosition, actionName);
    if ('refusal' in found) return found.refusal;

    const executor = this.#runner.game.getActionExecutor();
    const pendingState = executor.createPendingActionState(actionName, playerPosition);
    // A held follow-up's published args are the engine's, bound before any client pick.
    this.#runner.bindFollowUpArgs(pendingState, playerPosition);
    this.#pendingActions.set(playerPosition, pendingState);

    return { success: true, pendingState };
  }

  /**
   * Process a selection step for a pending action.
   * Auto-creates the pending action if it doesn't exist.
   * @param initialArgs - The picks the client made before this one, made as
   *   their own steps would be when this step starts the pending action (e.g.,
   *   actingHero before equipment)
   */
  async processSelectionStep(
    playerPosition: number,
    selectionName: string,
    value: unknown,
    actionName?: string,
    initialArgs?: Record<string, unknown>
  ): Promise<PickStepResult> {
    const pendingState = this.#pendingActions.get(playerPosition);

    const refused = this.#refuseUnofferedAction(playerPosition, pendingState, actionName);
    if (refused) return refused;
    if (pendingState) this.#runner.markStalePicks(pendingState, playerPosition);

    // A failed step keeps nothing: the game and this pending action are as before it (#1169).
    const before = pendingState && serializePendingActionState(pendingState);
    const { result, undone } = this.#runner.runPickOp(
      playerPosition,
      pickOp(pendingState, value, actionName, initialArgs),
      () => this.#takeStep(playerPosition, pendingState, selectionName, value, actionName, initialArgs),
    );
    if (undone && before) this.#pendingActions.set(playerPosition, deserializePendingState(before));
    if (undone && !before) this.#pendingActions.delete(playerPosition);
    return result;
  }

  #takeStep(
    playerPosition: number,
    pendingState: PendingActionState | undefined,
    selectionName: string,
    value: unknown,
    actionName: string | undefined,
    initialArgs: Record<string, unknown> | undefined,
  ): PickStepResult {
    pendingState = this.#openActionKept(playerPosition, pendingState, selectionName, actionName);
    // Auto-create pending action if it doesn't exist and actionName is provided
    if (!pendingState && actionName) {
      const startResult = this.startPendingAction(actionName, playerPosition);
      if (!startResult.success) {
        return { success: false, error: startResult.error, errorCode: startResult.errorCode };
      }
      pendingState = startResult.pendingState!;
      const refusal = this.#makeInitialPicks(pendingState, playerPosition, selectionName, initialArgs ?? {});
      if (refusal) return refusal;
    }

    if (!pendingState) {
      return {
        success: false,
        error: 'No pending action for this player. Provide actionName to auto-create.',
        errorCode: ErrorCode.PICK_NOT_FOUND,
      };
    }

    const taken = this.#runner.takePick(pendingState, playerPosition, selectionName, value);
    if (!taken.success) {
      return { success: false, error: taken.error, errorCode: taken.errorCode, partiallyApplied: taken.partiallyApplied };
    }

    if (taken.complete) return this.#completePendingAction(pendingState, playerPosition);
    this.#runner.game.notePick();
    this.#runner.captureCheckpoint();

    return { success: true, actionComplete: false };
  }

  /**
   * Get the current pending action for a player.
   */
  getPendingAction(playerPosition: number): PendingActionState | undefined {
    return this.#pendingActions.get(playerPosition);
  }

  /**
   * Seed a pending action's state directly. Used by stateless hosts (e.g. the
   * ShufflewickPub executor) that persist the pending state externally between
   * selection steps and restore it before each step.
   */
  setPendingAction(playerPosition: number, state: PendingActionState): void {
    this.#pendingActions.set(playerPosition, state);
  }

  /** Cancel a pending action for a player. */
  cancelPendingAction(playerPosition: number): void {
    this.#runner.runCancelOp(playerPosition, this.#pendingActions.get(playerPosition)?.actionName, () => {
      this.#pendingActions.delete(playerPosition);
    });
  }

  /**
   * The seat's open action, or none once dropped when the
   * step starts it again: it names that action and a pick before the one the
   * action is at. A client that lost track of the action (a
   * page reload, another controller for the seat) sends that, and refusing it
   * would leave the player no way to finish (#1556).
   */
  #openActionKept(
    playerPosition: number,
    pendingState: PendingActionState | undefined,
    selectionName: string,
    actionName: string | undefined,
  ): PendingActionState | undefined {
    if (!pendingState || pendingState.actionName !== actionName) return pendingState;
    const index = this.#runner.game.getAction(actionName)?.selections.findIndex((s) => s.name === selectionName) ?? -1;
    if (index < 0 || index >= pendingState.currentSelectionIndex) return pendingState;
    this.#pendingActions.delete(playerPosition);
    return undefined;
  }

  /**
   * Nothing of a pending action may run unless the flow offers it to this
   * seat now: not on a finished game, and not as another seat's move (#492),
   * and not once another seat's move took its condition away (#493,
   * `GameRunner.refusalToPick`). The action is the open pending one, else the
   * one about to be started. With neither there is nothing to check; the
   * caller reports that.
   */
  #refuseUnofferedAction(
    playerPosition: number,
    pendingState: PendingActionState | undefined,
    actionName: string | undefined,
  ): PickStepResult | undefined {
    const name = pendingState?.actionName ?? actionName;
    if (!name) return undefined;
    const refusal = this.#runner.refusalToPick(name, playerPosition, pendingState);
    return refusal && { success: false, error: refusal.error, errorCode: refusal.errorCode };
  }

  /**
   * Make the picks a client sent as `initialArgs` with the first step of a
   * new pending action: the picks it collected before `selectionName`, each
   * made as its own step would be, in order (#658). A pick a held follow-up
   * answered is the engine's and is not taken from the client, and an arg
   * that names no pick is refused (#662). A refusal cancels the action.
   */
  #makeInitialPicks(
    pendingState: PendingActionState,
    playerPosition: number,
    selectionName: string,
    initialArgs: Record<string, unknown>,
  ): PickStepResult | undefined {
    const game = this.#runner.game;
    const refused = game.getActionExecutor().makePicksBefore(
      game.getAction(pendingState.actionName)!, game.getPlayer(playerPosition)!, pendingState, selectionName, initialArgs,
    );
    if (refused === undefined) return undefined;
    this.#pendingActions.delete(playerPosition);
    return { success: false, error: refused.error, errorCode: pickFailureCode(refused) };
  }

  #completePendingAction(pendingState: PendingActionState, playerPosition: number): PickStepResult {
    // The UNIQUE completion path for multi-step actions
    // on the session layer; the runner records, advances or rolls back.
    const actionResult = this.#runner.executeCollectedAction(pendingState, playerPosition);
    this.#pendingActions.delete(playerPosition);

    if (actionResult.success) this.#runner.captureCheckpoint();

    return {
      success: actionResult.success,
      error: actionResult.error,
      errorCode: actionResult.errorCode,
      actionComplete: true,
      followUp: offerFollowUp(this.#runner.game, this.#runner.getFlowState(), playerPosition),
      // Hoisted beside followUp so a multi-step action's return value reaches
      // the ops layer on the same footing as a single-step one (BUG-017).
      data: actionResult.data,
      message: actionResult.message,
      partiallyApplied: actionResult.partiallyApplied,
    };
  }
}

