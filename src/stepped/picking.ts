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
      const from = distinct(offer.from);
      // Answers are taken in turn by their first option, or option 0 would fill every slot of a long list.
      const byFirst: Generator<unknown[]>[] = [];
      if (offer.max >= 1) for (let first = 0; first <= from.length - Math.max(1, offer.min); first += 1) byFirst.push(answers(from, offer, first + 1, [from[first]]));
      const found: unknown[][] = offer.min === 0 ? [[]] : [];
      while (found.length < MAX_CANDIDATES && byFirst.length > 0) {
        for (let i = 0; i < byFirst.length && found.length < MAX_CANDIDATES; ) {
          const next = byFirst[i]!.next();
          if (next.done) byFirst.splice(i, 1);
          else {
            found.push(next.value);
            i += 1;
          }
        }
      }
      return found;
    }
  }
}

// A list holds each option once, so options that repeat are tried once.
const distinct = (from: readonly unknown[]): unknown[] => from.filter((option, i) => from.findIndex((other) => key(other) === key(option)) === i);

function* answers(from: readonly unknown[], offer: { readonly min: number; readonly max: number }, start: number, picked: unknown[]): Generator<unknown[]> {
  if (picked.length >= offer.min) yield picked;
  if (picked.length === offer.max) return;
  // Stop once too few options remain to reach min, or listing 40 of 40 tries 2^40 subsets.
  for (let i = start; i <= from.length - Math.max(1, offer.min - picked.length); i += 1) yield* answers(from, offer, i + 1, [...picked, from[i]]);
}

function randomAnswer(offer: PickOffer, random: SeededRandom): unknown {
  if (offer.kind !== 'chooseMany') return random.pick(candidates(offer));
  const from = distinct(offer.from);
  return random.shuffle(from).slice(0, offer.min + random.nextInt(Math.min(offer.max, from.length) - offer.min + 1));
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
        picks[result.next.name] = randomAnswer(result.next, random);
      }
    }
  }
  return null;
}
