<script setup lang="ts">
import { computed } from 'vue';
import type { Offer } from '../moves.js';
import type { Json } from '../state.js';
import PickControls from './PickControls.vue';
import { useSeat } from './seat.js';

const props = defineProps<{
  /** How an option of a pick reads to a player, when its value alone does not say: a piece's id, say. */
  describe?: (pick: string, value: Json) => string;
}>();

const seat = useSeat();

const plainly = (value: Json): string =>
  Array.isArray(value) ? value.map(plainly).join(' → ') : typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value);

const described = (pick: string, value: Json): string => (props.describe ? props.describe(pick, value) : plainly(value));

// The moves with no group (or an empty one) come first; each group sits where its first move sorts.
const groups = computed(() => {
  const byName = new Map<string | undefined, Offer[]>();
  for (const offer of seat.moves) {
    const group = offer.group || undefined;
    byName.set(group, [...(byName.get(group) ?? []), offer]);
  }
  const ungrouped = byName.get(undefined);
  byName.delete(undefined);
  return [...(ungrouped ? [{ name: undefined, moves: ungrouped }] : []), ...[...byName].map(([name, moves]) => ({ name, moves }))];
});
</script>

<template>
  <section class="bs-stepped-panel" aria-label="Actions">
    <p v-if="seat.error" class="bs-stepped-panel__error" role="alert">{{ seat.error }}</p>
    <template v-if="seat.making">
      <p class="bs-stepped-panel__prompt">
        <strong>{{ seat.making.label }}</strong>: {{ seat.making.next.prompt ?? seat.making.next.name }}
      </p>
      <p v-if="seat.making.path.length > 0" class="bs-stepped-panel__path">
        So far: {{ described(seat.making.next.name, seat.making.path) }}
      </p>
      <PickControls :next="seat.making.next" :described="(value: Json) => described(seat.making!.next.name, value)" />
      <div class="bs-stepped-panel__steps">
        <button type="button" @click="seat.back()">Back</button>
        <button type="button" @click="seat.cancel()">Cancel</button>
      </div>
    </template>
    <div v-else class="bs-stepped-panel__moves">
      <section v-for="group in groups" :key="group.name ?? ''" class="bs-stepped-panel__group">
        <h3 v-if="group.name !== undefined">{{ group.name }}</h3>
        <ul>
          <li v-for="offer in group.moves" :key="offer.move">
            <button type="button" :aria-disabled="!offer.available" @click="seat.start(offer.move)">{{ offer.label }}</button>
            <span v-if="offer.prompt" class="bs-stepped-panel__hint">{{ offer.prompt }}</span>
            <span v-if="!offer.available" class="bs-stepped-panel__reason">{{ offer.reason }}</span>
          </li>
        </ul>
      </section>
    </div>
    <div v-if="seat.canUndo" class="bs-stepped-panel__steps">
      <button type="button" @click="seat.undo()">Undo</button>
    </div>
  </section>
</template>

<style scoped>
.bs-stepped-panel {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.bs-stepped-panel__moves,
.bs-stepped-panel__group ul {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.bs-stepped-panel__group h3 {
  margin: 0.25rem 0;
  font-size: 1rem;
}

.bs-stepped-panel__steps {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem;
}

.bs-stepped-panel__error {
  color: var(--bsg-danger);
}

.bs-stepped-panel__hint,
.bs-stepped-panel__reason {
  margin-left: 0.5rem;
}

button {
  min-width: var(--bsg-tap-min);
  min-height: var(--bsg-tap-min);
}

button[aria-disabled='true'] {
  color: var(--bsg-disabled-ink);
  background: var(--bsg-disabled-surface);
}
</style>
