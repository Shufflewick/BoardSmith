<script setup lang="ts">
// The seat's view as its fields, for a game with no board or one that failed, so a game is playable from its rules alone.
import { computed } from 'vue';

const props = defineProps<{ data: unknown; failed: string | null }>();

const fields = computed(() => Object.entries((props.data ?? {}) as Record<string, unknown>));
</script>

<template>
  <div class="bs-stepped-fields">
    <p v-if="failed !== null" role="alert">The board could not be drawn, so every move is in the Action Panel. {{ failed }}</p>
    <dl aria-label="Game state">
      <template v-for="[name, value] in fields" :key="name">
        <dt>{{ name }}</dt>
        <dd>{{ JSON.stringify(value) }}</dd>
      </template>
    </dl>
  </div>
</template>

<style scoped>
.bs-stepped-fields {
  padding: var(--bsg-s3);
}

dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.25rem 1rem;
  margin: 0;
}

dd {
  margin: 0;
  overflow-wrap: anywhere;
}
</style>
