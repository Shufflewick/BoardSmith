import { rulesErrorSentence, withDevDetail } from './rules-error.js';
import type { GameElement } from '../element/game-element.js';
import { isElement } from '../element/game-element.js';
import { knownName } from '../element/element-collection.js';
import type { Player } from '../player/player.js';
import type { Game } from '../element/game.js';
import type {
  ActionDefinition,
  ActionContext,
  ActionResult,
  ExecuteResult,
  Selection,
  ChoiceSelection,
  ElementSelection,
  ElementsSelection,
  TextSelection,
  NumberSelection,
  ValidationResult,
  ActionTrace,
  PickTrace,
  PendingActionState,
  ConditionConfig,
  ConditionDetail,
  AnnotatedChoice,
  LabelledChoice,
  DisabledRule,
  UnavailableRule,
  FollowUpAction,
} from './types.js';
import { isDevMode, devWarn, isDevThrowEnabled } from '../../utils/dev.js';
import { Action, answersWithList } from './action-builder.js';
import { PlayerFacingError, NotSimulableError } from '../errors.js';
import { getActiveStep, getGateReasonForValue } from '../tutorial/gate.js';
import { choiceValueKey, findMatchingChoice, isSerializedElement, oneChoiceListRefusal, oneElementListRefusal, trySmartResolveChoice, valuesEqual } from './choice-matching.js';
import { numberRuleErrors } from './number-rules.js';
import { asElementRefs } from '../element/pick-candidates.js';
import { namesNothing, seatIdOf } from '../element/seat-placeholders.js';
import { hidesFrom, NEUTRAL_DISABLED, seatText } from './seat-text.js';
import type { ChoiceWithRefs, WarningEntry } from '../../types/protocol.js';
import { textRuleErrors } from './text-rules.js';
import { actingFor } from '../element/state-version.js';
import { reusedCandidates } from './choice-cache.js';
import { eligibleOrderedChoices, resolveMultiSelect, resolveOptional, resolveOrderedList } from '../utils/resolve-multiselect.js';
import { ownValue, setOwnValue } from '../../utils/own-key.js';

export { Action };

const NO_LONGER_AVAILABLE =
  'That choice is no longer available. Things changed while you were choosing, so please choose again.';

// Marked partiallyApplied: execute may have changed part of the game before it threw, so the runner rolls back.
export function failedExecute(actionName: string, error: unknown, where = `Action '${actionName}' execution`): ActionResult {
  return { ...gameCodeThrew(actionName, where, error), partiallyApplied: true };
}

export function gameCodeThrew(actionName: string, where: string, error: unknown): ActionResult {
  // Expected inside a bot's redacted sandbox; logging it printed a stack per rollout, 198 MB in 15 seconds (#31).
  if (error instanceof NotSimulableError) {
    return { success: false, error: error.message, notSimulable: true };
  }
  if (error instanceof PlayerFacingError) return { success: false, error: error.message };
  console.error(`[BoardSmith] ${where} failed:`, error);
  console.error(
    `[BoardSmith] The player is told a generic sentence instead of the one above. ` +
      `If that throw was a REFUSAL you wrote for them to read, throw a PlayerFacingError ` +
      `(or a subclass) -- its message travels verbatim. Anything else is replaced, so an ` +
      `accidental error cannot leak implementation detail to a player.`,
  );
  return { success: false, error: withDevDetail(rulesErrorSentence(actionName), error), rulesError: true };
}

const ENGINE_ONLY_FLAGS = ['rulesError', 'partiallyApplied', 'notSimulable'] as const;

function withoutEngineFlags(actionName: string, returned: ExecuteResult): ActionResult {
  const smuggled = ENGINE_ONLY_FLAGS.filter((flag) => returned[flag] !== undefined);
  if (smuggled.length === 0) return returned;
  console.error(
    `[BoardSmith] Action '${actionName}' returned ${smuggled.join(', ')} from execute(). ` +
      'Only the engine sets these, so they were dropped. Refuse with ' +
      "{ success: false, error: 'why' }; a crash is reported by throwing.",
  );
  const result: ActionResult = { ...returned };
  for (const flag of smuggled) delete result[flag];
  return result;
}

// A refusal in `message` instead of `error` reads downstream as success, so it is refused here where game code enters (#90).
export function acceptExecuteResult(actionName: string, returned: ExecuteResult): ActionResult {
  const result = withoutEngineFlags(actionName, returned);
  if (result.success) return result;
  if (typeof result.error === 'string' && result.error.trim() !== '') return result;

  console.error(
    `[BoardSmith] Action '${actionName}' returned { success: false } with no 'error'. ` +
      "A refusal is reported by returning { success: false, error: 'why' } -- 'message' is a " +
      'log line and does not stop the action. ' +
      (typeof result.message === 'string' && result.message.trim() !== ''
        ? `The sentence it did carry was: ${result.message}`
        : 'It carried no sentence at all.'),
  );

  const refusal = `The "${actionName}" action was refused by the game's rules, and they did not say why.`;
  return {
    success: false,
    error: isDevThrowEnabled()
      ? `${refusal} (Return { success: false, error: 'why' } -- 'message' is only a log line.)`
      : refusal,
  };
}

export class ConditionEvaluationError extends Error {
  constructor(
    readonly label: string,
    readonly owner: string,
    readonly cause: unknown,
  ) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(
      `Condition "${label}" on ${owner} threw instead of returning true or false.\n` +
      `  ${detail}\n` +
      `  A crashing predicate is not "the condition is false" — folding the two together ` +
      `would make the action silently vanish from every player's list with no error anywhere. ` +
      `Fix the predicate, or guard the value it reads.`
    );
    this.name = 'ConditionEvaluationError';
  }
}

let conditionDepth = 0;

// A plain record answers only with its own keys (#1900); a class instance, such as an element, may answer through a getter.
function fieldOf(value: Record<string, unknown>, key: string): unknown {
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null ? ownValue(value, key) : value[key];
}

export function readingCondition(): boolean {
  return conditionDepth > 0;
}

let runningRule: 'execute' | 'offer' | undefined;

function asRule<T>(rule: 'execute' | 'offer', run: () => T): T {
  const outer = runningRule;
  runningRule = rule;
  try {
    return run();
  } finally {
    runningRule = outer;
  }
}

export function runningExecute(): boolean {
  return runningRule === 'execute' && !readingCondition();
}

export function executing<T>(run: () => T): T {
  return asRule('execute', run);
}

