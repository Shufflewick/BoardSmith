/// <reference path="../types/node-globals.d.ts" />

// Decided once at load because reading process.env on every call cost about 6% of a simulation (#688); set NODE_ENV before importing.
const devMode: boolean =
  typeof import.meta !== 'undefined' && (import.meta as any).env
    ? (import.meta as any).env.DEV === true || (import.meta as any).env.MODE !== 'production'
    : typeof process !== 'undefined' && process.env?.NODE_ENV !== 'production';

export function isDevMode(): boolean {
  return devMode;
}

export function _resolveDevThrowEnabled(source: {
  viteEnv?: { DEV?: boolean; MODE?: string };
  nodeEnv?: string;
}): boolean {
  if (source.viteEnv) {
    return (
      source.viteEnv.DEV === true ||
      source.viteEnv.MODE === 'development' ||
      source.viteEnv.MODE === 'test'
    );
  }
  return source.nodeEnv === 'development' || source.nodeEnv === 'test';
}

// Unlike isDevMode, needs a positive dev/test label, so an unlabeled live game logs and skips a cosmetic animation failure instead of crashing.
export function isDevThrowEnabled(): boolean {
  if (typeof import.meta !== 'undefined' && (import.meta as any).env) {
    return _resolveDevThrowEnabled({ viteEnv: (import.meta as any).env });
  }
  return _resolveDevThrowEnabled({
    nodeEnv: typeof process !== 'undefined' ? process.env?.NODE_ENV : undefined,
  });
}

const shownWarnings = new Set<string>();

/**
 * Show a warning once per unique key (development mode only).
 * Prevents spam when warnings would otherwise fire repeatedly.
 *
 * @param key - Unique key to deduplicate warnings
 * @param message - Warning message to display
 *
 * @example
 * ```typescript
 * // This will only log once, no matter how many times it's called
 * devWarn('deprecated-api', 'The foo() method is deprecated, use bar() instead');
 * ```
 */
export function devWarn(key: string, message: string): void {
  if (!isDevMode()) return;
  if (shownWarnings.has(key)) return;
  shownWarnings.add(key);
  console.warn(`[BoardSmith] ${message}`);
}

export function _clearShownWarnings(): void {
  shownWarnings.clear();
}
