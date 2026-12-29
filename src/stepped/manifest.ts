import { checkOptions, checkSeatOptions, type GameOption, type GameOptions, type SeatOption, type SeatOptions } from './options.js';

/** What a boardsmith/stepped manifest carries that BoardSmith writes from the rules and the building engine; a host checks the rest itself. */
export type SteppedManifest = {
  readonly displayName: string;
  readonly firstTurnTip?: string;
  /** Set when the rules define a bot, so a host offers bot seats without running game code. */
  readonly bot?: true;
  /** Set on a table whose rules declare carry, so a host knows it is a campaign and asks what each sitting leaves the next. A world never has it. */
  readonly carry?: true;
  readonly engineRevision: number;
  readonly rulesWire: number;
} & Seating;

export type SeatColour = { readonly id: string; readonly label: string; readonly hex: string };

/** How the platform seats a game: a table by its seat range and options, a world up to its seats. */
export type Seating =
  | {
      readonly backend: 'table';
      readonly playerCount: { readonly min: number; readonly max: number };
      readonly gameOptions?: readonly ({ readonly id: string } & GameOption)[];
      /** The options each seat chooses for itself, which a host starts the game with through setupSeated. */
      readonly seatOptions?: readonly ({ readonly id: string } & SeatOption)[];
      /** The colours a lobby offers each seat; the host sends each seat's choice to the board as `--bsg-seat-N`. The rules never see it. */
      readonly colorPalette?: readonly SeatColour[];
    }
  | {
      /** A persistent world, declared with `worldRulesFor(schema).world`: it seats up to `world.maxPlayers` and has no options. */
      readonly backend: 'world';
      readonly world: { readonly maxPlayers: number };
    };

const REBUILD = 'Rebuild the game with `boardsmith build`, which writes the manifest.';

