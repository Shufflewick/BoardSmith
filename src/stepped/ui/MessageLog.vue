<script setup lang="ts">
// The message log in the sidebar: in full where the sidebar is wide, and behind a button that opens it over the board where the sidebar is only its rail.
import { nextTick, ref, watch } from 'vue';
import { handleEscape } from '../../ui/utils/escape.js';

const props = defineProps<{ lines: readonly string[]; rail: boolean; unread: number }>();
const emit = defineEmits<{ shown: [shown: boolean] }>();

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
  <section v-if="!rail" class="bs-stepped-log" aria-label="Message log">
    <ol>
      <li v-for="(line, index) in lines" :key="index">{{ line }}</li>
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
      <section id="bs-stepped-log" class="bs-stepped-log bs-stepped-log--over" aria-label="Message log" tabindex="-1" @keydown.enter="once" @keydown="handleEscape($event, close)">
        <button ref="closer" class="bs-stepped-log__close" type="button" aria-label="Close message log" @click="close">×</button>
        <ol>
          <li v-for="(line, index) in lines" :key="index">{{ line }}</li>
        </ol>
      </section>
    </Teleport>
  </template>
</template>

<style scoped>
.bs-stepped-log {
  margin-top: var(--bsg-s3);
  font-size: var(--bsg-text-sm);
}

.bs-stepped-log ol {
  margin: 0;
  padding-left: 1.25rem;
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

<style src="./controls.css"></style>
