declare const STATE: unique symbol;

/** One part of a game's schema. `T` is the plain data it describes. */
export interface Field<T> {
  readonly kind: 'value' | 'piece' | 'zone' | 'perSeat' | 'schema';
  readonly [STATE]?: T;
}

/** A kind of piece: an object whose fields are values, zones of other pieces, or per-seat copies. */
export interface PieceKind<T> extends Field<T> {
  readonly kind: 'piece';
  readonly fields: Readonly<Record<string, Field<unknown>>>;
}

/** A game's whole schema, from `defineSchema`. */
export interface Schema<T> extends Field<T> {
  readonly kind: 'schema';
  readonly fields: Readonly<Record<string, Field<unknown>>>;
}

/** The plain data a schema, piece or field describes. */
export type StateOf<F> = F extends Field<infer T> ? T : never;

type JsonPrimitive = string | number | boolean | null;

type JsonSafe<T> = T extends JsonPrimitive
  ? T
  : T extends readonly (infer U)[]
    ? readonly JsonSafe<U>[]
    : T extends (...args: never[]) => unknown
      ? never
      : T extends object
        ? { [K in keyof T]-?: JsonSafe<T[K]> }
        : never;

type IsAny<T> = 0 extends 1 & T ? true : false;

type FieldsState<F> = { [K in keyof F]: StateOf<F[K]> };


// The messages are literal object types, not interfaces, so the compiler prints them rather than a name.
type ValueField<T> = [T] extends [JsonSafe<T>] ? Field<T> : { 'This type cannot be stored in game state: use strings, finite numbers, booleans, null, arrays and plain objects, with no optional fields (write `| null` instead)': true };

type ZoneField<P> = IsAny<P> extends true ? { 'Cannot infer the type of a piece that holds its own kind: write its interface and annotate the piece, as in `const crate: PieceKind<Crate> = piece({ ... })`': true } : Field<Record<string, StateOf<P>>>;

/** A plain value: anything that survives a JSON round trip unchanged. */
export function value<T>(): ValueField<T> {
  return { kind: 'value' } as Field<T> as ValueField<T>;
}

/** A kind of piece. Annotate it as `PieceKind<YourInterface>` when it holds pieces of its own kind. */
export function piece<F extends Record<string, Field<unknown>>>(fields: F): PieceKind<FieldsState<F>> {
  return { kind: 'piece', fields };
}

/**
 * Pieces of one kind, keyed by id. Pass the piece as `() => crate` when it is
 * declared after this zone or is the piece holding this zone.
 */
export function zone<P extends PieceKind<unknown>>(of: P | (() => P)): ZoneField<P> {
  return { kind: 'zone', of } as Field<unknown> as ZoneField<P>;
}

/** One copy of a field for each seat, keyed by seat number from 1. */
export function perSeat<F extends Field<unknown>>(of: F): Field<Record<number, StateOf<F>>> {
  return { kind: 'perSeat', of } as Field<unknown> as Field<Record<number, StateOf<F>>>;
}

/** Declare a game's state once. Every field persists; nothing else is registered. */
export function defineSchema<F extends Record<string, Field<unknown>>>(fields: F): Schema<FieldsState<F>> {
  return { kind: 'schema', fields };
}
