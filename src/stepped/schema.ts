import type { Board } from './grids.js';
import type { DeepReadonly } from './state.js';

declare const STATE: unique symbol;
declare const VIEWS: unique symbol;
declare const ABSENT: unique symbol;

/** In a view type: the field is left out of that view. */
type Absent = typeof ABSENT;

/** What a field looks like to a seat, to a spectator, and to a seat whose copy of a per-seat field it is not. */
export interface Views {
  readonly seat: unknown;
  readonly spectator: unknown;
  readonly masked: unknown;
}

/** A zone nobody may look into: only its count shows. */
export interface Hidden {
  readonly hidden: true;
  readonly count: number;
}

/** A piece in a zone seen piece by piece, shown to a seat that has not seen it. */
export interface FaceDown {
  readonly faceDown: true;
}

/** A piece in a zone seen piece by piece, shown to a seat that has seen it. */
export interface FaceUp<P> {
  readonly faceDown: false;
  readonly id: string;
  readonly piece: P;
}

/** Who sees a zone's pieces: everyone, nobody (only the count shows), nobody and not even the count, or each piece's `seenBy` seats. */
type ZoneSee = 'everyone' | 'nobody' | 'secret' | 'each';

/** Who sees a per-seat field: everyone, or each seat only its own copy. */
type SeatSee = 'everyone' | 'owner';

type DrawnAs =
  | { readonly kind: 'hand' | 'deck' }
  | {
      readonly kind: 'pile';
      /** The field beside this zone that holds the id of the piece on top. */
      readonly top?: string;
    }
  | {
      readonly kind: 'grid';
      /** The board its pieces stand on, from `squareGrid` or `hexGrid`. */
      readonly board: Board;
      /** The piece's field that holds the name of its cell. Left out, a piece's id is its cell. */
      readonly at?: string;
      /** The piece's field that holds the seat it belongs to, so it is drawn in that seat's colour. */
      readonly owner?: string;
    };

type NumberFields<P> = { [K in keyof P]: P[K] extends number | null ? K : never }[keyof P] & string;
type TextFields<P> = { [K in keyof P]: P[K] extends string | null ? K : never }[keyof P] & string;

/** What a zone is, for the table BoardSmith draws while the game has no board of its own. */
type ZoneKind<P> = { readonly kind?: undefined } | Exclude<DrawnAs, { kind: 'grid' }> | (Extract<DrawnAs, { kind: 'grid' }> & { readonly at?: TextFields<ViewIn<P, 'seat'>>; readonly owner?: NumberFields<ViewIn<P, 'seat'>> });

/** How the engine walks a schema to build views; authors declare fields with the functions below. */
export type FieldNode =
  | { readonly kind: 'value'; readonly see: 'everyone' | 'nobody'; readonly score?: true }
  | { readonly kind: 'zone'; readonly see: ZoneSee; readonly of: PieceKind<unknown> | (() => PieceKind<unknown>); readonly drawn?: DrawnAs }
  | { readonly kind: 'perSeat'; readonly see: SeatSee; readonly of: Field<unknown> }
  | { readonly kind: 'piece'; readonly fields: Readonly<Record<string, Field<unknown>>>; readonly name?: (piece: never) => string }
  | { readonly kind: 'schema'; readonly fields: Readonly<Record<string, Field<unknown>>> };

export function declarationOf(field: Field<unknown>): FieldNode {
  return field as FieldNode;
}

export function pieceIn(declared: Extract<FieldNode, { kind: 'zone' }>): PieceKind<unknown> {
  return typeof declared.of === 'function' ? declared.of() : declared.of;
}

/** One part of a game's schema. `T` is the plain data it describes, `W` what each audience sees of it. */
export interface Field<T, W extends Views = Views> {
  readonly kind: FieldNode['kind'];
  readonly [STATE]?: T;
  readonly [VIEWS]?: W;
}

/** A kind of piece: an object whose fields are values, zones of other pieces, or per-seat copies. */
export interface PieceKind<T, W extends Views = Views> extends Field<T, W> {
  readonly kind: 'piece';
  readonly fields: Readonly<Record<string, Field<unknown>>>;
}

/** A game's whole schema, from `defineSchema`. */
export interface Schema<T, W extends Views = Views> extends Field<T, W> {
  readonly kind: 'schema';
  readonly fields: Readonly<Record<string, Field<unknown>>>;
}

/** The plain data a schema, piece or field describes. */
export type StateOf<F> = F extends Field<infer T> ? T : never;

type ViewIn<F, A extends keyof Views> = F extends Field<unknown, infer W> ? W[A] : never;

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

type FieldsView<F, A extends keyof Views> = { readonly [K in keyof F as [ViewIn<F[K], A>] extends [Absent] ? never : K]: ViewIn<F[K], A> };

type FieldsViews<F> = { seat: FieldsView<F, 'seat'>; spectator: FieldsView<F, 'spectator'>; masked: FieldsView<F, 'masked'> };

