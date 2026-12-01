import { rulesErrorSentence, withDevDetail } from './rules-error.js';
import type { GameElement } from '../element/game-element.js';
import { forEachInSubtree, isElement } from '../element/game-element.js';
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
  RepeatConfig,
  PendingActionState,
  ConditionConfig,
  ConditionDetail,
  AnnotatedChoice,
  LabelledChoice,
  DisabledRule,
  UnavailableRule,
  OnSelectContext,
  FollowUpAction,
} from './types.js';
import { isDevMode, devWarn, isDevThrowEnabled } from '../../utils/dev.js';
import { Action, answersWithList } from './action-builder.js';
import { PlayerFacingError, NotSimulableError } from '../errors.js';
import { getActiveStep, getGateReasonForValue } from '../tutorial/gate.js';
import { findMatchingChoice, isSerializedElement, oneChoiceListRefusal, oneElementListRefusal, trySmartResolveChoice, valuesEqual } from './choice-matching.js';
import { numberRuleErrors } from './number-rules.js';
import { asElementRefs, formatRepeatCandidates } from '../element/pick-candidates.js';
import { namesNothing, seatIdOf } from '../element/seat-placeholders.js';
import { hidesFrom, NEUTRAL_DISABLED, seatText } from './seat-text.js';
import type { ChoiceWithRefs, WarningEntry } from '../../types/protocol.js';
import { textRuleErrors } from './text-rules.js';
import { actingFor, changing } from '../element/state-version.js';
import { reusedCandidates } from './choice-cache.js';
import { resolveMultiSelect, resolveOrderedList } from '../utils/resolve-multiselect.js';

// Re-export Action class from action-builder
export { Action };

/**
 * What a player reads when the value they submitted is no longer among a
 * selection's choices and the game wrote no `unavailable` sentence (#393).
 */
const NO_LONGER_AVAILABLE =
  'That choice is no longer available. Things changed while you were choosing, so please choose again.';

/**
 * Turn a throw out of game code that changes the game (`execute()`, and a
 * pick's `onSelect`, `onEach` and `until`) into a failure result: the shared
 * crash handling of {@link gameCodeThrew}, marked `partiallyApplied`, so the
 * runner knows the action may have applied part of its changes before it
 * stopped and rolls the game back (#44, #1142). A clean refusal carries no such
 * mark, because it mutated nothing. `where` names the hook in the log.
 */
export function failedExecute(actionName: string, error: unknown, where = `Action '${actionName}' execution`): ActionResult {
  return { ...gameCodeThrew(actionName, where, error), partiallyApplied: true };
}

/** A pick's `hook` threw: {@link failedExecute}, its log naming the hook and the pick (#1120). */
function pickHookThrew(action: ActionDefinition, hook: string, selection: Selection, error: unknown): ActionResult {
  return failedExecute(action.name, error, `${hook} of '${selection.name}' in action '${action.name}'`);
}

/** What one fed pick says: why it was refused, whether the game changed, and whether the rules crashed (#1141). */
type FedPick = { error?: string; applied: boolean; rulesError?: boolean };

/**
 * Turn a throw out of game code an action runs (`execute`, `onSelect`, a
 * repeat's `onEach` and `until`, #1120) into a failure result. The full error,
 * stack and all, is logged where the game runs and NOT put on the wire (#47). A
 * raw `TypeError: Cannot read properties of undefined (reading 'suit')`
 * reaching a player leaks implementation detail and tells them nothing they
 * can act on. A `PlayerFacingError` is a refusal, not a crash, and is not logged:
 * move listing tries every value through these hooks, so a log per refusal
 * floods it (#31, #1120). `where` names the hook in the log.
 */
export function gameCodeThrew(actionName: string, where: string, error: unknown): ActionResult {
  // #31: a game saying "I cannot resolve this from the information state I
  // have" is an expected answer inside a bot's redacted sandbox, not a crash.
  // Logging it printed a stack per rollout — measured at 198 MB in 15 seconds
  // on one game — for a search that was working as designed.
  if (error instanceof NotSimulableError) {
    return { success: false, error: error.message, notSimulable: true };
  }
  if (error instanceof PlayerFacingError) return { success: false, error: error.message };
  console.error(`[BoardSmith] ${where} failed:`, error);
  // WHERE THE SENTENCE WENT, said once and only where it is news (#191).
  //
  // A throw out of `execute` is one of two things and the log cannot tell them
  // apart, so it names the fork rather than guessing: an accidental `TypeError`
  // is a bug and its text must not reach a player, while "the hearth holds 3
  // logs and you offered 14" is a refusal the player can only discover by
  // trying, and a generic sentence is least useful for exactly that class.
  console.error(
    `[BoardSmith] The player is told a generic sentence instead of the one above. ` +
      `If that throw was a REFUSAL you wrote for them to read, throw a PlayerFacingError ` +
      `(or a subclass) -- its message travels verbatim. Anything else is replaced, so an ` +
      `accidental error cannot leak implementation detail to a player.`,
  );
  // The thrown text travels only in a positively-labelled dev/test environment,
  // where the reader is the author who needs it and there is no player to leak
  // to. In production it goes no further than the log above.
  return { success: false, error: withDevDetail(rulesErrorSentence(actionName), error), rulesError: true };
}

const ENGINE_ONLY_FLAGS = ['rulesError', 'partiallyApplied', 'notSimulable'] as const;

/**
 * Drop the flags only the engine may set from what `execute()` returned (#1016).
 * The type already forbids them; this catches plain JS and casts, so a game
 * cannot code its own refusal as a crash and change what a host decides.
 */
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

/**
 * Take what an action's `execute()` returned and make it mean what it says.
 *
 * `ActionResult` has two adjacent, equally plausible string fields, and only
 * one of them decides anything: `error` is the refusal, read by
 * `FlowEngine.resume` and by `GameRunner.performAction`, and `message` is a log
 * line. An action that refused with `message` therefore reported a SUCCESS that
 * happened to carry a sentence -- the flow advanced, the turn was consumed, and
 * the thing the rules refused to do was not done. Silently, and only in
 * production-shaped states (#90).
 *
 * So a `{ success: false }` with nothing readable in `error` is refused HERE,
 * where the author's return value crosses into the engine: the seated road
 * (`runExecute`) and the world's seatless one both call this. The
 * action still fails, which is what its author meant; what changes is that the
 * failure now carries the field everything downstream reads, and the author is
 * told at the log which field they wanted.
 *
 * An EMPTY `error` counts as none: `if (flowState.actionError)` is the test
 * downstream, and `''` fails it exactly as `undefined` does.
 *
 * Not `partiallyApplied`. The author believed they were refusing cleanly, and a clean
 * refusal mutated nothing, so there is nothing for the runner to roll back.
 */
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

  // The player is told the truth -- the rules said no -- without being handed
  // the author's mistake to read. In dev the author IS the reader, so the fix
  // travels with it. Same split as `failedExecute` above (#47).
  const refusal = `The "${actionName}" action was refused by the game's rules, and they did not say why.`;
  return {
    success: false,
    error: isDevThrowEnabled()
      ? `${refusal} (Return { success: false, error: 'why' } -- 'message' is only a log line.)`
      : refusal,
  };
}

/**
 * A labeled predicate threw./**
 * A labeled predicate threw. Distinct from "the predicate returned false",
 * which is a normal game state — this is a bug in the predicate itself.
 */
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

/**
 * Evaluate a labeled-predicate condition record, returning result and trace details.
 * All predicates are evaluated (AND semantics) and their results captured.
 *
 * A predicate that THROWS is not treated as a failed condition (#46). It is a
 * bug in game code, and reporting it as "condition false" makes the action
 * disappear from every player's list — the game may then deadlock or auto-skip
 * with nothing logged on the availability path at all. It throws
 * {@link ConditionEvaluationError} instead.
 *
 * Context-generic so it can be shared across action conditions, tutorial gates,
 * and advanceWhen predicates without duplicating the evaluation logic.
 *
 * @typeParam Ctx - The context object passed to each predicate (e.g. ActionContext, TutorialGateContext).
 * @param owner - What the condition belongs to, for the error message (e.g. `action 'draw'`).
 */
/** How many condition predicates are running, nested (#1532). */
let conditionDepth = 0;

/** Whether a `condition` predicate is running right now, which `game.stepOpenFor()` refuses (#1532). */
export function readingCondition(): boolean {
  return conditionDepth > 0;
}

/** The innermost action rule running: an `execute`, or one that works out an offer, which an execute may nest (#1550). */
let runningRule: 'execute' | 'offer' | undefined;

/** Run an action rule as `rule`, the innermost until it returns. */
function asRule<T>(rule: 'execute' | 'offer', run: () => T): T {
  const outer = runningRule;
  runningRule = rule;
  try {
    return run();
  } finally {
    runningRule = outer;
  }
}

/** Whether the innermost action rule running is an `execute`, the one place `game.stepOpenMs()` may be read (#1550). */
export function runningExecute(): boolean {
  return runningRule === 'execute' && !readingCondition();
}

/** Run an action's `execute`, where `game.stepOpenMs()` may be read (#1550). */
export function executing<T>(run: () => T): T {
  return asRule('execute', run);
}

/** Run rules that work out what a seat is offered (`disabled`, `validate`, candidates), where `game.stepOpenMs()` is refused (#1550). */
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
      // #19/#31: "I cannot answer this from the information state I have" is
      // not a crashing predicate — it is the honest answer inside a bot's
      // redacted search sandbox, where a withheld attribute has no value at
      // all. Blaming the author's predicate for it would send them looking for
      // a bug that is not there. It travels as itself, and enumeration drops
      // the action.
      if (error instanceof NotSimulableError) throw error;
      throw new ConditionEvaluationError(label, owner, error);
    } finally {
      conditionDepth--;
    }
    // The trace keeps the RAW return value, not the coerced boolean, so a
    // designer reading it sees what was actually measured (a count, a name).
    const passed = Boolean(value);
    details.push({ label, value, passed });
    if (!passed) allPassed = false;
  }

  return { passed: allPassed, details };
}

