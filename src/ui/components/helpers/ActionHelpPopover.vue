<script setup lang="ts">

import { ref, computed, nextTick, onMounted, onUnmounted, useId } from 'vue';
import { computePopoverPosition, type PopoverPosition } from './popover-position.js';
import { syncReducedMotionClass } from '../../composables/reducedMotion.js';
import { handleEscape } from '../../utils/escape.js';

syncReducedMotionClass();

const props = defineProps<{
  actionName: string;
  helpText?: string;
  triggerLabel: string;
}>();

// Per instance: an action's button "?" popover can still be fading out when the open action's "?" opens its own (#1460).
const instanceId = useId();
const tipId = computed(() => `${props.actionName}-help-tip-${instanceId}`);

const isOpen = ref(false);
let openedByHover = false;
const triggerRef = ref<HTMLButtonElement | null>(null);
const popoverRef = ref<HTMLDivElement | null>(null);
const scrollRef = ref<HTMLDivElement | null>(null);

const POPOVER_FALLBACK_HEIGHT = 220;
const POPOVER_MAX_WIDTH = 240;

const position = ref<PopoverPosition>({ top: 0, left: 0, caretSide: 'top', caretLeft: POPOVER_MAX_WIDTH / 2, maxHeight: 0 });

const popoverStyle = computed(() => ({
  position: 'fixed' as const,
  top: `${position.value.top}px`,
  left: `${position.value.left}px`,
  maxHeight: `${position.value.maxHeight}px`,
  zIndex: '60',
}));

async function show() {
  const el = triggerRef.value;
  if (!el) return;
  // Capped only at the window, which is taller than the room on either side, so the measure decides the side.
  const rect = el.getBoundingClientRect();
  position.value = { top: rect.bottom + 4, left: rect.left, caretSide: 'top', caretLeft: rect.width / 2, maxHeight: window.innerHeight };
  isOpen.value = true;
  await nextTick();
  if (!isOpen.value) return; // hide() was called during the async tick
  const box = popoverRef.value;
  position.value = computePopoverPosition(
    el.getBoundingClientRect(),
    box?.offsetHeight ?? POPOVER_FALLBACK_HEIGHT,
    box?.offsetWidth ?? POPOVER_MAX_WIDTH,
    'scroll-beside',
  );
}

function hide() {
  isOpen.value = false;
  openedByHover = false;
}

function toggle(event: MouseEvent) {
  // detail 0 is Enter or Space: the key toggles even while the mouse rests on the trigger.
  if (openedByHover && event.detail > 0) {
    openedByHover = false;
  } else if (isOpen.value) {
    hide();
  } else {
    show();
  }
}

// Mouse only: a tap also sends enter and leave, and opening on those would race the tap's click.
function hoverOpen(event: PointerEvent) {
  if (event.pointerType !== 'mouse' || isOpen.value) return;
  openedByHover = true;
  show();
}

function hoverClose(event: PointerEvent) {
  const to = event.relatedTarget as Node | null;
  if (event.pointerType !== 'mouse' || triggerRef.value?.contains(to) || popoverRef.value?.contains(to)) return;
  hide();
}

const SCROLL_KEYS: Record<string, (page: number) => number> = {
  ArrowDown: () => 40,
  ArrowUp: () => -40,
  PageDown: (page) => page,
  PageUp: (page) => -page,
};

function scrollPopover(event: KeyboardEvent) {
  const scroller = scrollRef.value;
  const step = SCROLL_KEYS[event.key];
  if (!scroller || !step || scroller.scrollHeight <= scroller.clientHeight) return;
  event.preventDefault();
  scroller.scrollBy({ top: step(scroller.clientHeight) });
}

function handleOutsideClick(event: PointerEvent) {
  const target = event.target as Node;
  const trigger = triggerRef.value;
  if (trigger && trigger.contains(target)) return;
  // A press inside the popover is a drag on its scrollbar.
  if (popoverRef.value?.contains(target)) return;
  if (isOpen.value) {
    hide();
  }
}

function handleKeydown(event: KeyboardEvent) {
  if (isOpen.value) handleEscape(event, hide);
}

onMounted(() => {
  document.addEventListener('pointerdown', handleOutsideClick);
  document.addEventListener('keydown', handleKeydown);
});

onUnmounted(() => {
  document.removeEventListener('pointerdown', handleOutsideClick);
  document.removeEventListener('keydown', handleKeydown);
});
</script>

