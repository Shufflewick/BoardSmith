import { isDeepStrictEqual } from 'node:util';
import type { GameDefinition, GamePreset, PlayerOptionDefinition } from '../../session/types.js';
import { createColorOption, dealSeatColors, paletteChoices, type ColorChoice, type ColorOptionDefinition } from '../../session/colors.js';
import { numberBoundsProblem, parseGameOptionList, selectDesignerGameOptions } from '../../session/game-option-selection.js';
import { seatDisplayName } from '../../engine/element/seat-defaults.js';
import { parseBotLevel } from '../../bot/index.js';

export interface ConfigOptionDefinition {
  id?: string;
  name?: string;
  type: string;
  label: string;
  description?: string;
  default?: unknown;
  [key: string]: unknown;
}

type Option = Record<string, unknown>;

const isPair = (c: unknown) =>
  typeof c === 'object' && c !== null && typeof (c as Option).value === 'string' && typeof (c as Option).label === 'string';

function choiceProblems(name: string, option: Option): string[] {
  const { type, default: initial, choices } = option;
  if (typeof initial !== 'string') return [`${name} needs a string "default".`];
  if (!Array.isArray(choices) || choices.length === 0 || !choices.every(isPair)) {
    return [`${name} needs "choices": a non-empty list of { "value", "label" } strings, e.g. [{ "value": "easy", "label": "Easy" }].`];
  }
  const values = choices.map((c: Option) => c.value);
  // The platform lets an exclusive default name a seat ("last") rather than a choice.
  return type === 'select' && !values.includes(initial)
    ? [`${name} has default "${initial}", which is none of its choices (${values.join(', ')}).`]
    : [];
}

function numberProblems(name: string, { default: initial, min, max, step }: Option): string[] {
  if (typeof initial !== 'number') return [`${name} needs a number "default".`];
  if ([min, max, step].some((n) => n !== undefined && typeof n !== 'number')) {
    return [`${name} needs "min", "max" and "step", where given, to be numbers.`];
  }
  if (typeof step === 'number' && step <= 0) return [`${name} needs a "step" above 0.`];
  if (typeof min === 'number' && initial < min) return [`${name} has default ${initial}, below its min of ${min}.`];
  if (typeof max === 'number' && initial > max) return [`${name} has default ${initial}, above its max of ${max}.`];
  return [];
}

const TYPE_CHECKS: Record<string, (name: string, option: Option) => string[]> = {
  number: numberProblems,
  select: choiceProblems,
  exclusive: choiceProblems,
  boolean: (name, option) => (typeof option.default === 'boolean' ? [] : [`${name} needs a true or false "default".`]),
};

function publishProblems(key: string, option: Option): string[] {
  const name = `Player option "${key}"`;
  const check = TYPE_CHECKS[option.type as string];
  if (!check) {
    return [`${name} has type ${JSON.stringify(option.type)}, which the lobby has no control for. Use "number", "select", "boolean" or "exclusive".`];
  }
  const label = typeof option.label === 'string' && option.label !== '' ? [] : [`${name} needs a "label".`];
  return [...label, ...check(name, option)];
}

