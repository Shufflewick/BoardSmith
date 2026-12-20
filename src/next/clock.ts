import type { Effects } from './events.js';
import { detached, type Draft, type Json, type Tools } from './state.js';

declare const WAKES: unique symbol;
declare const WAKE: unique symbol;

/** The wake moves a world declares, by name with each one's args, declared once with `wakes<...>()` and passed to `rulesFor`. */
export interface WakeTypes<A> {
  readonly [WAKES]?: A;
}

/** Declare the wake moves a world's clock runs, by name, with the args each one takes. Rules declared with them are a world's. */
export function wakes<A extends { readonly [K in keyof A]: Json }>(): WakeTypes<A> {
  return {};
}

/** The time a world move, a wake move and `after` are given, and the wakes they may ask the host for. */
export interface WorldClock<A> {
  /** The time the host stamped on the move, or the time a wake was due: the only time rules read. */
  readonly now: number;
  /** Ask the host to run the wake move `move` at `at` (later than `now`), replacing any wake pending under `key`. */
  wake<K extends keyof A & string>(key: string, options: { readonly at: number; readonly move: K; readonly args: A[K] }): void;
  /** Take back the wake pending under `key`, if there is one. */
  unwake(key: string): void;
}

export type AnyClock = WorldClock<Record<string, Json>>;

/** The clock's tools where rules declared wake moves, and nothing where they did not. */
export type ClockOf<A> = [A] extends [never] ? {} : WorldClock<A>;

/** What a world's `after` is lent: the clock, except after setup, before the clock starts, where `now` is undefined and there is no wake to set. */
export type AfterClockOf<A> = [A] extends [never] ? {} : WorldClock<A> | { readonly now: undefined; readonly wake?: undefined; readonly unwake?: undefined };

/** What a wake move's apply is handed: the draft, its args as its parser read them, the time it was due, and the engine's tools. */
export interface WakeContext<T, Args, E, A> extends Tools, Effects<E>, WorldClock<A> {
  readonly draft: Draft<T>;
  readonly args: Args;
}

/** A move the world's clock runs, with no seat and no picks, made only by `rulesFor(schema).wake`. */
export interface Wake<T, Args> {
  readonly [WAKE]: [T, (args: Args) => Args];
}

export interface WakeOptions<T, Args, E, A> {
  /** Reads the args the host stored back into their type, throwing a readable error when they do not fit: the row outlives the code that wrote it. */
  readonly args: (stored: Json) => Args;
  readonly apply: (context: WakeContext<T, Args, E, A>) => void;
}

/** The wakes pending after a move: those it took back or set again are gone, and those it set join in due order, after any due at the same time. */
export function pendingAfter(pending: readonly SetWake[], moved: Wakes): SetWake[] {
  const changed = new Set([...moved.unset, ...moved.set.map(({ key }) => key)]);
  return [...pending.filter(({ key }) => !changed.has(key)), ...moved.set].sort((a, b) => a.at - b.at);
}

/** A wake a move asked for: run `move` with `args` at `at`. */
export interface SetWake {
  readonly key: string;
  readonly at: number;
  readonly move: string;
  readonly args: Json;
}

/** The wakes a move set, in the order it set them, and the keys it took back. */
export interface Wakes {
  readonly set: readonly SetWake[];
  readonly unset: readonly string[];
}

/** A wake the host runs: the row it stored, and the time it was due. */
export interface WakeRun {
  readonly key: string;
  readonly move: string;
  readonly args: Json;
  readonly now: number;
}

export const WAKE_KEY_BYTES = 512;
export const WAKE_ARGS_BYTES = 4096;
export const WAKES_PER_MOVE = 32;

/** A wake over a limit: the move is refused with this reason. */
export class WakeRefused extends Error {}

