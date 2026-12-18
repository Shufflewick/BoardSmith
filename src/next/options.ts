import type { Json } from './state.js';

/** A choice a table makes before the game starts, shown in the lobby with its label. */
export type GameOption =
  | { readonly type: 'number'; readonly label: string; readonly default: number; readonly min?: number; readonly max?: number; readonly step?: number }
  | { readonly type: 'boolean'; readonly label: string; readonly default: boolean }
  | { readonly type: 'select'; readonly label: string; readonly default: string; readonly choices: readonly { readonly value: string; readonly label: string }[] };

export type GameOptions = Readonly<Record<string, GameOption>>;

type OptionValue<O> = O extends { readonly type: 'number' } ? number : O extends { readonly type: 'boolean' } ? boolean : O extends { readonly choices: readonly { readonly value: infer V }[] } ? V : never;

/** The values setup reads, one per declared option. */
export type OptionValues<O> = { readonly [K in keyof O]: OptionValue<O[K]> };

function takes(option: GameOption): string {
  if (option.type === 'boolean') return 'true or false';
  if (option.type === 'select') return `one of ${option.choices.map(({ value }) => JSON.stringify(value)).join(', ')}`;
  const { min = -Infinity, max = Infinity, step } = option;
  const range = Number.isFinite(min) || Number.isFinite(max) ? ` from ${min} to ${max}` : '';
  return `a number${range}${step === undefined ? '' : ` in steps of ${step}`}`;
}

function accepts(option: GameOption, chosen: unknown): boolean {
  if (option.type === 'boolean') return typeof chosen === 'boolean';
  if (option.type === 'select') return option.choices.some(({ value }) => value === chosen);
  if (typeof chosen !== 'number' || !Number.isFinite(chosen)) return false;
  const { min = -Infinity, max = Infinity, step } = option;
  return chosen >= min && chosen <= max && (step === undefined || Number.isInteger((chosen - (Number.isFinite(min) ? min : 0)) / step));
}

/** Refuses a declaration no lobby could offer, when the game is declared. */
export function checkOptions(options: GameOptions): void {
  for (const [name, option] of Object.entries(options)) {
    if (typeof option.label !== 'string' || option.label.trim() === '') throw new Error(`The option ${name} has no label. Give it the label a player sees.`);
    if (option.type === 'select' && option.choices.length === 0) throw new Error(`The option ${name} has no choices. Give it a list of { value, label }.`);
    if (!accepts(option, option.default)) throw new Error(`The option ${name} has default ${JSON.stringify(option.default)}, which it does not take: it takes ${takes(option)}.`);
  }
}

/** The options a table plays with: each chosen one checked against its declaration, the rest at their defaults. */
export function chooseOptions(game: string, options: GameOptions, chosen: Readonly<Record<string, Json>>): Readonly<Record<string, Json>> {
  const stray = Object.keys(chosen).find((name) => !Object.hasOwn(options, name));
  if (stray !== undefined) {
    const names = Object.keys(options);
    throw new Error(`${game} has no option named ${stray}. ${names.length === 0 ? 'It has no options.' : `Its options are ${names.join(', ')}.`}`);
  }
  return Object.fromEntries(
    Object.entries(options).map(([name, option]) => {
      if (!Object.hasOwn(chosen, name)) return [name, option.default];
      if (!accepts(option, chosen[name])) throw new Error(`The option ${name} takes ${takes(option)}, not ${JSON.stringify(chosen[name])}.`);
      return [name, chosen[name]];
    }),
  );
}
