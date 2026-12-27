<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { Json } from '../state.js';
import MoveList from './MoveList.vue';
import PickControls from './PickControls.vue';
import { useSeat, type PanelLabels } from './seat.js';
import './controls.css';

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

// Each new pick opens at its prompt, even when the player had scrolled the panel to reach the control that opened it.
const promptEl = ref<HTMLElement | null>(null);
watch(() => (seat.making ? `${seat.making.move} ${seat.making.next.name}` : null), (pick) => {
  if (pick !== null) void nextTick(() => promptEl.value?.scrollIntoView?.({ block: 'nearest' }));
});

// A redraw can drop or move the control the keyboard was on, which leaves focus on the page; it goes back to that control, else to the first pick or move, else to the panel. A pointer, or focus taken elsewhere such as by the board, lets it go.
const panelEl = ref<HTMLElement | null>(null);
let pointed = false;
let held: HTMLElement | null = null;
const point = () => { pointed = true; };
const typed = () => { pointed = false; };
const follow = (event: FocusEvent) => {
  held = !pointed && panelEl.value?.contains(event.target as Node) ? (event.target as HTMLElement) : null;
};
const restore = () => {
  const root = panelEl.value;
  const at = document.activeElement;
  if (root === null || held === null || (at !== document.body && at !== root)) return;
  const target = held !== root && root.contains(held) ? held : root.querySelector<HTMLElement>('.bs-stepped-panel__options :is(button, input), .bs-stepped-panel__moves button') ?? root;
  target.focus();
};
const redrawn = new MutationObserver(restore);
onMounted(() => {
  document.addEventListener('pointerdown', point, true);
  document.addEventListener('keydown', typed, true);
  document.addEventListener('focusin', follow, true);
  redrawn.observe(panelEl.value!, { childList: true, subtree: true });
});
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', point, true);
  document.removeEventListener('keydown', typed, true);
  document.removeEventListener('focusin', follow, true);
  redrawn.disconnect();
});
// A held Enter repeats a button's click, which would now land on each next pick in turn.
const once = (event: KeyboardEvent) => {
  if (event.repeat) event.preventDefault();
};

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
