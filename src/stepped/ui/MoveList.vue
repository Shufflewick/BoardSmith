<script setup lang="ts">
import { computed, useId } from 'vue';
import type { Offer } from '../moves.js';
import HelpTip from './HelpTip.vue';
import { useSeat } from './seat.js';

defineProps<{
  named: (move: string, label: string) => string;
}>();

const seat = useSeat();
const idPrefix = useId();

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
          <button type="button" :aria-disabled="!offer.available" :aria-describedby="offer.available ? undefined : `${idPrefix}-${offer.move}`" @click="seat.start(offer.move)">{{ named(offer.move, offer.label) }}</button>
          <!-- Hidden, yet read out with the greyed button it describes. -->
          <span v-if="!offer.available" :id="`${idPrefix}-${offer.move}`" class="bs-stepped-panel__reason" hidden>{{ offer.reason }}</span>
          <HelpTip v-if="offer.prompt || !offer.available" :of="named(offer.move, offer.label)" :reason="offer.available ? undefined : offer.reason" :help="offer.prompt" />
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
/* Each group, and each move with its "?", wraps along the panel's line as one piece, so nothing is torn from what it belongs to. */
.bs-stepped-panel__moves,
.bs-stepped-panel__group ul {
  display: contents;
}

.bs-stepped-panel__group,
.bs-stepped-panel__group li {
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bsg-s2);
}

.bs-stepped-panel__group li {
  flex-wrap: nowrap;
  gap: 0;
}

.bs-stepped-panel__group + .bs-stepped-panel__group {
  padding-inline-start: var(--bsg-s3);
  border-inline-start: 1px solid var(--bsg-line);
}

.bs-stepped-panel__group h3 {
  margin: 0;
  font-size: 1rem;
  color: var(--bsg-ink-2);
}
</style>
