<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { key, type PickOffer } from '../moves.js';
import type { Json } from '../state.js';
import { useSeat } from './seat.js';

const props = defineProps<{
  next: PickOffer;
  prompt: string;
  described: (value: Json) => string;
}>();

const seat = useSeat();
const entered = ref<string | number>('');

// More buttons than this would bury the panel under a large board, so the rest are found by typing.
const SHOWN = 24;
const sought = ref('');
const shown = ref(SHOWN);
watch(() => key([seat.making?.move, seat.making?.picks, props.next.name]), () => {
  sought.value = '';
});
watch([sought, () => props.next.name], () => {
  shown.value = SHOWN;
});
const many = computed(() => seat.choices.length > SHOWN);
const words = computed(() => (many.value ? sought.value.trim().toLowerCase() : ''));
// What reads exactly as typed comes first, then what starts with it, then what holds it.
const rank = (label: string): number => (label === words.value ? 0 : label.startsWith(words.value) ? 1 : label.includes(words.value) ? 2 : 3);
const found = computed(() => {
  if (words.value === '') return seat.choices;
  return seat.choices
    .map((option) => ({ option, rank: rank(props.described(option).toLowerCase()) }))
    .filter((one) => one.rank < 3)
    .sort((a, b) => a.rank - b.rank)
    .map((one) => one.option);
});
// Marks always show, so the panel never hides one the board made.
const listed = computed(() => {
  const visible = found.value.slice(0, shown.value);
  return [...seat.choices.filter((option) => seat.isMarked(option) && !visible.includes(option)), ...visible];
});
const more = computed(() => found.value.length > shown.value);
const count = computed(() =>
  found.value.length === 0 && words.value !== '' ? `No option matches "${sought.value.trim()}".` : more.value ? `Showing ${shown.value} of ${found.value.length}. Type to narrow the list.` : '',
);

const enough = computed(() => {
  const { next } = props;
  const count = seat.making?.marked.length ?? 0;
  return next.kind === 'chooseMany' && count >= next.min && count <= next.max;
});

const limits = computed(() => {
  const { next } = props;
  if (next.kind === 'number') return { type: 'number', required: true, min: next.min, max: next.max };
  if (next.kind === 'text') return { type: 'text', minlength: next.minLength, maxlength: next.maxLength };
  return {};
});

async function enter(): Promise<void> {
  const number = props.next.kind === 'number';
  if (number && String(entered.value).trim() === '') return;
  const value = number ? Number(entered.value) : String(entered.value);
  entered.value = '';
  await seat.pick(value);
}
</script>

<template>
  <div v-if="many" class="bs-stepped-panel__options">
    <input v-model="sought" type="search" aria-label="Find an option" placeholder="Find an option" />
    <button v-if="seat.boardListens" type="button" @click="seat.handToBoard()">Choose on the board</button>
    <p class="bs-stepped-panel__count" role="status">{{ count }}</p>
  </div>
  <div v-if="next.kind === 'choose'" class="bs-stepped-panel__options">
    <button v-for="(option, i) in listed" :key="key(option)" type="button" :data-bs-panel-reach="i === 0 ? '' : undefined" @click="seat.pick(option)">
      {{ described(option) }}
    </button>
    <button v-if="more" type="button" @click="shown += SHOWN">Show more</button>
  </div>
  <fieldset v-else-if="next.kind === 'chooseMany'" class="bs-stepped-panel__options">
    <legend>Choose {{ next.min }} to {{ next.max }}</legend>
    <label v-for="(option, i) in listed" :key="key(option)" :data-bs-panel-reach="i === 0 ? '' : undefined">
      <input type="checkbox" :checked="seat.isMarked(option)" @change="seat.pick(option)" />
      {{ described(option) }}
    </label>
    <button v-if="more" type="button" @click="shown += SHOWN">Show more</button>
    <button type="button" :disabled="!enough" @click="seat.confirm()">Done</button>
  </fieldset>
  <form v-else class="bs-stepped-panel__options" @submit.prevent="enter()">
    <input v-model="entered" v-bind="limits" :aria-label="prompt" data-bs-panel-reach />
    <button type="submit">OK</button>
  </form>
</template>

<style scoped>
.bs-stepped-panel__options {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.25rem;
}

.bs-stepped-panel__count {
  margin: 0;
}

label {
  min-width: var(--bsg-tap-min);
  min-height: var(--bsg-tap-min);
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
}
</style>