export function mergePlayerOptions(
  code: Record<string, PlayerOptionDefinition> | undefined,
  config: unknown,
): Record<string, PlayerOptionDefinition> {
  if (config !== undefined && !Array.isArray(config)) {
    throw new Error(
      'boardsmith.json "playerOptions" must be a list of options, each with an "id", ' +
        'e.g. [{ "id": "botLevel", "type": "select", "label": "Difficulty", "default": "easy", ' +
        '"choices": [{ "value": "easy", "label": "Easy" }] }].',
    );
  }
  const { color: _color, ...merged } = { ...code };
  const seen = new Set<string>();
  ((config ?? []) as ConfigOptionDefinition[]).forEach(({ id, name, ...declared }, index) => {
    const key = id ?? name;
    if (!key) {
      throw new Error(`boardsmith.json playerOptions[${index}] has no "id". Give it one, e.g. "id": "botLevel".`);
    }
    if (key === 'color') {
      throw new Error(
        'boardsmith.json declares a "color" player option, which the lobby never offers: it builds colour from ' +
          '"colorPalette". Remove the "color" entry and list your colours in boardsmith.json\'s "colorPalette".',
      );
    }
    if (seen.has(key)) {
      throw new Error(`boardsmith.json declares player option "${key}" twice. Remove or rename one.`);
    }
    seen.add(key);
    const inCode = code?.[key];
    // Compared as JSON, the form the manifest publishes, so an undefined field in code is no difference.
    if (inCode !== undefined && !isDeepStrictEqual(JSON.parse(JSON.stringify(inCode)), declared)) {
      throw new Error(
        `The player option "${key}" is declared in both your gameDefinition and boardsmith.json, differently.\n` +
          `  gameDefinition: ${JSON.stringify(inCode)}\n` +
          `  boardsmith.json: ${JSON.stringify(declared)}\n` +
          `Declare "${key}" in one place, or make the two declarations the same.`,
      );
    }
    merged[key] = declared as unknown as PlayerOptionDefinition;
  });
  const problems = Object.entries(merged).flatMap(([key, option]) => publishProblems(key, option as unknown as Option));
  if (problems.length > 0) {
    throw new Error(
      `The live lobby could not offer these player options, so neither dev nor build will:\n  ${problems.join('\n  ')}`,
    );
  }
  return merged;
}

type Exclusive = Extract<PlayerOptionDefinition, { type: 'exclusive' }>;
type SeatOption = Exclude<PlayerOptionDefinition, { type: 'color' }>;

function seatOptionEntries(options: Record<string, PlayerOptionDefinition>): Array<[string, SeatOption]> {
  return Object.entries(options).filter((entry): entry is [string, SeatOption] => entry[1].type !== 'color');
}

// Reads the default as the platform's lobby does (ShufflewickPub resolveExclusiveDefaultSeat), so dev and live pick the same seat.
function defaultHolder(option: Exclusive, playerCount: number): number {
  if (option.default === 'last') return playerCount;
  const seat = option.default === '' ? NaN : Number(option.default);
  return Number.isInteger(seat) ? Math.min(Math.max(seat, 1), playerCount) : 1;
}

export function defaultSeatOptions(
  options: Record<string, PlayerOptionDefinition>,
  playerCount: number,
): Array<Record<string, unknown>> {
  const entries = seatOptionEntries(options);
  const personal = Object.fromEntries(entries.flatMap(([key, option]) => (option.type === 'exclusive' ? [] : [[key, option.default]])));
  const seats = Array.from({ length: playerCount }, () => ({ ...personal }) as Record<string, unknown>);
  for (const [key, option] of entries) {
    if (option.type === 'exclusive') seats[defaultHolder(option, playerCount) - 1][key] = option.choices[0].value;
  }
  return seats;
}

export function exclusiveSeats(
  options: Record<string, PlayerOptionDefinition>,
  seats: Array<Record<string, unknown>>,
): Record<string, number> {
  return Object.fromEntries(
    seatOptionEntries(options).flatMap(([key, option]) =>
      option.type === 'exclusive' ? [[key, seats.findIndex((seat) => seat[key] !== undefined) + 1]] : [],
    ),
  );
}

function numberRefusal(option: Extract<SeatOption, { type: 'number' }>, value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return `${option.label} must be a number, not ${JSON.stringify(value)}.`;
  const problem = numberBoundsProblem(option, value);
  return problem === undefined ? undefined : `${option.label} must be ${problem}, not ${value}.`;
}

function valueRefusal(option: SeatOption, value: unknown): string | undefined {
  if (option.type === 'number') return numberRefusal(option, value);
  if (option.type === 'boolean') {
    return typeof value === 'boolean' ? undefined : `${option.label} must be true or false, not ${JSON.stringify(value)}.`;
  }
  const values = option.choices.map((c) => c.value);
  return values.includes(value as string)
    ? undefined
    : `${option.label} is ${JSON.stringify(value)}, which is none of its choices (${values.join(', ')}).`;
}

