// Selections are admitted only through selectGameOptions: a client that could set seed would choose the shuffles (#447).
import { ENGINE_OWNED_GAME_OPTION_KEYS } from '../engine/element/game.js';
import { PERSIST_KEY } from '../persistence/persistence.js';
import type { GameOptionDefinition, NumberOption, SelectOption } from '../types/protocol.js';
import type { GamePreset } from './types.js';
import { ownValue, setOwnValue } from '../utils/own-key.js';

/**
 * Every option name a player's selection may not use: each `GameOptions`
 * field, and the fields the session or the dev host adds to a game's
 * constructor options from the lobby (`playerConfigs`, `playerOptions`,
 * `playerIsBot`, `exclusiveSeats`) or from the persistence store, and
 * `metrics`, which `createTestGame` takes as the game's metric declaration.
 */
export const HOST_OWNED_GAME_OPTION_KEYS: readonly string[] = [
  ...ENGINE_OWNED_GAME_OPTION_KEYS,
  'playerConfigs',
  'playerOptions',
  'playerIsBot',
  'exclusiveSeats',
  PERSIST_KEY,
  'metrics',
];

const hostOwned = new Set(HOST_OWNED_GAME_OPTION_KEYS);

/**
 * A selection that was refused: an undeclared or host-owned key, a value
 * that is not of its option's declared type, or a number outside its
 * option's declared `min`/`max` or off its `step`. The message names the option and
 * what would be accepted, so a host can show it to the player as it is.
 */
export class GameOptionSelectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GameOptionSelectionError';
  }
}

/** Whether `error` is a refused selection, read by name: the engine a game's bundle carries throws its own copy's class (#1947). */
export function isGameOptionSelectionError(error: unknown): error is GameOptionSelectionError {
  return error instanceof Error && error.name === 'GameOptionSelectionError';
}

declare const selected: unique symbol;

/**
 * Player-chosen game options that passed {@link selectGameOptions}: only
 * declared options, each of its declared type, and no host-owned key. The
 * brand means only that function makes one, so a session or a start op
 * typed to take a selection cannot be handed a client's raw object.
 */
export type GameOptionSelection = Readonly<Record<string, unknown>> & { readonly [selected]: true };

export function assertDeclarableGameOptions(declared: Record<string, GameOptionDefinition> | undefined): void {
  if (!declared) return;
  for (const [name, def] of Object.entries(declared)) {
    if (hostOwned.has(name)) {
      throw new Error(
        `This game declares a game option named "${name}", which is a field the engine or the host ` +
          `sets for every game, so a player could never choose it. Rename the option.`,
      );
    }
    assertDeclarableShape(name, def);
    if (def.type === 'number') assertDeclarableBounds(name, def);
    assertDeclarableDefault(name, def);
  }
}

function assertDeclarableShape(name: string, def: GameOptionDefinition): void {
  const type: unknown = def.type;
  if (type !== 'number' && type !== 'boolean' && type !== 'select') {
    throw new Error(
      `This game declares game option "${name}" with type ${JSON.stringify(type)}; a game option's ` +
        `type is "number", "boolean" or "select".`,
    );
  }
  if (typeof def.label !== 'string') {
    throw new Error(`This game declares game option "${name}" with no label. Give it the label a player sees.`);
  }
  if (def.type === 'select' && (!Array.isArray(def.choices) || def.choices.length === 0)) {
    throw new Error(
      `This game declares select option "${name}" with no choices. Give it a "choices" list of { value, label }.`,
    );
  }
  if (def.type === 'select') assertStringValues(name, def);
}

