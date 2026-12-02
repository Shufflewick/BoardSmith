// Declarations get read-only proxies: a write there escapes both rollback and checkpoint (#219), and freezing would break the engine.
import { worldRefusal } from "./refusals.js";
import { ElementCollection, Game, GameElement, PersistentMap } from "../engine/index.js";

// Map, Set, Date and the like have internal slots that throw through a proxy receiver, so they run on the real object.
const RECEIVER_SAFE_TAGS = new Set(["[object Object]", "[object Array]", "[object Function]"]);

const ITERATOR_PROTOTYPE = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())) as object;

// An allowlist because these run on the real object; a list of writes missed TypedArray fill and sort (#1171).
const BUILTIN_READ_NAMES: ReadonlyArray<readonly [object, ReadonlyArray<string | symbol>]> = [
  [Object.prototype, ["hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable", "toLocaleString", "toString", "valueOf"]],
  [Map.prototype, ["entries", "forEach", "get", "has", "keys", "size", "values"]],
  [Set.prototype, ["entries", "forEach", "has", "keys", "size", "values"]],
  [WeakMap.prototype, ["get", "has"]],
  [WeakSet.prototype, ["has"]],
  [PersistentMap.prototype, ["entries", "forEach", "get", "has", "keys", "size", "values", Symbol.iterator, Symbol.toStringTag]],
  [
    Object.getPrototypeOf(Uint8Array.prototype) as object,
    [
      "at", "byteLength", "byteOffset", "entries", "every", "filter", "find", "findIndex", "findLast",
      "findLastIndex", "forEach", "includes", "indexOf", "join", "keys", "lastIndexOf", "length", "map",
      "reduce", "reduceRight", "slice", "some", "subarray", "toLocaleString", "toReversed", "toSorted",
      "toString", "values", "with", Symbol.toStringTag,
    ],
  ],
  [
    Date.prototype,
    [
      "getDate", "getDay", "getFullYear", "getHours", "getMilliseconds", "getMinutes", "getMonth", "getSeconds",
      "getTime", "getTimezoneOffset", "getUTCDate", "getUTCDay", "getUTCFullYear", "getUTCHours",
      "getUTCMilliseconds", "getUTCMinutes", "getUTCMonth", "getUTCSeconds", "toDateString", "toISOString",
      "toJSON", "toLocaleDateString", "toLocaleString", "toLocaleTimeString", "toString", "toTimeString",
      "toUTCString", "valueOf", Symbol.toPrimitive,
    ],
  ],
  [ITERATOR_PROTOTYPE, [Symbol.iterator]],
  [Object.getPrototypeOf(new Map().keys()) as object, ["next"]],
  [Object.getPrototypeOf(new Set().keys()) as object, ["next"]],
  [Object.getPrototypeOf([].keys()) as object, ["next"]],
];

// What these build holds only projections and reaches nothing live, so it is not projected again (#1327).
const FRESH_ARRAY_BUILDERS = new WeakSet<object>([
  ...["concat", "filter", "flat", "flatMap", "map", "slice", "toReversed", "toSorted", "toSpliced", "with"].map(
    // Read by name, not typed: a game's tsconfig lib may predate toSorted and its kin.
    (name) => (Array.prototype as unknown as Record<string, object>)[name],
  ),
  ElementCollection.prototype.filter,
  ElementCollection.prototype.slice,
]);

const BUILTIN_READS = new WeakSet<object>();
for (const [prototype, names] of BUILTIN_READ_NAMES) {
  for (const name of names) {
    const held = Object.getOwnPropertyDescriptor(prototype, name);
    const read = held?.get ?? held?.value;
    if (typeof read === "function") BUILTIN_READS.add(read);
  }
}

function readProperty(subject: object, property: string | symbol, receiver: unknown, safeReceiver: boolean): unknown {
  if (safeReceiver) return Reflect.get(subject, property, receiver);
  for (let holder: object | null = subject; holder !== null; holder = Object.getPrototypeOf(holder)) {
    const held = Reflect.getOwnPropertyDescriptor(holder, property);
    if (held === undefined) continue;
    if (held.get === undefined) return Reflect.get(subject, property, receiver);
    if (!BUILTIN_READS.has(held.get)) refuseBuiltinCall(subject, property);
    return Reflect.apply(held.get, subject, []);
  }
  return undefined;
}

