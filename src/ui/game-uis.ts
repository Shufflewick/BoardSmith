// devUI must branch on import.meta.env.DEV inline: Rollup drops that branch's import(), but a runtime flag ships every UI's chunk.
import { defineAsyncComponent, type Component } from 'vue';
import type { FormFactor } from './composables/useLayoutSize.js';

declare const DEFAULT_UI_BRAND: unique symbol;
declare const PHONE_UI_BRAND: unique symbol;

/** A UI a game can render. `component` is null when the UI was eliminated from this build. */
export interface GameUIEntry {
  readonly component: Component | null;
  /** True when this UI exists only under `boardsmith dev` and never ships. */
  readonly devOnly: boolean;
}

/** The one UI a production build renders. Structurally distinct so the compiler can count them. */
export interface DefaultGameUIEntry extends GameUIEntry {
  readonly devOnly: false;
  readonly [DEFAULT_UI_BRAND]: true;
}

/** The UI a production build renders at the compact size instead of the default. */
export interface PhoneGameUIEntry extends GameUIEntry {
  readonly devOnly: false;
  readonly phone: true;
  readonly [PHONE_UI_BRAND]: true;
}

type GameUILoader = () => Promise<{ default: Component }>;

/**
 * `C` unless it is a function. A loader is a valid Vue component type (a
 * functional component), so only this check stops `defaultUI(() => import(...))`.
 */
type NotAFunction<C> = C extends (...args: never[]) => unknown
  ? 'ERROR: defaultUI() and phoneUI() take the board component itself; import it statically'
  : C;

/** Keys of `T` whose entry is the default. A union — 0, 1, or many members. */
type DefaultKeys<T> = { [K in keyof T]: T[K] extends DefaultGameUIEntry ? K : never }[keyof T];

/** Keys of `T` whose entry is the phone UI. */
type PhoneKeys<T> = { [K in keyof T]: T[K] extends PhoneGameUIEntry ? K : never }[keyof T];

/** True when `T` is a union of two or more members. */
type IsUnion<T, U = T> = T extends unknown ? ([U] extends [T] ? false : true) : never;

/**
 * Resolves to `T` when exactly one entry is a `defaultUI()`, and to an error
 * string otherwise. Intersecting the parameter with this makes a bad registry
 * unassignable, and TypeScript prints the error text as part of the message.
 */
type ExactlyOneDefault<T> =
  [DefaultKeys<T>] extends [never]
    ? 'ERROR: exactly one UI must be defaultUI() — none of these are'
    : IsUnion<DefaultKeys<T>> extends true
      ? 'ERROR: only one UI may be defaultUI() — mark the others devUI()'
      : T;

/** Resolves to `T` when at most one entry is a `phoneUI()`, and to an error string otherwise. */
type AtMostOnePhone<T> =
  [PhoneKeys<T>] extends [never]
    ? T
    : IsUnion<PhoneKeys<T>> extends true
      ? 'ERROR: only one UI may be phoneUI() — mark the others devUI()'
      : T;

/** A resolved registry: every declared UI, plus which one is the default. */
export interface GameUIRegistry {
  /** Declared order is preserved — it orders the dev UI-switcher after the default. */
  readonly names: readonly string[];
  readonly defaultName: string;
  /** The UI shipped for the compact size, or null when the default renders at every size. */
  readonly phoneName: string | null;
  readonly entries: Readonly<Record<string, GameUIEntry>>;
}

/**
 * The UI a production build renders. Always shipped.
 *
 * Exactly one entry per game must use this; `defineGameUIs` will not compile
 * otherwise.
 *
 * Takes the component itself, NOT a loader — so import it statically:
 *
 * ```ts
 * import HeirloomTable from './heirloom/HeirloomTable.vue';
 * export default defineGameUIs({ HeirloomTable: defaultUI(HeirloomTable), ... });
 * ```
 *
 * This is deliberate and it is the one asymmetry in this API. A lazily-loaded
 * default board can fail to arrive on its own — a dropped chunk request leaves
 * a player staring at a shell with no game in it, a failure mode that does not
 * exist when the board is part of the bundle that is already running. Splitting
 * the board buys nothing in package size (identical bytes, different files);
 * it only reorders paint. That is not worth a way for the game to half-load.
 *
 * A board with a genuinely heavy dependency should split THAT, inside itself —
 * `const scene = await import('./three/scene.js')` behind a loading state the
 * component owns. Then the board is always there to render the loading state,
 * which is the layering you want.
 *
 * `devUI()` is lazy because it must be: the dynamic import inside a folded
 * branch is what makes elimination possible, and a dev-only chunk failing is a
 * problem the author sees instantly.
 *
 * So a function is refused: at compile time by `NotAFunction`, and here for
 * untyped JS or a cast. That also refuses a bare functional component; wrap one
 * in `defineComponent`.
 */
export function defaultUI<C extends Component>(component: C & NotAFunction<C>): DefaultGameUIEntry {
  refuseLoader('defaultUI', component);
  return { component, devOnly: false } as DefaultGameUIEntry;
}

