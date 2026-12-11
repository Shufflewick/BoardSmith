import { drawOrderedList } from './draw-ordered-list.js';
// Import from the defining modules, not ../index.js: the barrel re-exports this file, so that closes a cycle.
import type { Game } from '../element/game.js';
import type { Player } from '../player/player.js';
import type { ActionDefinition, FollowUpAction, NumberSelection, Selection } from '../action/types.js';
import { availableActionsForSeat, followUpForSeat } from '../flow/seat-activity.js';
import type { PerformOptions } from '../action/action.js';
import { resolveMultiSelect, resolveOptional, resolveOrderedList } from './resolve-multiselect.js';
import { isElement } from '../element/game-element.js';
import { numberRangeValues } from '../action/number-labels.js';
import { choiceValueKey } from '../action/choice-matching.js';
import type { OrderedListBounds } from '../../types/protocol.js';
import { MoveListTooLargeError, NotSimulableError, warnNoMoveFromWhatThisCopyKnows } from '../errors.js';
import { devWarn } from '../../utils/dev.js';
import type { SeededRandom } from '../../utils/random.js';

// Throws, never returns [], on a bad seat or unstarted game: an empty list stops a bot pump (#26).
function resolveSeat(game: Game, seat: number): { player: Player; flowState: NonNullable<ReturnType<Game['getFlowState']>> } {
  if (typeof seat !== 'number' || !Number.isInteger(seat)) {
    throw new TypeError(
      `enumerateLegalMoves expects a seat number, got ${typeof seat === 'object' ? 'an object' : typeof seat}. ` +
      `Seats are 1-indexed integers — pass player.seat, not the Player itself.`
    );
  }
  if (seat < 1) {
    throw new RangeError(
      `enumerateLegalMoves: seat ${seat} is out of range. Seats are 1-indexed, so the first seat is 1.`
    );
  }

  const flowState = game.getFlowState();
  if (!flowState) {
    throw new Error(
      'enumerateLegalMoves: the game has no flow state, so there is nothing to enumerate. ' +
      'Start the game (GameRunner#start, or game.startFlow()) before asking for legal moves.'
    );
  }

  const player = game.getPlayer(seat);
  if (!player) {
    throw new RangeError(
      `enumerateLegalMoves: there is no seat ${seat} in this game (it has ${game.players.length}). ` +
      `Seats are 1-indexed.`
    );
  }

  return { player, flowState };
}

export function enumerateLegalMoves(
  game: Game,
  seat: number,
  options?: { maxPerAction?: number },
): Array<{ action: string; args: Record<string, unknown> }> {
  const { player, flowState } = resolveSeat(game, seat);

  const actionNames = availableActionsForSeat(flowState, seat);

  const result: Array<{ action: string; args: Record<string, unknown> }> = [];

  for (const actionName of actionNames) {
    const actionDef = game.getAction(actionName);
    if (!actionDef) continue;

    for (const args of enumerateActionMoves(game, actionDef, player, options)) {
      result.push({ action: actionName, args });
    }
  }

  const followUp = followUpForSeat(flowState, seat);
  const followUpDef = followUp && game.getAction(followUp.action);
  if (followUp && followUpDef) {
    for (const args of enumerateActionMoves(game, followUpDef, player, { ...options, followUp })) {
      result.push({ action: followUp.action, args });
    }
  }

  return result;
}

interface MoveSample {
  count: number;
  random: SeededRandom;
  onSampled?: () => void;
}

