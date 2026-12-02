// Kept apart from browser-smoke.ts so the verdict is plain code a vitest test can hold to its wording.
import { rulesErrorSentence } from '../engine/action/rules-error.js';
import { PageFrozen, ranOut } from './browser-smoke-clock.js';
import { parsePositiveWholeNumber } from '../utils/positive-whole-number.js';

export const SMOKE_SPEC_PATH = 'tests/browser/smoke.spec.ts';

export const SMOKE_ANNOTATION = 'boardsmith-smoke';

const REASON_MIN_WORDS = 4;

export const DEFAULT_SMOKE_SEED = 'smoke';

export const SMOKE_SEEDS_ENV = 'BOARDSMITH_SMOKE_SEEDS';

/**
 * A game a table's walk deals (#1602, #1684, #1686): a seed, dealt at the game's `minPlayers` with
 * the options `boardsmith dev` starts with and walked for the spec's `steps`, or a seed with how many
 * players sit at it, the game options it is dealt with, how many steps it is walked, or any of them.
 */
export type SmokeDeal =
  | string
  | {
      readonly seed: string;
      readonly players?: number;
      readonly gameOptions?: Readonly<Record<string, unknown>>;
      readonly steps?: number;
    };

function dealDescription(deal: SmokeDeal): string {
  if (typeof deal === 'string') return `"${deal}"`;
  const players = deal.players === undefined ? '' : ` at ${deal.players} players`;
  const options = deal.gameOptions === undefined ? '' : ` with game options ${JSON.stringify(deal.gameOptions)}`;
  return `"${deal.seed}"${players}${options}`;
}

function dealWalked(deal: SmokeDeal): string {
  const steps = typeof deal === 'string' || deal.steps === undefined ? '' : ` for ${deal.steps} steps`;
  return `${dealDescription(deal)}${steps}`;
}

const dealName = (deal: SmokeDeal) => `seed ${dealWalked(deal)}`;

export function smokeSeeds(seed: SmokeDeal | readonly SmokeDeal[] | undefined, chosen?: readonly SmokeDeal[]): SmokeDeal[] {
  if (chosen !== undefined) return checkedSeeds([...chosen], '`boardsmith smoke --seed`');
  return checkedSeeds(seed === undefined ? [DEFAULT_SMOKE_SEED] : Array.isArray(seed) ? [...seed] : [seed as SmokeDeal], `\`seed\` in ${SMOKE_SPEC_PATH}`);
}

function checkedSeeds(deals: SmokeDeal[], from: string): SmokeDeal[] {
  if (deals.length === 0) {
    throw new Error(
      `${from} is an empty list, so the walk would deal no game. List at least one seed, or leave ` +
        `\`seed\` out to deal from "${DEFAULT_SMOKE_SEED}".`,
    );
  }
  for (const deal of deals) {
    const problem = dealProblem(deal);
    if (problem !== undefined) throw new Error(`${from} ${problem}`);
  }
  const names = deals.map(dealDescription);
  const twice = deals.find((_, i) => names.indexOf(names[i]) !== i);
  if (twice !== undefined) {
    throw new Error(`${from} lists ${dealDescription(twice)} twice, which walks the same deal twice. List each ${typeof twice === 'string' ? 'seed' : 'deal'} once.`);
  }
  return deals;
}

function dealProblem(deal: SmokeDeal): string | undefined {
  if (dealSeed(deal).trim() === '') return 'has a blank seed. A seed is any text that is not blank, such as "7" or "opening".';
  if (typeof deal === 'string') return undefined;
  return countProblem(deal.seed, deal.players) ?? optionsProblem(deal.seed, deal.gameOptions) ?? stepsProblem(deal.seed, deal.steps);
}

function stepsProblem(seed: string, steps: number | undefined): string | undefined {
  if (steps === undefined || (Number.isInteger(steps) && steps >= 1)) return undefined;
  return `walks "${seed}" for ${JSON.stringify(steps)} steps, which is not a number of steps. Name how many steps the walk takes on the deal, such as 60.`;
}

function countProblem(seed: string, players: number | undefined): string | undefined {
  if (players === undefined || (Number.isInteger(players) && players >= 1)) return undefined;
  return `deals "${seed}" at ${players} players, which is not a number of players. Name how many players sit at the deal, such as 3.`;
}

function optionsProblem(seed: string, options: unknown): string | undefined {
  if (options === undefined || (typeof options === 'object' && options !== null && !Array.isArray(options))) return undefined;
  return (
    `deals "${seed}" with game options ${JSON.stringify(options)}, which do not name any option. ` +
    "Name each option by its id in boardsmith.json, such as { gameOptions: { tower: 'Tar Works' } }."
  );
}

export const dealSeed = (deal: SmokeDeal) => (typeof deal === 'string' ? deal : deal.seed);

export const smokeDealSteps = (deal: SmokeDeal, specSteps: number) => (typeof deal === 'string' ? specSteps : (deal.steps ?? specSteps));

