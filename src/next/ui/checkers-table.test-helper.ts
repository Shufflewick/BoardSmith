import { createState, nextPick, offers, play, start, view, type State, type StateOf } from '../index.js';
import { checkers, schema } from '../examples/checkers.js';
import { createSeat, type Seat, type TableLink } from './seat.js';

type Checkers = StateOf<typeof schema>;

// What crosses between a page and its table: plain JSON.
export const sent = <X>(value: X): X => JSON.parse(JSON.stringify(value)) as X;

// A table as a host runs one: it holds the state, answers each seat from the game's own rules, and shows every seat its view after a move.
export function table(first: State<Checkers>) {
  let state = first;
  const seats = new Map<number, Seat<typeof checkers>>();
  let shown: Promise<unknown> = Promise.resolve();
  const showAll = () => {
    shown = Promise.all([...seats].map(([seat, page]) => page.show(sent({ ...view(checkers, state, seat), offers: offers(checkers, state)[seat] }))));
    return shown;
  };
  const link = (seat: number): TableLink => ({
    nextPick: async (partial) => sent(nextPick(checkers, state, { seat, ...partial })),
    play: async (submission) => {
      const played = play(checkers, state, { seat, ...submission });
      if (!played.ok) return played;
      state = played.state;
      void showAll();
      return { ok: true };
    },
  });
  for (const seat of [1, 2]) seats.set(seat, createSeat<typeof checkers>(link(seat)));
  return {
    seat: (n: number) => seats.get(n)!,
    get state() {
      return state;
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
