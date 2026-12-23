<script setup lang="ts">
// The dev host's bar over a boardsmith/stepped table: the seat menu, the game's controls and the panels for its moves and its deal.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { Json } from '../../stepped/index.js';
import { handleEscape } from '../../ui/utils/escape.js';
import type { ToPage } from '../commands/stepped-dev-host.js';
import type { Deal, DevTableShown } from './stepped-dev-table.js';

const props = defineProps<{ table: Extract<ToPage, { type: 'table' }> | null; seat: number; following: boolean; notice: string }>();
const emit = defineEmits<{ seat: [seat: number]; follow: []; leave: []; restart: []; save: []; expire: []; travel: [to: number]; deal: [deal: Deal] }>();

const seatMenuOpen = ref(false);
const moreOpen = ref(false);
const movesOpen = ref(false);
const setupOpen = ref(false);
const root = ref<HTMLElement | null>(null);

const seats = computed(() =>
  Array.from({ length: props.table?.seats ?? 0 }, (_, i) => {
    const seat = i + 1;
    // The table's name for a seat says when a bot plays it.
    return { seat, name: props.table?.players.find((player) => player.seat === seat)?.name ?? `Seat ${seat}`, open: props.table?.openSeats.includes(seat) === true };
  }),
);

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

function stepLabel(step: DevTableShown['moves'][number]): string {
  if ('wake' in step) return `The clock: ${step.move} ${JSON.stringify(step.args)}`;
  if ('work' in step) return `The platform: ${step.work}`;
  if ('expire' in step) return `Seat ${step.expire}'s time ran out`;
  if ('presence' in step) return `Seat ${step.seat} ${step.presence === 'arrive' ? 'arrives' : step.presence === 'depart' ? 'departs' : 'leaves'}`;
  return `Seat ${step.seat}: ${step.move} ${JSON.stringify(step.picks)}`;
}

type Option = DevTableShown['options'][number];
const optionLabel = (option: Option): string => (option.type === 'select' ? (option.choices.find(({ value }) => value === option.value)?.label ?? String(option.value)) : String(option.value));

// The deal form starts from the deal the table has, as the panel opens and whenever the table is dealt again.
const dealSeed = ref('');
const dealSeats = ref(0);
const dealOptions = ref<Record<string, Json>>({});
function fillDeal(): void {
  if (props.table === null) return;
  dealSeed.value = props.table.seed;
  dealSeats.value = props.table.seats;
  dealOptions.value = Object.fromEntries(props.table.options.map(({ id, value }) => [id, value]));
}
watch(() => JSON.stringify([props.table?.seed, props.table?.seats, props.table?.options]), fillDeal);
function toggleSetup(): void {
  setupOpen.value = !setupOpen.value;
  closeMenus();
  if (setupOpen.value) fillDeal();
}
function toggleMoves(): void {
  movesOpen.value = !movesOpen.value;
  closeMenus();
}
const deal = () => emit('deal', { seed: dealSeed.value, seats: dealSeats.value, options: { ...dealOptions.value } });
</script>