export function offering<T>(run: () => T): T {
  return asRule('offer', run);
}

export function evaluateConditionWithTrace<Ctx>(
  condition: Record<string, (ctx: Ctx) => boolean>,
  context: Ctx,
  owner = 'this condition'
): { passed: boolean; details: ConditionDetail[] } {
  const details: ConditionDetail[] = [];
  let allPassed = true;

  for (const [label, predicate] of Object.entries(condition)) {
    let value: unknown;
    conditionDepth++;
    try {
      value = predicate(context);
    } catch (error) {
      // NotSimulableError is the honest answer in a bot's redacted sandbox, not a predicate bug, so it passes through.
      if (error instanceof NotSimulableError) throw error;
      throw new ConditionEvaluationError(label, owner, error);
    } finally {
      conditionDepth--;
    }
    const passed = Boolean(value);
    details.push({ label, value, passed });
    if (!passed) allPassed = false;
  }

  return { passed: allPassed, details };
}

/**
 * Evaluate a condition config and return whether it passes.
 *
 * Throws {@link ConditionEvaluationError} if a predicate crashes; see
 * {@link evaluateConditionWithTrace}.
 */
export function evaluateCondition(
  condition: ConditionConfig,
  context: ActionContext,
  owner = 'this condition'
): boolean {
  return evaluateConditionWithTrace(condition, context, owner).passed;
}

// Strict because an object like { valid: true } is truthy but not true; anything else is an author error, not a pass.
function interpretValidateResult(
  result: unknown,
  what: string,
  genericFailure: string,
  handedHidden: boolean,
): string | null {
  if (result === true) return null;
  if (result === false) return genericFailure;
  if (typeof result === 'string') return seatText(result, genericFailure, handedHidden, what);
  return (
    `${what} returned ${describeValidateReturn(result)}, which is not a valid result. ` +
    `Return true to allow, false to reject, or a string to reject with that message ` +
    `shown to the player. (There is no { valid, message } form — a returned object ` +
    `cannot be distinguished from a mistake, so it is refused rather than guessed at.)`
  );
}

function describeValidateReturn(result: unknown): string {
  if (result === null) return 'null';
  if (result === undefined) return 'undefined (no return value?)';
  if (typeof result === 'object') {
    const keys = Object.keys(result as object);
    return `an object${keys.length ? ` with keys: ${keys.join(', ')}` : ''}`;
  }
  return `a ${typeof result}`;
}

interface Candidate {
  value: unknown;
  label?: string;
}

function asCandidate(choice: unknown): Candidate {
  if (!isLabelledChoice(choice)) return { value: choice };
  return choice.label === undefined ? { value: choice.value } : { value: choice.value, label: choice.label };
}

function isLabelledChoice(choice: unknown): choice is LabelledChoice<unknown> {
  if (choice === null || typeof choice !== 'object') return false;
  const proto = Object.getPrototypeOf(choice);
  if (proto !== Object.prototype && proto !== null) return false;
  const obj = choice as Record<string, unknown>;
  return 'value' in obj
    && Object.keys(obj).every((key) => key === 'value' || key === 'label')
    && (obj.label === undefined || typeof obj.label === 'string');
}

function countErrors(
  noun: 'choice' | 'element',
  name: string,
  count: number,
  min: number,
  max: number | undefined,
): string[] {
  const errors: string[] = [];
  if (count < min) {
    errors.push(`Selection "${name}" requires at least ${min} ${noun}${min === 1 ? '' : 's'}, got ${count}`);
  }
  if (max !== undefined && count > max) {
    errors.push(`Selection "${name}" requires at most ${max} ${noun}${max === 1 ? '' : 's'}, got ${count}`);
  }
  return errors;
}

/** How an action is being taken, when it is not an ordinary offered action. */
export interface PerformOptions {
  /**
   * The acting seat's held follow-up, when the action is it: its condition is
   * not checked, since the chain offers it, not the condition, and its args
   * are bound over what the client sent. Pass it only for the seat that owns
   * the follow-up.
   */
  followUp?: FollowUpAction;
  /**
   * Called once the checks accept the submission, with the args `execute`
   * receives, before `execute` changes the game, so a host can record the move
   * that ran without checking it a second time.
   */
  onAccepted?: AcceptedArgs;
}

/** Receives a submission's args once the action's checks accept them. */
export type AcceptedArgs = (args: Record<string, unknown>) => void;

function choiceItemResolver(
  candidates: readonly Candidate[],
  player: Player,
  game: Game,
): (item: unknown) => unknown {
  const named = nameableBy(candidates, player);
  const holding = candidates.flatMap((c) => {
    const refs = isElement(c.value) ? c.value : asElementRefs(c.value, (element) => seatIdOf(element, player.seat));
    return refs === c.value ? [] : [{ refs, value: c.value }];
  });
  return (item) => {
    const held = holding.find((c) => valuesEqual(c.refs, item));
    if (held) return held.value;
    if (isSerializedElement(item)) {
      const data = named.find((c) => !isElement(c.value) && valuesEqual(c.value, item));
      return data ? data.value : game.getElementById((item as { id: number }).id) ?? item;
    }
    const match = findMatchingChoice(item, named);
    return match === undefined ? item : match.value;
  };
}

function nameableBy<C extends { value: unknown }>(candidates: readonly C[], player: Player): C[] {
  return candidates.filter((c) => !hidesFrom(player.seat, c.value));
}

function offeredChoice<C extends { value: unknown }>(value: unknown, choices: readonly C[], player: Player): C | undefined {
  return findMatchingChoice(value, hidesFrom(player.seat, value) ? choices : nameableBy(choices, player));
}

export class ActionExecutor {
  private game: Game;

  constructor(game: Game) {
    this.game = game;
  }

  /**
   * Resolve serialized args (player indices, element IDs) to actual objects.
   *
   * @param player Optional player for context-dependent choice resolution
   * @param reading The game elements are looked up in and `choices` callbacks
   *   see, when it must not be the live one, such as a read-only projection so
   *   the elements it resolves cannot be written through. Omit it for the live
   *   game.
   * @param checkPick Run on each pick as it resolves, with the picks before it,
   *   before any later pick is resolved against it; it throws to refuse it.
   */
  resolveArgs(
    action: ActionDefinition,
    args: Record<string, unknown>,
    player?: Player,
    reading?: Game,
    checkPick?: (selection: Selection, value: unknown, before: Record<string, unknown>) => void,
  ): Record<string, unknown> {
    const game = reading ?? this.game;
    const nonPicks = this.resolveNonPickArgs(action, args, game);
    const resolved = { ...args, ...nonPicks };
    const before: Record<string, unknown> = { ...nonPicks };

    for (const selection of action.selections) {
      const value = ownValue(args, selection.name);
      if (value === null) delete resolved[selection.name];
      if (value === undefined || value === null) continue;
      const pick = this.resolveOne(selection, value, player, resolved, game);
      checkPick?.(selection, pick, { ...before });
      setOwnValue(resolved, selection.name, pick);
      setOwnValue(before, selection.name, pick);
    }

    return resolved;
  }

