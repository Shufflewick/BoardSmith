import { checkSeats, offers, play, playAt, start, undeclared, type GameRules, type LessonOutcome, type Played, type MovesOf, type PicksOf, type SeatChoices, type SeatOffers, type Submission } from './moves.js';
import { candidates, pickRandomMove, type RandomMove } from './picking.js';
import type { GameEnding } from './ending.js';
import { carryOf, endingOf, expire, runWork } from './platform.js';
import type { Carried } from './carry.js';
import type { SeatPicks } from './options.js';
import { createLesson, lessonOf } from './tutorial.js';
import { CLOCK_STEP_MS, checkHiddenInformation } from './hidden-check.js';
import { createState, type DeepReadonly, type Json, type State, type TableState, type WorldState } from './state.js';
import { view, type SeatView } from './views.js';
import type { Told } from './events.js';
import { audienceOf, changedPartitions, partitionsOf, residentState } from './partitions.js';
import { presenceAt, wakeAt, worldMove, worldNextPick, worldChoices, worldGrant, worldJoin, worldPresence, worldWake, type Missing, type Resident, type WorldMoved } from './world.js';
import { nextDue, pendingAfter, runsAt, type PresenceChange, type SetWake, type WakeRun, type Wakes } from './clock.js';
import type { ReferralGrant } from './referral.js';
import { SeededRandom } from '../utils/random.js';

type DataOf<G> = G extends GameRules<infer T> ? T : never;

type MoveName<G> = keyof MovesOf<G> & string;

// A move that takes no picks may leave them out.
type PicksArg<G, K extends MoveName<G>> = {} extends PicksOf<G, K> ? [picks?: PicksOf<G, K>] : [picks: PicksOf<G, K>];

/** One move as a table took it. */
export interface RecordedMove {
  readonly seat: number;
  readonly move: string;
  readonly picks: Readonly<Record<string, Json>>;
  /** In a world with wake moves, the time the host stamped on the move. */
  readonly now?: number;
}

/** A wake a world's clock ran: the row it was stored as, and the time the clock was run up to. */
export type RecordedWake = Omit<WakeRun, 'key'> & { readonly wake: string };

/** A world's handler the host ran for a seat that arrived, departed or left, at the time it stamped on it. */
export interface RecordedPresence {
  readonly presence: PresenceChange;
  readonly seat: number;
  readonly now: number;
}

/** The work the game waited on, which the host ran to its result and applied. */
export interface RecordedWork {
  readonly work: string;
}

/** A seat's time running out in the timer's window, which makes the timer's idle move for it. */
export interface RecordedExpiry {
  readonly expire: number;
  readonly window: string | number;
}

/** A move, the platform's work or a seat's time running out, or in a world a wake its clock ran or a presence handler its host ran. */
export type RecordedStep = RecordedMove | RecordedWork | RecordedExpiry | RecordedWake | RecordedPresence;

/** Play one recorded step on the whole state: a move, at its time when it has one, a wake or a presence handler. */
export function playStep(rules: GameRules<unknown>, state: State<unknown>, step: RecordedStep): Played<unknown> & { readonly wakes?: Wakes } {
  if ('wake' in step) {
    // A recording is a file, kept beside the rules that may have changed since.
    if (typeof step.at !== 'number' || typeof step.until !== 'number') return { ok: false, reason: 'It gives no "at" and "until", the time the wake was due and the time the clock ran to, as a recording made before wakes could repeat does. Record the game again.' };
    const { wake: key, ...run } = step;
    return wakeAt(rules, state, { key, ...run });
  }
  if ('work' in step) return runWork(rules, state, step.work);
  if ('expire' in step) return expire(rules, state, { seat: step.expire, window: step.window });
  if ('presence' in step) return presenceAt(rules, state, { seat: step.seat, change: step.presence, now: step.now });
  const submission = { seat: step.seat, move: step.move, picks: step.picks, step: state.steps[step.seat] ?? 0 };
  return step.now === undefined ? play(rules, state, submission) : playAt(rules, state, submission, step.now);
}

