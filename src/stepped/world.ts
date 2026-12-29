import { isDevMode } from '../utils/dev.js';
import { ending, type WorldEnd } from './ending.js';
import { allowedMove, ENDED, goOn, made, seatMoves, waitingIn, walk, type GameRules, type Timed, type Loads, type PickOffer, type SeatOffers, type Submission } from './moves.js';
import { telling, type Effects, type Told } from './events.js';
import { audienceOf, layoutOf, parsePartition, type Part } from './partitions.js';
import { pure } from './pure.js';
import type { Schema, Views } from './schema.js';
import { applyChanges, edit, freezeJson, isEnded, seatRefusal, type Change, type Draft, type Json, type State, type Tools, type Unloaded, type WorldState } from './state.js';
import { grantToRun, joinToRun, type GrantRun, type JoinRun } from './referral.js';
import { clocked, joined, presenceToRun, repeated, WakeRefused, wakeToRun, type AnyClock, type PresenceRun, type WakeRun, type Wakes } from './clock.js';

type Stored = State<Readonly<Record<string, unknown>>>;
type Kept = WorldState<Readonly<Record<string, unknown>>>;

/** A world's state as a host hands it to the rules: the partitions it loaded, and those it found do not exist. */
export interface Resident<S extends Stored = Kept> {
  readonly state: S;
  /** Partitions the host looked for and found do not exist, so reading one gives nothing rather than asking for it. */
  readonly absent: readonly string[];
}

/** The rules reached partitions that are not loaded: the host loads them and runs the same call again. */
export interface Missing {
  readonly ok: false;
  readonly missing: readonly string[];
}

/** A move made in a world, with its changes and what it told the seats; the reason it was refused; or the partitions it needs first. */
export type WorldPlayed<E = Json, S extends Stored = Kept> =
  | ({ readonly ok: true; readonly state: S; readonly changes: readonly Change[] } & Told<E>)
  | { readonly ok: false; readonly reason: string }
  | Missing;

/** A move or wake run in a world with the time the host gave it: its changes, what it told the seats and the wakes it set and took back; the reason it was refused; or the partitions it needs first. */
export type WorldMoved<E = Json, S extends Stored = Kept> =
  | ({ readonly ok: true; readonly state: S; readonly changes: readonly Change[]; readonly wakes: Wakes } & Told<E>)
  | { readonly ok: false; readonly reason: string }
  | Missing;

// A world that has ended runs no wake, so a run that ends it sets none for the host to store.
function wakesAfter(state: Kept, wakes: Wakes): Wakes {
  return isEnded(state) ? { set: [], unset: [] } : wakes;
}

class Unreached extends Error {
  constructor(readonly partitions: readonly string[]) {
    super(`The rules reached ${partitions.join(', ')}, which ${partitions.length === 1 ? 'is' : 'are'} not loaded.`);
  }
}

const LISTED = 'Rules cannot list every partition of a world: that would load all of them. Keep the keys you need in a partition of their own, such as an index, and read those.';

interface Residency {
  readonly schema: Schema<unknown>;
  readonly state: Kept;
  readonly layout: Readonly<Record<string, Part>>;
  readonly records: ReadonlyMap<object, string>;
  readonly absent: ReadonlySet<string>;
  loaded(name: string): boolean;
  // The partition reached through `record` at `key`, or undefined when that is no partition.
  nameAt(record: object, key: string): string | undefined;
}

function residency(game: GameRules<unknown>, resident: Resident): Residency {
  const layout = layoutOf(game.schema);
  const state = freezeJson(resident.state, 'state') as unknown as Kept;
  const data = state.data as Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  const records = new Map<object, string>();
  for (const [field, part] of Object.entries(layout)) {
    if (part.kind === 'single') continue;
    const record = data[field];
    if (typeof record !== 'object' || record === null) throw new Error(`The world's state has no ${field}. A host passes one object for each field kept per key or per seat, empty when none of its partitions is loaded.`);
    records.set(record, field);
  }
  return {
    schema: game.schema,
    state,
    layout,
    records,
    absent: new Set(resident.absent),
    loaded: (name) => {
      const { field, key } = parsePartition(layout, name);
      return key === undefined ? Object.hasOwn(data, field) : Object.hasOwn(data[field]!, key);
    },
    nameAt: (record, key) => {
      if (record === data) return Object.hasOwn(layout, key) && layout[key]!.kind === 'single' ? key : undefined;
      const field = records.get(record);
      return field === undefined ? undefined : `${field}/${key}`;
    },
  };
}

