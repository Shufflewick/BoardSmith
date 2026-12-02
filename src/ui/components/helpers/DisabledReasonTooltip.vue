<script setup lang="ts">
// Replaces the native title, which does nothing on touch, appears late, and truncates game-authored sentences.
import { computed, ref, watch, nextTick } from 'vue';
import {
  useDisabledReasonTooltip,
  DISABLED_TOOLTIP_ID,
  DISABLED_TOOLTIP_MAX_WIDTH,
} from '../../composables/useDisabledReasonTooltip.js';
import { computePopoverPosition, type PopoverPosition } from './popover-position.js';
import { syncReducedMotionClass } from '../../composables/reducedMotion.js';

syncReducedMotionClass();

const { text, anchor, showCount } = useDisabledReasonTooltip();

const box = ref<HTMLDivElement | null>(null);
const position = ref<PopoverPosition>({
  top: 0,
  left: 0,
  caretSide: 'top',
  caretLeft: DISABLED_TOOLTIP_MAX_WIDTH / 2,
  maxHeight: 0,
});

const FALLBACK_HEIGHT = 64;

// Two passes: flip detection on a guessed height lets a tall tooltip run off the bottom of a short window.
watch([showCount, anchor], async () => {
  const el = anchor.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  position.value = { ...computePopoverPosition(rect, FALLBACK_HEIGHT, DISABLED_TOOLTIP_MAX_WIDTH, 'cover-trigger'), maxHeight: window.innerHeight };
  await nextTick();
  if (anchor.value !== el) return;
  position.value = computePopoverPosition(
    el.getBoundingClientRect(),
    box.value?.offsetHeight ?? FALLBACK_HEIGHT,
    box.value?.offsetWidth ?? DISABLED_TOOLTIP_MAX_WIDTH,
    // Pointer-transparent, so covering its control costs nothing, and nothing could scroll a cut-off reason (#1459).
    'cover-trigger',
  );
});

const style = computed(() => ({
  position: 'fixed' as const,
  top: `${position.value.top}px`,
  left: `${position.value.left}px`,
  maxWidth: `${DISABLED_TOOLTIP_MAX_WIDTH}px`,
  maxHeight: `${position.value.maxHeight}px`,
  zIndex: '70',
}));
</script>

<template>
  <!-- Teleported because the action bar clips overflow; z-index above the help popover, as a disabled reason is more urgent. -->
  <Teleport to="body">
    <Transition name="bs-disabled-tip">
      <div
        v-if="text"
        ref="box"
        :id="DISABLED_TOOLTIP_ID"
        role="tooltip"
        class="bs-disabled-tip"
        :style="style"
      >
        <span
          v-if="position.caretSide"
          class="bs-disabled-tip__caret"
          :class="`bs-disabled-tip__caret--${position.caretSide}`"
          :style="{ '--tip-caret-left': `${position.caretLeft}px` }"
          aria-hidden="true"
        ></span>
        <div class="bs-disabled-tip__text">{{ text }}</div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.bs-disabled-tip {
  font-family: var(--bsg-font);
  width: max-content;
  min-width: 80px;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  background: var(--bsg-surface-3);
  border: 1px solid var(--bsg-line-2);
  border-radius: var(--bsg-r-md);
  box-shadow: var(--bsg-shadow-sm);
  color: var(--bsg-ink-2);
  font-size: var(--bsg-text-sm);
  line-height: var(--bsg-line-normal);
  pointer-events: none;
}

.bs-disabled-tip__text {
  min-height: 0;
  overflow-y: auto;
  padding: var(--bsg-s2) var(--bsg-s3);
}

.bs-disabled-tip__caret {
  position: absolute;
  width: 0;
  height: 0;
}

.bs-disabled-tip__caret--top {
  top: -8px;
  left: var(--tip-caret-left, 50%);
  transform: translateX(-50%);
  border-left: 8px solid transparent;
  border-right: 8px solid transparent;
  border-bottom: 8px solid var(--bsg-line-2);
}

.bs-disabled-tip__caret--top::after {
  content: '';
  position: absolute;
  top: 2px;
  left: -7px;
  border-left: 7px solid transparent;
  border-right: 7px solid transparent;
  border-bottom: 7px solid var(--bsg-surface-3);
}

.bs-disabled-tip__caret--bottom {
  bottom: -8px;
  left: var(--tip-caret-left, 50%);
  transform: translateX(-50%);
  border-left: 8px solid transparent;
  border-right: 8px solid transparent;
  border-top: 8px solid var(--bsg-line-2);
}

.bs-disabled-tip__caret--bottom::after {
  content: '';
  position: absolute;
  bottom: 2px;
  left: -7px;
  border-left: 7px solid transparent;
  border-right: 7px solid transparent;
  border-top: 7px solid var(--bsg-surface-3);
}

.bs-disabled-tip-enter-active,
.bs-disabled-tip-leave-active {
  transition: opacity var(--bsg-dur-fast) var(--bsg-ease);
}

.bs-disabled-tip-enter-from,
.bs-disabled-tip-leave-to {
  opacity: 0;
}

.bs-reduce-motion .bs-disabled-tip-enter-active,
.bs-reduce-motion .bs-disabled-tip-leave-active {
  transition: none;
}
</style>
