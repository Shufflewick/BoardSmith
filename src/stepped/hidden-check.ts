import { SeededRandom } from '../utils/random.js';
import { addressedTo, type Told } from './events.js';
import { candidates, pickRandomMove, type RandomMove } from './picking.js';
import { begin, nextPick, offers, offersTo, play, playAt, setUp, type GameRules, type Played, type UndoRow } from './moves.js';
import { carryOf } from './platform.js';
import { nextDue, pendingAfter, runsAt, type SetWake, type WakeRun, type Wakes } from './clock.js';
import { wakeAt } from './world.js';
import { declarationOf, pieceIn, type Field, type FieldNode, type PieceKind } from './schema.js';
import { applyChanges, freezeJson, isEnded, sameJson, type Change, type Json, type State } from './state.js';
import { view } from './views.js';

export interface HiddenCheckOptions {
  readonly seats: number;
  /** How many random games to play. */
  readonly games?: number;
  /** The most moves each game plays; the position after the last is checked too. */
  readonly plies?: number;
  readonly seed?: string;
  /** How many seats, chosen at random, to check at each position; every seat when left out. A world of many seats checks a few. */
  readonly watched?: number;
}

interface Slot {
  readonly kind: PieceKind<unknown>;
  readonly path: readonly string[];
}

interface ValueSlot {
  readonly path: readonly string[];
  // The field it belongs to, with seats and ids as *, so every copy of one field shares the values it has held.
  readonly field: string;
}

interface Unseen {
  readonly pieces: Slot[];
  readonly values: ValueSlot[];
}

// Every piece and value this seat cannot see, by where it sits; a hidden piece's own fields move with it.
function hiddenSlots(field: Field<unknown>, data: unknown, path: readonly string[], pattern: string, seat: number, hidden: boolean, unseen: Unseen): void {
  const declared = declarationOf(field);
  const record = data as Record<string, unknown>;
  switch (declared.kind) {
    case 'value':
      if (hidden || declared.see === 'nobody') unseen.values.push({ path, field: pattern });
      return;
    case 'piece':
    case 'schema':
      for (const [name, inner] of Object.entries(declared.fields)) hiddenSlots(inner, record[name], [...path, name], `${pattern}.${name}`, seat, hidden, unseen);
      return;
    case 'perSeat':
      hiddenCopies(declared, record, path, pattern, seat, hidden, unseen);
      return;
    case 'zone':
      hiddenPieces(declared, record as Record<string, Record<string, unknown>>, path, pattern, seat, hidden, unseen);
  }
}

function hiddenCopies(declared: Extract<FieldNode, { kind: 'perSeat' }>, copies: Record<string, unknown>, path: readonly string[], pattern: string, seat: number, hidden: boolean, unseen: Unseen): void {
  for (const [owner, copy] of Object.entries(copies)) {
    const notTheirs = declared.see === 'owner' && owner !== String(seat);
    hiddenSlots(declared.of, copy, [...path, owner], `${pattern}.*`, seat, hidden || notTheirs, unseen);
  }
}

function hiddenPieces(declared: Extract<FieldNode, { kind: 'zone' }>, pieces: Record<string, Record<string, unknown>>, path: readonly string[], pattern: string, seat: number, hidden: boolean, unseen: Unseen): void {
  const kind = pieceIn(declared);
  const zoneHidden = hidden || declared.see === 'nobody' || declared.see === 'secret';
  for (const [id, piece] of Object.entries(pieces)) {
    if (zoneHidden || (declared.see === 'each' && !(piece['seenBy'] as number[]).includes(seat))) unseen.pieces.push({ kind, path: [...path, id] });
    else hiddenSlots(kind, piece, [...path, id], `${pattern}.*`, seat, false, unseen);
  }
}

type Data = Record<string, unknown>;

function at(data: Data, path: readonly string[]): Data {
  return path.reduce<Data>((inner, key) => inner[key] as Data, data);
}

const setAt = (path: readonly string[], value: unknown): Change => ({ op: 'set', path: ['data', ...path], value: value as Json });