export function smokeDealPlayers(deal: SmokeDeal, seats: { min: number; max: number }): number {
  if (typeof deal === 'string' || deal.players === undefined) return seats.min;
  if (deal.players >= seats.min && deal.players <= seats.max) return deal.players;
  throw new Error(
    `The deal of seed "${deal.seed}" at ${deal.players} players cannot be dealt: this game seats ${seats.min} to ${seats.max}. ` +
      `Choose a count from ${seats.min} to ${seats.max}.`,
  );
}

export interface DealOptionField {
  readonly id: string;
  readonly kind: 'select' | 'checkbox' | 'text';
  readonly state: number | boolean | string;
  readonly choices: readonly string[];
}

export type DealOptionState = Pick<DealOptionField, 'id' | 'kind' | 'state'>;

export function dealOptionStates(fields: readonly DealOptionField[], deal: SmokeDeal): DealOptionState[] {
  const named = typeof deal === 'string' ? {} : (deal.gameOptions ?? {});
  const undeclared = Object.keys(named).find((id) => !fields.some((field) => field.id === id));
  if (undeclared !== undefined) {
    const declared = fields.length === 0 ? 'none' : fields.map((field) => `"${field.id}"`).join(', ');
    throw new Error(`The deal of ${dealName(deal)} names game option "${undeclared}", which this game does not declare. It declares ${declared}.`);
  }
  return fields.map(({ id, kind, state, choices }) => {
    if (!Object.hasOwn(named, id)) return { id, kind, state };
    const set = (problem: string) => new Error(`The deal of ${dealName(deal)} sets game option "${id}" to ${JSON.stringify(named[id])}, ${problem}.`);
    return { id, kind, state: fieldState(kind, choices, named[id], set) };
  });
}

function fieldState(kind: DealOptionField['kind'], choices: readonly string[], value: unknown, set: (problem: string) => Error): number | boolean | string {
  if (kind === 'text') return String(value);
  if (kind === 'checkbox') {
    if (value === true || value === 'true') return true;
    if (value === false || value === 'false') return false;
    throw set('which is not true or false');
  }
  const index = choices.indexOf(String(value));
  if (index === -1) throw set(`which is not one of its choices: ${choices.join(', ')}`);
  return index;
}

export function smokeActions(actions: readonly string[]): string[] {
  const from = `\`actions\` in ${SMOKE_SPEC_PATH}`;
  if (actions.some((name) => name.trim() === '')) throw new Error(`${from} has a blank name. Name each action as its rules do, such as "greet".`);
  const twice = actions.find((name, i) => actions.indexOf(name) !== i);
  if (twice !== undefined) throw new Error(`${from} lists "${twice}" twice. List each action once.`);
  return [...actions];
}

export function smokeWorldSeats(seats: number | readonly number[] | undefined): number[] | undefined {
  if (seats === undefined) return undefined;
  const from = `\`seats\` in ${SMOKE_SPEC_PATH}`;
  if (typeof seats === 'number') {
    if (!Number.isInteger(seats) || seats < 1) {
      throw new Error(
        `${from} is ${seats}, which is not a number of seats. Give how many seats the walk plays, such as 2, or list them, such as [1, 4].`,
      );
    }
    return Array.from({ length: seats }, (_, i) => i + 1);
  }
  if (seats.length === 0) throw new Error(`${from} is an empty list, so the walk would play no seat. List at least one, or leave \`seats\` out to play one.`);
  const notASeat = seats.find((seat) => !Number.isInteger(seat) || seat < 1);
  if (notASeat !== undefined) throw new Error(`${from} lists ${notASeat}, which is not a seat. Seats are numbered from 1.`);
  const twice = seats.find((seat, i) => seats.indexOf(seat) !== i);
  if (twice !== undefined) throw new Error(`${from} lists seat ${twice} twice. List each seat once.`);
  return [...seats];
}

const WALK_BASE_MS = 600_000;

const WALK_DEAL_MS = 90_000;

const WALK_STEP_MS = 10_000;

// Node fires a timer with a longer delay at once.
const LONGEST_TIMER_MS = 2_147_483_647;

// A hang guard sized to the walk; the walk's own checks catch a stuck game sooner (#1601).
export function smokeWalkLimit(steps: readonly number[], seats: readonly number[] | undefined): number {
  const perDeal = steps.reduce((sum, count) => sum + WALK_DEAL_MS + count * WALK_STEP_MS, 0);
  return Math.min(LONGEST_TIMER_MS, WALK_BASE_MS + (seats?.length ?? 1) * perDeal);
}

export function smokeSteps(steps: number): number {
  return parsePositiveWholeNumber(`\`steps\` in ${SMOKE_SPEC_PATH}`, String(steps));
}

interface SmokeStall {
  readonly step: number;
  readonly seed: string | null;
  readonly seconds: number;
}

/**
 * What a function in a spec's `inputs` may read of the page while the walk answers a field (#470):
 * what a player sees there, and nothing it could press.
 */
