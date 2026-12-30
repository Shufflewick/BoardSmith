import type { GameRules } from './moves.js';
import { audienceOf, partitionsOf, residentState } from './partitions.js';
import { freezeJson, type Json, type WorldState } from './state.js';
import { derivedFor, viewOf } from './views.js';
import type { Missing, Resident } from './world.js';

/** The most times the platform runs one call on a world, loading what each run reached, before it gives the call up. */
export const MAX_RUNS = 50;

/** What the platform tells a seat, and the game's author, when a world's rules fail. */
export class RulesFailed extends Error {
  constructor(why: string, options?: ErrorOptions) {
    super(`The game's rules failed, so nothing changed: ${why}`, options);
  }
}

type Held = Readonly<Record<string, Json>>;

/** A world as the platform hosts it: its state kept as partitions, and each call handed only what its seat sees and what its rules ask for besides. */
export function hosted(game: GameRules<unknown>, { data, ...engine }: WorldState<unknown>) {
  const { schema } = game;
  const partitions: Held = partitionsOf(schema, data as Held);
  // Seat 0 is no seat: it sees what everyone does.
  const seen = new Map<number, Record<string, Json>>([[0, {}]]);
  for (const [name, value] of Object.entries(partitions)) {
    const audience = audienceOf(schema, name, value);
    for (const seat of audience === 'everyone' ? [0] : audience) {
      if (!seen.has(seat)) seen.set(seat, {});
      seen.get(seat)![name] = value;
    }
  }
  const seenBy = (seat: number): Held => ({ ...seen.get(0), ...seen.get(seat) });
  const stateOf = (held: Held): Resident['state'] => residentState(schema, engine, held);
  let watched: Json | undefined;
  const spectator = (): Json => (watched ??= viewOf(schema, stateOf(seenBy(0)), 'spectator'));
  return {
    partitions,
    /** What a call that never loads is handed: the partitions the seat sees. */
    resident: (seat: number): Resident => ({ state: stateOf(seenBy(seat)), absent: [] }),
    /** The call's answer once everything its rules reached is loaded, or known not to exist, and how many runs that took. Seat 0 is the world's clock. */
    loading<R extends object>(seat: number, call: (resident: Resident) => R | Missing): { readonly answer: Exclude<R, Missing>; readonly runs: number } {
      const loaded: Record<string, Json> = { ...seenBy(seat) };
      const absent = new Set<string>();
      for (let runs = 1; runs <= MAX_RUNS; runs += 1) {
        const answer = call({ state: stateOf(loaded), absent: [...absent] });
        if (!('missing' in answer)) return { answer: answer as Exclude<R, Missing>, runs };
        for (const name of answer.missing) {
          if (Object.hasOwn(loaded, name) || absent.has(name)) throw new RulesFailed(`they asked again for ${name}, which they were given.`);
          if (Object.hasOwn(partitions, name)) loaded[name] = partitions[name]!;
          else absent.add(name);
        }
      }
      throw new RulesFailed(`the move reached for more partitions ${MAX_RUNS} times. For the game's developer: give it a hint naming what it loads.`);
    },
    /** What a seat, or a watcher, is sent: its view and derived values, worked out from what it sees alone. */
    view(audience: number | 'spectator'): { readonly data: Json; readonly derived: Json } {
      const seat = audience === 'spectator' ? undefined : { view: viewOf(schema, stateOf(seenBy(audience)), audience), seat: audience };
      return freezeJson({ data: seat?.view ?? spectator(), derived: derivedFor(game, spectator(), seat) }, 'view') as { data: Json; derived: Json };
    },
  };
}

export type Hosted = ReturnType<typeof hosted>;