// The hidden pieces' contents dealt out again among the same places, kind by kind.
function swapContents<T>(state: State<T>, slots: readonly Slot[], random: SeededRandom): State<T> {
  const data = state.data as Data;
  const changes = [...new Set(slots.map((slot) => slot.kind))].flatMap((kind) => {
    const same = slots.filter((slot) => slot.kind === kind);
    const contents = random.shuffle(same.map((slot) => at(data, slot.path)));
    return same.map((slot, i) => setAt(slot.path, contents[i]));
  });
  return applyChanges(state, changes);
}

// The different values one hidden field has held in this game.
class HeldValues {
  readonly #values: unknown[] = [];
  readonly #byText = new Map<string, number>();
  // Where each value of the position being checked stands, so each is written out as text once however many seats are watched.
  readonly #placed = new Map<unknown, number>();

  // Lets go of the last position's own copies, which would otherwise pile up in a long game.
  nextPosition(): void {
    this.#placed.clear();
  }

  add(value: unknown): number {
    const known = this.#placed.get(value);
    if (known !== undefined) return known;
    const text = JSON.stringify(value);
    const index = this.#byText.get(text) ?? this.#values.push(value) - 1;
    this.#byText.set(text, index);
    this.#placed.set(value, index);
    return index;
  }

  // Any other value held, each as likely, or, with none, this one's items in another order.
  other(value: unknown, random: SeededRandom): unknown {
    const index = this.add(value);
    if (this.#values.length === 1) return Array.isArray(value) ? random.shuffle(value) : value;
    const picked = random.nextInt(this.#values.length - 1);
    return this.#values[picked < index ? picked : picked + 1];
  }
}

// Each hidden value given another value its field has held in this game, or, with none, its items in another order.
function replaceValues<T>(state: State<T>, slots: readonly ValueSlot[], held: ReadonlyMap<string, HeldValues>, random: SeededRandom): State<T> {
  const data = state.data as Data;
  const changes = slots.flatMap(({ path, field }) => {
    const now = at(data, path) as unknown;
    const next = held.get(field)!.other(now, random);
    return next === now ? [] : [setAt(path, next)];
  });
  return applyChanges(state, changes);
}

// What was there before when nothing in it changed, so a changed copy shares everything else with the state it came from.
function unlessSame(before: Data, after: Data): Data {
  const keys = Object.keys(after);
  return keys.length === Object.keys(before).length && keys.every((key) => before[key] === after[key]) ? before : after;
}

function swapText(value: unknown, swapped: (text: string) => string): unknown {
  if (typeof value === 'string') return swapped(value);
  if (typeof value !== 'object' || value === null) return value;
  if (Array.isArray(value)) {
    const items = value.map((item) => swapText(item, swapped));
    return items.some((item, i) => item !== value[i]) ? items : value;
  }
  return unlessSame(value as Data, Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, swapText(inner, swapped)])));
}

// Two hidden pieces' ids traded as zone keys and wherever a value holds them, so an id that names a hidden piece shows up as a difference.
function swapIds(field: Field<unknown>, data: unknown, swapped: (text: string) => string): unknown {
  const declared = declarationOf(field);
  const record = data as Data;
  switch (declared.kind) {
    case 'value':
      return swapText(data, swapped);
    case 'piece':
    case 'schema':
      return unlessSame(record, Object.fromEntries(Object.entries(declared.fields).map(([name, inner]) => [name, swapIds(inner, record[name], swapped)])));
    case 'perSeat':
      return unlessSame(record, Object.fromEntries(Object.entries(record).map(([seat, copy]) => [seat, swapIds(declared.of, copy, swapped)])));
    case 'zone': {
      const kind = pieceIn(declared);
      return unlessSame(record, Object.fromEntries(Object.entries(record).map(([id, piece]) => [swapped(id), swapIds(kind, piece, swapped)])));
    }
  }
}

const MAX_LINES = 400;

function attempt(run: () => unknown): string {
  try {
    return JSON.stringify(run());
  } catch (error) {
    return `threw ${(error as Error).message}`;
  }
}

