// Put back when the call returns or throws, so a bundle run once for many tables keeps nothing from one op for the next (#2016).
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
