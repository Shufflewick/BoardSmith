import { declarationOf, type Schema } from './schema.js';
import type { Change, Json, State } from './state.js';

/** How a world keeps one top-level field: as one partition, one per key, or one per seat, and who sees each. */
export type Part =
  | { readonly kind: 'single'; readonly seen: boolean }
  | { readonly kind: 'keyed'; readonly seen: boolean }
  | { readonly kind: 'perSeat'; readonly owner: boolean };

const layouts = new WeakMap<Schema<unknown>, Readonly<Record<string, Part>>>();

function partOf(name: string, field: Schema<unknown>['fields'][string]): Part {
  if (name.includes('/')) throw new Error(`A world's field "${name}" has a / in its name, which a partition's name keeps for the key after the field. Rename the field.`);
  const declared = declarationOf(field);
  switch (declared.kind) {
    case 'zone':
      if (declared.see === 'everyone') throw new Error(`A world keeps each piece of ${name} as its own partition, and a zone seen by everyone would put every one of them in every seat's view. Declare it { see: 'each' } and list the seats that see each piece in its seenBy.`);
      if (declared.see === 'nobody') throw new Error(`A world cannot show how many pieces ${name} holds without loading every one. Declare it { see: 'secret' }, or { see: 'each' } with the seats that see each piece in its seenBy.`);
      return { kind: 'keyed', seen: declared.see === 'each' };
    case 'perSeat':
      return { kind: 'perSeat', owner: declared.see === 'owner' };
    case 'value':
      return { kind: 'single', seen: declared.see === 'everyone' };
    default:
      return { kind: 'single', seen: true };
  }
}

/** How a world keeps each top-level field of its schema; throws naming a field a world cannot keep. */
export function layoutOf(schema: Schema<unknown>): Readonly<Record<string, Part>> {
  const known = layouts.get(schema);
  if (known !== undefined) return known;
  const layout = Object.fromEntries(Object.entries(schema.fields).map(([name, field]) => [name, partOf(name, field)]));
  layouts.set(schema, layout);
  return layout;
}

export function checkWorld(schema: Schema<unknown>): void {
  layoutOf(schema);
}

/** A partition's field, and its key when the field is kept one partition per key or per seat. */
export function parsePartition(layout: Readonly<Record<string, Part>>, name: string): { readonly field: string; readonly key?: string } {
  const cut = name.indexOf('/');
  const field = cut === -1 ? name : name.slice(0, cut);
  const part = Object.hasOwn(layout, field) ? layout[field] : undefined;
  if (part === undefined || (part.kind === 'single') !== (cut === -1)) throw new Error(`${name} is not a partition of this world. A partition is a field kept whole, or a field and a key, as in rooms/hall.`);
  return cut === -1 ? { field } : { field, key: name.slice(cut + 1) };
}

/** A world's state as its partitions by name, as a host stores the state setup makes. */
export function partitionsOf(schema: Schema<unknown>, data: Readonly<Record<string, Json>>): Record<string, Json> {
  return Object.fromEntries(
    Object.entries(layoutOf(schema)).flatMap(([field, part]) =>
      part.kind === 'single' ? [[field, data[field]!]] : Object.entries(data[field] as Readonly<Record<string, Json>>).map(([key, value]) => [`${field}/${key}`, value]),
    ),
  );
}

/** Who sees a partition: everyone, or the seats listed. A host keeps this beside the partition to know which to load for a seat's view. */
export function audienceOf(schema: Schema<unknown>, name: string, value: Json): 'everyone' | readonly number[] {
  const layout = layoutOf(schema);
  const { field, key } = parsePartition(layout, name);
  const part = layout[field]!;
  switch (part.kind) {
    case 'single':
      return part.seen ? 'everyone' : [];
    case 'keyed':
      return part.seen ? ((value as { readonly seenBy: readonly number[] }).seenBy) : [];
    case 'perSeat':
      return part.owner ? [Number(key)] : 'everyone';
  }
}

/** The state rules run on in a world: the engine's own fields, and the partitions loaded. */
export function residentState(schema: Schema<unknown>, engine: Omit<State<unknown>, 'data'>, partitions: Readonly<Record<string, Json>>): State<Readonly<Record<string, unknown>>> {
  const layout = layoutOf(schema);
  const data: Record<string, unknown> = {};
  for (const [field, part] of Object.entries(layout)) if (part.kind !== 'single') data[field] = {};
  for (const [name, value] of Object.entries(partitions)) {
    const { field, key } = parsePartition(layout, name);
    if (key === undefined) data[field] = value;
    else (data[field] as Record<string, Json>)[key] = value;
  }
  return { ...engine, data } as State<Readonly<Record<string, unknown>>>;
}

/** The partitions a move's changes wrote, with their values now, and those it deleted: what a host stores after the move. */
export function changedPartitions(schema: Schema<unknown>, state: State<unknown>, changes: readonly Change[]): { readonly written: Record<string, Json>; readonly deleted: string[] } {
  const layout = layoutOf(schema);
  const data = state.data as Readonly<Record<string, Readonly<Record<string, Json>>>>;
  const written: Record<string, Json> = {};
  const deleted: string[] = [];
  const names = new Set(changes.filter(({ path }) => path[0] === 'data').map(({ path }) => (layout[path[1]!]!.kind === 'single' ? path[1]! : `${path[1]}/${path[2]}`)));
  for (const name of names) {
    const { field, key } = parsePartition(layout, name);
    if (key === undefined) written[name] = data[field] as Json;
    else if (Object.hasOwn(data[field]!, key)) written[name] = data[field]![key]!;
    else deleted.push(name);
  }
  return { written, deleted };
}
