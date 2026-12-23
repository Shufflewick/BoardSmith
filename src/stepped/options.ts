import type { Json } from './state.js';

type Choices = readonly { readonly value: string; readonly label: string }[];

type NumberOption = { readonly type: 'number'; readonly label: string; readonly default: number; readonly min?: number; readonly max?: number; readonly step?: number };
type BooleanOption = { readonly type: 'boolean'; readonly label: string; readonly default: boolean };
type SelectOption = { readonly type: 'select'; readonly label: string; readonly default: string; readonly exclusive?: false; readonly choices: Choices };

/** A choice a table makes before the game starts, shown in the lobby with its label. A `seat` option names the one seat that holds a role, from 1. */
export type GameOption = NumberOption | BooleanOption | Omit<SelectOption, 'exclusive'> | { readonly type: 'seat'; readonly label: string; readonly default: 'first' | 'last' };

export type GameOptions = Readonly<Record<string, GameOption>>;

/** A choice each seat makes for itself before the game starts, such as a faction. An exclusive one is a faction no two seats share, which a seat that does not pick is given. */
export type SeatOption = NumberOption | BooleanOption | SelectOption | { readonly type: 'select'; readonly label: string; readonly exclusive: true; readonly default?: undefined; readonly choices: Choices };

export type SeatOptions = Readonly<Record<string, SeatOption>>;

type AnyOption = GameOption | SeatOption;

type OptionValue<O> = O extends { readonly type: 'number' | 'seat' } ? number : O extends { readonly type: 'boolean' } ? boolean : O extends { readonly choices: readonly { readonly value: infer V }[] } ? V : never;

/** The values setup reads, one per declared option. */
export type OptionValues<O> = { readonly [K in keyof O]: OptionValue<O[K]> };

/** Each seat's values, keyed by seat from 1, one per declared seat option. */
export type SeatOptionValues<S> = Readonly<Record<number, OptionValues<S>>>;

/** The seat options a table picked, by seat from 1; each one left out plays at its default. */
export type SeatPicks = Readonly<Record<number, Readonly<Record<string, Json>>>>;

function takes(option: AnyOption, seats: number): string {
  if (option.type === 'boolean') return 'true or false';
  if (option.type === 'seat') return `a seat from 1 to ${seats}`;
  if (option.type === 'select') return `one of ${option.choices.map(({ value }) => JSON.stringify(value)).join(', ')}`;
  const { min = -Infinity, max = Infinity, step } = option;
  const range = Number.isFinite(min) || Number.isFinite(max) ? ` from ${min} to ${max}` : '';
  return `a number${range}${step === undefined ? '' : ` in steps of ${step}`}`;
}

const isExclusive = (option: AnyOption): boolean => 'exclusive' in option && option.exclusive === true;

const isSeat = (chosen: unknown, seats: number): boolean => Number.isInteger(chosen) && (chosen as number) >= 1 && (chosen as number) <= seats;

function accepts(option: AnyOption, chosen: unknown, seats: number): boolean {
  if (option.type === 'boolean') return typeof chosen === 'boolean';
  if (option.type === 'seat') return isSeat(chosen, seats);
  if (option.type === 'select') return option.choices.some(({ value }) => value === chosen);
  return typeof chosen === 'number' && acceptsNumber(option, chosen);
}

function acceptsNumber(option: NumberOption, chosen: number): boolean {
  if (!Number.isFinite(chosen)) return false;
  const { min = -Infinity, max = Infinity, step } = option;
  const steps = step === undefined ? 0 : (chosen - (Number.isFinite(min) ? min : 0)) / step;
  // Within a rounding error, so a step of 0.1 takes 0.3.
  return chosen >= min && chosen <= max && Math.abs(steps - Math.round(steps)) < 1e-9;
}

export function seatDefault(option: Extract<GameOption, { readonly type: 'seat' }>, seats: number): number {
  return option.default === 'first' ? 1 : seats;
}

// What the option takes as its default, when its default is not one of them; an exclusive option has none.
function badDefault(option: AnyOption): string | undefined {
  if (option.type === 'seat') return option.default === 'first' || option.default === 'last' ? undefined : '"first" or "last"';
  return isExclusive(option) || accepts(option, option.default, 0) ? undefined : takes(option, 0);
}

function checkOption(kind: string, name: string, option: AnyOption): void {
  if (typeof option.label !== 'string' || option.label.trim() === '') throw new Error(`The ${kind} ${name} has no label. Give it the label a player sees.`);
  if (option.type === 'select' && option.choices.length === 0) throw new Error(`The ${kind} ${name} has no choices. Give it a list of { value, label }.`);
  const wanted = badDefault(option);
  if (wanted !== undefined) throw new Error(`The ${kind} ${name} has default ${JSON.stringify(option.default)}, which it does not take: it takes ${wanted}.`);
}

