<script setup lang="ts">
import { computed } from 'vue';
import type { Offer } from '../moves.js';
import { useSeat } from './seat.js';

defineProps<{
  named: (move: string, label: string) => string;
}>();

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
          <button type="button" :aria-disabled="!offer.available" @click="seat.start(offer.move)">{{ named(offer.move, offer.label) }}</button>
          <span v-if="offer.prompt" class="bs-stepped-panel__hint">{{ offer.prompt }}</span>
          <span v-if="!offer.available" class="bs-stepped-panel__reason">{{ offer.reason }}</span>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
/* The moves join the panel's own line, so a short list sits on one line and wraps only as the width runs out. */
.bs-stepped-panel__moves,
.bs-stepped-panel__group,
.bs-stepped-panel__group ul,
.bs-stepped-panel__group li {
  display: contents;
}

.bs-stepped-panel__group h3 {
  margin: 0;
  font-size: 1rem;
  color: var(--bsg-ink-2);
  white-space: nowrap;
}
</style>
