import type { Effects } from './events.js';
import type { WorldEnd } from './ending.js';
import type { Loads } from './moves.js';
import { detached, isEnded, type Draft, type Json, type Tools, type WorldState } from './state.js';

declare const WAKES: unique symbol;
declare const WAKE: unique symbol;

/** The wake moves a world declares, by name with each one's args, declared once with `wakes<...>()` and passed to `worldRulesFor`. */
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
  /**
   * Ask the host to run the wake move `move` at `at` (later than `now`), replacing any wake pending under `key`. With `every`, it runs
   * again every that many ms until taken back; woken late, it runs once, at the last time it fell due, and `missed` counts the runs skipped.
   */
  wake<K extends keyof A & string>(key: string, options: { readonly at: number; readonly every?: number; readonly move: K; readonly args: A[K] }): void;
  /** Take back the wake pending under `key`, if there is one. */
  unwake(key: string): void;
}

export type AnyClock = WorldClock<Record<string, Json>>;

/** The clock's tools where rules declared wake moves, and nothing where they did not. */
export type ClockOf<A> = [A] extends [never] ? {} : WorldClock<A>;

/** What a world's `after` is lent: the clock, except after setup, before the clock starts, where `now` is undefined and there is no wake to set. */
export type AfterClockOf<A> = [A] extends [never] ? {} : WorldClock<A> | { readonly now: undefined; readonly wake?: undefined; readonly unwake?: undefined };

/** What a wake move's apply is handed: the draft, its args as its parser read them, the time it was due, and the engine's tools. */
export interface WakeContext<T, Args, E, A> extends Tools, Effects<E>, WorldEnd, WorldClock<A> {
  readonly draft: Draft<T>;
  readonly args: Args;
  /** How many times a repeating wake fell due before `now` without running, because the host woke the world late; 0 otherwise. */
  readonly missed: number;
  /** Name partitions this wake goes on to reach, as a move's hint does, so they load together instead of one run of the wake at a time. Call it again to name what the last load brought in. */
  load(loads: Loads<T>): void;
}

/** What the host tells a world about a seat: its first page opened, its last page stayed closed for the host's grace, or the seat was given up. */
export type PresenceChange = 'arrive' | 'depart' | 'leave';

const PRESENCE_CHANGES: readonly PresenceChange[] = ['arrive', 'depart', 'leave'];

/** What a presence handler is handed: the draft, the seat it is about, the engine's tools and, where the rules declared wake moves, the clock. */
export type PresenceContext<T, E, A> = Tools & Effects<E> & WorldEnd & ClockOf<A> & { readonly draft: Draft<T>; readonly seat: number };

/** A world's presence handlers: run by the host with no picks, and never offered to a seat as moves. */
export type Presence<T, E, A> = { readonly [K in PresenceChange]?: (context: PresenceContext<T, E, A>) => void };

/** A presence change the host runs: the seat, what changed, and the time the host stamped on it. */
export interface PresenceRun {
  readonly seat: number;
  readonly change: PresenceChange;
  readonly now: number;
}

type AnyPresence = (context: PresenceContext<unknown, unknown, Record<string, Json>>) => void;

// The change comes from the host, so it is checked; a world with no handler for it changes nothing but runs `after`.
export function presenceToRun(game: { readonly presence?: Readonly<Partial<Record<PresenceChange, unknown>>> }, change: string): { readonly ok: true; readonly handler: AnyPresence } | { readonly ok: false; readonly reason: string } {
  if (!(PRESENCE_CHANGES as readonly string[]).includes(change)) return { ok: false, reason: `${JSON.stringify(change)} is not a presence change. A host tells a world that a seat arrives, departs or leaves.` };
  return { ok: true, handler: (game.presence?.[change as PresenceChange] as AnyPresence | undefined) ?? (() => {}) };
}

/** A move the world's clock runs, with no seat and no picks, made only by `worldRulesFor(schema).wake`. */
export interface Wake<T, Args> {
  readonly [WAKE]: [T, (args: Args) => Args];
}

export interface WakeOptions<T, Args, E, A> {
  /** Reads the args the host stored back into their type, throwing a readable error when they do not fit: the row outlives the code that wrote it. */
  readonly args: (stored: Json) => Args;
  readonly apply: (context: WakeContext<T, Args, E, A>) => void;
}

// Wakes set again or taken back leave; new ones join in due order, after any due at the same time. A world that has ended runs none.
export function pendingAfter(pending: readonly SetWake[], moved: Wakes, state: WorldState<unknown>): SetWake[] {
  if (isEnded(state)) return [];
  const changed = new Set([...moved.unset, ...moved.set.map(({ key }) => key)]);
  return [...pending.filter(({ key }) => !changed.has(key)), ...moved.set].sort((a, b) => a.at - b.at);
}

/** A wake a move asked for: run `move` with `args` at `at`, and with `every`, again every that many ms. */
export interface SetWake {
  readonly key: string;
  readonly at: number;
  readonly every?: number;
  readonly move: string;
  readonly args: Json;
}

/** The wakes a move set, in the order it set them, and the keys it took back. */
export interface Wakes {
  readonly set: readonly SetWake[];
  readonly unset: readonly string[];
}

/** A wake the host runs: the row it stored, and the time the host is running the world's clock up to, which the wake must be due by. */
export type WakeRun = SetWake & { readonly until: number };

