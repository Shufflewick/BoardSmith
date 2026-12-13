import { describe, expect, it } from 'vitest';
import { shove, type ShoveInput, type ShoveState } from '../../realtime/shove.test-helper.js';
import type { RealtimeGame } from '../../realtime/index.js';
import type { InputValue } from '../../realtime/protocol.js';
import { realtimeSmokeProblems, SMOKE_STEPS } from './realtime-smoke.js';

const asChecked = (game: RealtimeGame<ShoveState, ShoveInput>) => game as unknown as RealtimeGame<unknown, InputValue>;

describe('realtimeSmokeProblems', () => {
  it('passes a game that plays the same seed to the same states at both ends of its seat range', () => {
    expect(realtimeSmokeProblems(asChecked(shove))).toEqual([]);
  });

  it('plays each end of the seat range, twice each', () => {
    const seen: number[] = [];
    let steps = 0;
    realtimeSmokeProblems(asChecked({
      ...shove,
      setup: (setup) => {
        seen.push(setup.seats);
        return shove.setup(setup);
      },
      step: (state, step) => {
        steps += 1;
        return shove.step(state, step);
      },
    }));
    expect(seen).toEqual([1, 1, 4, 4]);
    expect(steps).toBe(SMOKE_STEPS * 4);
  });

  it('names the first step two plays split on, as a game that reads outside its state does', () => {
    let plays = 0;
    const drifting = asChecked({
      ...shove,
      seats: { min: 2, max: 2 },
      setup: (setup) => {
        plays += 1;
        return shove.setup(setup);
      },
      step: (state, step) => (plays === 2 && state.pawns[0].score === 0 && state.gem !== null ? { ...state, pawns: [{ ...state.pawns[0], score: 5 }, state.pawns[1]] } : shove.step(state, step)),
    });
    expect(realtimeSmokeProblems(drifting)).toEqual([
      'At 2 seat(s), playing the same seed and steps twice gave different states after step 1, so browsers playing the same match would split apart. ' +
        'Look for Math.random, a clock, or state kept outside the state the step returns.',
    ]);
  });

  it('plays a game with botInput again with a bot at every seat, so the bots\' own determinism is checked', () => {
    const asked = new Set<number>();
    const chasing = asChecked({
      ...shove,
      seats: { min: 2, max: 3 },
      botInput: (_state, { seat, random }) => {
        asked.add(seat);
        return { move: (['up', 'down', 'left', 'right'] as const)[random.int(4)] };
      },
    });
    expect(realtimeSmokeProblems(chasing)).toEqual([]);
    expect([...asked].sort()).toEqual([1, 2, 3]);
  });

  it('names the first step two plays with bots split on, as a bot that reads outside the state does', () => {
    let calls = 0;
    const restless = asChecked({ ...shove, seats: { min: 1, max: 1 }, botInput: () => ({ move: (calls += 1) % 3 === 0 ? 'down' : 'right' }) });
    expect(realtimeSmokeProblems(restless)).toEqual([
      expect.stringMatching(/^At 1 seat\(s\) with a bot at every seat, playing the same seed and steps twice gave different states after step \d+/),
    ]);
  });

  it('reports a step that throws or a state that is not whole-number JSON, rather than stopping', () => {
    const fractional = asChecked({ ...shove, seats: { min: 1, max: 1 }, step: (state) => ({ ...state, gem: { x: 0.5, y: 0 } }) });
    expect(realtimeSmokeProblems(fractional)).toEqual([expect.stringMatching(/^At 1 seat\(s\), playing 200 steps with no input failed: .* but state\.gem\.x is 0\.5\.$/)]);
  });
});
