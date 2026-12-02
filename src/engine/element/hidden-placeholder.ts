// No imports, so the UI can read the marker without loading the engine.
export const HIDDEN_PLACEHOLDER_ATTRIBUTE = '__hidden';

/**
 * Whether a node of a per-seat view is a hidden placeholder. This is the one
 * check for it: the marker lives in `attributes`, never at the top level, so
 * reading any other place misses every placeholder the engine sends (#491).
 */
export function isHiddenPlaceholder(
  node: { attributes?: Record<string, unknown> } | null | undefined,
): boolean {
  return node?.attributes?.[HIDDEN_PLACEHOLDER_ATTRIBUTE] === true;
}

export function isPlaceholderId(id: number): boolean {
  return id < 0;
}
