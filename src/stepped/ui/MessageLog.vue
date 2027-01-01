<script setup lang="ts">
// The message log in the sidebar: in full where the sidebar is wide, and behind a button that opens it over the board where the sidebar is only its rail.
import { computed, nextTick, ref, watch } from 'vue';
import { handleEscape } from '../../ui/utils/escape.js';
import './controls.css';

const props = defineProps<{ lines: readonly string[]; rail: boolean; unread: number }>();
const emit = defineEmits<{ shown: [shown: boolean] }>();

// Newest first, each line keyed by its place in the log, so the lines already drawn stay as they are when one arrives.
const newestFirst = computed(() => props.lines.map((text, place) => ({ text, place })).reverse());

const open = ref(false);
const opener = ref<HTMLButtonElement | null>(null);
const closer = ref<HTMLButtonElement | null>(null);
watch(open, (isOpen) => {
  if (isOpen) void nextTick(() => closer.value?.focus());
});
watch(() => props.rail, (rail) => {
  if (!rail) open.value = false;
});
watch([() => props.rail, open], ([rail, isOpen]) => emit('shown', !rail || isOpen), { immediate: true });

// A player reading past the newest line keeps their place whatever changes above them, the players' cards included: by hand, as WebKit anchors no scroll.
const log = ref<HTMLElement | null>(null);
watch(log, (section, _previous, onCleanup) => {
  if (!section) return;
  // The sidebar scrolls the log with the players' cards; over the board, the log scrolls itself.
  const area = props.rail ? section : section.parentElement!;
  let height = area.scrollHeight;
  let fromEnd = 0;
  let reading = false;
  const hold = () => {
    // A phone menu closed and opened again starts at the newest line, where some browsers bring back the old scroll.
    if (height === 0) area.scrollTop = 0;
    else if (reading && area.scrollHeight !== height) area.scrollTop = area.scrollHeight - fromEnd;
    height = area.scrollHeight;
    fromEnd = height - area.scrollTop;
    reading = section.querySelector('ol')!.getBoundingClientRect().top < area.getBoundingClientRect().top;
  };
  const observer = new ResizeObserver(hold);
  for (const el of [area, ...area.children]) observer.observe(el);
  area.addEventListener('scroll', hold, { passive: true });
  onCleanup(() => {
    observer.disconnect();
    area.removeEventListener('scroll', hold);
  });
}, { flush: 'post' });

// A held Enter repeats a click, and each click moves focus to the other button, so the log would flick open and shut.
const once = (event: KeyboardEvent) => {
  if (event.repeat) event.preventDefault();
};

function close(): void {
  open.value = false;
  void nextTick(() => opener.value?.focus());
}
</script>

<template>
  <!-- Safari hides that a list is one once its markers are gone, so each says its role. -->
  <section v-if="!rail" ref="log" class="bs-stepped-log" aria-label="Message log">
    <ol role="list">
      <li v-for="line in newestFirst" :key="line.place">{{ line.text }}</li>
    </ol>
  </section>
  <template v-else>
    <button
      ref="opener"
      class="bs-stepped-log__opener"
      type="button"
      aria-controls="bs-stepped-log"
      :aria-expanded="open"
      :aria-label="unread > 0 ? `Message log, ${unread} new` : 'Message log'"
      @click="open = !open"
      @keydown.enter="once"
      @keydown="open && handleEscape($event, close)"
    >
      Log<span v-if="unread > 0" class="bs-stepped-log__unread" aria-hidden="true">{{ unread }}</span>
    </button>
    <Teleport v-if="open" to="#bs-game-modal">
      <section id="bs-stepped-log" ref="log" class="bs-stepped-log bs-stepped-log--over" aria-label="Message log" tabindex="-1" @keydown.enter="once" @keydown="handleEscape($event, close)">
        <button ref="closer" class="bs-stepped-log__close" type="button" aria-label="Close message log" @click="close">×</button>
        <ol role="list">
          <li v-for="line in newestFirst" :key="line.place">{{ line.text }}</li>
        </ol>
      </section>
    </Teleport>
  </template>
</template>

<style scoped>
.bs-stepped-log {
  margin-top: var(--bsg-s3);
  font-size: var(--bsg-text-sm);
  overflow-wrap: anywhere;
  /* With no card in view, some browsers would hold the line that was newest and hide the one that arrived. */
  overflow-anchor: none;
}

.bs-stepped-log ol {
  margin: 0;
  padding: 0;
  list-style: none;
}

.bs-stepped-log li + li {
  margin-top: var(--bsg-s2);
}

.bs-stepped-log--over {
  position: absolute;
  top: var(--bsg-s2);
  left: var(--bsg-s2);
  width: min(20rem, calc(100% - 2 * var(--bsg-s2)));
  max-height: calc(100% - 2 * var(--bsg-s2));
  overflow-y: auto;
  margin: 0;
  padding: var(--bsg-s3);
  box-sizing: border-box;
  color: var(--bsg-ink);
  background: var(--bsg-surface);
  box-shadow: var(--bsg-shadow);
}

.bs-stepped-log__close {
  float: right;
}

.bs-stepped-log__opener {
  position: relative;
  margin-top: var(--bsg-s3);
}

.bs-stepped-log__unread {
  position: absolute;
  top: -4px;
  right: -4px;
  min-width: 18px;
  padding: 0 4px;
  border-radius: 9px;
  font-size: 11px;
  line-height: 18px;
  color: var(--bsg-accent-ink);
  background: var(--bsg-accent);
}
</style>
