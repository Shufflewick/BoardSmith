import { nextPick, offers, optionalMoves, play, start, type Advanced, type GameRules, type PickOffer, type Played, type SeatOffers, type Submission, type UndoRow } from './moves.js';
import { searchMove, type BotAnswer, type BotRequest } from './bot.js';
import type { GameResult } from './ending.js';
import { advance, carryOf, due, endingOf, expire, finish, type Due } from './platform.js';
import type { Carried } from './carry.js';
import type { SeatPicks } from './options.js';
import { schemaJson, type SchemaJson, type Views } from './schema.js';
import type { Json, State } from './state.js';
import type { Told } from './events.js';
import { canUndo, undo, type Undone } from './undo.js';
import { derivedFor } from './views.js';
import { worldMove, worldNextPick, worldOffers, worldGrant, worldJoin, worldPlay, worldPresence, worldWake, type Missing, type Resident, type WorldMoved, type WorldPlayed } from './world.js';
import type { PresenceRun, SetWake, WakeRun } from './clock.js';
import type { GrantRun, JoinRun } from './referral.js';

/** A game's data as the wire carries it: a JSON object the host keeps and sends back without reading. */
export type WireData = Readonly<Record<string, unknown>>;

/** A game's first state, what its setup told the table, and every seat's moves. */
export type Started = { readonly state: State<WireData>; readonly offers: Readonly<Record<number, SeatOffers>> } & Told<Json>;

/** A change the host keeps, with every seat's moves after it. */
export type Listed<R> = R extends { readonly ok: true } ? R & { readonly offers: Readonly<Record<number, SeatOffers>> } : R;

/**
 * What a built rules bundle exports, for a host to call with the whole game state as JSON on each
 * call. It only ever gains members: a host built for an earlier version still finds every one it
 * calls. Recorded in src/contract/rules-wire.json.
 */
