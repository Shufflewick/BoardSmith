import { drawnFor } from './drawn.js';
import type { GameRules } from './moves.js';
import { declarationOf, pieceIn, type Field, type FieldNode, type Hidden, type Schema, type Views } from './schema.js';
import { freezeJson, isSeat, type Change, type Json, type State } from './state.js';

/** What one seat is sent: its view of the state, and the derived values for it. */
export type SeatView<G> = G extends GameRules<infer _T, infer W, infer Shared, infer Mine> ? { readonly data: W['seat']; readonly derived: Shared & Mine } : never;

/** What a spectator is sent: its view of the state, and the derived values everyone gets. */
export type SpectatorView<G> = G extends GameRules<infer _T, infer W, infer Shared, infer _Mine> ? { readonly data: W['spectator']; readonly derived: Shared } : never;

const GONE = Symbol('left out of this view');

interface Audience {
  // null for a spectator
  readonly seat: number | null;
  readonly seats: readonly number[];
}

function sees(audience: Audience, seenBy: readonly number[]): boolean {
  return audience.seat === null ? audience.seats.every((seat) => seenBy.includes(seat)) : seenBy.includes(audience.seat);
}

function fieldsView(fields: Readonly<Record<string, Field<unknown>>>, data: Record<string, unknown>, audience: Audience, masked: boolean): Record<string, unknown> {
  const shown: Record<string, unknown> = {};
  for (const [name, field] of Object.entries(fields)) {
    const seen = fieldView(field, data[name], audience, masked);
    if (seen !== GONE) shown[name] = seen;
  }
  return shown;
}

// Whether masking leaves nothing of a field, from its declaration alone, so it holds where there are no copies to look at.
function maskedAway(field: Field<unknown>): boolean {
  const declared = declarationOf(field);
  return declared.kind === 'value' || (declared.kind === 'zone' && declared.see === 'secret') || (declared.kind === 'perSeat' && maskedAway(declared.of));
}

function seatsView(of: Field<unknown>, data: Record<string, unknown>, seats: readonly string[], audience: Audience, masked: boolean): Record<string, unknown> | typeof GONE {
  if (masked && maskedAway(of)) return GONE;
  const shown: Record<string, unknown> = {};
  for (const seat of seats) {
    const seen = fieldView(of, data[seat], audience, masked);
    if (seen === GONE) return GONE;
    shown[seat] = seen;
  }
  return shown;
}

// One object for every face-down piece, already frozen, so a view of a large hidden zone is not copied piece by piece.
const FACE_DOWN = freezeJson({ faceDown: true }, 'view');

type Declared<K extends FieldNode['kind']> = Extract<FieldNode, { kind: K }>;

function zoneView(declared: Declared<'zone'>, pieces: Record<string, Record<string, unknown>>, audience: Audience, masked: boolean): unknown {
  if (declared.see === 'secret') return GONE;
  if (masked || declared.see === 'nobody') return { hidden: true, count: Object.keys(pieces).length } satisfies Hidden;
  const kind = pieceIn(declared);
  if (declared.see === 'everyone') return Object.fromEntries(Object.entries(pieces).map(([id, piece]) => [id, fieldView(kind, piece, audience, false)]));
  // Face-down pieces carry no id and come last, so neither their identity nor their place shows.
  const up = Object.entries(pieces).filter(([, piece]) => sees(audience, piece['seenBy'] as number[]));
  const down = Object.keys(pieces).length - up.length;
  return [...up.map(([id, piece]) => ({ faceDown: false, id, piece: fieldView(kind, piece, audience, false) })), ...Array.from({ length: down }, () => FACE_DOWN)];
}

function perSeatView(declared: Declared<'perSeat'>, copies: Record<string, unknown>, audience: Audience, masked: boolean): unknown {
  const seats = Object.keys(copies);
  if (declared.see === 'everyone' || masked) return seatsView(declared.of, copies, seats, audience, masked);
  const others = seatsView(declared.of, copies, seats.filter((seat) => seat !== String(audience.seat)), audience, true);
  if (audience.seat === null) return others === GONE ? GONE : { others };
  // In a world a seat's copy may not exist yet, and a seat with no copy has nothing of its own to see.
  const mine = Object.hasOwn(copies, audience.seat) ? fieldView(declared.of, copies[audience.seat], audience, false) : GONE;
  return { ...(mine === GONE ? {} : { mine }), ...(others === GONE ? {} : { others }) };
}