/**
 * Evaluate a condition config and return whether it passes.
 *
 * Throws {@link ConditionEvaluationError} if a predicate crashes — see
 * {@link evaluateConditionWithTrace}.
 */
export function evaluateCondition(
  condition: ConditionConfig,
  context: ActionContext,
  owner = 'this condition'
): boolean {
  return evaluateConditionWithTrace(condition, context, owner).passed;
}

/**
 * Turn a `validate` callback's return value into "no error" or an error string.
 *
 * Both validate hooks — the per-selection one and the action-level one — share
 * ONE contract: `true` passes, `false` fails generically, a string fails with
 * that message. Nothing else is legal, and the reason is the trap this function
 * exists to kill: an object like `{ valid: true }` is truthy but not `true`, so
 * a bare `result !== true` test rejects the very case the author meant to
 * allow — the passing case fails, quietly, blaming the player's choice.
 *
 * So an unrecognized return is treated as a programming error and SAID so: the
 * action is still refused (never silently allowed), and the message states the
 * real contract instead of blaming the player's input.
 *
 * @param result - Whatever the callback returned
 * @param what - Human-readable identification of the callback, for the message
 * @param genericFailure - Message to use for a bare `false`
 * @param handedHidden - The callback was handed a card the player cannot see, so its message is not shown (#1293)
 * @returns The error string, or `null` when the value passes
 */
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

/** Compact, safe rendering of an unexpected validate return for the message. */
function describeValidateReturn(result: unknown): string {
  if (result === null) return 'null';
  if (result === undefined) return 'undefined (no return value?)';
  if (typeof result === 'object') {
    const keys = Object.keys(result as object);
    return `an object${keys.length ? ` with keys: ${keys.join(', ')}` : ''}`;
  }
  return `a ${typeof result}`;
}

/** One candidate of a selection: the value it delivers, and the label a `{ value, label }` choice brought. */
interface Candidate {
  value: unknown;
  label?: string;
}

/**
 * One `chooseFrom` choice as the candidate it offers (#509).
 *
 * A choice is a value, or the labelled shape `{ value, label? }`: a plain
 * object whose only keys are `value` and an optional string `label`. Only that
 * shape is read; any other object, such as `{ value: 'go', cost: 3 }`, is a
 * value in its own right and is offered whole. `ChoiceValue` in types.ts is the
 * same rule for the compiler, so what an author is told a callback receives is
 * what it receives.
 */
function asCandidate(choice: unknown): Candidate {
  if (!isLabelledChoice(choice)) return { value: choice };
  return choice.label === undefined ? { value: choice.value } : { value: choice.value, label: choice.label };
}

/** A plain object (not an array, element or other class instance) whose only keys are `value` and a string `label`. */
function isLabelledChoice(choice: unknown): choice is LabelledChoice<unknown> {
  if (choice === null || typeof choice !== 'object') return false;
  const proto = Object.getPrototypeOf(choice);
  if (proto !== Object.prototype && proto !== null) return false;
  const obj = choice as Record<string, unknown>;
  return 'value' in obj
    && Object.keys(obj).every((key) => key === 'value' || key === 'label')
    && (obj.label === undefined || typeof obj.label === 'string');
}

/**
 * How a choice submission's COUNT is out of bounds, or nothing when it is not.
 *
 * One function because a `multiSelect` set and an `orderedList` sequence (#249)
 * bound their count identically and differ only in what they count: distinct
 * identities for one, entries for the other. Two copies of the sentence is how
 * the player would end up reading two different ones for the same mistake.
 */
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

/**
 * Handles validation, argument resolution, and execution of player actions.
 *
 * ActionExecutor is an internal class used by the game session to process
 * incoming action requests. It resolves serialized arguments (element IDs,
 * player indices) to actual game objects before calling action handlers.
 *
 * Most game developers won't interact with ActionExecutor directly - instead
 * use the {@link Action} builder to define actions and the game session's
 * `sendAction` to execute them.
 *
 * Key responsibilities:
 * - Resolving element IDs to GameElement objects
 * - Validating selections against available choices
 * - Checking action availability (conditions and selection paths)
 * - Executing action handlers with resolved arguments
 * - Supporting repeating selections and pending action state
 */
/** How an action is being taken, when it is not an ordinary offered action. */
export interface PerformOptions {
  /**
   * The acting seat's held follow-up, when the action is it: its condition is
   * not checked, since the chain offers it, not the condition, and its args
   * are bound over what the client sent (#662). Only the flow engine passes
   * this, for the seat that owns the follow-up.
   */
  followUp?: FollowUpAction;
  /**
   * Called once the checks accept the submission, with the args `execute`
   * receives, before `onSelect` or `execute` changes the game: how a host
   * records the move that ran without checking it a second time (#1128). Not
   * called for an action with a repeating selection, whose picks change the
   * game while they are checked.
   */
  onAccepted?: AcceptedArgs;
}

/** Receives a submission's args once the action's checks accept them. */
export type AcceptedArgs = (args: Record<string, unknown>) => void;

/**
 * One submitted `chooseFrom` item resolved against its candidates. A candidate
 * the player cannot see is named only by its id, never by its name, which the
 * player was never sent (#715).
 */
function choiceItemResolver(
  candidates: readonly Candidate[],
  player: Player,
  game: Game,
): (item: unknown) => unknown {
  const named = nameableBy(candidates, player);
  // A value holding elements was sent with each as `{ id, className }`, in the seat's ids (#1793).
  const holding = candidates.flatMap((c) => {
    const refs = isElement(c.value) ? c.value : asElementRefs(c.value, (element) => seatIdOf(element, player.seat));
    return refs === c.value ? [] : [{ refs, value: c.value }];
  });
  return (item) => {
    const held = holding.find((c) => valuesEqual(c.refs, item));
    if (held) return held.value;
    if (isSerializedElement(item)) {
      // A plain data choice may carry `id` and `className` too: one equal to it is that choice, not an element (#774).
      const data = named.find((c) => !isElement(c.value) && valuesEqual(c.value, item));
      return data ? data.value : game.getElementById((item as { id: number }).id) ?? item;
    }
    const match = findMatchingChoice(item, named);
    return match === undefined ? item : match.value;
  };
}

/** The candidates a player may name by shorthand: all but those that are or hold one it cannot see (#715, #1793). */
function nameableBy<C extends { value: unknown }>(candidates: readonly C[], player: Player): C[] {
  return candidates.filter((c) => !hidesFrom(player.seat, c.value));
}

/**
 * The offered `chooseFrom` choice a resolved value names. A hidden candidate
 * arrives only as the value its refs resolved to, so it matches that value
 * and never a name or partial object (#715, #1793).
 */
function offeredChoice<C extends { value: unknown }>(value: unknown, choices: readonly C[], player: Player): C | undefined {
  return findMatchingChoice(value, hidesFrom(player.seat, value) ? choices : nameableBy(choices, player));
}

export class ActionExecutor {
  private game: Game;

  constructor(game: Game) {
    this.game = game;
  }

  /**
   * Create the restricted OnSelectContext for onSelect/onCancel callbacks.
   * Only exposes animate() without the callback parameter.
   * @internal
   */
  createOnSelectContext(): OnSelectContext {
    const game = this.game;
    return {
      animate(type: string, data?: Record<string, unknown>): void {
        game.animate(type, data ?? {});
      },
    };
  }

