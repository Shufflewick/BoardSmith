<script lang="ts">
import { shallowRef } from 'vue';

// One for the page, so two tips are never open at once.
const open = shallowRef<{ tip: symbol; by: 'hover' | 'press' } | null>(null);
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId, type CSSProperties } from 'vue';
import { handleEscape } from '../../ui/utils/escape.js';

defineProps<{
  /** The move's name, which the "?" is named for. */
  of: string;
  reason?: string;
  help?: string;
}>();

const MARGIN = 8;
// The tip laps the "?" button's empty edge, so the mouse crosses no gap to reach it.
const LAP = 4;

const me = Symbol();
const id = useId();
const button = ref<HTMLButtonElement | null>(null);
const tip = ref<HTMLElement | null>(null);
const place = ref<CSSProperties>({});
let frame = 0;
const isOpen = computed(() => open.value?.tip === me);

const spot = (): string => JSON.stringify(button.value?.getBoundingClientRect());

function show(by: 'hover' | 'press'): void {
  const { left, right, top, bottom } = button.value!.getBoundingClientRect();
  const { clientWidth, clientHeight } = document.documentElement;
  const above = top > clientHeight - bottom;
  const toLeft = left + right > clientWidth;
  // Anchored to its "?" on the side with more room and capped to that room, so it neither covers the "?" nor leaves the window.
  place.value = {
    ...(above ? { bottom: `${clientHeight - top - LAP}px` } : { top: `${bottom - LAP}px` }),
    ...(toLeft ? { right: `${clientWidth - right}px` } : { left: `${left}px` }),
    maxHeight: `${(above ? top : clientHeight - bottom) + LAP - MARGIN}px`,
    maxWidth: `min(240px, ${(toLeft ? right : clientWidth - left) - MARGIN}px)`,
  };
  open.value = { tip: me, by };
  // A scroll, a resize, a changed list and a hidden panel all move the "?" from where the tip points, and no one event tells of them all.
  const from = spot();
  const follow = () => {
    if (!isOpen.value) return;
    if (spot() === from) frame = requestAnimationFrame(follow);
    else hide();
  };
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(follow);
}

function hide(): void {
  if (isOpen.value) open.value = null;
}

function press(event: MouseEvent): void {
  if (!isOpen.value) show('press');
  // The mouse's click on a tip its hover just opened keeps it; a key's click has detail 0.
  else if (open.value!.by === 'hover' && event.detail > 0) open.value = { tip: me, by: 'press' };
  else hide();
}

const within = (target: EventTarget | null): boolean => [button.value, tip.value].some((el) => el?.contains(target as Node | null));

// Mouse only: a tap also sends enter and leave, which would race its click.
function enter(event: PointerEvent): void {
  if (event.pointerType === 'mouse' && !isOpen.value) show('hover');
}

function leave(event: PointerEvent): void {
  if (event.pointerType === 'mouse' && !within(event.relatedTarget)) hide();
}

const SCROLL_KEYS: Record<string, (page: number) => number> = {
  ArrowDown: () => 40,
  ArrowUp: () => -40,
  PageDown: (page) => page,
  PageUp: (page) => -page,
};

// Focus stays on the "?", so its keys scroll a tip taller than its room.
function scroll(event: KeyboardEvent): void {
  const el = tip.value;
  const step = SCROLL_KEYS[event.key];
  if (!el || !step || el.scrollHeight <= el.clientHeight) return;
  event.preventDefault();
  el.scrollBy({ top: step(el.clientHeight) });
}

const pointed = (event: PointerEvent) => {
  if (!within(event.target)) hide();
};
const typed = (event: KeyboardEvent) => {
  if (isOpen.value) handleEscape(event, hide);
};
onMounted(() => {
  document.addEventListener('pointerdown', pointed);
  document.addEventListener('keydown', typed);
});
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', pointed);
  document.removeEventListener('keydown', typed);
  cancelAnimationFrame(frame);
  hide();
});
</script>

<template>
  <button
    ref="button"
    type="button"
    class="bs-stepped-help"
    :aria-label="`Help for ${of}`"
    :aria-expanded="isOpen"
    :aria-describedby="id"
    @click="press"
    @blur="hide"
    @pointerenter="enter"
    @pointerleave="leave"
    @keydown="scroll"
  >
    <svg width="18" height="18" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <circle cx="7" cy="7" r="6" />
      <path d="M5 5.5a2 2 0 1 1 2.7 1.9c-.4.2-.7.5-.7 1M7 10.4v.1" />
    </svg>
  </button>
  <!-- In body, since the panel's bar clips what overflows it. There while closed, so a screen reader reads it when the "?" takes focus. -->
  <Teleport to="body">
    <!-- A press on the tip, as to scroll it, leaves focus on its "?". -->
    <div v-show="isOpen" :id="id" ref="tip" class="bs-stepped-help-tip" role="tooltip" :style="place" @pointerleave="leave" @mousedown.prevent>
      <p v-if="reason"><strong>{{ reason }}</strong></p>
      <p v-if="help">{{ help }}</p>
    </div>
  </Teleport>
</template>

<style scoped>
.bs-stepped-help {
  display: inline-grid;
  place-items: center;
  padding: 0;
  color: var(--bsg-ink-2);
  background: none;
  border-color: transparent;
  cursor: pointer;
}

.bs-stepped-help[aria-expanded='true'] {
  color: var(--bsg-accent);
}

.bs-stepped-help-tip {
  position: fixed;
  z-index: 60;
  box-sizing: border-box;
  width: max-content;
  overflow-y: auto;
  padding: var(--bsg-s2) var(--bsg-s3);
  font-family: var(--bsg-font);
  font-size: var(--bsg-text-sm);
  line-height: var(--bsg-line-normal);
  color: var(--bsg-ink);
  background: var(--bsg-surface-3);
  border: 1px solid var(--bsg-line-2);
  border-radius: var(--bsg-r-md);
  box-shadow: var(--bsg-shadow-sm);
}

.bs-stepped-help-tip p {
  margin: 0;
  overflow-wrap: anywhere;
}

.bs-stepped-help-tip p + p {
  margin-block-start: var(--bsg-s2);
}
</style>
