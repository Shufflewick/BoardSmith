import rulesWireRecord from '../contract/rules-wire.json' with { type: 'json' };
import { freezeJson, type DeepReadonly, type Json } from './state.js';

/** The most bytes, as JSON, each part of a carried value may hold: the shared value, and each seat's. Recorded in src/contract/rules-wire.json, so host and engine read one number. */
export const CARRY_MAX_PART_BYTES: number = rulesWireRecord.carryMaxPartBytes;

/** What one sitting of a campaign left the next: the shared value and each seat's, keyed by seat number from 1, null where nothing is stored. */
export interface Carried<S = Json, P = Json> {
  readonly shared: S | null;
  readonly seats: Readonly<Record<number, P | null>>;
}

/** What `of` returns at a game's end: a value for each part the game carries, and for every seat when it carries one per seat. */
export type CarryOut<S, P> = ([S] extends [never] ? { readonly shared?: never } : { readonly shared: S }) & ([P] extends [never] ? { readonly seats?: never } : { readonly seats: Readonly<Record<number, P>> });

/**
 * What a table game carries from one sitting of a campaign to the next. `shared` and `perSeat` read a
 * stored value back: they return it typed, and throw a readable error when the JSON does not fit.
 */
export interface Carry<T, S = never, P = never> {
  /** Reads back the value every seat shares, such as the caravan's supplies. */
  readonly shared?: (stored: Json) => S;
  /** Reads back one seat's value, which only that seat's account ever sees. */
  readonly perSeat?: (stored: Json) => P;
  /** What the game leaves the next sitting, from the state it ended in. */
  readonly of: (state: DeepReadonly<T>) => NoInfer<CarryOut<S, P>>;
}

/** What setup is lent when the game carries something: null on a campaign's first sitting, when nothing is stored yet. */
export type CarriedTools<S, P> = [S | P] extends [never] ? {} : { readonly carried: Carried<S, P> | null };

type AnyCarry = Carry<unknown, unknown, unknown>;

// What a move would leave the next sitting does not fit: the move is refused with its message.
export class CarryRefused extends Error {}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export function checkCarry(name: string, carry: AnyCarry | undefined): void {
  if (carry === undefined) return;
  if (typeof carry.of !== 'function') throw new Error(`${name}'s carry has no of(state). Give it the function that says what one sitting leaves the next.`);
  if (carry.shared === undefined && carry.perSeat === undefined) throw new Error(`${name}'s carry reads back neither a shared value nor one per seat. Give it shared, perSeat or both.`);
}

function parsed<V>(name: string, where: string, parse: (stored: Json) => V, stored: Json): V {
  try {
    return parse(stored);
  } catch (error) {
    throw new Error(`${name}'s ${where} does not fit its carry: ${(error as Error).message}`);
  }
}

// A part the game does not carry is null on both sides, so a value for it is a mistake, not something to drop.
function part<V>(name: string, where: string, parse: ((stored: Json) => V) | undefined, stored: Json | null | undefined): V | null {
  if (stored === null || stored === undefined) return null;
  if (parse === undefined) throw new Error(`${name} carries no ${where}, but one was given. Give null for it.`);
  return parsed(name, where, parse, stored);
}

function seatKeys(name: string, what: string, seats: unknown, count: number): Record<string, unknown> {
  const expected = Array.from({ length: count }, (_, i) => String(i + 1));
  const given = isObject(seats) ? Object.keys(seats).sort((a, b) => Number(a) - Number(b)) : null;
  if (given === null || given.join() !== expected.join()) {
    throw new Error(`${name}'s ${what} must hold one entry for each seat, ${expected.join(', ')}, got ${given === null ? JSON.stringify(seats) : given.join(', ') || 'none'}.`);
  }
  return seats as Record<string, unknown>;
}

export function carriedIn(name: string, carry: AnyCarry | undefined, stored: Carried | null | undefined, seats: number): Carried<unknown, unknown> | null {
  if (stored === null || stored === undefined) return null;
  if (carry === undefined) throw new Error(`${name} carries nothing from one sitting to the next, so it cannot start from a carried value.`);
  if (!isObject(stored)) throw new Error(`What ${name}'s last sitting carried must be an object holding shared and seats, got ${JSON.stringify(stored)}.`);
  const given = seatKeys(name, 'carried seats', stored.seats, seats);
  return {
    shared: part(name, 'carried shared value', carry.shared, stored.shared),
    seats: Object.fromEntries(Object.entries(given).map(([seat, value]) => [seat, part(name, `carried value for seat ${seat}`, carry.perSeat, value as Json | null)])),
  };
}

function outPart(name: string, where: string, parse: (stored: Json) => unknown, value: unknown): Json {
  if (value === undefined) throw new Error(`${name}'s carry.of gave no ${where}. Return one for each part the game carries.`);
  const json = freezeJson(value, `the ${where}`);
  parsed(name, where, parse, json);
  const bytes = new TextEncoder().encode(JSON.stringify(json)).length;
  if (bytes > CARRY_MAX_PART_BYTES) throw new Error(`${name}'s ${where} is ${bytes} bytes as JSON, over the ${CARRY_MAX_PART_BYTES} a host stores for each part. Carry less.`);
  return json;
}

// What `of` returned, as the host will store it: JSON its own parsers read back, each part within the cap.
export function carriedOut(name: string, carry: AnyCarry, out: unknown, seats: number): Carried {
  const { shared, perSeat } = carry;
  const given: { shared?: unknown; seats?: unknown } = isObject(out) ? out : {};
  const stray = shared === undefined && given.shared !== undefined ? 'carried shared value' : perSeat === undefined && given.seats !== undefined ? 'carried seats' : null;
  if (stray !== null) throw new Error(`${name} carries no ${stray}, but its carry.of gave one. Leave it out.`);
  const values = perSeat === undefined ? null : seatKeys(name, 'carried seats', given.seats, seats);
  return {
    shared: shared === undefined ? null : outPart(name, 'carried shared value', shared, given.shared),
    seats: Object.fromEntries(Array.from({ length: seats }, (_, i) => [i + 1, values === null ? null : outPart(name, `carried value for seat ${i + 1}`, perSeat!, values[i + 1])])),
  };
}