// The platform lobby carries only strings, so it would refuse a non-string choice at publish (#1816).
function assertStringValues(name: string, def: SelectOption): void {
  const choices: unknown[] = def.choices;
  if (!choices.every((c) => typeof c === 'object' && c !== null && typeof (c as { label?: unknown }).label === 'string')) {
    throw new Error(`This game declares select option "${name}" with a choice that has no label. Give every choice the label a player sees.`);
  }
  const refuse = (field: string, key: string, value: unknown) => {
    const text = JSON.stringify(value) ?? String(value);
    const fix = typeof value === 'number' || typeof value === 'boolean' ? `Use string values, e.g. "${key}": "${text}".` : 'Give it a string value.';
    return new Error(
      `This game declares select option "${name}" with ${field} ${text}, which the platform's lobby refuses: it carries only strings. ${fix}`,
    );
  };
  for (const { value } of def.choices as Array<{ value: unknown }>) {
    if (typeof value !== 'string') throw refuse('choice value', 'value', value);
  }
  const initial: unknown = def.default;
  if (initial !== undefined && typeof initial !== 'string') throw refuse('default', 'default', initial);
}

function assertDeclarableDefault(name: string, def: GameOptionDefinition): void {
  const initial: unknown = def.default;
  if (initial === undefined) {
    throw new Error(
      `This game declares game option "${name}" with no default. Give it a default: it is the value ` +
        `a game is played with when nobody chooses one` +
        (def.designerOnly ? ', and no player can choose a designer-only option, so every real game is played with it.' : '.'),
    );
  }
  try {
    coerce(name, def, def.default);
  } catch (err) {
    if (!isGameOptionSelectionError(err)) throw err;
    throw new Error(
      `This game declares game option "${name}" with default ${JSON.stringify(def.default)}, which its own ` +
        `declaration refuses: ${err.message} Correct the default.`,
    );
  }
}

export function assertPresetsSelectable(
  declared: Record<string, GameOptionDefinition> | undefined,
  presets: readonly GamePreset[] | undefined,
): void {
  for (const preset of presets ?? []) {
    try {
      selectGameOptions(declared, preset.options ?? {});
    } catch (err) {
      if (!isGameOptionSelectionError(err)) throw err;
      throw new Error(`This game's preset "${preset.name}" cannot be used: ${err.message} Correct the preset.`);
    }
  }
}

function assertFiniteBoundFields(name: string, def: NumberOption): void {
  for (const field of ['min', 'max', 'step', 'default'] as const) {
    const value: unknown = def[field];
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) {
      throw new Error(
        `This game declares number option "${name}" with ${field} ${JSON.stringify(value) ?? String(value)}, ` +
          `which is not a finite number. Give ${field} a number or leave it out.`,
      );
    }
  }
}

function assertDeclarableBounds(name: string, def: NumberOption): void {
  assertFiniteBoundFields(name, def);
  if (def.min !== undefined && def.max !== undefined && def.min > def.max) {
    throw new Error(
      `This game declares number option "${name}" with min ${def.min} above max ${def.max}, ` +
        `so no value could be chosen. Swap or correct them.`,
    );
  }
  if (def.step !== undefined && def.step <= 0) {
    throw new Error(
      `This game declares number option "${name}" with step ${def.step}; a step must be above 0. ` +
        `Give a positive step or leave it out.`,
    );
  }
  const problem = def.default === undefined ? undefined : numberBoundsProblem(def, def.default);
  if (problem !== undefined) {
    throw new Error(
      `This game declares number option "${name}" with default ${def.default}, but the option ` +
        `must be ${problem}. Correct the default or the bounds.`,
    );
  }
}

function plain(n: number): string {
  return String(Number(n.toPrecision(12)));
}

// The step counts from min, as an HTML number input does, so the lobby spinner and this check agree.
export function numberBoundsProblem(def: Pick<NumberOption, 'min' | 'max' | 'step'>, n: number): string | undefined {
  return rangeProblem(def, n) ?? stepProblem(def, n);
}

function rangeProblem({ min, max }: Pick<NumberOption, 'min' | 'max'>, n: number): string | undefined {
  if ((min === undefined || n >= min) && (max === undefined || n <= max)) return undefined;
  if (min === undefined) return `at most ${plain(max as number)}`;
  return max === undefined ? `at least ${plain(min)}` : `between ${plain(min)} and ${plain(max)}`;
}

