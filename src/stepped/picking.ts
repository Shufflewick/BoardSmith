import { key, type PickOffer, type SeatOffers, type Submission } from './moves.js';
import type { SeededRandom } from '../utils/random.js';

const MAX_CANDIDATES = 30;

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
        // Stop once too few options remain to reach min, or listing 40 of 40 tries 2^40 subsets.
        for (let i = start; i <= from.length - Math.max(1, offer.min - picked.length); i += 1) grow(i + 1, [...picked, from[i]]);
      };
      grow(0, []);
      return found;
    }
  }
}

export function availableMoves(offers: Readonly<Record<number, SeatOffers>>): { readonly seat: number; readonly move: string }[] {
  return Object.entries(offers).flatMap(([seat, { moves }]) => moves.filter((offer) => offer.available).map((offer) => ({ seat: Number(seat), move: offer.move })));
}

export interface RandomMove {
  readonly seat: number;
  readonly move: string;
  readonly picks: Record<string, unknown>;
}

// A move some seat may make, with picks chosen at random; a move whose picks run into a refusal is tried again a few times, then left for another.
export function pickRandomMove(
  ask: {
    offers(): Readonly<Record<number, SeatOffers>>;
    nextPick(partial: Omit<Submission, 'step'>): { readonly ok: true; readonly next: PickOffer | null } | { readonly ok: false };
  },
  random: SeededRandom,
): RandomMove | null {
  for (const { seat, move } of random.shuffle(availableMoves(ask.offers()))) {
    for (let tries = 0; tries < 5; tries += 1) {
      const picks: Record<string, unknown> = {};
      for (;;) {
        const result = ask.nextPick({ seat, move, picks });
        if (!result.ok) break;
        if (!result.next) return { seat, move, picks };
        picks[result.next.name] = random.pick(candidates(result.next));
      }
    }
  }
  return null;
}
