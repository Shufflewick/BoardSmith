import { choices, nextPick, play, start, type Advanced, type GameRules, type PickOffer, type Played, type SeatChoices, type Submission, type Timer, type UndoRow } from './moves.js';
import { searchMove, type BotAnswer, type BotRequest } from './bot.js';
import type { GameEnding } from './ending.js';
import { advance, carryOf, due, expireAll, finish, type Due } from './platform.js';
import type { Carried } from './carry.js';
import type { SeatPicks } from './options.js';
import { schemaJson, type SchemaJson, type Views } from './schema.js';
import { isEnded, type Change, type Json, type State, type TableState } from './state.js';
import type { Told } from './events.js';
import { kept, undo, undoable } from './undo.js';
import { derivedFor } from './views.js';
import { worldChoices, worldGrant, worldJoin, worldMove, worldNextPick, worldPresence, worldWake, type Missing, type Resident, type WorldMoved } from './world.js';
import type { PresenceRun, Wakes, WakeRun } from './clock.js';
import type { GrantRun, JoinRun } from './referral.js';

/** A game's data as the wire carries it: a JSON object the host keeps and sends back without reading. */
export type WireData = Readonly<Record<string, unknown>>;

type Refused = { readonly ok: false; readonly reason: string };
type Picking = { readonly ok: true; readonly next: PickOffer | null };

/** Everything a host needs to know of a table's position beside its state. */
export interface TablePosition {
  readonly offers: Readonly<Record<number, SeatChoices>>;
  /** The time limit the game is under. */
  readonly timer: Timer | null;
  /** The work the game waits on, for the host to run with advance and finish. */
  readonly work: Due['work'];
  /** The seats that may take back their last move. */
  readonly undoable: readonly number[];
  /** How the game ended, or null while it goes on. */
  readonly ending: GameEnding | null;
  /** What an ended game leaves the next sitting of its campaign; null while it goes on, and for a game that carries nothing. */
  readonly carried: Carried | null;
}

/** A table's first state, what its setup told the table, and its position. */
export type Started = { readonly state: State<WireData> } & Told<Json> & TablePosition;

type Settled = { readonly ok: true; readonly changes: readonly Change[]; readonly rows: readonly UndoRow[] } & Told<Json> & TablePosition;

/** A table's change, for the host to apply to the state it keeps: the undo rows to keep in place of the ones it sent, and the position after it. */
export type TableChange = Settled | Refused;

/** The change made when a time limit ran out: the seats whose idle move was made, in order, and those the rules refused it to. */
export type TableExpiry = (Settled & { readonly seats: readonly number[]; readonly refused: readonly { readonly seat: number; readonly reason: string }[] }) | Refused;

/** A world's change, for the host to apply to the partitions it loaded, and the wakes to store and drop; or the partitions to load before running the same call again. */
export type WorldChange = ({ readonly ok: true; readonly changes: readonly Change[]; readonly wakes: Wakes } & Told<Json>) | Refused | Missing;

/** What a world shows one seat beside its view. */
export interface WorldSeat {
  readonly offers: SeatChoices;
  readonly derived: Json;
}

/**
 * What a built rules bundle exports, for a host to call with the game state as JSON on each call. One
 * member does each operation, and from rules version 16 it only gains members: a host built for a
 * version finds every member of that version in each later bundle. Recorded in src/contract/rules-wire.json.
 */
