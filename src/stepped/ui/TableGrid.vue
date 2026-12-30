<script setup lang="ts">
// A zone whose pieces stand on a board's cells.
import { computed } from 'vue';
import type { DrawnZone } from '../drawn.js';
import type { ContrastInk } from '../../ui/utils/color-contrast.js';
import TablePiece from './TablePiece.vue';
import TableZone from './TableZone.vue';
import { boardOf, type TableMoves } from './table-moves.js';
import { pieceWords } from './wording.js';

const props = defineProps<{
  zone: DrawnZone;
  heading: string;
  owner?: string;
  moves: TableMoves;
  viewer: number | null;
  names: (seat: number) => string;
  // The colour a seat's pieces take, and the ink that reads on it.
  colours: (seat: number) => { readonly fill: string } & ContrastInk;
}>();

const grid = computed(() => props.zone.grid!);

// A cell is too small for most names, so a piece shows its initials, and the key under the grid says what they stand for.
const initials = (name: string): string => (name.length <= 3 ? name : name.split(/\s+/).map((word) => [...word][0]).join('').slice(0, 3).toUpperCase());

interface Standing {
  readonly id: string;
  readonly mark: string;
  readonly words: string;
  readonly lit: boolean;
  readonly picked: boolean;
  readonly style: Readonly<Record<string, string>> | undefined;
}
const standing = computed(() => {
  const by = new Map<string, Standing[]>();
  for (const [id, cell] of Object.entries(props.zone.cells ?? {})) {
    const owner = props.zone.owners?.[id] ?? props.zone.seat;
    const colour = owner === null ? undefined : props.colours(owner);
    const piece = {
      id,
      mark: initials(props.zone.names[id]!),
      words: pieceWords(props.zone, id, props.viewer, props.names),
      lit: props.moves.lit(props.zone, id),
      picked: props.moves.picked(props.zone, id),
      style: colour && { background: colour.fill, color: colour.ink, textShadow: colour.textShadow },
    };
    by.set(cell, [...(by.get(cell) ?? []), piece]);
  }
  return by;
});
const rows = computed(() => {
  const { cells } = boardOf(grid.value);
  return Array.from({ length: grid.value.rows }, (_, row) =>
    cells.slice(row * grid.value.cols, (row + 1) * grid.value.cols).map((cell) => ({ cell, pieces: standing.value.get(cell) ?? [], lit: props.moves.lit(props.zone, cell), picked: props.moves.picked(props.zone, cell) })),
  );
});
const legend = computed(() => [...new Map(Object.values(props.zone.names).map((name) => [name, initials(name)]))].filter(([name, mark]) => name !== mark));

// The pieces on no cell, such as those not yet placed.
const beside = computed((): DrawnZone | null => {
  const names = Object.fromEntries(Object.entries(props.zone.names).filter(([id]) => !Object.hasOwn(props.zone.cells ?? {}, id)));
  const count = props.zone.count - standing.value.size - [...standing.value.values()].reduce((more, pieces) => more + pieces.length - 1, 0);
  return count === 0 ? null : { ...props.zone, kind: null, names, count };
});
</script>

<template>
  <section class="bs-table__grid" :aria-label="`${owner === undefined ? '' : `${owner}: `}${heading}`">
    <h4 class="bs-table__heading" aria-hidden="true">{{ heading }}</h4>
    <div class="bs-table__cells" :class="{ 'bs-table__cells--hex': grid.hex }" :style="{ '--cols': grid.cols, '--rows': grid.rows }">
      <div v-for="(row, at) in rows" :key="at" class="bs-table__line" :style="{ '--row': at }">
        <TablePiece v-for="{ cell, pieces, lit, picked } in row" :key="cell" class="bs-table__cell" :label="lit ? [cell, ...pieces.map(({ words }) => words)].join(', ') : undefined" :lit="lit" :picked="picked" @press="moves.press(cell)">
          <TablePiece v-for="piece in pieces" :key="piece.id" class="bs-table__man" :label="piece.words" :lit="piece.lit && !lit" :picked="piece.picked" :style="piece.style" @press="moves.press(piece.id)">{{ piece.mark }}</TablePiece>
        </TablePiece>
      </div>
    </div>
    <ul v-if="legend.length > 0" class="bs-table__key" role="list" aria-hidden="true">
      <li v-for="[name, mark] in legend" :key="name"><b>{{ mark }}</b> {{ name }}</li>
    </ul>
    <TableZone v-if="beside" :zone="beside" :heading="`Not on the ${heading.toLowerCase()} board`" :moves="moves" small />
  </section>