function refuse(problem: string): never {
  throw new Error(`${problem} ${REBUILD}`);
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isWhole = (value: unknown, least: number): value is number => Number.isInteger(value) && (value as number) >= least;

function optional(option: Record<string, unknown>, name: string, key: 'min' | 'max' | 'step'): { [K in typeof key]?: number } {
  const found = option[key];
  if (found === undefined) return {};
  if (typeof found !== 'number' || !Number.isFinite(found)) refuse(`The option ${name} has ${key} ${JSON.stringify(found)}, which is not a number.`);
  return { [key]: found };
}

// The type is only read here; checkOptions and checkSeatOptions refuse a kind the list may not hold, with the reason.
function parseOption(option: Record<string, unknown>, name: string): GameOption | SeatOption {
  const { type, label, default: fallback } = option;
  if (typeof label !== 'string') refuse(`The option ${name} has no label.`);
  if (type === 'boolean') return { type, label, default: fallback as boolean };
  if (type === 'number') return { type, label, default: fallback as number, ...optional(option, name, 'min'), ...optional(option, name, 'max'), ...optional(option, name, 'step') };
  if (type === 'seat') return { type, label, default: fallback as 'first' | 'last' };
  if (type !== 'select') refuse(`The option ${name} has type ${JSON.stringify(type)}; an option is a "number", "boolean", "select" or "seat".`);
  return parseSelect(option, name, label);
}

function parseSelect(option: Record<string, unknown>, name: string, label: string): GameOption | SeatOption {
  const { default: fallback } = option;
  if (!Array.isArray(option.choices)) refuse(`The option ${name} has no list of choices.`);
  const choices = option.choices.map((choice: unknown) => {
    if (!isObject(choice) || typeof choice.value !== 'string' || typeof choice.label !== 'string') refuse(`The option ${name} has a choice with no value and label.`);
    return { value: choice.value, label: choice.label };
  });
  if (option.exclusive !== undefined && typeof option.exclusive !== 'boolean') refuse(`The option ${name} has exclusive ${JSON.stringify(option.exclusive)}, which is not true or false.`);
  // A default is kept for checkSeatOptions to refuse, as an exclusive option takes none.
  if (option.exclusive === true) return { type: 'select', label, exclusive: true, ...(Object.hasOwn(option, 'default') ? { default: fallback as undefined } : {}), choices };
  return { type: 'select', label, default: fallback as string, choices };
}

function parseOptionList<O>(list: unknown, key: 'gameOptions' | 'seatOptions', check: (options: Record<string, O>) => void): ({ readonly id: string } & O)[] {
  const [entry, kind] = key === 'gameOptions' ? ['game option', 'option'] : ['seat option', 'seat option'];
  if (!Array.isArray(list)) refuse(`The manifest's "${key}" must be a list, got ${JSON.stringify(list)}.`);
  // No prototype, so an option named __proto__ is kept and checked like any other.
  const options: Record<string, O> = Object.create(null);
  list.forEach((listed: unknown, index) => {
    const id = isObject(listed) ? listed.id : undefined;
    if (typeof id !== 'string' || id === '') refuse(`The manifest's ${entry} ${index + 1} has no "id".`);
    if (Object.hasOwn(options, id)) refuse(`The manifest names the ${kind} ${id} twice.`);
    options[id] = parseOption(listed as Record<string, unknown>, id) as O;
  });
  try {
    check(options);
  } catch (error) {
    refuse((error as Error).message);
  }
  return Object.entries(options).map(([id, option]) => ({ id, ...option }));
}

const SEATED_WIRE = 13;

// A host on an older wire calls only setup and setupCarried, which deal every seat its defaults and cannot start a chosen seat.
function refuseUnseated(rulesWire: number, gameOptions: readonly ({ readonly id: string } & GameOption)[] | undefined, seatOptions: unknown): void {
  if (rulesWire >= SEATED_WIRE) return;
  const later = `which a host starts only through setupSeated, from rules wire ${SEATED_WIRE}; it says rules wire ${rulesWire}.`;
  if (seatOptions !== undefined) refuse(`The manifest has "seatOptions", ${later}`);
  const seat = gameOptions?.find((option) => option.type === 'seat');
  if (seat !== undefined) refuse(`The manifest has the seat option ${seat.id}, ${later}`);
}

function parsePlayerCount(playerCount: unknown): { min: number; max: number } {
  if (!isObject(playerCount) || !isWhole(playerCount.min, 1) || !isWhole(playerCount.max, playerCount.min)) {
    refuse(`The manifest's "playerCount" must be whole numbers with 1 <= min <= max, got ${JSON.stringify(playerCount)}.`);
  }
  return { min: playerCount.min, max: playerCount.max };
}

const HEX = /^#[0-9a-fA-F]{6}$/;
const colours = (count: number): string => `${count} colour${count === 1 ? '' : 's'}`;

function parseColour(entry: unknown, index: number, field: string): SeatColour {
  if (!isObject(entry)) throw new Error(`${field} colour ${index + 1} must be an object { "id", "label", "hex" }, got ${JSON.stringify(entry)}.`);
  const id = typeof entry.id === 'string' ? entry.id.trim() : '';
  const label = typeof entry.label === 'string' ? entry.label.trim() : '';
  const { hex } = entry;
  if (id === '') throw new Error(`${field} colour ${index + 1} has no "id".`);
  if (label === '') throw new Error(`${field} colour ${id} has no "label".`);
  if (typeof hex !== 'string' || !HEX.test(hex)) throw new Error(`${field} colour ${id} has hex ${JSON.stringify(hex)}; a hex is # and six hex digits, such as "#6f9e74".`);
  return { id, label, hex };
}

// Throws a message starting with `source`, so boardsmith.json and an uploaded manifest are held to one rule, the platform's own.
export function parseColorPalette(value: unknown, seats: number, source: string): readonly SeatColour[] {
  const field = `${source} "colorPalette"`;
  if (!Array.isArray(value)) throw new Error(`${field} must be a list of colours, each { "id", "label", "hex" }, got ${JSON.stringify(value)}.`);
  if (value.length < seats) throw new Error(`${field} has ${colours(value.length)}, but the game seats up to ${seats} players: give at least one colour per seat.`);
  const ids = new Set<string>();
  const hexes = new Map<string, string>();
  return value.map((entry: unknown, index) => {
    const colour = parseColour(entry, index, field);
    if (ids.has(colour.id)) throw new Error(`${field} names the colour ${colour.id} twice; give each colour its own id.`);
    const alike = hexes.get(colour.hex.toLowerCase());
    if (alike !== undefined) throw new Error(`${field} colours ${alike} and ${colour.id} are both ${colour.hex}; give each colour its own hex.`);
    ids.add(colour.id);
    hexes.set(colour.hex.toLowerCase(), colour.id);
    return colour;
  });
}

function palette(value: unknown, seats: number): { colorPalette?: readonly SeatColour[] } {
  if (value === undefined) return {};
  try {
    return { colorPalette: parseColorPalette(value, seats, 'The manifest\'s') };
  } catch (error) {
    refuse((error as Error).message);
  }
}

// What only a table or only a world carries, from the backend the manifest declares.
function seating(raw: Record<string, unknown>, rulesWire: number): Seating {
  const { backend, playerCount, gameOptions, seatOptions, world } = raw;
  if (backend === 'world') {
    for (const key of ['playerCount', 'gameOptions', 'seatOptions', 'colorPalette', 'carry'] as const) {
      if (raw[key] !== undefined) refuse(`A world carries no "${key}": it seats players as they arrive up to world.maxPlayers, has no options or seat colours, and its state already lasts.`);
    }
    const maxPlayers = isObject(world) ? world.maxPlayers : undefined;
    if (!isWhole(maxPlayers, 1)) refuse(`The manifest's "world.maxPlayers" must be a whole number of at least 1, got ${JSON.stringify(maxPlayers)}.`);
    return { backend, world: { maxPlayers } };
  }
  if (backend !== 'table') refuse(`The manifest's "backend" must be "table" or "world", got ${JSON.stringify(backend)}.`);
  if (world !== undefined) refuse('A table carries no "world": only a world declared with worldRulesFor(schema).world has one.');
  const seats = parsePlayerCount(playerCount);
  return { backend, playerCount: seats, ...tableOptions(gameOptions, seatOptions, seats.max, rulesWire), ...palette(raw.colorPalette, seats.max) };
}

function tableOptions(gameOptions: unknown, seatOptions: unknown, most: number, rulesWire: number): Pick<Extract<Seating, { backend: 'table' }>, 'gameOptions' | 'seatOptions'> {
  const table = gameOptions === undefined ? undefined : parseOptionList<GameOption>(gameOptions, 'gameOptions', (options) => checkOptions(options as GameOptions));
  refuseUnseated(rulesWire, table, seatOptions);
  return {
    ...(table === undefined ? {} : { gameOptions: table }),
    ...(seatOptions === undefined ? {} : { seatOptions: parseOptionList<SeatOption>(seatOptions, 'seatOptions', (options) => checkSeatOptions('The game', options as SeatOptions, most)) }),
  };
}

const flag = (raw: Record<string, unknown>, key: 'bot' | 'carry'): { [K in typeof key]?: true } => {
  const found = raw[key];
  if (found !== undefined && found !== true) refuse(`The manifest's "${key}" must be true or left out, got ${JSON.stringify(found)}.`);
  return found === true ? { [key]: true } : {};
};

export function firstTurnTipProblem(value: unknown, source: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim().length === 0) {
    return `${source} "firstTurnTip" must be a non-empty single-sentence string, got ${JSON.stringify(value)}.`;
  }
  if (/[\r\n]/.test(value)) {
    return `${source} "firstTurnTip" must be a single sentence on one line (no line breaks).`;
  }
  return undefined;
}