function stepProblem({ min, step }: Pick<NumberOption, 'min' | 'step'>, n: number): string | undefined {
  if (step === undefined) return undefined;
  const base = min ?? 0;
  const k = Math.round((n - base) / step);
  if (Math.abs(n - (base + k * step)) <= Math.max(step * 1e-9, Math.abs(n) * 1e-12)) return undefined;
  const examples = [0, 1, 2].map((i) => plain(base + i * step)).join(', ');
  return `in steps of ${plain(step)} from ${plain(base)} (${examples}, ...)`;
}

function deepFreeze(value: unknown): unknown {
  if (Array.isArray(value)) {
    value.forEach(deepFreeze);
  } else if (typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype) {
    Object.values(value).forEach(deepFreeze);
  } else {
    return value;
  }
  return Object.freeze(value);
}

function coerce(name: string, def: GameOptionDefinition, raw: unknown): unknown {
  // Lobby fields and --game-option flags both send strings, so a string is read as the declared type.
  switch (def.type) {
    case 'number':
      return coerceNumber(name, def, raw);
    case 'boolean':
      return coerceBoolean(name, raw);
    case 'select':
      return coerceSelect(name, def, raw);
    default:
      return raw;
  }
}

function coerceNumber(name: string, def: NumberOption, raw: unknown): number {
  const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  if (typeof n !== 'number' || !Number.isFinite(n)) {
    throw new GameOptionSelectionError(`Game option "${name}" must be a number, got ${JSON.stringify(raw)}.`);
  }
  const problem = numberBoundsProblem(def, n);
  if (problem !== undefined) {
    throw new GameOptionSelectionError(`Game option "${name}" must be ${problem}, got ${n}.`);
  }
  return n;
}

function coerceBoolean(name: string, raw: unknown): boolean {
  const b = raw === 'true' ? true : raw === 'false' ? false : raw;
  if (typeof b !== 'boolean') {
    throw new GameOptionSelectionError(`Game option "${name}" must be true or false, got ${JSON.stringify(raw)}.`);
  }
  return b;
}

function coerceSelect(name: string, def: SelectOption, raw: unknown): string {
  const choice = def.choices.find((c) => c.value === raw);
  if (!choice) {
    throw new GameOptionSelectionError(
      `Invalid value ${JSON.stringify(raw)} for game option "${name}": must be one of: ` +
        `${def.choices.map((c) => JSON.stringify(c.value)).join(', ')}.`,
    );
  }
  return choice.value;
}

/**
 * Admit a player's selection against the game's declared options.
 *
 * Returns a new object holding every declared option: the value `raw` gives
 * it, coerced to its declared type, or else its declared default (a key whose
 * value is `undefined` is no choice, so it gets the default too). Throws {@link GameOptionSelectionError} for a host-owned
 * key, an undeclared or designer-only key or a value the declaration does not
 * admit (wrong type, not a declared choice, a number outside `min`/`max` or
 * off `step`), and a plain error if the declarations themselves are unusable
 * (see {@link assertDeclarableGameOptions}).
 */
export function selectGameOptions(
  declared: Record<string, GameOptionDefinition> | undefined,
  raw: Record<string, unknown>,
): GameOptionSelection {
  return select(declared, raw, false);
}

export function selectDesignerGameOptions(
  declared: Record<string, GameOptionDefinition> | undefined,
  raw: Record<string, unknown>,
): GameOptionSelection {
  return select(declared, raw, true);
}

function select(
  declared: Record<string, GameOptionDefinition> | undefined,
  raw: Record<string, unknown>,
  designer: boolean,
): GameOptionSelection {
  assertDeclarableGameOptions(declared);
  const selection: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    const def = choosable(declared, name, designer);
    setOwnValue(selection, name, coerce(name, def, value));
  }
  return fillGameOptionDefaults(declared, selection) as GameOptionSelection;
}