function stepName(step: RecordedStep): string {
  if ('wake' in step) return `the wake ${step.wake} "${step.move}"`;
  if ('work' in step) return `the work "${step.work}"`;
  if ('expire' in step) return `seat ${step.expire}'s time running out`;
  return 'presence' in step ? `seat ${step.seat}'s ${step.presence}` : `seat ${step.seat} "${step.move}"`;
}

/** A whole state as plain JSON: its data, and the ids, random draws and steps the engine had issued. */
export type RecordedPosition = Omit<TableState<unknown>, 'data'> & { readonly data: Json };

/** A game played at a table: how it started, every move in order, and the position it reached. Plain JSON, so a test can keep it in a file. */
export interface Recording {
  readonly seats: number;
  readonly seed: string;
  readonly options?: Readonly<Record<string, Json>>;
  /** The seat options each seat picked, by seat from 1. */
  readonly seatOptions?: SeatPicks;
  /** What the last sitting of a campaign carried, when this sitting started from it. */
  readonly carried?: Carried;
  /** The scenario it was dealt from, in place of the game's own setup. */
  readonly scenario?: string;
  /** The whole state it started from, when it did not start as a table starts: its data, and the ids, random draws and steps the engine had issued, so moves go on from them. */
  readonly position?: RecordedPosition;
  readonly moves: readonly RecordedStep[];
  readonly data: Json;
  /** How the game ended, when its moves ended it. */
  readonly ending?: GameEnding;
}

/** What a recording keeps of the position its moves reached. */
export function reachedBy({ data, ending }: TableState<unknown>): Pick<Recording, 'data' | 'ending'> {
  return { data: data as Json, ...(ending === undefined ? {} : { ending }) };
}

/** How a test table starts: as a table does, from a seed, options, each seat's options and what the last sitting of a campaign carried, or at a position written out as one literal. */
export type TableStart<G> = { readonly seats: number; readonly seed?: string } & (
  | { readonly options?: Readonly<Record<string, Json>>; readonly seatOptions?: SeatPicks; readonly carried?: Carried; readonly data?: undefined }
  | { readonly data: DeepReadonly<DataOf<G>> }
);

export interface TestTable<G> {
  readonly state: State<DataOf<G>>;
  readonly data: DeepReadonly<DataOf<G>>;
  /** Every move taken so far, in order. */
  readonly moves: readonly RecordedMove[];
  /** Make a move by name, with picks typed from the rules; throws the game's reason when it is refused. */
  play<K extends MoveName<G>>(seat: number, move: K, ...picks: PicksArg<G, K>): void;
  /** The reason the game refuses this move; throws when the game takes it. */
  refusal<K extends MoveName<G>>(seat: number, move: K, ...picks: PicksArg<G, K>): string;
  offers(seat: number): SeatOffers;
  view(seat: number): SeatView<G>;
  /** What the rules ended the game with: who won, or a draw, and each seat's score when they gave them. Throws while the game has not ended. */
  result(): GameEnding;
  /** What the game leaves the next sitting of its campaign, as the host stores it: start the next table with it as `carried`. Throws while the game has not ended. */
  carry(): Carried;
  /** What this table played, to keep in a file and replay. */
  recording(): Recording;
}

const DEFAULT_SEED = 'test';

type Options = Readonly<Record<string, Json>>;

const optionsOf = <G>(setup: TableStart<G>): Options => (setup as { readonly options?: Options }).options ?? {};

// Left out of a recording when nothing was carried or picked, as a table that is no campaign has none.
const startedWith = <G>(setup: TableStart<G>): { readonly carried?: Carried; readonly seatOptions?: SeatPicks } => {
  const { carried, seatOptions } = setup as { readonly carried?: Carried; readonly seatOptions?: SeatPicks };
  return { ...(carried === undefined ? {} : { carried }), ...(seatOptions === undefined ? {} : { seatOptions }) };
};