function refuseBuiltinCall(subject: object, property: string | symbol): never {
  const kind = Object.prototype.toString.call(subject).slice("[object ".length, -1);
  throw worldRefusal(
    "declaration-write",
    `A read-only view of this world cannot call "${String(property)}" on a ${kind}: it is not one of the ` +
      "built-in reads a world callback may call, and anything else might change the object. Use a read " +
      "such as get, has, keys, values, entries, forEach or size, or, if the call changes state, move it " +
      "into the command's run() (or, from a migration's survey.root(), into its partition() hook).",
  );
}

// By identity, so a game override of first takes the trapped road; sortBy and shuffle reorder in place, so are absent.
const ENGINE_READ_DOOR_NAMES = [
  "all",
  "atBranch",
  "atId",
  "branch",
  "contains",
  "count",
  "first",
  "firstN",
  "getEffectiveOwner",
  "getEffectiveVisibility",
  "getElementById",
  "has",
  "indexOfElement",
  "isEmpty",
  "isMine",
  "isVisible",
  "isVisibleTo",
  "last",
  "lastN",
  "max",
  "min",
  "sum",
  "toString",
  "unique",
];

const ENGINE_READ_DOORS = new WeakSet<object>();
for (const prototype of [GameElement.prototype, Game.prototype, ElementCollection.prototype]) {
  for (const name of ENGINE_READ_DOOR_NAMES) {
    const held = (prototype as unknown as Record<string, unknown>)[name];
    if (typeof held === "function") ENGINE_READ_DOORS.add(held);
  }
}

// Returning held from the constructor stamps a subclass's private field onto the projection.
class Stamped {
  constructor(held: object) {
    return held as Stamped;
  }
}

// A private field, not a table: module-wide weak tables slowed later calls 5-20x, and reading it runs no trap (#1438).
class Projected extends Stamped {
  readonly #source: object;

  private constructor(projection: object, source: object) {
    super(projection);
    this.#source = source;
  }

  static stamp(projection: object, source: object): void {
    new Projected(projection, source);
  }

  static sourceOf(value: object): object | undefined {
    return #source in value ? (value as Projected).#source : undefined;
  }
}

function refuseWrite(property: string | symbol): never {
  throw worldRefusal(
    "declaration-write",
    `A read-only view of this world tried to write "${String(property)}". A command's ` +
      "partitions() and a world's view() say WHICH partitions they are about; they run before " +
      "the platform has decided what this command may change, so nothing they write could be " +
      "checkpointed -- it would either ride a rollback the player was told discarded it, or be " +
      "reverted at the next hibernation with nobody told at all. Move the write into the " +
      "command's run(). A migration's survey.root() reads through the same projection, for the " +
      "same reason: it folds the world into a digest before any root is written and a host " +
      "re-runs it a page at a time, so its writes would be stored by nothing. Move that write " +
      "into the migration's partition() hook, which is handed the completed digest.",
  );
}

function takesProjectionAsReceiver(value: object): boolean {
  return RECEIVER_SAFE_TAGS.has(Object.prototype.toString.call(value));
}

// Projected arguments go into a door as their live objects; finder callbacks are wrapped to receive projections (#219).
function throughTheDoor(args: unknown[], table: Table): unknown[] {
  for (let index = 0; index < args.length; index++) {
    args[index] = liveArgument(args[index], table);
  }
  return args;
}

function liveArgument(argument: unknown, table: Table): unknown {
  if (argument === null || (typeof argument !== "object" && typeof argument !== "function")) {
    return argument;
  }
  const held = Projected.sourceOf(argument);
  if (held !== undefined) return held;
  if (typeof argument === "function") return projectingCallback(argument, table);
  if (Object.prototype.toString.call(argument) !== "[object Object]") return argument;
  return liveFinderObject(argument as Record<string, unknown>, table);
}

