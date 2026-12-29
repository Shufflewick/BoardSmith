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
      return spreadAnswers(from, sizesOf(offer, from.length));
    }
  }
}

// A list holds each option once, so options that repeat are tried once.
const distinct = (from: readonly unknown[]): unknown[] => from.filter((option, i) => from.findIndex((other) => key(other) === key(option)) === i);

const sizesOf = (offer: { readonly min: number; readonly max: number }, options: number) => ({ min: Math.max(0, Math.ceil(offer.min)), max: Math.min(Math.floor(offer.max), options) });

// Even steps through each size's answers, so a long list tries late options and every size, not only those starting with option 0.
function spreadAnswers(from: readonly unknown[], sizes: { readonly min: number; readonly max: number }): unknown[][] {
  const choose = binomials(from.length, sizes.max);
  const bySize = Array.from({ length: Math.max(0, sizes.max - sizes.min + 1) }, (_, i) => ({ size: sizes.min + i, count: choose[from.length]![sizes.min + i]!, taken: 0n }));
  for (let left = MAX_CANDIDATES; left > 0 && bySize.some(({ count, taken }) => taken < count); ) {
    for (const one of bySize) {
      if (left > 0 && one.taken < one.count) {
        one.taken += 1n;
        left -= 1;
      }
    }
  }
  return bySize.flatMap(({ size, count, taken }) => Array.from({ length: Number(taken) }, (_, i) => nthAnswer(from, size, (BigInt(i) * count) / taken, choose)));
}

// bigint, since 60 options already have more answers than a number holds exactly.
function binomials(options: number, size: number): bigint[][] {
  const choose: bigint[][] = [];
  for (let n = 0; n <= options; n += 1) choose.push(Array.from({ length: size + 1 }, (_, k) => (k === 0 ? 1n : n === 0 ? 0n : choose[n - 1]![k - 1]! + choose[n - 1]![k]!)));
  return choose;
}

function nthAnswer(from: readonly unknown[], size: number, place: bigint, choose: readonly (readonly bigint[])[]): unknown[] {
  const answer: unknown[] = [];
  for (let option = 0, left = size; left > 0; option += 1) {
    const startingHere = choose[from.length - option - 1]![left - 1]!;
    if (place < startingHere) {
      answer.push(from[option]);
      left -= 1;
    } else place -= startingHere;
  }
  return answer;
}

function randomAnswer(offer: PickOffer, random: SeededRandom): unknown {
  if (offer.kind !== 'chooseMany') return random.pick(candidates(offer));
  const from = distinct(offer.from);
  const sizes = sizesOf(offer, from.length);
  return random.shuffle(from).slice(0, sizes.min + random.nextInt(sizes.max - sizes.min + 1));
}

export function availableMoves(offers: Readonly<Record<number, SeatOffers>>): { readonly seat: number; readonly move: string; readonly optional: boolean }[] {
  return Object.entries(offers).flatMap(([seat, { moves }]) => moves.filter((offer) => offer.available).map((offer) => ({ seat: Number(seat), move: offer.move, optional: offer.optional === true })));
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
