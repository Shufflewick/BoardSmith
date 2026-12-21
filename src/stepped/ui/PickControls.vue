<script setup lang="ts">
import { computed, ref } from 'vue';
import type { PickOffer } from '../moves.js';
import type { Json } from '../state.js';
import { useSeat } from './seat.js';

const props = defineProps<{
  next: PickOffer;
  described: (value: Json) => string;
}>();

const seat = useSeat();
const entered = ref<string | number>('');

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
  <div v-if="next.kind === 'choose'" class="bs-stepped-panel__options">
    <button v-for="option in seat.choices" :key="described(option)" type="button" @click="seat.pick(option)">
      {{ described(option) }}
    </button>
  </div>
  <fieldset v-else-if="next.kind === 'chooseMany'" class="bs-stepped-panel__options">
    <legend>Choose {{ next.min }} to {{ next.max }}</legend>
    <label v-for="option in seat.choices" :key="described(option)">
      <input type="checkbox" :checked="seat.isMarked(option)" @change="seat.pick(option)" />
      {{ described(option) }}
    </label>
    <button type="button" :disabled="!enough" @click="seat.confirm()">Done</button>
  </fieldset>
  <form v-else class="bs-stepped-panel__options" @submit.prevent="enter()">
    <input v-model="entered" v-bind="limits" :aria-label="next.name" />
    <button type="submit">OK</button>
  </form>
</template>

<style scoped>
.bs-stepped-panel__options {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem;
}

button,
input,
label {
  min-width: var(--bsg-tap-min);
  min-height: var(--bsg-tap-min);
}

label {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
}
</style>
