import { computed, getCurrentScope, inject, onScopeDispose, provide, shallowRef, type InjectionKey } from 'vue';
import { asDeclared, drawnTable, type DrawnTable } from '../drawn.js';
import { key } from '../moves.js';
import type { Answer, ShownView } from '../../ui/host/format.js';
import { createHideChrome, HIDE_CHROME_KEY } from '../../ui/composables/hideChrome.js';
import { createMenuCommands, MENU_COMMANDS_KEY } from '../../ui/composables/menuCommands.js';
import type { GameEvent, MovesOf, Offer, PickOffer, PicksOf } from '../moves.js';
import type { Json } from '../state.js';
import type { SeatView } from '../views.js';
import { PLAYBACK_LIMIT_MS } from './playback.js';
import { byNumber, withNames } from './seat-names.js';

type Picks = Readonly<Record<string, Json>>;

/** What a table shows one seat, with its time limit read on this page's clock. */
export interface TableView extends ShownView {
  /** When the time limit running now runs out, in milliseconds as `Date.now()` reads it; null or absent when none runs. */
  readonly deadline?: number | null;
}

/** How a seat's page asks its table about moves. The table answers from the game's own rules. */
export interface TableLink {
  /** The next pick a move needs after these picks, or null when the move is ready to play. */
  nextPick(partial: { readonly move: string; readonly picks: Picks }): Promise<Answer<{ readonly next: PickOffer | null }>>;
  play(submission: { readonly move: string; readonly picks: Picks; readonly step: number }): Promise<Answer>;
  /** Take back the seat's last move, asked at the step the seat was offered its moves at. */
  undo(request: { readonly step: number }): Promise<Answer>;
}

// A seat typed by no game takes any move name and any value, as the action panel does.
export type MoveName<G> = unknown extends G ? string : keyof MovesOf<G> & string;

type Element<V> = V extends readonly (infer U)[] ? U : never;

type PickValue<G> = { [K in MoveName<G>]: PicksOf<G, K>[keyof PicksOf<G, K>] }[MoveName<G>];

/** An option of some move's pick, as a board picks it whole: for a pick of several, one of them. */
export type PickOption<G> = unknown extends G ? Json : PickValue<G> | Element<PickValue<G>>;

/** One square of a path, for a pick whose options are paths that a board builds square by square. */
export type PathSquare<G> = unknown extends G ? Json : Element<PickValue<G>>;

// A whole option, one of a pick of several, or for a path the squares built so far.
type Labelled<V> = V | Element<V> | (V extends readonly unknown[] ? readonly Element<V>[] : never);

type LabelledMove<G> = { [K in keyof MovesOf<G> & string]: { readonly move: K; readonly view: SeatView<G> } }[keyof MovesOf<G> & string];

type PicksSoFar<G, K extends keyof MovesOf<G>> = { readonly [Made in keyof PicksOf<G, K>]?: PicksOf<G, K>[Made] };

type LabelledPick<G> = {
  [K in keyof MovesOf<G> & string]: {
    [N in keyof PicksOf<G, K> & string]: { readonly move: K; readonly pick: N; readonly picks: PicksSoFar<G, K>; readonly view: SeatView<G> };
  }[keyof PicksOf<G, K> & string];
}[keyof MovesOf<G> & string];

type LabelledOption<G> = {
  [K in keyof MovesOf<G> & string]: {
    [N in keyof PicksOf<G, K> & string]: { readonly move: K; readonly pick: N; readonly option: Labelled<PicksOf<G, K>[N]>; readonly picks: PicksSoFar<G, K>; readonly view: SeatView<G> };
  }[keyof PicksOf<G, K> & string];
}[keyof MovesOf<G> & string];

/** How the Action Panel words a game, as `defineUi` takes it. Each is handed this seat's view and returns the words, or undefined to keep what the rules say. */
export interface Labels<G> {
  /** A move's name, in the list of moves and while it is being made. */
  readonly move?: (move: LabelledMove<G>) => string | undefined;
  /** The prompt of the pick a move needs next, handed the picks made so far; undefined shows the rules' prompt, or the pick's name. */
  readonly prompt?: (pick: LabelledPick<G>) => string | undefined;
  /** An option of a pick, handed the picks made so far; undefined shows its value. The "So far" line hands it the path built so far, which may be shorter than any option. */
  readonly option?: (option: LabelledOption<G>) => string | undefined;
  /** The moves the panel draws as destructive, such as one that ends a player's game: set apart by a ring, a glyph and words a screen reader reads, not by colour alone. */
  readonly destructive?: readonly MoveName<G>[];
}