// What rules read through outside a draft: each partition they reach is checked first.
function readable(world: Residency, check: (name: string) => void): Readonly<Record<string, unknown>> {
  const data = world.state.data;
  const guarded = (target: Readonly<Record<string, unknown>>, read: (key: string) => unknown) =>
    new Proxy(Object.create(null) as Record<string, unknown>, {
      get: (_, key) => (typeof key === 'string' ? read(key) : (target as Record<PropertyKey, unknown>)[key]),
      has: (_, key) => {
        if (typeof key === 'string') read(key);
        return key in target;
      },
      getOwnPropertyDescriptor: (_, key) => {
        const value = typeof key === 'string' ? read(key) : undefined;
        return Object.hasOwn(target, key) ? { value, writable: false, enumerable: true, configurable: true } : undefined;
      },
      ownKeys: () => {
        throw new Error(LISTED);
      },
    });
  const reach = (record: object, key: string) => {
    const name = world.nameAt(record, key);
    if (name !== undefined) check(name);
  };
  const proxies = new Map<string, Readonly<Record<string, unknown>>>();
  for (const [record, field] of world.records) {
    const target = record as Readonly<Record<string, unknown>>;
    proxies.set(field, guarded(target, (key) => (reach(record, key), target[key])));
  }
  return guarded(data, (key) => (reach(data, key), proxies.get(key) ?? data[key]));
}

function moving(world: Residency): (name: string) => void {
  return (name) => {
    if (!world.loaded(name) && !world.absent.has(name)) throw new Unreached([name]);
  };
}

// Dev and test work availability out from what the seat sees alone, so a check that would load a partition fails there however much is loaded.
function seeing(world: Residency, seat: number): (name: string) => void {
  return (name) => {
    const seen = isDevMode() ? world.loaded(name) && sees(world, name, seat) : world.loaded(name) || world.absent.has(name);
    if (!seen) {
      throw new Error(
        `A move's who or when read ${name}, which seat ${seat} does not see. Whether a move is available is worked out from what the seat sees, so it never loads a partition: read ${name} in a pick or in apply, or keep what the check needs where the seat sees it.`,
      );
    }
  };
}

function sees(world: Residency, name: string, seat: number): boolean {
  const { field, key } = parsePartition(world.layout, name);
  const data = world.state.data as Readonly<Record<string, Readonly<Record<string, Json>>>>;
  const audience = audienceOf(world.schema, name, key === undefined ? (data[field] as Json) : data[field]![key]!);
  return audience === 'everyone' || audience.includes(seat);
}

function unloaded(world: Residency): Unloaded {
  return {
    reach: (record, key) => {
      const name = world.nameAt(record, key);
      if (name !== undefined) moving(world)(name);
    },
    list: (record) => {
      if (record === world.state.data || world.records.has(record)) throw new Error(LISTED);
    },
  };
}

function prefetch(world: Residency): (loads: Loads<unknown>) => void {
  return (loads) => {
    const names = Object.entries(loads as Readonly<Record<string, true | readonly (string | number)[]>>).flatMap(([field, wanted]) => {
      const part = Object.hasOwn(world.layout, field) ? world.layout[field]! : undefined;
      if (part === undefined) throw new Error(`A hint names ${field}, which is not part of this world's state.`);
      if ((part.kind === 'single') !== (wanted === true)) throw new Error(`A hint names ${field} with ${JSON.stringify(wanted)}: name a field kept whole with true, and one kept per key or per seat with a list of its keys.`);
      return wanted === true ? [field] : wanted.map((key) => `${field}/${key}`);
    });
    const missing = [...new Set(names)].filter((name) => !world.loaded(name) && !world.absent.has(name));
    if (missing.length > 0) throw new Unreached(missing);
  };
}

