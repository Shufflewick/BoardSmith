<script setup lang="ts">
// The dev host's bar over a @boardsmith/engine/stepped table: the seat menu, the game's controls and the panels for its moves, its deal and its debugging.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { handleEscape } from '../../ui/utils/escape.js';
import type { ToPage } from '../commands/stepped-dev-host.js';
import type { Json } from '../../stepped/index.js';
import type { Deal } from './stepped-dev-table.js';
import DevDebugPanel from './DevDebugPanel.vue';
import DevMoveList from './DevMoveList.vue';
import DevSeatMenu from './DevSeatMenu.vue';
import DevTableSetup from './DevTableSetup.vue';

const props = defineProps<{ table: Extract<ToPage, { type: 'table' }>; seat: number; following: boolean; stateView: boolean; notice: string; failed: boolean }>();
const emit = defineEmits<{ seat: [seat: number]; follow: []; stateView: []; leave: []; restart: []; save: []; expire: [deadlineAt: number | null]; wake: [at: number]; travel: [to: number]; deal: [deal: Deal]; colour: [seat: number, colour: string]; edit: [data: Json]; inspect: [seats: readonly number[]] }>();

const seatMenuOpen = ref(false);
const moreOpen = ref(false);
const movesOpen = ref(false);
const setupOpen = ref(false);
const debugOpen = ref(false);
const root = ref<HTMLElement | null>(null);
const seatLabel = computed(() => (props.following ? `Following · Seat ${props.seat}` : `Seat ${props.seat}`));
const timerTitle = computed(() => (props.table.timer === null ? '' : `The time limit is ${props.table.timer.seconds} seconds; when it runs out, dev makes ${props.table.timer.idle} for each seat it is offered and available to, as the platform does. This runs it out now.`));

function closeMenus(): void {
  seatMenuOpen.value = false;
  moreOpen.value = false;
}
const dismiss = (event: PointerEvent) => {
  if (!root.value?.contains(event.target as Node)) closeMenus();
};
const escape = (event: KeyboardEvent) => {
  if (seatMenuOpen.value || moreOpen.value) handleEscape(event, closeMenus);
};
// A press on the table lands in its frame, which takes focus from this window.
onMounted(() => {
  document.addEventListener('pointerdown', dismiss);
  document.addEventListener('keydown', escape);
  window.addEventListener('blur', closeMenus);
});

// New game asks once more before it throws the moves away, and stops asking a moment later.
const confirming = ref(false);
let disarm: ReturnType<typeof setTimeout> | undefined;
function newGame(): void {
  clearTimeout(disarm);
  if (confirming.value) {
    confirming.value = false;
    closeMenus();
    emit('restart');
    return;
  }
  confirming.value = true;
  disarm = setTimeout(() => (confirming.value = false), 3000);
}
onBeforeUnmount(() => {
  clearTimeout(disarm);
  document.removeEventListener('pointerdown', dismiss);
  document.removeEventListener('keydown', escape);
  window.removeEventListener('blur', closeMenus);
});

function chosen(act: () => void): void {
  closeMenus();
  act();
}
</script>

<template>
  <header ref="root" class="dev-bar">
    <div class="dev-bar__row">
      <span class="dev-bar__brand">Dev</span>
      <div class="dev-bar__seat">
        <button type="button" class="dev-bar__seat-button" aria-haspopup="true" aria-controls="dev-seat-menu" :aria-expanded="seatMenuOpen" @click="moreOpen = false; seatMenuOpen = !seatMenuOpen">
          {{ seatLabel }} ▾
        </button>
        <DevSeatMenu
          v-if="seatMenuOpen"
          :table="table"
          :seat="seat"
          :following="following"
          @seat="(chosenSeat) => chosen(() => emit('seat', chosenSeat))"
          @follow="chosen(() => emit('follow'))"
          @leave="chosen(() => emit('leave'))"
        />
      </div>
      <button type="button" class="dev-bar__more" aria-label="More dev controls" aria-haspopup="true" aria-controls="dev-actions" :aria-expanded="moreOpen" @click="seatMenuOpen = false; moreOpen = !moreOpen">…</button>
      <div id="dev-actions" class="dev-bar__actions" :class="{ 'is-open': moreOpen }">
        <button type="button" class="dev-bar__button" :class="{ 'is-confirming': confirming }" @click="newGame">{{ confirming ? 'Confirm new game?' : 'New game' }}</button>
        <button
          v-if="table.timer"
          type="button"
          class="dev-bar__button"
          :title="timerTitle"
          @click="chosen(() => emit('expire', table.deadlineAt))"
        >Run out the timer</button>
        <button
          v-if="table.nextWake !== null"
          type="button"
          class="dev-bar__button"
          title="Moves dev's clock forward to when the next wake is due, and runs it now. Moves made after it are stamped from then on."
          @click="chosen(() => emit('wake', table.nextWake!))"
        >Run next wake</button>
        <button type="button" class="dev-bar__button" :class="{ 'is-on': movesOpen }" :aria-expanded="movesOpen" aria-controls="dev-moves" @click="closeMenus(); movesOpen = !movesOpen">Moves ({{ table.moves.length }})</button>
        <button type="button" class="dev-bar__button" :class="{ 'is-on': setupOpen }" :aria-expanded="setupOpen" aria-controls="dev-setup" @click="closeMenus(); setupOpen = !setupOpen">Table setup</button>
        <button type="button" class="dev-bar__button" :class="{ 'is-on': stateView }" :aria-pressed="stateView" @click="chosen(() => emit('stateView'))">Show state, not board</button>
        <button type="button" class="dev-bar__button" :class="{ 'is-on': debugOpen }" :aria-expanded="debugOpen" aria-controls="dev-debug" @click="closeMenus(); debugOpen = !debugOpen">Debug</button>
        <button type="button" class="dev-bar__button" @click="chosen(() => emit('save'))">Save as test</button>
      </div>
    </div>
    <p class="dev-bar__notice" role="status">{{ notice }}</p>
    <p class="dev-bar__warning" role="status">{{ table.tooBig }}</p>
    <DevMoveList v-if="movesOpen" :moves="table.moves" :at="table.at" @travel="(to) => emit('travel', to)" />
    <!-- Kept alive, so closing the panel keeps an edit half written. -->
    <KeepAlive><DevDebugPanel v-if="debugOpen" :table="table" :failed="failed" @edit="(data) => emit('edit', data)" @inspect="(seats) => emit('inspect', seats)" /></KeepAlive>
    <DevTableSetup v-if="setupOpen" :table="table" @deal="(dealt) => emit('deal', dealt)" @colour="(colourSeat, colour) => emit('colour', colourSeat, colour)" />
  </header>
