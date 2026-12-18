import { describe, expect, it } from 'vitest';
import { checkHiddenInformation, defineSchema, perSeat, piece, rulesFor, value, zone, type Move, type StateOf } from './index.js';
import { cribbage } from './examples/cribbage.js';
import { checkers } from './examples/checkers.js';

const card = piece({ rank: value<number>() });
const schema = defineSchema({
  deck: zone(card, { see: 'nobody' }),
  order: value<string[]>({ see: 'nobody' }),
  hands: perSeat(zone(card), { see: 'owner' }),
  table: zone(card),
  turn: value<number>(),
  secret: value<number>({ see: 'nobody' }),
  colours: perSeat(value<string | null>(), { see: 'owner' }),
  announced: value<string | null>(),
});
type Data = StateOf<typeof schema>;
const rules = rulesFor(schema);
const toMove = (state: { readonly turn: number }) => state.turn;

const draw = rules.move({ label: 'Draw', who: toMove, when: ({ state }) => (state.order.length > 0 ? true : 'The deck is empty') }).apply(({ draft, seat }) => {
  const [top, ...rest] = draft.order;
  draft.hands[seat]![top!] = draft.deck[top!]!;
  delete draft.deck[top!];
  draft.order = rest;
});

const playCard = rules
  .move({ label: 'Play', who: toMove, when: ({ state, seat }) => (Object.keys(state.hands[seat]!).length > 0 ? true : 'You hold no cards') })
  .choose('card', ({ state, seat }) => Object.keys(state.hands[seat]!))
  .apply(({ draft, seat, picks }) => {
    draft.table[picks.card] = draft.hands[seat]![picks.card]!;
    delete draft.hands[seat]![picks.card];
    draft.turn = 3 - seat;
  });

const reroll = rules.move({ label: 'Reroll', who: toMove }).apply(({ draft, random }) => {
  draft.secret = random.nextInt(10);
});

const pickColour = rules
  .move({ label: 'Pick a colour', who: toMove })
  .choose('colour', () => ['red', 'blue'])
  .apply(({ draft, seat, picks }) => {
    draft.colours[seat] = picks.colour;
  });

function withMoves(extra: Readonly<Record<string, Move<Data>>>) {
  return rules.game({
    setup: ({ newId, perSeat: eachSeat, random }) => {
      const deck: Data['deck'] = {};
      for (let rank = 1; rank <= 13; rank += 1) deck[newId()] = { rank };
      return { deck, order: random.shuffle(Object.keys(deck)), hands: eachSeat(() => ({})), table: {}, turn: 1, secret: 0, colours: eachSeat(() => null), announced: null };
    },
    moves: { draw, playCard, reroll, pickColour, ...extra },
  });
}

// The three leaks the spike found compiling in rules code.
const accuse = rules
  .move({ label: 'Accuse', who: toMove })
  .choose('seat', ({ state, seat }) => [1, 2].filter((other) => other !== seat && Object.values(state.hands[other]!).some((c) => c.rank === 7)).concat([0]))
  .apply(() => {});

const drawAndDecide = rules
  .move({ label: 'Draw and decide', who: toMove, when: ({ state }) => (state.order.length > 0 ? true : 'The deck is empty') })
  .choose('keep', ({ state }) => (state.deck[state.order[0]!]!.rank > 7 ? ['keep', 'discard'] : ['discard']))
  .apply(({ draft, seat, picks }) => {
    const [top, ...rest] = draft.order;
    if (picks.keep === 'keep') draft.hands[seat]![top!] = draft.deck[top!]!;
    delete draft.deck[top!];
    draft.order = rest;
  });

const blindPick = rules
  .move({ label: 'Take a card from the other hand', who: toMove, when: ({ state, seat }) => (Object.keys(state.hands[3 - seat]!).length > 0 ? true : 'The other hand is empty') })
  .choose('card', ({ state, seat }) => Object.keys(state.hands[3 - seat]!).slice(0, 1))
  .apply(({ draft, seat, picks }) => {
    draft.hands[seat]![picks.card] = draft.hands[3 - seat]![picks.card]!;
    delete draft.hands[3 - seat]![picks.card];
  });

const guessHigh = rules.move({ label: 'Guess high', who: toMove, when: ({ state }) => (state.secret > 5 ? true : 'Not now') }).apply(() => {});

const matchColour = rules
  .move({ label: 'Match a colour', who: toMove })
  .choose('colour', ({ state, seat }) => [state.colours[3 - seat] ?? 'none'])
  .apply(() => {});

const announcing = (irreversible?: string) =>
  rules.move({ label: 'Announce the other colour', who: toMove, ...(irreversible === undefined ? {} : { irreversible }) }).apply(({ draft, seat }) => {
    draft.announced = draft.colours[3 - seat]!;
  });

describe('the hidden-information check', () => {
  it('passes a game whose offers depend only on what each seat sees, and says how much it compared', () => {
    const { comparisons } = checkHiddenInformation(withMoves({}), { seats: 2, games: 3, plies: 30 });
    expect(comparisons).toBeGreaterThan(0);
  });

  it('catches pick options computed from another seat\'s hidden hand', () => {
    expect(() => checkHiddenInformation(withMoves({ accuse }), { seats: 2, games: 5, plies: 30 })).toThrow(/Seat \d is offered something that depends on what it cannot see.*Accuse/s);
  });

  it('catches a draw and the decision about it written as one move', () => {
    expect(() => checkHiddenInformation(withMoves({ drawAndDecide }), { seats: 2, games: 5, plies: 30 })).toThrow(/Draw and decide/);
  });

  it('catches an option that names a hidden card by its id', () => {
    expect(() => checkHiddenInformation(withMoves({ blindPick }), { seats: 2, games: 5, plies: 30 })).toThrow(/Take a card from the other hand/);
  });

  it('catches a reason or an option read from a hidden value', () => {
    expect(() => checkHiddenInformation(withMoves({ guessHigh }), { seats: 2, games: 5, plies: 30 })).toThrow(/Guess high/);
    expect(() => checkHiddenInformation(withMoves({ matchColour }), { seats: 2, games: 5, plies: 30 })).toThrow(/Match a colour/);
  });

  it('catches a move undo could take back that copies a hidden value into view, and passes it once marked irreversible', () => {
    expect(() => checkHiddenInformation(withMoves({ announce: announcing() }), { seats: 2, games: 5, plies: 30 })).toThrow(/move "announce" by seat \d showed seat \d something hidden from it/);
    expect(checkHiddenInformation(withMoves({ announce: announcing('An announcement stands.') }), { seats: 2, games: 5, plies: 30 }).positions).toBeGreaterThan(0);
  });

  it('checks the start and then plays at most the moves it is given', () => {
    expect(checkHiddenInformation(withMoves({}), { seats: 2, games: 2, plies: 0 }).positions).toBe(2);
    expect(checkHiddenInformation(withMoves({}), { seats: 2, games: 1, plies: 3 }).positions).toBe(4);
  });

  it('passes the example games', () => {
    expect(checkHiddenInformation(cribbage, { seats: 2, games: 2, plies: 60 }).comparisons).toBeGreaterThan(0);
    expect(checkHiddenInformation(checkers, { seats: 2, games: 2, plies: 40 }).comparisons).toBe(0);
  });
});