/**
 * The UI a production build renders at the compact (phone) size, in place of
 * the default. Optional: without one, the default renders at every size, so it
 * should be responsive. At most one entry may use this. It ships, so it takes
 * the component itself for the same reason `defaultUI()` does.
 */
export function phoneUI<C extends Component>(component: C & NotAFunction<C>): PhoneGameUIEntry {
  refuseLoader('phoneUI', component);
  return { component, devOnly: false, phone: true } as PhoneGameUIEntry;
}

function refuseLoader(marker: 'defaultUI' | 'phoneUI', component: Component): void {
  if (typeof component !== 'function') return;
  throw new Error(
    `${marker}() takes the board component itself, not a function. `
    + `Import the board statically (\`import Board from './Board.vue'\`) and pass \`${marker}(Board)\`; `
    + 'a lazy shipped board can fail to load and leave players with no game.',
  );
}

/**
 * A UI available only in `boardsmith dev` — an old board kept for comparison,
 * a debug view. (The table shell adds the auto-UI itself; see `withDevAutoUI`.) Eliminated wholesale from production builds.
 *
 * The ternary below is load-bearing and must stay inline: `import.meta.env.DEV`
 * is a literal Vite substitution, so the production branch folds away and takes
 * the caller's `import()` with it. Do not hoist it, do not make it a variable,
 * and do not replace it with a runtime flag.
 */
export function devUI(loader: GameUILoader): GameUIEntry {
  return import.meta.env.DEV
    ? { component: defineAsyncComponent(loader), devOnly: true }
    : { component: null, devOnly: true };
}

/**
 * Build a game's UI registry. Pass an object whose keys are the display names
 * shown in the `boardsmith dev` UI switcher.
 *
 * The `& ExactlyOneDefault<T> & AtMostOnePhone<T>` on the parameter is what
 * enforces the one-default and one-phone rules at compile time.
 */
export function defineGameUIs<T extends Record<string, GameUIEntry>>(
  uis: T & ExactlyOneDefault<T> & AtMostOnePhone<T>,
): GameUIRegistry {
  const entries = uis as unknown as Record<string, GameUIEntry>;
  const names = Object.keys(entries);
  const phoneNames = names.filter((name) => isPhone(entries[name]));
  const defaultNames = names.filter((name) => !entries[name].devOnly && !isPhone(entries[name]));

  // Fail loudly only in dev: in production the person who sees the error is a player who cannot fix it.
  if (import.meta.env.DEV) refuseMalformed(names, defaultNames, phoneNames);

  return {
    names,
    defaultName: defaultNames[0] ?? names.find((name) => !isPhone(entries[name])) ?? names[0] ?? '',
    phoneName: phoneNames[0] ?? null,
    entries,
  };
}

function refuseMalformed(names: string[], defaultNames: string[], phoneNames: string[]): void {
  if (defaultNames.length !== 1) {
    const found = defaultNames.length === 0 ? 'none' : defaultNames.join(', ');
    throw new Error(
      `src/ui/uis.ts must mark exactly one UI with defaultUI() — found ${found}. `
      + `Declared UIs: ${names.join(', ') || '(none)'}. `
      + `Wrap the board you want production to render in defaultUI(), and every other one in devUI().`,
    );
  }
  if (phoneNames.length > 1) {
    throw new Error(
      `src/ui/uis.ts may mark at most one UI with phoneUI() — found ${phoneNames.join(', ')}. `
      + 'Keep phoneUI() on the board phones should render, and mark every other one devUI().',
    );
  }
}

function isPhone(entry: GameUIEntry): boolean {
  return (entry as Partial<PhoneGameUIEntry>).phone === true;
}

const AUTO_UI_NAME = 'Auto';

export function withDevAutoUI(registry: GameUIRegistry): GameUIRegistry {
  if (!import.meta.env.DEV || AUTO_UI_NAME in registry.entries) return registry;
  return {
    ...registry,
    names: [...registry.names, AUTO_UI_NAME],
    entries: {
      ...registry.entries,
      [AUTO_UI_NAME]: devUI(() => import('./components/auto-ui/index.js')),
    },
  };
}

export function devUiNames(registry: GameUIRegistry): string[] {
  const isDefault = (name: string): number => Number(name === registry.defaultName);
  return registry.names
    .filter((name) => isDefault(name) || registry.entries[name]?.component)
    .sort((a, b) => isDefault(b) - isDefault(a));
}

export function resolveUiComponent(
  registry: GameUIRegistry,
  selectedName: string,
  isDevBuild: boolean,
  formFactor: FormFactor,
): Component | null {
  const shipped = (formFactor === 'compact' && registry.phoneName) || registry.defaultName;
  const name = selectedName && isDevBuild && selectedName !== registry.defaultName ? selectedName : shipped;
  return (registry.entries[name] ?? registry.entries[registry.defaultName])?.component ?? null;
}