/** A game's Labels, typed for no game: the panel hands them only the moves, picks and options the game offers. */
export type PanelLabels = { readonly [K in Exclude<keyof Labels<unknown>, 'destructive'>]?: (labelled: never) => string | undefined } & { readonly destructive?: readonly string[] };

/** An event the rules emitted to this seat, typed from the game's rules. */
type SeatEvent<G> = unknown extends G ? Json : GameEvent<G>;

/** A move the seat has started and not yet played: its picks so far and the pick it needs next. */
export interface Making {
  readonly move: string;
  readonly label: string;
  readonly picks: Picks;
  readonly next: PickOffer;
  /** The view the table last checked the picks against: until it checks them against a newer one, word them from this. */
  readonly view: Pick<TableView, 'data' | 'derived'>;
  /** The squares of a path built so far on the board, when the next pick's options are paths. */
  readonly path: readonly Json[];
  /** The options marked so far, when the next pick takes several. */
  readonly marked: readonly Json[];
  /** The number or text last sent for the next pick when the table could not be reached: its field starts from this, not the pick's starting value. */
  readonly entered?: string | number;
}

/** One seat at a table: what it sees, and the move it is making, shared by its board and its action panel. */
export interface Seat<G> {
  /** What the seat sees now, typed from the game's rules; null until the table first shows it. */
  readonly view: SeatView<G> | null;
  /** The words the page uses for a seat: its player's name, with the seat for players who share one or are called "You", or "Seat 2" for a seat with no name. */
  nameOf(seat: number): string;
  readonly moves: readonly Offer[];
  readonly making: Making | null;
  /** The options of the next pick still open: for paths, those that go on from the path built so far. */
  readonly choices: readonly Json[];
  /** Why the last thing the seat tried was refused, or could not be sent. */
  readonly error: string | null;
  /** Whether the seat plays: a spectator, and every seat of a finished game, only watches. */
  readonly playing: boolean;
  /** Whether the table says the seat may take back its last move now. */
  readonly canUndo: boolean;
  /** When the game's time limit runs out, in milliseconds on this page's clock: count down to it from `Date.now()`. Null when no time limit runs. */
  readonly deadline: number | null;
  /** Why the board holds the seat's moves while it plays something back, and the moves every playback running leaves open; null when it holds none. */
  readonly holding: Holding<G> | null;
  /** Hold every move but those `open` names, greyed in the panel with this reason, and Undo, the message log and the result of the game until the playback settles, for three minutes at most. A hold that leaves no move open also holds the host's bots. */
  hold(reason: string, playback: PromiseLike<unknown>, options?: { readonly open?: readonly MoveName<G>[] }): void;
  /** End every playback's hold, as the page does when the board cannot be drawn. */
  release(): void;
  /** Used by the page, not by a board, as it turns to another viewer: drop the move being made, why the last thing was refused, and whatever answers are still to come. */
  reset(): void;
  /** Start a move by name, as the action panel does. */
  start(move: MoveName<G>): Promise<void>;
  /** Pick a whole option for the move being made, or start the one move whose first pick offers it. Marks or unmarks it when the pick takes several. An option the rules list as unavailable is not picked: the seat's error says why. */
  pick(option: PickOption<G>): Promise<void>;
  /** Add a square to the path being built, or start the one move whose first pick has a path from it. Picking the last square again ends the path there. */
  extend(square: PathSquare<G>): Promise<void>;
  /** Pick the options marked so far, for a pick that takes several. */
  confirm(): Promise<void>;
  /** Take back the last square, mark or pick, or stop making the move when there is none. */
  back(): Promise<void>;
  /** Stop making the move, and drop what it was refused. With no move being made, the seat's error stays. */
  cancel(): void;
  /** Take back the seat's last move; the table says why when it may not. */
  undo(): Promise<void>;
  /** Whether picking this option now does something: highlight it. */
  isTarget(option: PickOption<G>): boolean;
  /** Whether adding this square to the path now does something: highlight it. */
  canExtend(square: PathSquare<G>): boolean;
  /** Whether this is already part of the move being made, a square of its path or a marked option: show it chosen. */
  isPicked(value: PickOption<G> | PathSquare<G>): boolean;
  /** Whether this option is marked, for a pick that takes several. */
  isMarked(option: PickOption<G>): boolean;
  /** Hear each event the rules emit to this seat, as the view it led to is shown. Called in a board's setup, it stops when the board unmounts; the function it returns stops it sooner. */
  onEvent(handler: (event: SeatEvent<G>) => void): () => void;
  /** Whether a board hears the panel hand it a pick, so the panel offers "Choose on the board". */
  readonly boardListens: boolean;
  /** Hear the Action Panel hand the pick being made to the board, to bring it into view and take focus. Called in a board's setup, it stops when the board unmounts; the function it returns stops it sooner. */
  onHanded(handler: (making: Making) => void): () => void;
  /** Hand the pick being made to the board, as the panel's "Choose on the board" does. */
  handToBoard(): void;
  /** Used by the page, not by a board: the table the rules' zone kinds and names describe, with the first pick of each move open now, and the table as the move being made was last checked against, which still names every option it offers; null in a game that describes none. */
  readonly table: { readonly drawn: DrawnTable; readonly named: DrawnTable; readonly opening: ReadonlyMap<string, PickOffer> } | null;
  /** Show the table's latest view of this seat, and hand its listeners the events of the move that led to it; settles once the move being made, if any, is checked against it. */
  show(view: TableView, events?: readonly Json[]): Promise<void>;
}