  private resolveNonPickArgs(action: ActionDefinition, args: Record<string, unknown>, game: Game): Record<string, unknown> {
    const resolved: Record<string, unknown> = {};
    const selectionNames = new Set(action.selections.map(s => s.name));
    // Bare numbers are never coerced: an undeclared arg that collides with an element id must stay a number.
    for (const [key, value] of Object.entries(args)) {
      if (selectionNames.has(key)) continue;
      setOwnValue(resolved, key, value);
      if (!isSerializedElement(value)) continue;

      // The class must match too, or a wrong-class element reaches the handler; left unresolved, it fails loudly downstream.
      const serialized = value as { id: number; className: string };
      const element = game.getElementById(serialized.id);
      if (element && element.constructor.name === serialized.className) {
        setOwnValue(resolved, key, element);
      } else if (element) {
        devWarn(
          `followup-arg-class-mismatch:${key}`,
          `followUp arg '${key}' claims className '${serialized.className}' but element ` +
          `${serialized.id} is a ${element.constructor.name}; leaving the arg unresolved.`
        );
      }
    }

    return resolved;
  }

  private resolveOne(
    selection: Selection,
    value: unknown,
    player: Player | undefined,
    args: Record<string, unknown>,
    game: Game,
    candidates?: readonly Candidate[],
  ): unknown {
    switch (selection.type) {
      case 'element':
        if (Array.isArray(value)) return value;
        return this.resolveElementItem(value, game);
      case 'elements':
        return Array.isArray(value)
          ? value.map(v => this.resolveElementItem(v, game))
          : this.resolveElementItem(value, game);
      case 'choice':
        return this.resolveChoiceValue(selection as ChoiceSelection, value, player, args, game, candidates);
      default:
        return value;
    }
  }

  private resolveChoiceValue(
    selection: ChoiceSelection,
    value: unknown,
    player: Player | undefined,
    args: Record<string, unknown>,
    game: Game,
    known: readonly Candidate[] | undefined,
  ): unknown {
    if (!player) return isSerializedElement(value) ? game.getElementById((value as { id: number }).id) ?? value : value;
    const resolveItem = choiceItemResolver(known ?? this.candidatesOf(selection, { game, player, args }), player, game);
    const perItem = Array.isArray(value) && (selection.multiSelect !== undefined || selection.orderedList !== undefined);
    return perItem ? value.map(resolveItem) : resolveItem(value);
  }

  private resolveElementItem(item: unknown, game: Game): unknown {
    if (typeof item === 'number') return game.getElementById(item) ?? item;
    if (this.looksLikeSerializedElement(item)) {
      const id = (item as { id: number }).id;
      return game.getElementById(id) ?? id;
    }
    return item;
  }

  private looksLikeSerializedElement(value: unknown): boolean {
    if (typeof value !== 'object' || value === null) return false;
    const obj = value as Record<string, unknown>;
    return typeof obj.id === 'number';
  }

  /**
   * Get available choices for a selection given current args.
   * Returns AnnotatedChoice[] with each item annotated with disabled status.
   *
   * @param actionName - When provided, tutorial gate evaluation is applied:
   *   choices not permitted by the active tutorial step for the player's seat
   *   are annotated with a gate reason. Pass `undefined` for calls that should
   *   not trigger tutorial gating (e.g. debug traces).
   */
  getChoices(
    selection: Selection,
    player: Player,
    args: Record<string, unknown>,
    actionName?: string,
    /**
     * The game the candidate callbacks see, when it must not be the live one,
     * such as a read-only projection so a `choices` or `elements` callback
     * cannot write to the game. Omit it for the live game.
     */
    reading?: Game,
  ): AnnotatedChoice<unknown>[] {
    const context: ActionContext = {
      game: reading ?? this.game,
      player,
      args,
    };

    const tutorialStep = actionName !== undefined
      ? getActiveStep(this.game, player.seat)
      : null;

    // prepare runs once per evaluation and is never kept past it, so a later evaluation sees the game as it is (#334).
    const candidates = this.candidatesOf(selection, context);
    const rule: DisabledRule<unknown> =
      selection.type === 'choice' || selection.type === 'element' || selection.type === 'elements'
        ? (selection as DisabledRule<unknown>)
        : {};
    const { disabled } = rule;
    const { prepare } = rule;
    const prepared = disabled && prepare ? offering(() => prepare(context)) : undefined;
    const argsHidden = disabled !== undefined && hidesFrom(player.seat, args);
    return candidates.map((candidate) => {
      const reason = disabled ? offering(() => disabled(candidate.value, context, prepared)) : false;
      const gameDisabled = reason === false ? false : seatText(
        reason,
        NEUTRAL_DISABLED,
        argsHidden || hidesFrom(player.seat, candidate.value),
        `disabled for selection '${selection.name}'` + (actionName ? ` of action '${actionName}'` : ''),
      );
      if (tutorialStep && gameDisabled === false) {
        const gateReason = getGateReasonForValue(tutorialStep, actionName!, candidate.value, selection.name);
        if (gateReason) return { ...candidate, disabled: gateReason };
      }
      return { ...candidate, disabled: gameDisabled };
    });
  }

  private candidatesOf(selection: Selection, context: ActionContext): Candidate[] {
    return offering(() => {
      if (selection.type === 'choice') return this.choiceItemsOf(selection as ChoiceSelection, context).map(asCandidate);
      return this.elementCandidatesOf(selection, context).map((value) => ({ value }));
    });
  }

