import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { Linter } from 'eslint';
import tseslintParser from '@typescript-eslint/parser';
import plugin from '../eslint-plugin/index.js';
import { enabledRules } from '../eslint-plugin/enabled-rules.test-helper.js';
import { SeededRandom } from '../utils/random.js';
import { playRealtime } from './index.js';
import type { StepRecord } from './protocol.js';
import { shove, type ShoveInput, type ShoveState } from './shove.test-helper.js';

const fixtureSource = readFileSync(new URL('./shove.test-helper.ts', import.meta.url), 'utf8');

type Step = StepRecord<ShoveInput>;
const play = (seats: number, steps: Step[], seed = 'shove-1'): ShoveState => playRealtime(shove, { seed, seats, steps });
const step = (inputs: Step['inputs'], reveal = 1): Step => ({ inputs, reveal });
const repeat = (count: number, inputs: Step['inputs']): Step[] => Array.from({ length: count }, () => step(inputs));
const at = (state: ShoveState, seat: number) => {
  const { x, y } = state.pawns[seat - 1];
  return { x, y };
};

describe('shove, the real-time test game', () => {
  it('starts each pawn on the top row, two cells apart, with no gem until the first step reveals one', () => {
    const start = play(4, []);
    expect(start.pawns.map(({ x, y }) => ({ x, y }))).toEqual([{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 4, y: 0 }, { x: 6, y: 0 }]);
    expect(start.gem).toBeNull();
  });

  it('refuses a seat count it has no starting cell for', () => {
    expect(() => play(5, [])).toThrow('Cannot play this match at 5 seats: this game plays at 1 to 4.');
  });

  it('moves a pawn one cell a step the way its seat holds, and stops it at the edge of the board', () => {
    expect(at(play(1, [...repeat(3, { 1: { move: 'left' } }), ...repeat(2, { 1: { move: 'down' } })]), 1)).toEqual({ x: 0, y: 2 });
    expect(at(play(1, repeat(10, { 1: { move: 'right' } })), 1)).toEqual({ x: 7, y: 0 });
  });

  it('blocks a pawn that walks into another without pushing', () => {
    const end = play(2, repeat(3, { 1: { move: 'right' } }));
    expect(at(end, 1)).toEqual({ x: 1, y: 0 });
    expect(at(end, 2)).toEqual({ x: 2, y: 0 });
  });

  it('shoves the other pawn one cell with a push, and that pawn loses its next 3 inputs', () => {
    const shoved = [step({ 1: { move: 'right' } }), step({ 1: { move: 'right', push: true }, 2: { move: 'down' } })];
    const after = (steps: number) => play(2, [...shoved, ...repeat(steps, { 2: { move: 'down' } })]);
    expect(at(after(0), 1)).toEqual({ x: 2, y: 0 });
    expect(at(after(0), 2)).toEqual({ x: 3, y: 0 });
    expect(at(after(2), 2)).toEqual({ x: 3, y: 0 });
    expect(at(after(3), 2)).toEqual({ x: 3, y: 1 });
  });

  it('stuns a shoved pawn for as many inputs when a later seat shoves it after it has acted', () => {
    const shoved = [step({ 3: { move: 'left' } }), step({ 3: { move: 'left', push: true } })];
    const after = (steps: number) => play(3, [...shoved, ...repeat(steps, { 2: { move: 'down' } })]);
    expect(at(after(0), 2)).toEqual({ x: 1, y: 0 });
    expect(at(after(3), 2)).toEqual({ x: 1, y: 0 });
    expect(at(after(4), 2)).toEqual({ x: 1, y: 1 });
  });

  it('moves nobody when the shoved pawn has a wall or another pawn behind it', () => {
    const atWall = play(4, [step({ 4: { move: 'right' } }), ...repeat(2, { 3: { move: 'right' } }), step({ 3: { move: 'right', push: true } })]);
    expect([at(atWall, 3), at(atWall, 4)]).toEqual([{ x: 6, y: 0 }, { x: 7, y: 0 }]);
    expect(atWall.pawns[3].stun).toBe(0);

    const inRow = play(3, [step({ 1: { move: 'right' }, 3: { move: 'left' } }), step({ 1: { move: 'right', push: true } })]);
    expect([at(inRow, 1), at(inRow, 2), at(inRow, 3)]).toEqual([{ x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }]);
  });

  it('ignores input it does not recognise, since inputs come from players\' browsers', () => {
    const odd = [{ move: 'sideways' }, { move: 5 }, 'right', null, ['right']] as unknown as ShoveInput[];
    for (const input of odd) {
      expect(at(play(1, [step({ 1: input })]), 1)).toEqual({ x: 0, y: 0 });
    }
  });

  it('reveals the gem from the relay number of the step that places it, so no browser can know it sooner', () => {
    const gems = [0, 1, 2, 3, 4, 5].map((reveal) => play(1, [step({}, reveal)]).gem);
    expect(new Set(gems.map((gem) => JSON.stringify(gem))).size).toBeGreaterThan(1);
    expect(play(1, [step({}, 3)]).gem).toEqual(gems[3]);
  });

  it('scores a pawn that reaches the gem and reveals the next gem on that same step', () => {
    const gem = play(1, [step({})]).gem!;
    const walk = [...repeat(gem.x, { 1: { move: 'right' } }), ...repeat(gem.y, { 1: { move: 'down' } })];
    const end = play(1, [step({}), ...walk]);
    expect(at(end, 1)).toEqual(gem);
    expect(end.pawns[0].score).toBe(1);
    expect(end.gem).not.toBeNull();
    expect(end.gem).not.toEqual(gem);
  });

  it('keeps every pawn on the board, on its own cell, and the gem on an empty cell, whatever the players do', () => {
    const moves = ['up', 'down', 'left', 'right'] as const;
    for (const seed of ['a', 'b', 'c', 'd', 'e']) {
      const random = new SeededRandom(seed);
      const steps = Array.from({ length: 120 }, () => step(
        Object.fromEntries([1, 2, 3, 4].map((seat) => [seat, { move: moves[random.nextInt(4)], push: random.nextInt(2) === 1 }])),
        random.nextInt(2 ** 32),
      ));
      for (let length = 1; length <= steps.length; length += 1) {
        const state = play(4, steps.slice(0, length), seed);
        const cells = state.pawns.map(({ x, y }) => `${x},${y}`);
        expect(new Set(cells).size, `pawns share a cell after ${length} steps of seed ${seed}`).toBe(4);
        for (const { x, y } of [...state.pawns, state.gem!]) {
          expect(x >= 0 && x < 8 && y >= 0 && y < 8, `off the board after ${length} steps of seed ${seed}`).toBe(true);
        }
        expect(cells, `gem under a pawn after ${length} steps of seed ${seed}`).not.toContain(`${state.gem!.x},${state.gem!.y}`);
      }
    }
  });

  it('is written in whole-number math, so it lints clean under configs.realtime', async () => {
    expect(await enabledRules(plugin.configs.realtime, 'src/rules/shove.ts')).toContain('@boardsmith/engine/whole-number-math');
    const messages = new Linter().verify(
      fixtureSource,
      [
        { files: ['**/*.ts'], languageOptions: { parser: tseslintParser, parserOptions: { ecmaVersion: 'latest', sourceType: 'module' } } },
        ...plugin.configs.realtime,
      ],
      'src/rules/shove.ts',
    );
    expect(messages).toEqual([]);
  });
});
