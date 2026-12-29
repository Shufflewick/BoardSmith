import { describe, expect, expectTypeOf, it } from 'vitest';
import { defineSchema, perSeat, rulesFor, start, value, worldRulesFor } from './index.js';
import { rulesWire } from './wire.js';
import { replay, table } from './testing.js';

const schema = defineSchema({ factions: perSeat(value<string>()), handicaps: perSeat(value<number>()), dictator: value<number>() });
const rules = rulesFor(schema);

const FACTIONS = [{ value: 'red', label: 'Red' }, { value: 'blue', label: 'Blue' }, { value: 'green', label: 'Green' }] as const;

const game = rules.game({
  name: 'Factions',
  players: { min: 2, max: 3 },
  options: { dictator: { type: 'seat', label: 'Dictator', default: 'last' } },
  seatOptions: {
    handicap: { type: 'number', label: 'Handicap', default: 0, min: 0, max: 3 },
    faction: { type: 'select', label: 'Faction', exclusive: true, choices: FACTIONS },
  },
  setup: ({ seats, options, seatOptions }) => {
    expectTypeOf(options.dictator).toEqualTypeOf<number>();
    expectTypeOf(seatOptions[1]!.faction).toEqualTypeOf<'red' | 'blue' | 'green'>();
    expectTypeOf(seatOptions[1]!.handicap).toEqualTypeOf<number>();
    const each = <V>(read: (seat: number) => V) => Object.fromEntries(Array.from({ length: seats }, (_, i) => [i + 1, read(i + 1)]));
    return { factions: each((seat) => seatOptions[seat]!.faction), handicaps: each((seat) => seatOptions[seat]!.handicap), dictator: options.dictator };
  },
  moves: {},
  after: (_, { end }) => end({ draw: true }),
});

const wire = rulesWire(game);
const seated = (seatOptions: Readonly<Record<number, Readonly<Record<string, unknown>>>>, options: Readonly<Record<string, unknown>> = {}, seats = 3) =>
  wire.setupSeated({ seed: 's', seats, options: options as never, seatOptions: seatOptions as never, carried: null });

describe('each seat chooses its own options, and the table names the seat that holds a role', () => {
  it("starts with each seat's chosen values", () => {
    const { data } = start(game, { seed: 's', seats: 3, options: { dictator: 2 }, seatOptions: { 1: { handicap: 2, faction: 'green' }, 2: { faction: 'red' }, 3: { faction: 'blue', handicap: 1 } } }).state;
    expect(data).toEqual({ factions: { 1: 'green', 2: 'red', 3: 'blue' }, handicaps: { 1: 2, 2: 0, 3: 1 }, dictator: 2 });
  });

  it('plays at the defaults when nothing is chosen: factions in declaration order and the last seat for the role', () => {
    expect(start(game, { seed: 's', seats: 3 }).state.data).toEqual({ factions: { 1: 'red', 2: 'blue', 3: 'green' }, handicaps: { 1: 0, 2: 0, 3: 0 }, dictator: 3 });
    expect(start(game, { seed: 's', seats: 2 }).state.data.dictator).toBe(2);
  });

  it('deals the rest without collision around a partial pick', () => {
    expect(start(game, { seed: 's', seats: 2, seatOptions: { 2: { faction: 'red' } } }).state.data.factions).toEqual({ 1: 'blue', 2: 'red' });
  });

  it('deals every seat its defaults through the setup a host on an older wire calls', () => {
    expect(wire.setup({ seed: 's', seats: 2, options: {} }).state.data).toMatchObject({ factions: { 1: 'red', 2: 'blue' }, dictator: 2 });
    expect(seated({ 1: { faction: 'blue' } }).state.data).toMatchObject({ factions: { 1: 'blue', 2: 'red', 3: 'green' } });
  });

  it.each([
    [{ 1: { faction: 'red' }, 3: { faction: 'red' } }, {}, 'Seats 1 and 3 both pick "red" for the seat option faction, which no two seats share. Give each seat its own.'],
    [{ 2: { colour: 'red' } }, {}, 'Seat 2 picks colour, which is not a seat option of Factions. Its seat options are handicap, faction.'],
    [{ 4: { faction: 'red' } }, {}, 'Seat 4 picks faction, but Factions is started with 3 seats. Pick only for seats 1 to 3.'],
    [{ 2: { handicap: 5 } }, {}, 'Seat 2 picks 5 for the seat option handicap, which takes a number from 0 to 3.'],
    [{}, { dictator: 4 }, 'The option dictator takes a seat from 1 to 3, not 4.'],
  ])('refuses the seat picks %j with options %j through the wire', (seatOptions, options, reason) => {
    expect(() => seated(seatOptions, options)).toThrow(reason);
  });

  it.each([
    [{ faction: { type: 'select', label: 'Faction', exclusive: true, choices: FACTIONS.slice(0, 2) } }, 'The seat option faction is exclusive, so it needs a choice for each of the 3 seats Factions takes at most, and it has 2.'],
    [{ faction: { type: 'select', label: 'Faction', exclusive: true, choices: [...FACTIONS, FACTIONS[0]] } }, 'The seat option faction has the choice "red" twice. Give each choice its own value.'],
    [{ faction: { type: 'select', label: 'Faction', exclusive: true, default: 'red', choices: FACTIONS } }, 'The seat option faction is exclusive, so it takes no default: each seat without a pick is given the next unused choice. Leave default out.'],
    [{ boss: { type: 'seat', label: 'Boss', default: 'first' } }, 'The seat option boss is a seat, which names one seat for the whole table. Declare it in options.'],
    [{ handicap: { type: 'number', label: 'Handicap', default: 9, min: 0, max: 3 } }, 'The seat option handicap has default 9, which it does not take: it takes a number from 0 to 3.'],
  ])('refuses to load with the seat options %j', (seatOptions, reason) => {
    expect(() => rules.game({ name: 'Factions', players: { min: 2, max: 3 }, seatOptions: seatOptions as never, setup: () => ({ factions: {}, handicaps: {}, dictator: 1 }), moves: {} })).toThrow(reason);
  });

  it('refuses a seat option whose default is neither the first nor the last seat', () => {
    expect(() => rules.game({ name: 'Factions', players: { min: 2, max: 3 }, options: { boss: { type: 'seat', label: 'Boss', default: 2 as never } }, setup: () => ({ factions: {}, handicaps: {}, dictator: 1 }), moves: {} })).toThrow(
      'The option boss has default 2, which it does not take: it takes "first" or "last".',
    );
  });
});

