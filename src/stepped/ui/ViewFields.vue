<script setup lang="ts">
// The seat's view as its fields in words, for a game with no board whose rules give no zone a kind, so a game is playable from its rules alone.
import { computed } from 'vue';
import { labelOf } from '../words.js';
import PlainValue from './PlainValue.vue';

const props = defineProps<{ data: unknown }>();

const fields = computed(() => Object.entries((props.data ?? {}) as Record<string, unknown>));
</script>

<template>
  <dl class="bs-stepped-fields" aria-label="Game state">
    <div v-for="[name, value] in fields" :key="name" :class="{ 'bs-stepped-fields__number': typeof value === 'number' }">
      <dt>{{ labelOf(name) }}</dt>
      <dd><PlainValue :value="value" /></dd>
    </div>
  </dl>
</template>

<style scoped>
.bs-stepped-fields {
  box-sizing: border-box;
  display: flex;
  flex-wrap: wrap;
  align-items: stretch;
  justify-content: center;
  gap: var(--bsg-s2);
  /* The board area sizes to its widest content, so a long value wraps here rather than widening it. */
  width: 0;
  min-width: 100%;
  margin: 0;
  padding: var(--bsg-s3);
}

.bs-stepped-fields > div {
  box-sizing: border-box;
  min-width: 6rem;
  max-width: 100%;
  padding: var(--bsg-s3) var(--bsg-s4);
  background: var(--bsg-surface);
  border: 1px solid var(--bsg-line);
  border-radius: var(--bsg-r-md);
}

.bs-stepped-fields__number {
  text-align: center;
}

.bs-stepped-fields dt {
  font-size: var(--bsg-text-sm);
  color: var(--bsg-ink-2);
}

.bs-stepped-fields dd {
  margin: 0;
  overflow-wrap: anywhere;
}

.bs-stepped-fields__number > dd {
  font-size: var(--bsg-text-xl);
  font-weight: 600;
  line-height: var(--bsg-line-tight);
  font-variant-numeric: tabular-nums;
}
</style>
