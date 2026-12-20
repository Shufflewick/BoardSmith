/// <reference path="../types/node-globals.d.ts" />

// Decided once at load because reading process.env on every call cost about 6% of a simulation (#688); set NODE_ENV before importing.
const devMode: boolean =
  typeof import.meta !== 'undefined' && (import.meta as any).env
    ? (import.meta as any).env.DEV === true || (import.meta as any).env.MODE !== 'production'
    : typeof process !== 'undefined' && process.env?.NODE_ENV !== 'production';

export function isDevMode(): boolean {
  return devMode;
}

const shownWarnings = new Set<string>();

// Once per key, so a warning that fires on every render does not flood the console.
export function devWarn(key: string, message: string): void {
  if (!isDevMode()) return;
  if (shownWarnings.has(key)) return;
  shownWarnings.add(key);
  console.warn(`[BoardSmith] ${message}`);
}

export function _clearShownWarnings(): void {
  shownWarnings.clear();
}