</template>

<style>
/* Unscoped, as the seat menu and Table setup draw with these classes too; dev-bar__ keeps them to this bar. */
.dev-bar {
  position: relative;
  z-index: 30;
  background: var(--bsg-surface);
  border-bottom: 1px solid var(--bsg-line);
  color: var(--bsg-ink);
  font: 0.85rem system-ui, -apple-system, sans-serif;
}

.dev-bar__row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 12px;
  min-height: 34px;
}

.dev-bar__brand {
  flex: none;
  font-size: 0.72rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--bsg-ink-3);
}

.dev-bar__seat {
  position: relative;
}

.dev-bar__seat-button {
  padding: 2px 8px;
  border: 1px solid color-mix(in srgb, var(--bsg-accent) 30%, transparent);
  border-radius: 4px;
  background: color-mix(in srgb, var(--bsg-accent) 15%, transparent);
  color: var(--bsg-accent-2);
  font-size: 0.7rem;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  cursor: pointer;
}

.dev-bar__seat-button:hover {
  background: color-mix(in srgb, var(--bsg-accent) 25%, transparent);
}

.dev-bar__menu {
  position: absolute;
  top: calc(100% + 4px);
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 4px;
  border: 1px solid var(--bsg-line);
  border-radius: 6px;
  background: var(--bsg-surface);
  box-shadow: 0 4px 12px color-mix(in srgb, var(--bsg-bg) 50%, transparent);
}

.dev-bar__menu--seats {
  left: 0;
  min-width: 200px;
  max-height: 60vh;
  overflow-y: auto;
}

.dev-bar__item {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 6px 8px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--bsg-ink);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.dev-bar__item:hover {
  background: color-mix(in srgb, var(--bsg-accent) 10%, transparent);
}

.dev-bar__item[aria-pressed='true'] {
  color: var(--bsg-accent-2);
}

.dev-bar__sep {
  height: 1px;
  margin: 4px 2px;
  background: var(--bsg-line);
}

.dev-bar__dot {
  flex-shrink: 0;
  width: 7px;
  height: 7px;
  border-radius: 50%;
}

.dev-bar__dot.is-open {
  background: var(--bsg-ok);
}

.dev-bar__dot.is-closed {
  background: var(--bsg-away);
}

.dev-bar__you {
  color: var(--bsg-ink-3);
  font-size: 0.8em;
}

.dev-bar__actions {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-left: auto;
}

.dev-bar__button {
  padding: 3px 10px;
  border: 1px solid var(--bsg-line-2);
  border-radius: 6px;
  background: transparent;
  color: var(--bsg-ink-2);
  font: inherit;
  font-size: 0.78rem;
  line-height: 1.3;
  cursor: pointer;
}

.dev-bar__button:hover {
  background: var(--bsg-field);
}

.dev-bar__button.is-on,
.dev-bar__button[aria-current='step'] {
  border-color: var(--bsg-accent);
  background: color-mix(in srgb, var(--bsg-accent) 15%, transparent);
  color: var(--bsg-accent-2);
}

.dev-bar__button.is-confirming {
  border-color: color-mix(in srgb, var(--bsg-danger) 60%, transparent);
  color: var(--bsg-danger);
}