function asWorld<T>(game: GameRules<T>): GameRules<unknown> {
  return game as unknown as GameRules<unknown>;
}

function caught<R>(run: () => R): R | { readonly ok: false; readonly reason: string } | Missing {
  try {
    return run();
  } catch (error) {
    if (error instanceof Unreached) return { ok: false, missing: error.partitions };
    if (error instanceof WakeRefused) return { ok: false, reason: error.message };
    throw error;
  }
}

// The seat's right to the move is checked from what it sees before the move runs on what is loaded.
function inWorld<R>(game: GameRules<unknown>, resident: Resident, submission: Omit<Submission, 'step'>, run: (world: Residency, state: State<unknown>) => R): R | { readonly ok: false; readonly reason: string } | Missing {
  return caught(() => {
    const world = residency(game, resident);
    const noSeat = seatRefusal(world.state, submission.seat, 'world');
    if (noSeat !== undefined) return { ok: false as const, reason: noSeat };
    const allowed = allowedMove(game, { ...world.state, data: readable(world, seeing(world, submission.seat)) }, submission.seat, submission.move);
    if (!allowed.ok) return allowed;
    return run(world, { ...world.state, data: readable(world, moving(world)) });
  });
}

// A move or a wake on what is loaded, then `after`, both lent the clock.
function applied<E>(game: GameRules<unknown>, world: Residency, clock: AnyClock, run: (draft: Draft<unknown>, tools: Tools & Effects<E> & WorldEnd & AnyClock) => void): { readonly state: Kept; readonly changes: readonly Change[] } & Told<E> {
  const { effects, told } = telling<E>(world.state);
  const close = ending(game, Object.keys(world.state.steps).length);
  const moved = edit(
    world.state,
    (draft, tools) => {
      const lent = joined({ ...tools, ...effects, ...close.tools }, clock);
      run(draft as Draft<unknown>, lent);
      goOn(game, draft, lent as never);
    },
    unloaded(world),
  );
  const whole = moved.changes.find(({ path }) => path[0] === 'data' && path.length === 2 && world.layout[path[1]!]!.kind !== 'single');
  if (whole !== undefined) throw new Error(`A move replaced every partition of ${whole.path[1]} at once. Set or delete them one at a time, so the ones not loaded are kept.`);
  return { ...close.settled<Kept>(moved.state, moved.changes), ...told };
}

/** A seat's moves in a world, worked out from the partitions it sees: whether a move is available never loads one. */
export function worldOffers<T>(rules: GameRules<T>, resident: Resident, seat: number): SeatOffers {
  const game = asWorld(rules);
  return pure("Listing a seat's moves", () => {
    const world = residency(game, resident);
    const noSeat = seatRefusal(world.state, seat, 'world');
    if (noSeat !== undefined) throw new Error(noSeat);
    const state = { ...world.state, data: readable(world, seeing(world, seat)) };
    return { step: world.state.steps[seat]!, moves: seatMoves(game, state, seat, waitingIn(game, state)) };
  });
}

/** The next pick a move needs in a world, or the partitions its options read that are not loaded. */
export function worldNextPick<T>(rules: GameRules<T>, resident: Resident, partial: Omit<Submission, 'step'>): { readonly ok: true; readonly next: PickOffer | null } | { readonly ok: false; readonly reason: string } | Missing {
  const game = asWorld(rules);
  return pure(`Move "${partial.move}"`, () =>
    inWorld(game, resident, partial, (world, state) => {
      const walked = walk(game, state, partial, prefetch(world));
      return walked.ok ? { ok: true as const, next: walked.next } : walked;
    }),
  );
}