// A class is code, not state: projecting one made a finder treat it as a predicate (#285).
function isClass(value: object): boolean {
  return (
    Object.hasOwn(value, "prototype") &&
    /^class[\s{]/.test(Function.prototype.toString.call(value))
  );
}

function projectingCallback(argument: object, table: Table): unknown {
  if (isClass(argument)) return argument;
  const call = argument as (this: unknown, ...a: unknown[]) => unknown;
  // A function, not an arrow, so a caller's thisArg (as forEach takes) reaches the predicate, projected too.
  return function (this: unknown, ...inner: unknown[]) {
    return call.apply(project(this, table), inner.map((one) => project(one, table)));
  };
}

function liveFinderObject(argument: Record<string, unknown>, table: Table): unknown {
  const unwrapped: Record<string, unknown> = {};
  let differs = false;
  for (const [key, value] of Object.entries(argument)) {
    const live = liveArgument(value, table);
    if (live !== value) differs = true;
    unwrapped[key] = live;
  }
  return differs ? unwrapped : argument;
}

function projectedProperty(
  target: object,
  property: string | symbol,
  receiver: unknown,
  projection: object,
  safeReceiver: boolean,
  table: Table,
  cached: (call: object, build: () => unknown) => unknown,
): unknown {
  const held = readProperty(target, property, receiver, safeReceiver);
  if (typeof held !== "function" || isClass(held)) return project(held, table);
  const call = held as (...a: unknown[]) => unknown;

  // Engine reads run on the real object with only the answer projected, so an offer fan-out pays no traps (#409).
  if (ENGINE_READ_DOORS.has(call)) {
    const open = () => (...args: unknown[]) =>
      project(Reflect.apply(call, target, throughTheDoor(args, table)), table);
    return receiver === projection ? cached(call, open) : open();
  }

  // Refused before caching, so the refusal names the property it was reached by.
  if (!safeReceiver && !BUILTIN_READS.has(call)) refuseBuiltinCall(target, property);

  // Cached only when the receiver is this projection; reached via another prototype chain it would close over the wrong one.
  const build = safeReceiver
    ? // The receiver is the projection, so a mutating method like putInto hits the write traps.
      () =>
        FRESH_ARRAY_BUILDERS.has(call)
          ? (...args: unknown[]) => Reflect.apply(call, projection, args)
          : function (this: unknown, ...args: unknown[]) {
              return project(Reflect.apply(call, projection, args), table);
            }
    : // Run on the real collection, keyed by real objects (#978); a plain function used as a key is wrapped as a callback and misses.
      () => (...args: unknown[]) => project(Reflect.apply(call, target, throughTheDoor(args, table)), table);
  return receiver === projection ? cached(call, build) : build();
}

const REFUSALS = {
  set(_target: object, property: string | symbol): never {
    refuseWrite(property);
  },
  defineProperty(_target: object, property: string | symbol): never {
    refuseWrite(property);
  },
  deleteProperty(_target: object, property: string | symbol): never {
    refuseWrite(property);
  },
  setPrototypeOf(): never {
    refuseWrite("the prototype");
  },
  // freeze and seal arrive here and are writes: settled over the cloak, the projection's own keys would be refused.
  preventExtensions(): never {
    refuseWrite("extensibility");
  },
} as const;

// A proxy over a frozen object must return its exact values, so every subject is cloaked, by an empty object of its own kind (#247).
function cloakFor(subject: object): object {
  if (typeof subject === "function") {
    return Object.hasOwn(subject, "prototype") ? function cloaked() {} : () => undefined;
  }
  if (Array.isArray(subject)) return [];
  return {};
}

// Reported configurable, since a proxy cannot claim non-configurable unless the cloak is; length and prototype excepted.
function cloakedDescriptor(
  subject: object,
  cloak: object,
  property: string | symbol,
  table: Table,
): PropertyDescriptor | undefined {
  const subjectHeld = Reflect.getOwnPropertyDescriptor(subject, property);
  if (subjectHeld === undefined) return undefined;
  // A descriptor's value is a way to the live object too, so it is projected like a read (#800).
  const held = "value" in subjectHeld ? { ...subjectHeld, value: project(subjectHeld.value, table) } : subjectHeld;
  const onCloak = Reflect.getOwnPropertyDescriptor(cloak, property);
  if (onCloak !== undefined && !onCloak.configurable) {
    return { ...held, writable: onCloak.writable, configurable: false };
  }
  return { ...held, configurable: true };
}

// One projection per object per scope, so two reads compare equal; the table dies with the scope (#1438).
export function readOnlyScope(): <T>(value: T) => T {
  const table: Table = new Map();
  return (value) => project(value, table);
}

type Table = Map<object, object>;

function project<T>(value: T, table: Table): T {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) {
    return value;
  }
  const subject = value as unknown as object;
  if (Projected.sourceOf(subject) !== undefined) return value;
  const existing = table.get(subject);
  if (existing !== undefined) return existing as T;
  if (typeof subject === "function" && isClass(subject)) return value;

  let wrappers: Map<object, unknown> | undefined;
  const cached = (call: object, build: () => unknown): unknown => {
    wrappers ??= new Map();
    let wrapper = wrappers.get(call);
    if (wrapper === undefined) {
      wrapper = build();
      wrappers.set(call, wrapper);
    }
    return wrapper;
  };

  const cloak = cloakFor(subject);
  const safeReceiver = takesProjectionAsReceiver(subject);
  // Traps read the subject; the cloak only sets which object the language checks proxy invariants against.
  const projection: object = new Proxy(cloak, {
    ...REFUSALS,
    get(_target, property, receiver) {
      return projectedProperty(subject, property, receiver, projection, safeReceiver, table, cached);
    },
    has(_target, property) {
      return Reflect.has(subject, property);
    },
    ownKeys() {
      return Reflect.ownKeys(subject);
    },
    getOwnPropertyDescriptor(target, property) {
      return cloakedDescriptor(subject, target, property, table);
    },
    getPrototypeOf() {
      return Reflect.getPrototypeOf(subject);
    },
    apply(_target, thisArg, args) {
      return Reflect.apply(subject as (...a: unknown[]) => unknown, thisArg, args);
    },
    construct(_target, args) {
      return project(Reflect.construct(subject as new (...a: unknown[]) => object, args), table);
    },
  });

  Projected.stamp(projection, subject);
  table.set(subject, projection);
  return projection as T;
}

