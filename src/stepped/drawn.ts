// What the rules tell the page to draw when a game has no board of its own. It goes with the derived values, which a host passes on unread, and is worked out from each audience's own view, so it can hold nothing that audience cannot see.
import type { GameRules } from './moves.js';
import { declarationOf, pieceIn, type Field, type FieldNode, type Schema } from './schema.js';
import type { Json } from './state.js';
import { labelOf, plainly } from './words.js';

/** A zone as one audience sees it. */
export interface DrawnZone {
  /** The top-level field it is, or is in. */
  readonly field: string;
  readonly label: string;
  /** The seat whose copy it is, or null for a zone everyone shares. */
  readonly seat: number | null;
  readonly kind: 'hand' | 'deck' | 'pile' | 'grid' | null;
  /** Its pieces, those this audience cannot see included. */
  readonly count: number;
  /** The name of each piece this audience sees, by id. */
  readonly names: Readonly<Record<string, string>>;
  /** The piece on top of a pile, by id. */
  readonly top?: string;
  readonly grid?: { readonly cols: number; readonly rows: number; readonly hex: boolean };
  /** The cell each piece of a grid is on, by id; a piece on no cell is left out. */
  readonly cells?: Readonly<Record<string, string>>;
  /** The seat each piece of a grid belongs to, by id, where the rules say. */
  readonly owners?: Readonly<Record<string, number>>;
}

/** Where in the view a value that is no zone sits. */
export interface DrawnFact {
  readonly label: string;
  readonly seat: number | null;
  readonly at: readonly string[];
  readonly score?: true;
}

export interface DrawnTable {
  /** The seat this is drawn for, or null for a spectator. */
  readonly seat: number | null;
  readonly zones: Readonly<Record<string, DrawnZone>>;
  readonly facts: Readonly<Record<string, DrawnFact>>;
  /** The zones each pick of pieces or cells is made in, by move and pick. */
  readonly picks: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
}

// No field of an author's derived values can be reached by this name in code that reads `derived.name`.
const DRAWN = '@table';

type Fields = Readonly<Record<string, Field<unknown>>>;
type Seen = Readonly<Record<string, unknown>>;
type ZoneNode = Extract<FieldNode, { kind: 'zone' }>;
type StagePicks = Readonly<Record<string, { readonly options: { readonly label: string }; readonly stages?: readonly { readonly name: string; readonly zone?: string | readonly string[] }[] }>>;

const isRecord = (value: unknown): value is Seen => typeof value === 'object' && value !== null && !Array.isArray(value);

const stagesIn = (moves: object) => Object.entries(moves as StagePicks).flatMap(([move, { options, stages = [] }]) => stages.flatMap(({ name, zone }) => (zone === undefined ? [] : [{ move, label: options.label, pick: name, zones: [zone].flat() }])));

// Every field below these, each kind of piece once, as a piece may hold its own kind.
function fieldsBelow(fields: Fields, met = new Set<Field<unknown>>()): FieldNode[] {
  const below = (field: Field<unknown>): FieldNode[] => {
    if (met.has(field)) return [];
    met.add(field);
    const declared = declarationOf(field);
    switch (declared.kind) {
      case 'value':
        return [declared];
      case 'zone':
        return [declared, ...below(pieceIn(declared))];
      case 'perSeat':
        return [declared, ...below(declared.of)];
      default:
        return [declared, ...fieldsBelow(declared.fields, met)];
    }
  };
  return Object.values(fields).flatMap(below);
}

const holdsZone = (field: Field<unknown>): boolean => fieldsBelow({ field }).some(({ kind }) => kind === 'zone');

// The zones each game's picks are made in, or null for a game that draws no table: read once, since every view of every move asks.
const pickZones = new WeakMap<GameRules<unknown>, DrawnTable['picks'] | null>();
function pickZonesOf(game: GameRules<unknown>): DrawnTable['picks'] | null {
  const known = pickZones.get(game);
  if (known !== undefined) return known;
  const stages = stagesIn(game.moves);
  const drawsTable = stages.length > 0 || fieldsBelow(game.schema.fields).some((declared) => (declared.kind === 'zone' && declared.drawn !== undefined) || (declared.kind === 'value' && declared.score === true));
  const picks: Record<string, Record<string, readonly string[]>> = {};
  for (const { move, pick, zones } of stages) (picks[move] ??= {})[pick] = zones;
  const found = drawsTable ? picks : null;
  pickZones.set(game, found);
  return found;
}