function firstState<G>(game: GameRules<unknown>, setup: TableStart<G>): State<unknown> {
  const seed = setup.seed ?? DEFAULT_SEED;
  if (setup.data === undefined) return start(game, { seed, seats: setup.seats, options: optionsOf(setup), ...startedWith(setup) }).state;
  checkSeats(game, setup.seats);
  return createState({ schema: game.schema, seed, seats: setup.seats, setup: () => setup.data as never });
}

/** A table for a test: it holds the game's state and plays moves the way a host does. */
export function table<G>(game: G, setup: TableStart<G>): TestTable<G> {
  const rules = game as unknown as GameRules<unknown>;
  let state = firstState(rules, setup);
  const moves: RecordedMove[] = [];
  const attempt = (seat: number, move: string, picks: unknown = {}) => play(rules, state, { seat, move, picks: picks as Readonly<Record<string, unknown>>, step: state.steps[seat] ?? 0 });
  const began: Omit<Recording, 'moves' | 'data' | 'ending'> = {
    seats: setup.seats,
    seed: setup.seed ?? DEFAULT_SEED,
    ...(setup.data === undefined ? { options: optionsOf(setup), ...startedWith(setup) } : { position: state as RecordedPosition }),
  };
  return {
    get state() {
      return state as State<DataOf<G>>;
    },
    get data() {
      return state.data as DeepReadonly<DataOf<G>>;
    },
    moves,
    play(seat, move, ...[picks]) {
      const played = attempt(seat, move, picks);
      if (!played.ok) throw new Error(`Seat ${seat} could not make "${move}": ${played.reason}`);
      state = played.state;
      moves.push({ seat, move, picks: (picks ?? {}) as Readonly<Record<string, Json>> });
    },
    refusal(seat, move, ...[picks]) {
      const played = attempt(seat, move, picks);
      if (played.ok) throw new Error(`Seat ${seat} made "${move}", which was expected to be refused.`);
      return played.reason;
    },
    offers: (seat) => {
      const seatOffers = offers(rules, state)[seat];
      if (seatOffers === undefined) throw new Error(`There is no seat ${seat} at this table. It has ${setup.seats} seats.`);
      return seatOffers;
    },
    view: (seat) => view(rules, state, seat) as SeatView<G>,
    result: () => endingOf(rules, state),
    carry: () => carryOf(rules, state),
    recording: () => ({ ...began, moves: [...moves], ...reachedBy(state) }),
  };
}

function recordedStart(rules: GameRules<unknown>, recording: Recording): State<unknown> {
  const { seats, seed, position, scenario } = recording;
  if (position === undefined) return start(rules, { seed, seats, options: recording.options ?? {}, seatOptions: recording.seatOptions ?? {}, carried: recording.carried ?? null, ...(scenario === undefined ? {} : { scenario }) }).state;
  if (typeof position.nextId !== 'number') throw new Error("The recording's position holds only the game's data, as recordings made before positions held the whole state did. Record the game again.");
  const missing = undeclared(rules, position.data);
  if (missing !== undefined) throw new Error(`The recording starts from a position that leaves out ${missing}, which the schema of ${rules.name} declares. Give ${missing} a value.`);
  return position;
}

/** Play a recording again and check it reaches the position it recorded; returns the state it reached. */
export function replay<G>(game: G, recording: Recording): State<DataOf<G>> {
  const rules = game as unknown as GameRules<unknown>;
  checkSeats(rules, recording.seats);
  let state = recordedStart(rules, recording);
  for (const [index, step] of recording.moves.entries()) {
    const played = playStep(rules, state, step);
    if (!played.ok) throw new Error(`Move ${index + 1} of the recording (${stepName(step)}) was refused: ${played.reason}`);
    state = played.state;
  }
  if (JSON.stringify(state.data) !== JSON.stringify(recording.data)) {
    throw new Error('The recording ended in another position than the one it recorded: the rules changed what its moves do. If the change is meant, record the game again.');
  }
  const { ending } = reachedBy(state);
  if (JSON.stringify(ending) !== JSON.stringify(recording.ending)) {
    const said = (one: GameEnding | undefined): string => (one === undefined ? 'no ending' : JSON.stringify(one));
    throw new Error(`The recording ended with ${said(recording.ending)}, and its moves now end with ${said(ending)}: the rules changed how the game ends. If the change is meant, record the game again.`);
  }
  return state as State<DataOf<G>>;
}

