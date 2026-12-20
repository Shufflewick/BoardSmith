import { describe, expect, it } from 'vitest';
import { checkGame, replay, table } from '../testing.js';
import { caravan, FIRST_SUPPLIES, RESUPPLY } from './caravan.js';

describe('the caravan campaign', () => {
  it('starts its second sitting with what the first left', () => {
    const first = table(caravan, { seats: 2 });
    expect(first.data.supplies).toBe(FIRST_SUPPLIES);
    first.play(1, 'travel', { spend: 3 });
    first.play(2, 'travel', { spend: 1 });
    first.play(1, 'travel', { spend: 0 });
    const carried = first.carry();
    expect(carried).toEqual({ shared: 2, seats: { 1: 3, 2: 1 } });

    const second = table(caravan, { seats: 2, carried });
    expect(second.data.supplies).toBe(2 + RESUPPLY);
    expect(second.data.renown).toEqual({ 1: 3, 2: 1 });
  });

  it('gives a seat with no stored value, such as a guest, a fresh start', () => {
    const second = table(caravan, { seats: 2, carried: { shared: 1, seats: { 1: 5, 2: null } } });
    expect(second.data.renown).toEqual({ 1: 5, 2: 0 });
  });

  it('refuses to carry before the journey is over', () => {
    expect(() => table(caravan, { seats: 1 }).carry()).toThrow('Caravan has not ended, so it carries nothing yet.');
  });

  it('refuses a stored value its parser rejects, naming the part', () => {
    expect(() => table(caravan, { seats: 1, carried: { shared: -1, seats: { 1: 0 } } })).toThrow(
      "Caravan's carried shared value does not fit its carry: The caravan’s supplies must be a whole number of at least 0, got -1.",
    );
  });

  it('replays a recording of a carried sitting from what it carried', () => {
    const sitting = table(caravan, { seats: 1, carried: { shared: 9, seats: { 1: 2 } } });
    sitting.play(1, 'travel', { spend: 2 });
    expect(replay(caravan, sitting.recording()).data).toMatchObject({ supplies: 9, renown: { 1: 4 } });
  });

  it('passes the checks every game needs, which carry from each random game that ends', () => {
    expect(checkGame(caravan, { maxStateBytes: 4096 }).positions).toBeGreaterThan(0);
  });
});
