import { defineSchema, perSeat, worldRulesFor, value, wakes, type Json } from '../index.js';

// example-rts's slow burn as a world: kindle asks to be woken when the logs reach the fire, the clock runs settleBurn, douse takes the wake back.

export const SETTLERS = 4;
export const MS_PER_LOG = 30_000;
export const EMBERS_PER_LOG = 3;

const schema = defineSchema({
  holdings: perSeat(value<{ woodpile: number; banked: number }>()),
  hearth: value<number>(),
});

type Burn = { readonly seat: number };

// A wake's args come back from the host's store, which outlives the code that wrote them.
function burnArgs(stored: Json): Burn {
  const seat = typeof stored === 'object' && stored !== null && !Array.isArray(stored) ? (stored as { readonly [key: string]: Json })['seat'] : undefined;
  if (typeof seat === 'number' && Number.isInteger(seat) && seat >= 1 && seat <= SETTLERS) return { seat };
  throw new Error(`A burn names the seat whose logs burn, from 1 to ${SETTLERS}; this one gives ${JSON.stringify(stored)}.`);
}

const rules = worldRulesFor(schema, { wakes: wakes<{ settleBurn: Burn }>() });
const settlers = () => Array.from({ length: SETTLERS }, (_, i) => i + 1);

const gather = rules.move({ label: 'Gather', who: settlers }).apply(({ draft, seat }) => {
  draft.holdings[seat]!.woodpile += 1;
});

const kindle = rules
  .move({
    label: 'Kindle',
    who: settlers,
    when: ({ state, seat }) => {
      const holding = state.holdings[seat]!;
      if (holding.banked > 0) return 'Your logs are already burning.';
      return holding.woodpile > 0 ? true : 'Your woodpile is empty. Gather first.';
    },
  })
  .number('logs', ({ state, seat }) => ({ min: 1, max: state.holdings[seat]!.woodpile }))
  .apply(({ draft, seat, picks, now, wake, log }) => {
    const holding = draft.holdings[seat]!;
    holding.woodpile -= picks.logs;
    holding.banked = picks.logs;
    wake(`burn:${seat}`, { at: now + MS_PER_LOG * picks.logs, move: 'settleBurn', args: { seat } });
    log(`Seat ${seat} banks ${picks.logs} logs on a slow burn.`);
  });

const douse = rules
  .move({ label: 'Douse', who: settlers, when: ({ state, seat }) => (state.holdings[seat]!.banked > 0 ? true : 'Nothing of yours is burning.') })
  .apply(({ draft, seat, unwake, log }) => {
    const holding = draft.holdings[seat]!;
    holding.woodpile += holding.banked;
    holding.banked = 0;
    unwake(`burn:${seat}`);
    log(`Seat ${seat} douses the burn and takes the logs back.`);
  });

const settleBurn = rules.wake({
  args: burnArgs,
  apply: ({ draft, args, log }) => {
    const holding = draft.holdings[args.seat]!;
    draft.hearth += holding.banked * EMBERS_PER_LOG;
    log(`Seat ${args.seat}'s slow burn reaches the fire and makes ${holding.banked * EMBERS_PER_LOG} embers.`);
    holding.banked = 0;
  },
});

export const campfire = rules.world({
  name: 'Campfire',
  seats: SETTLERS,
  setup: ({ perSeat: eachSeat }) => ({ holdings: eachSeat(() => ({ woodpile: 5, banked: 0 })), hearth: 0 }),
  moves: { gather, kindle, douse },
  wakes: { settleBurn },
});
