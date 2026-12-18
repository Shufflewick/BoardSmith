import { describe, it, expect } from 'vitest';
import { playRealtime, type InputLog, type RealtimeGame } from './index.js';

type Move = { dx: number; push?: boolean };

interface Race {
  positions: number[];
  pushes: number;
  publicDraws: number[];
  revealDraws: number[];
}

// Each seat moves by its input; every step draws once from each random source so a test can see both.
const race: RealtimeGame<Race, Move> = {
  seats: { min: 1, max: 8 },
  setup: ({ seats, publicRandom }) => ({
    positions: Array.from({ length: seats }, () => publicRandom.int(10)),
    pushes: 0,
    publicDraws: [],
    revealDraws: [],
  }),
  step: (state, { inputs, publicRandom, revealRandom }) => ({
    positions: state.positions.map((x, i) => x + (inputs.get(i + 1)?.dx ?? 0)),
    pushes: state.pushes + [...inputs.values()].filter((input) => input.push).length,
    publicDraws: [...state.publicDraws, publicRandom.int(1000)],
    revealDraws: [...state.revealDraws, revealRandom.int(1000)],
  }),
  outcome: () => null,
};

const log = (overrides: Partial<InputLog<Move>> = {}): InputLog<Move> => ({
  seed: 'race-1',
  seats: 3,
  steps: [
    { inputs: { 1: { dx: 2 }, 3: { dx: -1, push: true } }, reveal: 7 },
    { inputs: {}, reveal: 4_000_000_000 },
    { inputs: { 2: { dx: 5, push: true } }, reveal: 0 },
  ],
  ...overrides,
});

