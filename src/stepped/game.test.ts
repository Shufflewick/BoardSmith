import { describe, expect, expectTypeOf, it } from 'vitest';
import { defineSchema, nextPick, play, rulesFor, start, value } from './index.js';

const schema = defineSchema({ target: value<number>(), mode: value<string>(), tally: value<number>(), turn: value<number>() });
const rules = rulesFor(schema);

const cheer = rules.move({ label: 'Cheer', who: (state) => state.turn }).apply(({ draft }) => {
  draft.tally += 1;
});

const game = rules.game({
  name: 'Cheering',
  players: { min: 2, max: 3 },
  options: {
    target: { type: 'number', label: 'Target score', default: 121, min: 61, max: 121, step: 60 },
    mode: { type: 'select', label: 'Mode', default: 'calm', choices: [{ value: 'calm', label: 'Calm' }, { value: 'loud', label: 'Loud' }] },
    fast: { type: 'boolean', label: 'Fast', default: false },
  },
  setup: ({ options }) => {
    expectTypeOf(options.target).toEqualTypeOf<number>();
    expectTypeOf(options.mode).toEqualTypeOf<'calm' | 'loud'>();
    expectTypeOf(options.fast).toEqualTypeOf<boolean>();
    return { target: options.target, mode: options.mode, tally: 0, turn: 1 };
  },
  moves: { cheer },
});

describe('a game states its name, its players and its options once', () => {
  it('starts with each option at its default unless one is chosen', () => {
    expect(start(game, { seed: 's', seats: 2 }).state.data).toMatchObject({ target: 121, mode: 'calm' });
    expect(start(game, { seed: 's', seats: 3, options: { target: 61, mode: 'loud' } }).state.data).toMatchObject({ target: 61, mode: 'loud' });
  });

  it('takes a value a fractional step reaches, within rounding', () => {
    const tenths = rules.game({
      name: 'Tenths',
      players: { min: 1, max: 1 },
      options: { rate: { type: 'number', label: 'Rate', default: 0.3, min: 0.1, max: 1, step: 0.1 } },
      setup: ({ options }) => ({ target: options.rate, mode: '', tally: 0, turn: 1 }),
      moves: {},
    });
    expect(start(tenths, { seed: 's', seats: 1, options: { rate: 0.7 } }).state.data.target).toBe(0.7);
    expect(() => start(tenths, { seed: 's', seats: 1, options: { rate: 0.75 } })).toThrow('takes a number from 0.1 to 1 in steps of 0.1, not 0.75');
  });

  it('refuses a seat count outside its players', () => {
    expect(() => start(game, { seed: 's', seats: 4 })).toThrow('Cheering is played by 2 to 3 players, so it cannot start with 4 seats.');
  });

  it.each([
    [{ target: 90 }, 'The option target takes a number from 61 to 121 in steps of 60, not 90.'],
    [{ target: '61' }, 'The option target takes a number from 61 to 121 in steps of 60, not "61".'],
    [{ mode: 'quiet' }, 'The option mode takes one of "calm", "loud", not "quiet".'],
    [{ fast: 'yes' }, 'The option fast takes true or false, not "yes".'],
    [{ speed: 3 }, 'Cheering has no option named speed. Its options are target, mode, fast.'],
  ])('refuses the chosen options %j', (options, reason) => {
    expect(() => start(game, { seed: 's', seats: 2, options })).toThrow(reason);
  });

  it.each([
    [{ min: 0, max: 2 }, 'Cheering declares players from 0 to 2: give whole numbers with 1 <= min <= max.'],
    [{ min: 3, max: 2 }, 'Cheering declares players from 3 to 2: give whole numbers with 1 <= min <= max.'],
  ])('refuses players %j', (players, reason) => {
    expect(() => rules.game({ name: 'Cheering', players, setup: () => ({ target: 0, mode: '', tally: 0, turn: 1 }), moves: {} })).toThrow(reason);
  });

  it('refuses a scenario with no name, which the dev bar could not pick (#2184 review F7)', () => {
    const setup = () => ({ target: 0, mode: '', tally: 0, turn: 1 });
    expect(() => rules.game({ name: 'Cheering', players: { min: 1, max: 2 }, setup, scenarios: { ' ': setup }, moves: {} })).toThrow('Cheering declares a scenario with no name. Give each scenario the name dev lists it by.');
  });

  it('refuses scenarios in a world when the rules load, since dev bundles them without a type check (#2191)', () => {
    const setup = () => ({ target: 0, mode: '', tally: 0, turn: 1 });
    // @ts-expect-error a world cannot declare scenarios: it has one lasting state
    expect(() => rules.world({ name: 'Lasting', seats: 2, setup, scenarios: { late: setup }, moves: {} })).toThrow(
      'Lasting declares scenarios, but a world cannot: it has one lasting state, not tables dealt from a setup. Leave scenarios out.',
    );
  });

  it('lets a world, whose seats can often all act at once, turn the waiting marker off (#2222 review F2)', () => {
    const setup = () => ({ target: 0, mode: '', tally: 0, turn: 1 });
    expect(rules.world({ name: 'Lasting', seats: 2, setup, moves: {}, waitingMarker: false }).waitingMarker).toBe(false);
  });

  it.each(['timer', 'work', 'bot', 'tutorial', 'result', 'mvoes'])('refuses %s in a world when the rules load, as a key rules.world does not take (#2191 review F1)', (key) => {
    const setup = () => ({ target: 0, mode: '', tally: 0, turn: 1 });
    expect(() => rules.world({ name: 'Lasting', seats: 2, setup, moves: {}, ...({ [key]: {} } as {}) })).toThrow(
      `Lasting declares ${key}, which rules.world does not take. It takes name, moves, derived, waitingMarker, seats, setup, after, presence, referral and wakes; leave ${key} out.`,
    );
  });

  it.each([
    [{ type: 'number', label: 'Target', default: 50, min: 61, max: 121 }, 'The option target has default 50, which it does not take: it takes a number from 61 to 121.'],
    [{ type: 'select', label: 'Mode', default: 'x', choices: [] }, 'The option target has no choices. Give it a list of { value, label }.'],
    [{ type: 'boolean', label: '', default: true }, 'The option target has no label. Give it the label a player sees.'],
  ] as const)('refuses the option declaration %j', (declared, reason) => {
    expect(() =>
      rules.game({ name: 'Cheering', players: { min: 1, max: 2 }, options: { target: declared as never }, setup: () => ({ target: 0, mode: '', tally: 0, turn: 1 }), moves: {} }),
    ).toThrow(reason);
  });
});

