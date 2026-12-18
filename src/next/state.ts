import { SeededRandom, type RandomState } from '../utils/random.js';
import type { Schema } from './schema.js';

type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };

type DeepReadonly<T> = T extends readonly (infer U)[]
  ? readonly DeepReadonly<U>[]
  : T extends object
    ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
    : T;

/** What rules edit: objects are written in place, arrays are values to replace whole. */
export type Draft<T> = T extends readonly (infer U)[]
  ? readonly DeepReadonly<U>[]
  : T extends object
    ? { -readonly [K in keyof T]: Draft<T[K]> }
    : T;

/** A game's whole state: the author's data, plus the ids and random draws the engine issues. Plain JSON, frozen. */
export interface State<T> {
  readonly data: DeepReadonly<T>;
  readonly random: RandomState;
  readonly nextId: number;
}

/** One recorded change: a value set at a path, or the key at a path deleted. */
export type Change =
  | { readonly op: 'set'; readonly path: readonly string[]; readonly value: Json }
  | { readonly op: 'delete'; readonly path: readonly string[] };

/** The draws rules may make. Each draw advances the random state stored in the game state. */
export interface Random {
  next(): number;
  nextInt(max: number): number;
  pick<T>(items: readonly T[]): T;
  shuffle<T>(items: readonly T[]): T[];
}

/** What the engine lends setup and rules: ids and random draws, both kept in the state. */
export interface Tools {
  readonly random: Random;
  /** A new id, unique in this game; the same seed issues the same ids. */
  newId(): string;
}

export interface SetupTools extends Tools {
  readonly seats: number;
  /** A record with one entry per seat, keyed by seat number from 1. */
  perSeat<V>(make: (seat: number) => V): Record<number, V>;
}

/** The result of one edit: the new state, its changes, and the inverses that undo them. */
export interface Edit<T> {
  readonly state: State<T>;
  readonly changes: readonly Change[];
  readonly inverses: readonly Change[];
}

export function createState<T>(options: {
  schema: Schema<T>;
  seed: string;
  seats: number;
  setup: (tools: SetupTools) => T;
}): State<T> {
  const { seed, seats, setup } = options;
  if (!Number.isInteger(seats) || seats < 1) {
    throw new Error(`A game needs a whole number of seats of at least 1, got ${seats}.`);
  }
  const engine = new SeededRandom(seed);
  let nextId = 1;
  const data = setup({
    random: randomTools(engine),
    newId: () => String(nextId++),
    seats,
    perSeat: (make) => Object.fromEntries(Array.from({ length: seats }, (_, i) => [i + 1, make(i + 1)])),
  });
  return freezeJson({ data, random: engine.getState(), nextId }, 'state') as unknown as State<T>;
}

export function edit<T>(state: State<T>, rules: (draft: Draft<T>, tools: Tools) => void): Edit<T> {
  const scope: Scope = { open: true };
  const root = draftNode(state, null, '', scope);
  let engine: SeededRandom | undefined;
  const random = (): SeededRandom => {
    if (!engine) {
      engine = new SeededRandom('');
      engine.setState(state.random);
    }
    return engine;
  };
  let nextId = state.nextId;
  try {
    rules(root.proxy.data as Draft<T>, {
      random: randomTools(random),
      newId: () => String(nextId++),
    });
    if (nextId !== state.nextId) root.proxy.nextId = nextId;
    if (engine) root.proxy.random = engine.getState();
    const next = finalize(root, 'state', new Set()) as State<T>;
    const changes: Change[] = [];
    const inverses: Change[] = [];
    recordChanges(root, [], changes, inverses);
    return { state: next, changes, inverses: inverses.reverse() };
  } finally {
    scope.open = false;
  }
}

