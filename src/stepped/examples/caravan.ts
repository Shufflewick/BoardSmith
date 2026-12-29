import { defineSchema, nextSeat, rulesFor, value, type Json } from '../index.js';

// A campaign: the supplies one sitting's journey leaves are what the next sitting's caravan sets out with.
export const schema = defineSchema({
  supplies: value<number>(),
  renown: value<Record<number, number>>(),
  leg: value<number>(),
  turn: value<number>(),
});

export const LEGS = 3;
export const FIRST_SUPPLIES = 6;
// What the caravan buys in town between journeys.
export const RESUPPLY = 2;
const MOST_SPENT = 3;

function wholeNumber(what: string, stored: Json): number {
  if (!Number.isInteger(stored) || (stored as number) < 0) throw new Error(`${what} must be a whole number of at least 0, got ${JSON.stringify(stored)}.`);
  return stored as number;
}

const parseSupplies = (stored: Json): number => wholeNumber('The caravan’s supplies', stored);
const parseRenown = (stored: Json): number => wholeNumber('A traveller’s renown', stored);

const rules = rulesFor(schema);

const travel = rules
  .move({ label: 'Travel', who: (state) => state.turn })
  .number('spend', ({ state }) => ({ min: 0, max: Math.min(MOST_SPENT, state.supplies) }), 'How many supplies to spend on this leg')
  .apply(({ draft, seat, seats, picks, log, end }) => {
    draft.supplies -= picks.spend;
    draft.renown[seat] = (draft.renown[seat] ?? 0) + picks.spend;
    draft.leg += 1;
    draft.turn = nextSeat(seat, seats);
    log(`Seat ${seat} spends ${picks.spend} supplies on leg ${draft.leg}.`);
    // The travellers arrive together, and each one's renown is its score.
    if (draft.leg === LEGS) end({ winners: Object.keys(draft.renown).map(Number), scores: draft.renown });
  });

export const caravan = rules.game({
  name: 'Caravan',
  players: { min: 1, max: 4 },
  carry: {
    shared: parseSupplies,
    perSeat: parseRenown,
    of: (state) => ({ shared: state.supplies, seats: state.renown }),
  },
  setup: ({ perSeat, carried }) => ({
    supplies: carried === null || carried.shared === null ? FIRST_SUPPLIES : carried.shared + RESUPPLY,
    renown: perSeat((seat) => carried?.seats[seat] ?? 0),
    leg: 0,
    turn: 1,
  }),
  moves: { travel },
});