/** Per-seat data in a view, keyed by seat number. Its entries walk with `Object.entries`, each typed as what this audience sees. */
export type SeatRecord<X> = { readonly [seat: string]: X };

type Seats<X> = [X] extends [Absent] ? Absent : SeatRecord<X>;

type ZoneViews<W extends Views, V extends ZoneSee> = V extends 'secret'
  ? { seat: Absent; spectator: Absent; masked: Absent }
  : V extends 'nobody'
    ? { seat: Hidden; spectator: Hidden; masked: Hidden }
    : V extends 'each'
      ? { seat: readonly (FaceUp<W['seat']> | FaceDown)[]; spectator: readonly (FaceUp<W['spectator']> | FaceDown)[]; masked: Hidden }
      : { seat: { readonly [id: string]: W['seat'] }; spectator: { readonly [id: string]: W['spectator'] }; masked: Hidden };

type Flat<X> = { [K in keyof X]: X[K] };

type Owned<W extends Views> = Flat<([W['seat']] extends [Absent] ? {} : { readonly mine: W['seat'] }) & ([W['masked']] extends [Absent] ? {} : { readonly others: SeatRecord<W['masked']> })>;

type SeatViews<W extends Views, V extends SeatSee> = V extends 'owner'
  ? { seat: Owned<W>; spectator: [W['masked']] extends [Absent] ? Absent : { readonly others: SeatRecord<W['masked']> }; masked: Seats<W['masked']> }
  : { seat: Seats<W['seat']>; spectator: Seats<W['spectator']>; masked: Seats<W['masked']> };

/** What each audience sees of a world: as of a game, except that a seat may have no copy of a per-seat field yet, as that copy is a partition a move creates. */
export type WorldViewsOf<W extends Views> = {
  seat: { readonly [K in keyof W['seat']]: W['seat'][K] extends { readonly mine: infer M } ? Flat<Omit<W['seat'][K], 'mine'> & { readonly mine?: M }> : W['seat'][K] };
  spectator: W['spectator'];
  masked: W['masked'];
};

/** What each audience sees of a field. */
export type ViewsOf<F> = F extends Field<unknown, infer W> ? W : never;

// The messages are literal object types, not interfaces, so the compiler prints them rather than a name.
type ValueField<T, W extends Views> = [T] extends [JsonSafe<T>] ? Field<T, W> : { 'This type cannot be stored in game state: use strings, finite numbers, booleans, null, arrays and plain objects, with no optional fields (write `| null` instead)': true };

type ZoneField<P, V extends ZoneSee> =
  IsAny<P> extends true
    ? { 'Cannot infer the type of a piece that holds its own kind: write its interface and annotate the piece, as in `const crate: PieceKind<Crate> = piece({ ... })`': true }
    : V extends 'each'
      ? StateOf<P> extends { readonly seenBy: readonly number[] }
        ? Field<Record<string, StateOf<P>>, ZoneViews<ViewsOf<P>, V>>
        : { 'A zone seen piece by piece needs pieces with a `seenBy: value<number[]>()` field: the seats that have seen each piece': true }
      : Field<Record<string, StateOf<P>>, ZoneViews<ViewsOf<P>, V>>;

/** A plain value: anything that survives a JSON round trip unchanged. Pass `{ see: 'nobody' }` to keep it out of every view, or `{ kind: 'score' }` for a number the table draws as a score. */
export function value<T>(): ValueField<T, { seat: DeepReadonly<T>; spectator: DeepReadonly<T>; masked: Absent }>;
export function value<T>(options: { see: 'nobody' }): ValueField<T, { seat: Absent; spectator: Absent; masked: Absent }>;
export function value<T extends number>(options: { kind: 'score' }): ValueField<T, { seat: DeepReadonly<T>; spectator: DeepReadonly<T>; masked: Absent }>;
export function value(options?: { see?: 'nobody'; kind?: 'score' }): Field<unknown> {
  return { kind: 'value', see: options?.see ?? 'everyone', ...(options?.kind === 'score' ? { score: true } : {}) } as FieldNode as Field<unknown>;
}

/**
 * A kind of piece. Annotate it as `PieceKind<YourInterface>` when it holds pieces of its own kind. `name` says what
 * players call one, in the Action Panel, on the table and to a screen reader, from the fields a seat, or a spectator, sees of it.
 */
export function piece<F extends Record<string, Field<unknown>>>(fields: F, options?: { readonly name: (piece: FieldsView<F, 'seat'> | FieldsView<F, 'spectator'>) => string }): PieceKind<FieldsState<F>, FieldsViews<F>> {
  return { kind: 'piece', fields, ...options } as PieceKind<FieldsState<F>, FieldsViews<F>>;
}

/**
 * Pieces of one kind, keyed by id, seen by everyone unless `see` says otherwise. Pass the piece
 * as `() => crate` when it is declared after this zone or is the piece holding this zone. A `kind` says what
 * the zone is, so a game with no board of its own is drawn as a table.
 */