// Refused when the game is declared, so no lobby is offered an option it cannot show.
export function checkOptions(options: GameOptions): void {
  for (const [name, option] of Object.entries(options)) {
    if (isExclusive(option)) throw new Error(`The option ${name} is exclusive, which only an option each seat chooses can be. Declare it in seatOptions.`);
    checkOption('option', name, option);
  }
}

// An exclusive option gives every seat its own choice, so it needs one for the most seats the game takes.
export function checkSeatOptions(game: string, options: SeatOptions, most: number): void {
  for (const [name, option] of Object.entries(options)) {
    if ((option as AnyOption).type === 'seat') throw new Error(`The seat option ${name} is a seat, which names one seat for the whole table. Declare it in options.`);
    checkOption('seat option', name, option);
    if (option.type !== 'select' || option.exclusive !== true) continue;
    if (option.default !== undefined) throw new Error(`The seat option ${name} is exclusive, so it takes no default: each seat without a pick is given the next unused choice. Leave default out.`);
    const values = option.choices.map(({ value }) => value);
    const twice = values.find((value, index) => values.indexOf(value) !== index);
    if (twice !== undefined) throw new Error(`The seat option ${name} has the choice ${JSON.stringify(twice)} twice. Give each choice its own value.`);
    if (values.length < most) throw new Error(`The seat option ${name} is exclusive, so it needs a choice for each of the ${most} seats ${game} takes at most, and it has ${values.length}.`);
  }
}

export function chooseOptions(game: string, options: GameOptions, chosen: Readonly<Record<string, Json>>, seats: number): Readonly<Record<string, Json>> {
  const stray = Object.keys(chosen).find((name) => !Object.hasOwn(options, name));
  if (stray !== undefined) {
    const names = Object.keys(options);
    throw new Error(`${game} has no option named ${stray}. ${names.length === 0 ? 'It has no options.' : `Its options are ${names.join(', ')}.`}`);
  }
  return Object.fromEntries(
    Object.entries(options).map(([name, option]) => {
      if (!Object.hasOwn(chosen, name)) return [name, option.type === 'seat' ? seatDefault(option, seats) : option.default];
      const value = chosen[name];
      if (value === undefined || !accepts(option, value, seats)) throw new Error(`The option ${name} takes ${takes(option, seats)}, not ${JSON.stringify(value)}.`);
      return [name, value];
    }),
  );
}

function checkPicks(game: string, options: SeatOptions, chosen: SeatPicks, seats: number): void {
  for (const [seat, picks] of Object.entries(chosen)) {
    const named = Object.keys(picks);
    if (!/^[1-9]\d*$/.test(seat) || !isSeat(Number(seat), seats)) throw new Error(`Seat ${seat} picks ${named.join(', ') || 'nothing'}, but ${game} is started with ${seats} seats. Pick only for seats 1 to ${seats}.`);
    const stray = named.find((name) => !Object.hasOwn(options, name));
    if (stray !== undefined) {
      const names = Object.keys(options);
      throw new Error(`Seat ${seat} picks ${stray}, which is not a seat option of ${game}. ${names.length === 0 ? 'It has no seat options.' : `Its seat options are ${names.join(', ')}.`}`);
    }
    const bad = named.find((name) => !accepts(options[name]!, picks[name], seats));
    if (bad !== undefined) throw new Error(`Seat ${seat} picks ${JSON.stringify(picks[bad])} for the seat option ${bad}, which takes ${takes(options[bad]!, seats)}.`);
  }
}

// Explicit picks are reserved first, so a seat that picks is never given another's choice.
function dealExclusive(name: string, choices: Choices, picked: readonly (Json | undefined)[]): Json[] {
  const holders = new Map<Json, number>();
  picked.forEach((value, index) => {
    if (value === undefined) return;
    const holder = holders.get(value);
    if (holder !== undefined) throw new Error(`Seats ${holder} and ${index + 1} both pick ${JSON.stringify(value)} for the seat option ${name}, which no two seats share. Give each seat its own.`);
    holders.set(value, index + 1);
  });
  const unused = choices.map(({ value }) => value).filter((value) => !holders.has(value));
  return picked.map((value) => value ?? unused.shift()!);
}

export function chooseSeatOptions(game: string, options: SeatOptions, chosen: SeatPicks, seats: number): SeatPicks {
  checkPicks(game, options, chosen, seats);
  const all = Array.from({ length: seats }, (_, i) => i + 1);
  const columns = Object.entries(options).map(([name, option]) => {
    const picked = all.map((seat) => (Object.hasOwn(chosen[seat] ?? {}, name) ? chosen[seat]![name] : undefined));
    return [name, option.type === 'select' && option.exclusive === true ? dealExclusive(name, option.choices, picked) : picked.map((value) => value ?? option.default)] as const;
  });
  return Object.fromEntries(all.map((seat, index) => [seat, Object.fromEntries(columns.map(([name, values]) => [name, values[index]!]))]));
}