export interface SmokeInputView {
  /**
   * The text of each visible element `selector` matches in the game's frame, in page order, as a
   * player reads it: whitespace collapsed, blank ones left out.
   */
  texts(selector: string): Promise<string[]>;
  /**
   * The other seats the walk plays in a world (`seats`, #471), so an input can name a player standing
   * with this one, as a friend playing alongside knows their name. Empty at a table, and in a world
   * walked from one seat.
   */
  readonly otherSeats: readonly number[];
  /**
   * The seed of the deal being walked, one of the spec's `seed` (#1598), so an input can choose
   * differently in each deal, as a choice that decides which actions a game offers needs. Null in a
   * world, which `boardsmith dev` deals itself.
   */
  readonly seed: string | null;
}

/**
 * The value the walk types in one text or number field (#470), or the label of the choice it
 * presses for a pick of choices (#1598): the text or number itself, or a function of what the page shows, for a value only known once the game is under way (the name of
 * a player standing in the same square). The function returns nothing when the page gives no value
 * yet; the walk then cancels the action and takes it again once it gives one, or once the game has
 * moved on. The walk may ask it before opening the action as well as when typing (#471), so it only
 * reads the page. A list of values for a text or number field is tried in order, the next one each
 * time the game refuses the action, for a value whose legality depends on the whole position (#1663),
 * and a function may return one, to read the position and still have values tried in turn (#1682).
 */
export type SmokeInput = SmokeValue | ((view: SmokeInputView) => SmokeValue | undefined | Promise<SmokeValue | undefined>);

/** A value a spec's input gives: the text or number to type, or a list of them to try in turn (#1663). */
type SmokeValue = string | number | readonly (string | number)[];

/** The spec's `inputs`: for each action, by the name its rules give it, the value for each of its fields, by pick name. */
export type SmokeInputs = Readonly<Record<string, Readonly<Record<string, SmokeInput>>>>;

type FieldKind = 'text' | 'number' | 'choice';

export type TypedValue = { readonly field: string; readonly value: string; readonly kind: FieldKind } & (
  | { readonly from: 'inputs'; readonly values: readonly string[] }
  | { readonly from: 'walk' }
);

type GivenValue = { readonly value: string; readonly values: readonly string[] };

type InputAnswer = GivenValue | { readonly wanting: true } | { readonly problem: string };

const inputName = (action: string, field: string) => `\`inputs.${action}.${field}\``;

export async function inputFor(
  inputs: SmokeInputs,
  action: string,
  field: string,
  kind: FieldKind,
  view: SmokeInputView,
  refused: number,
): Promise<InputAnswer | undefined> {
  if (!Object.hasOwn(inputs, action) || !Object.hasOwn(inputs[action], field)) return undefined;
  const input = inputs[action][field];
  let given: SmokeValue | undefined;
  try {
    given = typeof input === 'function' ? await input(view) : input;
  } catch (error) {
    // A page that stopped answering ends the walk, as any such read does (#618).
    if (error instanceof PageFrozen) throw error;
    const said = error instanceof Error ? error.message.split('\n')[0] : String(error);
    return { problem: `${inputName(action, field)} in ${SMOKE_SPEC_PATH} failed while the walk answered "${action}": ${said}` };
  }
  return Array.isArray(given) ? listAnswer(given, refused, kind, action, field) : oneAnswer(String(given ?? ''), kind, action, field);
}

function oneAnswer(text: string, kind: FieldKind, action: string, field: string): InputAnswer {
  const answer = answerOf(text, kind, action, field);
  return 'value' in answer ? { ...answer, values: [answer.value] } : answer;
}

function listAnswer(values: readonly (string | number)[], refused: number, kind: FieldKind, action: string, field: string): InputAnswer {
  if (kind === 'choice') {
    return { problem: `${inputName(action, field)} in ${SMOKE_SPEC_PATH} gives a list for a pick of choices. Give the one label to press, or choose by \`seed\` with a function.` };
  }
  if (values.length === 0) {
    return { problem: `${inputName(action, field)} in ${SMOKE_SPEC_PATH} gives an empty list. Give the values to try, in order, such as [-1, 1, -2, 2].` };
  }
  if (values.some((value) => String(value).trim() === '')) {
    return {
      problem: `${inputName(action, field)} in ${SMOKE_SPEC_PATH} gives a blank value in its list, so the walk would type nothing there. Give the text a player types in that field.`,
    };
  }
  const texts: string[] = [];
  for (const value of values) {
    const answer = answerOf(String(value), kind, action, field);
    if (!('value' in answer)) return answer;
    texts.push(answer.value);
  }
  return { value: texts[Math.min(refused, texts.length - 1)], values: texts };
}

export function typedFrom(given: GivenValue, attempts: SeatAttempts, action: string, field: string, kind: FieldKind): TypedValue {
  const refusedList = attempts.refusedLists.get(action)?.get(field);
  if (refusedList === undefined || refusedList === listKey(given.values)) return { field, value: given.value, from: 'inputs', values: given.values, kind };
  forgetRefusals(attempts, action);
  return { field, value: given.values[0], from: 'inputs', values: given.values, kind };
}

