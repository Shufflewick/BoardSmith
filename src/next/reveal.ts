import { declarationOf, pieceIn, type Field, type Schema } from './schema.js';
import type { Change, State } from './state.js';

type Sightings = Map<string, ReadonlySet<number>>;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Each piece the path passes through in this state, by id, with the seats that see its contents there.
function sightAlong(schema: Schema<unknown>, data: unknown, path: readonly string[], seats: readonly number[], found: Sightings): void {
  let field: Field<unknown> | undefined = schema;
  let node = data;
  let seeing: ReadonlySet<number> = new Set(seats);
  for (const key of path) {
    if (field === undefined || !isRecord(node) || !Object.hasOwn(node, key)) return;
    const declared = declarationOf(field);
    const inner = node[key];
    switch (declared.kind) {
      case 'value':
        return;
      case 'schema':
      case 'piece':
        field = declared.fields[key];
        break;
      case 'perSeat':
        if (declared.see === 'owner') seeing = new Set([...seeing].filter((seat) => String(seat) === key));
        field = declared.of;
        break;
      case 'zone': {
        const seenBy = declared.see === 'each' ? ((inner as { seenBy: readonly number[] }).seenBy ?? []) : [];
        if (declared.see !== 'everyone') seeing = new Set([...seeing].filter((seat) => seenBy.includes(seat)));
        found.set(key, seeing);
        field = pieceIn(declared);
      }
    }
    node = inner;
  }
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