describe('an option for the whole table', () => {
  it('cannot be exclusive, which only a seat option can be', () => {
    const faction = { type: 'select', label: 'Faction', exclusive: true, choices: FACTIONS };
    expect(() => rules.game({ name: 'Factions', players: { min: 2, max: 3 }, options: { faction: faction as never }, setup: () => ({ factions: {}, handicaps: {}, dictator: 1 }), moves: {} })).toThrow(
      'The option faction is exclusive, which only an option each seat chooses can be. Declare it in seatOptions.',
    );
  });
});

describe('the test kit', () => {
  it('starts a table with seat options and records them, so a replay deals the same seats', () => {
    const played = table(game, { seats: 3, seatOptions: { 1: { faction: 'green', handicap: 3 } } });
    expect(played.data.factions).toEqual({ 1: 'green', 2: 'red', 3: 'blue' });
    const recording = played.recording();
    expect(recording.seatOptions).toEqual({ 1: { faction: 'green', handicap: 3 } });
    expect(replay(game, JSON.parse(JSON.stringify(recording))).data).toEqual(played.data);
    expect(() => replay(game, { ...recording, seatOptions: {} })).toThrow('The recording ended in another position');
  });
});

describe('a seat option named like a built-in of every object (#2190 review F1)', () => {
  it('plays at its default for a seat that does not pick it', () => {
    const named = rules.game({
      name: 'Named',
      players: { min: 1, max: 2 },
      seatOptions: { constructor: { type: 'select', label: 'Car', default: 'ford', choices: [{ value: 'ford', label: 'Ford' }] }, toString: { type: 'number', label: 'Strings', default: 4 } },
      setup: ({ seatOptions }) => ({ factions: { 1: seatOptions[1]!.constructor }, handicaps: { 1: seatOptions[1]!.toString }, dictator: 1 }),
      moves: {},
      after: (_, { end }) => end({ draw: true }),
    });
    expect(start(named, { seed: 's', seats: 1, seatOptions: { 1: {} } }).state.data).toEqual({ factions: { 1: 'ford' }, handicaps: { 1: 4 }, dictator: 1 });
  });
});

describe('a world (#2190 review F6)', () => {
  it.each(['options', 'seatOptions'])('refuses %s, as no lobby seats it', (key) => {
    const world = worldRulesFor(defineSchema({ note: value<string>() }));
    expect(() => world.world({ name: 'Lasting', seats: 2, [key]: {}, setup: () => ({ note: '' }), moves: {} } as never)).toThrow(
      `Lasting declares ${key}, but a world cannot: it seats players as they arrive, with no lobby to choose in. Leave ${key} out.`,
    );
  });
});