const listKey = (values: readonly string[]) => JSON.stringify(values);

function forgetRefusals(attempts: SeatAttempts, action: string): void {
  attempts.refused.delete(action);
  attempts.refusedLists.delete(action);
}

function answerOf(text: string, kind: FieldKind, action: string, field: string): { readonly value: string } | { readonly wanting: true } | { readonly problem: string } {
  if (text.trim() === '') return { wanting: true };
  if (kind !== 'number') return { value: text };
  if (!Number.isFinite(Number(text))) {
    return { problem: `${inputName(action, field)} in ${SMOKE_SPEC_PATH} gives "${text}" for a number field. Give a number, such as 7.` };
  }
  return { value: text.trim() };
}

export function choiceNotOffered(action: string, field: string, value: string, offered: readonly string[]): string {
  return (
    `${inputName(action, field)} in ${SMOKE_SPEC_PATH} gives "${value}", but the pick offers no choice labelled that: ` +
    `it offers ${offered.length === 0 ? 'none' : quoted(offered)}. Give the label of a choice as the panel shows it, and one in a ` +
    'category by its path, such as "Sheriffs / Hale".'
  );
}

export async function readyToTake(walk: SmokeWalk, name: string, view: SmokeInputView): Promise<boolean> {
  if (!Object.hasOwn(walk.inputs, name)) return false;
  const reads = Object.keys(walk.inputs[name]).filter((field) => typeof walk.inputs[name][field] === 'function');
  if (reads.length === 0) return false;
  const kinds = walk.fieldsMet.get(name);
  const given = await Promise.all(reads.map((field) => inputFor(walk.inputs, name, field, kinds?.get(field) ?? 'text', view, 0)));
  return given.every((answer) => answer !== undefined && 'value' in answer);
}

export function recordGreyed(walk: SmokeWalk, greyed: ReadonlyArray<readonly [string, string | undefined]>): void {
  for (const [name, reason] of greyed) {
    if (reason === undefined) continue;
    walk.greyed.set(name, [...(walk.greyed.get(name) ?? []).filter((given) => given !== reason), reason]);
  }
}

export function actionFailed(action: string, error: string | undefined, typed: readonly TypedValue[], refused: number): string {
  const each = refused > 0 ? ` The game refused each of the ${refused + 1} values the walk entered.` : '';
  const said = typed.map(({ field, value, from }) =>
    from === 'inputs'
      ? ` The walk typed "${value}" in its field "${field}", as ${inputName(action, field)} in ${SMOKE_SPEC_PATH} gives it.`
      : ` The walk typed "${value}" in its field "${field}".`,
  );
  // A crash in the rules is not the game asking for another value, so it gets no hint to give one.
  const crashed = error?.startsWith(rulesErrorSentence(action)) ?? false;
  const hint = !crashed && typed.some(({ from }) => from === 'walk')
    ? ` If the game needs a particular value there, such as a name the board shows, give it in \`inputs\` in ${SMOKE_SPEC_PATH}.`
    : '';
  return `The panel offered "${action}", and taking it failed: ${error ?? 'no reason given'}${each}${said.join('')}${hint}`;
}

export interface SmokeWalk {
  readonly listed: readonly string[];
  // A declared action seen enabled is required anyway, so a declaration cannot hide an offered action that does nothing.
  readonly unreachable: Readonly<Record<string, string>>;
  readonly offered: Set<string>;
  readonly enabled: Set<string>;
  readonly taken: Set<string>;
  readonly steps: number;
  readonly errors: string[];
  readonly seeds: SmokeDeal[];
  readonly stalls: SmokeStall[];
  readonly inputs: SmokeInputs;
  readonly wanting: Map<string, string>;
  readonly fieldsMet: Map<string, Map<string, FieldKind>>;
  readonly greyed: Map<string, string[]>;
  readonly seats: number[];
  readonly sideways: Set<string>;
  readonly closedBar: Record<SmokeLayout, ClosedBarStarts>;
}

export type SmokeLayout = 'desktop' | 'phone';

const LAYOUTS: readonly SmokeLayout[] = ['desktop', 'phone'];

export interface ClosedBarStarts {
  readonly panel: Set<string>;
  readonly board: Set<string>;
  readonly tried: Set<string>;
}

// Never on a phone twice running, or an action offered every turn would keep later steps off desktop (#1827).
export function closedBarLayout(walk: SmokeWalk, enabled: readonly string[], last: SmokeLayout | undefined): SmokeLayout {
  const started = (layout: SmokeLayout, name: string) => walk.closedBar[layout].panel.has(name) || walk.closedBar[layout].board.has(name);
  return last !== 'phone' && enabled.some((name) => started('desktop', name) && !started('phone', name)) ? 'phone' : 'desktop';
}

