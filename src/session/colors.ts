// Custom colours belong only in boardsmith.json's colorPalette, the list the live lobby uses (#814, #994).

import { DEFAULT_COLOR_PALETTE, DEFAULT_COLOR_LABELS } from '../engine/element/seat-defaults.js';

/**
 * Color choice for player options
 */
export interface ColorChoice {
  value: string;
  label: string;
}

/**
 * Player option definition for color picker
 */
export interface ColorOptionDefinition {
  type: 'color';
  /** Always "Color": the lobby builds this option from the palette, and reads no other label (#1304). */
  label: 'Color';
  choices: ColorChoice[];
}

export function createColorOption(): ColorOptionDefinition {
  return {
    type: 'color' as const,
    label: 'Color',
    choices: DEFAULT_COLOR_PALETTE.map((value) => ({ value, label: DEFAULT_COLOR_LABELS[value]! })),
  };
}

export function paletteChoices(palette: unknown): ColorChoice[] {
  const shape = 'a list of { "id", "hex", "label" } entries (e.g. { "id": "red", "hex": "#e74c3c", "label": "Red" })';
  if (!Array.isArray(palette)) {
    throw new Error(`boardsmith.json's "colorPalette" must be ${shape}, so players cannot be given its colours. Fix the list.`);
  }
  if (palette.length === 0) {
    throw new Error(`boardsmith.json's "colorPalette" lists no colours. Give it ${shape}, or remove it to seat players in the engine palette.`);
  }
  return palette.map((item: unknown, index) => {
    const entry = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
    if (!['id', 'hex', 'label'].every((key) => typeof entry[key] === 'string' && entry[key] !== '')) {
      throw new Error(
        `boardsmith.json's "colorPalette" entry ${index + 1}, ${JSON.stringify(item)}, needs an "id", a "hex" and a "label": ` +
          `it must be ${shape}. Fix that entry.`,
      );
    }
    return { value: entry.hex as string, label: entry.label as string };
  });
}

export function dealSeatColors(chosen: ReadonlyArray<string | undefined>, palette: readonly string[]): Array<string | undefined> {
  const apart = palette.length >= chosen.length;
  const wanted = apart ? chosen.map((color, index) => (chosen.indexOf(color) === index ? color : undefined)) : chosen;
  const taken = new Set(wanted);
  return wanted.map((color) => {
    if (color !== undefined) return color;
    const free = palette.find((c) => !taken.has(c));
    taken.add(free);
    return free;
  });
}

export function paletteGameOptions(
  colorPalette: unknown,
  playerCount: number,
): { colors?: string[]; colorLabels?: Record<string, string> } {
  if (colorPalette === undefined) return {};
  const choices = paletteChoices(colorPalette);
  // The dev host seats every player in the engine palette when this one cannot colour them all.
  if (choices.length < playerCount) return {};
  return {
    colors: choices.slice(0, playerCount).map((choice) => choice.value),
    colorLabels: Object.fromEntries(choices.map((choice) => [choice.value, choice.label])),
  };
}
