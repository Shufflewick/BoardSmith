import { computed, inject, provide, shallowRef, type InjectionKey } from 'vue';
import { key } from '../moves.js';
import type { MovesOf, Offer, PickOffer, PicksOf, SeatOffers } from '../moves.js';
import type { Json } from '../state.js';
import type { SeatView } from '../views.js';

/** What a table shows one seat: its view, the derived values for it, and the moves it may make now. A spectator has no moves. */
export interface TableView {
  readonly data: Json;
  readonly derived: Json;
  readonly offers?: SeatOffers;
}

/** A table's answer: done, or the reason it was refused. */
export type Answer<X = {}> = ({ readonly ok: true } & X) | { readonly ok: false; readonly reason: string };

type Picks = Readonly<Record<string, Json>>;

/** How a seat's page asks its table about moves. The table answers from the game's own rules. */
export interface TableLink {
  /** The next pick a move needs after these picks, or null when the move is ready to play. */
  nextPick(partial: { readonly move: string; readonly picks: Picks }): Promise<Answer<{ readonly next: PickOffer | null }>>;
  play(submission: { readonly move: string; readonly picks: Picks; readonly step: number }): Promise<Answer>;
}

// A seat typed by no game takes any move name and any value, as the action panel does.
type MoveName<G> = unknown extends G ? string : keyof MovesOf<G> & string;

type Element<V> = V extends readonly (infer U)[] ? U : never;

/** Anything a board may pick: an option of some move's pick, or one square of a path. */
export type Pickable<G> = unknown extends G ? Json : { [K in MoveName<G>]: PicksOf<G, K>[keyof PicksOf<G, K>] }[MoveName<G>] extends infer V ? V | Element<V> : never;

/** A move the seat has started and not yet played: its picks so far and the pick it needs next. */
export interface Making {
  readonly move: string;
  readonly label: string;
  readonly picks: Picks;
  readonly next: PickOffer;
  /** The squares of a path picked so far, when the next pick's options are paths. */
  readonly path: readonly Json[];
  /** The options marked so far, when the next pick takes several. */
  readonly marked: readonly Json[];
}

/** One seat at a table: what it sees, and the move it is making, shared by its board and its action panel. */
export interface Seat<G> {
  /** What the seat sees now, typed from the game's rules; null until the table first shows it. */
  readonly view: SeatView<G> | null;
  readonly moves: readonly Offer[];
  readonly making: Making | null;
  /** The options of the next pick still open: for paths, those that go on from the path so far. */
  readonly choices: readonly Json[];
  /** Why the last thing the seat tried was refused. */
  readonly error: string | null;
  /** Start a move by name, as the action panel does. */
  start(move: MoveName<G>): Promise<void>;
  /** Pick something for the move being made, or start the one move that offers it first. */
  pick(value: Pickable<G>): Promise<void>;
  /** Pick the options marked so far, for a pick that takes several. */
  confirm(): Promise<void>;
  /** Take back the last pick, or stop making the move when there is none. */
  back(): Promise<void>;
  cancel(): void;
  /** Whether picking this now does something: highlight it. */
  isTarget(value: Pickable<G>): boolean;
  /** Whether this is already part of the move being made: show it chosen. */
  isPicked(value: Pickable<G>): boolean;
  /** Show the table's latest view of this seat; settles once the board knows what each move starts with. */
  show(view: TableView): Promise<void>;
}

const same = (a: unknown, b: unknown): boolean => key(a) === key(b);

const startsWith = (option: Json, path: readonly Json[]): option is readonly Json[] =>
  Array.isArray(option) && option.length > path.length && path.every((square, i) => same(option[i], square));

// What a board may click for this pick: its options, or the next square of each path that goes on from the path so far.
function targetsOf(next: PickOffer, path: readonly Json[]): Json[] {
  if (next.kind === 'chooseMany') return [...next.from];
  if (next.kind !== 'choose') return [];
  return next.options.flatMap((option) => (startsWith(option, path) ? [option[path.length]!] : path.length === 0 && !Array.isArray(option) ? [option] : []));
}