export function noClosedBarStarts(): Record<SmokeLayout, ClosedBarStarts> {
  const none = (): ClosedBarStarts => ({ panel: new Set(), board: new Set(), tried: new Set() });
  return { desktop: none(), phone: none() };
}

const quoted = (names: readonly string[]) => names.map((n) => `"${n}"`).join(', ');

const listed = (items: readonly (string | number)[]) =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

export function note(walk: SmokeWalk, problem: string): void {
  if (!walk.errors.includes(problem)) walk.errors.push(problem);
}

export interface ResolvedAction {
  readonly action: string;
  readonly success: boolean;
  readonly error?: string;
}

export function selectionsDiffer(board: readonly string[], panel: string | null, after: string): string | undefined {
  const marked = [...new Set(board)];
  if (marked.length === 0 || (marked.length === 1 && marked[0] === panel)) return undefined;
  return (
    `The board showed ${quoted(marked)} selected while the Action Panel had ${panel === null ? 'nothing' : `"${panel}"`} selected, ${after}. ` +
    'The board and the panel show one shared selection: select a thing with actionController.select(), and mark the thing ' +
    'actionController.selection names with selectedAttrs().'
  );
}

export interface ResolvedMemory {
  readonly resolved: Map<string, number>;
  lastResolved: string | undefined;
  readonly failed: Set<string>;
  readonly refusals: Set<string>;
  moves: number;
}

export interface SeatAttempts {
  readonly refused: Map<string, number>;
  readonly refusedLists: Map<string, Map<string, string>>;
  readonly typed: Map<string, TypedValue[]>;
}

const NUMBER_TRIES = 3;

export function recordResolved(resolved: readonly ResolvedAction[], walk: SmokeWalk, memory: ResolvedMemory, attempts: SeatAttempts, where = ''): void {
  for (const { action, success, error } of resolved) {
    walk.offered.add(action);
    walk.enabled.add(action);
    walk.wanting.delete(action);
    const typed = attempts.typed.get(action) ?? [];
    attempts.typed.delete(action);
    if (success) {
      memory.moves++;
      forgetRefusals(attempts, action);
      walk.taken.add(action);
      memory.resolved.set(action, (memory.resolved.get(action) ?? 0) + 1);
      memory.lastResolved = action;
    } else if (!refusedAValue(action, error, typed, memory, attempts)) {
      memory.failed.add(action);
      note(walk, `${where}${actionFailed(action, error, typed, attempts.refused.get(action) ?? 0)}`);
    }
  }
}

export function recordPutOff(walk: SmokeWalk, seats: Iterable<SeatAttempts>, action: string, field: string): void {
  walk.wanting.set(action, field);
  for (const attempts of seats) forgetRefusals(attempts, action);
}

function refusedAValue(
  action: string,
  error: string | undefined,
  typed: readonly TypedValue[],
  memory: ResolvedMemory,
  attempts: SeatAttempts,
): boolean {
  const refused = attempts.refused.get(action) ?? 0;
  const tries = Math.max(
    typed.some(({ from, kind }) => from === 'walk' && kind === 'number') ? NUMBER_TRIES : 1,
    ...typed.map((t) => (t.from === 'inputs' ? t.values.length : 1)),
  );
  if (refused >= tries - 1) return false;
  if (error === undefined || error.startsWith(rulesErrorSentence(action))) return false;
  attempts.refused.set(action, refused + 1);
  const lists = new Map<string, string>();
  for (const t of typed) if (t.from === 'inputs') lists.set(t.field, listKey(t.values));
  attempts.refusedLists.set(action, lists);
  memory.refusals.add(error);
  return true;
}

function dealtFrom(seeds: readonly SmokeDeal[], then = 'then'): string {
  return seeds.length === 0 ? '' : `dealt from ${seeds.map(dealName).join(`, ${then} from `)}`;
}

const atATable = (walk: SmokeWalk) => walk.seeds.length > 0;

const tableStall = (walk: SmokeWalk) => walk.stalls.find((stall) => stall.seed !== null);

export function stepAt(step: number, seed: string | null): string {
  return `at step ${step}${seed === null ? '' : ` of the game dealt from seed "${seed}"`}`;
}

function stalled(stall: SmokeStall): string {
  return (
    `The game stalled ${stepAt(stall.step, stall.seed)}: no seat was offered anything for ` +
    `${stall.seconds}s, and the game was not over, so the players at that table could never finish it. Run \`boardsmith ` +
    'smoke` to watch where the game stops offering actions: a step no seat can act in, or one waiting on something no player does.'
  );
}

