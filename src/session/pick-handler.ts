import type {
  ActionContext,
  ActionDefinition,
  ChoiceSelection,
  ElementSelection,
  ElementsSelection,
  Game,
  Player,
  Selection,
} from '../engine/index.js';
import { gameCodeThrew } from '../engine/action/action.js';
import type { GameRunner } from '../runtime/index.js';
import {
  ErrorCode,
  type ActionMetadata,
  type PickChoicesResponse,
  type PlayerGameState,
  type WarningEntry,
} from './types.js';
import type { ChoiceWithRefs, PickMetadata, ValidElement } from '../types/protocol.js';
import { MAX_SUBJECT_ROWS } from '../engine/action/subject-type.js';
import { PendingActionManager, type PickStepResult } from './pending-action-manager.js';
import { picksFromSeat } from '../engine/element/seat-placeholders.js';
import { actionForSeat, deserializePendingState, serializePendingActionState } from './utils.js';
import { evaluatePrompt } from '../engine/element/action-metadata.js';
import { cappedListCannotBeFilled } from '../engine/utils/draw-ordered-list.js';
import { orderedListBounds, resolveMultiSelect, resolveOptional, resolveOrderedList } from '../engine/utils/resolve-multiselect.js';
import {
  deadEndPickMessage,
  formatChoiceCandidates,
  formatElementCandidates,
  type AnnotatedCandidate,
} from '../engine/element/pick-candidates.js';

// JSON characters of opening answers one seat's state carries; the rest are asked for when the action opens.
const OPENING_ANSWERS_BUDGET = 16 * 1024;
// No answer row is shorter than this in JSON (`{"id":1}`), so more rows than room / this cannot fit.
const SMALLEST_ROW_CHARS = 8;

const LISTED_PICKS = new Set(['choice', 'element', 'elements']);

// The opening picks a state push may answer: a disabled action's only when the panel inverts its subject list.
function openingPicks(state: Pick<PlayerGameState, 'actionMetadata' | 'disabledActions'>): { action: string; pick: PickMetadata }[] {
  const disabled = state.disabledActions ?? {};
  return Object.values(state.actionMetadata ?? {}).flatMap(({ name, selections: [pick] }) =>
    pick && LISTED_PICKS.has(pick.type) && (pick.subjectTypes || !disabled[name]) ? [{ action: name, pick }] : []);
}

function picksHeldBy(pendingState: Record<string, unknown> | null, actionName: string): Record<string, unknown> {
  return pendingState?.actionName === actionName ? deserializePendingState(pendingState).collectedArgs : {};
}

// One function for both pick kinds, so they cannot come to answer a throwing choices() differently.
function evaluateCandidates(
  executor: ReturnType<Game['getActionExecutor']>,
  action: ActionDefinition,
  selection: ChoiceSelection | ElementSelection | ElementsSelection,
  player: Player,
  args: Record<string, unknown>,
): { candidates: AnnotatedCandidate[] } | { refusal: PickChoicesResponse } {
  const actionName = action.name;
  try {
    const candidates = executor.getChoices(selection, player, args, actionName) as AnnotatedCandidate[];
    const refusal = subjectListRefusal(action, selection, candidates.length);
    return refusal ? { refusal } : { candidates };
  } catch (error) {
    const thrown = gameCodeThrew(actionName, `Evaluating '${selection.name}' of action '${actionName}'`, error);
    // A crash is ENGINE_ERROR so callers tell it from a refusal; a game that cannot simulate here is no rules refusal (#1156, #31).
    const errorCode = thrown.rulesError || thrown.notSimulable
      ? ErrorCode.ENGINE_ERROR
      : selection.type === 'choice' ? ErrorCode.CHOICES_EVALUATION_ERROR : ErrorCode.ELEMENTS_EVALUATION_ERROR;
    return { refusal: { success: false, error: thrown.error!, errorCode } };
  }
}

