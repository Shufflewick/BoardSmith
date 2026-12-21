import { describe, expect, it } from 'vitest';
import { createState, defineSchema, handOf, movePiece, nextSeat, perSeat, standardCard, standardDeck, zone } from './index.js';

const schema = defineSchema({ deck: zone(standardCard, { see: 'nobody' }), hands: perSeat(zone(standardCard), { see: 'owner' }) });

describe('a standard deck', () => {
  it('holds each of the 52 cards once, under new ids', () => {
    let next = 0;
    const deck = standardDeck(() => `c${(next += 1)}`);
    expect(Object.keys(deck)).toHaveLength(52);
    expect(new Set(Object.values(deck).map((c) => `${c.rank}${c.suit}`)).size).toBe(52);
    expect(deck.c1).toEqual({ rank: 1, suit: 'H' });
    expect(deck.c52).toEqual({ rank: 13, suit: 'S' });
  });
});

describe('hands', () => {
  const state = createState({ schema, seed: 'hands', seats: 2, setup: ({ newId, perSeat: eachSeat }) => ({ deck: standardDeck(newId), hands: eachSeat(() => ({})) }) });

  it("finds a seat's hand, and refuses a seat that has none", () => {
    expect(handOf(state.data.hands, 2)).toEqual({});
    expect(() => handOf(state.data.hands, 3)).toThrow('Seat 3 has no hand: this game deals to seats 1, 2.');
  });

  it('moves a piece from one zone to another under the same id, and refuses one the zone lacks', () => {
    const deck = { only: { rank: 13, suit: 'S' as const } };
    const hand: Record<string, { rank: number; suit: 'S' }> = {};
    expect(movePiece(deck, hand, 'only')).toEqual({ rank: 13, suit: 'S' });
    expect(hand).toEqual({ only: { rank: 13, suit: 'S' } });
    expect(deck).toEqual({});
    expect(() => movePiece(deck, hand, 'only')).toThrow('There is no piece only in that zone to move.');
  });
});

describe('turn order', () => {
  it('passes to the next seat, and from the last back to the first', () => {
    expect(nextSeat(1, 3)).toBe(2);
    expect(nextSeat(3, 3)).toBe(1);
    expect(() => nextSeat(4, 3)).toThrow('Seat 4 is not at this table of 3 seats.');
  });
});