// Joined by property, not spread: a spread would read `now`, which throws where the host gave no time, before the rules ever ask for it.
export function joined<A extends object, B extends object>(a: A, b: B): A & B {
  return Object.defineProperties({}, { ...Object.getOwnPropertyDescriptors(a), ...Object.getOwnPropertyDescriptors(b) }) as A & B;
}

const bytes = (text: string): number => new TextEncoder().encode(text).length;

export type AnyWake = WakeOptions<unknown, unknown, unknown, Record<string, Json>>;

export function wakeNamed(game: { readonly wakes?: Readonly<Record<string, unknown>> }, name: string): AnyWake | undefined {
  return Object.hasOwn(game.wakes ?? {}, name) ? (game.wakes![name] as AnyWake) : undefined;
}

// Without a time, as when a host built for an earlier rules wire calls worldPlay, the clock refuses to be read.
export function clocked(game: { readonly name: string; readonly wakes?: Readonly<Record<string, unknown>> }, now: number | undefined): { readonly tools: AnyClock; readonly wakes: () => Wakes } {
  const pending = new Map<string, SetWake | null>();
  const timed = (): number => {
    if (now === undefined) throw new Error('The host gave this world move no time. A host built for rules wire 6 runs a world move with worldMove, which gives it the time; worldPlay and play give none.');
    return now;
  };
  const tools: AnyClock = {
    get now() {
      return timed();
    },
    wake: (key, { at, move, args }) => {
      const time = timed();
      if (wakeNamed(game, move) === undefined) throw new Error(`The wake ${key} names ${move}, which is not one of ${game.name}'s wakes. Name one of: ${Object.keys(game.wakes ?? {}).join(', ') || 'none'}.`);
      if (bytes(key) > WAKE_KEY_BYTES) throw new WakeRefused(`The wake key ${key.slice(0, 16)}... is ${bytes(key)} bytes long, and a wake key may be at most ${WAKE_KEY_BYTES}.`);
      if (!Number.isFinite(at)) throw new WakeRefused(`The wake ${key} is set for ${at}, which is not a time. Set it for a finite time later than now, such as now + 1000.`);
      if (at <= time) throw new WakeRefused(`The wake ${key} is set for ${at}, which is not later than now (${time}). Set it for a later time, such as now + 1000 for a second from now.`);
      const stored = detached(args, `The wake ${key}'s args`);
      const size = bytes(JSON.stringify(stored));
      if (size > WAKE_ARGS_BYTES) throw new WakeRefused(`The wake ${key}'s args are ${size} bytes of JSON, and a wake's args may be at most ${WAKE_ARGS_BYTES}.`);
      pending.delete(key);
      pending.set(key, { key, at, move, args: stored });
      const count = [...pending.values()].filter((row) => row !== null).length;
      if (count > WAKES_PER_MOVE) throw new WakeRefused(`This move sets ${count} wakes, and one move may set at most ${WAKES_PER_MOVE}.`);
    },
    unwake: (key) => {
      timed();
      pending.delete(key);
      pending.set(key, null);
    },
  };
  return {
    tools,
    wakes: () => ({
      set: [...pending.values()].filter((row): row is SetWake => row !== null),
      unset: [...pending].filter(([, row]) => row === null).map(([key]) => key),
    }),
  };
}

/** The wake move a stored row names, with its args read by the move's parser; or the reason the row no longer fits the rules. */
export function wakeToRun(game: { readonly name: string; readonly wakes?: Readonly<Record<string, unknown>> }, run: WakeRun): { readonly ok: true; readonly wake: AnyWake; readonly args: unknown } | { readonly ok: false; readonly reason: string } {
  const wake = wakeNamed(game, run.move);
  if (wake === undefined) return { ok: false, reason: `The wake ${run.key} names ${run.move}, which is not one of ${game.name}'s wakes now.` };
  try {
    return { ok: true, wake, args: wake.args(run.args) };
  } catch (error) {
    return { ok: false, reason: `The wake ${run.key}'s stored args do not fit ${run.move}: ${(error as Error).message}` };
  }
}
