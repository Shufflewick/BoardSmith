import { SeededRandom } from '../utils/random.js';
import { BOT_LEVELS, definitionOf, key, listOffers, optionalMoves, playInPlace, specOf, walk, type Bot, type BotLevel, type BotMove, type GameRules, type Move, type Moves } from './moves.js';
import { availableMoves, candidates } from './picking.js';
import { randomTools, seatRefusal, type Json, type State, type Tools } from './state.js';
import type { Views } from './schema.js';
import { viewOf } from './views.js';

const EXPLORATION = Math.SQRT2;
// Forced moves played in a row before the position is scored, so a game where every move is forced cannot run forever.
const FORCED_LIMIT = 100;

/** What a bot is asked: its seat's view, as a host builds it from the state and the schema, and a seed that makes its answer the same wherever it runs. */
export interface BotRequest {
  readonly view: Json;
  readonly seats: number;
  readonly seat: number;
  readonly seed: string;
  readonly level: BotLevel;
}

/** The move a bot chose, ready to submit for its seat, or why it has none. */
export type BotAnswer = { readonly ok: true; readonly move: string; readonly picks: Readonly<Record<string, Json>> } | { readonly ok: false; readonly reason: string };

interface Choice {
  readonly seat: number;
  readonly move: string;
  readonly picks: Readonly<Record<string, Json>>;
}

interface Node {
  readonly choice: Choice | null;
  visits: number;
  // The total score of the seat that made this node's move, over every playout through it.
  reward: number;
  readonly children: Map<string, Node>;
  // The passes that went on from here, and how many of them listed each move, so a move a guess left out is not explored as if it had been passed over.
  steps: number;
  readonly listed: Map<string, number>;
}

const node = (choice: Choice | null): Node => ({ choice, visits: 0, reward: 0, children: new Map(), steps: 0, listed: new Map() });

// Depth first through each available move's picks, working out each stage's options once for the picks before it. `order` sets what is tried first; `found` returning true stops the walk.
function eachMove<T>(game: GameRules<T>, state: State<T>, seats: readonly number[], order: <X>(items: X[]) => X[], found: (choice: Choice) => boolean): void {
  // A seat's optional moves are tried only when it can make no other, since a repeatable one can win the search every time while a required move stays open.
  const optional = optionalMoves(game);
  const open = availableMoves(listOffers(game, state)).filter(({ seat }) => seats.includes(seat));
  const moved = new Set<number>();
  const walkAll = (moves: { readonly seat: number; readonly move: string }[]): boolean => order(moves).some(({ seat, move }) => walkMove(game, state, seat, move, order, (choice) => moved.add(seat) && found(choice)));
  if (walkAll(open.filter(({ move }) => !optional.includes(move)))) return;
  walkAll(open.filter(({ seat, move }) => optional.includes(move) && !moved.has(seat)));
}

function walkMove<T>(game: GameRules<T>, state: State<T>, seat: number, move: string, order: <X>(items: X[]) => X[], found: (choice: Choice) => boolean): boolean {
  const definition = definitionOf(game.moves[move] as Move<unknown>);
  const follow = (index: number, picks: Record<string, unknown>): boolean => {
    const context = { state: state.data, seat, seats: Object.keys(state.steps).length, picks };
    if (index === definition.stages.length) return definition.checks.every((check) => check(context) === true) && found({ seat, move, picks: picks as Record<string, Json> });
    const stage = definition.stages[index]!;
    const options = candidates({ name: stage.name, ...specOf(move, seat, stage, context) });
    return order(options).some((option) => follow(index + 1, { ...picks, [stage.name]: option }));
  };
  return follow(0, {});
}

// The moves the search tries for these seats: the ones the game's bot lists, in its order, or else every move the rules offer, a seat's optional ones only when it can make no other.
function choices<T, W extends Views>(game: GameRules<T, W>, bot: Bot<T, W>, state: State<T>, seats: readonly number[]): Choice[] {
  if (bot.candidates === undefined) {
    const found: Choice[] = [];
    eachMove(game, state, seats, (items) => items, (choice) => found.push(choice) < 0);
    return found;
  }
  return moving(game, state, seats).flatMap((seat) => listedFor(bot, state, seat));
}

// The seats offered a move; the game's bot lists none for a seat whose picks the rules would all refuse.
const moving = <T>(game: GameRules<T>, state: State<T>, seats: readonly number[]): number[] => [...new Set(availableMoves(listOffers(game, state)).map((offer) => offer.seat).filter((one) => seats.includes(one)))];

