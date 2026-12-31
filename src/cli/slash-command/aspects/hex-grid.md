# Hex Grid Aspect

**Documentation:** Read `node_modules/@boardsmith/engine/docs/kit.md` ("Grids", "A hex grid") and `node_modules/@boardsmith/engine/docs/ui.md` before using this recipe.

This recipe is a whole small game written with `@boardsmith/engine/stepped`: the rules below are `src/rules/index.ts` and the board is `src/ui/Board.vue`, which `src/ui/index.ts` gives the page. Take the parts the game needs; the rulebook decides the rules.

## Rules (src/rules/index.ts)

Hex on a 5 by 5 board: seats take turns placing a stone on an empty cell. Seat 1 wins by joining the top row to the bottom; seat 2 by joining the left column to the right.

<!-- typecheck: game src/rules/index.ts -->
```ts
import { defineSchema, hexGrid, nextSeat, rulesFor, value, type Cell } from '@boardsmith/engine/stepped';

export const SIZE = 5;
// A fixed shape, not state: made once, and imported by the board too.
export const board = hexGrid(SIZE, SIZE);

const schema = defineSchema({
  // The seat whose stone is on each cell, by cell name; an empty cell is not a key.
  stones: value<Record<string, number>>(),
  turn: value<number>(),
});

// Seat 1 joins the top row to the bottom row; seat 2 the left column to the right.
const starts = (seat: number, { row, col }: Cell): boolean => (seat === 1 ? row === 0 : col === 0);
const ends = (seat: number, { row, col }: Cell): boolean => (seat === 1 ? row === SIZE - 1 : col === SIZE - 1);

// Walk the seat's stones from its starting edge across neighbouring cells.
function joined(stones: Readonly<Record<string, number>>, seat: number): boolean {
  const mine = (at: string): boolean => stones[at] === seat;
  const queue = board.cells.filter((at) => mine(at) && starts(seat, board.cell(at)));
  const seen = new Set(queue);
  for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
    if (ends(seat, board.cell(at))) return true;
    for (const next of board.neighbors(at)) {
      if (mine(next) && !seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return false;
}

const rules = rulesFor(schema);

const place = rules
  .move({ label: 'Place a stone', who: (state) => state.turn })
  .choose('cell', ({ state }) => board.cells.filter((at) => state.stones[at] === undefined), 'Choose an empty cell')
  .apply(({ draft, seat, picks, log, end }) => {
    draft.stones[picks.cell] = seat;
    log(`Seat ${seat} placed a stone on ${picks.cell}.`);
    if (joined(draft.stones, seat)) end({ winners: [seat] });
    else draft.turn = nextSeat(seat, 2);
  });

export const game = rules.game({
  name: 'Hex',
  players: { min: 2, max: 2 },
  setup: () => ({ stones: {}, turn: 1 }),
  moves: { place },
});
```

## Board (src/ui/Board.vue)

The board draws each cell as a pointy-top hexagon in an SVG, colours stones by seat, highlights the cells the seat may pick, and picks a cell on a press. Every move stays in the Action Panel, which shares the move in progress with the board through `useSeat`.

<!-- typecheck: game src/ui/Board.vue -->
```vue
<script setup lang="ts">
import { computed } from 'vue';
import { useSeat } from '@boardsmith/engine/stepped/ui';
import { SIZE, board, type game } from '../rules/index.js';

const seat = useSeat<typeof game>();

const stones = computed(() => seat.view?.data.stones ?? {});

// Pointy-top hexes of radius 1: each row sits half a hex right of the row above, as hexGrid lays them out.
const WIDTH = Math.sqrt(3);
const center = (at: string): { x: number; y: number } => {
  const { row, col } = board.cell(at);
  return { x: WIDTH * (col + row / 2 + 0.5), y: 1 + 1.5 * row };
};
const corners = (at: string): string => {
  const { x, y } = center(at);
  return [30, 90, 150, 210, 270, 330]
    .map((degrees) => (degrees * Math.PI) / 180)
    .map((angle) => `${x + Math.cos(angle)},${y + Math.sin(angle)}`)
    .join(' ');
};
const viewBox = `0 0 ${WIDTH * (SIZE + (SIZE - 1) / 2)} ${1.5 * SIZE + 0.5}`;
</script>

<template>
  <svg class="hex" :viewBox="viewBox" role="group" aria-label="Hex board">
    <polygon
      v-for="at in board.cells"
      :key="at"
      :points="corners(at)"
      class="hex__cell"
      :class="{ 'hex__cell--target': seat.isTarget(at) }"
      :style="stones[at] ? { fill: `var(--bsg-seat-${stones[at]})` } : undefined"
      :aria-label="`${at}${stones[at] ? `, ${seat.nameOf(stones[at])}` : ', empty'}`"
      role="button"
      tabindex="0"
      @click="seat.pick(at)"
      @keydown.enter.prevent="seat.pick(at)"
      @keydown.space.prevent="seat.pick(at)"
    />
  </svg>
</template>

<style scoped>
.hex {
  width: min(100%, 75dvh);
}

.hex__cell {
  fill: var(--bsg-surface);
  stroke: var(--bsg-line);
  stroke-width: 0.05;
}

.hex__cell--target {
  stroke: var(--bsg-accent);
  stroke-width: 0.12;
}

.hex__cell:focus-visible {
  outline: none;
  stroke: var(--bsg-ink);
  stroke-width: 0.16;
}

@media (hover: hover) {
  .hex__cell--target:hover {
    fill: var(--bsg-surface-3);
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

export default defineUi<typeof game>({ board: Board, handles: ['place'] });
```

## Key Rules

1. **The grid is a fixed shape, not state.** `hexGrid(cols, rows)` once at the top of the rules; keep positions in the schema as cell names (`a1` is the bottom-left).
2. **Neighbours come from the grid.** `board.neighbors(at)` gives the up to six cells sharing a side; `board.cell(at)` gives `{ row, col }`, counted from the top-left.
3. **Lay hexes out as `hexGrid` does.** Each row sits half a hex right of the row above: centre x is `col + row / 2`, in hex widths.
4. **Picks are cell names**, so the Action Panel and the board offer the same options, and the panel reads as `c3`.
5. **Every cell is a press target** sized at least `--bsg-tap-min` at phone width; highlight with `seat.isTarget`.