// The single enumerator, so a bot can never reach a move enumerateLegalMoves would refuse (#19).
export function enumerateActionMoves(
  game: Game,
  actionDef: ActionDefinition,
  player: Player,
  options: {
    maxPerAction?: number;
    followUp?: FollowUpAction;
    sampleAboveBudget?: MoveSample;
  } = {},
): Record<string, unknown>[] {
  const executor = game.getActionExecutor();
  const { followUp, maxPerAction, sampleAboveBudget } = options;
  if (followUp && followUp.action !== actionDef.name) {
    throw new Error(
      `enumerateActionMoves was given follow-up '${followUp.action}' for action '${actionDef.name}'. ` +
        `Pass the follow-up with the action it names.`,
    );
  }
  const bound = followUp?.args ?? {};

  try {
    // The action list was frozen when the step opened, so re-check the condition against the game as it stands (#19).
    if (!followUp && actionDef.condition && !executor.isActionAvailable(actionDef, player)) {
      return [];
    }

    // A disabled action stays offered so the panel can grey it out, but performAction refuses it (#690).
    if (game.getActionRefusalReason(actionDef, player)) return [];

    const legal = enumerateGatedSelections(game, actionDef, player, bound, followUp, sampleAboveBudget);
    const moves = legal.map((args) => executor.picksOf(actionDef, args));

    return maxPerAction !== undefined ? moves.slice(0, maxPerAction) : moves;
  } catch (error) {
    // A redacted bot clone lacks a value a gate needs; any other error is a real bug and propagates (#19).
    if (!(error instanceof NotSimulableError)) throw error;
    warnNoMoveFromWhatThisCopyKnows(actionDef.name, player.seat, error);
    return [];
  }
}

function enumerateGatedSelections(
  game: Game,
  actionDef: ActionDefinition,
  player: Player,
  bound: Record<string, unknown>,
  followUp: FollowUpAction | undefined,
  sample: MoveSample | undefined,
): Record<string, unknown>[] {
  const executor = game.getActionExecutor();
  const resolved = executor.resolveArgs(actionDef, bound, player);
  const start = { ...bound, ...resolved };
  // Moves must pass validate too, or a bot submits moves the engine rejects and the round never closes (#19).
  const gated = !!actionDef.validate || actionDef.selections.some((s) => s.validate);
  const accepts = (args: Record<string, unknown>) =>
    !gated
    || executor.validateAction(actionDef, player, args, { followUp }).valid;
  try {
    return enumerateSelections(game, actionDef, player, start, { left: MAX_MULTISELECT_COMBINATIONS }).filter(accepts);
  } catch (error) {
    if (!(error instanceof MoveListTooLargeError) || !sample) throw error;
    return sampleSelections(game, actionDef, player, start, sample, accepts);
  }
}

// At most 2 draws per move asked for: redrawing up to the full budget made a dead-end action cost ~21 walks.
function sampleSelections(
  game: Game,
  actionDef: ActionDefinition,
  player: Player,
  start: Record<string, unknown>,
  sample: MoveSample,
  accepts: (args: Record<string, unknown>) => boolean,
): Record<string, unknown>[] {
  const walk: ActionWalk = { left: Infinity, random: sample.random, judged: { offers: new Map(), ids: new Map() } };
  const moves: Record<string, unknown>[] = [];
  for (let draw = 0; draw < 2 * sample.count && moves.length < sample.count; draw++) {
    moves.push(...enumerateSelections(game, actionDef, player, start, walk).filter(accepts));
  }
  warnSampled(actionDef, moves.length);
  sample.onSampled?.();
  return moves;
}

function warnSampled(actionDef: ActionDefinition, count: number): void {
  devWarn(
    `move-list-sampled:${actionDef.name}`,
    `Action "${actionDef.name}" has more moves than enumeration lists (it tries at most ` +
      `${BUDGET_TEXT} values for one action), so only ${count} of them, drawn at random, are offered ` +
      `instead of every one. Narrow the choices or ranges of its selections, or split it ` +
      `into two actions, so every move can be weighed.`,
  );
}

function argsCallbacksSee(actionDef: ActionDefinition, args: Record<string, unknown>): Record<string, unknown> {
  const seen = { ...args };
  for (const selection of actionDef.selections) {
    if (seen[selection.name] === null) delete seen[selection.name];
  }
  return seen;
}

export function acceptsSubmission(game: Game, actionName: string, seat: number, args: Record<string, unknown>): boolean {
  const action = game.getAction(actionName);
  if (!action || game.getActionExecutor().undeclaredArgsRefusal(action, args)) return false;
  return game.getActionExecutor().validateAction(action, game.getPlayer(seat)!, args, heldFollowUp(game, actionName, seat)).valid;
}

