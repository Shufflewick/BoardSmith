<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import { key, type PickOffer } from '../moves.js';
import type { Json } from '../state.js';
import { useSeat } from './seat.js';

const props = defineProps<{
  next: PickOffer;
  prompt: string;
  described: (value: Json) => string;
}>();

const seat = useSeat();
const idPrefix = useId();
const entered = ref<string | number>('');

// More buttons than this would bury the panel under a large board, so the rest are found by typing.
const SHOWN = 24;
const sought = ref('');
const shown = ref(SHOWN);
watch(() => key([seat.making?.move, seat.making?.picks, props.next.name]), () => {
  sought.value = '';
  entered.value = props.next.kind === 'number' ? (props.next.initial ?? '') : '';
}, { immediate: true });
// The game can change under an open pick: a field the player has not touched follows the new starting value.
watch(() => (props.next.kind === 'number' ? props.next.initial : undefined), (now, before) => {
  if (entered.value === (before ?? '')) entered.value = now ?? '';
});
watch([sought, () => props.next.name], () => {
  shown.value = SHOWN;
});
// A `reason` marks an option the rules list but say may not be picked now: it sits greyed in its place, its reason read with it. A path being built goes on only through options that may be picked.
const rows = computed(() => {
  const { next } = props;
  const all: { readonly option: Json; readonly reason?: { readonly id: string; readonly text: string } }[] = seat.choices.map((option) => ({ option }));
  if (next.kind !== 'choose' || (seat.making?.path.length ?? 0) > 0) return all;
  for (const { option, at, reason } of next.unavailable ?? []) all.splice(at, 0, { option, reason: { id: `${idPrefix}-${at}`, text: reason } });
  return all;
});
const many = computed(() => rows.value.length > SHOWN);
const words = computed(() => (many.value ? sought.value.trim().toLowerCase() : ''));
// What reads exactly as typed comes first, then what starts with it, then what holds it.
const rank = (label: string): number => (label === words.value ? 0 : label.startsWith(words.value) ? 1 : label.includes(words.value) ? 2 : 3);
const found = computed(() => {
  if (words.value === '') return rows.value;
  return rows.value
    .map((row) => ({ row, rank: rank(props.described(row.option).toLowerCase()) }))
    .filter((one) => one.rank < 3)
    .sort((a, b) => a.rank - b.rank)
    .map((one) => one.row);
});
// Marks always show, so the panel never hides one the board made.
const listed = computed(() => {
  const visible = found.value.slice(0, shown.value);
  return [...rows.value.filter((row) => seat.isMarked(row.option) && !visible.includes(row)), ...visible];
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

const limit = computed(() => {
  const { next } = props;
  if (next.kind !== 'chooseMany') return '';
  return next.min === next.max ? `Choose ${next.min}` : `Choose ${next.min} to ${next.max}`;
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
  await seat.pick(number ? Number(entered.value) : String(entered.value));
}
</script>

<template>
  <div v-if="many" class="bs-stepped-panel__options">
    <input v-model="sought" type="search" aria-label="Find an option" placeholder="Find an option" />
    <button v-if="seat.boardListens" type="button" @click="seat.handToBoard()">Choose on the board</button>
    <p class="bs-stepped-panel__count" role="status">{{ count }}</p>
  </div>
  <div v-if="next.kind === 'choose'" class="bs-stepped-panel__options" data-bs-panel-reach>
    <template v-for="{ option, reason } in listed" :key="key(option)">
      <button type="button" :aria-disabled="reason !== undefined" :aria-describedby="reason?.id" @click="seat.pick(option)">
        {{ described(option) }}
      </button>
      <!-- Hidden, yet read out with the greyed option it describes. -->
      <span v-if="reason" :id="reason.id" hidden>{{ reason.text }}</span>
    </template>
    <button v-if="more" type="button" @click="shown += SHOWN">Show more</button>
  </div>
  <template v-else-if="next.kind === 'chooseMany'">
    <span class="bs-stepped-panel__limit">{{ limit }}</span>
    <div role="group" :aria-label="limit" class="bs-stepped-panel__options" data-bs-panel-reach>
      <label v-for="{ option } in listed" :key="key(option)" class="bs-stepped-panel__choice">
        <input type="checkbox" :checked="seat.isMarked(option)" @change="seat.pick(option)" />
        {{ described(option) }}
      </label>
      <button v-if="more" type="button" @click="shown += SHOWN">Show more</button>
      <button type="button" :disabled="!enough" @click="seat.confirm()">Done</button>
    </div>
  </template>
  <form v-else class="bs-stepped-panel__options" data-bs-panel-reach @submit.prevent="enter()">
    <input v-model="entered" v-bind="limits" :aria-label="prompt" />
    <button type="submit">OK</button>
  </form>
</template>

<style scoped>
/* The options join the panel's own line, so a short pick sits beside its prompt and wraps only as the width runs out. */
.bs-stepped-panel__options {
  display: contents;
}

.bs-stepped-panel__count {
  margin: 0;
}

.bs-stepped-panel__limit {
  color: var(--bsg-ink-2);
  font-weight: bold;
  white-space: nowrap;
}

.bs-stepped-panel__choice {
  min-width: var(--bsg-tap-min);
  min-height: var(--bsg-tap-min);
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  gap: var(--bsg-s2);
  padding: 0 var(--bsg-s3);
  color: var(--bsg-ink);
  background: var(--bsg-surface-2);
  border: 1px solid var(--bsg-line);
  border-radius: var(--bsg-r-sm);
  cursor: pointer;
}

.bs-stepped-panel__choice:has(:checked) {
  border-color: var(--bsg-accent);
  background: var(--bsg-selectable);
}

.bs-stepped-panel__choice:has(:focus-visible) {
  /* Inside the control, since the bar clips what overflows it. */
  outline: 2px solid var(--bsg-accent);
  outline-offset: -2px;
}

.bs-stepped-panel__choice input {
  margin: 0;
  accent-color: var(--bsg-accent);
}

@media (hover: hover) {
  .bs-stepped-panel__choice:not(:has(:checked)):hover {
    border-color: var(--bsg-line-2);
    background: var(--bsg-surface-3);
  }
}
</style>