const listedFor = <T, W extends Views>(bot: Bot<T, W>, state: State<T>, seat: number): Choice[] => bot.candidates!(state.data, seat).map(({ move, picks }) => ({ seat, move, picks: picks as Record<string, Json> }));

// A playout's next move, and whether it is the only one: a seat drawn at random, as without candidates, then one of the moves listed for it.
function playoutChoice<T, W extends Views>(game: GameRules<T, W>, bot: Bot<T, W>, state: State<T>, seats: readonly number[], random: SeededRandom): PlayoutChoice | null {
  if (bot.candidates === undefined) return randomChoice(game, state, seats, random);
  let chosen: Choice | null = null;
  for (const seat of random.shuffle(moving(game, state, seats))) {
    const listed = listedFor(bot, state, seat);
    if (listed.length === 0) continue;
    if (chosen !== null) return { choice: chosen, forced: false };
    chosen = random.pick(listed);
    if (listed.length > 1) return { choice: chosen, forced: false };
  }
  return chosen === null ? null : { choice: chosen, forced: onlyMove(game, state, seats) };
}

// Whether the rules offer these seats one move and no other, so a bot listing a single candidate where the rules offer more still makes a choice.
function onlyMove<T>(game: GameRules<T>, state: State<T>, seats: readonly number[]): boolean {
  let found = 0;
  eachMove(game, state, seats, (items) => items, () => (found += 1) > 1);
  return found === 1;
}

interface PlayoutChoice {
  readonly choice: Choice;
  readonly forced: boolean;
}

// A listed move is checked as a seat's submission would be, only when the search plays it, so a long list costs nothing for the moves never tried.
function checked<T, W extends Views>(game: GameRules<T, W>, bot: Bot<T, W>, state: State<T>, choice: Choice): Choice {
  if (bot.candidates === undefined) return choice;
  const walked = walk(game, state, choice);
  if (walked.ok && walked.next === null) return { ...choice, picks: walked.picks as Record<string, Json> };
  const refused = walked.ok ? `it has no pick for ${walked.next!.name}.` : walked.reason;
  throw new Error(`${game.name}'s bot listed a move seat ${choice.seat} cannot make: ${refused} List only moves the seat may make now.`);
}

const makeMove = <T, W extends Views>(game: GameRules<T, W>, bot: Bot<T, W>, state: State<T>, choice: Choice, tools: Tools): void => playInPlace(game, state, checked(game, bot, state, choice), tools);

// The first move found is the one played; the walk goes on only to learn whether there is a second.
function randomChoice<T>(game: GameRules<T>, state: State<T>, seats: readonly number[], random: SeededRandom): PlayoutChoice | null {
  let chosen: Choice | null = null;
  let forced = true;
  eachMove(game, state, seats, (items) => random.shuffle(items), (choice) => {
    if (chosen !== null) forced = false;
    chosen ??= choice;
    return !forced;
  });
  return chosen === null ? null : { choice: chosen, forced };
}

const ucb = (child: Node, parentVisits: number): number => child.reward / child.visits + EXPLORATION * Math.sqrt(Math.log(parentVisits) / child.visits);

/**
 * The move a bot makes for its seat. It sees only the seat's view, has the game's bot fill in what
 * the seat cannot see, and searches the moves on plain copies of that guess with nothing recorded.
 */
export function searchMove<T, W extends Views>(game: GameRules<T, W>, request: BotRequest): BotAnswer {
  const { bot } = game;
  if (bot === undefined) return { ok: false, reason: `${game.name} has no bot: give its rules a bot to fill in what a seat cannot see and score a position.` };
  if (!Object.hasOwn(BOT_LEVELS, request.level)) return { ok: false, reason: `There is no bot level "${request.level}". Ask for easy, medium or hard.` };
  const { seat, seats, seed } = request;
  const random = new SeededRandom(seed);
  let ids = 0;
  // Ids the search issues are not numbers, so none can match an id the game issued.
  const tools: Tools = { seats, random: randomTools(random), newId: () => `bot${++ids}` };
  const everyone = Array.from({ length: seats }, (_, i) => i + 1);
  const steps = Object.fromEntries(everyone.map((one) => [one, 0]));
  const noSeat = seatRefusal({ steps }, seat, 'game');
  if (noSeat !== undefined) return { ok: false, reason: noSeat };
  const guess = (): State<T> => ({ data: copied(game as GameRules<unknown>, bot.fill(request.view as W['seat'], { ...tools, seat }), []), random: '', nextId: 0, steps }) as unknown as State<T>;

  const first = guess();
  if (key(viewOf(game.schema, first as State<unknown>, seat)) !== key(request.view)) {
    throw new Error(`${game.name}'s bot filled in seat ${seat}'s view as a state the seat would see differently. Keep everything in the view as it is, and guess only what the seat cannot see.`);
  }
  const mine = choices(game, bot, first, [seat]);
  if (mine.length === 0) return { ok: false, reason: `Seat ${seat} has no move to make now.` };
  if (mine.length === 1) return { ok: true, ...pickOf(checked(game, bot, first, mine[0]!)) };

  const root = node(null);
  const { iterations, depth } = searchAt(bot, request.level);
  const search = { seat, everyone, tools, random, depth };
  for (let i = 0; i < iterations; i += 1) iterate(game, bot, i === 0 ? first : guess(), root, search);
  return { ok: true, ...pickOf(mostTried(root).choice!) };
}

