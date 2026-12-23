import { describe, expect, it } from 'vitest';
import { enteredSeats, pickForSeat, reseatOptions, reseatPicks } from './deal-form.js';
import type { DevTableShown } from './stepped-dev-table.js';

const choices = [{ value: 'red', label: 'Red' }, { value: 'blue', label: 'Blue' }, { value: 'green', label: 'Green' }, { value: 'gold', label: 'Gold' }];
const seatOptions: DevTableShown['seatOptions'] = [
  { id: 'faction', type: 'select', label: 'Faction', exclusive: true, choices, values: {} },
  { id: 'handicap', type: 'number', label: 'Handicap', default: 0, values: {} },
];
const picks = { 1: { faction: 'red', handicap: 1 }, 2: { faction: 'blue', handicap: 0 }, 3: { faction: 'green', handicap: 2 } };

describe("the dev bar's deal form", () => {
  it('takes a seat count as typed only once no more digits could follow, so typing 12 over 10 never passes through a table of 1 (#2190 review F2)', () => {
    expect(enteredSeats(2, { min: 2, max: 3 })).toBe(2);
    expect(enteredSeats(1, { min: 1, max: 12 })).toBeUndefined();
    expect(enteredSeats(12, { min: 1, max: 12 })).toBe(12);
    expect(enteredSeats(4, { min: 2, max: 3 })).toBeUndefined();
    expect(enteredSeats('' as never, { min: 2, max: 3 })).toBeUndefined();
  });

  it('swaps two seats when one picks the exclusive value the other holds, so the form never holds a duplicate', () => {
    expect(pickForSeat(seatOptions, picks, 3, 'faction', 'red')).toEqual({ 1: { faction: 'green', handicap: 1 }, 2: { faction: 'blue', handicap: 0 }, 3: { faction: 'red', handicap: 2 } });
    expect(pickForSeat(seatOptions, picks, 3, 'faction', 'gold')).toEqual({ ...picks, 3: { faction: 'gold', handicap: 2 } });
  });

  it('sets a value seats may share for that seat alone', () => {
    expect(pickForSeat(seatOptions, picks, 2, 'handicap', 1)).toEqual({ ...picks, 2: { faction: 'blue', handicap: 1 } });
  });

  it('keeps each seat its picks when the seat count changes, and gives an added seat an unused value and the defaults', () => {
    expect(reseatPicks(seatOptions, picks, 2)).toEqual({ 1: picks[1], 2: picks[2] });
    expect(reseatPicks(seatOptions, { 1: { faction: 'green', handicap: 1 }, 2: { faction: 'red', handicap: 0 } }, 3)).toEqual({ 1: { faction: 'green', handicap: 1 }, 2: { faction: 'red', handicap: 0 }, 3: { faction: 'blue', handicap: 0 } });
  });

  it('resets a seat that names a seat past the new count to its default, and keeps one still at the table', () => {
    const options: DevTableShown['options'] = [
      { id: 'ruler', type: 'seat', label: 'Ruler', default: 'last', value: 3 },
      { id: 'pile', type: 'number', label: 'Pile', default: 15, value: 9 },
    ];
    expect(reseatOptions(options, { ruler: 3, pile: 9 }, 3, 2)).toEqual({ ruler: 2, pile: 9 });
    expect(reseatOptions(options, { ruler: 1, pile: 9 }, 2, 3)).toEqual({ ruler: 1, pile: 9 });
  });

  it('moves a seat still at its default to the default of the new count, as a table with nothing chosen gives it (#2190 review F4)', () => {
    const options: DevTableShown['options'] = [{ id: 'ruler', type: 'seat', label: 'Ruler', default: 'last', value: 2 }];
    expect(reseatOptions(options, { ruler: 2 }, 2, 3)).toEqual({ ruler: 3 });
  });
});
