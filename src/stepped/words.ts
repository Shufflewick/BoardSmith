const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A field's name as a player reads it: `goldCost` is "Gold cost". */
export function labelOf(name: string): string {
  const spaced = name.replace(/[_-]+/g, ' ').replace(/([\p{Ll}\d])(\p{Lu})/gu, (_, before: string, next: string) => `${before} ${next.toLowerCase()}`).trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

const listed = (items: readonly string[]): string => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

/** A value of a game's state on one line, as a player reads it. */
export function plainly(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'none';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (Array.isArray(value)) return value.length === 0 ? 'none' : listed(value.map(plainly));
  if (!isRecord(value)) return String(value);
  const entries = Object.entries(value);
  return entries.length === 0 ? 'none' : entries.map(([name, inner]) => `${labelOf(name)}${/^\d+$/.test(name) ? ":" : ""} ${isRecord(inner) ? `(${plainly(inner)})` : plainly(inner)}`).join(', ');
}
