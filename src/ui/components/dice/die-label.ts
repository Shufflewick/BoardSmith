/**
 * Name a die and the face it is showing, e.g. `'d6 showing 4'`.
 *
 * @param sides - How many faces the die has
 * @param value - The face currently up, 1-indexed as the engine stores it; 0 means never rolled
 * @param faceLabels - Optional custom face words, indexed from face 1
 */
export function dieAriaLabel(sides: number, value: number, faceLabels?: string[]): string {
  if (value < 1) return `d${sides} not rolled yet`;
  const custom = faceLabels?.[value - 1];
  return `d${sides} showing ${custom || value}`;
}