type LessonRun = ReturnType<typeof createLesson<unknown, unknown>>;

// Each pick a step leaves out gets its first option.
function stepPicks(lesson: LessonRun, move: string, named: Readonly<Record<string, unknown>>): Submission['picks'] {
  const picks: Record<string, unknown> = {};
  for (;;) {
    const found = lesson.nextPick({ move, picks: picks as Submission['picks'] });
    if (!found.ok) throw new Error(found.reason);
    if (found.next === null) return picks as Submission['picks'];
    picks[found.next.name] = Object.hasOwn(named, found.next.name) ? named[found.next.name] : candidates(found.next)[0];
  }
}

const failed = (prefix: string, error: unknown): Error => new Error(`${prefix}${(error as Error).message}`);

/** A lesson played in a test: where it stands, and the learner's own moves once its steps are made. */
export interface TestLesson<G> {
  readonly data: DeepReadonly<DataOf<G>>;
  /** How the lesson went, or null while it goes on. */
  readonly outcome: LessonOutcome | null;
  /** Make the learner's move, then the work and the other seats' moves it leads to, as the tutorial page does; throws the game's reason when it is refused. */
  play<K extends MoveName<G>>(move: K, ...picks: PicksArg<G, K>): void;
}

/** Play a lesson's steps through, every seat's, filling each pick a learner step leaves open with its first option; throws naming the first step that cannot be made. */
export function playLesson<G>(game: G, id: string): TestLesson<G> {
  const rules = game as unknown as GameRules<unknown>;
  let lesson: LessonRun;
  try {
    lesson = createLesson(rules, id);
  } catch (error) {
    throw failed(`The lesson "${id}" could not start: `, error);
  }
  const steps = lessonOf(rules, id).steps ?? [];
  for (let progress = lesson.shown().progress; progress !== null; progress = lesson.shown().progress) {
    const step = steps[progress.done]!;
    try {
      const played = lesson.play({ move: step.move, picks: stepPicks(lesson, step.move, (step.picks ?? {}) as Readonly<Record<string, unknown>>), step: lesson.state.steps[lesson.learner]! });
      if (!played.ok) throw new Error(played.reason);
    } catch (error) {
      throw failed(`Step ${progress.done + 1} of the lesson "${id}" ("${step.text}") cannot be made: `, error);
    }
  }
  return {
    get data() {
      return lesson.state.data as DeepReadonly<DataOf<G>>;
    },
    get outcome() {
      return lesson.shown().outcome;
    },
    play(move, ...[picks]) {
      const played = lesson.play({ move, picks: (picks ?? {}) as Submission['picks'], step: lesson.state.steps[lesson.learner]! });
      if (!played.ok) throw new Error(`The learner could not make "${move}": ${played.reason}`);
    },
  };
}

/**
 * The checks every game needs, which `boardsmith test` runs on each game: random games at the fewest
 * and the most seats, failing on a hidden-information leak (see checkHiddenInformation), a position
 * nobody can move on from that the rules did not end, or a state larger than a host keeps.
 */
export function checkGame<T>(game: GameRules<T>, options: { readonly maxStateBytes: number; readonly games?: number }): { readonly positions: number; readonly largestState: number } {
  let positions = 0;
  let largestState = 0;
  for (const seats of new Set([game.players.min, game.players.max])) {
    const counts = checkHiddenInformation(game, { seats, games: options.games ?? 5, seed: `check:${seats}` });
    positions += counts.positions;
    largestState = Math.max(largestState, counts.largestState);
  }
  if (largestState > options.maxStateBytes) {
    throw new Error(`${game.name}'s state grew to ${largestState} bytes in a random game, and a host keeps at most ${options.maxStateBytes}. Keep less in the state: derive what can be worked out, and drop what is done with.`);
  }
  return { positions, largestState };
}