function heldFollowUp(game: Game, actionName: string, seat: number): PerformOptions | undefined {
  const followUp = followUpForSeat(game.getFlowState(), seat);
  return followUp?.action === actionName ? { followUp } : undefined;
}

function enumerateSelections(
  game: Game,
  actionDef: ActionDefinition,
  player: Player,
  bound: Record<string, unknown>,
  walk: ActionWalk,
): Record<string, unknown>[] {
  if (actionDef.selections.length === 0) {
    return [{ ...bound }];
  }
  return _enumerateRecursive(game, actionDef, player, 0, { ...bound }, walk);
}

// Partial and refused values count too: a late selection can refuse every value after 7^12 partial moves.
interface ActionWalk {
  left: number;
  random?: SeededRandom;
  judged?: { offers: Map<string, SelectionOffer>; ids: Map<object, number> };
}

function tooManyMoves(actionDef: ActionDefinition, selection: Selection): MoveListTooLargeError {
  return new MoveListTooLargeError(
    `Action "${actionDef.name}" has too many moves to list: its selections multiply past the ` +
      `${BUDGET_TEXT} values enumeration tries for one action (each value of each selection, under every ` +
      `pick before it, refused ones too), and the count crossed it at selection "${selection.name}". ` +
      'Narrow the choices or ranges of its selections, or split it into two actions.',
  );
}

// An unbounded multiSelect over N items is 2^N-1 combinations, which runs out of memory near N=30.
export const MAX_MULTISELECT_COMBINATIONS = 10000;

const BUDGET_TEXT = MAX_MULTISELECT_COMBINATIONS.toLocaleString('en-US');

function generateCombinations(choices: unknown[], min: number, max: number): unknown[][] {
  const results: unknown[][] = [];
  const { grouped, keys } = groupEqualChoices(choices);
  for (let size = min; size <= Math.min(max, choices.length); size++) {
    combinationsOfSize(grouped, keys, size, [], 0, results);
  }
  return results;
}

function groupEqualChoices(choices: unknown[]): { grouped: unknown[]; keys: unknown[] } {
  const groups = new Map<unknown, unknown[]>();
  for (const choice of choices) {
    const key = isElement(choice) ? choice : choiceValueKey(choice);
    const group = groups.get(key);
    if (group) group.push(choice);
    else groups.set(key, [choice]);
  }
  const entries = [...groups.entries()];
  return {
    grouped: entries.flatMap(([, group]) => group),
    keys: entries.flatMap(([key, group]) => group.map(() => key)),
  };
}

function combinationsOfSize(
  choices: unknown[],
  keys: unknown[],
  size: number,
  current: unknown[],
  startIndex: number,
  results: unknown[][],
): void {
  if (current.length === size) {
    results.push([...current]);
    return;
  }

  for (let i = startIndex; i < choices.length; i++) {
    if (i > startIndex && keys[i] === keys[i - 1]) continue;
    current.push(choices[i]);
    combinationsOfSize(choices, keys, size, current, i + 1, results);
    current.pop();
  }
}

function _enumerateRecursive(
  game: Game,
  actionDef: ActionDefinition,
  player: Player,
  index: number,
  currentArgs: Record<string, unknown>,
  walk: ActionWalk,
): Record<string, unknown>[] {
  if (index >= actionDef.selections.length) {
    return [{ ...currentArgs }];
  }

  const selection = actionDef.selections[index];
  if (Object.prototype.hasOwnProperty.call(currentArgs, selection.name)) {
    return _enumerateRecursive(game, actionDef, player, index + 1, currentArgs, walk);
  }
  const seen = argsCallbacksSee(actionDef, currentArgs);
  const tried = spend(walk, actionDef, selection, selectionValues(game, actionDef, player, selection, seen, walk));

  if (tried === null || tried.length === 0) {
    if (resolveOptional(selection, { game, player, args: seen })) {
      return _enumerateRecursive(game, actionDef, player, index + 1, currentArgs, walk);
    }
    return [];
  }

  const results: Record<string, unknown>[] = [];
  for (const value of tried) {
    const newArgs = { ...currentArgs, [selection.name]: value };
    results.push(..._enumerateRecursive(game, actionDef, player, index + 1, newArgs, walk));
  }
  return results;
}