// The search changes its state in place, and a fill may hand back the view itself. This copy is quicker than a JSON round trip (#2164), and refuses what the rules could not have stored.
function copied(game: GameRules<unknown>, value: unknown, path: (string | number)[]): Json {
  if (isLeaf(value)) return value;
  if (Array.isArray(value)) {
    path.push(0);
    const copy = value.map((item: unknown, i) => {
      path[path.length - 1] = i;
      return copied(game, item, path);
    });
    path.pop();
    return copy;
  }
  return copiedObject(game, value, path);
}

const isLeaf = (value: unknown): value is string | number | boolean | null =>
  typeof value === 'string' || typeof value === 'boolean' || value === null || (typeof value === 'number' && Number.isFinite(value));

function copiedObject(game: GameRules<unknown>, value: unknown, path: (string | number)[]): Json {
  const prototype: unknown = typeof value === 'object' ? Object.getPrototypeOf(value) : undefined;
  if (prototype !== Object.prototype && prototype !== null) throw notJson(game, described(value), path);
  const copy: Record<string, Json> = {};
  for (const name of Object.keys(value as object)) {
    path.push(name);
    if (name === '__proto__') throw notJson(game, 'a __proto__ key', path);
    copy[name] = copied(game, (value as Record<string, unknown>)[name], path);
    path.pop();
  }
  return copy;
}

const described = (value: unknown): string =>
  typeof value === 'number' || value === undefined ? String(value) : typeof value === 'object' ? `a ${(value as object).constructor?.name ?? 'non-plain'} object` : `a ${typeof value}`;

const notJson = (game: GameRules<unknown>, what: string, path: readonly (string | number)[]): Error =>
  new Error(`${game.name}'s bot filled in ${what} at ${path.join('.')}. Fill in only plain JSON data: strings, finite numbers, booleans, null, arrays and plain objects.`);

const searchAt = <T, W extends Views>(bot: Bot<T, W>, level: BotLevel) => bot.levels?.[level] ?? BOT_LEVELS[level];

// The move tried most, and of those tried equally often the one that scored best, so a search with a pass per move still reads its scores.
const mostTried = (root: Node): Node => [...root.children.values()].reduce((a, b) => (b.visits > a.visits || (b.visits === a.visits && b.reward / b.visits > a.reward / a.visits) ? b : a));

const pickOf = ({ move, picks }: Choice): { move: string; picks: Readonly<Record<string, Json>> } => ({ move, picks });

interface Search {
  readonly seat: number;
  readonly everyone: readonly number[];
  readonly tools: Tools;
  readonly random: SeededRandom;
  readonly depth: number;
}

// One pass: down the tree to one new move, a random playout from there, and every seat's score back up the path. Only moves with a choice count toward the playout's depth, and the forced ones after its last are played too, since a game may settle its result in one.
function iterate<T, W extends Views>(game: GameRules<T, W>, bot: Bot<T, W>, state: State<T>, root: Node, search: Search): void {
  const descended = descend(game, bot, state, root, search);
  const path = descended.path;
  for (let plies = 0, forced = descended.forced; forced < FORCED_LIMIT; ) {
    const next = playoutChoice(game, bot, state, search.everyone, search.random);
    if (next === null || (!next.forced && plies === search.depth)) break;
    makeMove(game, bot, state, next.choice, search.tools);
    if (next.forced) forced += 1;
    else [plies, forced] = [plies + 1, 0];
  }
  const scores = new Map(search.everyone.map((one) => [one, scoreOf(game, bot, state, one)]));
  for (const visited of path) {
    visited.visits += 1;
    if (visited.choice !== null) visited.reward += scores.get(visited.choice.seat)!;
  }
}

