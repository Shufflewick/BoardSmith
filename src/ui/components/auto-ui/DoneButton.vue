<script setup lang="ts">
import { vDisabledReason, type DisabledReason } from '../../directives/vDisabledReason.js';

const props = defineProps<{
  disabledReason?: DisabledReason;
}>();

const emit = defineEmits<{
  (e: 'click'): void;
}>();

</script>

<template>
  <button
    class="done-button"
    v-disabled-reason="props.disabledReason"
    @click="emit('click')"
  >
    Done
  </button>
</template>

<style scoped>
.done-button {
  padding: 8px 20px;
  background: var(--bsg-accent);
  color: var(--bsg-accent-ink);
  border: none;
  border-radius: 6px;
  font-size: 0.9rem;
  font-weight: bold;
  cursor: pointer;
  transition: all 0.2s;
}

@media (hover: hover) {
  .done-button:hover:not([aria-disabled='true']) {
    transform: translateY(-1px);
    box-shadow: var(--bsg-shadow-sm);
  }
}

.done-button[aria-disabled='true'] {
  background: var(--bsg-disabled-surface);
  color: var(--bsg-disabled-ink);
  cursor: not-allowed;
}
</style>
