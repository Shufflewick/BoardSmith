import { describe, expect, it } from 'vitest';
import { applyChanges, audienceOf, canUndo, changedPartitions, choices, defineSchema, due, partitionsOf, perSeat, piece, residentState, schemaFromJson, value, view, viewOf, worldRulesFor, zone, type Change, type GameRules, type Json, type TablePosition, type Resident, type RulesWire, type SeatChoices, type State, type UndoRow } from './index.js';
import type { TableView } from './frame-messages.js';
import { createSeat } from './ui/seat.js';
import { caravan } from './examples/caravan.js';
import { checkers } from './examples/checkers.js';
import { skirmish } from './examples/skirmish.js';
import { rulesWire } from './wire.js';

// What crosses the sandbox boundary: plain JSON, nothing frozen and nothing shared.
const sent = <X>(crossing: X): X => JSON.parse(JSON.stringify(crossing)) as X;

type Called = { [K in keyof RulesWire]: RulesWire[K] extends (...given: never[]) => unknown ? K : never }[keyof RulesWire];

// A game's rules as a host reaches them, with the name of each call made.
function sandbox(game: unknown) {
  const wire = rulesWire(game as GameRules<unknown>);
  const calls: string[] = [];
  const run = <K extends Called>(name: K, ...given: Parameters<RulesWire[K]>): ReturnType<RulesWire[K]> => {
    calls.push(name);
    return sent((wire[name] as (...args: unknown[]) => unknown)(...sent(given))) as ReturnType<RulesWire[K]>;
  };
  return { schema: schemaFromJson(sent(wire.about).schema), run, calls };
}

type Settled = Extract<ReturnType<RulesWire['play']>, { readonly ok: true }>;

// A table as a host runs one: it applies each change to the state it keeps, and shows each audience a view it built.
function tableHost(game: unknown, seats: number) {
  const { schema, run, calls } = sandbox(game);
  const { state: first, events: _events, log: _log, ...started } = run('setup', { seed: 'calls', seats, options: {}, seatOptions: {}, carried: null });
  let state = first;
  let rows: readonly UndoRow[] = [];
  let position: TablePosition = started;
  let derived: ReturnType<RulesWire['derived']>;
  const show = (): void => {
    const each = Object.keys(state.steps).map(Number);
    derived = run('derived', { spectator: viewOf(schema, state, 'spectator'), seats: Object.fromEntries(each.map((seat) => [seat, viewOf(schema, state, seat)])) });
  };
  show();
  // One change the rules made, and every call it cost.
  const change = (make: () => ReturnType<RulesWire['play']>): readonly string[] => {
    calls.length = 0;
    const changed = make();
    if (!changed.ok) throw new Error(changed.reason);
    const { ok: _ok, changes, rows: now, events: _told, log: _lines, ...after }: Settled = changed;
    state = applyChanges(state, changes as Change[]);
    rows = now;
    position = after;
    show();
    return [...calls];
  };
  return {
    play: (seat: number, move: string, picks: Readonly<Record<string, Json>> = {}) => change(() => run('play', state, rows, { seat, move, picks, step: position.offers[seat]!.step })),
    undo: (seat: number) => change(() => run('undo', state, rows, { seat, step: position.offers[seat]!.step })),
    expire: () => change(() => run('expire', state, rows, position.timer!.window)),
    finish: () => {
      const { name, input } = position.work!;
      let unit = run('advance', { work: name, input });
      while (!('result' in unit)) unit = run('advance', { work: name, input, progress: unit.progress });
      const { result } = unit;
      return change(() => run('finish', state, rows, { work: name, input, result }));
    },
    get state() {
      return state;
    },
    get rows() {
      return rows;
    },
    get position() {
      return position;
    },
    view: (seat: number) => ({ data: viewOf(schema, state, seat), derived: derived.seats[seat] }),
    get watching() {
      return { data: viewOf(schema, state, 'spectator'), derived: derived.spectator };
    },
  };
}

// Whether the host, which holds no game code, knows all the rules say of where the table stands.
function expectWhole(game: unknown, host: ReturnType<typeof tableHost>): void {
  const rules = game as GameRules<unknown>;
  const { state, rows, position } = host;
  const seats = Object.keys(state.steps).map(Number);
  expect(position.offers).toEqual(sent(choices(rules, state)));
  expect({ timer: position.timer, work: position.work }).toEqual(sent(due(rules, state)));
  expect(position.undoable).toEqual(seats.filter((seat) => canUndo(rules, state, rows, seat) === true));
  for (const seat of seats) expect(host.view(seat)).toEqual(sent(view(rules, state, seat)));
  expect(host.watching).toEqual(sent(view(rules, state, 'spectator')));
}