// What a manifest may leave out: a first-turn tip, and `bot` and `carry`, written only when the rules define them.
function optionalFields(raw: Record<string, unknown>): Pick<SteppedManifest, 'firstTurnTip' | 'bot' | 'carry'> {
  const { firstTurnTip } = raw;
  const tipProblem = firstTurnTipProblem(firstTurnTip, 'The manifest\'s');
  if (tipProblem !== undefined) refuse(tipProblem);
  return { ...(typeof firstTurnTip === 'string' ? { firstTurnTip } : {}), ...flag(raw, 'bot'), ...flag(raw, 'carry') };
}

// A host checks an uploaded manifest with this, so the fields BoardSmith writes are checked by the code that writes them.
export function parseSteppedManifest(raw: unknown): SteppedManifest {
  if (!isObject(raw)) refuse('The manifest must be an object.');
  const { displayName, engineRevision, rulesWire } = raw;
  if (typeof displayName !== 'string' || displayName.trim() === '') refuse(`The manifest's "displayName" must be the game's name, got ${JSON.stringify(displayName)}.`);
  if (!isWhole(engineRevision, 0)) refuse(`The manifest's "engineRevision" must be a whole number, got ${JSON.stringify(engineRevision)}.`);
  if (!isWhole(rulesWire, 1)) refuse(`The manifest's "rulesWire" must be a whole number of at least 1, got ${JSON.stringify(rulesWire)}.`);
  return {
    displayName,
    ...seating(raw, rulesWire),
    ...optionalFields(raw),
    engineRevision,
    rulesWire,
  };
}
