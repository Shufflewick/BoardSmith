# Playing Cards Aspect

**Documentation:** Read `node_modules/@boardsmith/engine/docs/kit.md` ("Cards", "Hands and moving pieces"), `node_modules/@boardsmith/engine/docs/rules.md` ("Hidden information") and `node_modules/@boardsmith/engine/docs/ui.md` ("A seat sees only its view") before using this recipe.

This recipe is a whole small game written with `@boardsmith/engine/stepped`: the rules below are `src/rules/index.ts` and the board is `src/ui/Board.vue`, which `src/ui/index.ts` gives the page. Take the parts the game needs; the rulebook decides the rules.

## Rules (src/rules/index.ts)

Match for two to four seats: each seat is dealt five cards and one card starts the discard pile. Play a card matching the top card's rank or suit, or draw when none matches. The first seat to empty its hand wins.

<!-- typecheck: game src/rules/index.ts -->
```ts
import {
  cardName,
  defineSchema,
  handOf,
  movePiece,
  nextSeat,
  perSeat,
  rulesFor,
  standardCard,
  standardDeck,
  value,
  zone,
  type DeepReadonly,
  type StandardCard,
  type StateOf,
} from '@boardsmith/engine/stepped';

const HAND = 5;

const schema = defineSchema({
  deck: zone(standardCard, { see: 'nobody', kind: 'deck' }),
  hands: perSeat(zone(standardCard, { kind: 'hand' }), { see: 'owner' }),
  discard: zone(standardCard, { kind: 'pile', top: 'top' }),
  // The id of the face-up card on the discard pile.
  top: value<string>(),
  turn: value<number>(),
});
type Match = DeepReadonly<StateOf<typeof schema>>;

const mover = (state: Match): number => state.turn;

// A card matches the top of the discard pile by rank or by suit.
function playable(state: Match, seat: number): string[] {
  const top = state.discard[state.top]!;
  const hand = handOf(state.hands, seat);
  return Object.keys(hand).filter((id) => hand[id]!.rank === top.rank || hand[id]!.suit === top.suit);
}

const rules = rulesFor(schema);

const play = rules
  .move({ label: 'Play a card', who: mover, when: ({ state, seat }) => (playable(state, seat).length > 0 ? true : 'No card in your hand matches') })
  .choose('card', ({ state, seat }) => playable(state, seat), { prompt: 'Choose a card that matches the rank or suit', zone: 'hands' })
  .apply(({ draft, seat, seats, picks, log, end }) => {
    const card = movePiece(handOf(draft.hands, seat), draft.discard, picks.card);
    draft.top = picks.card;
    log(`Seat ${seat} played ${cardName(card)}.`);
    if (Object.keys(handOf(draft.hands, seat)).length === 0) end({ winners: [seat] });
    else draft.turn = nextSeat(seat, seats);
  });

const draw = rules
  .move({ label: 'Draw a card', who: mover, when: ({ state, seat }) => (playable(state, seat).length === 0 ? true : 'You have a card you can play') })
  .apply(({ draft, seat, seats, random, log }) => {
    // An empty deck is refilled from the discard pile, all but its top card, shuffled.
    if (Object.keys(draft.deck).length === 0) {
      for (const id of random.shuffle(Object.keys(draft.discard).filter((id) => id !== draft.top))) movePiece(draft.discard, draft.deck, id);
    }
    const [next] = random.shuffle(Object.keys(draft.deck));
    if (next !== undefined) movePiece(draft.deck, handOf(draft.hands, seat), next);
    log(next === undefined ? `Seat ${seat} could not draw and passes.` : `Seat ${seat} drew a card.`);
    if (next !== undefined) log(`You drew ${cardName(handOf(draft.hands, seat)[next]!)}.`, { to: [seat] });
    draft.turn = nextSeat(seat, seats);
  });

export const game = rules.game({
  name: 'Match',
  players: { min: 2, max: 4 },
  setup: ({ newId, random, perSeat: eachSeat, seats }) => {
    const deck = standardDeck(newId);
    const order = random.shuffle(Object.keys(deck));
    const hands = eachSeat((): Record<string, StandardCard> => ({}));
    order.slice(0, seats * HAND).forEach((id, i) => movePiece(deck, handOf(hands, (i % seats) + 1), id));
    const top = order[seats * HAND]!;
    const discard: Record<string, StandardCard> = {};
    movePiece(deck, discard, top);
    return { deck, hands, discard, top, turn: 1 };
  },
  moves: { play, draw },
});
```

## Board (src/ui/Board.vue)

These rules are playable without this board: BoardSmith draws a table from the zones' kinds (`node_modules/@boardsmith/engine/docs/ui.md`, "The table BoardSmith draws"). Add a board when the design asks for its own look.

The board shows the other seats' card counts, the deck and the top of the discard pile, and this seat's hand. A card the seat may play is highlighted, and a press plays it; the deck draws. Every move stays in the Action Panel, which shares the move in progress with the board through `useSeat`.

