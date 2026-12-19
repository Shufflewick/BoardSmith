import { nextPick, offers, play, start, type GameRules, type MovesOf, type PicksOf, type SeatOffers, type TutorialStep } from './moves.js';
import { candidates } from './picking.js';
import { followTutorial, startTutorial, tutorialOf } from './tutorial.js';
import { checkHiddenInformation } from './hidden-check.js';
import { createState, type DeepReadonly, type Json, type State } from './state.js';
import { view, type SeatView } from './views.js';

type DataOf<G> = G extends GameRules<infer T> ? T : never;

type MoveName<G> = keyof MovesOf<G> & string;

// A move that takes no picks may leave them out.
type PicksArg<G, K extends MoveName<G>> = {} extends PicksOf<G, K> ? [picks?: PicksOf<G, K>] : [picks: PicksOf<G, K>];

/** One move as a table took it. */
export interface RecordedMove {
  readonly seat: number;
  readonly move: string;
  readonly picks: Readonly<Record<string, Json>>;
}

/** A game played at a table: how it started, every move in order, and the position it reached. Plain JSON, so a test can keep it in a file. */
export interface Recording {
  readonly seats: number;
  readonly seed: string;
  readonly options?: Readonly<Record<string, Json>>;
  /** The position it started from, when it did not start as a table starts. */
  readonly position?: Json;
  readonly moves: readonly RecordedMove[];
  readonly data: Json;
}

/** How a test table starts: as a table does, from a seed and options, or at a position written out as one literal. */
export type TableStart<G> = { readonly seats: number; readonly seed?: string } & (
  | { readonly options?: Readonly<Record<string, Json>>; readonly data?: undefined }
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
  /** What this table played, to keep in a file and replay. */
  recording(): Recording;
}

const DEFAULT_SEED = 'test';

type Options = Readonly<Record<string, Json>>;

const optionsOf = <G>(setup: TableStart<G>): Options => (setup as { readonly options?: Options }).options ?? {};

function firstState<G>(game: GameRules<unknown>, setup: TableStart<G>): State<unknown> {
  const seed = setup.seed ?? DEFAULT_SEED;
  if (setup.data === undefined) return start(game, { seed, seats: setup.seats, options: optionsOf(setup) }).state;
  return createState({ schema: game.schema, seed, seats: setup.seats, setup: () => setup.data as never });
}

/** A table for a test: it holds the game's state and plays moves the way a host does. */
export function table<G>(game: G, setup: TableStart<G>): TestTable<G> {
  const rules = game as unknown as GameRules<unknown>;
  let state = firstState(rules, setup);
  const moves: RecordedMove[] = [];
  const attempt = (seat: number, move: string, picks: unknown = {}) => play(rules, state, { seat, move, picks: picks as Readonly<Record<string, unknown>>, step: state.steps[seat] ?? 0 });
  const began: Omit<Recording, 'moves' | 'data'> = {
    seats: setup.seats,
    seed: setup.seed ?? DEFAULT_SEED,
    ...(setup.data === undefined ? { options: optionsOf(setup) } : { position: state.data as Json }),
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
    recording: () => ({ ...began, moves: [...moves], data: state.data as Json }),
  };
}

/** Play a recording again and check it reaches the position it recorded; returns the state it reached. */
export function replay<G>(game: G, recording: Recording): State<DataOf<G>> {
  const rules = game as unknown as GameRules<unknown>;
  const { seats, seed, position } = recording;
  let state = position === undefined
    ? start(rules, { seed, seats, options: recording.options ?? {} }).state
    : createState({ schema: rules.schema, seed, seats, setup: () => position as never });
  for (const [index, { seat, move, picks }] of recording.moves.entries()) {
    const played = play(rules, state, { seat, move, picks, step: state.steps[seat] ?? 0 });
    if (!played.ok) throw new Error(`Move ${index + 1} of the recording (seat ${seat} "${move}") was refused: ${played.reason}`);
    state = played.state;
  }
  if (JSON.stringify(state.data) !== JSON.stringify(recording.data)) {
    throw new Error('The recording ended in another position than the one it recorded: the rules changed what its moves do. If the change is meant, record the game again.');
  }
  return state as State<DataOf<G>>;
}

// Each pick a step leaves out gets its first option.
function stepPicks(rules: GameRules<unknown>, state: State<unknown>, seat: number, step: TutorialStep<Record<string, unknown>>): Record<string, unknown> {
  const named = (step.picks ?? {}) as Readonly<Record<string, unknown>>;
  const picks: Record<string, unknown> = {};
  for (;;) {
    const found = nextPick(rules, state, { seat, move: step.move, picks });
    if (!found.ok) throw new Error(found.reason);
    if (found.next === null) return picks;
    picks[found.next.name] = Object.hasOwn(named, found.next.name) ? named[found.next.name] : candidates(found.next)[0];
  }
}

const failed = (prefix: string, error: unknown): Error => new Error(`${prefix}${(error as Error).message}`);

/** Play the game's tutorial through, every seat's steps, filling each pick a step leaves to the learner with its first option; throws naming the first step that cannot be made. */
export function playTutorial<G>(game: G): State<DataOf<G>> {
  const rules = game as unknown as GameRules<unknown>;
  const { learner, steps } = tutorialOf(rules);
  let state: State<unknown>;
  try {
    state = startTutorial(rules).state;
  } catch (error) {
    throw failed('The tutorial could not start: ', error);
  }
  for (const [index, step] of steps.entries()) {
    const seat = step.seat ?? learner;
    try {
      const followed = followTutorial(rules, state, index, { seat, move: step.move, picks: stepPicks(rules, state, seat, step), step: state.steps[seat]! });
      if (!followed.ok) throw new Error(followed.reason);
      state = followed.state;
    } catch (error) {
      throw failed(`Step ${index + 1} of the tutorial ("${step.text}") cannot be made: `, error);
    }
  }
  return state as State<DataOf<G>>;
}

/**
 * The checks every game needs, which `boardsmith test` runs on each game: random games at the fewest
 * and the most seats, failing on a hidden-information leak (see checkHiddenInformation) or a state
 * larger than a host keeps.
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
