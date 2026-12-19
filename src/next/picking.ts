import { key, type PickOffer, type SeatOffers } from './moves.js';

const MAX_CANDIDATES = 30;

/** What to try for a pick: every option of a choice, and for a number, a list or text a bounded few. */
export function candidates(offer: PickOffer): unknown[] {
  switch (offer.kind) {
    case 'choose':
      return [...offer.options];
    case 'number':
      return Array.from({ length: Math.min(Math.floor(offer.max) - Math.ceil(offer.min) + 1, MAX_CANDIDATES) }, (_, i) => Math.ceil(offer.min) + i);
    case 'text':
      return ['x'.repeat(offer.minLength)];
    case 'chooseMany': {
      // A list holds each option once, so options that repeat are tried once.
      const from = offer.from.filter((option, i) => offer.from.findIndex((other) => key(other) === key(option)) === i);
      const found: unknown[][] = [];
      const grow = (start: number, picked: unknown[]) => {
        if (found.length >= MAX_CANDIDATES) return;
        if (picked.length >= offer.min) found.push(picked);
        if (picked.length === offer.max) return;
        for (let i = start; i < from.length; i += 1) grow(i + 1, [...picked, from[i]]);
      };
      grow(0, []);
      return found;
    }
  }
}

/** Each move a seat may make now, by seat. */
export function availableMoves(offers: Readonly<Record<number, SeatOffers>>): { readonly seat: number; readonly move: string }[] {
  return Object.entries(offers).flatMap(([seat, { moves }]) => moves.filter((offer) => offer.available).map((offer) => ({ seat: Number(seat), move: offer.move })));
}
