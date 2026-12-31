import { canUndo, choices, createState, defineSchema, nextPick, play, rulesFor, start, undo, value, view, type GameRules, type State, type StateOf, type UndoRow } from '../index.js';
import { checkers, schema } from '../examples/checkers.js';
import { createSeat, type Seat, type TableLink, type TableView } from './seat.js';

type Checkers = StateOf<typeof schema>;

// What crosses between a page and its table: plain JSON.
export const sent = <X>(crossing: X): X => JSON.parse(JSON.stringify(crossing)) as X;

// A table as a host runs one: it holds the state, answers each seat from the game's own rules, and shows every seat its view after a move.
export function table<G, T>(game: G, first: State<T>) {
  const rules = game as unknown as GameRules<unknown>;
  let state = first as State<unknown>;
  let rows: readonly UndoRow[] = [];
  const seats = new Map<number, Seat<G>>();
  let shown: Promise<unknown> = Promise.resolve();
  const showAll = () => {
    shown = Promise.all([...seats].map(([seat, page]) => page.show(sent({ ...view(rules, state, seat), offers: choices(rules, state)[seat], canUndo: canUndo(rules, state, rows, seat) === true }) as TableView)));
    return shown;
  };
  // A browser copies what a page posts with structuredClone, which cannot copy Vue's proxies.
  const link = (seat: number): TableLink => ({
    nextPick: async (partial) => sent(nextPick(rules, state, { seat, ...structuredClone(partial) })),
    play: async (submission) => {
      const played = play(rules, state, { seat, ...structuredClone(submission) });
      if (!played.ok) return played;
      state = played.state;
      rows = [...rows, played.undo];
      void showAll();
      return { ok: true };
    },
    undo: async (request) => {
      const undone = undo(rules, state, rows, { seat, ...request });
      if (!undone.ok) return undone;
      state = undone.state;
      rows = undone.rows;
      void showAll();
      return { ok: true };
    },
  });
  for (const seat of Object.keys(state.steps).map(Number)) seats.set(seat, createSeat<G>(link(seat)));
  return {
    seat: (n: number) => seats.get(n)!,
    get state() {
      return state as State<T>;
    },
    // Changes the game under the seats, as another seat's move would.
    set: (next: State<T>) => {
      state = next as State<unknown>;
      return showAll();
    },
    open: showAll,
    settled: () => shown,
  };
}

export const opening = (): State<Checkers> => start(checkers, { seed: 'seat', seats: 2 }).state;

// Seat 1's man on c7 can jump d6 and then either d4 or f4.
export const jumpPosition = (): State<Checkers> =>
  createState({
    schema,
    seed: 'jumps',
    seats: 2,
    setup: () => ({
      pieces: { a: { seat: 1, king: false, square: 'c7' }, b: { seat: 2, king: false, square: 'd6' }, c: { seat: 2, king: false, square: 'd4' }, d: { seat: 2, king: false, square: 'f4' } },
      turn: 1,
      moved: false,
      outcome: null,
      pliesSinceProgress: 0,
      positions: {},
    }),
  });

export const pieceOn = (state: State<Checkers>, square: string): string => Object.keys(state.data.pieces).find((id) => state.data.pieces[id]!.square === square)!;

const played = defineSchema({ done: value<string[]>() });
const rules = rulesFor(played);
const record = (move: string) => rules.move({ label: move[0]!.toUpperCase() + move.slice(1), who: () => 1 });

// A one-seat game with a pick of every kind, each move writing down what it was played with.
export const shapes = rules.game({
  name: 'Shapes',
  players: { min: 1, max: 1 },
  setup: () => ({ done: [] }),
  moves: {
    place: record('place')
      .choose('at', () => [[3, 4], [5, 6]])
      .apply(({ draft, picks }) => {
        draft.done = [...draft.done, `place ${JSON.stringify(picks.at)}`];
      }),
    walk: record('walk')
      .choose('route', () => [['n'], ['n', 'e']])
      .apply(({ draft, picks }) => {
        draft.done = [...draft.done, `walk ${picks.route.join('')}`];
      }),
    keep: record('keep')
      .choose('first', () => ['x', 'y'])
      .chooseMany('more', () => ({ from: ['x', 'y', 'z'], min: 1, max: 2 }))
      .apply(({ draft, picks }) => {
        draft.done = [...draft.done, `keep ${picks.first} ${picks.more.join('')}`];
      }),
    bid: record('bid')
      .number('amount', () => ({ min: 0, max: 9 }))
      .apply(({ draft, picks }) => {
        draft.done = [...draft.done, `bid ${picks.amount}`];
      }),
  },
});

export const shapesOpening = () => start(shapes, { seed: 'shapes', seats: 1 }).state;
