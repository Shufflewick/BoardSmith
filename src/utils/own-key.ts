/** `record[key]` only when the record holds `key` itself, so a name like "toString" never finds Object.prototype's (#1900). */
export function ownValue<V>(record: { readonly [key: string]: V }, key: string | number): V | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/** Stores `value` as `record`'s own entry, which plain assignment does not do for "__proto__" (#761). */
export function setOwnValue<V, W extends V>(record: { [key: string]: V }, key: string | number, value: W): W {
  Object.defineProperty(record, key, { value, writable: true, enumerable: true, configurable: true });
  return value;
}