  /**
   * Resolve serialized args (player indices, element IDs) to actual objects.
   * This is needed because network-serialized args use indices/IDs instead of objects.
   *
   * @param action The action definition
   * @param args The raw args from the client
   * @param player Optional player for context-dependent choice resolution
   * @param reading The game elements are looked up in and `choices` callbacks
   *   see, when it must not be the live one. One caller: a world's read of a
   *   draft (a quote, a re-asked pick), which hands over its read-only
   *   projection so the elements it resolves cannot be written through
   *   (ShufflewickPub #384, #418). Everything else passes nothing and gets the
   *   live game.
   * @param checkPick Run on each pick as it resolves, with the picks before it,
   *   before any later pick is resolved against it; it throws to refuse it. A
   *   read refuses a pick it could not offer, so no later pick's callback is
   *   handed one (#1223, #1293).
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
    // What a check sees: the picks before, resolved, never a later one as sent.
    const before: Record<string, unknown> = { ...nonPicks };

    // Each selection's value, with the selections before it already resolved
    // in view, so a `choices` callback that reads an earlier pick sees what it
    // named. A skipped optional pick is ABSENT (#627): a whole submission may
    // send it as `null`, but every callback and `execute` see it the way a
    // player's skipped step leaves it, with no key at all.
    for (const selection of action.selections) {
      const value = args[selection.name];
      if (value === null) delete resolved[selection.name];
      if (value === undefined || value === null) continue;
      const pick = this.resolveOne(selection, value, player, resolved, game);
      checkPick?.(selection, pick, { ...before });
      resolved[selection.name] = pick;
      before[selection.name] = pick;
    }

    return resolved;
  }

  /** `args`' keys that name no pick, each serialized element among them resolved to its element. */
  private resolveNonPickArgs(action: ActionDefinition, args: Record<string, unknown>, game: Game): Record<string, unknown> {
    const resolved: Record<string, unknown> = {};
    const selectionNames = new Set(action.selections.map(s => s.name));
    // Resolve non-selection args that unambiguously represent element
    // references. This handles followUp args like { roomId: { id: 145, className: 'Room' } }.
    // Bare numbers are NEVER coerced here -- a non-selection arg was never declared
    // element-typed by the developer, so a plain number that happens to collide with a
    // live element's id must survive as a number (ENG-05: ambiguous, corruption-prone
    // auto-coercion). Only genuine {id, className}-shaped serialized-element objects
    // (isSerializedElement) are resolved.
    for (const [key, value] of Object.entries(args)) {
      if (selectionNames.has(key)) continue;
      resolved[key] = value;
      if (!isSerializedElement(value)) continue;

      // className is part of the contract, not just a shape discriminator: if
      // the id points at an element of a different class than the caller
      // claimed, resolving by id alone would hand the handler a wrong-class
      // element (the corruption class ENG-05 removed, one step removed). On
      // mismatch, leave the arg unresolved so it fails loudly downstream. A
      // flow marker that does not resolve throws on restore instead (relinkFlowValue, flow/engine.ts).
      const serialized = value as { id: number; className: string };
      const element = game.getElementById(serialized.id);
      if (element && element.constructor.name === serialized.className) {
        resolved[key] = element;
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

  /**
   * What one submitted value of a selection names, as the game's callbacks
   * receive it: an element id or `{ id }` becomes the element, and a
   * `chooseFrom` value sent as an element id, a display string or a label
   * becomes the choice value it names -- item by item for a multiSelect or an
   * orderedList, and judged against the choices `args` (the picks before it)
   * produce. A value that names nothing is returned as sent, for
   * `matchOffered` to refuse.
   *
   * The one resolver: a whole submission (`resolveArgs`), a selection step and
   * a repeating pick all call it, so a pick means the same thing on every path
   * (#507). Raw ids and display text must never reach `onSelect` or `execute`.
   *
   * Smart choice resolution needs the player the choices are built for, so
   * without one a choice value is left as sent. A caller that already holds
   * this pick's candidates passes them as `candidates`, so the `choices`
   * callback is not run a second time for the same pick.
   */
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
        // A repeating chooseElement's picks: one element per pick, in the
        // order they were made (#325). Any other array is left as sent, for
        // validateSelection to refuse.
        if (Array.isArray(value)) {
          return this.isRepeatingSelection(selection) ? value.map(v => this.resolveElementItem(v, game)) : value;
        }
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

  /** A `chooseFrom` value resolved as {@link resolveOne} describes. */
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
    // Only a multiSelect or an orderedList is resolved per item, so a single
    // choice whose VALUE is itself an array is never taken apart.
    const perItem = Array.isArray(value) && (selection.multiSelect !== undefined || selection.orderedList !== undefined);
    return perItem ? value.map(resolveItem) : resolveItem(value);
  }

  /**
   * An element reference (an id, or an object with a numeric `id`) resolved to
   * its element. A seat's placeholder ids were read into real ids where the
   * seat's submission entered (`picksFromSeat`, #715). A reference that names
   * nothing is KEPT as its id, not dropped, so the pick is refused with an
   * actionable error instead of vanishing, and `unavailable` is handed the id.
   */
  private resolveElementItem(item: unknown, game: Game): unknown {
    if (typeof item === 'number') return game.getElementById(item) ?? item;
    if (this.looksLikeSerializedElement(item)) {
      const id = (item as { id: number }).id;
      return game.getElementById(id) ?? id;
    }
    return item;
  }

  /**
   * Check if a value looks like a serialized element (has numeric id property).
   * This is a looser check than isSerializedElement - used for followUp args
   * which may not have className but still represent elements.
   */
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
   *   are annotated with a gate reason. Pass `undefined` for internal calls
   *   that should not trigger tutorial gating (e.g. debug traces). A caller
   *   that only maps a value onto a choice wants `candidatesOf`, which judges
   *   nothing (#364).
   */
  getChoices(
    selection: Selection,
    player: Player,
    args: Record<string, unknown>,
    actionName?: string,
    /**
     * The game the CANDIDATE CALLBACKS see, when it must not be the live one.
     *
     * One caller: a world's offer, which runs these callbacks to describe what
     * a seat may do and hands over a read-only projection because an offer sits
     * on a path with no rollback and no checkpoint -- a `choices` or `elements`
     * callback that wrote there reached every watcher's frame and was reverted
     * at the next hibernation with nobody told (ShufflewickPub #384).
     *
     * Everything else passes nothing and gets the live game, so enumeration and
     * enforcement are still one function evaluated one way.
     */
    reading?: Game,
  ): AnnotatedChoice<unknown>[] {
    const context: ActionContext = {
      game: reading ?? this.game,
      player,
      args,
    };

    // Resolve the active tutorial step once per getChoices call (O(1) map lookup).
    // Only done when actionName is provided so internal / non-gated callers
    // (resolveArgs, traceActionAvailability) pay zero cost.
    const tutorialStep = actionName !== undefined
      ? getActiveStep(this.game, player.seat)
      : null;

    // Each candidate annotated with why it is not selectable, or `false`.
    // `prepare` runs once for this evaluation, never per candidate and never
    // kept past it (#334), so every `disabled` call shares its result and a
    // later evaluation sees the game as it is then.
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
      // OR-in gate reason: only when no game-defined reason already applies.
      if (tutorialStep && gameDisabled === false) {
        const gateReason = getGateReasonForValue(tutorialStep, actionName!, candidate.value, selection.name);
        if (gateReason) return { ...candidate, disabled: gateReason };
      }
      return { ...candidate, disabled: gameDisabled };
    });
  }

  /**
   * A selection's candidates, UNJUDGED: the values `choices` (after `filterBy`)
   * or the element options produce, with no `disabled` rule, `prepare` or
   * tutorial gate run. What `getChoices` annotates, and all that mapping a
   * submitted value onto a choice needs (#364): resolving an id or a display
   * string must not pay for a verdict on every candidate.
   *
   * A `{ value, label }` choice is read HERE and nowhere else (#509): its
   * candidate is its value, carrying its label. Every later reader -- the
   * `disabled` rule, the wire, validation, `execute` -- sees the value.
   */
  private candidatesOf(selection: Selection, context: ActionContext): Candidate[] {
    return offering(() => {
      if (selection.type === 'choice') return this.choiceItemsOf(selection as ChoiceSelection, context).map(asCandidate);
      return this.elementCandidatesOf(selection, context).map((value) => ({ value }));
    });
  }

  /** A choice selection's `choices`, after `filterBy`, as the game wrote them. */
  private choiceItemsOf(choiceSel: ChoiceSelection, context: ActionContext): unknown[] {
    const { choices: listed } = choiceSel;
    let choices = typeof listed === 'function'
      ? this.reused(choiceSel, context, listed)
      : [...listed];

    // Apply filterBy if present and the dependent selection has a value
    if (choiceSel.filterBy) {
      const { key, selectionName } = choiceSel.filterBy;
      const previousValue = context.args[selectionName];

      if (previousValue !== undefined) {
        // Extract the filter value from the previous selection
        // For elements, use .id as fallback if the key doesn't exist
        let filterValue: unknown;
        if (typeof previousValue === 'object' && previousValue !== null) {
          const prevObj = previousValue as Record<string, unknown>;
          // Try the key first, then fall back to 'id' (for element selections)
          filterValue = prevObj[key] !== undefined ? prevObj[key] : prevObj['id'];
        } else {
          filterValue = previousValue;
        }

        // Filter choices where choice[key] matches the filter value
        choices = choices.filter((choice) => {
          if (typeof choice === 'object' && choice !== null) {
            return (choice as Record<string, unknown>)[key] === filterValue;
          }
          return choice === filterValue;
        });
      }
    }

    return choices;
  }

  /** An element selection's candidates, or none for a selection without a list (text, number). */
  private elementCandidatesOf(selection: Selection, context: ActionContext): GameElement[] {
    if (selection.type === 'elements') {
      const { elements } = selection as ElementsSelection;
      return typeof elements === 'function' ? this.reused(selection, context, elements) : [...elements];
    }
    if (selection.type !== 'element') return [];
    const elementSel = selection as ElementSelection;
    // Precomputed candidates (chooseElement's `elements`)
    const { elements } = elementSel;
    if (elements) {
      return typeof elements === 'function' ? this.reused(selection, context, elements) : [...elements];
    }
    return this.reused(selection, context, (reading) => this.boardElementsOf(elementSel, reading));
  }

  /**
   * A candidate callback's answer, reused while the game's state stands still
   * (#631, `choice-cache.ts`). Only the live game's answers are kept: a
   * world's read-only projection is asked afresh.
   */
  private reused<T>(selection: Selection, context: ActionContext, workOut: (context: ActionContext) => T[]): T[] {
    return context.game === this.game ? reusedCandidates(selection, context, workOut) : workOut(context);
  }

  /** A chooseElement's candidates from its `from`/`elementClass`/`filter` search of the board. */
  private boardElementsOf(elementSel: ElementSelection, context: ActionContext): GameElement[] {
    const from =
      typeof elementSel.from === 'function'
        ? elementSel.from(context)
        : elementSel.from ?? context.game;

    // DEV: Check if 'from' is an ElementCollection (likely a bug in action definition)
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

  /**
   * Detect duplicate items in a multiSelect elements submission (WR-04). A
   * client must not be able to satisfy "choose N" by repeating one element.
   *
   * Items are keyed by element id — so a raw ID and its resolved element
   * count as the same item — which is sound here because GameElement ids are
   * globally unique. Non-element values fall back to JSON keying, matching
   * valuesEqual's object-equality semantics. Choice submissions use
   * hasDuplicateChoiceItems instead: choice values may legitimately repeat
   * in the choices list, and plain objects sharing an `id` field are not
   * elements (WR-07).
   */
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

  /**
   * Detect duplicate items in a multiSelect chooseFrom submission,
   * multiplicity-aware against the choices list (WR-04, WR-07).
   *
   * Values ARE the identity in the wire protocol — there is no per-instance
   * id for scalar choices — so when the choices list legitimately offers the
   * same value more than once (e.g. a hand holding two coppers), submitting
   * that many copies is the only possible encoding of "select both copies"
   * and must be accepted. Each submitted item is therefore assigned to a
   * distinct choice slot: an item is a duplicate only when every choice it
   * identifies (by valuesEqual, or by smart resolution for raw IDs / display
   * strings) has already been claimed by an earlier item.
   *
   * Items matching no choice at all, or only disabled ones, are ignored
   * here — the per-item validation loop already rejects them. A disabled
   * copy is a slot no item may claim (#1561).
   */
  private hasDuplicateChoiceItems(items: unknown[], choices: AnnotatedChoice<unknown>[]): boolean {
    const claimed = new Array<boolean>(choices.length).fill(false);
    for (const item of items) {
      let matching: number[] = [];
      for (let i = 0; i < choices.length; i++) {
        if (valuesEqual(choices[i].value, item)) matching.push(i);
      }
      if (matching.length === 0) {
        // Raw element ID / display string: resolve to the canonical choice
        // value first, then claim by that identity.
        const smartMatch = trySmartResolveChoice(item, choices);
        if (!smartMatch) continue; // invalid item — per-item validation rejects it
        matching = [];
        for (let i = 0; i < choices.length; i++) {
          if (valuesEqual(choices[i].value, smartMatch.value)) matching.push(i);
        }
      }
      matching = matching.filter(i => choices[i].disabled === false);
      if (matching.length === 0) continue; // every copy disabled — per-item validation rejects it
      const free = matching.find(i => !claimed[i]);
      if (free === undefined) return true; // more copies than the choices offer
      claimed[free] = true;
    }
    return false;
  }

  /**
   * Format valid choices for error messages
   */
  private formatValidChoices(choices: AnnotatedChoice<unknown>[]): string {
    const maxShow = 5;
    const formatted = choices.slice(0, maxShow).map(choice => {
      if (choice.label !== undefined) return choice.label;
      const actual = choice.value;
      if (isElement(actual)) return knownName(actual) ?? `(id: ${actual.id})`;
      if (actual && typeof actual === 'object') {
        const obj = actual as Record<string, unknown>;
        // Try to get a readable representation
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

    // Check if value is in valid choices (for choice/element)
    if (selection.type === 'choice' || selection.type === 'element') {
      const choices = this.getChoices(selection, player, args, actionName);

      // A single `element` selection is never multiSelect, so an array is
      // never a valid submission shape for it (WR-08): it would otherwise reach
      // execute() untouched.
      const elementRefusal = selection.type === 'element'
        ? oneElementListRefusal(selection.name, value)
        : undefined;
      if (elementRefusal) return { valid: false, errors: [elementRefusal] };
      // A multiSelect or ordered list is checked item by item. Any other
      // chooseFrom takes one choice, which may itself be an array (#660); the
      // action controller applies the same rule through the same helper (#661).
      const takesItems = selection.type === 'choice'
        && (selection.multiSelect !== undefined || selection.orderedList !== undefined);
      const listRefusal = selection.type === 'choice' && !takesItems
        ? oneChoiceListRefusal(selection.name, value, choices)
        : undefined;
      if (listRefusal) return { valid: false, errors: [listRefusal] };
      // A list's length is judged before its entries, so an over-long one costs no matching (#776).
      const orderedList = selection.type === 'choice' ? resolveOrderedList(selection, context) : undefined;
      const multiSelectConfig = selection.type === 'choice' && orderedList === undefined
        ? resolveMultiSelect(selection, context)
        : undefined;
      const listBounds = orderedList ?? multiSelectConfig;
      if (listBounds !== undefined && Array.isArray(value)) {
        const lengthErrors = countErrors('choice', selection.name, value.length, listBounds.min, listBounds.max);
        if (lengthErrors.length > 0) return { valid: false, errors: lengthErrors };
      }
      for (const item of Array.isArray(value) && takesItems ? value : [value]) {
        const offered = this.matchOffered(selection, item, choices, context, actionName);
        if ('refusal' in offered) errors.push(offered.refusal);
      }

      // A list selection takes an array (ENG-04/F6): unlike the elements
      // branch, a bare choice is not a shorthand for a multiSelect or list.
      if (selection.type === 'choice') {
        // AN ORDERED LIST IS DEDUPED NOT AT ALL (#249). Its bounds (checked
        // above) count ENTRIES, so a repeat satisfies `min` and fills a slot
        // under `max`; every occurrence was already checked against `choices` by
        // the per-item loop above, which is the guarantee that makes repetition
        // safe to allow. The two configs are mutually exclusive (the builder
        // refuses both), so the set rules below are skipped when this one
        // applies -- while everything AFTER this block (the selection's own
        // `validate`, the type-specific rules) still runs for both.
        if (orderedList !== undefined && !Array.isArray(value)) {
          errors.push(
            `Selection "${selection.name}" is an ordered list and expected an array, got a single ${typeof value}. Send an array.`
          );
        }

        if (multiSelectConfig !== undefined) {
          if (!Array.isArray(value)) {
            errors.push(`Selection "${selection.name}" is multi-select and expected an array, got a single ${typeof value}. Send an array.`);
          } else {
            // Reject duplicates (WR-04), so repeated items cannot
            // satisfy the min bound. Multiplicity-aware
            // (WR-07): a value duplicated in the choices list may be
            // submitted that many times.
            if (this.hasDuplicateChoiceItems(value, choices)) {
              errors.push(`Selection "${selection.name}" contains duplicate choices`);
            }
          }
        }
      }
    }

    // Validate elements selection (new "pit of success" type)
    // After resolveArgs, values are GameElement objects (not raw IDs)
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
        // Multi-select: array of elements or IDs
        for (const v of value) {
          const error = validateElement(v);
          if (error) errors.push(error);
        }
      } else {
        // Single selection
        const error = validateElement(value);
        if (error) errors.push(error);
      }

      // Enforce multiSelect min/max bounds on the submitted count.
      // multiSelect can be a number (max, with implicit min 1), a { min, max }
      // config, or a function returning either. Mirror pick-handler.ts resolution.
      const multiSelectConfig = resolveMultiSelect(selection, context);
      if (multiSelectConfig !== undefined) {
        if (!Array.isArray(value)) {
          // Never print the value: it is already a resolved element, and its attributes may be hidden from this player.
          errors.push(`Selection "${selection.name}" takes a list of elements; got a single element. Send an array, such as [id].`);
        } else {
          // Reject duplicates before the count check (WR-04): repeated
          // elements (or repeated IDs of the same element) must not satisfy
          // the min bound.
          if (this.hasDuplicateElementItems(value)) {
            errors.push(`Selection "${selection.name}" contains duplicate elements`);
          }
          errors.push(...countErrors('element', selection.name, value.length, multiSelectConfig.min, multiSelectConfig.max));
        }
      }
    }

    // Type-specific validation
    switch (selection.type) {
      case 'text': {
        // The bounds live in `text-rules.ts` because the Action Panel and a
        // custom UI's `fill` apply the same ones before submitting (#229, #1057).
        errors.push(...textRuleErrors(selection.name, value, selection as TextSelection));
        break;
      }

      case 'number': {
        // The bounds live in `number-rules.ts` for the same reason (#237, #1057).
        errors.push(...numberRuleErrors(selection.name, value, selection as NumberSelection));
        break;
      }
    }

    // Custom validation
    if (selection.validate && errors.length === 0) {
      // Cast value since we've already validated the type above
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

    // One sentence per refusal: a multiSelect with three stale values is one
    // stale pick to the player, not the same sentence three times.
    const refusals = [...new Set(errors)];
    return {
      valid: refusals.length === 0,
      errors: refusals,
    };
  }

  /**
   * The offered choice a submitted value names, or the sentence the player is
   * told when they cannot have it: the selection's `unavailable` sentence (or
   * the standard one) when nothing on offer matches, and the `disabled` or
   * tutorial-gate reason when the match is not selectable.
   *
   * A choice is matched exactly first, then by shorthand (an element id, a
   * display string, a label); an element by its id. `choices` is the
   * selection's `getChoices` for this pick, with the action's name so the
   * tutorial gate is in them.
   *
   * The one membership rule: `validateSelection` (every selection of a whole
   * submission, and each selection step) and `processRepeatingStep` all ask
   * it, so no path can accept what another refuses (#507).
   */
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

  /** The element choice a submitted element, id or `{ id }` names. */
  private offeredElement(value: unknown, choices: AnnotatedChoice<unknown>[]): AnnotatedChoice<unknown> | undefined {
    const id = typeof value === 'number'
      ? value
      : this.looksLikeSerializedElement(value) ? (value as { id: number }).id : undefined;
    if (id === undefined) return undefined;
    return choices.find((c) => isElement(c.value) && c.value.id === id);
  }

  /** Why a value matched nothing on offer, for the dev log. */
  private notOfferedDetail(
    selection: Selection,
    value: unknown,
    choices: AnnotatedChoice<unknown>[],
  ): string {
    if (selection.type === 'choice') {
      return `Invalid selection for "${selection.name}": ${JSON.stringify(value)}. Valid choices: ${this.formatValidChoices(choices)}`;
    }
    // An id that names no element at all is "not found"; one that names an
    // element not on offer is "not valid". The player is told the same thing.
    if (typeof value === 'number' && !this.game.getElementById(value)) {
      return `Element ID ${value} not found for "${selection.name}".`;
    }
    return `Invalid selection for "${selection.name}": ${this.describeSubmittedElement(value)}. Valid elements: ${this.formatValidChoices(choices)}`;
  }

  /**
   * What the player is told when a value they submitted is no longer among the
   * selection's choices (#393).
   *
   * In a world this is routine -- another seat took the offer, a second tab
   * acted first -- so it is not the engine's text, which names raw values and
   * lists the valid ones. It is the selection's own `unavailable` sentence when
   * the game wrote one, and a plain one that says what to do otherwise. The
   * engine's `detail` goes to the dev log, where the author reads it, except
   * on the bot's search copy, whose picks are speculative (#1809).
   */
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
    if (isDevThrowEnabled() && !this.game._ctx._searchCopy) {
      console.warn(`[BoardSmith] ${detail} The player was told: "${message}"`);
    }
    return message;
  }

  /** The game's own `unavailable` sentence, refused loudly when it is not one. */
  private gameUnavailableSentence(
    selection: Pick<Selection, 'name'> & UnavailableRule,
    value: unknown,
    context: ActionContext,
    actionName: string | undefined,
  ): string {
    // A card the seat cannot see is handed as the id the seat knows it by, so the sentence cannot name it (#1205);
    // an id the seat may no longer make, as nothing (#1293).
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

  /** An element submission, for the dev log: its name and id, or what was sent. */
  private describeSubmittedElement(value: unknown): string {
    if (isElement(value)) return `${knownName(value) ?? value.constructor.name} (id: ${value.id})`;
    return JSON.stringify(value);
  }

  /**
   * Run the action-level `validate` gate, if the action declares one.
   *
   * Shared by BOTH paths into `execute` — the one-shot `executeAction` (via
   * `validateAction`) and the incremental `executePendingAction` the interactive
   * UI drives. A gate that holds on only one of them is worse than no gate: it
   * would pass every test written against `performAction` and let the same
   * submission through the moment a player clicked their way to it instead.
   *
   * @returns The refusal message, or `null` when the action may proceed
   */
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
   * Validate all arguments for an action. A repeating selection's picks are
   * not made here, since their `onEach` changes the game: `acceptsSubmission`
   * (utils/enumerate-moves) judges those on a copy (#1101).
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

  /**
   * A whole submission resolved and checked one pick at a time, stopping at
   * the first refusal, as a player's own steps are (#772): a pick's callbacks
   * see only earlier picks that were resolved and offered, never one as sent.
   * Returns the resolved args `execute` receives, or why the submission was refused.
   */
  private checkSubmission(
    action: ActionDefinition,
    player: Player,
    args: Record<string, unknown>,
    options?: PerformOptions,
  ): { args: Record<string, unknown> } | { error: string } {
    // A held follow-up's args over the client's.
    args = { ...args, ...options?.followUp?.args };
    // A follow-up is offered by the chain, not its condition. The condition
    // sees no picks, as availability and each pick-by-pick step see it.
    const resolved = this.resolveNonPickArgs(action, args, this.game);
    if (!options?.followUp && action.condition && !evaluateCondition(action.condition, { game: this.game, player, args: { ...resolved } }, `action '${action.name}'`)) {
      return { error: 'Action is not available' };
    }

    for (const selection of action.selections) {
      const value = args[selection.name];
      // null = explicitly skipped (from direct API/bot calls); a skipped pick is
      // absent from what callbacks see (#627).
      if (value === undefined || value === null) {
        if (!selection.optional) return { error: `Missing required selection: ${selection.name}` };
        continue;
      }
      const pick = this.checkPick(action, selection, value, player, resolved);
      if ('error' in pick) return pick;
      resolved[selection.name] = pick.value;
    }

    // Whole-action gate, LAST: every selection is present and individually
    // valid by now, so a cross-selection rule can be stated once, in one place.
    const error = this.checkActionValidate(action, { game: this.game, player, args: resolved });
    return error ? { error } : { args: resolved };
  }

  /**
   * One submitted pick resolved with the picks before it in view and checked
   * against what is offered: the check a selection step and a whole
   * submission share (#507, #772).
   */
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

    // A repeating selection is a protocol, not a value: each pick is checked
    // against the choices the previous pick's onEach left, runs onEach, and is
    // tested against `until`. That protocol lives in processRepeatingStep, so a
    // whole submission runs the same selection steps a player's picks do
    // (#325) rather than a second, repeat-blind validation.
    if (this.hasRepeatingSelections(action)) {
      return this.executeThroughSelectionSteps(action, player, args, options);
    }

    const checked = this.checkSubmission(action, player, args, options);
    if ('error' in checked) return { success: false, error: checked.error };
    const resolvedArgs = checked.args;
    options?.onAccepted?.(resolvedArgs);

    // Fire onSelect for each selection that has it (before execute).
    // A throwing onSelect must ABORT the action (fail loud): fire onCancel for
    // any selections whose onSelect already ran, then return failure WITHOUT
    // committing the action via execute().
    const onSelectCtx = this.createOnSelectContext();
    const firedSelections: Selection[] = [];
    for (const selection of action.selections) {
      if (selection.onSelect && resolvedArgs[selection.name] != null) {
        try {
          actingFor(this.game._ctx, player.seat, () => (selection.onSelect as (value: unknown, ctx: OnSelectContext) => void)(resolvedArgs[selection.name], onSelectCtx));
          firedSelections.push(selection);
        } catch (error) {
          // Compensate: run onCancel for selections whose onSelect already fired.
          for (const fired of firedSelections) {
            if (fired.onCancel) {
              try {
                changing(this.game._ctx, () => fired.onCancel!(onSelectCtx));
              } catch (cancelError) {
                console.error(`[BoardSmith] onCancel for '${fired.name}' threw during abort:`, cancelError);
              }
            }
          }
          return pickHookThrew(action, 'onSelect', selection, error);
        }
      }
    }

    const context: ActionContext = {
      game: this.game,
      player,
      args: resolvedArgs,
    };

    return this.runExecute(action, resolvedArgs, context);
  }

  /** Run an action's `execute`, the one place it is called, as game code that changes the game (#631). */
  private runExecute(action: ActionDefinition, args: Record<string, unknown>, context: ActionContext): ActionResult {
    try {
      const result = executing(() => actingFor(this.game._ctx, context.player.seat, () => action.execute(args, context)));
      return result ? acceptExecuteResult(action.name, result) : { success: true };
    } catch (error) {
      return failedExecute(action.name, error);
    }
  }

  /**
   * Execute a whole submission of an action that has a repeating selection by
   * feeding it through the selection steps, one value at a time (#325).
   *
   * A repeating selection's value is its picks as an array, in the order they
   * were made, ending with the pick that ends the repeat: exactly what
   * `execute` receives when a player makes the picks one by one. Each pick goes
   * through `processRepeatingStep`, so `onEach` runs for it and the next pick is
   * checked against the choices that left. Every other selection goes through
   * `processSelectionStep`, as it does for a player.
   *
   * `onEach` changes the game while the picks are still being checked, so a
   * submission refused after it ran is marked `partiallyApplied` and the runner
   * rolls the game back.
   */
  private executeThroughSelectionSteps(
    action: ActionDefinition,
    player: Player,
    args: Record<string, unknown>,
    options?: PerformOptions,
  ): ActionResult {
    const fed = this.feedThroughSelectionSteps(action, player, args, options);
    if ('error' in fed) {
      return { success: false, error: fed.error, rulesError: fed.rulesError, ...(fed.applied && { partiallyApplied: true }) };
    }
    const result = this.executePendingAction(action, player, fed.pendingState);
    return !result.success && fed.applied ? { ...result, partiallyApplied: true } : result;
  }

  /**
   * A whole submission's picks made through the selection steps, as
   * {@link executeThroughSelectionSteps} makes them before `execute`: the
   * pending action they complete, or why they were refused. `applied` says
   * whether a callback that can change the game (`onSelect`, `onEach`) ran, so
   * the game is not as it was. Ask {@link pendingActionRefusal} of the pending
   * action for the action-level gate.
   */
  feedThroughSelectionSteps(
    action: ActionDefinition,
    player: Player,
    args: Record<string, unknown>,
    options?: PerformOptions,
  ): { pendingState: PendingActionState; applied: boolean } | { error: string; applied: boolean; rulesError?: boolean } {
    // The condition first, with no picks, as the offer checks it; the picks are checked one at a time below (#772, #1129).
    if (!options?.followUp && !this.conditionHolds(action, player)) {
      return { error: 'Action is not available', applied: false };
    }

    const pendingState = this.createPendingActionState(action.name, player.seat);
    Object.assign(pendingState.collectedArgs, options?.followUp?.args);
    let applied = false;
    for (const selection of action.selections) {
      if (this.passBoundPick(action, pendingState)) continue;
      const step = this.feedSelection(action, player, pendingState, selection, args[selection.name]);
      applied ||= step.applied;
      if (step.error !== undefined) {
        this.fireOnCancelCallbacks(action, pendingState);
        return { error: step.error, applied, rulesError: step.rulesError };
      }
    }
    return { pendingState, applied };
  }

  /**
   * Feed one selection's whole submitted value through the selection steps.
   * `applied` says whether a callback that can change the game (`onSelect`,
   * `onEach`) has run, so a refusal after it must be rolled back.
   */
  private feedSelection(
    action: ActionDefinition,
    player: Player,
    pendingState: PendingActionState,
    selection: Selection,
    value: unknown
  ): FedPick {
    if (!this.isRepeatingSelection(selection)) {
      const step = this.processSelectionStep(action, player, pendingState, selection.name, value);
      return { error: step.success ? undefined : step.error, applied: step.partiallyApplied === true, rulesError: step.rulesError };
    }
    if (value === undefined || value === null) {
      if (!selection.optional) return { error: `Missing required selection: ${selection.name}`, applied: false };
      pendingState.currentSelectionIndex++;
      return { applied: false };
    }
    if (!Array.isArray(value) || value.length === 0) {
      return { error: this.repeatShapeError(selection, value), applied: false };
    }
    return this.feedRepeatPicks(action, player, pendingState, selection, value);
  }

  /**
   * Make a pending action's picks before `selectionName` from `submitted`, in
   * order, exactly as a player's own steps make them (#658): each is resolved,
   * checked against what is offered with the picks before it in view, run
   * through its `validate`, and fires its `onSelect` or `onEach`. A required
   * pick `submitted` leaves out is refused, and an optional one is skipped.
   * A client that collected picks locally sends them with the first pick it
   * routes to the server, so the pick it names starts where they end.
   *
   * A pick a held follow-up answered is the engine's and is passed over
   * (`passBoundPick`): `submitted` is not read for it. A key of `submitted`
   * that names no pick is refused (#662), and so is a `selectionName` that names none (#776).
   *
   * Returns why a pick was refused, and whether the rules crashed (#1142), or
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
      if (this.passBoundPick(action, pendingState)) continue;
      const selection = action.selections[pendingState.currentSelectionIndex];
      const { error, rulesError } = this.feedSelection(action, player, pendingState, selection, submitted[selection.name]);
      if (error !== undefined) return { error, rulesError };
    }
    return undefined;
  }

  /**
   * Why a client's `args` cannot be taken for `action`, or `undefined` when
   * every key names one of its picks (#662). A client sends picks and nothing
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
   * a move or a history entry carries only these (#662).
   */
  picksOf(action: ActionDefinition, args: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(Object.entries(args).filter(([key]) => action.selections.some(s => s.name === key)));
  }

  /**
   * Pass over the current pick when a held follow-up answered it (bound into
   * `collectedArgs` before any client pick, see `GameRunner.bindFollowUpArgs`).
   * Its value is the engine's: a client's value for it is not taken, so no
   * later pick sees one (#662). Returns whether it passed one.
   */
  private passBoundPick(action: ActionDefinition, pendingState: PendingActionState): boolean {
    const selection = action.selections[pendingState.currentSelectionIndex];
    if (!selection || pendingState.repeating || !Object.hasOwn(pendingState.collectedArgs, selection.name)) return false;
    pendingState.currentSelectionIndex++;
    return true;
  }

  /**
   * Feed a repeating selection's picks, in order, through `processRepeatingStep`,
   * so each pick runs `onEach` and is checked against the choices the previous
   * one left. The picks must end exactly where the repeat ends.
   */
  private feedRepeatPicks(
    action: ActionDefinition,
    player: Player,
    pendingState: PendingActionState,
    selection: Selection,
    picks: unknown[]
  ): FedPick {
    const index = pendingState.currentSelectionIndex;
    let applied = false;
    for (const [pickIndex, pick] of picks.entries()) {
      if (pendingState.currentSelectionIndex !== index) {
        return { error: this.repeatEndedEarlyError(selection, pickIndex, picks.length), applied };
      }
      const step = this.feedRepeatPick(action, player, pendingState, selection, pick);
      applied ||= step.applied;
      // The shared crash sentence stands alone, as on every other route.
      if (step.rulesError) return { ...step, applied };
      if (step.error) return { error: `Pick ${pickIndex + 1} of "${selection.name}": ${step.error}`, applied };
    }
    if (pendingState.repeating) {
      return {
        error:
          `Selection "${selection.name}" repeats and its ${picks.length} pick(s) did not end it: the repeat ` +
          `still expects another pick. End the array with the pick that ends the repeat.`,
        applied,
      };
    }
    return { applied };
  }

  /** One pick through `processRepeatingStep`. */
  private feedRepeatPick(
    action: ActionDefinition,
    player: Player,
    pendingState: PendingActionState,
    selection: Selection,
    pick: unknown
  ): FedPick {
    const step = this.processRepeatingStep(action, player, pendingState, this.repeatPickValue(selection, pick));
    // A pick that got past validation has run onSelect/onEach, even when they
    // then failed, so the game may have changed.
    const applied = !step.error || step.partiallyApplied === true;
    return { error: step.error, applied, rulesError: step.rulesError };
  }

  private repeatShapeError(selection: Selection, value: unknown): string {
    const shown = Array.isArray(value) ? value : this.describeSubmittedValue(value);
    return (
      `Selection "${selection.name}" repeats, so its value is its picks as an array, in the order ` +
      `they are made, ending with the pick that ends the repeat (for example [first, second, last]). ` +
      `Got ${JSON.stringify(shown)}.`
    );
  }

  private repeatEndedEarlyError(selection: Selection, pickIndex: number, total: number): string {
    return (
      `Selection "${selection.name}" repeats and pick ${pickIndex} of ${total} ended it, so the ` +
      `${total - pickIndex} pick(s) after the pick that ended it cannot be made. End the array with ` +
      `the pick that ends the repeat.`
    );
  }

  /** A pick in the form processRepeatingStep takes: an element selection's is the element's id. */
  private repeatPickValue(selection: Selection, pick: unknown): unknown {
    if (selection.type !== 'element' && selection.type !== 'elements') return pick;
    if (isElement(pick)) return pick.id;
    if (this.looksLikeSerializedElement(pick)) return (pick as { id: number }).id;
    return pick;
  }

  /** An element is named by its id in an error, not dumped whole. */
  private describeSubmittedValue(value: unknown): unknown {
    return isElement(value) ? { id: value.id, name: knownName(value) } : value;
  }

  /**
   * Check if an action is available for a player.
   * For actions with dependent selections (filterBy), this checks if at least
   * one valid path through all selections exists.
   */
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

    // Its own `.disabled()` reason keeps it offered, greyed, even with no enabled pick, so the reason reaches the player (#1090).
    if (this.game.getActionDisabledReason(action, player) !== null) return true;

    // Check if there's at least one valid path through all selections.
    // Pass action.name so tutorial gate disabled reasons are included when
    // filtering enabled choices — hasValidSelectionPath checks disabled===false.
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

    // Check condition with automatic tracing
    if (action.condition) {
      try {
        const { passed, details } = evaluateConditionWithTrace(action.condition, context, `action '${action.name}'`);
        trace.conditionResult = passed;
        if (details.length > 0) {
          trace.conditionDetails = details;
        }

        if (!trace.conditionResult) {
          // Condition failed - action not available
          return trace;
        }
      } catch (error) {
        trace.conditionError = error instanceof Error ? error.message : String(error);
        return trace;
      }
    } else {
      // No condition - always passes
      trace.conditionResult = true;
    }

    // ONE SOURCE OF TRUTH FOR "AVAILABLE" (#270, #1690). The trace records the
    // steps the availability walk itself evaluates, so it can only name a reason
    // the offer acts on; every step the walk never reaches is `notYetAskable`.
    const reached: PickTrace[] = [];
    this.hasValidSelectionPath(action.selections, player, {}, 0, action.name, reached);
    trace.selections = action.selections.map((s, i) => reached[i] ?? { ...this.describePick(s), notYetAskable: true });
    trace.available = this.isActionAvailable(action, player);
    return trace;
  }

  /** Record a step the availability walk evaluated, keeping its best count across the earlier answers it was asked under. */
  private recordPick(reached: PickTrace[] | undefined, index: number, selection: Selection, choiceCount: number, emptyAllowed = false): void {
    if (!reached) return;
    const prev = reached[index];
    const pick = this.describePick(selection);
    pick.choiceCount = prev ? Math.max(prev.choiceCount, choiceCount) : choiceCount;
    if (emptyAllowed || prev?.optional) pick.optional ||= true;
    reached[index] = pick;
  }

  /**
   * One step's trace, minus anything that takes evaluating it to know.
   *
   * Written once because an evaluated step and an unevaluated one differ in
   * exactly that, and two copies of "what a step is called and what it depends
   * on" is how the two came to describe the same selection differently.
   */
  private describePick(selection: Selection): PickTrace {
    const selTrace: PickTrace = {
      name: selection.name,
      type: selection.type,
      choiceCount: 0,
      optional: selection.optional,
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

  /** The earlier picks a step declared it reads (`dependsOn` / `filterBy`). */
  private declaredInputs(selection: Selection): string[] {
    const inputs: string[] = [];
    if ('dependsOn' in selection && selection.dependsOn) inputs.push(selection.dependsOn);
    const filterBy = selection.type === 'choice' ? (selection as ChoiceSelection).filterBy : undefined;
    if (filterBy) inputs.push(filterBy.selectionName);
    return inputs;
  }

  /** The later steps that declared a dependency (`dependsOn` / `filterBy`) on the step at `index`. */
  private dependentsOf(selections: Selection[], index: number): Selection[] {
    const name = selections[index].name;
    return selections.slice(index + 1).filter(s => this.declaredInputs(s).includes(name));
  }

  /**
   * OFFERED ON ITS FIRST UNSATISFIED STEP, NEVER PRUNED BY A LATER ONE (#270).
   *
   * Availability runs with `args: {}`, so every step past the first is being
   * asked a question it cannot answer: a dependent `choices` callback has
   * nothing to narrow by until the answer it narrows by exists, and the natural
   * `if (args.slot === undefined) return []` is the correct thing for an author
   * to write. Reading that as "impossible" took the whole verb off the seat's
   * panel with no diagnostic anywhere, and the only way out was to over-offer
   * the union of every first answer's rows -- showing the player items they
   * would not be allowed to pick, once per multi-step verb in the game.
   *
   * So the walk STOPS at the first step the player would actually be asked. A
   * later step is "not yet askable", never "empty, therefore impossible".
   *
   * Two things still prune, because in both the engine has a real answer:
   *
   *   THE FIRST STEP ITSELF. Its candidates are evaluated with exactly the
   *     arguments the player will have when they are asked -- none -- so an
   *     empty list there is a pick that opens on nothing.
   *
   *   A DECLARED DEPENDENCY (`dependsOn` / `filterBy`). The walk enumerates the
   *     earlier step's enabled choices and re-asks the dependent step with each
   *     one BOUND, which is the same question the player's own answer will ask.
   *     Exhausting them all means no answer leads anywhere. Once the walk has
   *     bound an answer, it judges only the later steps whose declared inputs
   *     are all bound and passes over the rest, so a step between a dependent
   *     and its input neither hides the dependent nor prunes it (#1709).
   *
   * Both say so out loud through `devWarn` rather than vanishing.
   *
   * An OPTIONAL step, a `text` and a `number` can never be the reason an action
   * is impossible -- and their answers are equally unknown here, so a step that
   * reads one of them is no more askable than a step after a choice.
   *
   * @param actionName - Propagated from `isActionAvailable` so tutorial gate
   *   disabled reasons are included when filtering enabled choices, and so a
   *   pruning diagnostic can name the verb that disappeared.
   * @param reached - When given, each step the walk evaluates is recorded at its
   *   index, which is how the availability trace describes this same walk.
   * @param walkBound - The walk has bound an answer itself, so only declared
   *   dependents of bound answers are judged, and none of them warns.
   */
  private hasValidSelectionPath(
    selections: Selection[],
    player: Player,
    args: Record<string, unknown>,
    index: number,
    actionName: string,
    reached?: PickTrace[],
    walkBound = false,
  ): boolean {
    // Base case: every step has been walked (or bound by the enumeration above).
    if (index >= selections.length) {
      return true;
    }

    const selection = selections[index];

    // Already answered by the dependent enumeration below: keep walking, this
    // step is not the one the player is waiting on.
    if (Object.prototype.hasOwnProperty.call(args, selection.name)) {
      return this.hasValidSelectionPath(selections, player, args, index + 1, actionName, reached, walkBound);
    }

    // Past the first unsatisfied step, only a declared dependent of bound answers can be judged.
    const inputs = this.declaredInputs(selection);
    const askable = inputs.length > 0 && inputs.every(name => Object.prototype.hasOwnProperty.call(args, name));
    const rest = () => this.hasValidSelectionPath(selections, player, args, index + 1, actionName, reached, true);
    if (walkBound && !askable) return rest();

    // Optional steps and free input always have an answer, and what that answer
    // will be is unknown, so no step that reads it can be judged either.
    if (selection.optional || selection.type === 'text' || selection.type === 'number') {
      // -1 marks free input, which has no choices to count.
      this.recordPick(reached, index, selection, selection.type === 'text' || selection.type === 'number' ? -1 : 0);
      return rest();
    }

    const enabledChoices = this.getChoices(selection, player, args, actionName)
      .filter(c => c.disabled === false);
    // A pick that takes several values answers with an array, so bind one as the player's would be.
    const takesArray = answersWithList(selection);
    const answers = enabledChoices.map(c => takesArray ? [c.value] : c.value);
    // Nothing later declared a dependency on this step, so only dependents of
    // answers already bound are left to judge.
    const dependents = this.dependentsOf(selections, index);
    const hasDependent = dependents.length > 0;
    if (answers.length > 0 && !hasDependent) {
      this.recordPick(reached, index, selection, enabledChoices.length);
      return rest();
    }

    // A list pick whose min is 0 can always be answered with nothing ticked (#1558).
    const listContext = { game: this.game, player, args };
    const emptyAllowed = (resolveOrderedList(selection, listContext) ?? resolveMultiSelect(selection, listContext))?.min === 0;
    if (emptyAllowed) answers.push([]);
    this.recordPick(reached, index, selection, enabledChoices.length, emptyAllowed);

    if (answers.length === 0) {
      // ONLY WHERE IT COULD SURPRISE ANYONE. A one-question verb is dropped
      // exactly when that question has no answer -- no deck, so no draw -- which
      // is ordinary play and is the whole of what its absence means. #270's
      // confusion needs a LATER step to have been blamed, so it cannot arise
      // there, and a warning that fires for every such verb on every seat trains
      // its reader to ignore the one that means something.
      // A dependent the walk asked is not the player's first question; the step it depends on warns.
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

    // A DECLARED dependency: re-ask the dependent step with each answer
    // bound, exactly as the player's own answer will.
    for (const answer of answers) {
      const newArgs = { ...args, [selection.name]: answer };
      if (this.hasValidSelectionPath(selections, player, newArgs, index + 1, actionName, reached, true)) {
        return true;
      }
    }

    // Another value of an outer step may still succeed, so only the outermost step says the verb was dropped.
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

  // ============================================
  // Repeating Selections Support
  // ============================================

  /**
   * Check if a selection is configured for repeating.
   */
  isRepeatingSelection(selection: Selection): boolean {
    if (selection.type === 'text' || selection.type === 'number') return false;
    const rs = selection as ChoiceSelection | ElementSelection | ElementsSelection;
    return rs.repeat !== undefined || rs.repeatUntil !== undefined;
  }

  /**
   * Check if an action has any repeating selections.
   */
  hasRepeatingSelections(action: ActionDefinition): boolean {
    return action.selections.some(s => this.isRepeatingSelection(s));
  }

  /**
   * The args a repeating selection's callbacks see: the resolved answers so far,
   * with the repeating selection bound to its picks so far.
   *
   * Element/player IDs are resolved first because a choices function (e.g.
   * equipment) may depend on a previously selected element (e.g. actingHero).
   */
  private repeatingSelectionArgs(
    action: ActionDefinition,
    player: Player,
    pendingState: PendingActionState,
    selectionName: string
  ): Record<string, unknown> {
    const selection = action.selections.find(s => s.name === selectionName);
    const picks = pendingState.repeating?.accumulated ?? [];
    return {
      ...this.resolveArgs(action, pendingState.collectedArgs, player),
      // A repeating chooseElement's picks are held as ids; its callbacks see
      // the elements, as `execute` does.
      [selectionName]: selection?.type === 'element' || selection?.type === 'elements'
        ? picks.map(p => this.resolveElementItem(p, this.game))
        : [...picks],
    };
  }

  /**
   * Why a repeating selection's own `validate` refuses one pick, or `null` when
   * it accepts it or there is none (#352). It is called with the pick (an
   * element for an element selection), `args` holding the picks made before it
   * under the selection's name, and the action context. A rule about the
   * finished array belongs in the action-level `.validate()`.
   */
  private repeatPickRefusal(
    action: ActionDefinition,
    selection: Selection,
    pick: unknown,
    context: ActionContext
  ): string | null {
    if (!selection.validate) return null;
    const validate = selection.validate as (v: unknown, a: Record<string, unknown>, c: ActionContext) => boolean | string;
    return interpretValidateResult(
      validate(pick, context.args, context),
      `validate for selection '${selection.name}' of action '${action.name}'`,
      `Invalid ${selection.name}`,
      hidesFrom(context.player.seat, [pick, context.args]),
    );
  }

  /**
   * The values the repeating selection a pending action has reached will accept
   * as its NEXT pick, in the form `processRepeatingStep` takes them (an element
   * selection's are element ids).
   *
   * This is how move enumeration learns what a repeat offers after the picks
   * already made (#325): from the same choices `processRepeatingStep` checks a
   * pick against, not from a copy of that rule.
   */
  repeatingPickCandidates(
    action: ActionDefinition,
    player: Player,
    pendingState: PendingActionState
  ): unknown[] {
    const selection = action.selections[pendingState.currentSelectionIndex];
    if (!selection || !this.isRepeatingSelection(selection)) {
      throw new Error(
        `repeatingPickCandidates: action '${action.name}' is not at a repeating selection ` +
        `(it is at selection ${pendingState.currentSelectionIndex}).`
      );
    }
    const args = this.repeatingSelectionArgs(action, player, pendingState, selection.name);
    const enabled = this.getChoices(selection, player, args, action.name).filter(c => c.disabled === false);
    if (selection.type === 'element' || selection.type === 'elements') {
      return enabled.flatMap(c => (isElement(c.value) ? [c.value.id] : []));
    }
    return enabled.map(c => c.value);
  }

  /**
   * Process one step of a repeating selection.
   * This handles adding a value to the accumulated selections, running onEach,
   * and checking the termination condition.
   *
   * Supports choice, element, and elements selection types.
   *
   * @returns Object with:
   *   - done: true if the repeating selection is complete
   *   - nextChoices: the next iteration's choices (if not done), labelled for
   *     a surface exactly as the first iteration's were
   *   - error: error message if something went wrong
 *   - partiallyApplied: a pick callback threw, so the game may hold part of its changes
   *   - warnings: soft failures (a throwing `display()` or `boardRefs()`) met
   *     while labelling nextChoices, reported as the first pass reports them
   */
  processRepeatingStep(
    action: ActionDefinition,
    player: Player,
    pendingState: PendingActionState,
    value: unknown
  ): { done: boolean; nextChoices?: ChoiceWithRefs[]; error?: string; rulesError?: boolean; partiallyApplied?: boolean; warnings?: WarningEntry[] } {
    if (this.passBoundPick(action, pendingState)) return { done: true };
    const selection = action.selections[pendingState.currentSelectionIndex];
    if (!selection) {
      return { done: true, error: `Selection at index ${pendingState.currentSelectionIndex} not found` };
    }

    if (selection.type === 'text' || selection.type === 'number') {
      return { done: true, error: `Selection ${selection.name} type ${selection.type} does not support repeat` };
    }
    const isElementSelection = selection.type === 'element' || selection.type === 'elements';
    const repeatSelection = selection as ChoiceSelection | ElementSelection | ElementsSelection;
    const repeatConfig = repeatSelection.repeat as RepeatConfig<unknown> | undefined;
    const repeatUntil: unknown = repeatSelection.repeatUntil;

    if (!repeatConfig && repeatUntil === undefined) {
      return { done: true, error: `Selection ${selection.name} is not repeating` };
    }
    const warnings: WarningEntry[] = [];
    const said = () => (warnings.length > 0 ? warnings : undefined);

    // Initialize repeating state if needed
    if (!pendingState.repeating) {
      pendingState.repeating = {
        selectionName: selection.name,
        accumulated: [],
        iterationCount: 0,
      };
    }

    // The pick is resolved and checked exactly as any other pick is (#507),
    // against the choices the picks before it left.
    const context: ActionContext = {
      game: this.game,
      player,
      args: this.repeatingSelectionArgs(action, player, pendingState, selection.name),
    };
    const currentChoices = this.getChoices(selection, player, context.args, action.name);
    const resolved = this.resolveOne(selection, value, player, context.args, this.game, currentChoices);
    const offered = this.matchOffered(repeatSelection, resolved, currentChoices, context, action.name);
    if ('refusal' in offered) {
      const nextChoices = formatRepeatCandidates(currentChoices, repeatSelection, context, warnings);
      return { done: false, error: offered.refusal, nextChoices, warnings: said() };
    }
    // What the callbacks receive (the element, or the choice value), and the
    // pick as the repeat holds it (an element selection's is the element's id).
    const chosen = offered.match.value;
    const pick = isElementSelection ? (chosen as GameElement).id : chosen;

    // The selection's own `validate` judges this ONE pick (#352), with the
    // picks made before it in `args`, before anything can change the game: a
    // refused pick leaves the repeat open and runs no onSelect/onEach.
    const validateError = this.repeatPickRefusal(action, selection, chosen, context);
    if (validateError) {
      return { done: false, error: validateError };
    }

    // Add to accumulated values
    const repeating = pendingState.repeating;
    repeating.accumulated.push(pick);
    repeating.iterationCount++;
    // A crashed onEach or until drops just this pick; onSelect has run and is not run again (#1317).
    const dropPick = (hook: 'onEach' | 'until', error: unknown) => {
      repeating.accumulated.pop();
      repeating.iterationCount--;
      const crashed = pickHookThrew(action, hook, selection, error);
      return { done: true, error: crashed.error, rulesError: crashed.rulesError, partiallyApplied: true };
    };

    // Fire onSelect once per repeat, on its first pick (after validation passes)
    if (selection.onSelect && !pendingState.onSelectFired?.has(pendingState.currentSelectionIndex)) {
      try {
        const ctx = this.createOnSelectContext();
        this.runPickCallback(pendingState, () => (selection.onSelect as (value: unknown, ctx: OnSelectContext) => void)(chosen, ctx));

        if (!pendingState.onSelectFired) {
          pendingState.onSelectFired = new Set();
        }
        pendingState.onSelectFired.add(pendingState.currentSelectionIndex);
      } catch (error) {
        // Fail loud. onCancel runs only on the player's cancel, so it runs once per pick (#1189).
        // The repeat's first pick is undone, so a retry runs onSelect again (#1241).
        pendingState.repeating = undefined;
        const crashed = pickHookThrew(action, 'onSelect', selection, error);
        return { done: false, error: crashed.error, rulesError: crashed.rulesError, partiallyApplied: true };
      }
    }

    // onEach and until see this pick's values so far as validate saw the ones
    // before it (resolved, in a fresh array), now ending with this one.
    (context.args[selection.name] as unknown[]).push(chosen);

    // Run onEach callback if present
    if (repeatConfig?.onEach) {
      try {
        this.runPickCallback(pendingState, () => repeatConfig.onEach!(context, chosen));
      } catch (error) {
        return dropPick('onEach', error);
      }
    }

    // Check termination condition
    let isDone = false;
    if (repeatUntil !== undefined) {
      // Simple termination: check if value matches repeatUntil
      // For elements, repeatUntil would be an element, so compare IDs
      if (isElementSelection) {
        const untilId = typeof repeatUntil === 'number' ? repeatUntil : isElement(repeatUntil) ? repeatUntil.id : undefined;
        isDone = pick === untilId;
      } else {
        isDone = valuesEqual(pick, repeatUntil);
      }
    } else if (repeatConfig?.until) {
      // Custom termination function
      try {
        isDone = repeatConfig.until(context, chosen);
      } catch (error) {
        return dropPick('until', error);
      }
    }

    if (isDone) {
      // Move accumulated values to collected args
      pendingState.collectedArgs[selection.name] = pendingState.repeating.accumulated;
      pendingState.repeating = undefined;
      pendingState.currentSelectionIndex++;
      return { done: true };
    }

    // Get next choices (choices may have changed after onEach)
    // Re-resolve args in case they changed, and use resolved args for choices
    const nextContext: ActionContext = {
      game: this.game,
      player,
      args: this.repeatingSelectionArgs(action, player, pendingState, selection.name),
    };
    const nextAnnotated = this.getChoices(selection, player, nextContext.args, action.name);
    const nextEnabled = nextAnnotated.filter(c => c.disabled === false);

    // If no more enabled choices available, terminate
    if (nextEnabled.length === 0) {
      pendingState.collectedArgs[selection.name] = pendingState.repeating.accumulated;
      pendingState.repeating = undefined;
      pendingState.currentSelectionIndex++;
      return { done: true };
    }

    const nextChoices = formatRepeatCandidates(nextAnnotated, repeatSelection, nextContext, warnings);
    return { done: false, nextChoices, warnings: said() };
  }

  /**
   * Create initial pending action state for an action. `recorded` when a host
   * records the action in its history: its picks' callbacks then note where
   * they moved elements from, in `branchesBeforePicks` (#1144).
   */
  createPendingActionState(actionName: string, playerPosition: number, recorded = false): PendingActionState {
    return {
      actionName,
      playerPosition,
      collectedArgs: {},
      currentSelectionIndex: 0,
      ...(recorded && { branchesBeforePicks: {} }),
    };
  }

  /**
   * Run a pick's `onSelect` or `onEach`. In a recorded pending action, note in
   * `branchesBeforePicks` the branch each element had before the first such
   * callback that moved it, and `null` for one it created, so the history
   * entry can name every pick where it was before the action (#1144).
   */
  private runPickCallback(pendingState: PendingActionState, run: () => void): void {
    const noted = pendingState.branchesBeforePicks;
    // World mode records elements by id, which no move changes.
    const seat = pendingState.playerPosition;
    if (!noted || this.game._ctx._worldMode) {
      actingFor(this.game._ctx, seat, run);
      return;
    }
    const before = branchesById(this.game);
    try {
      actingFor(this.game._ctx, seat, run);
    } finally {
      // Also after a throw: what the callback moved before it threw stays moved.
      const after = branchesById(this.game);
      // Replaced, not changed in place, so a copy of the state taken earlier keeps what it had.
      const moved = { ...noted };
      for (const [id, branch] of before) if (!(id in moved) && after.get(id) !== branch) moved[id] = branch;
      for (const id of after.keys()) if (!before.has(id) && !(id in moved)) moved[id] = null;
      pendingState.branchesBeforePicks = moved;
    }
  }

  /**
   * Process a non-repeating selection step.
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

    // Ensure we're at the right selection index
    if (selectionIndex !== pendingState.currentSelectionIndex) {
      return { success: false, error: `Expected selection at index ${pendingState.currentSelectionIndex}, got ${selectionName} at index ${selectionIndex}` };
    }
    if (this.passBoundPick(action, pendingState)) return { success: true };

    const selection = action.selections[selectionIndex];

    // If it's a repeating selection, delegate to processRepeatingStep
    if (this.isRepeatingSelection(selection)) {
      const result = this.processRepeatingStep(action, player, pendingState, value);
      return { success: !result.error, error: result.error, rulesError: result.rulesError, partiallyApplied: result.partiallyApplied };
    }

    // Skipping an optional selection: a null/undefined value means "no choice".
    // Mirror the bulk validateAction path (which treats null/undefined on an
    // optional selection as a valid skip) instead of running validateSelection,
    // which would reject null as an invalid element. The arg is intentionally
    // omitted from collectedArgs so the action's execute sees it as absent.
    if (value === null || value === undefined) {
      if (!selection.optional) {
        return { success: false, error: `Missing required selection: ${selectionName}` };
      }
      pendingState.currentSelectionIndex++;
      return { success: true };
    }

    // Resolve and check the pick exactly as a whole submission does (#507):
    // with the picks before it resolved in view, then against what is offered.
    const pick = this.checkPick(action, selection, value, player, this.resolveArgs(action, pendingState.collectedArgs, player));
    if ('error' in pick) return { success: false, error: pick.error };
    const resolvedValue = pick.value;

    // Fire onSelect if defined. A throwing one fails the pick loud; onCancel
    // runs only on the player's cancel, so it runs once per pick (#1189).
    if (selection.onSelect) {
      try {
        const ctx = this.createOnSelectContext();
        this.runPickCallback(pendingState, () => (selection.onSelect as (value: unknown, ctx: OnSelectContext) => void)(resolvedValue, ctx));

        // Track that onSelect fired for this selection (for onCancel)
        if (!pendingState.onSelectFired) {
          pendingState.onSelectFired = new Set();
        }
        pendingState.onSelectFired.add(selectionIndex);
      } catch (error) {
        return pickHookThrew(action, 'onSelect', selection, error);
      }
    }

    // Stored only once onSelect took it, so a failed one leaves no value behind to retry past (#1243).
    // Resolved, so downstream dependsOn filters see GameElements, not raw IDs.
    pendingState.collectedArgs[selectionName] = resolvedValue;
    pendingState.currentSelectionIndex++;

    return { success: true };
  }

  /**
   * Fire onCancel callbacks for selections where onSelect had fired.
   * Called when a pending action is cancelled.
   */
  fireOnCancelCallbacks(action: ActionDefinition, pendingState: PendingActionState): void {
    if (!pendingState.onSelectFired || pendingState.onSelectFired.size === 0) return;

    // Each selection's onCancel runs once: the set is emptied as it is read, so
    // a caller that cancels after a step already did cannot compensate twice.
    const fired = [...pendingState.onSelectFired];
    pendingState.onSelectFired.clear();
    const ctx = this.createOnSelectContext();
    for (const index of fired) {
      const selection = action.selections[index];
      if (selection?.onCancel) {
        try {
          changing(this.game._ctx, () => selection.onCancel!(ctx));
        } catch (error) {
          console.error(`[BoardSmith] onCancel for '${selection.name}' threw:`, error);
        }
      }
    }
  }

  /**
   * Check if a pending action is complete (all selections processed).
   */
  isPendingActionComplete(action: ActionDefinition, pendingState: PendingActionState): boolean {
    return pendingState.currentSelectionIndex >= action.selections.length && !pendingState.repeating;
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
   * The action-level gate applies here too -- this is the interactive path
   * (choice by choice), and the whole point of the gate is that it sees the
   * COMPLETE submission, which is exactly what has just been assembled.
   */
  executePendingAction(
    action: ActionDefinition,
    player: Player,
    pendingState: PendingActionState
  ): ActionResult {
    if (!this.isPendingActionComplete(action, pendingState)) {
      return { success: false, error: 'Action is not complete' };
    }

    // Resolve serialized args
    const resolvedArgs = this.resolveArgs(action, pendingState.collectedArgs, player);

    const context: ActionContext = {
      game: this.game,
      player,
      args: resolvedArgs,
    };

    const refusal = this.stalePickRefusal(action, player, pendingState, resolvedArgs)
      ?? this.checkActionValidate(action, context);
    if (refusal) {
      // The action never runs, so nothing it would have mutated has happened;
      // but selections that already fired onSelect must be compensated, the
      // same as any other abort before execute.
      this.fireOnCancelCallbacks(action, pendingState);
      return { success: false, error: refusal };
    }

    return this.runExecute(action, resolvedArgs, context);
  }

  /**
   * Why a pick another action took (`pendingState.stalePicks`, #767) is no
   * longer on offer, or `null` when each still is.
   */
  private stalePickRefusal(
    action: ActionDefinition,
    player: Player,
    pendingState: PendingActionState,
    args: Record<string, unknown>
  ): string | null {
    for (const selection of action.selections) {
      if (!pendingState.stalePicks?.includes(selection.name)) continue;
      const result = this.validateSelection(selection, args[selection.name], player, args, action.name);
      if (!result.valid) return result.errors.join('; ');
    }
    return null;
  }
}

/** Every element's branch, by id, in the game's tree and its pile. */
function branchesById(game: Game): Map<number, string> {
  const branches = new Map<number, string>();
  for (const root of [game, game.pile]) forEachInSubtree(root, (element) => branches.set(element.id, element.branch()));
  return branches;
}