type Next = Answer<{ readonly next: PickOffer | null }>;

type Begun = Pick<Making, 'move' | 'label'>;

export const same = (a: unknown, b: unknown): boolean => key(a) === key(b);

// A board may keep a pick in a ref, whose proxy no browser can post to the table.
const plain = (value: Json): Json => (typeof value === 'object' ? (JSON.parse(JSON.stringify(value)) as Json) : value);

const startsWith = (option: Json, path: readonly Json[]): option is readonly Json[] =>
  Array.isArray(option) && option.length > path.length && path.every((square, i) => same(option[i], square));

const LOST = 'The table could not be reached. Try again.';
// A play or undo the table did not answer may still have reached it.
const UNSURE = 'The table could not be reached, so it may not have taken this. Try again.';
const AMBIGUOUS = 'More than one move can start with this. Choose which in the action panel.';


/** A board's playback holding the seat: the reason the panel shows, and the moves it leaves open. */
export interface Holding<G> {
  readonly reason: string;
  readonly open: readonly MoveName<G>[];
}

interface Hold extends Holding<unknown> {
  readonly open: readonly string[];
  readonly limit: ReturnType<typeof setTimeout>;
}

// The options a board may pick whole now.
export function optionsOf(next: PickOffer): readonly Json[] {
  return next.kind === 'choose' ? next.options : next.kind === 'chooseMany' ? next.from : [];
}

// The squares a board may add to the path now, and the last square again when the path so far is a whole option.
function squaresOf(next: PickOffer, path: readonly Json[]): Json[] {
  if (next.kind !== 'choose') return [];
  const going = next.options.flatMap((option) => (startsWith(option, path) ? [option[path.length]!] : []));
  return path.length > 0 && next.options.some((option) => same(option, path)) ? [...going, path.at(-1)!] : going;
}

// Why the rules refuse an option this matches, which they list as unavailable; undefined when they list none.
function whyNot(next: PickOffer, matches: (option: Json) => boolean): string | undefined {
  return next.kind === 'choose' ? next.unavailable?.find(({ option }) => matches(option))?.reason : undefined;
}

// What adding a square does to a path: picks the path it completes, lengthens it, or nothing when no path goes there.
function extended(options: readonly Json[], path: readonly Json[], square: Json): { readonly picked: readonly Json[] } | { readonly path: readonly Json[] } | null {
  if (path.length > 0 && same(path.at(-1), square) && options.some((option) => same(option, path))) return { picked: path };
  const longer = [...path, square];
  const going = options.filter((option) => startsWith(option, path) && same(option[path.length], square));
  if (going.length === 0) return null;
  return going.length === 1 && same(going[0], longer) ? { picked: longer } : { path: longer };
}

// The move being made, brought up to what the table now says it may pick next, or dropped with the table's reason.
function refreshed(current: Making, again: Next): { readonly making: Making | null; readonly reason?: string } {
  if (!again.ok) return { making: null, reason: again.reason };
  const { next } = again;
  if (next === null) return { making: null };
  const path = squaresOf(next, current.path).length > 0 ? current.path : [];
  return { making: { ...current, next, path, marked: current.marked.filter((one) => optionsOf(next).some((option) => same(option, one))) } };
}

