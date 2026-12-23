<script setup lang="ts">
// The Debug panel's Views, Log and Moves: the chosen seats side by side, each one's view, log or moves with the reason each greyed one is refused.
import { computed, ref, watch } from 'vue';
import type { DevTableShown } from './stepped-dev-table.js';

const props = defineProps<{ table: DevTableShown; tab: 'Views' | 'Log' | 'Moves' }>();

// A world may have dozens of seats, so the first two show until others are chosen.
const chosen = ref<number[]>([]);
watch(
  () => props.table.seats,
  (seats) => {
    const kept = chosen.value.filter((seat) => seat <= seats);
    chosen.value = kept.length > 0 ? kept : Array.from({ length: Math.min(2, seats) }, (_, i) => i + 1);
  },
  { immediate: true },
);
const allSeats = computed(() => Array.from({ length: props.table.seats }, (_, i) => i + 1));

// Each column the tab shows: a seat's view as JSON, or lines of its log or its moves; the log also has what everyone sees.
interface Column {
  readonly label: string;
  readonly json?: string;
  readonly lines: readonly string[];
  readonly empty: string;
}
const columns = computed((): Column[] => {
  const seats = [...chosen.value].sort((a, b) => a - b).map((seat) => ({ label: `Seat ${seat}`, frame: props.table.frames[seat]! }));
  if (props.tab === 'Views') return seats.map(({ label, frame }) => ({ label, json: JSON.stringify({ data: frame.view.data, derived: frame.view.derived }, null, 2), lines: [], empty: '' }));
  if (props.tab === 'Log') return [{ label: 'Everyone', frame: props.table.watcher }, ...seats].map(({ label, frame }) => ({ label, lines: frame.log, empty: 'No lines yet.' }));
  return seats.map(({ label, frame }) => ({ label, lines: (frame.view.offers?.moves ?? []).map((offer) => `${offer.label} (${offer.move}): ${offer.available ? 'open' : offer.reason}`), empty: 'No moves offered.' }));
});
</script>

<template>
  <fieldset class="dev-bar__deal dev-bar__audiences">
    <legend>Seats side by side</legend>
    <label v-for="seat in allSeats" :key="seat"><input v-model="chosen" type="checkbox" :value="seat" /> Seat {{ seat }}</label>
  </fieldset>
  <div role="tabpanel" :aria-label="tab" class="dev-bar__columns">
    <section v-for="column in columns" :key="column.label" class="dev-bar__column" :aria-label="column.label">
      <h3>{{ column.label }}</h3>
      <pre v-if="column.json !== undefined">{{ column.json }}</pre>
      <ol v-else>
        <li v-for="(line, index) in column.lines" :key="index">{{ line }}</li>
        <li v-if="column.lines.length === 0">{{ column.empty }}</li>
      </ol>
    </section>
  </div>
</template>