export interface RulesWire {
  /** Who sees each part of the state, so the host builds each seat's view without the game's code. */
  readonly schema: SchemaJson;
  setup(input: { readonly seed: string; readonly seats: number; readonly options: Readonly<Record<string, Json>> }): Started;
  offers(state: State<WireData>): Readonly<Record<number, SeatOffers>>;
  nextPick(state: State<WireData>, partial: Omit<Submission, 'step'>): Picking<OfferBefore14> | Refused;
  play(state: State<WireData>, submission: Submission): Listed<Played<WireData, Json>>;
  undo(state: State<WireData>, rows: readonly UndoRow[], request: { readonly seat: number; readonly step: number }): Listed<Undone<WireData>>;
  canUndo(state: State<WireData>, rows: readonly UndoRow[], seat: number): true | string;
  /** The derived values an audience is sent: from the spectator's view, and for a seat also from its own. */
  derived(spectator: Json, seat?: { readonly view: Json; readonly seat: number }): Json;
  /** The time limit the game is under and the work it waits on, for the host to run after each change. */
  due(state: State<WireData>): Due;
  /** One bounded unit of the named work: the host keeps the progress and calls again until it gets the result. */
  advance(request: { readonly work: string; readonly input: Json; readonly progress?: Json }): Advanced<Json, Json>;
  /** Apply the work's result as the platform's own move, which no seat can make. */
  finish(state: State<WireData>, report: { readonly work: string; readonly input: Json; readonly result: Json }): Listed<Played<WireData, Json>>;
  /** Make the idle move for a seat whose time ran out in the window named. */
  expire(state: State<WireData>, request: { readonly seat: number; readonly window: string | number }): Listed<Played<WireData, Json>>;
  /** The move a bot makes for a seat, searched from the seat's view alone, so a player's browser can run it. */
  bot(request: BotRequest): BotAnswer;
  /** Who won, read from the ending its rules gave, for the host to call once the game has ended. It leaves out the scores, which a host reads from the state's `ending`. */
  result(state: State<WireData>): GameResult;
  /** A seat's moves in a world, worked out from the partitions the seat sees: none once the world has ended. */
  worldOffers(resident: Resident<Before10>, seat: number): SeatOffers;
  /** The next pick of a move in a world, or the partitions to load before asking again. */
  worldNextPick(resident: Resident<Before10>, partial: Omit<Submission, 'step'>): Picking<OfferBefore14> | Refused | Missing;
  /** Make a move in a world, or name the partitions to load before running it again. Refused when it ends the world. */
  worldPlay(resident: Resident<Before10>, submission: Submission): WorldPlayed<Json, Before10>;
  /** Make a move in a world at the time the host stamped on it: worldPlay, plus the wakes it set and took back for the host to store. Refused when it sets a repeating wake or ends the world. */
  worldMove(resident: Resident<Before10>, move: Submission & { readonly now: number }): WorldMovedOnce;
  /** Run a wake the host stored once it falls due, with its due time as now, or name the partitions to load before running it again. Refused when it sets a repeating wake or ends the world. */
  worldWake(resident: Resident<Before10>, run: { readonly key: string; readonly move: string; readonly args: Json; readonly now: number }): WorldMovedOnce;
  /** Run the world's handler for a seat that arrives, departs or leaves, at the time the host stamped on it, or name the partitions to load before running it again. Refused when it sets a repeating wake or ends the world. */
  worldPresence(resident: Resident<Before10>, run: PresenceRun): WorldMovedOnce;
  /** worldMove, whose wakes may repeat: the host stores each one's `every`. Refused when it ends the world. */
  worldMoveRepeating(resident: Resident<Before10>, move: Submission & { readonly now: number }): WorldMoved<Json, Before10>;
  /** Run a wake the host stored once it is due by `until`, the time the host runs the clock to: at its due time, or a repeating wake woken late once, at the last time it fell due, set again for its next. Refused when it ends the world. */
  worldWakeRepeating(resident: Resident<Before10>, run: WakeRun): WorldMoved<Json, Before10>;
  /** worldPresence, whose wakes may repeat: the host stores each one's `every`. Refused when it ends the world. */
  worldPresenceRepeating(resident: Resident<Before10>, run: PresenceRun): WorldMoved<Json, Before10>;
  /** setup, for a sitting of a campaign: from what the last sitting carried, or null on its first. Throws the game's reason when a stored value does not fit. */
  setupCarried(input: { readonly seed: string; readonly seats: number; readonly options: Readonly<Record<string, Json>>; readonly carried: Carried | null }): Started;
  /** What a game that has ended leaves the next sitting, for the host to call once: each part JSON its parsers read back, within the cap, null where nothing is carried. Throws when a part does not fit. */
  carry(state: State<WireData>): Carried;
  /**
   * worldMoveRepeating, which may end the world: its state then has `ended`, and it sets no wake. The host stores `ended` with the engine's
   * other fields and hands it back on every world call, where no move, wake or presence handler runs and no seat is offered a move, and
   * drops every wake it holds.
   */
  worldMoveEnding(resident: Resident, move: Submission & { readonly now: number }): WorldMoved;
  /** worldWakeRepeating, which may end the world as worldMoveEnding does. */
  worldWakeEnding(resident: Resident, run: WakeRun): WorldMoved;
  /** worldPresenceRepeating, which may end the world as worldMoveEnding does. */
  worldPresenceEnding(resident: Resident, run: PresenceRun): WorldMoved;
  /** The move a referred seat founds with, or null for a world that takes no referrals: the first time a referred seat makes it, the host claims the referral for its inviter. */
  readonly founding: string | null;
  /** Run the world's onJoin once for a seat just given to a referred player, before its first view, with the inviter's seat from the platform's record, as worldPresenceEnding runs a handler. The rules keep no record of it, so a host runs it once per seat it gives. Refused in a world that takes no referrals. */
  worldJoin(resident: Resident, run: JoinRun): WorldMoved;
  /** Run the world's onGrant for the inviter's seat with the platform's referral grant, as worldPresenceEnding runs a handler. Only `missing` asks the host to run it again: a refusal, such as in a world that has ended or takes no referrals, is final, so the host stops delivering that grant. */
  worldGrant(resident: Resident, run: GrantRun): WorldMoved;
  /** The moves no seat is waited on for, by name: a host asks a bot to move only for a seat with an open move not named here. */
  readonly optional: readonly string[];
  /** setupCarried, with the seat options each seat picked, by seat from 1: each one left out plays at its default. Throws naming the seat and option when a pick does not fit. */
  setupSeated(input: { readonly seed: string; readonly seats: number; readonly options: Readonly<Record<string, Json>>; readonly seatOptions: SeatPicks; readonly carried: Carried | null }): Started;
  /** nextPick, whose number pick carries the `initial` value its field opens on when the rules give one. */
  nextPickInitial(state: State<WireData>, partial: Omit<Submission, 'step'>): Picking<OfferBefore15> | Refused;
  /** worldNextPick, whose number pick carries its `initial` value as nextPickInitial's does. */
  worldNextPickInitial(resident: Resident, partial: Omit<Submission, 'step'>): Picking<OfferBefore15> | Refused | Missing;
  /** nextPickInitial, whose choose pick also lists as `unavailable` the options the rules say may not be picked now, each with its reason and its place among the options. */
  nextPickReasons(state: State<WireData>, partial: Omit<Submission, 'step'>): Picking<PickOffer> | Refused;
  /** worldNextPickInitial, whose choose pick lists its unavailable options as nextPickReasons's does. */
  worldNextPickReasons(resident: Resident, partial: Omit<Submission, 'step'>): Picking<PickOffer> | Refused | Missing;
}