// Everything the seat is offered: its moves with their reasons, and every pick and verdict along each move.
function offered<T>(game: GameRules<T>, state: State<T>, seat: number): string[] {
  const lines: string[] = [];
  let moves: readonly { move: string; label: string; available: boolean }[] = [];
  lines.push(
    `moves: ${attempt(() => {
      moves = offersTo(game, state, seat).moves;
      return moves;
    })}`,
  );
  const explore = (move: string, label: string, picks: Record<string, unknown>) => {
    if (lines.length >= MAX_LINES) return;
    let result: ReturnType<typeof nextPick> | undefined;
    lines.push(`${label} with ${JSON.stringify(picks)}: ${attempt(() => (result = nextPick(game, state, { seat, move, picks })))}`);
    if (!result?.ok || !result.next) return;
    const { name } = result.next;
    for (const candidate of candidates(result.next)) explore(move, label, { ...picks, [name]: candidate });
  };
  for (const { move, label, available } of moves) if (available) explore(move, label, {});
  return lines;
}

function randomMove<T>(game: GameRules<T>, state: State<T>, random: SeededRandom): RandomMove | null {
  return pickRandomMove({ offers: () => offers(game, state), nextPick: (partial) => nextPick(game, state, partial) }, random);
}

/**
 * Play random games and fail when what a seat is offered (its moves, their reasons, each pick's
 * options and verdicts) depends on what that seat cannot see. At each position it deals the
 * seat's hidden pieces out again, and trades hidden ids, keeping the seat's view the same; any
 * difference in what the seat is offered is a leak. It also replays each move on those changed
 * positions, and fails when the seat is told different events or log lines while its view stays the
 * same, or, for a move undo could take back, sees a different result: the move showed it something
 * undo cannot see. Types protect the UI, not the rules: this is the check for rules code. It also
 * fails where a random game is stuck, or ends with something to carry that the engine refuses.
 */
export function checkHiddenInformation<T>(game: GameRules<T>, options: HiddenCheckOptions): HiddenCheckCounts {
  const { seats, games = 10, plies = 100, seed = 'hidden-check', watched = seats } = options;
  const counts = { positions: 0, comparisons: 0, largestState: 0 };
  for (let g = 0; g < games; g += 1) checkRandomGame(game, { seats, watched, plies, seed: `${seed}:${g}`, name: `random game ${g}` }, counts);
  return counts;
}

interface HiddenCheckCounts {
  readonly positions: number;
  readonly comparisons: number;
  /** The most bytes the whole state, as JSON, held at any position played. */
  readonly largestState: number;
}

type Counts = { -readonly [K in keyof HiddenCheckCounts]: number };

function checkRandomGame<T>(game: GameRules<T>, options: { seats: number; watched: number; plies: number; seed: string; name: string }, counts: Counts): void {
  const { seats, plies, seed } = options;
  const random = new SeededRandom(`${seed}:moves`);
  const checks = seatChecks(game, options, random, counts);
  const first = setUp(game, { seed, seats });
  const begun = begin(game, first);
  checks.checkStart(first, { after: begun, again: (variant) => begin(game, variant), where: `In ${options.name} (seed "${seed}"), the start of the game`, undoable: false });
  const clock = game.world === true ? worldClock(game, seed, checks) : TABLE_CLOCK;
  const after = (moves: number) => `In ${options.name} (seed "${seed}") after ${moves} moves`;
  let position: Position<T> = { state: begun.state, where: after(0) };
  let moves = 0;
  for (let ply = 0; ; ply += 1) {
    const { state, where } = position;
    const more = ply < plies;
    const next = more ? checks.leakFirst(position, () => randomMove(game, state, random)) : null;
    if (next) {
      const { result, step } = checks.leakFirst(position, () => playedStep(game, state, next, clock.now, where));
      checks.checkPosition(position, step);
      moves += 1;
      position = { state: result.state, where: after(moves) };
      if (result.wakes) position = clock.moved(result.wakes, position);
      continue;
    }
    // With no move to make, time still passes until the next wake, so a world waiting on its clock goes on.
    const woken = more && clock.idle(position, after(moves));
    if (woken) {
      position = woken;
      continue;
    }
    checks.checkPosition(position, null);
    naming(where, () => checkCarried(game, state));
    return;
  }
}

/** What the game did next from a position, and how to do it again from a changed copy of that position. */
interface Step<T> {
  readonly after: Outcome<T>;
  again(variant: State<T>): Outcome<T> | null;
  readonly where: string;
  readonly undoable: boolean;
}