describe('a table move costs a host at most two rules calls (#2228)', () => {
  it('makes a move and takes it back, each with one call for the change and one for every derived value', () => {
    const host = tableHost(checkers, 2);
    const { pieces } = host.state.data as { pieces: Record<string, { square: string }> };
    const man = Object.keys(pieces).find((id) => pieces[id]!.square === 'b6')!;
    expect(host.play(1, 'move', { piece: man, path: ['a5'] })).toEqual(['play', 'derived']);
    expectWhole(checkers, host);
    expect(host.position.undoable).toEqual([1]);
    expect(host.undo(1)).toEqual(['undo', 'derived']);
    expectWhole(checkers, host);
    expect(host.rows).toEqual([]);
  });

  it('makes every idle move of a time limit that ran out with one call, and applies the work it led to with another', () => {
    const host = tableHost(skirmish, 2);
    expect(host.play(1, 'deploy', { troops: 3 })).toEqual(['play', 'derived']);
    expectWhole(skirmish, host);
    expect(host.expire()).toEqual(['expire', 'derived']);
    expectWhole(skirmish, host);
    expect(host.position.work).toEqual({ name: 'battle', input: { round: 1, troops: [3, 0] } });
    expect(host.finish()).toEqual(['finish', 'derived']);
    expectWhole(skirmish, host);
    expect(host.position.timer).toMatchObject({ window: 2 });
  });

  it('learns how the game ended, and what it leaves the next sitting, from the move that ended it', () => {
    const host = tableHost(caravan, 1);
    for (const spend of [1, 1]) {
      expect(host.play(1, 'travel', { spend })).toEqual(['play', 'derived']);
      expect([host.position.ending, host.position.carried]).toEqual([null, null]);
    }
    expect(host.play(1, 'travel', { spend: 1 })).toEqual(['play', 'derived']);
    expect(host.position.ending).toEqual((host.state as { ending?: unknown }).ending);
    expect(host.position.carried).toEqual({ shared: 3, seats: { 1: 3 } });
    expectWhole(caravan, host);
  });
});

const SEATS = 1000;
const PER_ROOM = 20;
const everySeat = Array.from({ length: SEATS }, (_, i) => i + 1);
const roomOf = (seat: number): string => `r${Math.floor((seat - 1) / PER_ROOM)}`;

const citySchema = defineSchema({
  standing: perSeat(value<string>(), { see: 'owner' }),
  rooms: zone(piece({ exits: value<string[]>(), seenBy: value<number[]>(), lines: value<string[]>() }), { see: 'each' }),
});
const cityRules = worldRulesFor(citySchema);
const city = cityRules.world({
  name: 'City',
  seats: SEATS,
  setup: () => ({
    standing: Object.fromEntries(everySeat.map((seat) => [seat, roomOf(seat)])),
    rooms: Object.fromEntries(Array.from({ length: SEATS / PER_ROOM }, (_, i) => [`r${i}`, { exits: [`r${(i + 1) % (SEATS / PER_ROOM)}`], seenBy: everySeat.filter((seat) => roomOf(seat) === `r${i}`), lines: ['quiet'] }])),
  }),
  derived: { mine: (seen) => ({ heard: JSON.stringify(seen.rooms).includes('hi') }) },
  moves: {
    say: cityRules.move({ label: 'Say', who: () => everySeat }).text('line', () => ({ minLength: 1, maxLength: 9 })).apply(({ draft, seat, picks }) => {
      const room = draft.rooms[draft.standing[seat]!]!;
      room.lines = [...room.lines, picks.line];
    }),
    go: cityRules.move({ label: 'Go', who: () => everySeat }).choose('to', ({ state, seat }) => state.rooms[state.standing[seat]!]!.exits).apply(({ draft, seat, picks }) => {
      const from = draft.rooms[draft.standing[seat]!]!;
      from.seenBy = from.seenBy.filter((other) => other !== seat);
      const to = draft.rooms[picks.to]!;
      to.seenBy = [...to.seenBy, seat];
      draft.standing[seat] = picks.to;
    }),
    // Its first pick reads a room the seat does not see.
    listen: cityRules.move({ label: 'Listen next door', who: () => everySeat }).choose('line', ({ state, seat }) => state.rooms[state.rooms[state.standing[seat]!]!.exits[0]!]!.lines).apply(() => {}),
  },
});