function seatRefusal(options: Record<string, PlayerOptionDefinition>, values: unknown, seat: number): string | undefined {
  if (typeof values !== 'object' || values === null || Array.isArray(values)) {
    return `Seat ${seat}'s player options must be a set of option values, such as { "ready": true }.`;
  }
  const entries = seatOptionEntries(options);
  const missing = entries.find(([key, option]) => option.type !== 'exclusive' && !Object.hasOwn(values, key));
  if (missing) return `Seat ${seat} has no value for ${missing[1].label}. Give each seat a value for every player option.`;
  const declared = new Map(entries);
  for (const [key, value] of Object.entries(values)) {
    const option = declared.get(key);
    if (!option) {
      return `Seat ${seat}: "${key}" is not a player option of this game; its player options are ${[...declared.keys()].join(', ')}.`;
    }
    const refused = valueRefusal(option, value);
    if (refused !== undefined) return `Seat ${seat}: ${refused}`;
  }
  return undefined;
}

export function seatOptionsRefusal(
  options: Record<string, PlayerOptionDefinition>,
  table: unknown,
  playerCount: number,
): string | undefined {
  if (!Array.isArray(table) || table.length !== playerCount) {
    return `Send one set of player options for each of the ${playerCount} seats, in seat order.`;
  }
  for (const [index, values] of table.entries()) {
    const refused = seatRefusal(options, values, index + 1);
    if (refused !== undefined) return refused;
  }
  for (const [key, option] of seatOptionEntries(options)) {
    if (option.type !== 'exclusive') continue;
    const holders = table.flatMap((values: Record<string, unknown>, index) => (values[key] === undefined ? [] : [index + 1]));
    if (holders.length === 0) return `Give ${option.label} to one seat.`;
    if (holders.length > 1) return `${option.label} is given to seats ${holders.join(' and ')}; give it to one seat.`;
  }
  return undefined;
}

export const DEV_BOT_LEVEL = 'medium';

export interface StartSeat extends SeatSetup {
  name: string;
}

// colors goes to the engine only when every seat has one, since a partial list would misalign seats.
export function seatStartOptions(
  options: Record<string, PlayerOptionDefinition>,
  seats: StartSeat[],
  palette: readonly ColorChoice[],
): Record<string, unknown> {
  const playerOptions = seats.map((seat) => (seat.color === undefined ? { ...seat.playerOptions } : { ...seat.playerOptions, color: seat.color }));
  const colors = seats.map((seat) => seat.color);
  const labels = palette.length === 0 ? {} : { colorLabels: Object.fromEntries(palette.map((c) => [c.value, c.label])) };
  return {
    ...(colors.includes(undefined) ? {} : { colors, ...labels }),
    playerOptions,
    exclusiveSeats: exclusiveSeats(options, playerOptions),
    playerIsBot: seats.map((seat) => seat.isBot),
    // The seat's own fields go last, so a player option with the same key cannot replace them.
    playerConfigs: seats.map((seat, index) => ({ ...playerOptions[index], name: seat.name, isBot: seat.isBot, botLevel: seat.botLevel })),
  };
}

// The start options of a game seated as `seats`, each dealt a colour no other seat takes, as boardsmith dev starts it.
export function seatedStartOptions(
  playerOptions: Record<string, PlayerOptionDefinition> & { color: ColorOptionDefinition },
  seats: SeatSetup[],
  gameOptions: Record<string, unknown>,
): { playerCount: number } & Record<string, unknown> {
  const palette = playerOptions.color.choices;
  const colors = dealSeatColors(seats.map((seat) => seat.color), palette.map((c) => c.value));
  return {
    ...gameOptions,
    playerCount: seats.length,
    ...seatStartOptions(
      playerOptions,
      seats.map((seat, index) => ({ ...seat, color: colors[index], botLevel: seat.botLevel ?? DEV_BOT_LEVEL, name: seatDisplayName(index + 1) })),
      palette,
    ),
  };
}

