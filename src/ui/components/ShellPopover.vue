<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { useFocusTrap } from '../composables/useFocusTrap.js';

const props = defineProps<{
  open: boolean;
  label: string;
  placement: 'below' | 'beside';
  // Takes focus back on close: WebKit never focuses a tapped button, so the trap may have nothing to return to.
  opener: HTMLElement | null;
}>();

const emit = defineEmits<{ close: [] }>();

const root = ref<HTMLElement | null>(null);
const { open: trap, close: release, handleKeydown } = useFocusTrap(root, { onClose: () => emit('close') });
watch(() => props.open, (open, wasOpen) => {
  if (open) {
    nextTick(trap);
    return;
  }
  if (!wasOpen) return;
  release();
  nextTick(() => props.opener?.focus());
}, { immediate: true });
</script>

<template>
  <div v-if="open" ref="root" class="shell-popover" @keydown="handleKeydown">
    <div class="shell-popover__backdrop" @click="emit('close')"></div>
    <div class="shell-popover__panel" :class="`shell-popover__panel--${placement}`" role="dialog" aria-modal="true" :aria-label="label">
      <slot></slot>
    </div>
  </div>
</template>

<style scoped>
/* No box of its own, so it takes no flex slot or gap in the bar that measures its items. */
.shell-popover {
  display: contents;
}
.shell-popover__backdrop {
  position: fixed;
  inset: 0;
  z-index: 60;
}
.shell-popover__panel {
  position: absolute;
  z-index: 61;
  width: min(240px, calc(100vw - 16px));
  box-sizing: border-box;
  max-height: 70dvh;
  overflow-y: auto;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  background: var(--bsg-surface);
  color: var(--bsg-ink);
  border: 1px solid var(--bsg-line-2);
  border-radius: var(--bsg-r-md);
  box-shadow: var(--bsg-shadow);
}
.shell-popover__panel--below {
  top: calc(100% - 2px);
  right: 6px;
}
.shell-popover__panel--beside {
  left: calc(100% + 8px);
  bottom: 0;
}
</style>
