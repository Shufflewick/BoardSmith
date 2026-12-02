// A name like "toString" is found on every object's prototype, so a record answers only with what it holds itself (#1900).
export function ownValue<V>(record: { readonly [key: string]: V }, key: string | number): V | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

// Defined, not assigned: assigning "__proto__" would set the prototype instead of storing an entry (#761).
export function setOwnValue<V, W extends V>(record: { [key: string]: V }, key: string | number, value: W): W {
  Object.defineProperty(record, key, { value, writable: true, enumerable: true, configurable: true });
  return value;
}