interface SeatChecks<T> {
  checkPosition(position: Position<T>, step: Step<T> | null): void;
  checkStart(state: State<T>, step: Step<T>): void;
  /** Take the next step from a position; when it fails, a leak at that position is what to report, as it may be why. */
  leakFirst<R>(position: Position<T>, next: () => R): R;
}

// Checks of the watched seats, a few chosen at random each time where a world has many: what each is offered at a position, and what the next step tells it, in the positions that differ only in what it cannot see.
function seatChecks<T>(game: GameRules<T>, options: { seats: number; watched: number }, random: SeededRandom, counts: Counts): SeatChecks<T> {
  const { seats } = options;
  const held = new Map<string, HeldValues>();
  const everySeat = Array.from({ length: seats }, (_, i) => i + 1);
  const watched = () => (options.watched >= seats ? everySeat : random.shuffle(everySeat).slice(0, options.watched));
  // Each changed copy is compared, stepped and dropped before the next is made: a large world's copies do not fit in memory together.
  const checkSeat = ({ state, where }: Position<T>, seat: number, step: Step<T> | null, checkOffers: (variant: Variant<T>) => void) => {
    const checkStep = step === null ? () => 0 : replayCheck(game, step, seat);
    for (const variant of sameView(game, state, seat, { held, random, where })) {
      checkOffers(variant);
      counts.comparisons += checkStep(variant.state);
    }
  };
  const checkPosition: SeatChecks<T>['checkPosition'] = (position, step) => {
    const { state, where } = position;
    counts.positions += 1;
    counts.largestState = Math.max(counts.largestState, new TextEncoder().encode(JSON.stringify(state)).length);
    held.forEach((values) => values.nextPosition());
    for (const seat of watched()) {
      const real = offered(game, state, seat);
      checkSeat(position, seat, step, (variant) => {
        checkOffered(real, offered(game, variant.state, seat), seat, where, variant.what);
        counts.comparisons += 1;
      });
    }
  };
  return {
    checkPosition,
    checkStart: (state, step) => watched().forEach((seat) => checkSeat({ state, where: step.where }, seat, step, () => {})),
    leakFirst: (position, next) => {
      try {
        return next();
      } catch (error) {
        checkPosition(position, null);
        throw error;
      }
    },
  };
}

type Moved<T> = Extract<Played<T>, { readonly ok: true }> & { readonly wakes?: Wakes };

// Play the move, at `now` in a world.
function playedStep<T>(game: GameRules<T>, state: State<T>, next: RandomMove, now: number | undefined, from: string): { readonly result: Moved<T>; readonly step: Step<T> } {
  const made = (before: State<T>): Played<T> & { readonly wakes?: Wakes } => {
    const submission = { ...next, step: before.steps[next.seat]! };
    return now === undefined ? play(game, before, submission) : playAt(game, before, submission, now);
  };
  const where = `${from}, move "${next.move}" by seat ${next.seat}`;
  const result = naming(where, () => made(state));
  if (!result.ok) throw new Error(`The check made a move the game offered and the game refused it: ${result.reason}`);
  // A world keeps no undo, so a move may show what it reads.
  const undoable = game.world !== true && result.undo.fence === undefined && result.undo.irreversible === undefined;
  const again = (variant: State<T>) => {
    const replayed = made(variant);
    return replayed.ok ? replayed : null;
  };
  return { result, step: { after: result, again, where, undoable } };
}

interface Position<T> {
  readonly state: State<T>;
  readonly where: string;
}

interface Clock<T> {
  readonly now: number | undefined;
  moved(wakes: Wakes, position: Position<T>): Position<T>;
  /** Run the next wake from this position, naming what follows after `base`; null when none is pending. */
  idle(position: Position<T>, base: string): Position<T> | null;
}

// A table game has no clock and its moves set no wakes.
const TABLE_CLOCK: Clock<never> = {
  now: undefined,
  moved: (_, position) => position,
  idle: () => null,
};

// Up to a minute between moves, so wakes set for seconds or minutes ahead fall due during the check.
export const CLOCK_STEP_MS = 60_000;

