<script setup lang="ts">
import { computed, type Component } from 'vue';
import ActionPanel from './ActionPanel.vue';
import HostBar from './HostBar.vue';
import { provideSeat } from './seat.js';
import type { Frame } from './frame.js';

const props = defineProps<{ frame: Frame; board?: Component; label?: (option: never) => string | undefined }>();

provideSeat(props.frame.seat);

// With no board of its own, the game's state is shown as its fields, so a game is playable from its rules alone.
const fields = computed(() => Object.entries((props.frame.seat.view?.data ?? {}) as Record<string, unknown>));

const ending = computed(() => {
  const ended = props.frame.ending;
  if (ended === null) return null;
  if (ended.winners.length === 0) return 'The game is over.';
  return `The game is over. ${ended.winners.length === 1 ? 'Seat' : 'Seats'} ${ended.winners.join(' and ')} won.`;
});
</script>

<template>
  <div class="bs-stepped-page">
    <HostBar class="bs-stepped-page__host" :chrome="frame.hostBar.chrome" @choose="frame.hostBar.choose" />
    <main class="bs-stepped-table">
      <component :is="board" v-if="board" />
      <dl v-else class="bs-stepped-table__fields" aria-label="Game state">
        <template v-for="[name, value] in fields" :key="name">
          <dt>{{ name }}</dt>
          <dd>{{ JSON.stringify(value) }}</dd>
        </template>
      </dl>
      <div class="bs-stepped-table__side">
        <p v-if="ending" class="bs-stepped-table__ending" role="status">{{ ending }}</p>
        <ActionPanel :label="label" />
        <section v-if="frame.log.length > 0" class="bs-stepped-table__log" aria-label="Message log">
          <ol>
            <li v-for="(line, index) in frame.log" :key="index">{{ line }}</li>
          </ol>
        </section>
      </div>
    </main>
  </div>
</template>

<style scoped>
/* The host's safe area is kept clear around the whole page, its bar included. */
.bs-stepped-page {
  min-height: 100vh;
  box-sizing: border-box;
  padding: var(--bsg-safe-top, 0px) var(--bsg-safe-right, 0px) var(--bsg-safe-bottom, 0px) var(--bsg-safe-left, 0px);
  font-family: var(--bsg-font);
  color: var(--bsg-ink);
  background: var(--bsg-bg);
}

/* The bar's surface runs up under the notch, as the tutorial's bar does. */
.bs-stepped-page__host {
  margin-top: calc(-1 * var(--bsg-safe-top, 0px));
  padding-top: var(--bsg-safe-top, 0px);
  background: var(--bsg-surface);
  border-bottom: 1px solid var(--bsg-line);
}

.bs-stepped-table {
  display: flex;
  flex-wrap: wrap;
  align-content: flex-start;
  align-items: flex-start;
  gap: 1rem;
  padding: 1rem;
}

.bs-stepped-table__side {
  display: flex;
  flex: 1 1 16rem;
  flex-direction: column;
  gap: 1rem;
}

.bs-stepped-table__fields {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.25rem 1rem;
  align-content: start;
  margin: 0;
}

.bs-stepped-table__fields dd {
  margin: 0;
  overflow-wrap: anywhere;
}

.bs-stepped-table__ending {
  font-weight: 600;
}

.bs-stepped-table__log ol {
  margin: 0;
  padding-left: 1.25rem;
}
</style>