<!-- typecheck: game src/ui/Board.vue -->
```vue
<script setup lang="ts">
import { computed } from 'vue';
import { cardName, type StandardCard } from '@boardsmith/engine/stepped';
import { useSeat } from '@boardsmith/engine/stepped/ui';
import type { game } from '../rules/index.js';

const seat = useSeat<typeof game>();

const data = computed(() => seat.view?.data ?? null);
// This seat's own cards; another seat's hand is only { hidden: true, count }.
const hand = computed(() => Object.keys(data.value?.hands.mine ?? {}));
const others = computed(() => Object.entries(data.value?.hands.others ?? {}));
const top = computed(() => (data.value ? data.value.discard[data.value.top] : undefined));
const draw = computed(() => seat.moves.find((one) => one.move === 'draw'));

const SYMBOL = { H: '♥', D: '♦', C: '♣', S: '♠' } as const;
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const face = (card: StandardCard): string => `${RANKS[card.rank - 1]}${SYMBOL[card.suit]}`;
const red = (suit: keyof typeof SYMBOL): boolean => suit === 'H' || suit === 'D';
</script>

<template>
  <div v-if="data" class="cards">
    <ul class="cards__others">
      <li v-for="[who, held] in others" :key="who">{{ seat.nameOf(Number(who)) }}: {{ held.count }} cards</li>
    </ul>

    <div class="cards__middle">
      <button
        type="button"
        class="cards__deck"
        :aria-disabled="!draw?.available"
        :aria-label="`Deck, ${data.deck.count} cards. ${draw?.available ? 'Draw a card' : ''}`"
        @click="draw && seat.start('draw')"
      >
        {{ data.deck.count }}
      </button>
      <div v-if="top" class="cards__card" :class="{ 'cards__card--red': red(top.suit) }" :aria-label="`Discard: ${cardName(top)}`">
        {{ face(top) }}
      </div>
    </div>

    <div class="cards__hand">
      <button
        v-for="id in hand"
        :key="id"
        type="button"
        class="cards__card"
        :class="{ 'cards__card--red': red(data.hands.mine[id]!.suit), 'cards__card--target': seat.isTarget(id) }"
        :aria-label="cardName(data.hands.mine[id]!)"
        @click="seat.pick(id)"
      >
        {{ face(data.hands.mine[id]!) }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.cards {
  display: grid;
  gap: var(--bsg-s4);
  width: min(100%, 40rem);
  font-family: var(--bsg-font);
  color: var(--bsg-ink);
}

.cards__others {
  display: flex;
  flex-wrap: wrap;
  gap: var(--bsg-s3);
  padding: 0;
  margin: 0;
  list-style: none;
}

.cards__middle,
.cards__hand {
  display: flex;
  flex-wrap: wrap;
  gap: var(--bsg-s2);
}

.cards__card,
.cards__deck {
  display: grid;
  place-items: center;
  width: max(var(--bsg-tap-min), 3.5rem);
  aspect-ratio: 5 / 7;
  font-size: var(--bsg-text-lg);
  color: var(--bsg-ink);
  background: var(--bsg-surface);
  border: 1px solid var(--bsg-line);
  border-radius: var(--bsg-r-md);
}

.cards__deck {
  background: var(--bsg-surface-3);
}

.cards__card--red {
  color: var(--bsg-danger);
}

.cards__card--target {
  box-shadow: 0 0 0 3px var(--bsg-accent);
}
</style>
```

## The page (src/ui/index.ts)

The board makes every move from start to finish, so `handles` lists them all and the page starts with the Action Panel closed (node_modules/@boardsmith/engine/docs/ui.md "Moves the board handles").

<!-- typecheck: game src/ui/index.ts -->
```ts
import { defineUi } from '@boardsmith/engine/ui';
import type { game } from '../rules/index.js';
import Board from './Board.vue';

export default defineUi<typeof game>({ board: Board, handles: ['play', 'draw'] });
```

## Key Rules

1. **Cards are `standardCard` pieces in zones.** Rank 1 is the ace, 13 the king. A game that needs more fields spreads `cardFields` into its own `piece` kind (`node_modules/@boardsmith/engine/docs/kit.md`).
2. **Visibility is in the schema.** The deck is `see: 'nobody'` (a count), hands are `perSeat(..., { see: 'owner' })`, the discard pile is open. The board reads `hands.mine` and `hands.others[seat].count`; it cannot read another seat's cards.
3. **Move cards with `movePiece`.** It keeps the card's id, so a card that moves from a hidden hand to the open pile is shown by the move itself. There is no reveal call.
4. **Readable cards.** `standardCard` is named in words ("Queen of hearts"). Give a card kind of your own a name too, `piece({ ...cardFields, ... }, { name: cardName })`, and name the zone of each card pick, `{ prompt, zone: 'hands' }`, so the Action Panel shows the card's name and not its id (`node_modules/@boardsmith/engine/docs/rules.md`, "Names and kinds").
5. **Shuffle with `random.shuffle`** in `setup`, `apply` or `after`. A draw cannot be taken back.
6. **A private line goes `to` its seat.** What a seat is told must not depend on what it cannot see; `boardsmith test` checks this.
