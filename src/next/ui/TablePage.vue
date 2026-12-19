<script setup lang="ts">
import { computed, type Component } from 'vue';
import ActionPanel from './ActionPanel.vue';
import { provideSeat } from './seat.js';
import type { Frame } from './frame.js';

const props = defineProps<{ frame: Frame; board?: Component }>();

provideSeat(props.frame.seat);

const ending = computed(() => {
  const ended = props.frame.ending;
  if (ended === null) return null;
  if (ended.winners.length === 0) return 'The game is over.';
  return `The game is over. ${ended.winners.length === 1 ? 'Seat' : 'Seats'} ${ended.winners.join(' and ')} won.`;
});
</script>

<template>
  <main class="bs-next-table">
    <component :is="board" v-if="board" />
    <div class="bs-next-table__side">
      <p v-if="ending" class="bs-next-table__ending" role="status">{{ ending }}</p>
      <ActionPanel />
      <section v-if="frame.log.length > 0" class="bs-next-table__log" aria-label="Message log">
        <ol>
          <li v-for="(line, index) in frame.log" :key="index">{{ line }}</li>
        </ol>
      </section>
    </div>
  </main>
</template>

<style scoped>
.bs-next-table {
  display: flex;
  flex-wrap: wrap;
  gap: 1rem;
  padding: 1rem;
  color: var(--bsg-ink);
  background: var(--bsg-bg);
  min-height: 100vh;
  box-sizing: border-box;
}

.bs-next-table__side {
  display: flex;
  flex: 1 1 16rem;
  flex-direction: column;
  gap: 1rem;
}

.bs-next-table__ending {
  font-weight: 600;
}

.bs-next-table__log ol {
  margin: 0;
  padding-left: 1.25rem;
}
</style>