</template>

<style scoped>
.bs-table__grid {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--bsg-s2);
}

.bs-table__heading {
  margin: 0;
  font-size: var(--bsg-text-sm);
  font-weight: 500;
  color: var(--bsg-ink-2);
}

/* Each cell takes an even share of the width, up to 4rem and never under 24px, and the grid stays short enough to see with the hand. */
.bs-table__cells {
  --across: var(--cols);
  --cell: max(24px, min(4rem, calc((100cqi - 2 * var(--bsg-s4)) / var(--across)), calc(62dvh / var(--rows))));
  box-sizing: border-box;
  max-width: 100%;
  overflow-x: auto;
  border: 1px solid var(--bsg-line-2);
  border-radius: var(--bsg-r-sm);
}

.bs-table__line {
  display: flex;
  width: max-content;
}

.bs-table__cell {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 1px;
  width: var(--cell);
  height: var(--cell);
  padding: 0;
  overflow: hidden;
  background: var(--bsg-surface);
  border: 0;
  box-shadow: inset 0 0 0 0.5px var(--bsg-line-2);
}

/* Inside the cell, so a neighbour never covers the ring. */
.bs-table__cell[data-lit],
.bs-table__cell[data-picked] {
  outline-offset: -3px;
}

.bs-table__cell[data-lit] {
  background: var(--bsg-selectable);
}

/* Every other row's half step adds up across a rhombus of hexes. */
.bs-table__cells--hex {
  --across: calc(var(--cols) + var(--rows) / 2);
  border: 0;
}

.bs-table__cells--hex .bs-table__line {
  margin-inline-start: calc(var(--row) * var(--cell) / 2);
}

.bs-table__cells--hex .bs-table__line + .bs-table__line {
  margin-top: calc(var(--cell) * -0.14);
}

.bs-table__cells--hex .bs-table__cell {
  clip-path: polygon(50% 0, 100% 25%, 100% 75%, 50% 100%, 0 75%, 0 25%);
  background: var(--bsg-surface-3);
  outline: 0;
}

/* Clipping would cut an outline off, so a hex is ringed by a smaller hex inside it. */
.bs-table__cells--hex .bs-table__cell[data-lit] {
  background: var(--bsg-accent);
}

.bs-table__cells--hex .bs-table__cell[data-picked],
.bs-table__cells--hex .bs-table__cell[aria-pressed='true'] {
  z-index: 1;
  background: var(--bsg-ink);
}

.bs-table__cells--hex .bs-table__cell:is([data-lit], [data-picked])::before {
  content: '';
  position: absolute;
  inset: 3px;
  z-index: -1;
  clip-path: inherit;
  background: var(--bsg-surface);
}

/* The button's own focus ring is clipped too, so the inner hex fills. */
.bs-table__cells--hex .bs-table__cell:focus-visible::before {
  background: var(--bsg-ink);
}

.bs-table__man {
  flex: 0 1 78%;
  min-width: 0;
  aspect-ratio: 1;
  display: grid;
  place-items: center;
  padding: 0;
  font-size: clamp(0.625rem, calc(var(--cell) * 0.34), 1.125rem);
  font-weight: 700;
  color: var(--bsg-ink);
  background: var(--bsg-surface-3);
  border: 1px solid var(--bsg-ink-2);
  border-radius: 50%;
}

.bs-table__key {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--bsg-s1) var(--bsg-s4);
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: var(--bsg-text-sm);
  color: var(--bsg-ink-2);
}
</style>