<template>
  <header ref="root" class="dev-bar">
    <div class="dev-bar__row">
      <span class="dev-bar__brand">Dev</span>
      <div class="dev-bar__seat">
        <button type="button" class="dev-bar__seat-button" aria-haspopup="true" aria-controls="dev-seat-menu" :aria-expanded="seatMenuOpen" :disabled="table === null" @click="moreOpen = false; seatMenuOpen = !seatMenuOpen">
          {{ following ? `Following · Seat ${seat}` : `Seat ${seat}` }} ▾
        </button>
        <div v-if="seatMenuOpen" id="dev-seat-menu" class="dev-bar__menu dev-bar__menu--seats" role="group" aria-label="Seat">
          <template v-if="!table?.isWorld">
            <button type="button" class="dev-bar__item" :aria-pressed="following" @click="chosen(() => emit('follow'))">
              <span aria-hidden="true">{{ following ? '◉' : '○' }}</span> Follow whose turn it is
            </button>
            <div class="dev-bar__sep"></div>
          </template>
          <button
            v-for="each in seats"
            :key="each.seat"
            type="button"
            class="dev-bar__item"
            :title="each.open ? 'A tab plays this seat' : 'No tab plays this seat'"
            :aria-pressed="!following && each.seat === seat"
            @click="chosen(() => emit('seat', each.seat))"
          >
            <span class="dev-bar__dot" :class="each.open ? 'is-open' : 'is-closed'" aria-hidden="true"></span>
            {{ each.name }}
            <span v-if="each.seat === seat" class="dev-bar__you">(you)</span>
          </button>
          <template v-if="table?.isWorld">
            <div class="dev-bar__sep"></div>
            <button type="button" class="dev-bar__item" @click="chosen(() => emit('leave'))">Leave seat {{ seat }}</button>
          </template>
        </div>
      </div>
      <button type="button" class="dev-bar__more" aria-label="More dev controls" aria-haspopup="true" aria-controls="dev-actions" :aria-expanded="moreOpen" @click="seatMenuOpen = false; moreOpen = !moreOpen">…</button>
      <div id="dev-actions" class="dev-bar__actions" :class="{ 'is-open': moreOpen }">
        <button type="button" class="dev-bar__button" :class="{ 'is-confirming': confirming }" @click="newGame">{{ confirming ? 'Confirm new game?' : 'New game' }}</button>
        <button
          v-if="table?.timer"
          type="button"
          class="dev-bar__button"
          :title="`The time limit is ${table.timer.seconds} seconds; when it runs out the platform makes ${table.timer.idle} for each seat it is offered and available to.`"
          @click="chosen(() => emit('expire'))"
        >Run out the timer</button>
        <button type="button" class="dev-bar__button" :class="{ 'is-on': movesOpen }" :aria-expanded="movesOpen" aria-controls="dev-moves" @click="toggleMoves">Moves ({{ table?.moves.length ?? 0 }})</button>
        <button type="button" class="dev-bar__button" :class="{ 'is-on': setupOpen }" :aria-expanded="setupOpen" aria-controls="dev-setup" @click="toggleSetup">Table setup</button>
        <button type="button" class="dev-bar__button" @click="chosen(() => emit('save'))">Save as test</button>
      </div>
    </div>
    <p class="dev-bar__notice" role="status">{{ notice }}</p>
    <ol v-if="movesOpen && table" id="dev-moves" class="dev-bar__panel dev-bar__moves" aria-label="Moves">
      <li><button type="button" class="dev-bar__button" :aria-current="table.at === 0 ? 'step' : undefined" @click="emit('travel', 0)">Before the first move</button></li>
      <li v-for="(step, i) in table.moves" :key="i">
        <button type="button" class="dev-bar__button" :aria-current="table.at === i + 1 ? 'step' : undefined" @click="emit('travel', i + 1)">{{ i + 1 }}. {{ stepLabel(step) }}</button>
      </li>
    </ol>
    <section v-if="setupOpen && table" id="dev-setup" class="dev-bar__panel dev-bar__setup" aria-label="Table setup">
      <dl class="dev-bar__facts">
        <div><dt>Players</dt><dd>{{ table.seats }}</dd></div>
        <div><dt>Bot seats</dt><dd>{{ table.bots.length === 0 ? 'none' : `${table.bots.join(', ')} (${table.botLevel})` }}</dd></div>
        <div><dt>Seed</dt><dd data-testid="game-seed">{{ table.seed }}</dd></div>
        <div v-for="option in table.options" :key="option.id"><dt>{{ option.label }}</dt><dd>{{ optionLabel(option) }}</dd></div>
      </dl>
      <form class="dev-bar__deal" @submit.prevent="deal">
        <label>Seed <input v-model="dealSeed" type="text" required /></label>
        <label v-if="table.playerRange.min < table.playerRange.max">Players <input v-model.number="dealSeats" type="number" :min="table.playerRange.min" :max="table.playerRange.max" step="1" required /></label>
        <label v-for="option in table.options" :key="option.id">
          {{ option.label }}
          <select v-if="option.type === 'select'" v-model="dealOptions[option.id]">
            <option v-for="choice in option.choices" :key="choice.value" :value="choice.value">{{ choice.label }}</option>
          </select>
          <input v-else-if="option.type === 'boolean'" v-model="dealOptions[option.id]" type="checkbox" />
          <input v-else v-model.number="dealOptions[option.id]" type="number" :min="option.min" :max="option.max" :step="option.step ?? 'any'" required />
        </label>
        <button type="submit" class="dev-bar__button dev-bar__button--primary">Deal</button>
      </form>
    </section>
  </header>
</template>

<style scoped>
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

.dev-bar__notice:empty {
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

.dev-bar__deal input[type='number'] {
  width: 5em;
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