type Picking<O> = { readonly ok: true; readonly next: O | null };
type Refused = { readonly ok: false; readonly reason: string };

// What rules wire 14 offers: a choose pick without the unavailable options its hosts do not know, which they could not tell from the rest.
type OfferBefore15 = Exclude<PickOffer, { readonly kind: 'choose' }> | Omit<Extract<PickOffer, { readonly kind: 'choose' }>, 'unavailable'>;

// What rules wire 1 to 13 offer: a number pick without the starting value their hosts do not know.
type OfferBefore14 = Exclude<OfferBefore15, { readonly kind: 'number' }> | Omit<Extract<OfferBefore15, { readonly kind: 'number' }>, 'initial'>;

function before15<R extends { readonly ok: false }>(answer: Picking<PickOffer> | R): Picking<OfferBefore15> | R {
  if (!answer.ok || answer.next?.kind !== 'choose') return answer;
  const { unavailable: _, ...next } = answer.next;
  return { ok: true, next };
}

function before14<R extends { readonly ok: false }>(answer: Picking<OfferBefore15> | R): Picking<OfferBefore14> | R {
  if (!answer.ok || answer.next?.kind !== 'number') return answer;
  const { initial: _, ...next } = answer.next;
  return { ok: true, next };
}

// What rules wire 4 to 9 carry: a world's state from before a world could end, as their hosts store no `ended`.
type Before10 = State<WireData>;

// What rules wire 6 to 8 return: a host built for one stores no repeat, so a repeating wake is refused rather than run once.
type WorldMovedOnce = Exclude<WorldMoved<Json, Before10>, { readonly ok: true }> | (Omit<Extract<WorldMoved<Json, Before10>, { readonly ok: true }>, 'wakes'> & { readonly wakes: { readonly set: readonly Omit<SetWake, 'every'>[]; readonly unset: readonly string[] } });

// A host built for rules wire 9 or earlier would never learn the world ended, and would run it on.
function unended<R extends WorldPlayed>(played: R): R | { readonly ok: false; readonly reason: string } {
  if (!played.ok || played.state.ended !== true) return played;
  return { ok: false, reason: 'This ends the world, which this host cannot record: it was built for rules wire 9 or earlier. A host built for rules wire 10 calls worldMoveEnding, worldWakeEnding and worldPresenceEnding.' };
}