function singleHumanStartOptions(
  gameDefinition: Pick<GameDefinition, 'playerOptions' | 'colorPalette'>,
  config: { gameOptions?: unknown; playerOptions?: unknown; colorPalette?: unknown },
  minPlayers: number,
  humanSeat: number,
): { playerCount: number } & Record<string, unknown> {
  const playerOptions = resolveDevPlayerOptions(gameDefinition, config);
  const seats = defaultSeatOptions(playerOptions, minPlayers).map((values, index) => ({
    playerOptions: values,
    isBot: index + 1 !== humanSeat,
  }));
  return seatedStartOptions(playerOptions, seats, selectDesignerGameOptions(parseGameOptionList(config.gameOptions), {}));
}

// A tutorial seats the fewest players the game takes, as `boardsmith dev --tutorial` does, with the bot at every seat but the learner's.
export function tutorialStartOptions(
  gameDefinition: Pick<GameDefinition, 'playerOptions' | 'colorPalette' | 'minPlayers'> & { tutorial: { learnerSeat: number } },
  config: { gameOptions?: unknown; playerOptions?: unknown; colorPalette?: unknown },
): { playerCount: number } & Record<string, unknown> {
  const { minPlayers } = gameDefinition;
  if (minPlayers === undefined) {
    throw new Error('This game declares no minPlayers, so its tutorial cannot be seated. Declare minPlayers in your gameDefinition.');
  }
  const { learnerSeat } = gameDefinition.tutorial;
  if (learnerSeat > minPlayers) {
    throw new Error(
      `This game's tutorial is for seat ${learnerSeat}, but a tutorial seats ${minPlayers} players, the fewest the game takes. ` +
        `Set the tutorial's learnerSeat to a seat from 1 to ${minPlayers}.`,
    );
  }
  return singleHumanStartOptions(gameDefinition, config, minPlayers, learnerSeat);
}

// A browser-side solo run seats the fewest players the game takes, with the human at seat 1 and bots in any remaining seats.
export function soloStartOptions(
  gameDefinition: Pick<GameDefinition, 'playerOptions' | 'colorPalette' | 'minPlayers'>,
  config: { gameOptions?: unknown; playerOptions?: unknown; colorPalette?: unknown },
): { playerCount: number } & Record<string, unknown> {
  const { minPlayers } = gameDefinition;
  if (minPlayers === undefined) {
    throw new Error('This game declares no minPlayers, so a solo run cannot be seated. Declare minPlayers in your gameDefinition.');
  }
  return singleHumanStartOptions(gameDefinition, config, minPlayers, 1);
}

export interface SeatSetup {
  playerOptions: Record<string, unknown>;
  color?: string;
  isBot: boolean;
  botLevel?: string;
}

const PRESET_SEAT_FIELDS = ['color', 'isBot', 'botLevel', 'playerOptions'];

function presetSeatRefusal(seat: Record<string, unknown>, n: number, palette: readonly string[]): string | undefined {
  const field = Object.keys(seat).find((key) => !PRESET_SEAT_FIELDS.includes(key));
  if (field !== undefined) {
    return (
      `seat ${n} sets "${field}", which a preset seat does not take. A seat takes ${PRESET_SEAT_FIELDS.slice(0, -1).join(', ')} ` +
      `and playerOptions, and a player option goes in playerOptions, e.g. { playerOptions: { ${JSON.stringify(field)}: ... } }.`
    );
  }
  if (seat.color !== undefined && !palette.includes(seat.color as string)) {
    return `seat ${n}'s color ${JSON.stringify(seat.color)} is not in the game's colorPalette (${palette.join(', ')}).`;
  }
  if (seat.isBot !== undefined && typeof seat.isBot !== 'boolean') return `seat ${n}'s isBot must be true or false.`;
  if (seat.botLevel === undefined) return undefined;
  if (seat.isBot !== true) return `seat ${n} sets a botLevel but is not a bot. Give it isBot: true, or remove its botLevel.`;
  try {
    parseBotLevel(seat.botLevel as string);
  } catch (err) {
    return `seat ${n}: ${(err as Error).message}`;
  }
  return undefined;
}