/**
 * Make a move in a world. When it reaches a partition that is not loaded, nothing changes and the answer names what to load before running it again.
 * Only the mover's step goes up: a world cannot work out every seat's moves, so another seat's late submission is checked against the world as it is now.
 */
export function worldPlay<T, E>(rules: GameRules<T, Views, unknown, unknown, E>, resident: Resident, submission: Submission): WorldPlayed<E> {
  const played = moveAt<E>(asWorld(rules), resident, submission, undefined);
  if (!played.ok) return played;
  const { wakes: _, ...rest } = played;
  return rest;
}

/** Make a move in a world at the time the host stamped on it, as worldPlay does, and return the wakes it set and took back. */
export function worldMove<T, E>(rules: GameRules<T, Views, unknown, unknown, E>, resident: Resident, move: Submission & { readonly now: number }): WorldMoved<E> {
  const { now, ...submission } = move;
  return moveAt<E>(asWorld(rules), resident, submission, now);
}

function moveAt<E>(game: GameRules<unknown>, resident: Resident, submission: Submission, now: number | undefined): WorldMoved<E> {
  const { seat } = submission;
  return pure(`Move "${submission.move}"`, () =>
    inWorld(game, resident, submission, (world, state) => {
      if (submission.step !== state.steps[seat]) return { ok: false as const, reason: 'This move was made against an earlier step of the world. Look again and choose again.' };
      const walked = walk(game, state, submission, prefetch(world));
      if (!walked.ok) return walked;
      if (walked.next) return { ok: false as const, reason: `${walked.definition.options.label} needs a pick for ${walked.next.name}.` };
      const clock = clocked(game, now);
      const moved = applied<E>(game, world, clock.tools, (draft, tools) => walked.definition.effect(joined({ draft, seat, picks: walked.picks }, tools)));
      const raise: Change = { op: 'set', path: ['steps', String(seat)], value: world.state.steps[seat]! + 1 };
      return { ok: true as const, ...moved, state: applyChanges(moved.state, [raise]), changes: [...moved.changes, raise], wakes: wakesAfter(moved.state, clock.wakes()) };
    }),
  );
}

/**
 * Run a wake the host stored, once it falls due, at its due time; a repeating wake woken late runs once, at the last time it fell due by
 * the host's `until`, and is set again for its next. It takes no seat and raises no step. When it reaches a partition that is not loaded,
 * nothing changes and the answer names what to load. A row whose args its move's parser no longer reads is refused.
 */
export function worldWake<T, E>(rules: GameRules<T, Views, unknown, unknown, E>, resident: Resident, run: WakeRun): WorldMoved<E> {
  const game = asWorld(rules);
  return pure(`The wake ${run.key}`, () =>
    caught(() => {
      const world = residency(game, resident);
      if (isEnded(world.state)) return { ok: false as const, reason: ENDED };
      const found = wakeToRun(game, run);
      if (!found.ok) return found;
      const clock = clocked(game, found.now);
      const moved = applied<E>(game, world, clock.tools, (draft, tools) => found.wake.apply(joined({ draft, args: found.args, missed: found.missed }, tools)));
      return { ok: true as const, ...moved, wakes: wakesAfter(moved.state, repeated(run, found.now, clock.wakes())) };
    }),
  );
}

/**
 * Run a world's handler for a seat's presence change, at the time the host stamped on it: arrive, depart or leave. It takes no picks
 * and raises no step. When it reaches a partition that is not loaded, nothing changes and the answer names what to load.
 */
export function worldPresence<T, E>(rules: GameRules<T, Views, unknown, unknown, E>, resident: Resident, run: PresenceRun): WorldMoved<E> {
  return hostRun<E>(asWorld(rules), resident, run, `Seat ${run.seat}'s ${run.change}`, (game) => presenceToRun(game, run.change));
}