.dev-bar__button--primary {
  border-color: transparent;
  background: var(--bsg-accent-2);
  color: var(--bsg-accent-ink);
  font-weight: 650;
}

.dev-bar__more {
  display: none;
  margin-left: auto;
  padding: 3px 10px;
  border: 1px solid var(--bsg-line-2);
  border-radius: 6px;
  background: transparent;
  color: var(--bsg-ink);
  font: inherit;
  cursor: pointer;
}

.dev-bar :focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--bsg-bg), 0 0 0 4px var(--bsg-accent);
}

.dev-bar__notice {
  margin: 0;
  padding: 0 12px 4px;
  color: var(--bsg-ink-2);
}

.dev-bar__warning {
  margin: 0;
  padding: 4px 12px;
  border-top: 1px solid var(--bsg-line);
  color: var(--bsg-warn);
}

.dev-bar__notice:empty,
.dev-bar__warning:empty {
  display: none;
}

.dev-bar__panel {
  margin: 0;
  padding: 10px 12px 12px;
  border-top: 1px solid var(--bsg-line);
  max-height: 40vh;
  overflow-y: auto;
}

.dev-bar__moves {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  list-style: none;
}

.dev-bar__facts {
  display: grid;
  gap: 3px;
  margin: 0;
}

.dev-bar__facts div {
  display: flex;
  gap: 12px;
  align-items: baseline;
}

.dev-bar__facts dt {
  min-width: 100px;
  color: var(--bsg-ink-3);
  font-size: 0.8rem;
}

.dev-bar__facts dd {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}

.dev-bar__deal {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
  align-items: center;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--bsg-line-2);
  color: var(--bsg-ink-3);
  font-size: 0.8rem;
}

.dev-bar__deal label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
}

.dev-bar__deal input:not([type='checkbox']),
.dev-bar__deal select {
  min-width: 0;
  padding: 3px 6px;
  border: 1px solid var(--bsg-line);
  border-radius: 4px;
  background: var(--bsg-bg);
  color: var(--bsg-ink);
  font: inherit;
}

/* One seat's picks, on a line of its own so each seat reads as a row. */
.dev-bar__seat-picks {
  display: flex;
  flex-basis: 100%;
  flex-wrap: wrap;
  gap: 8px 12px;
  align-items: center;
  margin: 0;
  padding: 0;
  border: 0;
  min-width: 0;
}

.dev-bar__seat-picks legend {
  float: left;
  margin-right: 4px;
  padding: 0;
  color: var(--bsg-ink-2);
  font-weight: 600;
}

.dev-bar__swatch {
  flex-shrink: 0;
  width: 12px;
  height: 12px;
  border: 1px solid var(--bsg-line);
  border-radius: 50%;
}

.dev-bar__deal input[type='number'] {
  width: 5em;
}

.dev-bar__debug {
  max-height: 60vh;
}

.dev-bar__tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-bottom: 8px;
}

.dev-bar__debug h3 {
  margin: 8px 0 4px;
  font-size: 0.8rem;
}

.dev-bar__debug pre {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: 0.75rem ui-monospace, SFMono-Regular, Menlo, monospace;
}

.dev-bar__debug ol,
.dev-bar__debug ul {
  margin: 0;
  padding-left: 1.2em;
}

.dev-bar__hidden {
  margin-left: 8px;
  padding: 1px 6px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--bsg-danger) 15%, transparent);
  color: var(--bsg-danger);
  font-weight: 400;
}

.dev-bar__audiences {
  margin: 0 0 8px;
  border: none;
  padding: 0;
}

.dev-bar__columns {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 12px;
}

.dev-bar__column {
  min-width: 0;
}

.dev-bar__edit label {
  display: grid;
  gap: 4px;
}

.dev-bar__edit textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 6px;
  border: 1px solid var(--bsg-line);
  border-radius: 4px;
  background: var(--bsg-bg);
  color: var(--bsg-ink);
  font: 0.75rem ui-monospace, SFMono-Regular, Menlo, monospace;
}

.dev-bar__edit [role='alert'] {
  color: var(--bsg-danger);
}

/* A finger's target, as the shell's controls have; a checkbox keeps its size and its label is the target. */
@media (pointer: coarse) {
  .dev-bar button,
  .dev-bar select,
  .dev-bar input:not([type='checkbox']),
  .dev-bar__deal label {
    min-width: 44px;
    min-height: 44px;
  }
}

@media (width < 640px) {
  .dev-bar__more {
    display: block;
  }

  .dev-bar__actions {
    display: none;
  }

  .dev-bar__actions.is-open {
    position: absolute;
    top: 100%;
    right: 12px;
    z-index: 10;
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 4px;
    min-width: 200px;
    padding: 6px;
    border: 1px solid var(--bsg-line);
    border-radius: 6px;
    background: var(--bsg-surface);
    box-shadow: 0 4px 12px color-mix(in srgb, var(--bsg-bg) 60%, transparent);
  }
}
</style>
