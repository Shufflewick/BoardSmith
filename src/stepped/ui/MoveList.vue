<script setup lang="ts">
import { computed, useId } from 'vue';
import type { Offer } from '../moves.js';
import '../../ui/components/sr-only.css';
import HelpTip from './HelpTip.vue';
import { useSeat } from './seat.js';

const props = defineProps<{
  named: (move: string, label: string) => string;
  destructive: readonly string[];
}>();

const seat = useSeat();
const idPrefix = useId();

// `why` is a greyed move's reason: its button points at it, and its tip shows it.
const row = (offer: Offer) => ({
  move: offer.move,
  name: props.named(offer.move, offer.label),
  help: offer.prompt,
  why: offer.available ? undefined : { id: `${idPrefix}-${offer.move}`, reason: offer.reason },
  tipped: Boolean(offer.prompt) || !offer.available,
  destructive: props.destructive.includes(offer.move),
});

// The moves with no group come first; each group sits where its first move sorts.
const groups = computed(() => {
  const byName = new Map<string, Offer[]>();
  for (const offer of seat.moves) byName.set(offer.group ?? '', [...(byName.get(offer.group ?? '') ?? []), offer]);
  return [...byName].map(([name, moves]) => ({ name, rows: moves.map(row) })).sort((a, b) => Number(a.name !== '') - Number(b.name !== ''));
});
</script>

<template>
  <div class="bs-stepped-panel__moves">
    <section v-for="group in groups" :key="group.name" class="bs-stepped-panel__group">
      <h3 v-if="group.name">{{ group.name }}</h3>
      <ul>
        <li v-for="{ move, name, help, why, tipped, destructive } in group.rows" :key="move">
          <button
            type="button"
            :class="{ 'bs-stepped-panel__destructive': destructive }"
            :aria-disabled="why !== undefined"
            :aria-describedby="why?.id"
            @click="seat.start(move)"
          >
            <template v-if="destructive"><span class="bs-stepped-panel__mark" aria-hidden="true">&#9888;</span><span class="bs-sr-only">Destructive: </span></template>{{ name }}
          </button>
          <!-- Hidden, yet read out with the greyed button it describes. -->
          <span v-if="why" :id="why.id" class="bs-stepped-panel__reason" hidden>{{ why.reason }}</span>
          <HelpTip v-if="tipped" :move="name" :reason="why?.reason" :help="help" />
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
