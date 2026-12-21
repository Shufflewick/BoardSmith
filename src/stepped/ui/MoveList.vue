<script setup lang="ts">
import { computed } from 'vue';
import type { Offer } from '../moves.js';
import { useSeat } from './seat.js';

const seat = useSeat();

// The moves with no group come first; each group sits where its first move sorts.
const groups = computed(() => {
  const byName = new Map<string, Offer[]>();
  for (const offer of seat.moves) byName.set(offer.group ?? '', [...(byName.get(offer.group ?? '') ?? []), offer]);
  return [...byName].map(([name, moves]) => ({ name, moves })).sort((a, b) => Number(a.name !== '') - Number(b.name !== ''));
});
</script>

<template>
  <div class="bs-stepped-panel__moves">
    <section v-for="group in groups" :key="group.name" class="bs-stepped-panel__group">
      <h3 v-if="group.name">{{ group.name }}</h3>
      <ul>
        <li v-for="offer in group.moves" :key="offer.move">
          <button type="button" :aria-disabled="!offer.available" @click="seat.start(offer.move)">{{ offer.label }}</button>
          <span v-if="offer.prompt" class="bs-stepped-panel__hint">{{ offer.prompt }}</span>
          <span v-if="!offer.available" class="bs-stepped-panel__reason">{{ offer.reason }}</span>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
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
