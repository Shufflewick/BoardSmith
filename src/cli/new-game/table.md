## The API

`src/rules/index.ts` exports `game`. It imports everything from `@boardsmith/engine/stepped`.

- **State** is plain data, declared once in `defineSchema({ ... })`. `value<T>()` holds any JSON value, `piece({ ... })` describes a kind of piece, `zone(piece)` holds pieces by id, and `perSeat(field)` holds one copy for each seat, numbered from 1. A field may be null, never optional.
- **Hidden information** is declared there too: `zone(piece, { see: 'nobody' })` for a deck, `perSeat(zone(piece), { see: 'owner' })` for hands. Each seat's view comes from this, so nothing else has to hide anything.
- **A move** is `rules.move({ label, who, when })`. `who(state)` gives the seats that may make it, and `when({ state, seat })` gives `true` or the reason it cannot be made now.
- **Picks** follow it, each with a name: `.choose(name, options)`, `.chooseMany(name, () => ({ from, min, max }))`, `.number(name, () => ({ min, max }))` and `.text(name, () => ({ minLength, maxLength }))`. Each function is given `{ state, seat, picks }`. `.check(...)` can refuse a set of picks with a reason.
- **`.apply(({ draft, seat, seats, picks, random, log, end }) => { ... })`** makes the move by changing `draft`. Objects change in place; arrays are replaced whole.
- **`after(draft, { random, log, end })`** runs after setup and after every move, for the steps nobody chooses.
- **The game ends** when the rules call `end({ winners: [seat] })` or `end({ draw: true })`.
- **Chance** comes from `random.shuffle`, `random.pick` and `random.nextInt(n)`. `Math.random`, `Date.now` and timers throw.
- **The kit** has `standardDeck`, `handOf`, `movePiece`, `nextSeat`, `squareGrid` and `hexGrid`.
- **Tests** use `table(game, { seats, seed, data })` from `@boardsmith/engine/stepped/testing`: `play(seat, move, picks)`, `refusal(seat, move, picks)`, `view(seat)`, `offers(seat)`, `data` and `result()`. Every move needs a test that plays it.
- **A board** is optional. `src/ui/Board.vue` reads the game with `useSeat<typeof game>()` from `@boardsmith/engine/stepped/ui`, and `src/ui/index.ts` gives it to `defineUi` from `@boardsmith/engine/ui`. Every move stays in the Action Panel, and the board makes moves through the same seat.

## A small example

Lay a card of the suit on top, or draw. The first empty hand wins.

<!-- typecheck: game src/rules/index.ts -->
```ts
import { defineSchema, handOf, movePiece, nextSeat, perSeat, rulesFor, standardCard, standardDeck, value, zone, type DeepReadonly, type StateOf } from '@boardsmith/engine/stepped';

const schema = defineSchema({
  deck: zone(standardCard, { see: 'nobody' }),
  hands: perSeat(zone(standardCard), { see: 'owner' }),
  pile: zone(standardCard),
  suit: value<string>(),
  turn: value<number>(),
});
type State = DeepReadonly<StateOf<typeof schema>>;

const rules = rulesFor(schema);
const playable = (state: State, seat: number) =>
  Object.entries(handOf(state.hands, seat)).flatMap(([id, { suit }]) => (suit === state.suit ? [id] : []));

const lay = rules
  .move({
    label: 'Lay a card',
    who: (state) => state.turn,
    when: ({ state, seat }) => (playable(state, seat).length > 0 ? true : 'You hold no card of this suit'),
  })
  .choose('card', ({ state, seat }) => playable(state, seat), 'Choose a card of the suit on top')
  .apply(({ draft, seat, seats, picks, log, end }) => {
    const hand = handOf(draft.hands, seat);
    const { rank, suit } = movePiece(hand, draft.pile, picks.card);
    log(`Seat ${seat} laid ${rank}${suit}.`);
    if (Object.keys(hand).length === 0) end({ winners: [seat] });
    draft.turn = nextSeat(seat, seats);
  });

const draw = rules
  .move({ label: 'Draw, and name its suit', who: (state) => state.turn })
  .apply(({ draft, seat, seats, random, log, end }) => {
    const card = random.pick(Object.keys(draft.deck));
    draft.suit = movePiece(draft.deck, handOf(draft.hands, seat), card).suit;
    log(`Seat ${seat} drew. The suit is now ${draft.suit}.`);
    if (Object.keys(draft.deck).length === 0) end({ draw: true });
    draft.turn = nextSeat(seat, seats);
  });

export const game = rules.game({
  name: 'Follow Suit',
  players: { min: 2, max: 4 },
  setup: ({ newId, perSeat, random, seats }) => {
    const deck = standardDeck(newId);
    const hands = perSeat(() => ({}));
    const ids = random.shuffle(Object.keys(deck)).slice(0, seats * 5);
    ids.forEach((id, i) => movePiece(deck, handOf(hands, (i % seats) + 1), id));
    return { deck, hands, pile: {}, suit: 'H', turn: 1 };
  },
  moves: { lay, draw },
});
```
