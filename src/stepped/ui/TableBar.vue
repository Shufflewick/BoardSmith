<script setup lang="ts">
// What the pieces on the table cannot say for themselves: the moves no piece starts, the pick being made, and the options of a pick that are nowhere on the table. Its controls are the Action Panel's own, on the seat both share.
import { computed, nextTick, ref, watch } from 'vue';
import MoveName from './MoveName.vue';
import PickControls from './PickControls.vue';
import { useSeat } from './seat.js';
import type { TableMoves } from './table-moves.js';
import type { wordingOf } from './wording.js';
import './controls.css';

const props = defineProps<{ moves: TableMoves; words: ReturnType<typeof wordingOf>; destructive: readonly string[] }>();

const seat = useSeat();
const { listed, direct, onTable } = props.moves;

const bar = ref<HTMLElement | null>(null);
watch(() => (seat.making ? `${seat.making.move} ${seat.making.next.name}` : null), (pick) => {
  if (pick !== null) void nextTick(() => bar.value?.scrollIntoView?.({ block: 'nearest' }));
});

const marking = computed(() => {
  const { making } = seat;
  if (!onTable.value || making?.next.kind !== 'chooseMany') return null;
  const { min, max } = making.next;
  const count = making.marked.length;
  return { limit: min === max ? `Choose ${min}` : `Choose ${min} to ${max}`, enough: count >= min && count <= max };
});
const either = new Intl.ListFormat('en', { type: 'disjunction' });
const starting = computed(() => either.format(direct.value.map(({ move, label }) => props.words.move(move, label))));
</script>

<template>
  <div ref="bar" class="bs-table__moves bs-stepped-panel" role="group" aria-label="Moves on the table">
    <template v-if="seat.making">
      <p><strong>{{ words.move(seat.making.move, seat.making.label, seat.making.view) }}</strong>: {{ words.prompt() }}</p>
      <template v-if="marking">
        <span>{{ marking.limit }}</span>
        <button type="button" :disabled="!marking.enough" @click="seat.confirm()">Done</button>
      </template>
      <PickControls v-else-if="!onTable" :next="seat.making.next" :prompt="words.prompt()" :described="words.option" />
      <button type="button" @click="seat.back()">Back</button>
    </template>
    <template v-else>
      <p v-if="direct.length > 0"><strong>{{ starting }}</strong>: choose a ringed piece</p>
      <button v-for="offer in listed" :key="offer.move" type="button" :class="{ 'bs-stepped-panel__destructive': destructive.includes(offer.move) }" @click="seat.start(offer.move)">
        <MoveName :name="words.move(offer.move, offer.label)" :destructive="destructive.includes(offer.move)" />
      </button>
    </template>
    <button v-if="seat.canUndo" type="button" @click="seat.undo()">Undo</button>
  </div>
</template>

<style scoped>
/* Keeps its height while there is nothing to say, so the hand under it does not jump between turns. */
.bs-table__moves {
  box-sizing: border-box;
  width: 100%;
  min-height: calc(var(--bsg-tap-min) + 2 * var(--bsg-s1));
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: var(--bsg-s2);
  padding: var(--bsg-s1) 0;
}

.bs-table__moves p {
  margin: 0;
}
</style>
