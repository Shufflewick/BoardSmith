import { piece, value, type StateOf } from './schema.js';

export type Suit = 'H' | 'D' | 'C' | 'S';

/** A playing card's fields, rank 1 (ace) to 13 (king). Spread them into a card that carries more: `piece({ ...cardFields, by: value<number>() })`. */
export const cardFields = { rank: value<number>(), suit: value<Suit>() };

/** Each suit in words. */
export const suitNames = { H: 'hearts', D: 'diamonds', C: 'clubs', S: 'spades' } as const satisfies Record<Suit, string>;

const RANK_NAMES: Readonly<Record<number, string>> = { 1: 'Ace', 11: 'Jack', 12: 'Queen', 13: 'King' };

/** A playing card's name, as players say it: "Queen of hearts". A card of your own that spreads `cardFields` takes it too: `piece({ ...cardFields, by: value<number>() }, { name: cardName })`. */
export function cardName({ rank, suit }: { readonly rank: number; readonly suit: Suit }): string {
  return `${RANK_NAMES[rank] ?? rank} of ${suitNames[suit]}`;
}

/** A card from a standard 52-card deck, named by `cardName`. */
export const standardCard = piece(cardFields, { name: cardName });
export type StandardCard = StateOf<typeof standardCard>;

/** A standard 52-card deck keyed by new ids: ace to king of hearts, then diamonds, clubs and spades. */
export function standardDeck(newId: () => string): Record<string, StandardCard> {
  const deck: Record<string, StandardCard> = {};
  for (const suit of ['H', 'D', 'C', 'S'] as const) for (let rank = 1; rank <= 13; rank += 1) deck[newId()] = { rank, suit };
  return deck;
}

/** One seat's hand from a per-seat field of hands. */
export function handOf<H>(hands: Readonly<Record<number, H>>, seat: number): H {
  const hand = hands[seat];
  if (hand === undefined) throw new Error(`Seat ${seat} has no hand: this game deals to seats ${Object.keys(hands).join(', ')}.`);
  return hand;
}

/** Take a piece out of one zone and put it in another under the same id. */
export function movePiece<P>(from: Record<string, P>, to: Record<string, P>, id: string): P {
  const moving = from[id];
  if (moving === undefined) throw new Error(`There is no piece ${id} in that zone to move.`);
  delete from[id];
  to[id] = moving;
  return moving;
}

/** The seat after this one in turn order, from the last of `seats` back to seat 1. */
export function nextSeat(seat: number, seats: number): number {
  if (!Number.isInteger(seat) || seat < 1 || seat > seats) throw new Error(`Seat ${seat} is not at this table of ${seats} seats.`);
  return (seat % seats) + 1;
}