function fieldView(field: Field<unknown>, data: unknown, audience: Audience, masked: boolean): unknown {
  const declared = declarationOf(field);
  switch (declared.kind) {
    case 'value':
      return masked || declared.see === 'nobody' ? GONE : data;
    case 'piece':
    case 'schema':
      return fieldsView(declared.fields, data as Record<string, unknown>, audience, masked);
    case 'zone':
      return zoneView(declared, data as Record<string, Record<string, unknown>>, audience, masked);
    case 'perSeat':
      return perSeatView(declared, data as Record<string, unknown>, audience, masked);
  }
}

/** What one seat, or a spectator, sees of this state: built from the state and the declared visibility alone, so a host needs no game code. */
export function viewOf(schema: Schema<unknown>, state: State<unknown>, audience: number | 'spectator'): Json {
  const seats = Object.keys(state.steps).map(Number);
  if (audience !== 'spectator' && !isSeat(state, audience)) throw new Error(`There is no seat ${JSON.stringify(audience)} in this game, so it has no view. Its seats are ${seats.join(', ')}.`);
  // Frozen before any derived value reads it, so deriving cannot change what is sent.
  return freezeJson(fieldView(schema, state.data, { seat: audience === 'spectator' ? null : audience, seats }, false), 'view');
}

/** What one seat, or a spectator, is sent of this state: its view, and the derived values for it. */
export function view<T, W extends Views, Shared, Mine>(game: GameRules<T, W, Shared, Mine>, state: State<T>, seat: number): SeatView<GameRules<T, W, Shared, Mine>>;
export function view<T, W extends Views, Shared, Mine>(game: GameRules<T, W, Shared, Mine>, state: State<T>, seat: 'spectator'): SpectatorView<GameRules<T, W, Shared, Mine>>;
export function view(game: GameRules<unknown>, state: State<unknown>, seat: number | 'spectator'): unknown {
  const seen = viewOf(game.schema, state, seat);
  const spectator = seat === 'spectator' ? seen : viewOf(game.schema, state, 'spectator');
  return freezeJson({ data: seen, derived: derivedFor(game, spectator, seat === 'spectator' ? undefined : { view: seen, seat }) }, 'view');
}

export function derivedFor(game: GameRules<unknown>, spectator: Json, seat?: { readonly view: Json; readonly seat: number }): Json {
  const shared = (game.derived?.shared?.(spectator) ?? {}) as Record<string, Json>;
  if (seat === undefined) return { ...shared, ...drawnFor(game, spectator, null) } as unknown as Json;
  // No state comes with it, so only the seat's form can be checked.
  if (!Number.isSafeInteger(seat.seat) || seat.seat < 1) throw new Error(`There is no seat ${JSON.stringify(seat.seat)} in this game.`);
  const mine = (game.derived?.mine?.(seat.view, seat.seat) ?? {}) as Record<string, Json>;
  const twice = Object.keys(mine).find((name) => Object.hasOwn(shared, name));
  if (twice !== undefined) throw new Error(`The derived value ${twice} is in both shared and mine. Give each derived value its own name.`);
  return { ...shared, ...mine, ...drawnFor(game, seat.view, seat.seat) } as unknown as Json;
}

const isRecord = (value: unknown): value is Readonly<Record<string, Json>> => typeof value === 'object' && value !== null && !Array.isArray(value);

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

function diffInto(before: Readonly<Record<string, Json>>, after: Readonly<Record<string, Json>>, path: readonly string[], changes: Change[]): void {
  for (const key of Object.keys(before)) if (!Object.hasOwn(after, key)) changes.push({ op: 'delete', path: [...path, key] });
  for (const [key, next] of Object.entries(after)) {
    const old = Object.hasOwn(before, key) ? before[key] : undefined;
    if (isRecord(old) && isRecord(next)) diffInto(old, next, [...path, key], changes);
    else if (old === undefined || !same(old, next)) changes.push({ op: 'set', path: [...path, key], value: next });
  }
}

/** The changes that turn one view into the next: what a client is sent, never the recorded changes to the state. */
export function viewChanges(before: object, after: object): Change[] {
  const changes: Change[] = [];
  diffInto(before as Readonly<Record<string, Json>>, after as Readonly<Record<string, Json>>, [], changes);
  return changes;
}