export function presetSeatSetup(
  preset: GamePreset,
  options: Record<string, PlayerOptionDefinition>,
  palette: readonly string[],
): SeatSetup[] | undefined {
  const seats = preset.players as Array<Record<string, unknown>> | undefined;
  if (!seats?.length) return undefined;
  const refuse = (reason: string) => new Error(`This game's preset "${preset.name}" cannot be used: ${reason} Correct the preset.`);
  seats.forEach((seat, index) => {
    const refused = presetSeatRefusal(seat, index + 1, palette);
    if (refused !== undefined) throw refuse(refused);
  });
  // A seat that names no colour is dealt one no seat takes (dealSeatColors), so only named colours can collide.
  const colors = seats.map((seat) => seat.color as string | undefined);
  const twin = colors.findIndex((color, index) => color !== undefined && colors.indexOf(color) !== index);
  if (twin !== -1) {
    throw refuse(`seats ${colors.indexOf(colors[twin]) + 1} and ${twin + 1} both take the color ${colors[twin]}; give each seat its own.`);
  }
  const given = seats.map((seat) => (seat.playerOptions ?? {}) as Record<string, unknown>);
  const set = new Set(given.flatMap((values) => Object.keys(values)));
  const table = defaultSeatOptions(options, seats.length).map((defaults, index) => {
    const values = Object.fromEntries(Object.entries(defaults).filter(([key]) => options[key]?.type !== 'exclusive' || !set.has(key)));
    return { ...values, ...given[index] };
  });
  const refused = seatOptionsRefusal(options, table, seats.length);
  if (refused !== undefined) throw refuse(refused);
  return seats.map((seat, index) => ({
    playerOptions: table[index],
    ...(seat.color === undefined ? {} : { color: seat.color as string }),
    isBot: seat.isBot === true,
    ...(seat.botLevel === undefined ? {} : { botLevel: seat.botLevel as string }),
  }));
}

export function resolveColorOption(
  gameDefinition: Pick<GameDefinition, 'playerOptions' | 'colorPalette'>,
  config: { colorPalette?: unknown },
): ColorOptionDefinition {
  const option = createColorOption();
  if (config.colorPalette !== undefined) option.choices = paletteChoices(config.colorPalette);
  const source = config.colorPalette !== undefined ? 'boardsmith.json\'s "colorPalette"' : 'the engine\'s default palette';
  for (const [where, palette] of Object.entries(codeColorPalettes(gameDefinition))) {
    if (palette && !samePalette(palette, option.choices)) {
      throw new Error(
        `Your gameDefinition declares ${where} in code, but the live lobby uses ${source} ` +
          `(${option.choices.map((c) => c.label).join(', ')}), so dev would show colours players never get. ` +
          `Declare the palette in boardsmith.json's "colorPalette", or remove ${where} from your gameDefinition.`,
      );
    }
  }
  return option;
}

export function resolveDevPlayerOptions(
  gameDefinition: Pick<GameDefinition, 'playerOptions' | 'colorPalette'>,
  config: { playerOptions?: unknown; colorPalette?: unknown },
): Record<string, PlayerOptionDefinition> & { color: ColorOptionDefinition } {
  return {
    ...mergePlayerOptions(gameDefinition.playerOptions, config.playerOptions),
    color: resolveColorOption(gameDefinition, config),
  };
}

function codeColorPalettes(gameDefinition: Pick<GameDefinition, 'playerOptions' | 'colorPalette'>) {
  const declared = gameDefinition.playerOptions?.color;
  const choices = declared?.type === 'color' ? declared.choices : undefined;
  return { 'playerOptions.color': declared && (choices ?? []), colorPalette: gameDefinition.colorPalette?.map(({ hex, label }) => ({ value: hex, label })) };
}

function samePalette(a: ColorChoice[], b: ColorChoice[]): boolean {
  return (
    a.length === b.length &&
    // A code palette in another shape (an untyped game) differs rather than crashing.
    a.every((c, i) => typeof c.value === 'string' && c.value.toLowerCase() === b[i]!.value.toLowerCase() && c.label === b[i]!.label)
  );
}