function answerPick(
  executor: ReturnType<Game['getActionExecutor']>,
  action: ActionDefinition,
  selection: ChoiceSelection | ElementSelection | ElementsSelection,
  player: Player,
  ctx: { game: Game; player: Player; args: Record<string, unknown> },
  warnings: WarningEntry[],
  rowLimit: number,
): PickChoicesResponse | undefined {
  const evaluated = evaluateCandidates(executor, action, selection, player, ctx.args);
  if ('refusal' in evaluated) return evaluated.refusal;
  // Formatting is most of a long list's cost, so one that cannot fit is dropped before it.
  if (evaluated.candidates.length > rowLimit) return undefined;

  // Read only after the formatters run: a soft-failing display() or boardRefs() is what adds warnings.
  const said = () => (warnings.length > 0 ? warnings : undefined);
  // Resolved against the earlier picks, which the metadata a state push carries never had.
  const optional = resolveOptional(selection, ctx);

  if (selection.type === 'choice') {
    const multiSelect = resolveMultiSelect(selection, ctx);
    // Resolved here because a bound can read an earlier pick's value, which the static metadata never had (#249).
    const ordered = resolveOrderedList(selection, ctx);
    const choices = formatChoiceCandidates(evaluated.candidates, selection, ctx, warnings, ordered);
    const orderedList = orderedListBounds(ordered);
    if (noChoiceAnswer(optional, choices, orderedList, multiSelect)) return deadEnd(action, selection, ctx);
    return { success: true, choices, multiSelect, orderedList, optional, warnings: said() };
  }

  const validElements = formatElementCandidates(evaluated.candidates, selection, ctx, warnings);
  const multiSelect = selection.type === 'elements' ? resolveMultiSelect(selection, ctx) : undefined;
  if (validElements.length === 0 && !answersEmpty(optional, multiSelect)) return deadEnd(action, selection, ctx);
  return { success: true, validElements, multiSelect, optional, warnings: said() };
}

function noChoiceAnswer(
  optional: boolean | string | undefined,
  choices: ChoiceWithRefs[],
  orderedList: ReturnType<typeof orderedListBounds>,
  multiSelect: ReturnType<typeof resolveMultiSelect>,
): boolean {
  return !answersEmpty(optional, orderedList ?? multiSelect)
    && (choices.length === 0 || cappedListCannotBeFilled(orderedList, choices));
}

function subjectListRefusal(action: ActionDefinition, selection: ChoiceSelection | ElementSelection | ElementsSelection, rows: number): PickChoicesResponse | undefined {
  if (selection !== action.selections[0] || selection.type === 'elements' || !selection.subject || rows <= MAX_SUBJECT_ROWS) return undefined;
  const types = selection.subject.types.map((type) => type.options.name).join(' or ');
  return {
    success: false,
    error: `"${action.name}" pick "${selection.name}" lists ${rows} ${types}, and a subject pick lists at most ${MAX_SUBJECT_ROWS}, `
      + 'because its list travels with every state push. Narrow the pick with an earlier one, or remove its subject.',
    errorCode: ErrorCode.INVALID_PICK,
  };
}

function answersEmpty(optional: boolean | string | undefined, listBounds: { min: number } | undefined): boolean {
  return Boolean(optional) || listBounds?.min === 0;
}

// Refused on the refused-pick channel so the panel and a custom board say the same thing (#270, #227).
function deadEnd(action: ActionDefinition, selection: Selection, ctx: ActionContext): PickChoicesResponse {
  const prompt = evaluatePrompt(action.name, selection, ctx);
  return {
    success: false,
    error: deadEndPickMessage({
      action: evaluatePrompt(action.name, action, ctx) ?? action.name,
      pick: prompt ?? selection.name,
      args: ctx.args,
      seat: ctx.player.seat,
    }),
    errorCode: ErrorCode.PICK_HAS_NO_CANDIDATES,
  };
}

class PickNotOffered extends Error {}

/**
 * Handles pick choice resolution for game actions.
 *
 * This class encapsulates the logic for evaluating and returning choices
 * for different pick types (choice, element, elements, number, text).
 * A "pick" represents a choice the player must make.
 */
export class PickHandler<G extends Game = Game> {
  readonly #runner: GameRunner<G>;

  constructor(runner: GameRunner<G>) {
    this.#runner = runner;
  }