export function fillGameOptionDefaults<O extends Record<string, unknown>>(
  declared: Record<string, GameOptionDefinition> | undefined,
  options: O,
): O {
  const filled: Record<string, unknown> = { ...options };
  for (const [name, def] of Object.entries(declared ?? {})) {
    if (ownValue(filled, name) === undefined) setOwnValue(filled, name, coerce(name, def, def.default));
  }
  return filled as O;
}

function choosable(
  declared: Record<string, GameOptionDefinition> | undefined,
  name: string,
  designer: boolean,
): GameOptionDefinition {
  if (hostOwned.has(name)) {
    throw new GameOptionSelectionError(
      `Game option "${name}" cannot be chosen: the engine or the host sets it for every game.`,
    );
  }
  // Own keys only: raw is client JSON, and names like "constructor" are found on every prototype.
  const def = declared === undefined ? undefined : ownValue(declared, name);
  if (!def) {
    const known = Object.keys(declared ?? {});
    throw new GameOptionSelectionError(
      known.length === 0
        ? `Unknown game option "${name}": this game declares no game options.`
        : `Unknown game option "${name}": the declared options are ${known.join(', ')}.`,
    );
  }
  if (def.designerOnly && !designer) {
    throw new GameOptionSelectionError(
      `Game option "${name}" is designer-only: players never choose it. Only boardsmith simulate ` +
        `and the dev host's table setup set it.`,
    );
  }
  return def;
}

/**
 * Read `boardsmith.json`'s `gameOptions` list, the one place a game declares
 * its options, into the declarations keyed by option id that the selections
 * take. Every field but `id` is the option's declaration. Throws, naming the
 * entry, for a list that is not one, an entry with no `id`, an id declared
 * twice, a `designerOnly` that is not `true`, and anything
 * {@link assertDeclarableGameOptions} refuses. An absent list declares nothing.
 */
export function parseGameOptionList(list: unknown): Record<string, GameOptionDefinition> {
  if (list === undefined) return {};
  if (!Array.isArray(list)) {
    throw new Error(
      `boardsmith.json's "gameOptions" must be a list of options, each with an "id", got ${typeof list}.`,
    );
  }
  const declared: Record<string, GameOptionDefinition> = {};
  list.forEach((entry: unknown, index) => {
    const { id, ...def } = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>;
    if (typeof id !== 'string' || id === '') {
      throw new Error(
        `boardsmith.json's game option ${index + 1} has no "id". Give every entry in "gameOptions" an "id": ` +
          `it is the name a game reads the option by (options.<id>).`,
      );
    }
    if (Object.hasOwn(declared, id)) {
      throw new Error(`boardsmith.json declares game option "${id}" twice. Remove or rename one.`);
    }
    if (def.designerOnly !== undefined && def.designerOnly !== true) {
      throw new Error(
        `boardsmith.json's game option "${id}" has designerOnly ${JSON.stringify(def.designerOnly)}; ` +
          `set it to true or leave it out.`,
      );
    }
    setOwnValue<unknown, unknown>(declared, id, def);
  });
  assertDeclarableGameOptions(declared);
  return deepFreeze(declared) as Record<string, GameOptionDefinition>;
}

export const DECLARED_GAME_OPTIONS_KEY = 'boardsmith.declaredGameOptions';
const DECLARED_GAME_OPTIONS = Symbol.for(DECLARED_GAME_OPTIONS_KEY);

export function withDeclaredGameOptions<D extends object>(definition: D, list: unknown): D {
  if (Object.hasOwn(definition, 'gameOptions')) {
    throw new Error(
      'This gameDefinition declares gameOptions. A game declares its options in one place, the ' +
        '"gameOptions" list in boardsmith.json (one entry per option, with an "id"); move them there ' +
        'and delete gameOptions from the gameDefinition.',
    );
  }
  return { ...definition, [DECLARED_GAME_OPTIONS]: parseGameOptionList(list) };
}

export function declaredGameOptionsOf(definition: object): Record<string, GameOptionDefinition> | undefined {
  return (definition as { [DECLARED_GAME_OPTIONS]?: Record<string, GameOptionDefinition> })[DECLARED_GAME_OPTIONS];
}
