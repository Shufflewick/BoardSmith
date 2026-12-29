// What a reader made of a message. The refusal's wording is for a person to read, so only that it refused counts.
export function outcome(read: () => unknown, taken: (message: unknown) => string = () => 'taken'): string {
  try {
    const message = read();
    return message === null ? 'passed over' : taken(message);
  } catch {
    return 'refused';
  }
}

// Sorted by code unit rather than locale, and not left to the loader, so every machine and test runner lists them alike.
export const constantsOf = (wire: object): [string, unknown][] =>
  Object.entries(wire)
    .filter(([, value]) => typeof value !== 'function')
    .map(([name, value]): [string, unknown] => [name, value instanceof RegExp ? String(value) : value])
    .sort(([a], [b]) => (a < b ? -1 : 1));