describe('playRealtime', () => {
  it('applies each step to the state the last one returned, giving each seat its own input', () => {
    const start = playRealtime(race, log({ steps: [] }));
    const end = playRealtime(race, log());
    expect(end.positions).toEqual([start.positions[0] + 2, start.positions[1] + 5, start.positions[2] - 1]);
    expect(end.pushes).toBe(2);
    expect(end.publicDraws).toHaveLength(3);
  });

  it('plays the same seed and input log to the same state every time', () => {
    expect(playRealtime(race, log())).toEqual(playRealtime(race, log()));
  });

  it('draws public randomness from the seed alone, so another seed plays differently', () => {
    const a = playRealtime(race, log());
    const b = playRealtime(race, log({ seed: 'race-2' }));
    expect(b.publicDraws).not.toEqual(a.publicDraws);
  });

  it('draws reveal randomness from the step\'s relay number, so it cannot be known before that step arrives', () => {
    const steps = log().steps;
    const changed = [steps[0], { ...steps[1], reveal: 5 }, steps[2]];
    const a = playRealtime(race, log());
    const b = playRealtime(race, log({ steps: changed }));
    expect(b.publicDraws).toEqual(a.publicDraws);
    expect(b.revealDraws[0]).toBe(a.revealDraws[0]);
    expect(b.revealDraws[1]).not.toBe(a.revealDraws[1]);
  });

  it('keeps the two random sources apart even when a seed is built to collide them', () => {
    // Joined with colons, seed "s:0" at step 7 and seed "s" at step 0 with reveal 7 would both read "s:0:7".
    const steps = Array.from({ length: 8 }, () => ({ inputs: {}, reveal: 7 }));
    const plain = playRealtime(race, log({ seed: 's', steps }));
    const crafted = playRealtime(race, log({ seed: 's:0', steps }));
    expect(crafted.publicDraws[7]).not.toBe(plain.revealDraws[0]);
  });

  it('plays on from a base state, numbering its steps from the step after the base, as from setup', () => {
    const steps = log().steps;
    const base = { step: 0, state: playRealtime(race, log({ steps: steps.slice(0, 1) })) };
    expect(playRealtime(race, log({ base, steps: steps.slice(1) }))).toEqual(playRealtime(race, log()));
  });

  it('plays no step once the match has ended, so the result it named cannot change', () => {
    const endsAfterAPush: RealtimeGame<Race, Move> = { ...race, outcome: (state) => (state.pushes > 0 ? { winners: [3] } : null) };
    const ended = playRealtime(endsAfterAPush, log({ steps: log().steps.slice(0, 1) }));
    expect(playRealtime(endsAfterAPush, log())).toEqual(ended);
  });

  describe('with bots', () => {
    // Each bot moves toward the seat after it, reading the state before the step and its own draw.
    const chasing: RealtimeGame<Race, Move> = {
      ...race,
      botInput: (state, { seat, random }) => {
        const target = state.positions[seat % state.positions.length];
        const here = state.positions[seat - 1];
        return here === target ? null : { dx: Math.sign(target - here), push: random.int(2) === 1 };
      },
    };
    const botLog = (steps: InputLog<Move>['steps']) => log({ steps });

    it('gives each bot seat the input botInput reads from the state before the step, beside the humans\' inputs', () => {
      const start = playRealtime(chasing, log({ steps: [] }));
      const end = playRealtime(chasing, botLog([{ inputs: { 1: { dx: 3 } }, bots: [2, 3], reveal: 9 }]));
      const toward = (seat: number) => Math.sign(start.positions[seat % 3] - start.positions[seat - 1]);
      expect(end.positions).toEqual([start.positions[0] + 3, start.positions[1] + toward(2), start.positions[2] + toward(3)]);
    });

    it('hands step the inputs in seat order, bots and humans alike, as a game that settles a contest by order reads them', () => {
      let seen: number[] = [];
      const ordered: RealtimeGame<Race, Move> = { ...chasing, botInput: () => ({ dx: 1 }), step: (state, step) => ((seen = [...step.inputs.keys()]), race.step(state, step)) };
      playRealtime(ordered, botLog([{ inputs: { 2: { dx: 1 } }, bots: [1, 3], reveal: 1 }]));
      expect(seen).toEqual([1, 2, 3]);
    });

    it('plays the same bot steps to the same state every time, the bots drawing only from the match', () => {
      const steps = Array.from({ length: 6 }, (_, index) => ({ inputs: {}, bots: [1, 2, 3], reveal: index }));
      expect(playRealtime(chasing, botLog(steps))).toEqual(playRealtime(chasing, botLog(steps)));
    });

    it('plays a step whose bots list is left out with no bots, so a seat leaves its bot at a step boundary', () => {
      const handedBack = botLog([{ inputs: {}, bots: [2], reveal: 1 }, { inputs: { 2: { dx: 5 } }, reveal: 2 }]);
      const humanOnly = botLog([{ inputs: {}, bots: [2], reveal: 1 }]);
      expect(playRealtime(chasing, handedBack).positions[1]).toBe(playRealtime(chasing, humanOnly).positions[1] + 5);
    });

    it('asks no bot for an input once the match has ended', () => {
      let asked = 0;
      const ends: RealtimeGame<Race, Move> = { ...chasing, outcome: () => ({ winners: [] }), botInput: () => (asked += 1, null) };
      playRealtime(ends, botLog([{ inputs: {}, bots: [1], reveal: 1 }]));
      expect(asked).toBe(0);
    });

    const refusals: Array<[string, RealtimeGame<Race, Move>, InputLog<Move>['steps'][number], RegExp]> = [
      ['bots in a game without botInput', race, { inputs: {}, bots: [1], reveal: 1 }, /step 0 names bot seats 1, but this game has no botInput/],
      ['an empty bots list, which must be left out', chasing, { inputs: {}, bots: [], reveal: 1 }, /step 0's bots must be left out when no bot plays/],
      ['bots out of order', chasing, { inputs: {}, bots: [3, 1], reveal: 1 }, /step 0's bots must list seats from 1 to 3 in order, each once, got \[3,1\]/],
      ['a bot seat twice', chasing, { inputs: {}, bots: [2, 2], reveal: 1 }, /step 0's bots must list seats from 1 to 3 in order, each once, got \[2,2\]/],
      ['a bot seat past the last', chasing, { inputs: {}, bots: [4], reveal: 1 }, /got \[4\]/],
      ['a fractional bot seat', chasing, { inputs: {}, bots: [1.5], reveal: 1 }, /got \[1\.5\]/],
      ['a human input for a bot seat', chasing, { inputs: { 2: { dx: 1 } }, bots: [2], reveal: 1 }, /step 0 has an input for seat 2, which a bot plays/],
    ];
    for (const [what, game, step, message] of refusals) {
      it(`refuses ${what}`, () => {
        expect(() => playRealtime(game, botLog([step]))).toThrow(message);
      });
    }
  });

  describe('from a scenario', () => {
    const lined: RealtimeGame<Race, Move> = {
      ...race,
      scenarios: {
        'Lined up': ({ seats, publicRandom }) => ({ ...race.setup({ seats, publicRandom }), positions: Array.from({ length: seats }, (_, i) => i * 100) }),
      },
    };

    it('starts from the scenario the log names in place of setup, then steps as usual', () => {
      const end = playRealtime(lined, log({ scenario: 'Lined up' }));
      expect(end.positions).toEqual([2, 105, 199]);
      expect(end.publicDraws).toEqual(playRealtime(race, log()).publicDraws);
    });

    it('starts from setup when the log names no scenario', () => {
      expect(playRealtime(lined, log())).toEqual(playRealtime(race, log()));
    });

    it('refuses a scenario the game does not declare, naming the ones it does', () => {
      expect(() => playRealtime(lined, log({ scenario: 'toString' }))).toThrow(
        'This game has no scenario named "toString". Its scenarios are "Lined up"; start one of those.',
      );
    });

    it('refuses a scenario in a game that declares none, saying where to add one', () => {
      expect(() => playRealtime(race, log({ scenario: 'Lined up' }))).toThrow(
        'This game has no scenario named "Lined up". It declares no scenarios: add one to realtimeGame.scenarios.',
      );
    });
  });

  describe('refuses a log it cannot play, saying what is wrong', () => {
    const refusals: Array<[string, InputLog<Move>, RegExp]> = [
      ['a seat count below one', log({ seats: 0 }), /seats must be a whole number of at least 1, got 0/],
      ['a fractional seat count', log({ seats: 2.5 }), /seats must be a whole number of at least 1, got 2\.5/],
      ['a seed that is not a string', log({ seed: 5 as unknown as string }), /seed must be a string/],
      ['an input for a seat past the last', log({ steps: [{ inputs: { 4: { dx: 1 } }, reveal: 1 }] }), /step 0 has an input for seat "4", but this game has seats 1 to 3/],
      ['an input for seat zero', log({ steps: [{ inputs: { 0: { dx: 1 } }, reveal: 1 }] }), /step 0 has an input for seat "0"/],
      ['steps that are not a list', log({ steps: null as unknown as [] }), /steps must be a list of steps/],
      ['a step that is not an object', log({ steps: [null as unknown as { inputs: {}; reveal: number }] }), /step 0 must be an object with inputs and reveal/],
      ['inputs given as a list', log({ steps: [{ inputs: [{ dx: 1 }] as unknown as {}, reveal: 1 }] }), /step 0's inputs must be an object keyed by seat number/],
      ['a fractional relay number', log({ steps: [{ inputs: {}, reveal: 1.5 }] }), /step 0's reveal must be a whole number from 0 to 4294967295, got 1\.5/],
      ['a relay number past 32 bits', log({ steps: [{ inputs: {}, reveal: 2 ** 32 }] }), /step 0's reveal must be a whole number from 0 to 4294967295/],
      ['a negative relay number', log({ steps: [{ inputs: {}, reveal: -1 }] }), /step 0's reveal must be a whole number/],
    ];
    for (const [what, bad, message] of refusals) {
      it(what, () => {
        expect(() => playRealtime(race, bad)).toThrow(message);
      });
    }
  });
});