function whatToDo(walk: SmokeWalk, opening: string, gettingThere: string, bringsIt: string): string {
  const chooseASeed = atATable(walk)
    ? ` If the deal decides ${bringsIt === 'offers it' ? 'whether it is offered' : 'it'} (the cards a player is dealt, say), ` +
      `choose a seed whose deal ${bringsIt}, and list it in \`seed\` there.`
    : '';
  const secondSeat =
    !atATable(walk) && walk.seats.length < 2
      ? ' If it needs another player there too, list the seats the walk plays in `seats` there, choosing seats the world brings together.'
      : '';
  const ownSteps = walk.seeds.some((deal) => typeof deal !== 'string' && deal.steps !== undefined) ? ', or the `steps` of a deal that names its own' : '';
  return (
    `${opening} If a fresh game takes longer to ${gettingThere}, raise \`steps\` in ${SMOKE_SPEC_PATH}${ownSteps}.${chooseASeed}${secondSeat} ` +
    `If no walk from a fresh game can reach it ${atATable(walk) ? 'whatever the deal ' : ''}(it needs a long game, or a position ` +
    'play does not get to), name it in `unreachable` there with the reason.'
  );
}

function stepsWalked(walk: SmokeWalk): { shared: number | undefined; deals: SmokeDeal[] } {
  const counts = new Set(walk.seeds.map((deal) => smokeDealSteps(deal, walk.steps)));
  if (counts.size > 1) {
    const deals = walk.seeds.map((deal) => ({ ...(typeof deal === 'string' ? { seed: deal } : deal), steps: smokeDealSteps(deal, walk.steps) }));
    return { shared: undefined, deals };
  }
  const deals = walk.seeds.map((deal) => (typeof deal === 'string' ? deal : { ...deal, steps: undefined }));
  return { shared: [...counts][0] ?? walk.steps, deals };
}

function freshGames(walk: SmokeWalk): string {
  const { shared, deals } = stepsWalked(walk);
  return `${shared === undefined ? '' : `in ${shared} steps `}from a fresh game${atATable(walk) ? ` ${dealtFrom(deals, 'nor')}` : ''}`;
}

function walkedFor(walk: SmokeWalk): string {
  const { shared, deals } = stepsWalked(walk);
  return shared === undefined ? `on any deal it walked, ${dealtFrom(deals)}` : `in ${shared} steps`;
}

function neverOffered(walk: SmokeWalk, name: string): string {
  if (tableStall(walk) !== undefined) {
    return `The walk never saw "${name}" offered: the game stalled first (above), so more \`steps\` would not help. Fix the stall, then run it again.`;
  }
  const [stall] = walk.stalls;
  if (stall !== undefined) {
    return (
      `The walk never saw "${name}" offered. It stopped at step ${stall.step}, because no seat had been offered anything for ` +
      `${stall.seconds}s, so more \`steps\` would not help. Run \`boardsmith smoke\` to watch where the game stops offering ` +
      'actions: a step no seat can act in, or one waiting on something no player does. Fix that, then run it again.'
    );
  }
  const advice = whatToDo(walk, `The walk never saw "${name}" offered ${freshGames(walk)}.`, 'reach it', 'offers it');
  return `${advice} If the game no longer has it, remove it from \`actions\`.`;
}

const GREYED_REASONS = 3;

function onlyGreyed(walk: SmokeWalk, name: string): string {
  const reasons = walk.greyed.get(name) ?? [];
  const latest = reasons.slice(-GREYED_REASONS).map((reason) => `"${reason}"`);
  const more = reasons.length > GREYED_REASONS ? ` (and ${reasons.length - GREYED_REASONS} more)` : '';
  const said =
    reasons.length === 0
      ? 'The panel gave no reason.'
      : reasons.length === 1
        ? `The panel said why: ${latest[0]}`
        : `The panel gave these reasons, the latest last: ${latest.join('; ')}${more}`;
  const opening = `The panel offered "${name}" only greyed out ${freshGames(walk)}, so the walk could never take it. ${said}`;
  return whatToDo(walk, opening, 'get past that', 'lets a player take it');
}

function excused(walk: SmokeWalk, name: string): boolean {
  return Object.hasOwn(walk.unreachable, name) && !walk.enabled.has(name);
}

function requiredUntaken(walk: SmokeWalk): string[] {
  return walk.listed.filter((name) => !walk.taken.has(name) && !excused(walk, name));
}

function inputProblems(walk: SmokeWalk): string[] {
  const problems: string[] = [];
  for (const [action, fields] of Object.entries(walk.inputs)) {
    if (!walk.listed.includes(action)) {
      problems.push(
        `${SMOKE_SPEC_PATH} gives \`inputs\` for "${action}", but \`actions\` does not list it. Name the action as \`actions\` ` +
          'does, or remove it from `inputs` if the game no longer has it.',
      );
      continue;
    }
    for (const [field, input] of Object.entries(fields)) {
      const problem = fieldInputProblem(walk, action, field, input);
      if (problem !== undefined) problems.push(problem);
    }
  }
  return problems;
}