// The field that names each pile's top piece, by pile, for the piles among these fields, each seat's own included.
function topsIn(fields: Fields): (readonly [pile: string, top: string])[] {
  const topOf = (field: Field<unknown>): string | undefined => {
    const declared = declarationOf(field);
    if (declared.kind === 'perSeat') return topOf(declared.of);
    return declared.kind === 'zone' && declared.drawn?.kind === 'pile' ? declared.drawn.top : undefined;
  };
  return Object.entries(fields).flatMap(([pile, field]) => {
    const top = topOf(field);
    return top === undefined ? [] : [[pile, top] as const];
  });
}

function checkTops(name: string, fields: Fields): void {
  const stray = topsIn(fields).find(([, top]) => !Object.hasOwn(fields, top));
  if (stray !== undefined) throw new Error(`${name}’s pile ${stray[0]} is topped by ${stray[1]}, which is not a field beside it. Name the field that holds the top piece’s id.`);
}

/** Refuse, when the game is declared, a pick or a pile that names a field which cannot be what it says. */
export function checkDrawn(name: string, schema: Schema<unknown>, moves: object): void {
  const { fields } = schema;
  for (const { label, pick, zones } of stagesIn(moves)) {
    const stray = zones.find((zone) => !Object.hasOwn(fields, zone) || !holdsZone(fields[zone]!));
    if (stray === undefined) continue;
    const held = Object.keys(fields).filter((field) => holdsZone(fields[field]!));
    throw new Error(`${name}’s move "${label}" makes the pick ${pick} in ${stray}, which holds no zone. ${held.length === 0 ? 'Leave zone out: this schema has none.' : `Name one of ${held.join(', ')}.`}`);
  }
  checkTops(name, fields);
  for (const declared of fieldsBelow(fields)) if (declared.kind === 'piece') checkTops(name, declared.fields);
}

interface Place {
  readonly field: string;
  readonly key: string;
  readonly seat: number | null;
  readonly label: string;
  // Its path in the view.
  readonly at: readonly string[];
  // The view of the fields declared beside it.
  readonly beside: Seen;
}

// One seat's copy of a per-seat field in a view, whichever of its two shapes that has.
function copyFor(seen: unknown, place: Place, viewer: number | null): unknown {
  if (!isRecord(seen)) return seen;
  return place.seat === viewer && Object.hasOwn(seen, 'mine') ? seen['mine'] : seen[String(place.seat)];
}

function nameOf(kind: FieldNode, piece: unknown, zone: string): string {
  const name = kind.kind === 'piece' && kind.name !== undefined ? kind.name(piece as never) : plainly(piece);
  if (typeof name !== 'string' || name.trim() === '') throw new Error(`A piece in ${zone} was given the name ${JSON.stringify(name)}. Return the words a player reads from its piece's name.`);
  return name;
}