export function zone<P extends PieceKind<unknown>, const V extends ZoneSee = 'everyone'>(of: P | (() => P), options?: { readonly see?: V } & ZoneKind<P>): ZoneField<P, V> {
  const { see = 'everyone', ...drawn } = options ?? {};
  return { kind: 'zone', of, see, ...(drawn.kind === undefined ? {} : { drawn }) } as FieldNode as Field<unknown> as ZoneField<P, V>;
}

/** One copy of a field for each seat, keyed by seat number from 1. With `see: 'owner'` each seat sees only its own copy. */
export function perSeat<F extends Field<unknown>, const V extends SeatSee = 'everyone'>(of: F, options?: { see: V }): Field<Record<number, StateOf<F>>, SeatViews<ViewsOf<F>, V>> {
  return { kind: 'perSeat', of, see: options?.see ?? 'everyone' } as FieldNode as Field<unknown> as Field<Record<number, StateOf<F>>, SeatViews<ViewsOf<F>, V>>;
}

/** Declare a game's state once. Every field persists; nothing else is registered. */
export function defineSchema<F extends Record<string, Field<unknown>>>(fields: F): Schema<FieldsState<F>, FieldsViews<F>> {
  return { kind: 'schema', fields };
}

/** One field of a schema as plain data: a piece is named by its place in the schema's list of pieces, so a piece may hold its own kind. */
export type FieldJson =
  | { readonly kind: 'value'; readonly see: 'everyone' | 'nobody' }
  | { readonly kind: 'zone'; readonly see: ZoneSee; readonly of: number }
  | { readonly kind: 'perSeat'; readonly see: SeatSee; readonly of: FieldJson }
  | { readonly kind: 'piece'; readonly piece: number };

/** A schema's fields and who sees each, as plain data a host can build views from without the game's code. */
export interface SchemaJson {
  readonly fields: Readonly<Record<string, FieldJson>>;
  readonly pieces: readonly Readonly<Record<string, FieldJson>>[];
}

export function schemaJson(schema: Schema<unknown>): SchemaJson {
  const indexes = new Map<PieceKind<unknown>, number>();
  const pieces: Record<string, FieldJson>[] = [];
  const pieceRef = (kind: PieceKind<unknown>): number => {
    const known = indexes.get(kind);
    if (known !== undefined) return known;
    const fields: Record<string, FieldJson> = {};
    indexes.set(kind, pieces.push(fields) - 1);
    Object.assign(fields, fieldsJson(kind.fields));
    return indexes.get(kind)!;
  };
  const fieldJson = (field: Field<unknown>): FieldJson => {
    const declared = declarationOf(field);
    switch (declared.kind) {
      case 'value':
        return { kind: 'value', see: declared.see };
      case 'zone':
        return { kind: 'zone', see: declared.see, of: pieceRef(pieceIn(declared)) };
      case 'perSeat':
        return { kind: 'perSeat', see: declared.see, of: fieldJson(declared.of) };
      case 'piece':
        return { kind: 'piece', piece: pieceRef(field as PieceKind<unknown>) };
      case 'schema':
        throw new Error('A schema cannot hold another schema: declare its fields as a piece.');
    }
  };
  const fieldsJson = (fields: Readonly<Record<string, Field<unknown>>>): Record<string, FieldJson> =>
    Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, fieldJson(field)]));
  return { fields: fieldsJson(schema.fields), pieces };
}

/** The schema a host builds views from, read back from the plain data a bundle ships. */
export function schemaFromJson(json: SchemaJson): Schema<unknown> {
  const pieces = json.pieces.map(() => ({ kind: 'piece', fields: {} }) as { kind: 'piece'; fields: Record<string, Field<unknown>> });
  const pieceAt = (index: number): PieceKind<unknown> => {
    const found = pieces[index];
    if (found === undefined) throw new Error(`This schema names piece ${index}, but it lists ${pieces.length} pieces. Ship the schema the build wrote.`);
    return found;
  };
  const field = (declared: FieldJson): Field<unknown> => {
    switch (declared.kind) {
      case 'value':
        return { kind: 'value', see: declared.see } as FieldNode as Field<unknown>;
      case 'zone':
        return { kind: 'zone', see: declared.see, of: pieceAt(declared.of) } as FieldNode as Field<unknown>;
      case 'perSeat':
        return { kind: 'perSeat', see: declared.see, of: field(declared.of) } as FieldNode as Field<unknown>;
      case 'piece':
        return pieceAt(declared.piece);
    }
  };
  const fields = (declared: Readonly<Record<string, FieldJson>>) => Object.fromEntries(Object.entries(declared).map(([name, one]) => [name, field(one)]));
  json.pieces.forEach((declared, index) => Object.assign(pieces[index]!.fields, fields(declared)));
  return { kind: 'schema', fields: fields(json.fields) };
}
