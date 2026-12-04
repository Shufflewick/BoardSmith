import { describe, expect, it } from 'vitest';
import { firstDifference, playRealtime } from './index.js';
import { stateChecksum } from './protocol.js';
import { shove } from './shove.test-helper.js';

const still = { inputs: {}, reveal: 3 };
const shoveAfter = (steps: number) =>
  playRealtime(shove, { seed: 's', seats: 2, steps: [...Array.from({ length: steps }, () => ({ inputs: { 1: { move: 'down' as const } }, reveal: 3 })), still] });

describe('stateChecksum', () => {
  it('gives equal states the same checksum, however they were built', () => {
    expect(stateChecksum(shoveAfter(3))).toBe(stateChecksum(JSON.parse(JSON.stringify(shoveAfter(3)))));
    expect(stateChecksum({ a: 1, b: undefined })).toBe(stateChecksum({ a: 1 }));
    expect(stateChecksum({ a: 1, b: { c: 2, d: 3 } })).toBe(stateChecksum({ b: { d: 3, c: 2 }, a: 1 }));
  });

  it('gives states that differ anywhere a different whole-number checksum from 0 to 2^32 - 1', () => {
    const checksums = [0, 1, 2, 3].map((steps) => stateChecksum(shoveAfter(steps)));
    expect(new Set(checksums).size).toBe(4);
    for (const checksum of checksums) expect(Number.isInteger(checksum) && checksum >= 0 && checksum < 2 ** 32).toBe(true);
    const variants = [{ a: [1, 2] }, { a: [2, 1] }, { a: [12] }, { a: ['1', 2] }, { a: { 0: 1, 1: 2 } }, { a: [1, 2], b: null }, { a: [1, 2, null] }];
    expect(new Set(variants.map(stateChecksum)).size).toBe(variants.length);
  });

  describe('refuses a state every browser could not hold the same, naming where', () => {
    const refusals: Array<[string, unknown, string]> = [
      ['a fraction', { pawns: [{ x: 1.5 }] }, 'state.pawns[0].x is 1.5'],
      ['a number that is not finite', { speed: Number.NaN }, 'state.speed is NaN'],
      ['a Map', { units: new Map() }, 'state.units is a Map'],
      ['a class instance', { at: new (class Cell {})() }, 'state.at is a Cell'],
      ['a function', { next: () => 1 }, 'state.next is a function'],
      ['a missing list entry', { cells: [1, undefined] }, 'state.cells[1] is undefined'],
      ['a hole in a list', { cells: new Array(2) }, 'state.cells[0] is undefined'],
      ['an unsafe whole number', { big: 2 ** 60 }, `state.big is ${2 ** 60}`],
    ];
    for (const [what, state, where] of refusals) {
      it(what, () => {
        expect(() => stateChecksum(state)).toThrow(
          `A real-time game's state must be plain JSON (objects, lists, strings, true, false, null and safe whole numbers), so every browser holds and checks the same state, but ${where}.`,
        );
      });
    }
  });
});

describe('firstDifference', () => {
  it('finds nothing between equal states, treating a key set to undefined as absent', () => {
    expect(firstDifference(shoveAfter(2), JSON.parse(JSON.stringify(shoveAfter(2))))).toBeNull();
    expect(firstDifference({ a: 1, b: undefined }, { a: 1 })).toBeNull();
  });

  it('names the first place two states differ, with the value each holds there', () => {
    expect(firstDifference(shoveAfter(1), shoveAfter(2))).toEqual({ path: 'state.pawns[0].y', a: 1, b: 2 });
    expect(firstDifference({ a: [1, 2] }, { a: [1, 2, 3] })).toEqual({ path: 'state.a[2]', a: undefined, b: 3 });
    expect(firstDifference({ a: 1 }, { a: 1, z: { q: 1 } })).toEqual({ path: 'state.z', a: undefined, b: { q: 1 } });
    expect(firstDifference({ a: [1] }, { a: { 0: 1 } })).toEqual({ path: 'state.a', a: [1], b: { 0: 1 } });
    expect(firstDifference(1, 2)).toEqual({ path: 'state', a: 1, b: 2 });
  });
});
