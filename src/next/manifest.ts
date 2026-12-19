import { firstTurnTipProblem } from '../session/first-turn-tip.js';
import { checkOptions, type GameOption, type GameOptions } from './options.js';

/** What a boardsmith/next manifest carries that BoardSmith writes from the rules and the building engine; a host checks the rest itself. */
export interface NextManifest {
  readonly displayName: string;
  readonly playerCount: { readonly min: number; readonly max: number };
  readonly gameOptions?: readonly ({ readonly id: string } & GameOption)[];
  readonly firstTurnTip?: string;
  readonly engineRevision: number;
  readonly rulesWire: number;
}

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

function parseOption(option: Record<string, unknown>, name: string): GameOption {
  const { type, label, default: fallback } = option;
  if (typeof label !== 'string') refuse(`The option ${name} has no label.`);
  if (type === 'boolean') return { type, label, default: fallback as boolean };
  if (type === 'number') return { type, label, default: fallback as number, ...optional(option, name, 'min'), ...optional(option, name, 'max'), ...optional(option, name, 'step') };
  if (type !== 'select') refuse(`The option ${name} has type ${JSON.stringify(type)}; an option is a "number", "boolean" or "select".`);
  if (!Array.isArray(option.choices)) refuse(`The option ${name} has no list of choices.`);
  const choices = option.choices.map((choice: unknown) => {
    if (!isObject(choice) || typeof choice.value !== 'string' || typeof choice.label !== 'string') refuse(`The option ${name} has a choice with no value and label.`);
    return { value: choice.value, label: choice.label };
  });
  return { type, label, default: fallback as string, choices };
}

function parseGameOptions(list: unknown): NextManifest['gameOptions'] {
  if (!Array.isArray(list)) refuse(`The manifest's "gameOptions" must be a list, got ${JSON.stringify(list)}.`);
  // No prototype, so an option named __proto__ is kept and checked like any other.
  const options: Record<string, GameOption> = Object.create(null);
  list.forEach((entry: unknown, index) => {
    const id = isObject(entry) ? entry.id : undefined;
    if (typeof id !== 'string' || id === '') refuse(`The manifest's game option ${index + 1} has no "id".`);
    if (Object.hasOwn(options, id)) refuse(`The manifest names the option ${id} twice.`);
    options[id] = parseOption(entry as Record<string, unknown>, id);
  });
  try {
    checkOptions(options as GameOptions);
  } catch (error) {
    refuse((error as Error).message);
  }
  return Object.entries(options).map(([id, option]) => ({ id, ...option }));
}

function parsePlayerCount(playerCount: unknown): NextManifest['playerCount'] {
  if (!isObject(playerCount) || !isWhole(playerCount.min, 1) || !isWhole(playerCount.max, playerCount.min)) {
    refuse(`The manifest's "playerCount" must be whole numbers with 1 <= min <= max, got ${JSON.stringify(playerCount)}.`);
  }
  return { min: playerCount.min, max: playerCount.max };
}

// A host checks an uploaded manifest with this, so the fields BoardSmith writes are checked by the code that writes them.
export function parseNextManifest(raw: unknown): NextManifest {
  if (!isObject(raw)) refuse('The manifest must be an object.');
  const { displayName, playerCount, gameOptions, firstTurnTip, engineRevision, rulesWire } = raw;
  if (typeof displayName !== 'string' || displayName.trim() === '') refuse(`The manifest's "displayName" must be the game's name, got ${JSON.stringify(displayName)}.`);
  if (!isWhole(engineRevision, 0)) refuse(`The manifest's "engineRevision" must be a whole number, got ${JSON.stringify(engineRevision)}.`);
  if (!isWhole(rulesWire, 1)) refuse(`The manifest's "rulesWire" must be a whole number of at least 1, got ${JSON.stringify(rulesWire)}.`);
  const tipProblem = firstTurnTipProblem(firstTurnTip, 'The manifest\'s');
  if (tipProblem !== undefined) refuse(tipProblem);
  return {
    displayName,
    playerCount: parsePlayerCount(playerCount),
    ...(gameOptions === undefined ? {} : { gameOptions: parseGameOptions(gameOptions) }),
    ...(typeof firstTurnTip === 'string' ? { firstTurnTip } : {}),
    engineRevision,
    rulesWire,
  };
}
