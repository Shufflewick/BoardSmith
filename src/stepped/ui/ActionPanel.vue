<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { holdFocus, once } from './hold-focus.js';
import MoveList from './MoveList.vue';
import PickControls from './PickControls.vue';
import { useSeat, type PanelLabels } from './seat.js';
import { wordingOf } from './wording.js';
import './controls.css';

const props = defineProps<{
  /** The game's Labels, from its defineUi. */
  labels?: PanelLabels;
  /** Each seat's name, as the host gives it; without it a seat is named by its number. */
  names?: (seat: number) => string;
}>();

const seat = useSeat();

// The panel scrolls, so a refusal at its top is brought into view; jsdom, where game tests run, has no scrollIntoView.
const errorEl = ref<HTMLElement | null>(null);
watch(() => seat.error, (error) => {
  if (error !== null) void nextTick(() => errorEl.value?.scrollIntoView?.({ block: 'nearest' }));
});

// Each new pick opens at its prompt, even when the player had scrolled the panel to reach the control that opened it.
const promptEl = ref<HTMLElement | null>(null);
watch(() => (seat.making ? `${seat.making.move} ${seat.making.next.name}` : null), (pick) => {
  if (pick !== null) void nextTick(() => promptEl.value?.scrollIntoView?.({ block: 'nearest' }));
});

const panelEl = ref<HTMLElement | null>(null);
holdFocus(panelEl, ['.bs-stepped-panel__options :is(button, input)', '.bs-stepped-panel__moves button']);

const { move: named, prompt: prompted, option: described } = wordingOf(seat, () => props.labels, (number) => props.names?.(number) ?? `Seat ${number}`);
</script>

<template>
  <div ref="panelEl" class="bs-stepped-panel" role="group" tabindex="-1" @keydown.enter="once" aria-label="Actions">
    <p v-if="seat.error" ref="errorEl" class="bs-stepped-panel__error" role="alert">{{ seat.error }}</p>
    <template v-if="seat.making">
      <p ref="promptEl" class="bs-stepped-panel__prompt">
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
    <MoveList v-else :named="named" :destructive="labels?.destructive ?? []" />
    <div v-if="seat.canUndo" class="bs-stepped-panel__undo">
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
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bsg-panel-gap);
}

.bs-stepped-panel p {
  margin: 0;
}

.bs-stepped-panel__steps {
  display: contents;
}

/* At the line's end, apart from the moves and the pick. */
.bs-stepped-panel__undo {
  margin-inline-start: auto;
}

.bs-stepped-panel__error {
  flex-basis: 100%;
  color: var(--bsg-danger);
}
</style>