export interface RulesWire {
  /** What never changes while a game runs: who sees each part of the state, so the host builds each view without the game's code, and the move a referred seat founds a world with, null in a game that takes no referrals. */
  readonly about: { readonly schema: SchemaJson; readonly founding: string | null };
  /** Start a table: a seat option left out plays at its default, and `carried` is null but for a later sitting of a campaign. Throws, naming what does not fit. */
  setup(input: { readonly seed: string; readonly seats: number; readonly options: Readonly<Record<string, Json>>; readonly seatOptions: SeatPicks; readonly carried: Carried | null }): Started;
  /** The next pick a move needs after the picks so far, or null when it is ready to play. */
  nextPick(state: State<WireData>, partial: Omit<Submission, 'step'>): Picking | Refused;
  play(state: State<WireData>, rows: readonly UndoRow[], submission: Submission): TableChange;
  /** Take back the seat's last move, asked at the step the seat was offered its moves at. */
  undo(state: State<WireData>, rows: readonly UndoRow[], request: { readonly seat: number; readonly step: number }): TableChange;
  /** Make the idle move for every seat still holding it once the time limit ran out in the window named. */
  expire(state: State<WireData>, rows: readonly UndoRow[], window: string | number): TableExpiry;
  /** One bounded unit of the named work: the host keeps the progress and calls again until it gets the result. */
  advance(request: { readonly work: string; readonly input: Json; readonly progress?: Json }): Advanced<Json, Json>;
  /** Apply the work's result as the platform's own move, which no seat can make. */
  finish(state: State<WireData>, rows: readonly UndoRow[], report: { readonly work: string; readonly input: Json; readonly result: Json }): TableChange;
  /** The derived values of every audience named, from the views the host built: the spectators' own, and each seat's from both. */
  derived(views: { readonly spectator: Json; readonly seats: Readonly<Record<number, Json>> }): { readonly spectator: Json; readonly seats: Readonly<Record<number, Json>> };
  /** The move a bot makes for a seat, searched from the seat's view alone, so a player's browser can run it. */
  bot(request: BotRequest): BotAnswer;
  /** Start a world. */
  worldSetup(input: { readonly seed: string; readonly seats: number }): { readonly state: State<WireData> } & Told<Json>;
  /** What a seat is sent of a world beside its view: its moves and derived values, from the partitions it sees and the views the host built of them. */
  worldSeat(resident: Resident, request: { readonly seat: number; readonly view: Json; readonly spectator: Json }): WorldSeat;
  /** nextPick in a world. */
  worldNextPick(resident: Resident, partial: Omit<Submission, 'step'>): Picking | Refused | Missing;
  /**
   * Make a move at the time the host stamped on it. A run that ends the world sets `ended` in its state and leaves no wakes: the host drops
   * every wake it holds, and every later run is refused.
   */
  worldMove(resident: Resident, move: Submission & { readonly now: number }): WorldChange;
  /** Run a wake the host stored once it is due by `until`, the time the host runs the clock to: at its due time, or a repeating wake woken late once, at the last time it fell due, set again for its next. */
  worldWake(resident: Resident, run: WakeRun): WorldChange;
  /** Run the world's handler for a seat that arrives, departs or leaves, at the time the host stamped on it. */
  worldPresence(resident: Resident, run: PresenceRun): WorldChange;
  /** Run the world's onJoin once for a seat just given to a referred player, before its first view, with the inviter's seat from the platform's record. */
  worldJoin(resident: Resident, run: JoinRun): WorldChange;
  /** Run the world's onGrant for the inviter's seat with the platform's referral grant. A refusal is final, so the host stops delivering that grant. */
  worldGrant(resident: Resident, run: GrantRun): WorldChange;
}

function sentOf(moved: WorldMoved): WorldChange {
  if (!moved.ok) return moved;
  const { state: _, ...sent } = moved;
  return sent;
}

export function rulesWire<T, E>(rules: GameRules<T, Views, unknown, unknown, E>): RulesWire {
  const game = rules as unknown as GameRules<WireData, Views, unknown, unknown, Json>;
  const position = (state: TableState<WireData>, rows: readonly UndoRow[]): TablePosition => ({
    offers: choices(game, state),
    ...due(game, state),
    undoable: undoable(game, state, rows),
    ending: state.ending ?? null,
    carried: game.carry !== undefined && isEnded(state) ? carryOf(game, state) : null,
  });
  const played = (rows: readonly UndoRow[], done: Played<WireData, Json>): TableChange => {
    if (!done.ok) return done;
    const { state, undo: row, ...told } = done;
    const now = kept([...rows, row]);
    return { ...told, rows: now, ...position(state, now) };
  };
  return {
    about: { schema: schemaJson(rules.schema), founding: game.referral?.founding ?? null },
    setup: (input) => {
      const started = start(game, input);
      return { ...started, ...position(started.state, []) };
    },
    nextPick: (state, partial) => nextPick(game, state, partial),
    play: (state, rows, submission) => played(rows, play(game, state, submission)),
    undo: (state, rows, request) => {
      const undone = undo(game, state, rows, request);
      if (!undone.ok) return undone;
      const { state: now, ...rest } = undone;
      return { ...rest, events: [], log: [], ...position(now, undone.rows) };
    },
    expire: (state, rows, window) => {
      const expired = expireAll(game, state, window);
      if (!expired.ok) return expired;
      const { state: after, undo: made, ...rest } = expired;
      const now = kept([...rows, ...made]);
      return { ...rest, rows: now, ...position(after, now) };
    },
    advance: (request) => advance(game, request),
    finish: (state, rows, report) => played(rows, finish(game, state, report)),
    derived: ({ spectator, seats }) => ({
      spectator: derivedFor(game as GameRules<unknown>, spectator),
      seats: Object.fromEntries(Object.entries(seats).map(([seat, view]) => [seat, derivedFor(game as GameRules<unknown>, spectator, { view, seat: Number(seat) })])),
    }),
    bot: (request) => searchMove(game, request),
    worldSetup: (input) => start(game, input),
    worldSeat: (resident, { seat, view, spectator }) => ({ offers: worldChoices(game, resident, seat), derived: derivedFor(game as GameRules<unknown>, spectator, { view, seat }) }),
    worldNextPick: (resident, partial) => worldNextPick(game, resident, partial),
    worldMove: (resident, move) => sentOf(worldMove(game, resident, move)),
    worldWake: (resident, run) => sentOf(worldWake(game, resident, run)),
    worldPresence: (resident, run) => sentOf(worldPresence(game, resident, run)),
    worldJoin: (resident, run) => sentOf(worldJoin(game, resident, run)),
    worldGrant: (resident, run) => sentOf(worldGrant(game, resident, run)),
  };
}