  private choiceItemsOf(choiceSel: ChoiceSelection, context: ActionContext): unknown[] {
    const { choices: listed } = choiceSel;
    let choices = typeof listed === 'function'
      ? this.reused(choiceSel, context, listed)
      : [...listed];

    if (choiceSel.filterBy) {
      const { key, selectionName } = choiceSel.filterBy;
      const previousValue = ownValue(context.args, selectionName);

      if (previousValue !== undefined) {
        let filterValue: unknown;
        if (typeof previousValue === 'object' && previousValue !== null) {
          const prevObj = previousValue as Record<string, unknown>;
          const field = fieldOf(prevObj, key);
          filterValue = field !== undefined ? field : prevObj['id'];
        } else {
          filterValue = previousValue;
        }

        choices = choices.filter((choice) => {
          if (typeof choice === 'object' && choice !== null) {
            return fieldOf(choice as Record<string, unknown>, key) === filterValue;
          }
          return choice === filterValue;
        });
      }
    }

    return choices;
  }

  private elementCandidatesOf(selection: Selection, context: ActionContext): GameElement[] {
    if (selection.type === 'elements') {
      const { elements } = selection as ElementsSelection;
      return typeof elements === 'function' ? this.reused(selection, context, elements) : [...elements];
    }
    if (selection.type !== 'element') return [];
    const elementSel = selection as ElementSelection;
    const { elements } = elementSel;
    if (elements) {
      return typeof elements === 'function' ? this.reused(selection, context, elements) : [...elements];
    }
    return this.reused(selection, context, (reading) => this.boardElementsOf(elementSel, reading));
  }

  private reused<T>(selection: Selection, context: ActionContext, workOut: (context: ActionContext) => T[]): T[] {
    return context.game === this.game ? reusedCandidates(selection, context, workOut) : workOut(context);
  }

  private boardElementsOf(elementSel: ElementSelection, context: ActionContext): GameElement[] {
    const from =
      typeof elementSel.from === 'function'
        ? elementSel.from(context)
        : elementSel.from ?? context.game;

    if (isDevMode() && Array.isArray(from) && from.length > 0 && 'all' in from) {
      console.warn(
        `[BoardSmith] ⚠️ Selection "${elementSel.name}" 'from' returned an ElementCollection!\n` +
        `  This is likely a bug - 'from' should return a container (Space/Game), not elements.\n` +
        `  Example fix: from: () => game.stash  (not game.stash.all(Equipment))\n` +
        `  The 'from' collection has ${from.length} elements. Calling .all() on it will search WITHIN these.`
      );
    }

    const elements = elementSel.elementClass ? [...from.all(elementSel.elementClass)] : [...from.all()];
    if (!elementSel.filter) return elements;
    const filter = elementSel.filter;
    return elements.filter((e) => filter(e, context));
  }

  private hasDuplicateElementItems(items: unknown[]): boolean {
    const seen = new Set<string>();
    for (const item of items) {
      let key: string;
      if (typeof item === 'number') {
        key = `id:${item}`;
      } else if (item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'number') {
        key = `id:${(item as { id: number }).id}`;
      } else {
        key = `v:${JSON.stringify(item)}`;
      }
      if (seen.has(key)) return true;
      seen.add(key);
    }
    return false;
  }

  // Choices may offer one value twice (two coppers), so each item claims a distinct slot instead of deduping by value.
  private hasDuplicateChoiceItems(items: unknown[], choices: AnnotatedChoice<unknown>[]): boolean {
    const claimed = new Array<boolean>(choices.length).fill(false);
    for (const item of items) {
      let matching: number[] = [];
      for (let i = 0; i < choices.length; i++) {
        if (valuesEqual(choices[i].value, item)) matching.push(i);
      }
      if (matching.length === 0) {
        const smartMatch = trySmartResolveChoice(item, choices);
        if (!smartMatch) continue;
        matching = [];
        for (let i = 0; i < choices.length; i++) {
          if (valuesEqual(choices[i].value, smartMatch.value)) matching.push(i);
        }
      }
      matching = matching.filter(i => choices[i].disabled === false);
      if (matching.length === 0) continue;
      const free = matching.find(i => !claimed[i]);
      if (free === undefined) return true;
      claimed[free] = true;
    }
    return false;
  }

  private formatValidChoices(choices: AnnotatedChoice<unknown>[]): string {
    const maxShow = 5;
    const formatted = choices.slice(0, maxShow).map(choice => {
      if (choice.label !== undefined) return choice.label;
      const actual = choice.value;
      if (isElement(actual)) return knownName(actual) ?? `(id: ${actual.id})`;
      if (actual && typeof actual === 'object') {
        const obj = actual as Record<string, unknown>;
        if (obj.name) return String(obj.name);
        if (obj.label) return String(obj.label);
        if ('id' in obj) return `(id: ${obj.id})`;
      }
      return JSON.stringify(actual);
    });

    if (choices.length > maxShow) {
      formatted.push(`... and ${choices.length - maxShow} more`);
    }

    return `[${formatted.join(', ')}]`;
  }

