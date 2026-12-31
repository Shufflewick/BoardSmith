import { SeededRandom, type RandomState } from '../utils/random.js';
import type { GameEnding } from './ending.js';
import type { Schema, StateOf } from './schema.js';

export type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };

export type DeepReadonly<T> = T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> } : T;

/** What rules edit: objects are written in place, arrays are values to replace whole. */
export type Draft<T> = T extends readonly unknown[]
  ? DeepReadonly<T>
  : T extends object
    ? { -readonly [K in keyof T]: Draft<T[K]> }
    : T;

/** A game's whole state: the author's data, plus the ids and random draws the engine issues. Plain JSON, frozen. */
export interface State<T> {
  readonly data: DeepReadonly<T>;
  readonly random: RandomState;
  readonly nextId: number;
  /** Each seat's step, keyed by seat number from 1: a move submitted against an earlier step is refused. */
  readonly steps: Readonly<Record<number, number>>;
}

/** A world's state, which gains `ended` once its rules end it. The rules wire's State predates it, so it is a type of its own. */
export type WorldState<T> = State<T> & { readonly ended?: true };

/** A table game's state, which gains `ending` once its rules end it. A host keeps it with the engine's other fields. */
export type TableState<T> = State<T> & { readonly ending?: GameEnding };

export function isEnded(state: WorldState<unknown> | TableState<unknown>): boolean {
  return ('ended' in state && state.ended === true) || ('ending' in state && state.ending !== undefined);
}

// Object.hasOwn alone would take a seat sent as text, such as "1".
export function isSeat(state: Pick<State<unknown>, 'steps'>, seat: unknown): seat is number {
  return Number.isSafeInteger(seat) && Object.hasOwn(state.steps, seat as number);
}

export function seatRefusal(state: Pick<State<unknown>, 'steps'>, seat: unknown, place: 'game' | 'world'): string | undefined {
  return isSeat(state, seat) ? undefined : `There is no seat ${JSON.stringify(seat)} in this ${place}.`;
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
  /** How many seats the game has, numbered from 1. */
  readonly seats: number;
  readonly random: Random;
  /** A new id, unique in this game; the same seed issues the same ids. */
  newId(): string;
}

export interface SetupTools extends Tools {
  /** A record with one entry per seat, keyed by seat number from 1. */
  perSeat<V>(make: (seat: number) => V): Record<number, V>;
}

/** The result of one edit: the new state, its changes, and the inverses that undo them. */
export interface Edit<T> {
  readonly state: State<T>;
  readonly changes: readonly Change[];
  readonly inverses: readonly Change[];
}

/** Build a game's first state. Its type comes from the schema alone, so setup cannot widen it. */
// `const R` keeps a literal the setup returns (`phase: 'play'`) as written; without it the literal widens to string.
export function createState<S extends Schema<unknown>, const R extends DeepReadonly<StateOf<S>>>(options: {
  schema: S;
  seed: string;
  seats: number;
  setup: (tools: SetupTools) => R;
}): State<StateOf<S>> {
  const { seed, seats, setup } = options;
  if (!Number.isInteger(seats) || seats < 1) {
    throw new Error(`A game needs a whole number of seats of at least 1, got ${seats}.`);
  }
  const engine = new SeededRandom(seed);
  let nextId = 1;
  const eachSeat = <V>(make: (seat: number) => V): Record<number, V> => Object.fromEntries(Array.from({ length: seats }, (_, i) => [i + 1, make(i + 1)]));
  const data = setup({
    random: randomTools(engine),
    newId: () => String(nextId++),
    seats,
    perSeat: eachSeat,
  });
  return freezeJson({ data, random: engine.getState(), nextId, steps: eachSeat(() => 0) }, 'state') as unknown as State<StateOf<S>>;
}

function checked<S extends object>(state: S): S {
  return Checked.has(state) ? state : (freezeJson(state, 'state') as unknown as S);
}

/** What a draft does with a part of the state it does not hold: a world's state holds only the partitions loaded. */
export interface Unloaded {
  /** Called when rules reach a key `record` does not hold. */
  reach(record: object, key: string): void;
  /** Called when rules list the keys of `record`. */
  list(record: object): void;
}

