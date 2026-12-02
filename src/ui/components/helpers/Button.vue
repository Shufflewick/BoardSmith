<script setup lang="ts">
// No boolean disabled prop: the reason is the disabled state, so a player never meets a dead button without one.

import { vDisabledReason, isDisabled, type DisabledReason } from '../../directives/vDisabledReason.js';

export type ButtonVariant =
  | 'primary'
  | 'secondary'
  | 'danger'
  | 'ghost'
  | 'icon';

export type ButtonSize = 'small' | 'default' | 'large';

const props = withDefaults(
  defineProps<{
    /** Button style variant */
    variant?: ButtonVariant;
    /** Button size */
    size?: ButtonSize;
    /**
     * Why this button is disabled, or `false` when it is not.
     *
     * The reason is shown on hover/focus and announced by screen readers.
     * Supplying one is the ONLY way to disable the button — there is no
     * boolean form, on purpose.
     */
    disabledReason?: DisabledReason;
    /** HTML button type */
    type?: 'button' | 'submit' | 'reset';
  }>(),
  {
    variant: 'primary',
    size: 'default',
    disabledReason: false,
    type: 'button',
  }
);

const emit = defineEmits<{
  (e: 'click', event: MouseEvent): void;
}>();

function handleClick(event: MouseEvent) {
  if (isDisabled(props.disabledReason)) return;
  emit('click', event);
}
</script>

<template>
  <button
    :class="['btn', `btn--${variant}`, `btn--${size}`]"
    v-disabled-reason="disabledReason"
    :type="type"
    @click="handleClick"
  >
    <slot />
  </button>
</template>

<style scoped>
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border: none;
  border-radius: 6px;
  font-weight: bold;
  cursor: pointer;
  transition: all 0.2s;
  font-family: inherit;
}

/* Beats every variant on specificity, so a disabled button of any variant lands on the same measurable ground and ink. */
.btn[aria-disabled='true'] {
  background: var(--bsg-disabled-surface);
  color: var(--bsg-disabled-ink);
  border-color: var(--bsg-line);
  box-shadow: none;
  cursor: not-allowed;
}

.btn--small {
  padding: 4px 10px;
  font-size: 0.8rem;
  border-radius: 4px;
}

.btn--default {
  padding: 8px 16px;
  font-size: 0.9rem;
}

.btn--large {
  padding: 10px 20px;
  font-size: 0.95rem;
  border-radius: 8px;
}

.btn--primary {
  background: var(--bsg-accent);
  color: var(--bsg-accent-ink);
}

@media (hover: hover) {
  .btn--primary:hover:not([aria-disabled='true']) {
    transform: translateY(-2px);
    box-shadow: var(--bsg-shadow-sm);
  }
}

.btn--secondary {
  background: var(--bsg-field);
  border: 1px solid var(--bsg-line-2);
  color: var(--bsg-ink);
}

@media (hover: hover) {
  .btn--secondary:hover:not([aria-disabled='true']) {
    border-color: var(--bsg-accent);
    background: var(--bsg-selectable);
  }
}

.btn--danger {
  background: var(--bsg-danger);
  border: 1px solid color-mix(in srgb, var(--bsg-danger) 60%, black);
  color: var(--bsg-bg);
}

@media (hover: hover) {
  .btn--danger:hover:not([aria-disabled='true']) {
    background: color-mix(in srgb, var(--bsg-danger) 85%, black);
    box-shadow: var(--bsg-shadow-sm);
  }
}

.btn--ghost {
  background: transparent;
  border: none;
  color: var(--bsg-ink-3);
  padding: 4px 8px;
}

@media (hover: hover) {
  .btn--ghost:hover:not([aria-disabled='true']) {
    color: var(--bsg-ink);
  }
}

.btn--icon {
  width: 32px;
  height: 32px;
  padding: 0;
  background: var(--bsg-field);
  border: 1px solid var(--bsg-line);
  color: var(--bsg-ink-3);
}

@media (hover: hover) {
  .btn--icon:hover:not([aria-disabled='true']) {
    background: var(--bsg-selectable);
    border-color: color-mix(in srgb, var(--bsg-accent) 30%, transparent);
    color: var(--bsg-accent-2);
  }
}

.btn--icon.btn--small {
  width: 24px;
  height: 24px;
}

.btn--icon.btn--large {
  width: 40px;
  height: 40px;
}
</style>