/** What a move in a test world told the seats, and how many times the host ran it before every partition it reached was loaded. */
export type WorldMove = Told<unknown> & { readonly runs: number };

/** A wake the test world's clock ran: the row, the time it ran at, and what its move told the seats. */
export type WokenMove = WakeRun & { readonly now: number } & WorldMove;

/** A world for a test, held as a host holds one: each partition stored on its own, a seat shown only what it sees, and a move run on only the partitions it reaches. */
export interface HostedWorld<G> {
  /** Make a move by name, with picks typed from the rules; throws the world's reason when it is refused. */
  play<K extends MoveName<G>>(seat: number, move: K, ...picks: PicksArg<G, K>): WorldMove;
  /** The reason the world refuses this move; throws when the world takes it. */
  refusal<K extends MoveName<G>>(seat: number, move: K, ...picks: PicksArg<G, K>): string;
  /** The seat's moves and their first picks, worked out from the partitions it sees alone: `first` leaves out a move whose first pick reads any other. */
  offers(seat: number): SeatChoices;
  /** What the seat is sent, built from the partitions it sees alone. */
  view(seat: number): SeatView<G>;
  /** Every partition stored, by name. */
  readonly partitions: Readonly<Record<string, Json>>;
  /** The time on the world's clock, which only `advance` moves: each move is stamped with it. */
  readonly now: number;
  /** The wakes pending, in the order they fall due: none once the world has ended. */
  readonly wakes: readonly SetWake[];
  /** Whether the world's rules have ended it, after which it refuses every move, wake and presence change. */
  readonly ended: boolean;
  /**
   * Move the clock forward, as a host that wakes the world after `ms`: every wake that falls due on the way runs, in time order, each at its
   * own due time, and a repeating wake late by more than one interval runs once, at the last time it fell due. No real time passes.
   */
  advance(ms: number): readonly WokenMove[];
  /** Run the world's `arrive` handler, as a host does when the seat's first page opens; throws the world's reason when it is refused. */
  arrive(seat: number): WorldMove;
  /** Run the world's `depart` handler, as a host does once the seat's last page has stayed closed for its grace. */
  depart(seat: number): WorldMove;
  /** Run the world's `leave` handler, as a host does when the seat is given up, before its chair goes to anyone else. */
  leave(seat: number): WorldMove;
  /** Run the world's referral onJoin, as a host does when it gives `seat` to a player `inviterSeat` referred; throws the world's reason when it is refused. */
  join(seat: number, inviterSeat: number): WorldMove;
  /** Run the world's referral onGrant for the inviter's seat with the platform's grant, claimed by now; throws the world's reason when it is refused. */
  grant(seat: number, grant: ReferralGrant): WorldMove;
}

