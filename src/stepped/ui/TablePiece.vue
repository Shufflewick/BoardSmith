<script setup lang="ts">
// One piece or cell on the table: a button while a press on it does something, and plain otherwise.
defineProps<{
  // What a screen reader reads, where the text shown is not all of it.
  label?: string;
  lit: boolean;
  picked: boolean;
}>();
defineEmits<{ press: [] }>();
</script>

<template>
  <button v-if="lit" type="button" class="bs-table__piece" data-lit :aria-label="label" :aria-pressed="picked" @click="$emit('press')"><slot /></button>
  <span v-else class="bs-table__piece" :data-picked="picked || undefined" :role="label === undefined ? undefined : 'img'" :aria-label="label"><slot /><span v-if="picked" class="bs-sr-only">, chosen</span></span>
</template>

<style scoped>
.bs-table__piece {
  position: relative;
  box-sizing: border-box;
  margin: 0;
  font: inherit;
  color: inherit;
  text-align: center;
}

.bs-table__piece[data-lit] {
  cursor: pointer;
  z-index: 1;
}

/* A lit piece stands off the table and is ringed, so it is told apart by more than colour. */
.bs-table__piece[data-lit] {
  outline: 3px solid var(--bsg-accent);
  outline-offset: -1px;
}

.bs-table__piece[data-picked],
.bs-table__piece[aria-pressed='true'] {
  outline: 3px solid var(--bsg-ink);
  outline-offset: -1px;
}

.bs-table__piece[data-lit]:focus-visible {
  box-shadow: 0 0 0 3px var(--bsg-bg), 0 0 0 6px var(--bsg-ink);
}
</style>