export function edit<T>(state: State<T>, rules: (draft: Draft<T>, tools: Tools) => void, unloaded?: Unloaded): Edit<T> {
  const scope: Scope = { open: true, ...(unloaded === undefined ? {} : { unloaded }) };
  const base = checked(state);
  const root = draftNode(base, null, '', scope);
  let engine: SeededRandom | undefined;
  const random = (): SeededRandom => {
    if (!engine) {
      engine = new SeededRandom('');
      engine.setState(base.random);
    }
    return engine;
  };
  let nextId = base.nextId;
  try {
    rules(root.proxy.data as Draft<T>, {
      seats: Object.keys(base.steps).length,
      random: randomTools(random),
      newId: () => String(nextId++),
    });
    if (nextId !== base.nextId) root.proxy.nextId = nextId;
    if (engine) root.proxy.random = engine.getState();
    const next = finalize(root, 'state', { scope, walking: new Set() }) as State<T>;
    const changes: Change[] = [];
    const inverses: Change[] = [];
    recordChanges(root, [], changes, inverses);
    return { state: next, changes, inverses: inverses.reverse() };
  } finally {
    scope.open = false;
  }
}

/** Apply recorded changes, or a view's changes, to the plain data they were recorded from. */
export function applyChanges<S extends object>(state: S, changes: readonly Change[]): S {
  const copied = new Set<object>();
  const writable = (node: Record<string, unknown>): Record<string, unknown> => {
    if (copied.has(node)) return node;
    const copy = { ...node };
    copied.add(copy);
    return copy;
  };
  const root = writable(checked(state) as unknown as Record<string, unknown>);
  for (const change of changes) {
    const where = change.path.join('.');
    if (change.path.length === 0) throw new Error('Cannot apply a change with an empty path: a change names the field it sets or deletes.');
    change.path.forEach((key) => checkKey(key, where));
    let node = root;
    for (const [i, key] of change.path.slice(0, -1).entries()) {
      const child = Object.hasOwn(node, key) ? node[key] : undefined;
      if (!isPlainObject(child)) {
        throw new Error(`Cannot apply a change at ${where}: ${change.path.slice(0, i + 1).join('.')} is not an object in this state. Apply changes only to the state they were recorded from.`);
      }
      node = node[key] = writable(child);
    }
    const key = change.path[change.path.length - 1]!;
    if (change.op === 'set') node[key] = freezeJson(change.value, where);
    else delete node[key];
  }
  copied.forEach(seal);
  return root as unknown as S;
}

