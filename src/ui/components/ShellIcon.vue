<script setup lang="ts">
import type { BarItem } from './shellBar.js';

defineProps<{ name: BarItem | 'menu' | 'tip' }>();

// Every shape as a path, so one loop draws any icon; a round-capped zero-length line draws a dot.
const PATHS: Readonly<Record<Exclude<BarItem, 'home'> | 'menu' | 'tip', readonly string[]>> = {
  actions: ['M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', 'M7 9h10M7 13h6M7 17h4'],
  controls: [
    'M15 12a3 3 0 1 1-6 0a3 3 0 1 1 6 0z',
    'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
  ],
  help: ['M21 12a9 9 0 1 1-18 0a9 9 0 1 1 18 0z', 'M9.5 9.5a2.6 2.6 0 0 1 5 .8c0 1.7-2.5 2.1-2.5 3.5', 'M12 17.2h.01'],
  chat: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'],
  messages: ['M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z', 'M3 7l9 6 9-6'],
  report_bug: [
    'M8 2l1.88 1.88M14.12 3.88L16 2', 'M9 7.13v-1a3 3 0 1 1 6 0v1',
    'M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6', 'M12 20v-9',
    'M6.53 9C4.6 8.8 3 7.1 3 5M6 13H2M3 21c0-2.1 1.7-3.9 3.8-4', 'M20.97 5c0 2.1-1.6 3.8-3.5 4M22 13h-4M17.2 17c2.1.1 3.8 1.9 3.8 4',
  ],
  leave: ['M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4', 'M16 17l5-5-5-5M21 12H9'],
  copy_lesson_link: ['M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71', 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71'],
  menu: ['M4 7h16M4 12h16M4 17h16'],
  tip: ['M9 17.5c0-2-3-3.6-3-7.5a6 6 0 0 1 12 0c0 3.9-3 5.5-3 7.5z', 'M10 21.5h4'],
};
</script>

<template>
  <svg v-if="name === 'home'" class="shell-icon shell-icon--hearth" viewBox="0 0 28 28" aria-hidden="true">
    <path d="M5 24V13a9 9 0 0 1 18 0v11" stroke-width="2.6"/>
    <path class="shell-icon__flame" d="M14 11c2.4 2.4 3.5 4.6 3.5 6.8a3.5 3.5 0 1 1-7 0c0-1.3.5-2.5 1.4-3.7.2 1.2.9 1.9 1.6 1.9.4-1.5.5-3.2.5-5z"/>
    <path d="M9.5 23.5l9-2M9.5 21.5l9 2"/>
  </svg>
  <svg v-else class="shell-icon" viewBox="0 0 24 24" aria-hidden="true">
    <path v-for="d in PATHS[name]" :key="d" :d="d"/>
  </svg>
</template>

<style scoped>
.shell-icon {
  width: 19px;
  height: 19px;
  flex: none;
  stroke: currentColor;
  fill: none;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.shell-icon--hearth {
  width: 24px;
  height: 24px;
}
.shell-icon__flame {
  fill: var(--bsg-accent);
  stroke: none;
}
</style>
