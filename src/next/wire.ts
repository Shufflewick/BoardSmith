import { nextPick, offers, play, start, type GameRules, type PickOffer, type Played, type SeatOffers, type Submission, type UndoRow } from './moves.js';
import { schemaJson, type SchemaJson } from './schema.js';
import type { Json, State } from './state.js';
import type { Told } from './events.js';
import { canUndo, undo, type Undone } from './undo.js';
import { derivedFor } from './views.js';

/** A game's first state, what its setup told the table, and every seat's moves. */
export type Started = { readonly state: State<Json>; readonly offers: Readonly<Record<number, SeatOffers>> } & Told<Json>;

/**
 * What a built rules bundle exports, for a host to call with the whole game state as JSON on each
 * call. It only ever gains members: a host built for an earlier version still finds every one it
 * calls. Recorded in src/contract/rules-wire.json.
 */
export interface RulesWire {
  /** Who sees each part of the state, so the host builds each seat's view without the game's code. */
  readonly schema: SchemaJson;
  setup(input: { readonly seed: string; readonly seats: number; readonly options: Readonly<Record<string, Json>> }): Started;
  offers(state: State<Json>): Readonly<Record<number, SeatOffers>>;
  nextPick(state: State<Json>, partial: Omit<Submission, 'step'>): { readonly ok: true; readonly next: PickOffer | null } | { readonly ok: false; readonly reason: string };
  play(state: State<Json>, submission: Submission): Played<Json, Json>;
  undo(state: State<Json>, rows: readonly UndoRow[], request: { readonly seat: number; readonly step: number }): Undone<Json>;
  canUndo(state: State<Json>, rows: readonly UndoRow[], seat: number): true | string;
  /** The derived values an audience is sent: from the spectator's view, and for a seat also from its own. */
  derived(spectator: Json, seat?: { readonly view: Json; readonly seat: number }): Json;
}

export function rulesWire(rules: GameRules<unknown>): RulesWire {
  const game = rules as GameRules<Json, never, unknown, unknown, Json>;
  return {
    schema: schemaJson(rules.schema),
    setup: ({ seed, seats, options }) => {
      const started = start(game, { seed, seats, options });
      return { ...started, offers: offers(game, started.state) };
    },
    offers: (state) => offers(game, state),
    nextPick: (state, partial) => nextPick(game, state, partial),
    play: (state, submission) => play(game, state, submission),
    undo: (state, rows, request) => undo(game, state, rows, request),
    canUndo: (state, rows, seat) => canUndo(game, state, rows, seat),
    derived: (spectator, seat) => derivedFor(rules, spectator, seat),
  };
}
