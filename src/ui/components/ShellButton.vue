<script setup lang="ts">
import { computed } from 'vue';
import ShellIcon from './ShellIcon.vue';
import type { BarItem } from './shellBar.js';

const props = withDefaults(defineProps<{
  icon: BarItem | 'menu';
  label: string;
  /** Draw the label beside the icon, as Actions does in the bar. A row always does. */
  showLabel?: boolean;
  /** A full-width overflow or popover row: icon, label and the unread count. */
  row?: boolean;
  unread?: number;
  /** A dot that asks for the player's attention without a count, such as "your move". */
  attention?: boolean;
  /** Help opens the host's rules page in a new tab instead of asking the host. */
  href?: string;
  /** The accessible name, when it says more than the label, as "Actions, your move" does. */
  name?: string;
  /** Whether what the button opens is open; left out for a button that opens nothing. */
  expanded?: boolean;
  /** The id of the region the button opens. */
  controls?: string;
}>(), { expanded: undefined, unread: 0 });

const element = computed(() => (props.href
  ? { tag: 'a', attrs: { href: props.href, target: '_blank', rel: 'noopener noreferrer' } }
  : { tag: 'button', attrs: { type: 'button' } }));
const labelled = computed(() => props.row || props.showLabel);
const accessibleName = computed(() => props.name ?? (props.unread > 0 ? `${props.label}, ${props.unread} unread` : props.label));
// A row has room to count; a bare icon only marks that something waits.
const count = computed(() => (props.row && props.unread > 0 ? String(Math.min(props.unread, 99)) + (props.unread > 99 ? '+' : '') : null));
const dot = computed(() => count.value === null && (props.unread > 0 || props.attention));
</script>

<template>
  <component
    :is="element.tag"
    v-bind="element.attrs"
    class="shell-btn"
    :class="{ 'shell-btn--row': row, 'shell-btn--labeled': showLabel }"
    :aria-label="accessibleName"
    :aria-expanded="expanded"
    :aria-controls="controls"
    :title="labelled ? undefined : label"
  >
    <ShellIcon :name="icon" />
    <span v-if="labelled" class="shell-btn__label">{{ label }}</span>
    <span v-if="count" class="shell-btn__count" aria-hidden="true">{{ count }}</span>
    <span v-if="dot" class="shell-btn__dot" data-bs-unread aria-hidden="true"></span>
  </component>
</template>
<style scoped>
.shell-btn {
  flex: none;
  position: relative;
  box-sizing: border-box;
  min-width: 44px;
  height: 44px;
  padding: 0 8px;
  border-radius: var(--bsg-r-sm);
  border: 1px solid transparent;
  background: transparent;
  color: var(--bsg-ink);
  font-family: var(--bsg-font);
  font-size: 13px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  white-space: nowrap;
  text-decoration: none;
  cursor: pointer;
}
.shell-btn:not(.shell-btn--labeled, .shell-btn--row) {
  width: 44px;
  padding: 0;
}
@media (hover: hover) {
  .shell-btn:hover {
    background: var(--bsg-surface-2);
    border-color: var(--bsg-line);
  }
}
.shell-btn[aria-expanded='true'] {
  background: var(--bsg-surface-2);
  border-color: var(--bsg-line-2);
}
.shell-btn--row {
  width: 100%;
  justify-content: flex-start;
  gap: 10px;
  padding: 0 10px;
  font-weight: 600;
  text-align: left;
}
.shell-btn__count {
  margin-left: auto;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  box-sizing: border-box;
  border-radius: var(--bsg-r-pill);
  background: var(--bsg-accent);
  color: var(--bsg-accent-ink);
  font-size: 10.5px;
  display: grid;
  place-items: center;
}
.shell-btn__dot {
  position: absolute;
  top: 7px;
  right: 7px;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--bsg-accent);
  border: 1.5px solid var(--bsg-surface);
  pointer-events: none;
}
</style>