function spend(
  walk: ActionWalk,
  actionDef: ActionDefinition,
  selection: Selection,
  offer: SelectionOffer,
): unknown[] | null {
  charge(walk, actionDef, selection, offer.judged);
  if (offer.values === null || !walk.random) return offer.values;
  return offer.values.length > 0 ? [walk.random.pick(offer.values)] : [];
}

function charge(walk: ActionWalk, actionDef: ActionDefinition, selection: Selection, judged: number): void {
  if (judged > walk.left) throw tooManyMoves(actionDef, selection);
  walk.left -= judged;
}

interface SelectionOffer<T = unknown> {
  values: T[] | null;
  judged: number;
}

function selectionValues(
  game: Game,
  actionDef: ActionDefinition,
  player: Player,
  selection: Selection,
  seen: Record<string, unknown>,
  walk: ActionWalk,
): SelectionOffer {
  if (selection.type === 'text') return { values: null, judged: 0 };
  if (selection.type === 'number') {
    return judgedOnce(walk, selection, seen, () => numberInputPicks(game, actionDef, player, selection, seen));
  }
  const choices = judgedOnce(walk, selection, seen, () => _getChoices(game, actionDef.name, selection, player, seen));
  return _valuesToTry(game, player, selection, choices, seen, walk.random);
}

function judgedOnce<T extends SelectionOffer>(
  walk: ActionWalk,
  selection: Selection,
  seen: Record<string, unknown>,
  judge: () => T,
): T {
  if (!walk.judged) return judge();
  const { offers, ids } = walk.judged;
  const key = [selection.name, ...Object.entries(seen).map(([name, value]) => `${name}=${pickKey(value, ids)}`)].join('|');
  let offer = offers.get(key);
  if (!offer) offers.set(key, (offer = judge()));
  return offer as T;
}

function pickKey(value: unknown, ids: Map<object, number>): string {
  if (Array.isArray(value)) return `[${value.map((entry) => pickKey(entry, ids)).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    if (!ids.has(value)) ids.set(value, ids.size);
    return `#${ids.get(value)}`;
  }
  return typeof value === 'string' ? JSON.stringify(value) : `${typeof value}:${String(value)}`;
}

function numberInputPicks(
  game: Game,
  actionDef: ActionDefinition,
  player: Player,
  selection: NumberSelection,
  args: Record<string, unknown>,
): SelectionOffer<number> {
  const listed = numberInputValues(selection);
  if ('unlistable' in listed) {
    if (!selection.optional) {
      devWarn(
        `number-input-unlistable:${actionDef.name}:${selection.name}`,
        `Action "${actionDef.name}" contributed no moves because its number input "${selection.name}" ` +
          `cannot be listed: ${listed.unlistable}`,
      );
    }
    return { values: null, judged: 0 };
  }
  const executor = game.getActionExecutor();
  const accepted = listed.values.filter(
    (value) => executor.validateSelection(selection, value, player, args, actionDef.name).valid,
  );
  return { values: accepted.length > 0 ? accepted : null, judged: listed.values.length };
}

// A range over the ceiling is not listed at all, since a prefix is one corner of the range, not a sample.
export function numberInputValues(selection: NumberSelection): { values: number[] } | { unlistable: string } {
  const values = numberRangeValues(selection, MAX_MULTISELECT_COMBINATIONS);
  if (values === null) {
    return { unlistable: 'it needs min, max and integer: true to be listed. Give it all three.' };
  }
  if ('tooMany' in values) {
    return {
      unlistable:
        `its range ${selection.min} to ${selection.max} holds ${values.tooMany} values, and at most ` +
        `${MAX_MULTISELECT_COMBINATIONS} may be listed. Narrow the range.`,
    };
  }
  return { values };
}

