// No imports, so the UI can tell game attributes from engine structure without loading the engine (#1628).

// Sent to every seat whatever visibleAttributes says, and naming one there is refused.
export const PLAYER_IDENTITY_ATTRIBUTES: ReadonlySet<string> = new Set([
  'name', '$type', 'seat', 'status', 'color', 'colorLabel',
]);

// Structure the engine itself reads, so a redacted restore never turns one into a throwing accessor (#19).
const ELEMENT_STRUCTURE_ATTRIBUTES: ReadonlySet<string> = new Set([
  'name', 'player', 'row', 'column', '$image', '$images', '$type',
]);

const PLAYER_ENGINE_ATTRIBUTES: ReadonlySet<string> = new Set([
  ...ELEMENT_STRUCTURE_ATTRIBUTES, ...PLAYER_IDENTITY_ATTRIBUTES,
]);

export function engineOwnedAttributeNames(type: unknown): ReadonlySet<string> {
  return type === 'player' ? PLAYER_ENGINE_ATTRIBUTES : ELEMENT_STRUCTURE_ATTRIBUTES;
}

export const SPACE_TYPES: ReadonlySet<string> = new Set(['space', 'deck', 'hand', 'hex-cell', 'dice-pool']);

export function isGameAttributeName(key: string, type: unknown): boolean {
  // A Space's sealed is the engine's append-only guard, not game state.
  if (key === 'sealed' && SPACE_TYPES.has(type as string)) return false;
  return !key.startsWith('_') && !key.startsWith('$') && !engineOwnedAttributeNames(type).has(key);
}
