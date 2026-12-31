import type { GameRules } from './moves.js';
import { audienceOf, partitionsOf, residentState } from './partitions.js';
import { freezeJson, type Json, type WorldState } from './state.js';
import { derivedFor, viewOf } from './views.js';
import type { Missing, Resident } from './world.js';

// The platform's own limit, so rules that pass here pass there.
export const MAX_RUNS = 50;

const TOO_FAR = {
  move: 'give it a hint naming what it loads.',
  wake: 'have it call load, naming what it loads.',
  handler: 'have it set a wake that calls load, naming what it loads.',
};

// In the platform's words, so an author meets the same error in dev as once published.
export class RulesFailed extends Error {
  constructor(why: string, options?: ErrorOptions) {
    super(`The game's rules failed, so nothing changed: ${why}`, options);
  }
}

type Held = Readonly<Record<string, Json>>;

export function hosted(game: GameRules<unknown>, { data, ...engine }: WorldState<unknown>) {
  const { schema } = game;
  const partitions: Held = partitionsOf(schema, data as Held);
  // Seat 0 is no seat but the clock and the watchers, who see what is kept for everyone.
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
    resident: (seat: number): Resident => ({ state: stateOf(seenBy(seat)), absent: [] }),
    loading<R extends object>(what: keyof typeof TOO_FAR, seat: number, call: (resident: Resident) => R | Missing): { readonly answer: Exclude<R, Missing>; readonly runs: number } {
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
      throw new RulesFailed(`the ${what} reached for more partitions ${MAX_RUNS} times. For the game's developer: ${TOO_FAR[what]}`);
    },
    view(audience: number | 'spectator'): { readonly data: Json; readonly derived: Json } {
      const seat = audience === 'spectator' ? undefined : { view: viewOf(schema, stateOf(seenBy(audience)), audience), seat: audience };
      return freezeJson({ data: seat?.view ?? spectator(), derived: derivedFor(game, spectator(), seat) }, 'view') as { data: Json; derived: Json };
    },
  };
}
