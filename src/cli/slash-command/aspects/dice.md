# Dice Aspect

**Documentation:** Read `node_modules/@boardsmith/engine/docs/rules.md` ("Randomness", "Undo") and `node_modules/@boardsmith/engine/docs/ui.md` before using this recipe. The kit has no dice: a die is a number in the schema, rolled with the `random` the engine hands `apply`.

This recipe is a whole small game written with `@boardsmith/engine/stepped`: the rules below are `src/rules/index.ts` and the board is `src/ui/Board.vue`, which `src/ui/index.ts` gives the page. Take the parts the game needs; the rulebook decides the rules.

## Rules (src/rules/index.ts)

Pig for two to four seats: roll two dice and add them to this turn's points, or hold to bank them. A 1 on either die loses the turn's points and passes the turn. The first seat to 50 wins.

<!-- typecheck: game src/rules/index.ts -->
```ts
import { defineSchema, nextSeat, perSeat, rulesFor, value, type DeepReadonly, type StateOf } from '@boardsmith/engine/stepped';

export const SIDES = 6;
const DICE = 2;
const TARGET = 50;

const schema = defineSchema({
  // The faces showing after the last roll; empty before the first roll of a turn.
  dice: value<number[]>(),
  // Points rolled this turn, lost on a 1, kept on Hold.
  turnTotal: value<number>(),
  scores: perSeat(value<number>()),
  turn: value<number>(),
  // For the board to show; `end` is what ends the game.
  winner: value<number | null>(),
});
type Pig = DeepReadonly<StateOf<typeof schema>>;

const mover = (state: Pig): number => state.turn;

const rules = rulesFor(schema);

const roll = rules.move({ label: 'Roll the dice', who: mover }).apply(({ draft, seat, seats, random, log }) => {
  draft.dice = Array.from({ length: DICE }, () => random.nextInt(SIDES) + 1);
  log(`Seat ${seat} rolled ${draft.dice.join(' and ')}.`);
  if (draft.dice.includes(1)) {
    log(`A 1: seat ${seat} loses ${draft.turnTotal} points this turn.`);
    draft.turnTotal = 0;
    draft.turn = nextSeat(seat, seats);
    return;
  }
  draft.turnTotal += draft.dice.reduce((sum, face) => sum + face, 0);
});

const hold = rules
  .move({ label: 'Hold', who: mover, when: ({ state }) => (state.turnTotal > 0 ? true : 'Roll at least once first') })
  .apply(({ draft, seat, seats, log, end }) => {
    draft.scores[seat]! += draft.turnTotal;
    log(`Seat ${seat} holds ${draft.turnTotal}, for ${draft.scores[seat]}.`);
    draft.turnTotal = 0;
    draft.dice = [];
    if (draft.scores[seat]! < TARGET) {
      draft.turn = nextSeat(seat, seats);
      return;
    }
    draft.winner = seat;
    end({ winners: [seat], scores: draft.scores });
  });

export const game = rules.game({
  name: 'Pig',
  players: { min: 2, max: 4 },
  setup: ({ perSeat: eachSeat }) => ({ dice: [], turnTotal: 0, scores: eachSeat(() => 0), turn: 1, winner: null }),
  moves: { roll, hold },
});
```

## Board (src/ui/Board.vue)

The board draws the dice and scores, and offers Roll and Hold by starting the move by name. Both moves are in the Action Panel too, with the same reason when one is not available. Every move stays in the Action Panel, which shares the move in progress with the board through `useSeat`.

