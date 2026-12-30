<script setup lang="ts">
// A zone with no cells: its pieces in a row, or a deck or pile in one stack.
import { computed } from 'vue';
import type { DrawnZone } from '../drawn.js';
import TablePiece from './TablePiece.vue';
import type { TableMoves } from './table-moves.js';

const props = defineProps<{
  zone: DrawnZone;
  heading: string;
  // Read before the heading, so a screen reader hears whose zone it is.
  owner?: string;
  moves: TableMoves;
  // Another seat's zones are drawn small.
  small?: boolean;
}>();

const pieces = computed(() => Object.entries(props.zone.names).map(([id, name]) => ({ id, name, lit: props.moves.lit(props.zone, id), picked: props.moves.picked(props.zone, id) })));
const down = computed(() => props.zone.count - pieces.value.length);
const stacked = computed(() => props.zone.kind === 'deck' || props.zone.kind === 'pile');
// A pile that names no top shows the one piece in it, or else only how many it holds.
const top = computed(() => pieces.value.find(({ id }) => id === props.zone.top) ?? (props.zone.count === 1 ? pieces.value[0] : undefined));
// A stack is spread out while a piece under its top one may be picked, so every option can be reached.
const spread = computed(() => !stacked.value || pieces.value.some((piece) => (piece.lit || piece.picked) && piece !== top.value));

const held = computed(() => {
  if (props.zone.count === 0) return 'empty';
  const up = pieces.value.length;
  return [...(up > 0 ? [`${up} ${up === 1 ? 'piece' : 'pieces'}`] : []), ...(down.value > 0 ? [`${down.value} face down`] : [])].join(', ');
});
</script>

<template>
  <section class="bs-table__zone" :class="{ 'bs-table__zone--small': small, 'bs-table__zone--many': spread && pieces.length > 12 }" :aria-label="`${owner === undefined ? '' : `${owner}: `}${heading}, ${held}`">
    <h4 class="bs-table__heading" aria-hidden="true">{{ heading }}</h4>
    <ul v-if="spread && pieces.length > 0" class="bs-table__row" role="list">
      <li v-for="{ id, name, lit, picked } in pieces" :key="id"><TablePiece class="bs-table__card" :lit="lit" :picked="picked" @press="moves.press(id)">{{ name }}</TablePiece></li>
      <li v-if="down > 0"><span class="bs-table__card bs-table__card--back" aria-hidden="true">{{ down }}</span></li>
    </ul>
    <template v-else>
      <TablePiece v-if="top" class="bs-table__card" :class="{ 'bs-table__card--stack': zone.count > 1 }" :lit="top.lit" :picked="top.picked" @press="moves.press(top.id)">{{ top.name }}</TablePiece>
      <span v-else class="bs-table__card" :class="zone.count === 0 ? 'bs-table__card--none' : { 'bs-table__card--back': down > 0, 'bs-table__card--stack': zone.count > 1 }" aria-hidden="true">{{ zone.count === 0 ? 'Empty' : zone.count }}</span>
      <details v-if="stacked && pieces.length > (top ? 1 : 0)" class="bs-table__all">
        <summary>See all {{ pieces.length }}</summary>
        <ul role="list">
          <li v-for="{ id, name } in pieces" :key="id">{{ name }}</li>
        </ul>
      </details>
    </template>
  </section>
</template>

<style scoped>
.bs-table__zone {
  --card: 5.25rem;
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

.bs-table__row {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--bsg-s2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.bs-table__row > li {
  display: flex;
}

/* A card is as wide as its longest word, so names wrap between words and cards keep one size. */
.bs-table__card {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  width: min-content;
  min-width: var(--card);
  max-width: 9rem;
  min-height: calc(var(--card) * 1.3);
  padding: var(--bsg-s1) var(--bsg-s2);
  font-size: var(--bsg-text-sm);
  font-weight: 600;
  line-height: var(--bsg-line-tight);
  text-align: center;
  text-wrap: balance;
  overflow-wrap: break-word;
  color: var(--bsg-ink);
  background: var(--bsg-surface);
  border: 1px solid var(--bsg-line-2);
  border-radius: var(--bsg-r-sm);
  box-shadow: var(--bsg-elevation);
  transition: transform var(--bsg-dur-fast) var(--bsg-ease);
}

.bs-table__card[data-lit] {
  transform: translateY(calc(-1 * var(--bsg-s1)));
}

@media (hover: hover) {
  .bs-table__card[data-lit]:hover {
    transform: translateY(calc(-1 * var(--bsg-s2)));
  }
}

.bs-table__card--back {
  font-size: var(--bsg-text-lg);
  font-variant-numeric: tabular-nums;
  color: var(--bsg-ink-2);
  background: repeating-linear-gradient(45deg, var(--bsg-surface-3) 0 4px, var(--bsg-surface-2) 4px 8px);
}

.bs-table__card--stack {
  box-shadow: 2px 2px 0 -1px var(--bsg-surface-3), 2px 2px 0 0 var(--bsg-line-2), 4px 4px 0 -1px var(--bsg-surface-3), 4px 4px 0 0 var(--bsg-line-2);
}

.bs-table__card--none {
  font-weight: 500;
  color: var(--bsg-ink-2);
  background: none;
  border-style: dashed;
  box-shadow: none;
}

.bs-table__all {
  font-size: var(--bsg-text-sm);
}

.bs-table__all summary {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: var(--bsg-tap-min);
  color: var(--bsg-ink-2);
  cursor: pointer;
  text-decoration: underline;
}

.bs-table__all summary:focus-visible {
  outline: 2px solid var(--bsg-accent);
}

.bs-table__all ul {
  max-width: 16rem;
  margin: 0;
  padding: 0;
  list-style: none;
  text-align: center;
}

/* A long hand trades height for reach, so more of it is on screen at once. */
.bs-table__zone--many .bs-table__row {
  gap: 6px;
}

.bs-table__zone--many .bs-table__card {
  min-height: var(--bsg-tap-min);
}

.bs-table__zone--small {
  --card: 2.5rem;
}

.bs-table__zone--small .bs-table__card:not(.bs-table__card--back) {
  min-width: 3.5rem;
  font-size: var(--bsg-text-xs);
}
</style>
