<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import type { Json } from '../state.js';
import MoveList from './MoveList.vue';
import PickControls from './PickControls.vue';
import { useSeat, type PanelLabels } from './seat.js';

const props = defineProps<{
  /** The game's Labels, from `src/ui/labels.ts`. */
  labels?: PanelLabels;
}>();

const seat = useSeat();

// The panel scrolls, so a refusal at its top is brought into view; jsdom, where game tests run, has no scrollIntoView.
const errorEl = ref<HTMLElement | null>(null);
watch(() => seat.error, (error) => {
  if (error !== null) void nextTick(() => errorEl.value?.scrollIntoView?.({ block: 'nearest' }));
});

const plainly = (value: Json): string =>
  Array.isArray(value) ? value.map(plainly).join(' → ') : typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value);

// The move being made is worded from the view its picks were made against, which the seat keeps until the table has checked them against a newer one.
const described = (option: Json): string => {
  const { move, picks, next, view } = seat.making!;
  return props.labels?.option?.({ move, pick: next.name, option, picks, view } as never) ?? plainly(option);
};

const named = (move: string, label: string, view: unknown = seat.view): string => props.labels?.move?.({ move, view } as never) ?? label;

const prompted = (): string => {
  const { move, picks, next, view } = seat.making!;
  return props.labels?.prompt?.({ move, pick: next.name, picks, view } as never) ?? next.prompt ?? next.name;
};
</script>

<template>
  <div class="bs-stepped-panel" role="group" aria-label="Actions">
    <p v-if="seat.error" ref="errorEl" class="bs-stepped-panel__error" role="alert">{{ seat.error }}</p>
    <template v-if="seat.making">
      <p class="bs-stepped-panel__prompt">
        <strong>{{ named(seat.making.move, seat.making.label, seat.making.view) }}</strong>: {{ prompted() }}
      </p>
      <p v-if="seat.making.path.length > 0" class="bs-stepped-panel__path">
        So far: {{ described(seat.making.path) }}
      </p>
      <PickControls :next="seat.making.next" :prompt="prompted()" :described="described" />
      <div class="bs-stepped-panel__steps">
        <button type="button" @click="seat.back()">Back</button>
        <button type="button" @click="seat.cancel()">Cancel</button>
      </div>
    </template>
    <MoveList v-else :named="named" />
    <div v-if="seat.canUndo" class="bs-stepped-panel__steps">
      <button type="button" @click="seat.undo()">Undo</button>
    </div>
  </div>
</template>

<style scoped>
.bs-stepped-panel {
  /* Beside the shell's turn token in the bar, never wrapped under it. */
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.bs-stepped-panel p {
  margin: 0;
}

.bs-stepped-panel__steps {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem;
}

.bs-stepped-panel__error {
  color: var(--bsg-danger);
}
</style>

<style src="./controls.css"></style>
