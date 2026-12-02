<script setup lang="ts">
import { syncReducedMotionClass } from '../../composables/reducedMotion.js';

syncReducedMotionClass();

withDefaults(
  defineProps<{
    /**
     * Whether the message is shown. Toggling this fades the message in/out
     * without ever reflowing the board.
     */
    visible?: boolean;
    /**
     * Rendering variant.
     *
     * - `'default'` (default): pill chip centered in the board — the turn-prompt form.
     * - `'annotation'`: left-aligned prose card (--bsg-r-md, --bsg-shadow, caret)
     *   for tutorial annotation bubbles. Requires `anchorStyle` to position the card.
     * - `'narration'`: centered card anchored top of the board area for bot demo
     *   pre-move announcements (z-10, --bsg-surface-3, --bsg-r-md card shape).
     *   Renders text as plain interpolation only (T-107-08).
     */
    variant?: 'default' | 'annotation' | 'narration';
    /**
     * Absolute CSS position overrides for the annotation variant.
     *
     * The caller (TutorialOverlay) computes `left`/`top` after measuring target
     * rects. Pass `{ left: '…px', top: '…px', transform: '…' }`. Ignored in the
     * default variant.
     */
    anchorStyle?: Record<string, string>;
    /**
     * Which side of the bubble the connector caret appears on (annotation variant
     * only). Set by TutorialOverlay based on placement (bubble below target →
     * `'top'`; bubble above target → `'bottom'`). Omit when no target is resolved
     * so no caret is drawn.
     */
    caretSide?: 'top' | 'bottom' | 'left' | 'right';
  }>(),
  {
    visible: true,
    variant: 'default',
  },
);
</script>

<template>
  <div
    class="bsg-board-message"
    :class="
      variant === 'annotation'
        ? 'bsg-board-message--annotation'
        : variant === 'narration'
          ? 'bsg-board-message--narration'
          : 'bsg-board-message--bottom'
    "
    :style="variant === 'annotation' ? anchorStyle : undefined"
  >
    <Transition name="bsg-board-message-fade">
      <div
        v-if="visible"
        class="bsg-board-message__content"
        :class="variant === 'annotation'
          ? 'bsg-board-message__content--annotation'
          : variant === 'narration'
            ? 'bsg-board-message__content--narration'
            : undefined"
        role="status"
        aria-live="polite"
      >
        <span
          v-if="variant === 'annotation' && caretSide"
          class="bsg-board-message__caret"
          :class="`bsg-board-message__caret--${caretSide}`"
          aria-hidden="true"
        />
        <slot />
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.bsg-board-message {
  position: absolute;
  left: 0;
  right: 0;
  display: flex;
  justify-content: center;
  pointer-events: none;
  z-index: 5;
}

.bsg-board-message--bottom {
  bottom: var(--bsg-s3);
}

.bsg-board-message--annotation {
  left: auto;
  right: auto;
  width: max-content;
  justify-content: flex-start;
  /* No z-index on purpose, so it creates no stacking context of its own inside the annotation layer. */
}

.bsg-board-message__content {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: var(--bsg-s2);
  max-width: 90%;
  padding: var(--bsg-s2) var(--bsg-s4);
  background: var(--bsg-surface-2);
  border: 1px solid var(--bsg-line-2);
  border-radius: var(--bsg-r-pill);
  color: var(--bsg-ink);
  font-family: var(--bsg-font);
  font-size: var(--bsg-text-sm);
  line-height: var(--bsg-line-tight);
  text-align: center;
  box-shadow: var(--bsg-shadow-sm);
}

.bsg-board-message__content--annotation {
  display: block;
  text-align: left;
  padding: var(--bsg-s3) var(--bsg-s4);
  max-width: min(320px, 90vw);
  border-radius: var(--bsg-r-md);
  line-height: var(--bsg-line-normal);
  box-shadow: var(--bsg-shadow);
  position: relative;
}

.bsg-board-message--narration {
  position: fixed;
  top: calc(var(--bsg-host-corner-height) + var(--bsg-s2));
  left: 0;
  right: 0;
  display: flex;
  justify-content: center;
  pointer-events: none;
  z-index: 10;
}

.bsg-board-message__content--narration {
  display: block;
  text-align: left;
  padding: var(--bsg-s2) var(--bsg-s4);
  max-width: min(440px, 92vw);
  white-space: normal;
  overflow-wrap: anywhere;
  background: var(--bsg-surface-3);
  border: 1px solid var(--bsg-line-2);
  border-radius: var(--bsg-r-md);
  line-height: var(--bsg-line-normal);
  box-shadow: var(--bsg-shadow-sm);
  position: relative;
}

.bsg-board-message__caret {
  position: absolute;
  width: 0;
  height: 0;
  pointer-events: none;
}

.bsg-board-message__caret--top {
  top: -8px;
  left: var(--caret-left, 50%);
  transform: translateX(-50%);
  border-left: 8px solid transparent;
  border-right: 8px solid transparent;
  border-bottom: 8px solid var(--bsg-line-2);
}

.bsg-board-message__caret--top::after {
  content: '';
  position: absolute;
  top: 2px;
  left: -7px;
  border-left: 7px solid transparent;
  border-right: 7px solid transparent;
  border-bottom: 7px solid var(--bsg-surface-2);
}

.bsg-board-message__caret--bottom {
  bottom: -8px;
  left: var(--caret-left, 50%);
  transform: translateX(-50%);
  border-left: 8px solid transparent;
  border-right: 8px solid transparent;
  border-top: 8px solid var(--bsg-line-2);
}

.bsg-board-message__caret--bottom::after {
  content: '';
  position: absolute;
  bottom: 2px;
  left: -7px;
  border-left: 7px solid transparent;
  border-right: 7px solid transparent;
  border-top: 7px solid var(--bsg-surface-2);
}

.bsg-board-message__caret--left {
  left: -8px;
  top: 50%;
  transform: translateY(-50%);
  border-top: 8px solid transparent;
  border-bottom: 8px solid transparent;
  border-right: 8px solid var(--bsg-line-2);
}

.bsg-board-message__caret--left::after {
  content: '';
  position: absolute;
  left: 2px;
  top: -7px;
  border-top: 7px solid transparent;
  border-bottom: 7px solid transparent;
  border-right: 7px solid var(--bsg-surface-2);
}

.bsg-board-message__caret--right {
  right: -8px;
  top: 50%;
  transform: translateY(-50%);
  border-top: 8px solid transparent;
  border-bottom: 8px solid transparent;
  border-left: 8px solid var(--bsg-line-2);
}

.bsg-board-message__caret--right::after {
  content: '';
  position: absolute;
  right: 2px;
  top: -7px;
  border-top: 7px solid transparent;
  border-bottom: 7px solid transparent;
  border-left: 7px solid var(--bsg-surface-2);
}

.bsg-board-message-fade-enter-active,
.bsg-board-message-fade-leave-active {
  transition: opacity var(--bsg-dur-base) var(--bsg-ease);
}

.bsg-board-message-fade-enter-from,
.bsg-board-message-fade-leave-to {
  opacity: 0;
}

.bs-reduce-motion .bsg-board-message-fade-enter-active,
.bs-reduce-motion .bsg-board-message-fade-leave-active {
  transition: none;
}
</style>