<!-- typecheck: game src/ui/Board.vue -->
```vue
<script setup lang="ts">
import { computed } from 'vue';
import { useSeat } from '@boardsmith/engine/stepped/ui';
import type { game } from '../rules/index.js';

const seat = useSeat<typeof game>();

const data = computed(() => seat.view?.data ?? null);
const scores = computed(() => Object.entries(data.value?.scores ?? {}));

// A move with no picks is sent by start; the panel lists the same move with the same reason.
const offer = (move: 'roll' | 'hold') => seat.moves.find((one) => one.move === move);

// Pips by face, on a 3 by 3 grid numbered 0 to 8 from the top left.
const PIPS: Record<number, number[]> = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
</script>

<template>
  <div v-if="data" class="pig">
    <ul class="pig__scores">
      <li v-for="[who, score] in scores" :key="who" :class="{ 'pig__scores--turn': Number(who) === data.turn }">
        {{ seat.nameOf(Number(who)) }}: {{ score }}
      </li>
    </ul>

    <div class="pig__dice" :aria-label="data.dice.length ? `Dice: ${data.dice.join(' and ')}` : 'Not rolled yet'">
      <div v-for="(face, i) in data.dice" :key="i" class="pig__die" aria-hidden="true">
        <span v-for="spot in 9" :key="spot" :class="{ 'pig__pip--on': PIPS[face]?.includes(spot - 1) }" class="pig__pip" />
      </div>
    </div>

    <p class="pig__total">This turn: {{ data.turnTotal }}</p>
    <p v-if="data.winner !== null" class="pig__total">{{ seat.nameOf(data.winner) }} wins.</p>

    <div class="pig__buttons">
      <button
        v-for="move in (['roll', 'hold'] as const)"
        v-show="offer(move)"
        :key="move"
        type="button"
        class="pig__button"
        :aria-disabled="offer(move)?.available === false"
        @click="seat.start(move)"
      >
        {{ offer(move)?.label }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.pig {
  display: grid;
  gap: var(--bsg-s3);
  width: min(100%, 55dvh);
  font-family: var(--bsg-font);
  color: var(--bsg-ink);
}

.pig__scores {
  display: flex;
  flex-wrap: wrap;
  gap: var(--bsg-s2);
  padding: 0;
  list-style: none;
}

.pig__scores--turn {
  font-weight: 700;
  color: var(--bsg-accent);
}

.pig__dice {
  display: flex;
  gap: var(--bsg-s3);
  min-height: 5rem;
}

.pig__die {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  width: 5rem;
  aspect-ratio: 1;
  padding: var(--bsg-s2);
  background: var(--bsg-surface);
  border: 1px solid var(--bsg-line);
  border-radius: var(--bsg-r-md);
}

.pig__pip--on {
  margin: 20%;
  background: var(--bsg-ink);
  border-radius: 50%;
}

.pig__total {
  margin: 0;
  font-size: var(--bsg-text-lg);
}

.pig__buttons {
  display: flex;
  gap: var(--bsg-s3);
}

.pig__button {
  min-width: var(--bsg-tap-min);
  min-height: var(--bsg-tap-min);
  padding: 0 var(--bsg-s4);
  color: var(--bsg-ink);
  background: var(--bsg-surface-2);
  border: 1px solid var(--bsg-line);
  border-radius: var(--bsg-r-md);
}

.pig__button[aria-disabled='true'] {
  color: var(--bsg-ink-2);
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

export default defineUi<typeof game>({ board: Board, handles: ['roll', 'hold'] });
```

## Key Rules

1. **Roll with `random` only.** `random.nextInt(SIDES) + 1` in `apply` (or `after`). `Math.random` and the clock throw in tests and `boardsmith dev`.
2. **Dice are plain data.** Keep the faces showing as `value<number[]>()`, replaced whole on each roll.
3. **A roll cannot be taken back.** The engine fences a move that drew from `random`; do not promise the designer an undo of a roll.
4. **A move with no picks is one press.** `seat.start('roll')` sends it; read `seat.moves` for whether it is offered and why not.
5. **Animate a roll from an event.** `emit` a roll event in `apply` and play it in the board with `seat.onEvent` (node_modules/@boardsmith/engine/docs/ui.md "Animations"). A view sent again carries no events, so the dice must also show right from the view alone.