// How many times a repeating wake fell due after `at` by `until`, which it skips to run once at the last.
const skipped = (wake: SetWake, until: number): number => (wake.every === undefined || wake.at >= until ? 0 : Math.floor((until - wake.at) / wake.every));

/** When a wake runs if the host runs the clock up to `until`: a repeating wake woken late runs once, at the last time it fell due by then. */
export function runsAt(wake: SetWake, until: number): number {
  return wake.at + skipped(wake, until) * (wake.every ?? 0);
}

// On a tie, a repeating wake woken late runs after the rest, as its next run was set after them.
export function nextDue(pending: readonly SetWake[], until: number): SetWake | undefined {
  const order = (wake: SetWake): readonly [number, number] => [runsAt(wake, until), skipped(wake, until) > 0 ? 1 : 0];
  const first = pending.reduce<SetWake | undefined>((earliest, wake) => {
    if (earliest === undefined) return wake;
    const [time, late] = order(wake);
    const [earliestTime, earliestLate] = order(earliest);
    return time < earliestTime || (time === earliestTime && late < earliestLate) ? wake : earliest;
  }, undefined);
  return first !== undefined && runsAt(first, until) <= until ? first : undefined;
}

export const WAKE_KEY_BYTES = 512;
export const WAKE_ARGS_BYTES = 4096;
export const WAKES_PER_MOVE = 32;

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

function checkTiming(key: string, { at, every }: { readonly at: number; readonly every: number | undefined }, now: number): void {
  if (!Number.isFinite(at)) throw new WakeRefused(`The wake ${key} is set for ${at}, which is not a time. Set it for a finite time later than now, such as now + 1000.`);
  if (at <= now) throw new WakeRefused(`The wake ${key} is set for ${at}, which is not later than now (${now}). Set it for a later time, such as now + 1000 for a second from now.`);
  if (every !== undefined && !(Number.isSafeInteger(every) && every >= 1)) throw new WakeRefused(`The wake ${key} repeats every ${every} ms. Repeat it every whole number of ms, 1 or more, such as every: 60_000 for once a minute.`);
}

// Without a time, as when a test plays a world move with play, the clock refuses to be read.
export function clocked(game: { readonly name: string; readonly wakes?: Readonly<Record<string, unknown>> }, now: number | undefined): { readonly tools: AnyClock; readonly wakes: () => Wakes } {
  const pending = new Map<string, SetWake | null>();
  const timed = (): number => {
    if (now === undefined) throw new Error('This world move was given no time, which play has none to give. Run it with worldMove, which takes the time as now.');
    return now;
  };
  const tools: AnyClock = {
    get now() {
      return timed();
    },
    wake: (key, { at, every, move, args }) => {
      const time = timed();
      if (wakeNamed(game, move) === undefined) throw new Error(`The wake ${key} names ${move}, which is not one of ${game.name}'s wakes. Name one of: ${Object.keys(game.wakes ?? {}).join(', ') || 'none'}.`);
      if (bytes(key) > WAKE_KEY_BYTES) throw new WakeRefused(`The wake key ${key.slice(0, 16)}... is ${bytes(key)} bytes long, and a wake key may be at most ${WAKE_KEY_BYTES}.`);
      checkTiming(key, { at, every }, time);
      const stored = detached(args, `The wake ${key}'s args`);
      const size = bytes(JSON.stringify(stored));
      if (size > WAKE_ARGS_BYTES) throw new WakeRefused(`The wake ${key}'s args are ${size} bytes of JSON, and a wake's args may be at most ${WAKE_ARGS_BYTES}.`);
      pending.delete(key);
      pending.set(key, { key, at, ...(every === undefined ? {} : { every }), move, args: stored });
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

// A stored row outlives the rules that wrote it, so its move and args are checked again.
export function wakeToRun(game: { readonly name: string; readonly wakes?: Readonly<Record<string, unknown>> }, run: WakeRun): { readonly ok: true; readonly wake: AnyWake; readonly args: unknown; readonly now: number; readonly missed: number } | { readonly ok: false; readonly reason: string } {
  if (run.at > run.until) return { ok: false, reason: `The wake ${run.key} is due at ${run.at}, later than the time the host ran the clock to (${run.until}). Run a wake once it is due.` };
  const missed = skipped(run, run.until);
  const now = runsAt(run, run.until);
  const wake = wakeNamed(game, run.move);
  if (wake === undefined) return { ok: false, reason: `The wake ${run.key} names ${run.move}, which is not one of ${game.name}'s wakes now.` };
  try {
    return { ok: true, wake, args: wake.args(run.args), now, missed };
  } catch (error) {
    return { ok: false, reason: `The wake ${run.key}'s stored args do not fit ${run.move}: ${(error as Error).message}` };
  }
}

// A repeating wake goes on after it runs, unless its move set its key again or took it back.
export function repeated(run: WakeRun, now: number, moved: Wakes): Wakes {
  if (run.every === undefined || moved.unset.includes(run.key) || moved.set.some(({ key }) => key === run.key)) return moved;
  if (moved.set.length >= WAKES_PER_MOVE) throw new WakeRefused(`This wake move sets ${moved.set.length + 1} wakes, counting its own repeat, and one move may set at most ${WAKES_PER_MOVE}.`);
  return { ...moved, set: [...moved.set, { key: run.key, at: now + run.every, every: run.every, move: run.move, args: run.args }] };
}