export function applyChanges<T>(state: State<T>, changes: readonly Change[]): State<T> {
  const copied = new Set<object>();
  const writable = (node: Record<string, unknown>): Record<string, unknown> => {
    if (copied.has(node)) return node;
    const copy = { ...node };
    copied.add(copy);
    return copy;
  };
  const root = writable(state as unknown as Record<string, unknown>);
  for (const change of changes) {
    let node = root;
    change.path.forEach((key, i) => {
      if (i === change.path.length - 1) return;
      const child = node[key];
      if (!isPlainObject(child)) {
        throw new Error(`Cannot apply a change at ${change.path.join('.')}: ${change.path.slice(0, i + 1).join('.')} is not an object in this state. Apply changes only to the state they were recorded from.`);
      }
      node = node[key] = writable(child);
    });
    const key = change.path[change.path.length - 1]!;
    if (change.op === 'set') node[key] = freezeJson(change.value, change.path.join('.'));
    else delete node[key];
  }
  copied.forEach((node) => Object.freeze(node));
  return root as unknown as State<T>;
}

function randomTools(source: SeededRandom | (() => SeededRandom)): Random {
  const engine = typeof source === 'function' ? source : () => source;
  return {
    next: () => engine().next(),
    nextInt: (max) => engine().nextInt(max),
    pick: (items) => engine().pick(items),
    shuffle: (items) => engine().shuffle(items),
  };
}

const NODE = Symbol('draft node');
const ABSENT = Symbol('absent');

interface Scope {
  open: boolean;
}