export function randomTools(source: SeededRandom | (() => SeededRandom)): Random {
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

// Returning the object from the constructor puts a subclass's private field on it.
class Itself {
  constructor(value: object) {
    return value;
  }
}

// A frozen object the engine did not freeze may hold anything, so only marked ones skip the check. A mark, not a WeakSet: V8 slows down sharply as a weak table grows (#2260).
class Checked extends Itself {
  readonly #checked = true;

  static mark(value: object): void {
    new Checked(value);
  }

  static has(value: unknown): boolean {
    return typeof value === 'object' && value !== null && #checked in value;
  }
}

interface Scope {
  open: boolean;
  readonly unloaded?: Unloaded;
}

interface Finalizing {
  readonly scope: Scope;
  readonly walking: Set<object>;
  // Copying a value out of a draft as it is now, rather than storing the draft.
  readonly detach?: boolean;
}

function seal<O extends object>(value: O): O {
  Checked.mark(value);
  return Object.freeze(value);
}

function checkKey(key: string, where: string): void {
  if (key === '__proto__') {
    throw new Error(`Cannot use __proto__ as a key at ${where}: on a plain object it changes the prototype rather than storing a field. Choose another key.`);
  }
}

interface Node {
  readonly base: Readonly<Record<string, unknown>>;
  readonly parent: Node | null;
  readonly key: string;
  readonly scope: Scope;
  readonly proxy: Record<string, unknown>;
  copy: Record<string, unknown> | null;
  // true when set, false when deleted
  readonly assigned: Map<string, boolean>;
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

// A key the draft has set or deleted is known, so only one it never held reaches past what is loaded.
function reachOut(node: Node, key: string): void {
  const { unloaded } = node.scope;
  if (unloaded !== undefined && !Object.hasOwn(current(node), key) && !node.assigned.has(key)) unloaded.reach(node.base, key);
}

function draftNode(base: object, parent: Node | null, key: string, scope: Scope): Node {
  const node = { base, parent, key, scope, copy: null, assigned: new Map(), children: new Map() } as unknown as Node;
  (node as { proxy: object }).proxy = new Proxy(Object.create(null) as object, {
    get(_target, prop) {
      if (prop === NODE) return node;
      ensureOpen(node);
      if (typeof prop === 'string') reachOut(node, prop);
      const value = (current(node) as Record<PropertyKey, unknown>)[prop];
      if (typeof prop === 'symbol' || !isPlainObject(value) || !Checked.has(value)) return value;
      const known = node.children.get(prop);
      if (known && known.base === value) return known.proxy;
      const child = draftNode(value, node, prop, scope);
      node.children.set(prop, child);
      return child.proxy;
    },
    set(_target, prop, value) {
      ensureOpen(node);
      if (typeof prop === 'symbol') throw new Error('Game state is plain JSON data, so a draft cannot hold a symbol key.');
      checkKey(prop, pathOf(node, prop));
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
      if (typeof prop === 'string') reachOut(node, prop);
      if (typeof prop === 'symbol' || !Object.hasOwn(current(node), prop)) return true;
      checkKey(prop, pathOf(node, prop));
      markModified(node);
      delete node.copy![prop];
      node.assigned.set(prop, false);
      node.children.delete(prop);
      return true;
    },
    has(_target, prop) {
      ensureOpen(node);
      if (typeof prop === 'string') reachOut(node, prop);
      return prop in current(node);
    },
    ownKeys() {
      ensureOpen(node);
      node.scope.unloaded?.list(node.base);
      return Reflect.ownKeys(current(node));
    },
    getOwnPropertyDescriptor(_target, prop) {
      ensureOpen(node);
      if (typeof prop === 'string') reachOut(node, prop);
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

function finalize(node: Node, where: string, run: Finalizing): object {
  if (node.final) return node.final;
  if (!node.copy) return (node.final = node.base);
  if (node.finalizing) throw new Error(`Cannot store ${where} inside itself: game state is plain JSON data, which has no cycles.`);
  node.finalizing = true;
  const copy = node.copy;
  for (const [key, child] of node.children) copy[key] = finalize(child, `${where}.${key}`, run);
  for (const [key, set] of node.assigned) if (set) copy[key] = finalizeValue(copy[key], `${where}.${key}`, run);
  node.final = seal(copy);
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

function finalizeDraft(node: Node, where: string, run: Finalizing): object {
  if (node.scope !== run.scope) {
    throw new Error(`Cannot store a draft from another edit at ${where}. Each edit gets its own draft; read the value from this edit's draft or from a state.`);
  }
  return finalize(node, where, run);
}

function finalizeValue(value: unknown, where: string, run: Finalizing): unknown {
  const node = nodeOf(value);
  // Detaching copies a draft through its proxy below, like any plain object.
  if (node && !run.detach) return finalizeDraft(node, where, run);
  if (isJsonPrimitive(value)) return value;
  if (!Array.isArray(value) && !isPlainObject(value)) {
    throw new Error(`Cannot store ${describe(value)} at ${where}: game state is plain JSON data (strings, finite numbers, booleans, null, arrays and plain objects), and this would not survive a JSON round trip.`);
  }
  if (Checked.has(value)) return value;
  if (run.walking.has(value)) throw new Error(`Cannot store ${where} inside itself: game state is plain JSON data, which has no cycles.`);
  run.walking.add(value);
  const copy = Array.isArray(value) ? copyArray(value, where, run) : copyObject(value, where, run);
  run.walking.delete(value);
  return seal(copy);
}

function storedEntry(entry: unknown, where: string, run: Finalizing): unknown {
  if (entry === undefined) throw new Error(`Cannot store undefined at ${where}: JSON drops it, or fills an array's gap with null. Leave the key out, or store null.`);
  return finalizeValue(entry, where, run);
}

function copyArray(items: readonly unknown[], where: string, run: Finalizing): unknown[] {
  return Array.from({ length: items.length }, (_, i) => storedEntry(items[i], `${where}.${i}`, run));
}

function copyObject(record: Readonly<Record<string, unknown>>, where: string, run: Finalizing): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(record)) {
    checkKey(key, `${where}.${key}`);
    copy[key] = storedEntry(record[key], `${where}.${key}`, run);
  }
  return copy;
}

export function freezeJson(value: unknown, where: string): Json {
  return finalizeValue(value, where, { scope: { open: false }, walking: new Set() }) as Json;
}

// JSON writes null in a list for what it leaves out of an object.
const listed = (item: unknown): unknown => (item === undefined || typeof item === 'function' || typeof item === 'symbol' ? null : item);

// Whether two values are the same JSON text, without writing out the frozen parts they share.
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b && (isJsonPrimitive(a) || Checked.has(a))) return true;
  // findIndex, unlike every, also visits a list's gaps.
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.findIndex((item, i) => !sameJson(listed(item), listed(b[i]))) === -1;
  if (isPlainObject(a) && isPlainObject(b) && !('toJSON' in a) && !('toJSON' in b)) {
    const keys = Object.keys(a);
    const others = Object.keys(b);
    if (keys.length === others.length && keys.every((key, i) => key === others[i])) return keys.every((key) => sameJson(a[key], b[key]));
    if (Checked.has(a) && Checked.has(b)) return false;
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

// Copied when an event is emitted, so later edits in the same move do not change what was emitted.
export function detached(value: unknown, where: string): Json {
  return finalizeValue(value, where, { scope: { open: false }, walking: new Set(), detach: true }) as Json;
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