  /**
   * Validate a single selection value.
   *
   * @param actionName - When provided, tutorial gate disabled reasons are
   *   included in the choices evaluated here, so a learner submitting a
   *   non-allowed target receives the gate reason via the existing
   *   "Selection disabled: <reason>" path.
   */
  validateSelection(
    selection: Selection,
    value: unknown,
    player: Player,
    args: Record<string, unknown>,
    actionName?: string,
  ): ValidationResult {
    const errors: string[] = [];
    const context: ActionContext = {
      game: this.game,
      player,
      args,
    };

    if (selection.type === 'choice' || selection.type === 'element') {
      const choices = this.getChoices(selection, player, args, actionName);

      const elementRefusal = selection.type === 'element'
        ? oneElementListRefusal(selection.name, value)
        : undefined;
      if (elementRefusal) return { valid: false, errors: [elementRefusal] };
      const takesItems = selection.type === 'choice'
        && (selection.multiSelect !== undefined || selection.orderedList !== undefined);
      const listRefusal = selection.type === 'choice' && !takesItems
        ? oneChoiceListRefusal(selection.name, value, choices)
        : undefined;
      if (listRefusal) return { valid: false, errors: [listRefusal] };
      const orderedList = selection.type === 'choice' ? resolveOrderedList(selection, context) : undefined;
      const multiSelectConfig = selection.type === 'choice' && orderedList === undefined
        ? resolveMultiSelect(selection, context)
        : undefined;
      const listBounds = orderedList ?? multiSelectConfig;
      if (listBounds !== undefined && Array.isArray(value)) {
        const lengthErrors = countErrors('choice', selection.name, value.length, listBounds.min, listBounds.max);
        if (lengthErrors.length > 0) return { valid: false, errors: lengthErrors };
      }
      const occurrences = orderedList?.limits && new Map<string, number>();
      for (const item of Array.isArray(value) && takesItems ? value : [value]) {
        const offered = this.matchOffered(selection, item, choices, context, actionName);
        if ('refusal' in offered) {
          errors.push(offered.refusal);
        } else if (occurrences && orderedList?.limits) {
          const key = choiceValueKey(offered.match.value);
          const max = orderedList.limits.get(key);
          if (max === undefined) continue;
          const count = (occurrences.get(key) ?? 0) + 1;
          occurrences.set(key, count);
          if (count > max) errors.push(`Selection "${selection.name}" allows at most ${max} occurrence(s) of this choice.`);
        }
      }

      if (selection.type === 'choice') {
        // An ordered list is not deduped: its bounds count entries, and each entry was already checked against choices (#249).
        if (orderedList !== undefined && !Array.isArray(value)) {
          errors.push(
            `Selection "${selection.name}" is an ordered list and expected an array, got a single ${typeof value}. Send an array.`
          );
        }

        if (multiSelectConfig !== undefined) {
          if (!Array.isArray(value)) {
            errors.push(`Selection "${selection.name}" is multi-select and expected an array, got a single ${typeof value}. Send an array.`);
          } else {
            if (this.hasDuplicateChoiceItems(value, choices)) {
              errors.push(`Selection "${selection.name}" contains duplicate choices`);
            }
          }
        }
      }
    }

    if (selection.type === 'elements') {
      const annotatedElements = this.getChoices(selection, player, args, actionName);

      const validateElement = (elem: unknown): string | null => {
        if (typeof elem !== 'number' && !this.looksLikeSerializedElement(elem)) {
          return `Expected element or element ID for "${selection.name}", got ${typeof elem}: ${JSON.stringify(elem)}`;
        }
        const offered = this.matchOffered(selection, elem, annotatedElements, context, actionName);
        return 'refusal' in offered ? offered.refusal : null;
      };

      if (Array.isArray(value)) {
        for (const v of value) {
          const error = validateElement(v);
          if (error) errors.push(error);
        }
      } else {
        const error = validateElement(value);
        if (error) errors.push(error);
      }

      const multiSelectConfig = resolveMultiSelect(selection, context);
      if (multiSelectConfig !== undefined) {
        if (!Array.isArray(value)) {
          // Never print the value: it is a resolved element whose attributes may be hidden from this player.
          errors.push(`Selection "${selection.name}" takes a list of elements; got a single element. Send an array, such as [id].`);
        } else {
          if (this.hasDuplicateElementItems(value)) {
            errors.push(`Selection "${selection.name}" contains duplicate elements`);
          }
          errors.push(...countErrors('element', selection.name, value.length, multiSelectConfig.min, multiSelectConfig.max));
        }
      }
    }

    switch (selection.type) {
      case 'text': {
        errors.push(...textRuleErrors(selection.name, value, selection as TextSelection));
        break;
      }

      case 'number': {
        errors.push(...numberRuleErrors(selection.name, value, selection as NumberSelection));
        break;
      }
    }

    if (selection.validate && errors.length === 0) {
      const result = (selection.validate as (v: unknown, a: Record<string, unknown>, c: ActionContext) => boolean | string)(value, args, context);
      const error = interpretValidateResult(
        result,
        `validate for selection '${selection.name}'` +
          (actionName ? ` of action '${actionName}'` : ''),
        `Invalid ${selection.name}`,
        hidesFrom(player.seat, [value, args]),
      );
      if (error) errors.push(error);
    }

    const refusals = [...new Set(errors)];
    return {
      valid: refusals.length === 0,
      errors: refusals,
    };
  }

  // The one membership rule for whole submissions and selection steps, so no path accepts what another refuses (#507).
  private matchOffered(
    selection: ChoiceSelection | ElementSelection | ElementsSelection,
    value: unknown,
    choices: AnnotatedChoice<unknown>[],
    context: ActionContext,
    actionName: string | undefined,
  ): { match: AnnotatedChoice<unknown> } | { refusal: string } {
    const match = selection.type === 'choice'
      ? offeredChoice(value, choices, context.player)
      : this.offeredElement(value, choices);
    if (match === undefined) {
      const detail = this.notOfferedDetail(selection, value, choices);
      return { refusal: this.unavailableRefusal(selection, value, context, actionName, detail) };
    }
    if (match.disabled !== false) return { refusal: `Selection disabled: ${match.disabled}` };
    return { match };
  }

  private offeredElement(value: unknown, choices: AnnotatedChoice<unknown>[]): AnnotatedChoice<unknown> | undefined {
    const id = typeof value === 'number'
      ? value
      : this.looksLikeSerializedElement(value) ? (value as { id: number }).id : undefined;
    if (id === undefined) return undefined;
    return choices.find((c) => isElement(c.value) && c.value.id === id);
  }

  private notOfferedDetail(
    selection: Selection,
    value: unknown,
    choices: AnnotatedChoice<unknown>[],
  ): string {
    if (selection.type === 'choice') {
      return `Invalid selection for "${selection.name}": ${JSON.stringify(value)}. Valid choices: ${this.formatValidChoices(choices)}`;
    }
    if (typeof value === 'number' && !this.game.getElementById(value)) {
      return `Element ID ${value} not found for "${selection.name}".`;
    }
    return `Invalid selection for "${selection.name}": ${this.describeSubmittedElement(value)}. Valid elements: ${this.formatValidChoices(choices)}`;
  }

  private unavailableRefusal(
    selection: Pick<Selection, 'name'> & UnavailableRule,
    value: unknown,
    context: ActionContext,
    actionName: string | undefined,
    detail: string,
  ): string {
    const message = selection.unavailable
      ? this.gameUnavailableSentence(selection, value, context, actionName)
      : NO_LONGER_AVAILABLE;
    if (isDevThrowEnabled() && this.game._ctx._searchCopySeat === undefined) {
      console.warn(`[BoardSmith] ${detail} The player was told: "${message}"`);
    }
    return message;
  }

