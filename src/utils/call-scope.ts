/**
 * A value that holds only while a call runs and is put back when it returns or
 * throws, so nothing one op sets is left for the next. A bundle may be run once
 * for many tables, so this is how engine code says "while this runs" without
 * keeping state at module level (#2016).
 */
export function callScoped<T>(outside: T): { get(): T; during<R>(value: T, run: () => R): R } {
  let current = outside;
  return {
    get: () => current,
    during(value, run) {
      const outer = current;
      current = value;
      try {
        return run();
      } finally {
        current = outer;
      }
    },
  };
}