interface Node {
  readonly base: Readonly<Record<string, unknown>>;
  readonly parent: Node | null;
  readonly key: string;
  readonly scope: Scope;
  readonly proxy: Record<string, unknown>;
  copy: Record<string, unknown> | null;
  /** Keys written through this node: true when set, false when deleted. */
  readonly assigned: Map<string, boolean>;
  /** Drafts handed out for keys this node has not written. */
  readonly children: Map<string, Node>;
  final?: object;
  finalizing?: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function nodeOf(value: unknown): Node | undefined {
  return typeof value === 'object' && value !== null ? (value as { [NODE]?: Node })[NODE] : undefined;
}

function current(node: Node): Readonly<Record<string, unknown>> {
  return node.copy ?? node.base;
}

function pathOf(node: Node, key: string): string {
  return node.parent ? pathOf(node.parent, node.key) + '.' + key : `state.${key}`;
}

function ensureOpen(node: Node): void {
  if (!node.scope.open) {
    throw new Error('This draft belongs to an edit that has finished. Read the state the edit returned instead of keeping a draft.');
  }
}

function markModified(node: Node): void {
  if (node.copy) return;
  node.copy = { ...node.base };
  if (node.parent) markModified(node.parent);
}

function draftNode(base: object, parent: Node | null, key: string, scope: Scope): Node {
  const node = { base, parent, key, scope, copy: null, assigned: new Map(), children: new Map() } as unknown as Node;
  (node as { proxy: object }).proxy = new Proxy(Object.create(null) as object, {
    get(_target, prop) {
      if (prop === NODE) return node;
      ensureOpen(node);
      const value = (current(node) as Record<PropertyKey, unknown>)[prop];
      if (typeof prop === 'symbol' || !isPlainObject(value) || !Object.isFrozen(value)) return value;
      const known = node.children.get(prop);
      if (known && known.base === value) return known.proxy;
      const child = draftNode(value, node, prop, scope);
      node.children.set(prop, child);
      return child.proxy;
    },
    set(_target, prop, value) {
      ensureOpen(node);
      if (typeof prop === 'symbol') throw new Error('Game state is plain JSON data, so a draft cannot hold a symbol key.');
      if (value === undefined) {
        throw new Error(`Cannot store undefined at ${pathOf(node, prop)}: JSON drops it. Delete the key, or store null.`);
      }
      markModified(node);
      node.copy![prop] = value;
      node.assigned.set(prop, true);
      node.children.delete(prop);
      return true;
    },
    deleteProperty(_target, prop) {
      ensureOpen(node);
      if (typeof prop === 'symbol' || !Object.hasOwn(current(node), prop)) return true;
      markModified(node);
      delete node.copy![prop];
      node.assigned.set(prop, false);
      node.children.delete(prop);
      return true;
    },
    has(_target, prop) {
      ensureOpen(node);
      return prop in current(node);
    },
    ownKeys() {
      ensureOpen(node);
      return Reflect.ownKeys(current(node));
    },
    getOwnPropertyDescriptor(_target, prop) {
      ensureOpen(node);
      if (!Object.hasOwn(current(node), prop)) return undefined;
      return { value: (node.proxy as Record<PropertyKey, unknown>)[prop], writable: true, enumerable: true, configurable: true };
    },
    defineProperty() {
      throw new Error('Game state is plain JSON data: assign fields with =, not Object.defineProperty.');
    },
    setPrototypeOf() {
      throw new Error('Game state is plain JSON data, so a draft cannot change its prototype.');
    },
  });
  return node;
}

function finalize(node: Node, where: string, walking: Set<object>): object {
  if (node.final) return node.final;
  if (!node.copy) return (node.final = node.base);
  if (node.finalizing) throw new Error(`Cannot store ${where} inside itself: game state is plain JSON data, which has no cycles.`);
  node.finalizing = true;
  const copy = node.copy;
  for (const [key, child] of node.children) copy[key] = finalize(child, `${where}.${key}`, walking);
  for (const [key, set] of node.assigned) if (set) copy[key] = finalizeValue(copy[key], `${where}.${key}`, walking);
  node.final = Object.freeze(copy);
  return node.final;
}

function describe(value: unknown): string {
  if (typeof value === 'number') return String(value);
  if (typeof value !== 'object' || value === null) return `a ${typeof value}`;
  return `a ${(Object.getPrototypeOf(value) as { constructor?: { name?: string } } | null)?.constructor?.name ?? 'non-plain'} object`;
}

function isJsonPrimitive(value: unknown): boolean {
  return typeof value === 'string' || typeof value === 'boolean' || value === null || (typeof value === 'number' && Number.isFinite(value));
}

function finalizeValue(value: unknown, where: string, walking: Set<object>): unknown {
  const node = nodeOf(value);
  if (node) {
    ensureOpen(node);
    return finalize(node, where, walking);
  }
  if (isJsonPrimitive(value)) return value;
  if (!Array.isArray(value) && !isPlainObject(value)) {
    throw new Error(`Cannot store ${describe(value)} at ${where}: game state is plain JSON data (strings, finite numbers, booleans, null, arrays and plain objects), and this would not survive a JSON round trip.`);
  }
  // Frozen data came out of a state, where it was checked when it was stored.
  if (Object.isFrozen(value)) return value;
  return freezeNew(value as Record<string, unknown>, where, walking);
}

function freezeNew(record: Record<string, unknown>, where: string, walking: Set<object>): object {
  if (walking.has(record)) throw new Error(`Cannot store ${where} inside itself: game state is plain JSON data, which has no cycles.`);
  walking.add(record);
  for (const key of Object.keys(record)) {
    if (record[key] === undefined) throw new Error(`Cannot store undefined at ${where}.${key}: JSON drops it. Leave the key out, or store null.`);
    record[key] = finalizeValue(record[key], `${where}.${key}`, walking);
  }
  walking.delete(record);
  return Object.freeze(record);
}

function freezeJson(value: unknown, where: string): Json {
  return finalizeValue(value, where, new Set()) as Json;
}

function recordChanges(node: Node, path: string[], changes: Change[], inverses: Change[]): void {
  if (node.final === node.base) return;
  for (const [key, child] of node.children) if (!node.assigned.has(key)) recordChanges(child, [...path, key], changes, inverses);
  const final = node.final as Record<string, unknown>;
  for (const key of node.assigned.keys()) {
    const before = valueAt(node.base, key);
    const after = valueAt(final, key);
    if (before === after) continue;
    changes.push(changeTo([...path, key], after));
    inverses.push(changeTo([...path, key], before));
  }
}

function valueAt(record: Readonly<Record<string, unknown>>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : ABSENT;
}

function changeTo(path: string[], value: unknown): Change {
  return value === ABSENT ? { op: 'delete', path } : { op: 'set', path, value: value as Json };
}