// A world held as a host holds one: each partition stored apart, a seat shown what it sees, and each call run again with what it reached loaded.
function hosting(rules: GameRules<unknown>, seed: string, startAt: number) {
  const { schema } = rules;
  const { data, ...first } = start(rules, { seed, seats: rules.players.max }).state;
  let engine: Omit<WorldState<unknown>, 'data'> = first;
  let now = startAt;
  // Kept in due order; wakes due together stay in the order they were set.
  let pending: SetWake[] = [];
  const stored = new Map(Object.entries(partitionsOf(schema, data as Readonly<Record<string, Json>>)));
  const seenBy = (seat: number): Set<string> =>
    new Set([...stored].filter(([name, value]) => {
      const audience = audienceOf(schema, name, value);
      return audience === 'everyone' || audience.includes(seat);
    }).map(([name]) => name));
  const resident = (names: ReadonlySet<string>, absent: ReadonlySet<string>): Resident => ({
    state: residentState(schema, engine, Object.fromEntries([...names].map((name) => [name, stored.get(name)!]))),
    absent: [...absent],
  });
  // As a host does: start from what the seat sees (a wake, from nothing), and load what each run reaches until the call runs through.
  const loading = <R extends object>(seat: number | null, call: (resident: Resident) => R | Missing): { readonly answer: Exclude<R, Missing>; readonly runs: number } => {
    const loaded = seat === null ? new Set<string>() : seenBy(seat);
    const absent = new Set<string>();
    for (let runs = 1; ; runs += 1) {
      const answer = call(resident(loaded, absent));
      if (!('missing' in answer)) return { answer: answer as Exclude<R, Missing>, runs };
      for (const name of answer.missing) {
        if (loaded.has(name) || absent.has(name)) throw new Error(`The rules asked again for ${name}, which was given to them.`);
        (stored.has(name) ? loaded : absent).add(name);
      }
    }
  };
  return {
    seats: rules.players.max,
    attempt: (seat: number, move: string, picks: unknown = {}) => {
      const { answer, runs } = loading(seat, (given) => worldMove(rules, given, { seat, move, picks: picks as Readonly<Record<string, unknown>>, step: engine.steps[seat] ?? 0, now }));
      return { played: answer, runs };
    },
    nextPick: (partial: Omit<Submission, 'step'>) => loading(partial.seat, (given) => worldNextPick(rules, given, partial)).answer,
    // Started from what the seat sees, as a move is: a handler is about its seat.
    presence(seat: number, change: PresenceChange): WorldMove {
      return this.handle(seat, change, (given) => worldPresence(rules, given, { seat, change, now }));
    },
    join(seat: number, inviterSeat: number): WorldMove {
      return this.handle(seat, 'join', (given) => worldJoin(rules, given, { seat, inviterSeat, now }));
    },
    grant(seat: number, grant: ReferralGrant): WorldMove {
      return this.handle(seat, 'grant', (given) => worldGrant(rules, given, { seat, grant, now }));
    },
    handle(seat: number, name: string, run: (given: Resident) => WorldMoved<unknown>): WorldMove {
      const { answer, runs } = loading(seat, run);
      if (!answer.ok) throw new Error(`Seat ${seat}'s ${name} was refused: ${answer.reason}`);
      this.keep(answer);
      return { runs, log: answer.log, events: answer.events };
    },
    keep(played: Extract<WorldMoved<unknown>, { readonly ok: true }>) {
      const { written, deleted } = changedPartitions(schema, played.state, played.changes);
      for (const [name, value] of Object.entries(written)) stored.set(name, value);
      for (const name of deleted) stored.delete(name);
      const { data: _, ...after } = played.state;
      engine = after;
      pending = pendingAfter(pending, played.wakes, played.state);
    },
    advance(ms: number): WokenMove[] {
      if (!Number.isFinite(ms) || ms < 0) throw new Error(`advance(${ms}) would move the clock by no finite time forward. Give it the milliseconds to move on, 0 or more.`);
      const until = now + ms;
      const woken: WokenMove[] = [];
      for (let due = nextDue(pending, until); due !== undefined; due = nextDue(pending, until)) {
        const run: WakeRun = { ...due, until };
        const { answer, runs } = loading(null, (given) => worldWake(rules, given, run));
        if (!answer.ok) throw new Error(`The wake ${due.key} was refused, so the clock stands at ${now}, before it: ${answer.reason}`);
        // A wake is used up when it runs: one its move sets again under the same key is a new wake.
        pending = pending.filter((wake) => wake !== due);
        now = runsAt(due, until);
        this.keep(answer);
        woken.push({ ...run, now, runs, log: answer.log, events: answer.events });
      }
      now = until;
      return woken;
    },
    get now() {
      return now;
    },
    get pending() {
      return pending;
    },
    get ended() {
      return engine.ended === true;
    },
    offers: (seat: number) => worldChoices(rules, resident(seenBy(seat), new Set()), seat),
    view: (seat: number) => view(rules, resident(seenBy(seat), new Set()).state, seat),
    stored,
  };
}