<template>
  <button
    ref="triggerRef"
    type="button"
    class="action-help-btn"
    :aria-label="`Help for ${triggerLabel}`"
    :aria-expanded="isOpen"
    :aria-controls="tipId"
    :aria-describedby="isOpen ? tipId : undefined"
    @click="toggle"
    @pointerenter="hoverOpen"
    @pointerleave="hoverClose"
    @keydown="scrollPopover"
  >
    <svg
      width="14"
      height="14"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      aria-hidden="true"
    >
      <circle cx="7" cy="7" r="6" />
      <path
        d="M7 9V8.5c0-.5.3-.9.7-1.1C8.3 7 9 6.3 9 5.5a2 2 0 0 0-4 0"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
      <circle cx="7" cy="11" r="0.5" fill="currentColor" stroke="none" />
    </svg>
  </button>

  <!-- Teleported to body to escape the action bar's overflow clip; z-index 60 keeps it above the bar's overlays. -->
  <Teleport to="body">
    <Transition name="action-help-popover">
      <div
        ref="popoverRef"
        v-if="isOpen"
        :id="tipId"
        role="tooltip"
        aria-live="polite"
        class="action-help-popover"
        :class="`action-help-popover--caret-${position.caretSide}`"
        :style="popoverStyle"
        @pointerleave="hoverClose"
      >
        <span
          class="ahp-caret"
          :class="`ahp-caret--${position.caretSide}`"
          :style="{ '--ahp-caret-left': `${position.caretLeft}px` }"
          aria-hidden="true"
        ></span>

        <div ref="scrollRef" class="ahp-scroll">
        <p v-if="helpText" class="ahp-help-body">{{ helpText }}</p>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.action-help-btn {
  display: inline-grid;
  place-items: center;
  min-width: 24px;
  min-height: 24px;
  padding: 4px 5px;
  background: transparent;
  border: none;
  cursor: pointer;
  color: var(--bsg-ink-3);
  font-family: inherit;
  line-height: 1;
}
@media (pointer: coarse) {
  .action-help-btn {
    min-width: 44px;
    min-height: 44px;
  }
}

@media (hover: hover) {
  .action-help-btn:hover {
    color: var(--bsg-ink-2);
  }
}

.action-help-btn[aria-expanded="true"] {
  color: var(--bsg-accent);
}

.action-help-popover {
  font-family: var(--bsg-font);
  z-index: 60;
  max-width: 240px;
  min-width: 120px;
  width: max-content;

  background: var(--bsg-surface-3);
  border: 1px solid var(--bsg-line-2);
  border-radius: var(--bsg-r-md);
  box-shadow: var(--bsg-shadow-sm);

  box-sizing: border-box;
  display: flex;
  flex-direction: column;
}

.ahp-scroll {
  min-height: 0;
  overflow-y: auto;
  padding: var(--bsg-s2) var(--bsg-s3);
}

.action-help-popover::before {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  height: 6px;
}

.action-help-popover--caret-top::before {
  top: -6px;
}

.action-help-popover--caret-bottom::before {
  bottom: -6px;
}

.ahp-caret {
  position: absolute;
  width: 0;
  height: 0;
}

.ahp-caret--top {
  top: -8px;
  left: var(--ahp-caret-left, 50%);
  transform: translateX(-50%);
  border-left: 8px solid transparent;
  border-right: 8px solid transparent;
  border-bottom: 8px solid var(--bsg-line-2);
}

.ahp-caret--top::after {
  content: '';
  position: absolute;
  top: 2px;
  left: -7px;
  border-left: 7px solid transparent;
  border-right: 7px solid transparent;
  border-bottom: 7px solid var(--bsg-surface-3);
}

.ahp-caret--bottom {
  bottom: -8px;
  left: var(--ahp-caret-left, 50%);
  transform: translateX(-50%);
  border-left: 8px solid transparent;
  border-right: 8px solid transparent;
  border-top: 8px solid var(--bsg-line-2);
}

.ahp-caret--bottom::after {
  content: '';
  position: absolute;
  bottom: 2px;
  left: -7px;
  border-left: 7px solid transparent;
  border-right: 7px solid transparent;
  border-top: 7px solid var(--bsg-surface-3);
}

.ahp-help-body {
  font-size: var(--bsg-text-sm);
  color: var(--bsg-ink-2);
  line-height: var(--bsg-line-normal);
  margin: 0;
}

.action-help-popover-enter-active,
.action-help-popover-leave-active {
  transition: opacity var(--bsg-dur-fast) var(--bsg-ease),
              transform var(--bsg-dur-fast) var(--bsg-ease);
}

.action-help-popover-enter-from,
.action-help-popover-leave-to {
  opacity: 0;
  transform: translateY(-2px);
}

.bs-reduce-motion .action-help-popover-enter-active,
.bs-reduce-motion .action-help-popover-leave-active {
  transition: none;
}
</style>