/** What the rules send one audience beside its derived values, from its view: nothing for a game that gives no zone a kind and no pick a zone. */
export function drawnFor(game: GameRules<unknown>, view: Json, viewer: number | null): { readonly [DRAWN]?: DrawnTable } {
  const picks = pickZonesOf(game);
  if (picks === null) return {};
  const zones: Record<string, DrawnZone> = {};
  const facts: Record<string, DrawnFact> = {};

  const addZone = (declared: ZoneNode, seen: unknown, place: Place): void => {
    const kind = pieceIn(declared);
    const visible: [id: string, piece: unknown, at: readonly string[]][] = Array.isArray(seen)
      ? seen.flatMap((one: { faceDown: boolean; id: string; piece: unknown }, index) => (one.faceDown ? [] : [[one.id, one.piece, [...place.at, String(index), 'piece']] as [string, unknown, string[]]]))
      : isRecord(seen) && seen['hidden'] !== true
        ? Object.entries(seen).map(([id, piece]) => [id, piece, [...place.at, id]])
        : [];
    const count = Array.isArray(seen) ? seen.length : isRecord(seen) && seen['hidden'] === true ? (seen['count'] as number) : visible.length;
    const names = Object.fromEntries(visible.map(([id, piece]) => [id, nameOf(declarationOf(kind), piece, place.field)]));
    const { drawn } = declared;
    zones[place.key] = { field: place.field, label: place.label, seat: place.seat, kind: drawn?.kind ?? null, count, names, ...layout(drawn, visible, names, place) };
    for (const [id, piece, at] of visible) addFields(kind.fields as Fields, piece as Seen, { ...place, key: `${place.key}/${id}`, at }, names[id]!);
  };

  const layout = (drawn: ZoneNode['drawn'], visible: readonly (readonly [string, unknown, ...unknown[]])[], names: Seen, place: Place): Pick<DrawnZone, 'top' | 'grid' | 'cells' | 'owners'> => {
    if (drawn?.kind === 'pile' && drawn.top !== undefined) {
      const held = place.beside[drawn.top];
      const top = typeof held === 'string' ? held : copyFor(held, place, viewer);
      return typeof top === 'string' && Object.hasOwn(names, top) ? { top } : {};
    }
    if (drawn?.kind !== 'grid') return {};
    const { board, at, owner } = drawn;
    const last = board.cell(board.cells.at(-1)!);
    const cells = visible.map(([id, piece]) => [id, at === undefined ? id : (piece as Seen)[at]] as const).filter((placed): placed is [string, string] => board.cells.includes(placed[1] as string));
    const owners = owner === undefined ? [] : visible.map(([id, piece]) => [id, (piece as Seen)[owner]]).filter(([, seat]) => typeof seat === 'number');
    return { grid: { cols: last.col + 1, rows: last.row + 1, hex: board.hex === true }, cells: Object.fromEntries(cells), ...(owners.length === 0 ? {} : { owners: Object.fromEntries(owners) }) };
  };

  // Inside a visible piece only its zones are drawn: its name says the rest.
  const add = (field: Field<unknown>, seen: unknown, place: Place, inPiece: boolean): void => {
    if (seen === undefined) return;
    const declared = declarationOf(field);
    switch (declared.kind) {
      case 'value':
        if (!inPiece) facts[place.key] = { label: place.label, seat: place.seat, at: place.at, ...(declared.score === true ? { score: true as const } : {}) };
        return;
      case 'zone':
        return addZone(declared, seen, place);
      case 'perSeat':
        for (const [seat, copy, at] of copies(declared.see, seen as Seen)) add(declared.of, copy, { ...place, seat, key: `${place.key}/${seat}`, at: [...place.at, ...at] }, inPiece);
        return;
      case 'piece':
      case 'schema':
        return addFields(declared.fields, seen as Seen, place);
    }
  };

  const copies = (see: 'everyone' | 'owner', seen: Seen): [number, unknown, string[]][] => {
    const all = (held: unknown, under: string[]) => Object.entries((held ?? {}) as Seen).map(([seat, copy]): [number, unknown, string[]] => [Number(seat), copy, [...under, seat]]);
    // Another seat's copy is masked whole, and so is a copy inside it, which then has the shape everyone's has.
    if (see === 'everyone' || !(Object.hasOwn(seen, 'mine') || Object.hasOwn(seen, 'others'))) return all(seen, []);
    return [...(viewer !== null && Object.hasOwn(seen, 'mine') ? [[viewer, seen['mine'], ['mine']] as [number, unknown, string[]]] : []), ...all(seen['others'], ['others'])];
  };

  const addFields = (fields: Fields, seen: Seen, place: Pick<Place, 'field' | 'key' | 'seat' | 'at'>, piece?: string): void => {
    const tops = new Set(topsIn(fields).map(([, top]) => top));
    for (const [name, field] of Object.entries(fields)) {
      if (tops.has(name)) continue;
      add(field, seen[name], { ...place, key: place.key === '' ? name : `${place.key}/${name}`, field: place.field || name, label: piece === undefined ? labelOf(name) : `${labelOf(name)}, ${piece}`, at: [...place.at, name], beside: seen }, piece !== undefined);
    }
  };

  addFields(game.schema.fields, view as Seen, { field: '', key: '', seat: null, at: [] });
  return { [DRAWN]: { seat: viewer, zones, facts, picks } };
}

/** What the rules tell the page to draw, from the derived values it was sent; undefined for a game that says nothing. */
export const drawnTable = (derived: unknown): DrawnTable | undefined => (isRecord(derived) ? (derived[DRAWN] as DrawnTable | undefined) : undefined);

/** A view with only the derived values the author declared. */
export function asDeclared<V extends { readonly derived: unknown }>(view: V): V {
  if (drawnTable(view.derived) === undefined) return view;
  const { [DRAWN]: _drawn, ...derived } = view.derived as Record<string, unknown>;
  return { ...view, derived };
}