/** Start a world for a test, from its setup, with every seat it holds, and its clock at `now` (0 when left out). */
export function world<G>(game: G, setup: { readonly seed?: string; readonly now?: number } = {}): HostedWorld<G> {
  const host = hosting(game as unknown as GameRules<unknown>, setup.seed ?? DEFAULT_SEED, setup.now ?? 0);
  return {
    play(seat, move, ...[picks]) {
      const { played, runs } = host.attempt(seat, move, picks);
      if (!played.ok) throw new Error(`Seat ${seat} could not make "${move}": ${played.reason}`);
      host.keep(played);
      return { runs, log: played.log, events: played.events };
    },
    refusal(seat, move, ...[picks]) {
      const { played } = host.attempt(seat, move, picks);
      if (played.ok) throw new Error(`Seat ${seat} made "${move}", which was expected to be refused.`);
      return played.reason;
    },
    offers: host.offers,
    view: (seat) => host.view(seat) as SeatView<G>,
    get partitions() {
      return Object.fromEntries(host.stored);
    },
    get now() {
      return host.now;
    },
    get wakes() {
      return host.pending;
    },
    get ended() {
      return host.ended;
    },
    advance: (ms) => host.advance(ms),
    arrive: (seat) => host.presence(seat, 'arrive'),
    depart: (seat) => host.presence(seat, 'depart'),
    leave: (seat) => host.presence(seat, 'leave'),
    join: (seat, inviterSeat) => host.join(seat, inviterSeat),
    grant: (seat, grant) => host.grant(seat, grant),
  };
}

/**
 * The checks every world needs, which `boardsmith test` runs on each world: random moves made through a
 * hosted world, which fail where a who or when reads a partition the seat does not see or a move reaches
 * every partition of a field, and the hidden-information check on a few seats at each position.
 */
export function checkHostedWorld<T>(game: GameRules<T>, options: { readonly games?: number; readonly moves?: number } = {}): { readonly positions: number } {
  const rules = game as unknown as GameRules<unknown>;
  const host = hosting(rules, 'check:world', 0);
  const random = new SeededRandom('check:world:moves');
  // Its own draws, so the moves a world without wakes is checked with stay as they were.
  const clock = new SeededRandom('check:world:clock');
  const everySeat = Array.from({ length: host.seats }, (_, i) => i + 1);
  const moves = options.moves ?? 200;
  let made = 0;
  // Every seat is listed at the first and last positions, so a who or when that reads what its seat cannot see fails however few seats a move asks.
  const listEverySeat = () => everySeat.forEach((seat) => host.offers(seat));
  try {
    listEverySeat();
    for (; made < moves; made += 1) {
      host.advance(clock.nextInt(CLOCK_STEP_MS));
      const next = randomHostedMove(host, everySeat, random);
      if (next === null) break;
      const { played } = host.attempt(next.seat, next.move, next.picks);
      if (!played.ok) throw new Error(`The world offered seat ${next.seat} "${next.move}" and then refused it: ${played.reason}`);
      host.keep(played);
    }
    listEverySeat();
  } catch (error) {
    throw new Error(`In the hosted world after ${made} moves: ${(error as Error).message}`);
  }
  const hidden = checkHiddenInformation(game, { seats: host.seats, games: options.games ?? 5, seed: 'check:world', watched: WATCHED_SEATS });
  return { positions: made + 1 + hidden.positions };
}

// Each hosted seat's moves are worked out from what it sees, which costs a pass over every partition, so seats are asked one at a time.
function randomHostedMove(host: Pick<ReturnType<typeof hosting>, 'offers' | 'nextPick'>, seats: readonly number[], random: SeededRandom): RandomMove | null {
  for (const seat of random.shuffle(seats)) {
    const next = pickRandomMove({ offers: () => ({ [seat]: host.offers(seat) }), nextPick: host.nextPick }, random);
    if (next !== null) return next;
  }
  return null;
}

// A world may hold hundreds of seats; checking each at every position is slow and finds what a few find.
const WATCHED_SEATS = 4;