  private gameUnavailableSentence(
    selection: Pick<Selection, 'name'> & UnavailableRule,
    value: unknown,
    context: ActionContext,
    actionName: string | undefined,
  ): string {
    const shown = isElement(value) && !value.isVisibleTo(context.player)
      ? seatIdOf(value, context.player.seat)
      : namesNothing(value) ? undefined : value;
    const message: unknown = selection.unavailable!(shown, context);
    if (typeof message === 'string' && message.trim() !== '') {
      return seatText(message, NO_LONGER_AVAILABLE, hidesFrom(context.player.seat, context.args), `unavailable for selection '${selection.name}'`);
    }
    const returned = typeof message === 'string' ? 'an empty string' : describeValidateReturn(message);
    throw new Error(
      `unavailable for selection '${selection.name}'` +
        (actionName ? ` of action '${actionName}'` : '') +
        ` returned ${returned}. Return the sentence the player reads when the value they ` +
        `submitted is no longer listed, saying what happened and what to do next.`,
    );
  }

  private describeSubmittedElement(value: unknown): string {
    if (isElement(value)) return `${knownName(value) ?? value.constructor.name} (id: ${value.id})`;
    return JSON.stringify(value);
  }

  // Both paths into execute call this; a gate on only one lets a clicked submission through.
  private checkActionValidate(action: ActionDefinition, context: ActionContext): string | null {
    if (!action.validate) return null;
    const validate = action.validate;
    return interpretValidateResult(
      offering(() => validate(context.args, context)),
      `validate for action '${action.name}'`,
      `Action '${action.name}' is not allowed with these choices`,
      hidesFrom(context.player.seat, context.args),
    );
  }

  /**
   * Validate all arguments for an action.
   */
  validateAction(
    action: ActionDefinition,
    player: Player,
    args: Record<string, unknown>,
    options?: PerformOptions,
  ): ValidationResult {
    const checked = this.checkSubmission(action, player, args, options);
    return 'error' in checked ? { valid: false, errors: [checked.error] } : { valid: true, errors: [] };
  }

  private checkSubmission(
    action: ActionDefinition,
    player: Player,
    args: Record<string, unknown>,
    options?: PerformOptions,
  ): { args: Record<string, unknown> } | { error: string } {
    args = { ...args, ...options?.followUp?.args };
    const resolved = this.resolveNonPickArgs(action, args, this.game);
    if (!options?.followUp && action.condition && !evaluateCondition(action.condition, { game: this.game, player, args: { ...resolved } }, `action '${action.name}'`)) {
      return { error: 'Action is not available' };
    }

    for (const selection of action.selections) {
      const value = ownValue(args, selection.name);
      if (value === undefined || value === null) {
        if (!resolveOptional(selection, { game: this.game, player, args: resolved })) return { error: `Missing required selection: ${selection.name}` };
        continue;
      }
      const pick = this.checkPick(action, selection, value, player, resolved);
      if ('error' in pick) return pick;
      setOwnValue(resolved, selection.name, pick.value);
    }

    const error = this.checkActionValidate(action, { game: this.game, player, args: resolved });
    return error ? { error } : { args: resolved };
  }

  private checkPick(
    action: ActionDefinition,
    selection: Selection,
    value: unknown,
    player: Player,
    args: Record<string, unknown>,
  ): { value: unknown } | { error: string } {
    const resolved = this.resolveOne(selection, value, player, args, this.game);
    const result = this.validateSelection(selection, resolved, player, args, action.name);
    return result.valid ? { value: resolved } : { error: result.errors.join('; ') };
  }

  /**
   * Execute an action with the given arguments
   */
  executeAction(
    action: ActionDefinition,
    player: Player,
    args: Record<string, unknown>,
    options?: PerformOptions,
  ): ActionResult {
    const refusal = this.undeclaredArgsRefusal(action, args);
    if (refusal) return { success: false, error: refusal };

    const checked = this.checkSubmission(action, player, args, options);
    if ('error' in checked) return { success: false, error: checked.error };
    const resolvedArgs = checked.args;
    options?.onAccepted?.(resolvedArgs);

    const context: ActionContext = {
      game: this.game,
      player,
      args: resolvedArgs,
    };

    return this.runExecute(action, resolvedArgs, context);
  }

  private runExecute(action: ActionDefinition, args: Record<string, unknown>, context: ActionContext): ActionResult {
    try {
      const result = executing(() => actingFor(this.game._ctx, context.player.seat, () => action.execute(args, context)));
      return result ? acceptExecuteResult(action.name, result) : { success: true };
    } catch (error) {
      return failedExecute(action.name, error);
    }
  }

  /**
   * Make a pending action's picks before `selectionName` from `submitted`, in
   * order, exactly as a player's own steps make them: each is resolved,
   * checked against what is offered with the picks before it in view, and run
   * through its `validate`. A required pick `submitted` leaves out is refused,
   * and an optional one is skipped. A client that collected picks locally sends
   * them with the first pick it routes to the server, so the pick it names
   * starts where they end.
   *
   * A pick a held follow-up answered is the engine's and is passed over:
   * `submitted` is not read for it. A key of `submitted` that names no pick is
   * refused, and so is a `selectionName` that names none.
   *
   * Returns why a pick was refused, and whether the rules crashed, or
   * `undefined` when every pick was made.
   */
  makePicksBefore(
    action: ActionDefinition,
    player: Player,
    pendingState: PendingActionState,
    selectionName: string,
    submitted: Record<string, unknown>
  ): { error: string; rulesError?: boolean } | undefined {
    const refusal = this.undeclaredArgsRefusal(action, submitted);
    if (refusal) return { error: refusal };
    const target = action.selections.findIndex(s => s.name === selectionName);
    if (target === -1) {
      return { error: `'${action.name}' has no pick named '${selectionName}'. It takes: ${action.selections.map(s => s.name).join(', ')}.` };
    }
    while (pendingState.currentSelectionIndex < target) {
      const selection = action.selections[pendingState.currentSelectionIndex];
      const step = this.processSelectionStep(action, player, pendingState, selection.name, ownValue(submitted, selection.name));
      if (step.error !== undefined) return { error: step.error, rulesError: step.rulesError };
    }
    return undefined;
  }

  /**
   * Why a client's `args` cannot be taken for `action`, or `undefined` when
   * every key names one of its picks. A client sends picks and nothing
   * else: a follow-up's other args come from the follow-up the seat holds.
   */
  undeclaredArgsRefusal(action: ActionDefinition, args: Readonly<Record<string, unknown>>): string | undefined {
    const picks = action.selections.map(s => s.name);
    const undeclared = Object.keys(args).filter(key => !picks.includes(key));
    if (undeclared.length === 0) return undefined;
    const sent = undeclared.map(key => `'${key}'`).join(', ');
    if (picks.length === 0) return `'${action.name}' was sent ${sent}, but it takes no picks.`;
    const which = undeclared.length === 1 ? 'which is not one of its picks' : 'which are not among its picks';
    return `'${action.name}' was sent ${sent}, ${which}. It takes: ${picks.join(', ')}.`;
  }