/** A seat that talks to its table through `link`. Provide it to the board and the action panel with `provideSeat`. */
export function createSeat<G>(link: TableLink): Seat<G> {
  const shown = shallowRef<TableView | null>(null);
  const firsts = shallowRef<ReadonlyMap<string, PickOffer>>(new Map());
  const making = shallowRef<Making | null>(null);
  const error = shallowRef<string | null>(null);
  // Bumped whenever an answer on its way could no longer apply: a new step, or the move being dropped.
  let turn = 0;
  let shows = 0;

  const moves = computed(() => shown.value?.offers?.moves ?? []);
  const step = () => shown.value?.offers?.step;

  const ask = async (move: string, picks: Picks): Promise<Answer<{ readonly next: PickOffer | null }> | null> => {
    const asked = turn;
    const answer = await link.nextPick({ move, picks });
    return asked === turn ? answer : null;
  };

  const play = async (move: string, picks: Picks): Promise<void> => {
    making.value = null;
    turn += 1;
    const answer = await link.play({ move, picks, step: step()! });
    if (!answer.ok) error.value = answer.reason;
  };

  const advance = async (move: string, label: string, picks: Picks): Promise<void> => {
    const answer = await ask(move, picks);
    if (answer === null) return;
    if (!answer.ok) {
      error.value = answer.reason;
      return;
    }
    if (answer.next === null) return play(move, picks);
    making.value = { move, label, picks, next: answer.next, path: [], marked: [] };
  };

  const offered = (move: string): Offer | undefined => moves.value.find((offer) => offer.move === move);

  const start = async (move: string): Promise<void> => {
    error.value = null;
    const offer = offered(move);
    if (offer === undefined) throw new Error(`This seat has no move named "${move}" now. Its moves are ${moves.value.map((one) => one.move).join(', ') || 'none'}.`);
    if (!offer.available) {
      error.value = offer.reason;
      return;
    }
    turn += 1;
    const first = firsts.value.get(move);
    if (first === undefined) return advance(move, offer.label, {});
    making.value = { move, label: offer.label, picks: {}, next: first, path: [], marked: [] };
  };

  const choose = (value: Json): Promise<void> => {
    const { move, label, picks, next } = making.value!;
    return advance(move, label, { ...picks, [next.name]: value });
  };

  const pickNow = async (value: Json): Promise<void> => {
    const current = making.value!;
    const { next, path, marked } = current;
    if (next.kind === 'chooseMany') {
      making.value = { ...current, marked: marked.some((one) => same(one, value)) ? marked.filter((one) => !same(one, value)) : [...marked, value] };
      return;
    }
    if (next.kind !== 'choose' || next.options.some((option) => same(option, value))) return choose(value);
    const longer = [...path, value];
    const going = next.options.filter((option) => startsWith(option, path) && same(option[path.length], value));
    if (going.length === 0) return;
    if (going.length === 1 && (going[0] as readonly Json[]).length === longer.length) return choose(going[0]!);
    making.value = { ...current, path: longer };
  };

  const pick = async (value: Json): Promise<void> => {
    error.value = null;
    if (making.value !== null) return pickNow(value);
    const starting = [...firsts.value].filter(([, first]) => targetsOf(first, []).some((target) => same(target, value)));
    if (starting.length > 1) {
      error.value = `${starting.map(([move]) => offered(move)!.label).join(' and ')} can each start with this. Choose which move in the action panel.`;
      return;
    }
    if (starting.length === 0) return;
    await start(starting[0]![0]);
    return pickNow(value);
  };

  const back = async (): Promise<void> => {
    const current = making.value;
    if (current === null) return;
    if (current.path.length > 0) {
      making.value = { ...current, path: current.path.slice(0, -1) };
      return;
    }
    const names = Object.keys(current.picks);
    if (names.length === 0) return cancel();
    const { [names.at(-1)!]: _dropped, ...earlier } = current.picks;
    turn += 1;
    return advance(current.move, current.label, earlier);
  };

  const cancel = (): void => {
    turn += 1;
    making.value = null;
  };

  const firstPicks = async (view: TableView): Promise<void> => {
    const asked = shows;
    const available = (view.offers?.moves ?? []).filter((offer) => offer.available);
    const answers = await Promise.all(available.map(async ({ move }) => [move, await link.nextPick({ move, picks: {} })] as const));
    if (asked !== shows) return;
    firsts.value = new Map(answers.flatMap(([move, answer]) => (answer.ok && answer.next !== null ? [[move, answer.next] as const] : [])));
  };

  const targets = computed(() => {
    const current = making.value;
    if (current !== null) return targetsOf(current.next, current.path);
    return [...firsts.value.values()].flatMap((first) => targetsOf(first, []));
  });

  const choices = computed(() => {
    const next = making.value?.next;
    if (next === undefined) return [];
    if (next.kind === 'chooseMany') return next.from;
    if (next.kind !== 'choose') return [];
    const { path } = making.value!;
    return path.length === 0 ? next.options : next.options.filter((option) => startsWith(option, path) || same(option, path));
  });

  const pickedNow = computed(() => {
    const current = making.value;
    if (current === null) return [];
    return [...Object.values(current.picks).flatMap((one) => (Array.isArray(one) ? [one, ...one] : [one])), ...current.path, ...current.marked];
  });

  return {
    get view() {
      return shown.value as SeatView<G> | null;
    },
    get moves() {
      return moves.value;
    },
    get making() {
      return making.value;
    },
    get choices() {
      return choices.value;
    },
    get error() {
      return error.value;
    },
    start,
    pick: (value) => pick(value as Json),
    confirm: () => choose(making.value!.marked),
    back,
    cancel,
    isTarget: (value) => targets.value.some((target) => same(target, value)),
    isPicked: (value) => pickedNow.value.some((one) => same(one, value)),
    show: (view) => {
      const moved = view.offers?.step !== step() || shown.value === null;
      shown.value = view;
      if (!moved) return Promise.resolve();
      turn += 1;
      shows += 1;
      making.value = null;
      error.value = null;
      firsts.value = new Map();
      return firstPicks(view);
    },
  };
}

const SEAT: InjectionKey<Seat<unknown>> = Symbol('boardsmith-next-seat');

/** Share a seat with the board and the action panel below this component. */
export function provideSeat<G>(seat: Seat<G>): void {
  provide(SEAT, seat as Seat<unknown>);
}

/** The seat a board or panel shows, typed from the game's rules: `useSeat<typeof game>()` with `import type { game }`. */
export function useSeat<G>(): Seat<G> {
  const seat = inject(SEAT, null);
  if (seat === null) throw new Error('useSeat() was called outside a seat. Call provideSeat(createSeat(link)) in a component above the board and the action panel.');
  return seat as Seat<G>;
}