/** Run a world's onJoin for a seat the host has just given a referred player, with the inviter's seat, as worldPresence runs a handler. */
export function worldJoin<T, E>(rules: GameRules<T, Views, unknown, unknown, E>, resident: Resident, run: JoinRun): WorldMoved<E> {
  return hostRun<E>(asWorld(rules), resident, run, `Seat ${run.seat}'s join`, (game, state) => joinToRun(game, state, run));
}

/** Run a world's onGrant for the inviter's seat with the platform's referral grant, as worldPresence runs a handler. */
export function worldGrant<T, E>(rules: GameRules<T, Views, unknown, unknown, E>, resident: Resident, run: GrantRun): WorldMoved<E> {
  return hostRun<E>(asWorld(rules), resident, run, `Seat ${run.seat}'s grant`, (game) => grantToRun(game, run));
}

type Handled = { readonly ok: true; readonly handler: (context: never) => void } | { readonly ok: false; readonly reason: string };

// A handler the host runs for a seat, with no picks: it raises no step.
function hostRun<E>(game: GameRules<unknown>, resident: Resident, run: { readonly seat: number; readonly now: number }, label: string, find: (game: GameRules<unknown>, state: Kept) => Handled): WorldMoved<E> {
  return pure(label, () =>
    caught(() => {
      const world = residency(game, resident);
      if (isEnded(world.state)) return { ok: false as const, reason: ENDED };
      const noSeat = seatRefusal(world.state, run.seat, 'world');
      if (noSeat !== undefined) return { ok: false as const, reason: noSeat };
      const found = find(game, world.state);
      if (!found.ok) return found;
      const clock = clocked(game, run.now);
      const handler = found.handler as (context: object) => void;
      const moved = applied<E>(game, world, clock.tools, (draft, tools) => handler(joined({ draft, seat: run.seat }, tools)));
      return { ok: true as const, ...moved, wakes: wakesAfter(moved.state, clock.wakes()) };
    }),
  );
}

// Like a wake: no seat's step goes up for it, and it is fenced, as undo replays later moves without their times.
export function presenceAt<T, E>(rules: GameRules<T, Views, unknown, unknown, E>, state: WorldState<T>, run: PresenceRun): Timed<T, E> {
  return pure(`Seat ${run.seat}'s ${run.change}`, () =>
    caught(() => {
      if (isEnded(state)) return { ok: false as const, reason: ENDED };
      const noSeat = seatRefusal(state, run.seat, 'world');
      if (noSeat !== undefined) return { ok: false as const, reason: noSeat };
      const found = presenceToRun(rules, run.change);
      if (!found.ok) return found;
      const clock = clocked(rules, run.now);
      const done = made(rules, state, { seat: 0, move: run.change, picks: {} }, (draft, tools) => found.handler(joined({ draft, seat: run.seat }, tools as Tools & Effects<E> & WorldEnd & AnyClock)), clock.tools);
      return { ...done, undo: { ...done.undo, fence: `Seat ${run.seat}'s ${run.change} ran since, so no move before it can be taken back.` }, wakes: clock.wakes() };
    }) as Timed<T, E>,
  );
}

// A wake is fenced: undo replays later moves without their times, so none before it can be taken back.
export function wakeAt<T, E>(rules: GameRules<T, Views, unknown, unknown, E>, state: WorldState<T>, run: WakeRun): Timed<T, E> {
  return pure(`The wake ${run.key}`, () =>
    caught(() => {
      if (isEnded(state)) return { ok: false as const, reason: ENDED };
      const found = wakeToRun(rules, run);
      if (!found.ok) return found;
      const clock = clocked(rules, found.now);
      const done = made(rules, state, { seat: 0, move: run.move, picks: {} }, (draft, tools) => found.wake.apply(joined({ draft, args: found.args, missed: found.missed }, tools as Tools & Effects<E> & WorldEnd & AnyClock)), clock.tools);
      return { ...done, undo: { ...done.undo, fence: `The world's clock ran ${run.move} since, so no move before it can be taken back.` }, wakes: repeated(run, found.now, clock.wakes()) };
    }) as Timed<T, E>,
  );
}