// A world's clock for the check: each wake that falls due runs in due order, its position checked before it and what it tells replayed, as a move is checked.
function worldClock<T>(game: GameRules<T>, seed: string, checks: SeatChecks<T>): Clock<T> {
  // Its own draws, so the moves a world without wakes is checked with stay as they were.
  const random = new SeededRandom(`${seed}:clock`);
  let now = 0;
  let pending: SetWake[] = [];
  const runUntil = (until: number, from: Position<T>, base: string): Position<T> => {
    let position = from;
    now = until;
    for (let due = nextDue(pending, now); due !== undefined; due = nextDue(pending, now)) {
      const run: WakeRun = { ...due, until: now };
      const named = `the wake "${due.key}" (${due.move}) at ${runsAt(due, now)}`;
      const { state } = position;
      const woke = checks.leakFirst(position, () => {
        const done = wakeAt(game, state, run);
        if (!done.ok) throw new Error(`${base}, ${named} was refused: ${done.reason}`);
        return done;
      });
      // A wake is used up when it runs: one its move sets again under the same key is a new wake.
      pending = pendingAfter(pending.filter((wake) => wake !== due), woke.wakes, woke.state);
      const again = (variant: State<T>) => {
        const replayed = wakeAt(game, variant, run);
        return replayed.ok ? replayed : null;
      };
      checks.checkPosition(position, { after: woke, again, where: `${base}, ${named}`, undoable: false });
      position = { state: woke.state, where: `${base} and ${named}` };
    }
    return position;
  };
  return {
    get now() {
      return now;
    },
    moved(wakes, position) {
      pending = pendingAfter(pending, wakes, position.state);
      return runUntil(now + random.nextInt(CLOCK_STEP_MS), position, position.where);
    },
    idle(position, base) {
      const waiting = pending[0];
      return waiting === undefined ? null : runUntil(waiting.at, position, base);
    },
  };
}

function checkCarried<T>(game: GameRules<T>, state: State<T>): void {
  if (game.carry !== undefined && isEnded(state)) carryOf(game, state);
}

function naming<R>(where: string, run: () => R): R {
  try {
    return run();
  } catch (error) {
    throw new Error(`${where}: ${(error as Error).message}`);
  }
}

interface Run {
  // By field, the values it has held so far in this game.
  readonly held: Map<string, HeldValues>;
  readonly random: SeededRandom;
  readonly where: string;
}

/** A state that differs from another only in what a seat cannot see, with what was changed. */
interface Variant<T> {
  readonly what: string;
  readonly state: State<T>;
}

// The state with what the seat cannot see changed, each way made only when asked for.
function* variantsFor<T>(game: GameRules<T>, state: State<T>, unseen: Unseen, { held, random, where }: Run): Generator<Variant<T>> {
  const data = state.data as Data;
  for (const { path, field } of unseen.values) {
    const now = at(data, path) as unknown;
    if (now === undefined) throw new Error(`${where}: the state holds no value for the hidden field ${field.slice(1)}. Give every field its schema declares a value.`);
    if (!held.has(field)) held.set(field, new HeldValues());
    held.get(field)!.add(now);
  }
  yield { what: 'its hidden values were given other values', state: replaceValues(state, unseen.values, held, random) };
  if (unseen.pieces.length < 2) return;
  const [a, b] = random.shuffle(unseen.pieces).map((slot) => slot.path.at(-1)!) as [string, string];
  yield { what: 'the contents of its hidden pieces were dealt out again', state: swapContents(state, unseen.pieces, random) };
  const swapped = (text: string) => (text === a ? b : text === b ? a : text);
  yield { what: `hidden pieces ${a} and ${b} traded ids`, state: freezeJson({ ...state, data: swapIds(game.schema, data, swapped) }, 'state') as unknown as State<T> };
}

// The first line where the two differ, or null when they are the same.
function firstDifference(real: readonly string[], changed: readonly string[]): number | null {
  const index = real.findIndex((line, i) => line !== changed[i]);
  if (index !== -1) return index;
  return real.length === changed.length ? null : real.length;
}