function _valuesToTry(
  game: Game,
  player: Player,
  selection: Selection,
  choices: { values: unknown[]; judged: number },
  currentArgs: Record<string, unknown>,
  random: SeededRandom | undefined,
): SelectionOffer {
  const ctx = { game, player, args: currentArgs };

  const orderedList = resolveOrderedList(selection, ctx);
  if (orderedList) {
    return { values: orderedListsToTry(orderedList, choices.values, random), judged: choices.judged };
  }

  const resolved = resolveMultiSelect(selection, ctx);
  if (!resolved) return choices;
  const max = Math.min(resolved.max ?? Infinity, choices.values.length);

  if (random) {
    const combination = randomCombination(choices.values, resolved.min, max, random);
    return { values: combination ? [combination] : [], judged: choices.judged };
  }
  const count = combinationCount(choices.values, resolved.min, max);
  const values = count > MAX_MULTISELECT_COMBINATIONS ? [] : generateCombinations(choices.values, resolved.min, max);
  return { values, judged: Math.max(choices.judged, count) };
}

function combinationCount(choices: unknown[], min: number, max: number): number {
  const cap = MAX_MULTISELECT_COMBINATIONS + 1;
  const groupSizes = new Map<unknown, number>();
  for (const key of groupEqualChoices(choices).keys) groupSizes.set(key, (groupSizes.get(key) ?? 0) + 1);
  let ways = [1];
  for (const size of groupSizes.values()) {
    const next = new Array<number>(Math.min(ways.length - 1 + size, max) + 1).fill(0);
    for (let s = 0; s < ways.length; s++) {
      for (let j = 0; j <= size && s + j < next.length; j++) next[s + j] = Math.min(cap, next[s + j] + ways[s]);
    }
    ways = next;
    if (ways.slice(min).reduce((a, b) => a + b, 0) >= cap) return cap;
  }
  return ways.slice(min).reduce((a, b) => a + b, 0);
}

function randomCombination(choices: unknown[], min: number, max: number, random: SeededRandom): unknown[] | null {
  if (max < min) return null;
  const size = min + random.nextInt(max - min + 1);
  const picked = random.shuffle(choices.map((_, i) => i)).slice(0, size).sort((a, b) => a - b);
  return picked.map((i) => choices[i]);
}

// Not every legal list: with repeats there are choices^max, and any truncation searches an arbitrary corner.
function orderedListsToTry(
  bounds: OrderedListBounds & { limits?: ReadonlyMap<string, number> },
  choices: unknown[],
  random: SeededRandom | undefined,
): unknown[][] {
  const limits = bounds.limits;
  if (limits && bounds.min > 1) {
    const list = drawOrderedList(bounds, choices.map(value => ({
      value, maxOccurrences: limits.get(choiceValueKey(value)),
    })), random);
    return list === undefined ? [] : [list];
  }
  return shortOrderedLists(bounds, choices.filter(value => limits?.get(choiceValueKey(value)) !== 0));
}

function shortOrderedLists(bounds: OrderedListBounds, choices: unknown[]): unknown[][] {
  const lists: unknown[][] = [];
  if (bounds.min <= 0) lists.push([]);
  if (bounds.min <= 1 && (bounds.max === undefined || bounds.max >= 1)) {
    for (const choice of choices) lists.push([choice]);
  }
  return lists;
}

// An undefined value is dropped: it serializes to a missing key, so performAction rejects the bot's move.
function _getChoices(
  game: Game,
  actionName: string,
  selection: Selection,
  player: Player,
  currentArgs: Record<string, unknown>,
): { values: unknown[]; judged: number } {
  const annotated = game.getSelectionChoices(
    actionName,
    selection.name,
    player,
    currentArgs,
  );
  const enabled = annotated.filter(c => c.disabled === false).map(c => c.value);
  const usable = enabled.filter(v => v !== undefined);
  if (usable.length !== enabled.length) {
    devWarn(
      `undefined-choice-value:${actionName}:${selection.name}`,
      `Selection "${selection.name}" of action "${actionName}" offered ` +
        `${enabled.length - usable.length} choice(s) with an undefined value; they were ` +
        `dropped because they cannot form a valid move. This usually means the selection's ` +
        `choices are derived from state the caller cannot see (hidden/redacted information, ` +
        `such as an opponent's hand) — derive them from public information instead.`,
    );
  }
  return { values: usable, judged: annotated.length };
}