function fieldInputProblem(walk: SmokeWalk, action: string, field: string, input: SmokeInput): string | undefined {
  // An action taken without the walk opening it was taken in one press, so it has no fields (#926).
  const met = walk.fieldsMet.get(action) ?? new Map<string, FieldKind>();
  if ((met.size > 0 || walk.taken.has(action)) && !met.has(field)) {
    return (
      `${inputName(action, field)} in ${SMOKE_SPEC_PATH} names a field the walk never met in "${action}", whose fields it ` +
      `met are ${met.size === 0 ? 'none' : quoted([...met.keys()].sort())}. Name the field by the pick name its rules give it.`
    );
  }
  if (typeof input === 'string' && input.trim() === '') {
    return `${inputName(action, field)} in ${SMOKE_SPEC_PATH} is blank, so the walk would type nothing there. Give the text a player types in that field.`;
  }
  return undefined;
}

function declarationProblems(walk: SmokeWalk): string[] {
  const problems: string[] = [];
  if (walk.listed.length > 0 && walk.listed.every((name) => Object.hasOwn(walk.unreachable, name))) {
    problems.push(
      `${SMOKE_SPEC_PATH} names every action in \`actions\` in \`unreachable\`, so the walk would require none of them. ` +
        'A fresh game offers at least the first action a player takes: take the ones a walk reaches out of `unreachable`.',
    );
  }
  for (const [name, reason] of Object.entries(walk.unreachable)) {
    if (!walk.listed.includes(name)) {
      problems.push(
        `${SMOKE_SPEC_PATH} names "${name}" in \`unreachable\`, but \`actions\` does not list it. \`actions\` lists every action ` +
          `the game has; add it there, or remove it from \`unreachable\` if the game no longer has it.`,
      );
    } else if (reason.trim().split(/\s+/).filter(Boolean).length < REASON_MIN_WORDS) {
      problems.push(
        `${SMOKE_SPEC_PATH} names "${name}" in \`unreachable\` without saying why. Write a sentence saying what game state ` +
          'offers it and why a walk from a fresh game does not get there.',
      );
    }
  }
  return problems;
}

function whyNotTaken(walk: SmokeWalk, name: string): string {
  if (!walk.offered.has(name)) return neverOffered(walk, name);
  if (!walk.enabled.has(name)) return onlyGreyed(walk, name);
  const field = walk.wanting.get(name);
  if (field !== undefined) {
    return (
      `The panel offered "${name}", but the walk never took it ${walkedFor(walk)}: when it last opened it, ` +
      `${inputName(name, field)} in ${SMOKE_SPEC_PATH} gave no text for its field "${field}", so the walk cancelled it. ` +
      'Make it return the text a player would type there whenever the game offers the action.'
    );
  }
  return `The panel offered "${name}", but the walk never took it ${walkedFor(walk)}. The errors above, if any, say why.`;
}

export function smokeProblems(walk: SmokeWalk): string[] {
  const problems = [...walk.errors, ...declarationProblems(walk), ...inputProblems(walk)];
  const stall = tableStall(walk);
  if (stall !== undefined) problems.push(stalled(stall));
  const unlisted = [...walk.offered].filter((name) => !walk.listed.includes(name)).sort();
  if (unlisted.length > 0) {
    problems.push(
      `The game offered ${quoted(unlisted)}, which ${SMOKE_SPEC_PATH} does not list. ` +
        `Add ${unlisted.length === 1 ? 'it' : 'them'} to \`actions\` there.`,
    );
  }
  for (const name of requiredUntaken(walk)) problems.push(whyNotTaken(walk, name));
  return problems;
}

export function smokeFailure(walk: SmokeWalk, problems: readonly string[]): string {
  const dealt = walk.seeds.length === 0 ? '' : `, ${dealtFrom(walk.seeds)},`;
  const found = problems.length === 1 ? 'a problem' : `${problems.length} problems`;
  return `The smoke walk${dealt} found ${found}:\n${problems.map((p) => `  - ${p}`).join('\n')}`;
}

export interface SmokeRecord {
  readonly seeds: SmokeDeal[];
  readonly seats: number[];
  readonly taken: string[];
  readonly controls: number;
  readonly games: number;
  readonly excused: Array<{ action: string; reason: string }>;
  readonly reachedAnyway: string[];
  readonly panelOnly: Array<{ action: string; layouts: SmokeLayout[] }>;
}

export function smokeRecord(walk: SmokeWalk, played: { controls: number; games: number }): SmokeRecord {
  const declared = Object.keys(walk.unreachable).sort();
  return {
    seeds: [...walk.seeds],
    seats: [...walk.seats],
    taken: [...walk.taken].sort(),
    controls: played.controls,
    games: played.games,
    excused: declared
      .filter((name) => !walk.taken.has(name) && excused(walk, name))
      .map((action) => ({ action, reason: walk.unreachable[action].trim() })),
    reachedAnyway: declared.filter((name) => walk.taken.has(name)),
    panelOnly: [...new Set(LAYOUTS.flatMap((layout) => [...walk.closedBar[layout].panel]))].sort().flatMap((action) => {
      const layouts = LAYOUTS.filter((layout) => walk.closedBar[layout].panel.has(action) && !walk.closedBar[layout].board.has(action));
      return layouts.length === 0 ? [] : [{ action, layouts }];
    }),
  };
}

