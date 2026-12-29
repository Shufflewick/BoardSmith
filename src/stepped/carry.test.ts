import { describe, expect, expectTypeOf, it } from 'vitest';
import { applyChanges, CARRY_MAX_PART_BYTES, defineSchema, rulesFor, start, value, worldRulesFor, type Carried, type Json } from './index.js';
import { rulesWire } from './wire.js';
import { table } from './testing.js';
import { caravan } from './examples/caravan.js';

// A game that ends at once, carrying whatever note its setup was given.
const schema = defineSchema({ note: value<string>() });
const rules = rulesFor(schema);

function text(stored: Json): string {
  if (typeof stored !== 'string') throw new Error(`A note is text, got ${JSON.stringify(stored)}.`);
  if (stored.startsWith('!')) throw new Error('A note never starts with "!".');
  return stored;
}

const noted = rules.game({
  name: 'Notes',
  players: { min: 1, max: 2 },
  // Setup before carry: a named parser types carried wherever carry sits.
  setup: ({ carried }) => {
    expectTypeOf(carried).toEqualTypeOf<Carried<never, string> | null>();
    return { note: carried?.seats[1] ?? 'fresh' };
  },
  carry: { perSeat: text, of: (state) => ({ seats: { 1: state.note, 2: state.note } }) },
  moves: {},
  after: (_, { end }) => end({ draw: true }),
});

const sent = <X>(value: X): X => JSON.parse(JSON.stringify(value)) as X;

describe('what a campaign carries from one sitting to the next', () => {
  it('refuses at the game’s end a value its own parser rejects, so the host refuses the ending move', () => {
    expect(() => table(noted, { seats: 1, carried: { shared: null, seats: { 1: '!' } } })).toThrow('Notes\'s carried value for seat 1 does not fit its carry: A note never starts with "!".');
    const late = rules.game({ name: 'Late', players: { min: 1, max: 1 }, carry: { perSeat: text, of: () => ({ seats: { 1: '!late' } }) }, setup: () => ({ note: '' }), moves: {}, after: (_, { end }) => end({ draw: true }) });
    expect(() => table(late, { seats: 1 }).carry()).toThrow('Late\'s carried value for seat 1 does not fit its carry: A note never starts with "!".');
  });

  it('refuses the move that ends the game when what it would carry does not fit, so no host is left holding an ended game it cannot carry', () => {
    const ending = rules.game({
      name: 'Ending',
      players: { min: 1, max: 1 },
      carry: { perSeat: text, of: (state) => ({ seats: { 1: state.note } }) },
      setup: () => ({ note: '' }),
      moves: {
        write: rules
          .move({ label: 'Write', who: () => 1 })
          .text('text', () => ({ minLength: 1, maxLength: 10 }))
          .apply(({ draft, picks, end }) => {
            draft.note = picks.text;
            end({ draw: true });
          }),
      },
    });
    const refused = 'Ending\'s carried value for seat 1 does not fit its carry: A note never starts with "!".';
    expect(table(ending, { seats: 1 }).refusal(1, 'write', { text: '!no' })).toBe(refused);
    const { state } = rulesWire(ending).setup({ seed: 's', seats: 1, options: {}, seatOptions: {}, carried: null });
    expect(rulesWire(ending).play(state, [], { seat: 1, move: 'write', picks: { text: '!no' }, step: 0 })).toEqual({ ok: false, reason: refused });
    table(ending, { seats: 1 }).play(1, 'write', { text: 'yes' });
  });

  it('refuses a part of carry the game reads nothing back for, as setup refuses one given', () => {
    const stray = rules.game({ name: 'Stray', players: { min: 1, max: 1 }, carry: { perSeat: text, of: () => ({ seats: { 1: 'a' }, shared: 'b' }) as never }, setup: () => ({ note: '' }), moves: {}, after: (_, { end }) => end({ draw: true }) });
    expect(() => table(stray, { seats: 1 }).carry()).toThrow('Stray carries no carried shared value, but its carry.of gave one. Leave it out.');
  });

  it('refuses a part over the cap, naming its size and the cap', () => {
    const big = rules.game({ name: 'Big', players: { min: 1, max: 1 }, carry: { shared: text, of: () => ({ shared: 'x'.repeat(CARRY_MAX_PART_BYTES - 1) }) }, setup: () => ({ note: '' }), moves: {}, after: (_, { end }) => end({ draw: true }) });
    expect(CARRY_MAX_PART_BYTES).toBe(8192);
    expect(() => table(big, { seats: 1 }).carry()).toThrow(`Big's carried shared value is ${CARRY_MAX_PART_BYTES + 1} bytes as JSON, over the ${CARRY_MAX_PART_BYTES} a host stores for each part. Carry less.`);
  });

  it('refuses a stored value missing a seat, and one for a game that carries nothing', () => {
    expect(() => table(noted, { seats: 2, carried: { shared: null, seats: { 1: 'a' } } })).toThrow("Notes's carried seats must hold one entry for each seat, 1, 2, got 1.");
    const plain = rules.game({ name: 'Plain', players: { min: 1, max: 1 }, setup: (tools) => {
      expectTypeOf(tools).not.toHaveProperty('carried');
      return { note: '' };
    }, moves: {}, after: (_, { end }) => end({ draw: true }) });
    expect(() => start(plain, { seed: 's', seats: 1, carried: { shared: null, seats: { 1: null } } })).toThrow('Plain carries nothing from one sitting to the next, so it cannot start from a carried value.');
    expect(() => table(plain, { seats: 1 }).carry()).toThrow('Plain carries nothing from one sitting to the next.');
  });

  it('types what of returns from the parsers', () => {
    rules.game({
      name: 'Typed',
      players: { min: 1, max: 1 },
      // @ts-expect-error of must return the type the parser reads back, a string here
      carry: { shared: text, of: () => ({ shared: 3 }) },
      setup: () => ({ note: '' }),
      moves: {},
    });
  });

  it('has no carry for a world, whose state already lasts', () => {
    expect(() =>
      worldRulesFor(schema).world({
        name: 'Lasting',
        seats: 2,
        // @ts-expect-error a world cannot declare carry: its state already lasts
        carry: { shared: text, of: () => ({ shared: '' }) },
        setup: () => ({ note: '' }),
        moves: {},
      }),
    ).toThrow('Lasting declares carry, but a world cannot: its state already lasts. Leave carry out.');
  });

  it('crosses the wire as JSON: a sitting starts from what the last carried, which the move that ended it left', () => {
    const wire = rulesWire(caravan);
    const sitting = { seed: 'w', seats: 1, options: {}, seatOptions: {} };
    let { state, carried } = sent(wire.setup({ ...sitting, carried: null }));
    for (const spend of [1, 1, 1]) {
      expect(carried).toBeNull();
      const played = sent(wire.play(state, [], { seat: 1, move: 'travel', picks: { spend }, step: state.steps[1]! }));
      if (!played.ok) throw new Error(played.reason);
      state = applyChanges(state, played.changes) as typeof state;
      ({ carried } = played);
    }
    expect(carried).toEqual({ shared: 3, seats: { 1: 3 } });
    expect(sent(wire.setup({ ...sitting, carried })).state.data).toMatchObject({ supplies: 5, renown: { 1: 3 } });
  });
});