// A world as a host runs one: it stores partitions, loads what a call reaches, and shows each seat a change touches what it sees, on that seat's page.
function worldHost() {
  const { schema, run, calls } = sandbox(city);
  const { data, ...first } = run('worldSetup', { seed: 'calls', seats: SEATS }).state;
  let engine: Omit<State<unknown>, 'data'> = first;
  const stored = new Map(Object.entries(partitionsOf(schema, data as Record<string, Json>)));
  const seers = (name: string, held: Json): readonly number[] => {
    const audience = audienceOf(schema, name, held);
    return audience === 'everyone' ? everySeat : audience;
  };
  const seenBy = (seat: number): Set<string> => new Set([...stored].filter(([name, held]) => seers(name, held).includes(seat)).map(([name]) => name));
  const resident = (names: ReadonlySet<string>): Resident => ({ state: residentState(schema, engine, Object.fromEntries([...names].map((name) => [name, stored.get(name)!]))), absent: [] });
  const loading = <R extends object>(seat: number, call: (given: Resident) => R): { readonly answer: R; readonly given: Resident } => {
    const names = seenBy(seat);
    for (;;) {
      const given = resident(names);
      const answer = call(given);
      if (!('missing' in answer)) return { answer, given };
      for (const name of answer.missing as string[]) names.add(name);
    }
  };
  const shown = (seat: number): TableView => {
    const given = resident(seenBy(seat));
    const seen = viewOf(schema, given.state, seat);
    const { offers, derived } = run('worldSeat', given, { seat, view: seen, spectator: viewOf(schema, given.state, 'spectator') });
    return { data: seen, derived, offers };
  };
  const pages = new Map(
    everySeat.map((seat) => [
      seat,
      createSeat<typeof city>({
        nextPick: async (partial) => loading(seat, (given) => run('worldNextPick', given, { seat, ...partial })).answer as { ok: true; next: null },
        play: async () => ({ ok: true }),
        undo: async () => ({ ok: true }),
      }),
    ]),
  );
  return {
    calls,
    page: (seat: number) => pages.get(seat)!,
    open: (seat: number) => pages.get(seat)!.show(shown(seat)),
    async move(seat: number, move: string, picks: Readonly<Record<string, Json>>): Promise<number[]> {
      const { answer, given } = loading(seat, (loaded) => run('worldMove', loaded, { seat, move, picks, step: engine.steps[seat]!, now: 1 }));
      if (!answer.ok) throw new Error('missing' in answer ? answer.missing.join() : answer.reason);
      const after = applyChanges(given.state as State<unknown>, answer.changes as Change[]);
      const { written } = changedPartitions(schema, after, answer.changes);
      const touched = new Set([seat]);
      for (const [name, held] of Object.entries(written)) {
        for (const seer of [...seers(name, stored.get(name)!), ...seers(name, held)]) touched.add(seer);
        stored.set(name, held);
      }
      const { data: _, ...now } = after;
      engine = now;
      await Promise.all([...touched].map((one) => pages.get(one)!.show(shown(one))));
      return [...touched].sort((a, b) => a - b);
    },
  };
}

const count = (calls: readonly string[], name: string): number => calls.filter((call) => call === name).length;

describe('a world move costs a host one rules call per player it touches, however large the world (#2228)', () => {
  it('asks once for each of the 20 seats that hear a line in a world of 1000, whose pages then ask nothing', async () => {
    const host = worldHost();
    host.calls.length = 0;
    const touched = await host.move(1, 'say', { line: 'hi' });
    expect(touched).toEqual(everySeat.slice(0, PER_ROOM));
    expect(host.calls).toEqual(['worldMove', ...touched.map(() => 'worldSeat')]);
    expect(host.page(2).view).toMatchObject({ derived: { heard: true } });
    expect(host.page(2).isTarget('r1')).toBe(true);
  });

  it('runs a move that reaches another room again with it loaded, and asks once for each seat in either room', async () => {
    const host = worldHost();
    host.calls.length = 0;
    const touched = await host.move(1, 'go', { to: 'r1' });
    expect(touched).toEqual(everySeat.slice(0, 2 * PER_ROOM));
    expect([count(host.calls, 'worldMove'), count(host.calls, 'worldSeat'), host.calls.length]).toEqual([2, 40, 42]);
  });

  it('leaves out a first pick that needs more loaded, which the page asks for when the player starts that move', async () => {
    const host = worldHost();
    await host.open(1);
    const offers = (host.page(1).view as unknown as { offers: SeatChoices }).offers;
    expect(offers.moves.map(({ move, available }) => [move, available])).toEqual([['say', true], ['go', true], ['listen', true]]);
    expect(offers.first).toEqual({ say: { name: 'line', kind: 'text', minLength: 1, maxLength: 9 }, go: { name: 'to', kind: 'choose', options: ['r1'] } });
    host.calls.length = 0;
    await host.page(1).start('listen');
    expect(host.page(1).making?.next).toMatchObject({ name: 'line', options: ['quiet'] });
    expect(host.calls).toEqual(['worldNextPick', 'worldNextPick']);
  });
});