// A warning, not a failure: crediting a start to a board press is a heuristic.
function panelOnlyNote(panelOnly: SmokeRecord['panelOnly']): string {
  if (panelOnly.length === 0) return '';
  const them = (count: number) => (count === 1 ? 'it' : 'them');
  const sentences = [
    { layouts: 'desktop,phone', opening: 'Smoke' },
    { layouts: 'desktop', opening: 'At desktop size, smoke' },
    { layouts: 'phone', opening: 'On a phone, smoke' },
  ].flatMap(({ layouts, opening }) => {
    const names = panelOnly.filter((entry) => entry.layouts.join() === layouts).map((entry) => entry.action);
    return names.length === 0 ? [] : [`${opening} used the panel to start ${quoted(names)} and saw no board start for ${them(names.length)}.`];
  });
  return ` ${sentences.join(' ')} Check the board offers ${them(panelOnly.length)}, or drop actionBarStartsCollapsed.`;
}

export function smokeSummary(record: SmokeRecord): string {
  const took = record.taken.length === 0 ? 'no action' : quoted(record.taken);
  const pressed = `${record.controls} board control${record.controls === 1 ? '' : 's'}`;
  const deals = Math.max(1, record.seeds.length);
  const games =
    record.games > deals ? `, over ${record.games} games (a new one each time a game ended with listed actions still to take)` : '';
  const dealt = record.seeds.length === 0 ? '' : ` and ${dealtFrom(record.seeds)}`;
  const excusedNote =
    record.excused.length > 0
      ? ` Not required, as ${SMOKE_SPEC_PATH} says a walk from a fresh game cannot reach them: ` +
        `${record.excused.map(({ action, reason }) => `"${action}" ("${reason}")`).join('; ')}.`
      : '';
  const reached =
    record.reachedAnyway.length > 0
      ? ` The walk took ${quoted(record.reachedAnyway)}, which ${SMOKE_SPEC_PATH} says a walk from a fresh game cannot ` +
        `reach: remove ${record.reachedAnyway.length === 1 ? 'it' : 'them'} from \`unreachable\` there, so the walk requires ` +
        `${record.reachedAnyway.length === 1 ? 'it' : 'them'}.`
      : '';
  return `Served by \`boardsmith dev\` from a fresh start${dealt}, ${whoPlayed(record)} took ${took} and pressed ${pressed}, with no error${games}.${excusedNote}${reached}${panelOnlyNote(record.panelOnly)}`;
}

function whoPlayed(record: SmokeRecord): string {
  return record.seats.length > 1 ? `players at seats ${listed(record.seats)}` : 'a seated player';
}

export const MOST_ANSWERS = 50;

const STUCK_AFTER = 3;

interface AnswerTrail {
  readonly name: string;
  readonly where: string;
  readonly pressed: string[];
  readonly shown: Set<string>;
  before: string;
  unchanged: number;
}

export function startAnswering(name: string, where: string, panel: string): AnswerTrail {
  return { name, where, pressed: [], shown: new Set([`${panel}\u0000`]), before: panel, unchanged: 0 };
}

// A repeated panel state with the same picks ends it, since the walk answers a state the same way and would loop forever.
export function answered(trail: AnswerTrail, answer: string | undefined, after: string, picked: readonly string[]): string | undefined {
  const { name, where } = trail;
  if (answer === undefined) return `The panel opened "${name}" ${where} and offered nothing to choose or press: ${after}`;
  trail.pressed.push(answer);
  trail.unchanged = after === trail.before ? trail.unchanged + 1 : 0;
  if (trail.unchanged >= STUCK_AFTER) return `The panel opened "${name}" ${where}, and pressing its choices changed nothing: ${after}`;
  const state = `${after}\u0000${[...picked].sort().join('\u0000')}`;
  if (after !== trail.before && trail.shown.has(state)) {
    return (
      `Answering "${name}" ${where} went round in a loop: pressing ${quoted(trail.pressed)} brought its panel back to a ` +
      `state it had shown before ("${after}"), so the action never finishes that way.`
    );
  }
  if (trail.pressed.length >= MOST_ANSWERS) {
    return (
      `Answering "${name}" ${where} took ${MOST_ANSWERS} presses and the action was still open. The last ones: ` +
      `${quoted(trail.pressed.slice(-10))}. Its panel: ${after}`
    );
  }
  trail.shown.add(state);
  trail.before = after;
  return undefined;
}

export function walkStopped(error: unknown, waited: number, at?: { step: number; seed: string | null }): string {
  const where = at === undefined ? '' : ` ${stepAt(at.step, at.seed)}`;
  const said = error instanceof Error ? error.message.split('\n')[0] : String(error);
  const why =
    ranOut(error)
      ? `the page did not answer within ${waited}s (${said}). Run \`boardsmith smoke\` to watch that step.`
      : said;
  return `The walk could not go on${where}: ${why}`;
}