  /**
   * Process one selection step for a multi-step action, statelessly. The
   * caller persists `priorPendingState` between steps and passes it back; on
   * the first step it is omitted and the pending action is auto-created from
   * `actionName` + `initialArgs`. Mutates the underlying game when a step has
   * side effects or completes the action, so read a fresh snapshot afterwards.
   *
   * Returns the step result plus a JSON-safe `pendingState` to persist (null
   * once the action has completed and no pending state remains).
   */
  async processSelectionStep(
    playerPosition: number,
    selectionName: string,
    value: unknown,
    actionName?: string,
    initialArgs?: Record<string, unknown>,
    priorPendingState?: Record<string, unknown> | null,
  ): Promise<PickStepResult & { pendingState: Record<string, unknown> | null }> {
    const manager = new PendingActionManager(this.#runner);

    if (priorPendingState) {
      manager.setPendingAction(playerPosition, deserializePendingState(priorPendingState));
    }

    const sentFor = actionName ?? (priorPendingState?.actionName as string | undefined);
    const fromSeat = (picks: Record<string, unknown>) => picksFromSeat(this.#runner.game, sentFor, picks, playerPosition);
    const result = await manager.processSelectionStep(
      playerPosition,
      selectionName,
      fromSeat({ [selectionName]: value })[selectionName],
      actionName,
      initialArgs && fromSeat(initialArgs),
    );

    const pending = manager.getPendingAction(playerPosition);
    return { ...result, pendingState: pending ? { ...serializePendingActionState(pending) } : null };
  }

  /**
   * Cancel a player's pending action. Stateless:
   * the caller restores the pending state first.
   */
  cancelPendingAction(playerPosition: number, priorPendingState: Record<string, unknown> | null): void {
    if (!priorPendingState) return;
    const manager = new PendingActionManager(this.#runner);
    manager.setPendingAction(playerPosition, deserializePendingState(priorPendingState));
    manager.cancelPendingAction(playerPosition);
  }

  /**
   * Get the choices for one pick, on demand, as a seat advances to it.
   *
   * @param currentArgs The picks made so far, for dependent picks; a key that
   *   names no pick is refused
   * @returns Choices or elements with display strings and board refs, plus multiSelect config
   */
  getPickChoices(
    actionName: string,
    selectionName: string,
    playerPosition: number,
    currentArgs: Record<string, unknown> = {},
    pendingState: Record<string, unknown> | null = null,
  ): PickChoicesResponse {
    return this.#pickChoices(actionName, selectionName, playerPosition, currentArgs, pendingState, Infinity)!;
  }

  // Undefined when the pick offers more than rowLimit candidates.
  #pickChoices(
    actionName: string,
    selectionName: string,
    playerPosition: number,
    currentArgs: Record<string, unknown>,
    pendingState: Record<string, unknown> | null,
    rowLimit: number,
  ): PickChoicesResponse | undefined {
    const found = actionForSeat(this.#runner.game, playerPosition, actionName);
    if ('refusal' in found) return found.refusal;
    const refusal = this.#refusalToPick(actionName, playerPosition, pendingState);
    if (refusal) return refusal;
    const { action } = found;

    const selection = action.selections.find(s => s.name === selectionName);
    if (!selection) {
      return { success: false, error: `Pick not found: ${selectionName}`, errorCode: ErrorCode.PICK_NOT_FOUND };
    }

    const player = this.#runner.game.getPlayer(playerPosition);
    if (!player) {
      return { success: false, error: `Player not found at seat ${playerPosition}`, errorCode: ErrorCode.INVALID_PLAYER };
    }

    const executor = this.#runner.game.getActionExecutor();
    const sent = picksFromSeat(this.#runner.game, actionName, currentArgs, playerPosition);
    const asked = this.#choiceContext(action, selection, player, sent, picksHeldBy(pendingState, actionName));
    if ('refusal' in asked) return asked.refusal;
    const { ctx } = asked;

    const warnings: WarningEntry[] = [];

    if (selection.type === 'number' || selection.type === 'text') return { success: true };
    return answerPick(executor, action, selection, player, ctx, warnings, rowLimit);
  }

  /**
   * Put on each action's metadata its opening pick's answer, as
   * `getPickChoices` gives it with nothing picked, so the seat opens the action
   * with no round trip. An element pick is answered only when the seat sees
   * every candidate, so what every state push carries names only what the
   * seat's board shows, and an answer with warnings is left for resolveChoices to
   * report. A disabled action is not answered, since the seat
   * cannot open it, unless its pick binds a subject: the panel inverts that
   * list, disabled verbs included, and a subject list is already capped at
   * MAX_SUBJECT_ROWS. Other answers are carried in action order while they fit
   * in OPENING_ANSWERS_BUDGET; one that does not stays with resolveChoices.
   */
  answerOpeningPicks(seat: number, state: Pick<PlayerGameState, 'actionMetadata' | 'disabledActions'>): void {
    let room = OPENING_ANSWERS_BUDGET;
    for (const { action, pick } of openingPicks(state)) {
      const subject = pick.subjectTypes !== undefined;
      const answer = this.#openingAnswer(action, pick.name, seat, subject ? Infinity : room / SMALLEST_ROW_CHARS);
      const size = answer && !subject ? JSON.stringify(answer).length : 0;
      if (!answer || size > room) continue;
      room -= size;
      Object.assign(pick, answer);
    }
  }

  #openingAnswer(actionName: string, pickName: string, seat: number, rowLimit: number): { choices: ChoiceWithRefs[] } | { validElements: ValidElement[] } | undefined {
    let answer: PickChoicesResponse | undefined;
    try {
      answer = this.#pickChoices(actionName, pickName, seat, {}, null, rowLimit);
    } catch {
      // Unanswered rather than a failed state push: resolveChoices reports the error when the seat opens the action.
      return undefined;
    }
    if (!answer?.success || answer.warnings) return undefined;
    if (answer.choices) return { choices: answer.choices };
    return answer.validElements && this.#seesEvery(answer.validElements, seat) ? { validElements: answer.validElements } : undefined;
  }

  #seesEvery(elements: ValidElement[], seat: number): boolean {
    const game = this.#runner.game;
    return elements.every((element) => game.getElementById(element.id)?.isVisibleTo(seat) === true);
  }

  // Choices can name what only other seats see, so only a seat the flow lets take the pick is answered (#714).
  #refusalToPick(
    actionName: string,
    seat: number,
    pendingState: Record<string, unknown> | null,
  ): PickChoicesResponse | undefined {
    const pending = pendingState?.actionName === actionName ? deserializePendingState(pendingState) : undefined;
    const refusal = this.#runner.refusalToPick(actionName, seat, pending);
    return refusal && { success: false, ...refusal };
  }

  // A held pick wins because it is what the action will take, even after its card left the seat's sight (#715).
  #choiceContext(
    action: ActionDefinition,
    asked: Selection,
    player: Player,
    currentArgs: Record<string, unknown>,
    heldPicks: Record<string, unknown>,
  ): { ctx: ActionContext } | { refusal: PickChoicesResponse } {
    const executor = this.#runner.game.getActionExecutor();
    const refusal = executor.undeclaredArgsRefusal(action, currentArgs);
    if (refusal) return { refusal: { success: false, error: refusal, errorCode: ErrorCode.INVALID_PICK } };
    const followUp = this.#runner.followUpArgsFor(action.name, player.seat);
    const bound = { ...currentArgs, ...heldPicks, ...followUp };
    // A client-only earlier pick is checked as offered first, so no callback is handed a card the seat was never offered (#1293).
    const askedAt = action.selections.indexOf(asked);
    const checked = (selection: Selection) => action.selections.indexOf(selection) < askedAt
      && Object.hasOwn(currentArgs, selection.name) && !Object.hasOwn(heldPicks, selection.name) && !Object.hasOwn(followUp, selection.name);
    try {
      const args = executor.resolveArgs(action, bound, player, undefined, (selection, value, before) => {
        if (!checked(selection)) return;
        const result = executor.validateSelection(selection, value, player, before, action.name);
        if (!result.valid) throw new PickNotOffered(result.errors.join('; '));
      });
      return { ctx: { game: this.#runner.game, player, args } };
    } catch (error) {
      if (!(error instanceof PickNotOffered)) throw error;
      return { refusal: { success: false, error: error.message, errorCode: ErrorCode.INVALID_PICK } };
    }
  }
}