function once(moved: WorldMoved<Json, Before10>): WorldMovedOnce {
  const repeating = moved.ok ? moved.wakes.set.find((wake) => wake.every !== undefined) : undefined;
  if (repeating === undefined) return moved;
  return { ok: false, reason: `This sets the wake ${repeating.key} to repeat, which this host cannot run: it was built for rules wire 8 or earlier. A host built for rules wire 9 calls worldMoveRepeating, worldWakeRepeating and worldPresenceRepeating.` };
}

export function rulesWire<T, E>(rules: GameRules<T, Views, unknown, unknown, E>): RulesWire {
  const game = rules as unknown as GameRules<WireData, Views, unknown, unknown, Json>;
  const setupFrom = (input: Parameters<RulesWire['setupSeated']>[0] | Parameters<RulesWire['setupCarried']>[0]): Started => {
    const started = start(game, input);
    return { ...started, offers: offers(game, started.state) };
  };
  const listed = <R extends { readonly ok: true; readonly state: State<WireData> } | { readonly ok: false }>(changed: R): Listed<R> => (changed.ok ? { ...changed, offers: offers(game, changed.state) } : changed) as Listed<R>;
  return {
    schema: schemaJson(rules.schema),
    setup: ({ seed, seats, options }) => setupFrom({ seed, seats, options, carried: null }),
    setupCarried: (input) => setupFrom(input),
    offers: (state) => offers(game, state),
    nextPick: (state, partial) => before14(before15(nextPick(game, state, partial))),
    play: (state, submission) => listed(play(game, state, submission)),
    undo: (state, rows, request) => listed(undo(game, state, rows, request)),
    canUndo: (state, rows, seat) => canUndo(game, state, rows, seat),
    derived: (spectator, seat) => derivedFor(game as GameRules<unknown>, spectator, seat),
    due: (state) => due(game, state),
    advance: (request) => advance(game, request),
    finish: (state, report) => listed(finish(game, state, report)),
    expire: (state, request) => listed(expire(game, state, request)),
    bot: (request) => searchMove(game, request),
    result: (state) => {
      const { scores: _, ...result } = endingOf(game, state);
      return result;
    },
    worldOffers: (resident, seat) => worldOffers(game, resident, seat),
    worldNextPick: (resident, partial) => before14(before15(worldNextPick(game, resident, partial))),
    worldPlay: (resident, submission) => unended(worldPlay(game, resident, submission)),
    worldMove: (resident, move) => once(unended(worldMove(game, resident, move))),
    worldWake: (resident, { now, ...row }) => once(unended(worldWake(game, resident, { ...row, at: now, until: now }))),
    worldPresence: (resident, run) => once(unended(worldPresence(game, resident, run))),
    worldMoveRepeating: (resident, move) => unended(worldMove(game, resident, move)),
    worldWakeRepeating: (resident, run) => unended(worldWake(game, resident, run)),
    worldPresenceRepeating: (resident, run) => unended(worldPresence(game, resident, run)),
    carry: (state) => carryOf(game, state),
    worldMoveEnding: (resident, move) => worldMove(game, resident, move),
    worldWakeEnding: (resident, run) => worldWake(game, resident, run),
    worldPresenceEnding: (resident, run) => worldPresence(game, resident, run),
    founding: game.referral?.founding ?? null,
    worldJoin: (resident, run) => worldJoin(game, resident, run),
    worldGrant: (resident, run) => worldGrant(game, resident, run),
    optional: optionalMoves(game),
    setupSeated: (input) => setupFrom(input),
    nextPickInitial: (state, partial) => before15(nextPick(game, state, partial)),
    worldNextPickInitial: (resident, partial) => before15(worldNextPick(game, resident, partial)),
    nextPickReasons: (state, partial) => nextPick(game, state, partial),
    worldNextPickReasons: (resident, partial) => worldNextPick(game, resident, partial),
  };
}