// Follows the best bound while every move here has been tried, then tries one that has not: the first the game's bot lists, or else one at random. At the root only the bot's own seat moves. A forced move is stepped through without ending the pass; it returns how many were played in a row at the end.
function descend<T, W extends Views>(game: GameRules<T, W>, bot: Bot<T, W>, state: State<T>, root: Node, search: Search): { readonly path: Node[]; readonly forced: number } {
  const path = [root];
  let forced = 0;
  for (let at = root; ; ) {
    const listed = choices(game, bot, state, at === root ? [search.seat] : search.everyone);
    if (listed.length === 0) return { path, forced };
    const sole = listed.length === 1 && soleListed(game, bot, state, at === root, search.everyone);
    const stepped = step(game, bot, state, at, keyedOnce(game, bot, state, listed, at === root), search);
    at = stepped.child;
    path.push(at);
    if (!sole && stepped.added) return { path, forced: 0 };
    forced = sole ? forced + 1 : 0;
    if (forced === FORCED_LIMIT) return { path, forced };
  }
}

// Each move under its key, the first listed of those sharing one. The bot's own first moves keep their whole picks, since one of them is the move it makes.
function keyedOnce<T, W extends Views>(game: GameRules<T, W>, bot: Bot<T, W>, state: State<T>, listed: readonly Choice[], atRoot: boolean): (readonly [string, Choice])[] {
  const keyed = new Map<string, Choice>();
  for (const choice of listed) {
    const known = atRoot || bot.moveKey === undefined ? key(choice)! : key([choice.seat, choice.move, moveKeyOf(game, bot, state, choice)])!;
    if (!keyed.has(known)) keyed.set(known, choice);
  }
  return [...keyed];
}

function moveKeyOf<T, W extends Views>(game: GameRules<T, W>, bot: Bot<T, W>, state: State<T>, choice: Choice): string {
  let known: unknown;
  try {
    known = bot.moveKey!(state.data, choice.seat, pickOf(choice) as BotMove<Moves<T>>);
  } catch (error) {
    // A listed move the seat cannot make is the likelier cause, and checking it says so in the rules' words.
    checked(game, bot, state, choice);
    throw new Error(`${game.name}'s bot moveKey failed on seat ${choice.seat}'s ${choice.move}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (typeof known !== 'string') throw new Error(`${game.name}'s bot moveKey returned ${described(known)} for seat ${choice.seat}'s ${choice.move}. Return a string that tells this move apart from the seat's other ${choice.move} moves.`);
  return known;
}

// Whether the one move listed is the only one any seat has. At the root only the bot's seat is listed, and a candidate may not be the only move the rules offer, so those ask the rules.
const soleListed = <T, W extends Views>(game: GameRules<T, W>, bot: Bot<T, W>, state: State<T>, atRoot: boolean, everyone: readonly number[]): boolean =>
  (bot.candidates === undefined && !atRoot) || onlyMove(game, state, everyone);

// Makes the move below `at` the search goes down to, adding its node when it is one not tried yet.
function step<T, W extends Views>(game: GameRules<T, W>, bot: Bot<T, W>, state: State<T>, at: Node, keyed: readonly (readonly [string, Choice])[], search: Search): { readonly child: Node; readonly added: boolean } {
  const untried = keyed.filter(([known]) => !at.children.has(known));
  const [chosen, choice] = untried.length === 0 ? bestOf(at, keyed) : bot.candidates === undefined ? search.random.pick(untried) : untried[0]!;
  at.steps += 1;
  for (const [known] of keyed) at.listed.set(known, (at.listed.get(known) ?? 0) + 1);
  if (untried.length > 0) at.children.set(chosen, node(structuredClone(choice)));
  makeMove(game, bot, state, choice, search.tools);
  return { child: at.children.get(chosen)!, added: untried.length > 0 };
}

// A move counts the node's visits less the passes on from here that did not list it.
function bestOf(at: Node, keyed: readonly (readonly [string, Choice])[]): readonly [string, Choice] {
  const bound = ([known]: readonly [string, Choice]) => ucb(at.children.get(known)!, at.visits - at.steps + at.listed.get(known)!);
  return keyed.reduce((a, b) => (bound(b) > bound(a) ? b : a));
}

function scoreOf<T, W extends Views>(game: GameRules<T, W>, bot: Bot<T, W>, state: State<T>, seat: number): number {
  const score = bot.score(state.data, seat);
  if (!(score >= 0 && score <= 1)) throw new Error(`${game.name}'s bot scored a position ${score} for seat ${seat}. Score from 0 (lost) to 1 (won).`);
  return score;
}