  /**
   * The keys of `args` that name one of `action`'s picks: what a seat submits
   * for it. A follow-up's other args are the engine's, bound when it runs, so
   * a move or a history entry carries only these.
   */
  picksOf(action: ActionDefinition, args: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(Object.entries(args).filter(([key]) => action.selections.some(s => s.name === key)));
  }

  private passBoundPick(action: ActionDefinition, pendingState: PendingActionState): boolean {
    const selection = action.selections[pendingState.currentSelectionIndex];
    if (!selection || !Object.hasOwn(pendingState.collectedArgs, selection.name)) return false;
    pendingState.currentSelectionIndex++;
    return true;
  }

  /**
   * Whether a seat holding `action` as a follow-up pre-filled with `args` has
   * at least one valid way to complete it. The condition is not checked: a
   * follow-up is offered by the chain, not by its condition.
   */
  hasFollowUpChoices(action: ActionDefinition, player: Player, args: Record<string, unknown>): boolean {
    const resolved = this.resolveArgs(action, args, player);
    return this.hasValidSelectionPath(action.selections, player, resolved, 0, action.name);
  }

  /** Whether the action's condition offers it to `player`, with empty args as availability sees it. */
  conditionHolds(action: ActionDefinition, player: Player): boolean {
    return !action.condition
      || evaluateCondition(action.condition, { game: this.game, player, args: {} }, `action '${action.name}'`);
  }

  isActionAvailable(action: ActionDefinition, player: Player): boolean {
    if (!this.conditionHolds(action, player)) return false;

    // A .disabled() reason keeps the action offered, greyed, so the reason reaches the player (#1090).
    if (this.game.getActionDisabledReason(action, player) !== null) return true;

    return this.hasValidSelectionPath(action.selections, player, {}, 0, action.name);
  }

  /**
   * Trace why an action is or isn't available for debug purposes.
   * Returns detailed information about condition checks and selection availability.
   */
  traceActionAvailability(action: ActionDefinition, player: Player): ActionTrace {
    const trace: ActionTrace = {
      actionName: action.name,
      available: false,
      selections: [],
    };

    const context: ActionContext = {
      game: this.game,
      player,
      args: {},
    };

    if (action.condition) {
      try {
        const { passed, details } = evaluateConditionWithTrace(action.condition, context, `action '${action.name}'`);
        trace.conditionResult = passed;
        if (details.length > 0) {
          trace.conditionDetails = details;
        }

        if (!trace.conditionResult) {
          return trace;
        }
      } catch (error) {
        trace.conditionError = error instanceof Error ? error.message : String(error);
        return trace;
      }
    } else {
      trace.conditionResult = true;
    }

    const reached: PickTrace[] = [];
    this.hasValidSelectionPath(action.selections, player, {}, 0, action.name, reached);
    trace.selections = action.selections.map((s, i) => reached[i] ?? { ...this.describePick(s), notYetAskable: true });
    trace.available = this.isActionAvailable(action, player);
    return trace;
  }

  private recordPick(reached: PickTrace[] | undefined, index: number, selection: Selection, optional: boolean | string | undefined, choiceCount: number, emptyAllowed = false): void {
    if (!reached) return;
    const prev = reached[index];
    const pick = this.describePick(selection, optional);
    pick.choiceCount = prev ? Math.max(prev.choiceCount, choiceCount) : choiceCount;
    if (emptyAllowed || prev?.optional) pick.optional ||= true;
    reached[index] = pick;
  }

  // A function optional reads picks a not-yet-askable step has not got, so it is described unresolved there.
  private describePick(selection: Selection, optional = typeof selection.optional === 'function' ? undefined : selection.optional): PickTrace {
    const selTrace: PickTrace = {
      name: selection.name,
      type: selection.type,
      choiceCount: 0,
      optional,
    };
    if (selection.type === 'choice') {
      const choiceSel = selection as ChoiceSelection;
      if (choiceSel.filterBy) selTrace.filterApplied = true;
      if (choiceSel.dependsOn) selTrace.dependentOn = choiceSel.dependsOn;
    }
    if ((selection.type === 'element' || selection.type === 'elements') && 'dependsOn' in selection) {
      selTrace.dependentOn = (selection as ElementSelection | ElementsSelection).dependsOn;
    }
    return selTrace;
  }

  private declaredInputs(selection: Selection): string[] {
    const inputs: string[] = [];
    if ('dependsOn' in selection && selection.dependsOn) inputs.push(selection.dependsOn);
    const filterBy = selection.type === 'choice' ? (selection as ChoiceSelection).filterBy : undefined;
    if (filterBy) inputs.push(filterBy.selectionName);
    return inputs;
  }

  private dependentsOf(selections: Selection[], index: number): Selection[] {
    const name = selections[index].name;
    return selections.slice(index + 1).filter(s => this.declaredInputs(s).includes(name));
  }

