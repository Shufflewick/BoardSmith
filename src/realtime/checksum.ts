export interface StateDifference {
  /** Where the two states first differ, such as `state.pawns[1].x`. */
  readonly path: string;
  /** The first state's value there, undefined where it has none. */
  readonly a: unknown;
  readonly b: unknown;
}

const isPlainObject = (value: object): value is Record<string, unknown> => {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const childPath = (path: string, key: string) => (/^[A-Za-z_$][\w$]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`);

function refuse(path: string, value: unknown): never {
  const what =
    typeof value === 'number' ? `is ${value}`
    : value === undefined ? 'is undefined'
    : typeof value === 'object' && value !== null ? `is a ${value.constructor?.name ?? 'object'}`
    : `is a ${typeof value}`;
  throw new Error(
    `A real-time game's state must be plain JSON (objects, lists, strings, true, false, null and safe whole numbers), ` +
      `so every browser holds and checks the same state, but ${path} ${what}.`,
  );
}

function leafText(value: unknown, path: string): string {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) refuse(path, value);
  if (value === null || typeof value === 'boolean' || typeof value === 'string' || typeof value === 'number') return JSON.stringify(value);
  return refuse(path, value);
}

// Writes the state out as JSON to `feed`, without building the string.
function writeState(value: unknown, path: string, feed: (text: string) => void): void {
  if (Array.isArray(value)) {
    feed('[');
    for (let i = 0; i < value.length; i += 1) {
      writeState(value[i], `${path}[${i}]`, feed);
      feed(',');
    }
    feed(']');
  } else if (typeof value === 'object' && value !== null) {
    if (!isPlainObject(value)) refuse(path, value);
    feed('{');
    // Sorted, so two pages that built the same state in a different key order still agree.
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue;
      feed(`${JSON.stringify(key)}:`);
      writeState(value[key], childPath(path, key), feed);
      feed(',');
    }
    feed('}');
  } else {
    feed(leafText(value, path));
  }
}

/**
 * A checksum of a real-time game's state, the same in every browser that holds the same state.
 * Throws, naming where, on anything but plain JSON with safe whole numbers, since a browser could not send or compare it.
 */
export function stateChecksum(state: unknown): number {
  // FNV-1a, 32 bits.
  let hash = 0x811c9dc5;
  writeState(state, 'state', (text) => {
    for (let i = 0; i < text.length; i += 1) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  });
  return hash >>> 0;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function firstOf<Item>(items: Iterable<Item>, differenceOf: (item: Item) => StateDifference | null): StateDifference | null {
  for (const item of items) {
    const difference = differenceOf(item);
    if (difference !== null) return difference;
  }
  return null;
}

function differenceAt(a: unknown, b: unknown, path: string): StateDifference | null {
  if (Array.isArray(a) && Array.isArray(b)) {
    return firstOf(Array.from({ length: Math.max(a.length, b.length) }, (_, i) => i), (i) => differenceAt(a[i], b[i], `${path}[${i}]`));
  }
  if (isRecord(a) && isRecord(b)) {
    return firstOf(new Set([...Object.keys(a), ...Object.keys(b)]), (key) => differenceAt(a[key], b[key], childPath(path, key)));
  }
  return a === b ? null : { path, a, b };
}

/** Where two states first differ, walking them in key order, or null when they hold the same values. */
export function firstDifference(a: unknown, b: unknown): StateDifference | null {
  return differenceAt(a, b, 'state');
}
