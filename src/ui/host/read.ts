// Reads a value off a posted message: each reader gives back only what it checked, or throws what the field must be.
export type Reader<T> = (value: unknown, at: string) => T;

export function refuse(at: string, must: string): never {
  throw new Error(`${at} must ${must}.`);
}

// A posted Map or Date is an object with no entries, so it would pass as an empty record.
const isPlain = (value: unknown): value is Readonly<Record<string, unknown>> => {
  if (typeof value !== 'object' || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const checked = <T>(must: string, valid: (value: unknown) => boolean): Reader<T> => (value, at) => (valid(value) ? (value as T) : refuse(at, must));

export const text = checked<string>('be text', (value) => typeof value === 'string');
export const line = checked<string>('be text that is not blank', (value) => typeof value === 'string' && value.trim() !== '');
export const flag = checked<boolean>('be true or false', (value) => typeof value === 'boolean');
export const whole = (least: number): Reader<number> => checked(`be a whole number of ${least} or more`, (value) => Number.isInteger(value) && (value as number) >= least);
export const seat = checked<number>('be a seat, a whole number of 1 or more', (value) => Number.isInteger(value) && (value as number) >= 1);
export const time = checked<number>('be a time in milliseconds', Number.isFinite);
export const pixels = checked<number>('be a number of CSS pixels, 0 or more', (value) => Number.isFinite(value) && (value as number) >= 0);
export const matching = (pattern: RegExp, must: string): Reader<string> => checked(must, (value) => typeof value === 'string' && pattern.test(value));
export const oneOf = <const T extends readonly (string | boolean)[]>(...names: T): Reader<T[number]> =>
  checked(`be ${names.map((name) => JSON.stringify(name)).join(', ').replace(/, ([^,]*)$/, ' or $1')}`, (value) => names.includes(value as T[number]));

/** Any value, passed on as it came: the rules or the rules' own page read it. */
export const given = <T>(): Reader<T> => checked('be given', (value) => value !== undefined);
/** An object whose values are passed on as they came. */
export const record = <T extends object>(): Reader<T> => checked('be an object', isPlain);

export const optional = <T>(read: Reader<T>): Reader<T | undefined> => (value, at) => (value === undefined ? undefined : read(value, at));
export const orNull = <T>(read: Reader<T>): Reader<T | null> => (value, at) => (value === null ? null : read(value, at));

// Array.from reads a posted list's gaps, which map() would skip.
export const listOf = <T>(read: Reader<T>): Reader<T[]> => (value, at) =>
  Array.isArray(value) ? Array.from(value as readonly unknown[], (item, index) => read(item, `${at}[${index}]`)) : refuse(at, 'be a list');

export const each = <T>(read: Reader<T[]>, what: string, by: (item: T) => unknown = (item) => item): Reader<T[]> => (value, at) => {
  const items = read(value, at);
  return new Set(items.map(by)).size === items.length ? items : refuse(at, `name each ${what} once`);
};

export const mapOf = <T>(key: RegExp, must: string, read: Reader<T>): Reader<Record<string, T>> => (value, at) => {
  if (!isPlain(value) || !Object.keys(value).every((name) => key.test(name))) refuse(at, must);
  return Object.fromEntries(Object.entries(value as object).map(([name, item]) => [name, read(item, `${at}[${JSON.stringify(name)}]`)]));
};

/** An object with these fields, dropping any others. Every field of T needs a reader. */
export const shape = <T extends object>(readers: { readonly [K in keyof T]-?: Reader<T[K]> }): Reader<T> => (value, at) => {
  if (!isPlain(value)) refuse(at, 'be an object');
  const fields = value as Readonly<Record<string, unknown>>;
  const read = Object.entries<Reader<unknown>>(readers).map(([name, reader]) => [name, reader(fields[name], at === '' ? name : `${at}.${name}`)] as const);
  return Object.fromEntries(read.filter(([, found]) => found !== undefined)) as T;
};

/** A check across fields that were each read already. */
export const where = <T>(read: Reader<T>, holds: (found: T) => boolean, at: string, must: string): Reader<T> => (value, from) => {
  const found = read(value, from);
  return holds(found) ? found : refuse(from === '' ? at : `${from}.${at}`, must);
};
