import { declarationOf, pieceIn, type Field, type FieldNode, type Schema } from './schema.js';
import type { Change, State } from './state.js';

type Sightings = Map<string, ReadonlySet<number>>;

interface Step {
  readonly field: Field<unknown> | undefined;
  readonly seeing: ReadonlySet<number>;
  readonly piece: boolean;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const only = (seeing: ReadonlySet<number>, keep: (seat: number) => boolean): ReadonlySet<number> => new Set([...seeing].filter(keep));

// Where one key leads from a field: the field it holds, the seats that see inside it, and whether it is a piece; null inside a plain value.
function into(field: Field<unknown>, key: string, inner: unknown, seeing: ReadonlySet<number>): Step | null {
  const declared = declarationOf(field);
  switch (declared.kind) {
    case 'value':
      return null;
    case 'schema':
    case 'piece':
      return { field: declared.fields[key], seeing, piece: false };
    case 'perSeat':
      return { field: declared.of, seeing: declared.see === 'owner' ? only(seeing, (seat) => String(seat) === key) : seeing, piece: false };
    case 'zone':
      return { field: pieceIn(declared), seeing: pieceSeenBy(declared.see, inner, seeing), piece: true };
  }
}

function pieceSeenBy(see: Extract<FieldNode, { kind: 'zone' }>['see'], piece: unknown, seeing: ReadonlySet<number>): ReadonlySet<number> {
  if (see === 'everyone') return seeing;
  const seenBy = see === 'each' && isRecord(piece) ? (piece['seenBy'] as readonly number[]) : [];
  return only(seeing, (seat) => seenBy.includes(seat));
}

// Every piece inside a changed field, for a change that set a whole zone or more at once.
function sightWithin(field: Field<unknown>, node: unknown, seeing: ReadonlySet<number>, found: Sightings): void {
  if (!isRecord(node) || declarationOf(field).kind === 'value') return;
  for (const [key, inner] of Object.entries(node)) {
    const next = into(field, key, inner, seeing);
    if (!next?.field) continue;
    if (next.piece) found.set(key, next.seeing);
    sightWithin(next.field, inner, next.seeing, found);
  }
}

// Each piece the path passes through or holds in this state, by id, with the seats that see its contents there.
function sightAlong(schema: Schema<unknown>, data: unknown, path: readonly string[], seats: readonly number[], found: Sightings): void {
  let field: Field<unknown> = schema;
  let node = data;
  let seeing: ReadonlySet<number> = new Set(seats);
  for (const key of path) {
    if (!isRecord(node) || !Object.hasOwn(node, key)) return;
    const next = into(field, key, node[key], seeing);
    if (!next?.field) return;
    if (next.piece) found.set(key, next.seeing);
    ({ field, seeing } = next);
    node = node[key];
  }
  sightWithin(field, node, seeing, found);
}

function sightings(schema: Schema<unknown>, state: State<unknown>, changes: readonly Change[], seats: readonly number[]): Sightings {
  const found: Sightings = new Map();
  for (const change of changes) if (change.path[0] === 'data') sightAlong(schema, state.data, change.path.slice(1), seats, found);
  return found;
}

/** Whether a move showed some seat a piece it could not see before: one moved into view, or turned face up for it. */
export function revealed(schema: Schema<unknown>, before: State<unknown>, after: State<unknown>, changes: readonly Change[]): boolean {
  const seats = Object.keys(before.steps).map(Number);
  const was = sightings(schema, before, changes, seats);
  // A piece the move made has no earlier sight to compare with: nothing hidden was in it.
  return [...sightings(schema, after, changes, seats)].some(([id, now]) => {
    const then = was.get(id);
    return then !== undefined && [...now].some((seat) => !then.has(seat));
  });
}
