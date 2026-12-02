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

/**
 * A checksum of a real-time game's state, the same in every browser that holds the same state.
 * Throws, naming where, on anything but plain JSON with safe whole numbers, since a browser could not send or compare it.
 */
export function stateChecksum(state: unknown): number {
  // FNV-1a over the state written out as JSON, without building the string.
  let hash = 0x811c9dc5;
  const feed = (text: string) => {
    for (let i = 0; i < text.length; i += 1) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  };
  const walk = (value: unknown, path: string): void => {
    if (value === null || typeof value === 'boolean' || typeof value === 'string') {
      feed(JSON.stringify(value));
    } else if (typeof value === 'number') {
      if (!Number.isSafeInteger(value)) refuse(path, value);
      feed(String(value));
    } else if (Array.isArray(value)) {
      feed('[');
      for (let i = 0; i < value.length; i += 1) {
        if (value[i] === undefined) refuse(`${path}[${i}]`, undefined);
        walk(value[i], `${path}[${i}]`);
        feed(',');
      }
      feed(']');
    } else if (typeof value === 'object' && isPlainObject(value)) {
      feed('{');
      // Sorted, so two pages that built the same state in a different key order still agree.
      for (const key of Object.keys(value).sort()) {
        const child = value[key];
        if (child === undefined) continue;
        feed(JSON.stringify(key));
        feed(':');
        walk(child, childPath(path, key));
        feed(',');
      }
      feed('}');
    } else {
      refuse(path, value);
    }
  };
  walk(state, 'state');
  return hash >>> 0;
}

function differenceAt(a: unknown, b: unknown, path: string): StateDifference | null {
  const bothLists = Array.isArray(a) && Array.isArray(b);
  const bothObjects = typeof a === 'object' && typeof b === 'object' && a !== null && b !== null && !Array.isArray(a) && !Array.isArray(b);
  if (bothLists) {
    for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
      const difference = differenceAt(a[i], b[i], `${path}[${i}]`);
      if (difference !== null) return difference;
    }
    return null;
  }
  if (bothObjects) {
    const left = a as Record<string, unknown>;
    const right = b as Record<string, unknown>;
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
      const difference = differenceAt(left[key], right[key], childPath(path, key));
      if (difference !== null) return difference;
    }
    return null;
  }
  return a === b ? null : { path, a, b };
}

/** Where two states first differ, walking them in key order, or null when they hold the same values. */
export function firstDifference(a: unknown, b: unknown): StateDifference | null {
  return differenceAt(a, b, 'state');
}