describe('dev and test refuse rules that are not pure', () => {
  const opening = (moves: Parameters<typeof rules.game>[0]['moves']) =>
    rules.game({ name: 'Impure', players: { min: 1, max: 1 }, setup: () => ({ target: 0, mode: '', tally: 0, turn: 1 }), moves });

  it('names the move that keeps state in a module variable', () => {
    let cheers = 0;
    const counting = opening({
      count: rules.move({ label: 'Count', who: () => 1 }).apply(({ draft }) => {
        cheers += 1;
        draft.tally = cheers;
      }),
    });
    expect(() => play(counting, start(counting, { seed: 's', seats: 1 }).state, { seat: 1, move: 'count', picks: {}, step: 0 })).toThrow(
      'Move "count" gave a different result when run twice from the same state, so it depends on something outside the game state, such as a module variable. Keep everything the rules remember in the game state.',
    );
  });

  it.each([
    ['Math.random', () => Math.random()],
    ['Date.now', () => Date.now()],
    ['the clock (new Date())', () => new Date().getTime()],
    ['setTimeout', () => setTimeout(() => {}, 0) as unknown as number],
    ['fetch', () => (fetch('https://example.com'), 0)],
    ['crypto.getRandomValues', () => crypto.getRandomValues(new Uint8Array(1))[0]!],
  ])('names the move that calls %s', (what, impure) => {
    const rolling = opening({
      roll: rules.move({ label: 'Roll', who: () => 1 }).apply(({ draft }) => {
        draft.tally = impure();
      }),
    });
    const state = start(rolling, { seed: 's', seats: 1 }).state;
    expect(() => play(rolling, state, { seat: 1, move: 'roll', picks: {}, step: 0 })).toThrow(`Move "roll" called ${what}.`);
    expect(Date.now()).toBeGreaterThan(0);
    expect(new Date(0).getTime()).toBe(0);
    expect(typeof Math.random()).toBe('number');
  });

  it('names the move whose pick options call Math.random', () => {
    const picking = opening({
      pick: rules
        .move({ label: 'Pick', who: () => 1 })
        .choose('n', () => [Math.floor(Math.random() * 3)])
        .apply(() => {}),
    });
    expect(() => nextPick(picking, start(picking, { seed: 's', seats: 1 }).state, { seat: 1, move: 'pick', picks: {} })).toThrow('Move "pick" called Math.random.');
  });

  it('names the setup when it calls Math.random', () => {
    const shuffled = rules.game({ name: 'Impure', players: { min: 1, max: 1 }, setup: () => ({ target: Math.random(), mode: '', tally: 0, turn: 1 }), moves: {} });
    expect(() => start(shuffled, { seed: 's', seats: 1 })).toThrow('The setup called Math.random.');
  });
});

describe('a game ends by itself', () => {
  it("throws when a game's move calls end, which only a world has", () => {
    const resigning = rules.game({
      name: 'Resigning',
      players: { min: 2, max: 2 },
      setup: () => ({ target: 0, mode: '', tally: 0, turn: 1 }),
      moves: { resign: rules.move({ label: 'Resign', who: () => [1, 2] }).apply(({ end }) => end()) },
    });
    expect(() => play(resigning, start(resigning, { seed: 's', seats: 2 }).state, { seat: 1, move: 'resign', picks: {}, step: 0 })).toThrow(
      'Resigning called end(), which ends a persistent world. A game ends by itself once no seat has a move: leave every move unavailable instead.',
    );
  });
});