// The changed states that leave the seat's view as it was, one at a time.
function* sameView<T>(game: GameRules<T>, state: State<T>, seat: number, run: Run): Generator<Variant<T>> {
  const unseen: Unseen = { pieces: [], values: [] };
  hiddenSlots(game.schema, state.data, [], '', seat, false, unseen);
  const seen = view(game, state, seat);
  for (const variant of variantsFor(game, state, unseen, run)) {
    if (!sameJson(variant.state.data, state.data) && sameJson(view(game, variant.state, seat), seen)) yield variant;
  }
}

// What a seat is offered must be the same once what it cannot see changes.
function checkOffered(real: readonly string[], changed: readonly string[], seat: number, where: string, what: string): void {
  const first = firstDifference(real, changed);
  if (first === null) return;
  throw new Error(
    `Seat ${seat} is offered something that depends on what it cannot see. ${where}, ${what}; seat ${seat}'s view stayed the same, but what it is offered changed.\n` +
      `  Offered: ${real[first] ?? '(nothing more)'}\n` +
      `  Offered once what it cannot see changed: ${changed[first] ?? '(nothing more)'}\n` +
      "Compute who may move, the reasons a move is unavailable, and each pick's options only from what that seat can see. A move that draws a card and then decides what to do with it is two moves.",
  );
}

type Outcome<T> = { readonly state: State<T>; readonly undo?: UndoRow } & Told<unknown>;

const toldTo = (told: Told<unknown>, seat: number): string[] => [...addressedTo(told.events, seat).map((event) => `event: ${JSON.stringify(event)}`), ...addressedTo(told.log, seat).map((line) => `log: ${line}`)];

// A changed position may be one no game reaches, such as a hidden list naming a piece elsewhere, so a step that throws there is not compared.
function rerun<R>(step: () => R): R | null {
  try {
    return step();
  } catch {
    return null;
  }
}

// Rerun where a seat's hidden pieces and values differ, a step must tell that seat the same while its view is the same, and a move undo can take back must show it the same. Gives how many comparisons a changed state allowed.
function replayCheck<T>(game: GameRules<T>, { after, again, where, undoable }: Step<T>, seat: number): (variant: State<T>) => number {
  const seen = view(game, after.state, seat);
  const told = toldTo(after, seat);
  return (variant) => {
    const replayed = rerun(() => again(variant));
    if (!replayed) return 0;
    if (sameJson(view(game, replayed.state, seat), seen)) {
      checkTold(told, toldTo(replayed, seat), seat, where);
      checkIrreversible(game, after, replayed, seat, where);
    } else if (undoable) {
      throw new Error(
        `${where} showed seat ${seat} something hidden from it, and undo could still take back the move or the seat's moves before it. ` +
          'Undo stops on its own only where a move draws at random or brings a hidden piece into view, and this move copied what it showed instead. ' +
          'Show hidden information by moving the piece that holds it into view, or give the move `irreversible` with the rules\' reason.',
      );
    }
    return 1;
  };
}

const stands = (reason: string | undefined): string => (reason === undefined ? 'no reason, so it could be taken back' : `"${reason}"`);

// Only the mover is told whether its move may be taken back, and a world keeps no undo.
function checkIrreversible<T>(game: GameRules<T>, after: Outcome<T>, replayed: Outcome<T>, seat: number, where: string): void {
  if (game.world === true || after.undo?.seat !== seat || after.undo.irreversible === replayed.undo?.irreversible) return;
  throw new Error(
    `${where} let seat ${seat} take it back or not by what it cannot see: rerun where what seat ${seat} cannot see was different, the move's \`irreversible\` gave ${stands(replayed.undo?.irreversible)} instead of ${stands(after.undo.irreversible)}.\n` +
      'Make `irreversible` read only what the moving seat can see.',
  );
}

function checkTold(told: readonly string[], changed: readonly string[], seat: number, where: string): void {
  const first = firstDifference(told, changed);
  if (first === null) return;
  throw new Error(
    `${where} told seat ${seat} something hidden from it: rerun where what seat ${seat} cannot see was different, it left seat ${seat}'s view the same but told it something else.\n` +
      `  Told: ${told[first] ?? '(nothing more)'}\n` +
      `  Told once what it cannot see changed: ${changed[first] ?? '(nothing more)'}\n` +
      'Address an event or log line that names a hidden piece or value only to the seats that can see it, with `{ to: [seats] }`.',
  );
}