// A move the seat is no longer offered, as when its turn passed or the game ended, closes with no error: the player did nothing wrong. One put back after the table could not be reached to play it may have been played, so it closes once the game moves on, lest it be sent twice.
function closedBy(current: Making, view: TableView, moved: boolean): boolean {
  return !view.offers?.moves.some((offer) => offer.move === current.move) || (moved && current.entered !== undefined);
}

// The move open when a play could not reach the table, holding in its field the number or text sent when that play was this move's.
function putBack(was: Making, begun: Begun, picks: Picks): Making {
  const field = was.move === begun.move && (was.next.kind === 'number' || was.next.kind === 'text');
  return field ? { ...was, entered: picks[was.next.name] as string | number } : was;
}

/** A seat that talks to its table through `link`, naming the players by `named`, which returns undefined for a seat with no name. Provide it to the board and the action panel with `provideSeat`. */
export function createSeat<G>(link: TableLink, named?: (seat: number) => string | undefined): Seat<G> {
  const nameOf = (seat: number): string => named?.(seat) ?? byNumber(seat);
  const shown = shallowRef<TableView | null>(null);
  // The table each view shown describes, kept as long as a move being made holds the view.
  const tables = new WeakMap<object, DrawnTable>();
  const making = shallowRef<Making | null>(null);
  const error = shallowRef<string | null>(null);
  const listeners = new Set<(event: Json) => void>();
  const boards = shallowRef<ReadonlySet<(making: Making) => void>>(new Set());
  const holds = shallowRef<readonly Hold[]>([]);
  const holding = computed((): Holding<unknown> | null => {
    const [first, ...rest] = holds.value;
    return first === undefined ? null : { reason: first.reason, open: first.open.filter((move) => rest.every((one) => one.open.includes(move))) };
  });
  const closes = (move: string): boolean => holding.value !== null && !holding.value.open.includes(move);
  // Bumped whenever an answer on its way could no longer apply: a later pick, or the move being dropped.
  let turn = 0;
  let shows = 0;
  // The step a play went out at, until the table refuses it, cannot be reached, or shows a later step.
  let sentAt: number | undefined;
  // Bumped as the page turns to another viewer, whom an answer owed to the one before tells nothing.
  let viewer = 0;

  const said = (reason: string): string => withNames(reason, nameOf);
  // What the table offers, which a playback greys in `moves` without changing.
  const tableMoves = computed(() => shown.value?.offers?.moves ?? []);
  const moves = computed((): readonly Offer[] => {
    const held = holding.value;
    return held === null ? tableMoves.value : tableMoves.value.map((offer) => (closes(offer.move) ? { ...offer, available: false, reason: held.reason } : offer));
  });
  // A playback's reason is the board's own words, which may hold names already.
  const saidMoves = computed(() => moves.value.map((offer) => (offer.available || closes(offer.move) ? offer : { ...offer, reason: said(offer.reason) })));
  const saidMaking = computed((): Making | null => {
    const current = making.value;
    if (current?.next.kind !== 'choose' || current.next.unavailable === undefined) return current;
    return { ...current, next: { ...current.next, unavailable: current.next.unavailable.map((one) => ({ ...one, reason: said(one.reason) })) } };
  });
  // The first pick of each open move the table listed one for, or null for a move that takes none.
  const firstOf = (move: string): PickOffer | null | undefined => shown.value?.offers?.first[move];
  const firsts = computed(() => new Map(Object.entries(shown.value?.offers?.first ?? {}).flatMap(([move, first]) => (first === null ? [] : [[move, first] as const]))));
  // The first picks of the moves no playback closes.
  const opening = computed(() => new Map([...firsts.value].filter(([move]) => !closes(move))));
  const step = () => shown.value?.offers?.step;
  const offered = (move: string): Offer | undefined => moves.value.find((offer) => offer.move === move);

  const ask = async (move: string, picks: Picks): Promise<Next> => {
    try {
      return await link.nextPick({ move, picks });
    } catch {
      return { ok: false, reason: LOST };
    }
  };

  // What the table says the move may pick next, or null when it cannot be reached.
  const reached = async (current: Making): Promise<Next | null> => {
    try {
      return await link.nextPick({ move: current.move, picks: current.picks });
    } catch {
      return null;
    }
  };

  // The move goes back to how it was when the table cannot be reached, a number or text field holding what was sent, so the player can send it again, unless the game has moved on since or another move has been begun.
  const play = async (begun: Begun, picks: Picks): Promise<void> => {
    const was = making.value;
    making.value = null;
    turn += 1;
    const [asked, at, by] = [turn, step()!, viewer];
    sentAt = at;
    const unsent = () => {
      if (sentAt === at) sentAt = undefined;
    };
    try {
      const answer = await link.play({ move: begun.move, picks, step: at });
      if (answer.ok || by !== viewer) return;
      unsent();
      error.value = answer.reason;
    } catch {
      if (by !== viewer) return;
      unsent();
      if (step() !== at) return;
      if (asked === turn && !closes(begun.move)) making.value = was === null ? null : putBack(was, begun, picks);
      error.value = UNSURE;
    }
  };

  // Ask what the move needs after these picks, and play it once it needs nothing more.
  const advance = async (begun: Begun, picks: Picks): Promise<void> => {
    turn += 1;
    const asked = turn;
    const answer = await ask(begun.move, picks);
    if (asked !== turn) return;
    // A playback that began while the table answered closes the move.
    if (closes(begun.move)) {
      error.value = holding.value!.reason;
      return;
    }
    if (!answer.ok) {
      error.value = answer.reason;
      return;
    }
    error.value = null;
    if (answer.next === null) return play(begun, picks);
    making.value = { move: begun.move, label: begun.label, picks, next: answer.next, view: shown.value!, path: [], marked: [] };
  };

  const start = async (move: string): Promise<void> => {
    error.value = null;
    const offer = offered(move);
    if (offer === undefined) throw new Error(`This seat has no move named "${move}" now. Its moves are ${moves.value.map((one) => one.move).join(', ') || 'none'}.`);
    if (!offer.available) {
      error.value = offer.reason;
      return;
    }
    const first = firstOf(move);
    if (first === undefined) return advance({ move, label: offer.label }, {});
    // A second press before the table shows the first would be refused as made at an earlier step.
    if (first === null) return sentAt === step() ? undefined : play({ move, label: offer.label }, {});
    turn += 1;
    making.value = { move, label: offer.label, picks: {}, next: first, view: shown.value!, path: [], marked: [] };
  };

  const choose = (value: Json): Promise<void> => {
    const current = making.value!;
    return advance(current, { ...current.picks, [current.next.name]: value });
  };

  // The one move whose first pick this would start, or null after saying why there is not one.
  const startedBy = (fits: (first: PickOffer) => boolean, refused: (first: PickOffer) => string | undefined): string | null => {
    if (error.value === AMBIGUOUS) error.value = null;
    const starting = [...opening.value].filter(([, first]) => fits(first)).map(([move]) => move);
    const reason = starting.length === 0 ? [...opening.value.values()].map(refused).find((one) => one !== undefined) : undefined;
    if (reason !== undefined) error.value = reason;
    if (starting.length === 0 && [...firsts.value].some(([move, first]) => closes(move) && fits(first))) error.value = holding.value!.reason;
    if (starting.length > 1) error.value = AMBIGUOUS;
    return starting.length === 1 ? starting[0]! : null;
  };

  // Start the one move whose first pick this fits; false when there is none to make.
  const begin = async (fits: (first: PickOffer) => boolean, refused: (first: PickOffer) => string | undefined): Promise<boolean> => {
    const move = startedBy(fits, refused);
    if (move !== null) await start(move);
    return making.value !== null;
  };

  const pick = async (option: Json): Promise<void> => {
    const refused = (next: PickOffer) => whyNot(next, (one) => same(one, option));
    if (making.value === null && !(await begin((first) => optionsOf(first).some((one) => same(one, option)), refused))) return;
    const current = making.value!;
    if (current.next.kind === 'chooseMany' && !current.next.from.some((one) => same(one, option))) return;
    const reason = refused(current.next);
    if (reason !== undefined) {
      error.value = reason;
      return;
    }
    error.value = null;
    if (current.next.kind !== 'chooseMany') return choose(option);
    const { marked } = current;
    making.value = { ...current, marked: marked.some((one) => same(one, option)) ? marked.filter((one) => !same(one, option)) : [...marked, option] };
  };

  const extend = async (square: Json): Promise<void> => {
    // A path the rules list as unavailable that this square would build toward.
    const refused = (next: PickOffer, path: readonly Json[]) => whyNot(next, (one) => same(one, [...path, square]) || startsWith(one, [...path, square]));
    if (making.value === null && !(await begin((first) => squaresOf(first, []).some((one) => same(one, square)), (first) => refused(first, [])))) return;
    const current = making.value!;
    const went = current.next.kind === 'choose' ? extended(current.next.options, current.path, square) : null;
    if (went === null) {
      const reason = refused(current.next, current.path);
      if (reason !== undefined) error.value = reason;
      return;
    }
    error.value = null;
    if ('picked' in went) return choose(went.picked);
    making.value = { ...current, path: went.path };
  };

  const back = async (): Promise<void> => {
    const current = making.value;
    if (current === null) return;
    if (current.path.length > 0 || current.marked.length > 0) {
      making.value = current.path.length > 0 ? { ...current, path: current.path.slice(0, -1) } : { ...current, marked: current.marked.slice(0, -1) };
      return;
    }
    const names = Object.keys(current.picks);
    if (names.length === 0) return leave();
    const { [names.at(-1)!]: _dropped, ...earlier } = current.picks;
    return advance(current, earlier);
  };

  const cancel = (): void => {
    turn += 1;
    making.value = null;
  };

  // What was said goes, but not a playback's hold.
  const drop = (): void => {
    cancel();
    if (error.value !== holding.value?.reason) error.value = null;
  };

  // The player leaves the move, and what it said goes with it; an error said of no move is still the player's to read.
  const leave = (): void => (making.value === null ? cancel() : drop());

  // The move being made, asked again until the answer is for the picks it has then; its marks and path made meanwhile are kept where they still fit, and the whole move when the table cannot be reached.
  const recheck = async (): Promise<void> => {
    shows += 1;
    const asked = shows;
    for (let current = making.value; current !== null; current = making.value) {
      const first = Object.keys(current.picks).length === 0 ? firstOf(current.move) : undefined;
      const again = first === undefined ? await reached(current) : { ok: true as const, next: first };
      if (asked !== shows) return;
      const latest = making.value;
      if (latest?.move === current.move && latest.picks === current.picks) {
        const now = again === null ? { making: latest, reason: LOST } : refreshed({ ...latest, view: shown.value! }, again);
        making.value = now.making;
        error.value = now.reason ?? (error.value === LOST ? null : error.value);
        return;
      }
    }
  };

  const ended = (ending: readonly Hold[]): void => {
    for (const one of ending) clearTimeout(one.limit);
    holds.value = holds.value.filter((one) => !ending.includes(one));
    if (ending.some((one) => one.reason === error.value) && holding.value?.reason !== error.value) error.value = null;
  };

  const hold = (reason: string, playback: PromiseLike<unknown>, { open = [] }: { readonly open?: readonly string[] } = {}): void => {
    if (making.value !== null && !open.includes(making.value.move)) cancel();
    const limit = setTimeout(() => {
      console.error(`[boardsmith] The board's playback "${reason}" held the page for ${PLAYBACK_LIMIT_MS / 60_000} minutes, the most a playback may, so the player may move again. End the promise handed to seat.hold when the playback ends.`);
      ended([held]);
    }, PLAYBACK_LIMIT_MS);
    const held: Hold = { reason, open, limit };
    holds.value = [...holds.value, held];
    Promise.resolve(playback).then(
      () => ended([held]),
      (thrown: unknown) => {
        console.error(`[boardsmith] The board's playback "${reason}" failed, so the player may move again: ${thrown instanceof Error ? thrown.message : String(thrown)}`);
        ended([held]);
      },
    );
  };

  const targets = computed(() => {
    const current = making.value;
    return current === null ? [...opening.value.values()].flatMap(optionsOf) : current.path.length === 0 ? optionsOf(current.next) : [];
  });

  const squares = computed(() => {
    const current = making.value;
    return current === null ? [...opening.value.values()].flatMap((first) => squaresOf(first, [])) : squaresOf(current.next, current.path);
  });

  const choices = computed(() => {
    const current = making.value;
    if (current === null) return [];
    const { next, path } = current;
    return path.length === 0 ? optionsOf(next) : optionsOf(next).filter((option) => startsWith(option, path) || same(option, path));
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
    nameOf,
    get moves() {
      return saidMoves.value;
    },
    get making() {
      return saidMaking.value;
    },
    get choices() {
      return choices.value;
    },
    get error() {
      return error.value === null || error.value === holding.value?.reason ? error.value : said(error.value);
    },
    get playing() {
      return shown.value?.offers !== undefined;
    },
    get canUndo() {
      return shown.value?.offers !== undefined && shown.value.canUndo === true && holding.value === null;
    },
    get deadline() {
      return shown.value?.deadline ?? null;
    },
    get holding() {
      return holding.value as Holding<G> | null;
    },
    hold,
    release: () => ended(holds.value),
    reset: () => {
      drop();
      viewer += 1;
      sentAt = undefined;
    },
    start,
    pick: (option) => pick(plain(option as Json)),
    extend: (square) => extend(plain(square as Json)),
    confirm: () => choose(making.value!.marked),
    back,
    cancel: leave,
    undo: async () => {
      error.value = holding.value?.reason ?? null;
      if (holding.value !== null) return;
      const [at, by] = [step()!, viewer];
      try {
        const answer = await link.undo({ step: at });
        if (!answer.ok && by === viewer) error.value = answer.reason;
      } catch {
        // A newer view shows what came of the undo.
        if (step() === at && by === viewer) error.value = UNSURE;
      }
    },
    isTarget: (option) => targets.value.some((one) => same(one, option)),
    canExtend: (square) => squares.value.some((one) => same(one, square)),
    isPicked: (value) => pickedNow.value.some((one) => same(one, value)),
    isMarked: (option) => making.value?.marked.some((one) => same(one, option)) ?? false,
    onEvent: (handler) => {
      const listener = handler as (event: Json) => void;
      listeners.add(listener);
      const stop = () => void listeners.delete(listener);
      if (getCurrentScope() !== undefined) onScopeDispose(stop);
      return stop;
    },
    get boardListens() {
      return boards.value.size > 0;
    },
    onHanded: (handler) => {
      // Each call its own listener, so stopping one leaves another that handed the same function.
      const listener = (current: Making) => handler(current);
      boards.value = new Set([...boards.value, listener]);
      const stop = () => {
        boards.value = new Set([...boards.value].filter((one) => one !== listener));
      };
      if (getCurrentScope() !== undefined) onScopeDispose(stop);
      return stop;
    },
    handToBoard: () => {
      const current = saidMaking.value;
      if (current !== null) for (const handler of boards.value) handler(current);
    },
    get table() {
      const drawn = shown.value === null ? undefined : tables.get(shown.value);
      if (drawn === undefined) return null;
      return { drawn, named: (making.value === null ? undefined : tables.get(making.value.view)) ?? drawn, opening: opening.value };
    },
    show: (sent, events = []) => {
      const view = asDeclared(sent);
      const moved = view.offers?.step !== step() || shown.value === null;
      const drawn = drawnTable(sent.derived);
      if (drawn !== undefined) tables.set(view, drawn);
      shown.value = view;
      if (moved) sentAt = undefined;
      const current = making.value;
      if (current !== null && closedBy(current, view, moved)) cancel();
      // The table answered with this view, so it is no longer lost; a move being made says for itself, in recheck, whether it is.
      if (moved || (error.value === LOST && making.value === null)) error.value = null;
      const checked = recheck();
      for (const event of events) for (const listener of [...listeners]) if (listeners.has(listener)) listener(event);
      return checked;
    },
  };
}

const SEAT: InjectionKey<Seat<unknown>> = Symbol('boardsmith-stepped-seat');

/** Share a seat with the board and the action panel below this component, and what `useMenuCommands` and `useHideChrome` need, which the page's shell provides in place of these. */
export function provideSeat<G>(seat: Seat<G>): void {
  provide(MENU_COMMANDS_KEY, createMenuCommands());
  provide(HIDE_CHROME_KEY, createHideChrome());
  provide(SEAT, seat as Seat<unknown>);
}

/** The seat a board or panel shows, typed from the game's rules: `useSeat<typeof game>()` with `import type { game }`. */
export function useSeat<G>(): Seat<G> {
  const seat = inject(SEAT, null);
  if (seat === null) throw new Error('useSeat() was called outside a seat. Call provideSeat(createSeat(link)) in a component above the board and the action panel.');
  return seat as Seat<G>;
}