/**
 * A DETACHED PLAIN COPY OF DATA A CALLBACK READ (#1347).
 *
 * Serializing through a projection pays a trap per property and mints a proxy
 * per nested object, measured at 12-36x a plain `JSON.stringify`. This walks
 * the real data instead and answers a fresh copy, so nothing it hands back
 * reaches the world. Only plain data is copied: a class instance, a built-in
 * object, a function and an accessor are refused unrun, since running one
 * against the live object is the write this module exists to prevent.
 */
export function plainCopy<T>(value: T): T {
  return copyPlain(value, [], new Set()) as T;
}

function copyPlain(value: unknown, path: string[], within: Set<object>): unknown {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return value;
  const subject = plainSubject(value, path, within);
  within.add(subject);
  const copy: Record<string, unknown> = Array.isArray(subject) ? (new Array(subject.length) as never) : {};
  for (const key of Object.keys(subject)) {
    path.push(key);
    const item = copyPlain(dataValue(subject, key, path), path, within);
    // An own "__proto__" key, as JSON.parse makes, would set the copy's prototype if assigned.
    if (key === "__proto__") Object.defineProperty(copy, key, { value: item, enumerable: true, writable: true, configurable: true });
    else copy[key] = item;
    path.pop();
  }
  within.delete(subject);
  return copy;
}

function plainSubject(value: object, path: string[], within: Set<object>): object {
  const subject = Projected.sourceOf(value) ?? value;
  if (typeof subject === "function") refuseCopy(path, "is a function");
  if (within.has(subject)) refuseCopy(path, "refers back to an object that contains it");
  const prototype = Object.getPrototypeOf(subject) as object | null;
  const plain = Array.isArray(subject) ? prototype === Array.prototype : prototype === Object.prototype || prototype === null;
  if (!plain) refuseCopy(path, `is a ${kindOf(prototype)}`);
  return subject;
}

function dataValue(subject: object, key: string, path: string[]): unknown {
  const held = Object.getOwnPropertyDescriptor(subject, key)!;
  if (!("value" in held)) refuseCopy(path, "is a getter");
  return held.value;
}

// Read as a data property so no game getter runs.
function kindOf(prototype: object | null): string {
  const named = prototype === null ? undefined : Object.getOwnPropertyDescriptor(prototype, "constructor")?.value;
  return typeof named === "function" && named.name !== "" ? named.name : "class instance";
}

function refuseCopy(path: string[], what: string): never {
  const where = path.length === 0 ? "the value itself" : `the value at "${path.join(".")}"`;
  throw new TypeError(
    `plainCopy copies plain data only (plain objects, arrays and primitive values such as strings and numbers), but ${where} ${what}. ` +
      "Copy only the plain fields you need, or read the rest through the read-only view as it is.",
  );
}