  // Availability has no args, so a later step is not yet askable, not empty; only the first step and dependents prune (#270).
  private hasValidSelectionPath(
    selections: Selection[],
    player: Player,
    args: Record<string, unknown>,
    index: number,
    actionName: string,
    reached?: PickTrace[],
    walkBound = false,
  ): boolean {
    if (index >= selections.length) {
      return true;
    }

    const selection = selections[index];

    if (Object.prototype.hasOwnProperty.call(args, selection.name)) {
      return this.hasValidSelectionPath(selections, player, args, index + 1, actionName, reached, walkBound);
    }

    const inputs = this.declaredInputs(selection);
    const askable = inputs.length > 0 && inputs.every(name => Object.prototype.hasOwnProperty.call(args, name));
    const rest = () => this.hasValidSelectionPath(selections, player, args, index + 1, actionName, reached, true);
    if (walkBound && !askable) return rest();

    const listContext = { game: this.game, player, args };
    const optional = resolveOptional(selection, listContext);
    if (optional || selection.type === 'text' || selection.type === 'number') {
      this.recordPick(reached, index, selection, optional, selection.type === 'text' || selection.type === 'number' ? -1 : 0);
      return rest();
    }

    const orderedList = resolveOrderedList(selection, listContext);
    const enabledChoices = eligibleOrderedChoices(
      this.getChoices(selection, player, args, actionName).filter(c => c.disabled === false),
      orderedList,
    );
    const takesArray = answersWithList(selection);
    const answers = enabledChoices.map(c => takesArray ? [c.value] : c.value);
    const dependents = this.dependentsOf(selections, index);
    const hasDependent = dependents.length > 0;
    if (answers.length > 0 && !hasDependent) {
      this.recordPick(reached, index, selection, optional, enabledChoices.length);
      return rest();
    }

    const emptyAllowed = (orderedList ?? resolveMultiSelect(selection, listContext))?.min === 0;
    if (emptyAllowed) answers.push([]);
    this.recordPick(reached, index, selection, optional, enabledChoices.length, emptyAllowed);

    if (answers.length === 0) {
      // Only multi-step verbs warn: a one-question verb with no answer is ordinary play, and noisy warnings get ignored.
      if (selections.length > 1 && !walkBound) devWarn(
        `offer-pruned:${actionName}:${selection.name}`,
        `Action '${actionName}' was dropped from this player's offers: its first question ` +
        `'${selection.name}' has no selectable candidate right now (every candidate is either ` +
        `absent or disabled).\n` +
        `  A later step is evaluated before the player reaches it only when it declares ` +
        `dependsOn/filterBy, and then with its input bound (#270, #1709).\n` +
        `  If the verb should be there, give '${selection.name}' a candidate. If it should ` +
        `not, prefer .condition() / .disabled(), so the player reads a reason instead of a ` +
        `missing verb.`
      );
      return false;
    }

    if (!hasDependent) return rest();

    for (const answer of answers) {
      const newArgs = { ...args, [selection.name]: answer };
      if (this.hasValidSelectionPath(selections, player, newArgs, index + 1, actionName, reached, true)) {
        return true;
      }
    }

    if (!walkBound) devWarn(
      `offer-pruned-dependent:${actionName}:${selection.name}`,
      `Action '${actionName}' was dropped from this player's offers: no value of ` +
      `'${selection.name}' leaves ${dependents.map(s => `'${s.name}'`).join(', ')} with anything to pick.\n` +
      `  A DECLARED dependency is evaluated during availability with the earlier answer bound, ` +
      `which is what dependsOn/filterBy asks for.\n` +
      `  If the verb should be there, narrow '${selection.name}' to the values that lead ` +
      `somewhere. If it should not, prefer .condition() / .disabled(), so the player reads a ` +
      `reason instead of a missing verb.`
    );
    return false;
  }

  /** Create initial pending action state for an action. */
  createPendingActionState(actionName: string, playerPosition: number): PendingActionState {
    return {
      actionName,
      playerPosition,
      collectedArgs: {},
      currentSelectionIndex: 0,
    };
  }

  /**
   * Process one selection step.
   * This handles regular selections during a pending action flow.
   */
  processSelectionStep(
    action: ActionDefinition,
    player: Player,
    pendingState: PendingActionState,
    selectionName: string,
    value: unknown
  ): ActionResult {
    const selectionIndex = action.selections.findIndex(s => s.name === selectionName);
    if (selectionIndex === -1) {
      return { success: false, error: `Selection ${selectionName} not found` };
    }

    if (selectionIndex !== pendingState.currentSelectionIndex) {
      return { success: false, error: `Expected selection at index ${pendingState.currentSelectionIndex}, got ${selectionName} at index ${selectionIndex}` };
    }
    if (this.passBoundPick(action, pendingState)) return { success: true };

    const selection = action.selections[selectionIndex];

    if (value === null || value === undefined) {
      if (!resolveOptional(selection, { game: this.game, player, args: this.resolveArgs(action, pendingState.collectedArgs, player) })) {
        return { success: false, error: `Missing required selection: ${selectionName}` };
      }
      pendingState.currentSelectionIndex++;
      return { success: true };
    }

    const pick = this.checkPick(action, selection, value, player, this.resolveArgs(action, pendingState.collectedArgs, player));
    if ('error' in pick) return { success: false, error: pick.error };
    setOwnValue(pendingState.collectedArgs, selectionName, pick.value);
    pendingState.currentSelectionIndex++;

    return { success: true };
  }

  /**
   * Check if a pending action is complete (all selections processed).
   */
  isPendingActionComplete(action: ActionDefinition, pendingState: PendingActionState): boolean {
    return pendingState.currentSelectionIndex >= action.selections.length;
  }

  /**
   * Why a stale earlier pick or the action-level `validate` gate refuses a COMPLETE pending action, or
   * `null` when it may run. Runs nothing else: move enumeration asks this of a
   * pending action it assembled so it offers only moves `executePendingAction`
   * would accept.
   */
  pendingActionRefusal(
    action: ActionDefinition,
    player: Player,
    pendingState: PendingActionState
  ): string | null {
    if (!this.isPendingActionComplete(action, pendingState)) {
      return 'Action is not complete';
    }
    const args = this.resolveArgs(action, pendingState.collectedArgs, player);
    return this.stalePickRefusal(action, player, pendingState, args)
      ?? this.checkActionValidate(action, { game: this.game, player, args });
  }

  /**
   * Execute a completed pending action.
   *
   * The action-level `validate` gate applies here too, against the complete
   * submission just assembled.
   */
  executePendingAction(
    action: ActionDefinition,
    player: Player,
    pendingState: PendingActionState
  ): ActionResult {
    if (!this.isPendingActionComplete(action, pendingState)) {
      return { success: false, error: 'Action is not complete' };
    }

    const resolvedArgs = this.resolveArgs(action, pendingState.collectedArgs, player);

    const context: ActionContext = {
      game: this.game,
      player,
      args: resolvedArgs,
    };

    const refusal = this.stalePickRefusal(action, player, pendingState, resolvedArgs)
      ?? this.checkActionValidate(action, context);
    if (refusal) return { success: false, error: refusal };

    return this.runExecute(action, resolvedArgs, context);
  }

  private stalePickRefusal(
    action: ActionDefinition,
    player: Player,
    pendingState: PendingActionState,
    args: Record<string, unknown>
  ): string | null {
    for (const selection of action.selections) {
      if (!pendingState.stalePicks?.includes(selection.name)) continue;
      const result = this.validateSelection(selection, ownValue(args, selection.name), player, args, action.name);
      if (!result.valid) return result.errors.join('; ');
    }
    return null;
  }
}

