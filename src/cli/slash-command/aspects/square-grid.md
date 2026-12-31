# Square Grid Aspect

**Documentation:** Read `node_modules/@boardsmith/engine/docs/kit.md` ("Grids", "A square grid") and `node_modules/@boardsmith/engine/docs/ui.md` ("Paths and picks of several") before using this recipe.

This recipe is a whole small game written with `@boardsmith/engine/stepped`: the rules below are `src/rules/index.ts` and the board is `src/ui/Board.vue`, which `src/ui/index.ts` gives the page. Take the parts the game needs; the rulebook decides the rules.

## Rules (src/rules/index.ts)

Breakthrough on a 6 by 6 board: each seat starts with two rows of pawns. A pawn steps one square forward, straight onto an empty square or diagonally onto an empty square or a rival's pawn, which it takes. The first pawn to reach the far row wins; a seat with no move loses.

<!-- typecheck: game src/rules/index.ts -->
```ts
import { defineSchema, nextSeat, piece, rulesFor, squareGrid, value, zone, type DeepReadonly, type Offset, type StateOf } from '@boardsmith/engine/stepped';

// A fixed shape, not state: made once, and imported by the board too.
export const board = squareGrid(6, 6);
const LAST_ROW = 5;

const pawn = piece({ seat: value<number>(), square: value<string>() });
const schema = defineSchema({
  pawns: zone(pawn),
  turn: value<number>(),
});
type Breakthrough = DeepReadonly<StateOf<typeof schema>>;

// Seat 1 starts on the bottom two rows and moves up the board (rows count from the top); seat 2 the reverse.
const forward = (seat: number): number => (seat === 1 ? -1 : 1);
const goalRow = (seat: number): number => (seat === 1 ? 0 : LAST_ROW);

const pawnAt = (state: Breakthrough, square: string): string | undefined => Object.keys(state.pawns).find((id) => state.pawns[id]!.square === square);

// Straight ahead onto an empty square; diagonally ahead onto an empty square or a rival's pawn.
function destinations(state: Breakthrough, from: string, seat: number): string[] {
  const steps: readonly Offset[] = [[forward(seat), -1], [forward(seat), 0], [forward(seat), 1]];
  return steps.flatMap(([rows, cols]) => {
    const to = board.offset(from, [rows, cols]);
    if (to === null) return [];
    const there = pawnAt(state, to);
    if (there === undefined) return [to];
    return cols !== 0 && state.pawns[there]!.seat !== seat ? [to] : [];
  });
}

// Picks are square names, so the Action Panel shows "b2", not a pawn's id.
const movable = (state: Breakthrough, seat: number): string[] =>
  Object.values(state.pawns)
    .filter((one) => one.seat === seat && destinations(state, one.square, seat).length > 0)
    .map((one) => one.square);

const rules = rulesFor(schema);

const advance = rules
  .move({ label: 'Move a pawn', who: (state) => state.turn })
  .choose('from', ({ state, seat }) => movable(state, seat), 'Choose a pawn')
  .choose('to', ({ state, seat, picks }) => destinations(state, picks.from, seat), 'Choose where it goes')
  .apply(({ draft, seat, picks, log, end }) => {
    const taken = pawnAt(draft, picks.to);
    if (taken !== undefined) delete draft.pawns[taken];
    draft.pawns[pawnAt(draft, picks.from)!]!.square = picks.to;
    log(`Seat ${seat} moved ${picks.from} to ${picks.to}${taken === undefined ? '' : ', taking a pawn'}.`);
    const next = nextSeat(seat, 2);
    if (board.cell(picks.to).row === goalRow(seat) || movable(draft, next).length === 0) end({ winners: [seat] });
    else draft.turn = next;
  });

export const game = rules.game({
  name: 'Breakthrough',
  players: { min: 2, max: 2 },
  setup: ({ newId }) => {
    const pawns: StateOf<typeof schema>['pawns'] = {};
    for (const square of board.cells) {
      const { row } = board.cell(square);
      if (row >= LAST_ROW - 1) pawns[newId()] = { seat: 1, square };
      if (row <= 1) pawns[newId()] = { seat: 2, square };
    }
    return { pawns, turn: 1 };
  },
  moves: { advance },
});
```

## Board (src/ui/Board.vue)

The board draws the squares in a CSS grid, highlights what the seat may pick now (its movable pawns, then that pawn's destinations), marks the picked pawn, and picks a square on a press. Every move stays in the Action Panel, which shares the move in progress with the board through `useSeat`.

<!-- typecheck: game src/ui/Board.vue -->
```vue
<script setup lang="ts">
import { computed } from 'vue';
import { useSeat } from '@boardsmith/engine/stepped/ui';
import { board, type game } from '../rules/index.js';

const seat = useSeat<typeof game>();

// Which seat's pawn stands on each square.
const occupant = computed(() => new Map(Object.values(seat.view?.data.pawns ?? {}).map((pawn) => [pawn.square, pawn.seat])));

const dark = (square: string): boolean => {
  const { row, col } = board.cell(square);
  return (row + col) % 2 === 1;
};
</script>

<template>
  <div class="grid">
    <button
      v-for="square in board.cells"
      :key="square"
      type="button"
      class="grid__square"
      :class="{
        'grid__square--dark': dark(square),
        'grid__square--target': seat.isTarget(square),
        'grid__square--picked': seat.isPicked(square),
      }"
      :aria-label="`${square}${occupant.get(square) ? `, ${seat.nameOf(occupant.get(square)!)}'s pawn` : ''}`"
      @click="seat.pick(square)"
    >
      <span v-if="occupant.get(square)" class="grid__pawn" :style="{ background: `var(--bsg-seat-${occupant.get(square)})` }" />
    </button>
  </div>
</template>

<style scoped>
.grid {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  width: min(100%, 55dvh);
  border: 1px solid var(--bsg-line);
}

.grid__square {
  display: grid;
  place-items: center;
  aspect-ratio: 1;
  min-width: max(24px, var(--bsg-tap-min));
  padding: 0;
  background: var(--bsg-surface);
  border: none;
}

.grid__square--dark {
  background: var(--bsg-surface-3);
}

.grid__square--target {
  box-shadow: inset 0 0 0 3px var(--bsg-accent);
}

.grid__square--picked {
  box-shadow: inset 0 0 0 5px var(--bsg-ok);
}

.grid__pawn {
  width: 60%;
  aspect-ratio: 1;
  border: 2px solid var(--bsg-ink);
  border-radius: 50%;
}

@media (hover: hover) {
  .grid__square:hover {
    outline: 2px solid var(--bsg-accent);
  }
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

export default defineUi<typeof game>({ board: Board, handles: ['advance'] });
```

## Key Rules

1. **The grid is a fixed shape, not state.** `squareGrid(cols, rows)` once at the top of the rules, exported so the board can draw it; keep positions as cell names (`a1` is the bottom-left).
2. **`Cell` rows count from the top.** An `Offset` is `[rows down, columns right]`, so "up the board" is `-1` rows. `board.offset`, `board.ray`, `board.between` and `board.neighbors` do the geometry.
3. **A move of a piece is two picks: from, then to.** The second pick's options read `picks.from`, so the panel and the board offer only that pawn's squares. Pick squares, not piece ids, so the panel reads as `b2`.
4. **The board keeps no selection of its own.** `seat.pick(square)` starts the move from the first press and finishes it on the second; `seat.isPicked` shows the first press took.
5. **A seat with no move ends the game in `apply`.** A `choose` with no options throws, so never leave a seat offered a move it cannot make.
