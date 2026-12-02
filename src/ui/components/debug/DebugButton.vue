<script setup lang="ts">
// Keeps the debug-btn class on purpose: panel rules (.debug-btn.live-btn, .rewind-btn) and the panel's tests target it.
withDefaults(defineProps<{
  size?: 'default' | 'small';
  tone?: 'default' | 'primary' | 'danger';
  active?: boolean;
  disabled?: boolean;
  title?: string;
  label?: string;
}>(), {
  size: 'default',
  tone: 'default',
  active: false,
  disabled: false,
});
</script>

<template>
  <button
    type="button"
    class="debug-btn"
    :class="[
      size === 'small' && 'small',
      tone !== 'default' && tone,
      active && 'active',
    ]"
    :disabled="disabled"
    :title="title"
    :aria-label="label"
  >
    <slot />
  </button>
</template>

<style scoped>
.debug-btn {
  padding: 8px 16px;
  background: var(--bsg-surface-3);
  border: 1px solid var(--bsg-line-2);
  border-radius: 6px;
  color: var(--bsg-ink);
  cursor: pointer;
  font-size: 12px;
  transition: all 0.2s;
}

@media (hover: hover) {
  .debug-btn:hover {
    background: var(--bsg-surface-3);
    border-color: var(--bsg-accent-2);
  }
}

.debug-btn.active {
  background: color-mix(in srgb, var(--bsg-accent-2) 20%, transparent);
  border-color: var(--bsg-accent-2);
  color: var(--bsg-accent-2);
}

.debug-btn.small {
  padding: 4px 10px;
  font-size: 11px;
}

.debug-btn.danger {
  border-color: var(--bsg-danger);
  color: var(--bsg-danger);
}

@media (hover: hover) {
  .debug-btn.danger:hover {
    background: color-mix(in srgb, var(--bsg-danger) 20%, transparent);
  }
}

.debug-btn.primary {
  background: color-mix(in srgb, var(--bsg-accent-2) 20%, transparent);
  border-color: color-mix(in srgb, var(--bsg-accent-2) 40%, transparent);
  color: var(--bsg-accent-2);
}

@media (hover: hover) {
  .debug-btn.primary:hover:not(:disabled) {
    background: color-mix(in srgb, var(--bsg-accent-2) 30%, transparent);
  }
}

.debug-btn.primary:disabled {
  background: var(--bsg-disabled-surface);
  border-color: var(--bsg-line);
  color: var(--bsg-disabled-ink);
  cursor: not-allowed;
}
</style>
