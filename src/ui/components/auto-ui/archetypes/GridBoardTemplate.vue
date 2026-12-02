<script setup lang="ts">

import { computed } from 'vue';
import ElementRenderer from '../renderers/ElementRenderer.vue';
import type { GameElement } from '../auto-ui-helpers.js';

const props = defineProps<{
  topLevelChildren: GameElement[];
}>();

const boardElements = computed(() =>
  props.topLevelChildren.filter(el =>
    el.attributes?.$layout === 'grid' || el.attributes?.$layout === 'hex-grid'
  )
);

const handElements = computed(() =>
  props.topLevelChildren.filter(el => el.attributes?.$type === 'hand')
);

const chromeElements = computed(() =>
  props.topLevelChildren.filter(el =>
    el.attributes?.$layout !== 'grid' &&
    el.attributes?.$layout !== 'hex-grid' &&
    el.attributes?.$type !== 'hand'
  )
);
</script>

<template>
  <div class="grid-board-template">
    <div v-if="chromeElements.length > 0" class="grid-board-template__chrome">
      <ElementRenderer
        v-for="el in chromeElements"
        :key="el.id"
        :element="el"
        details
      />
    </div>

    <div class="grid-board-template__board">
      <ElementRenderer
        v-for="el in boardElements"
        :key="el.id"
        :element="el"
      />
    </div>

    <div v-if="handElements.length > 0" class="grid-board-template__hand">
      <ElementRenderer
        v-for="el in handElements"
        :key="el.id"
        :element="el"
      />
    </div>
  </div>
</template>

<style scoped>
.grid-board-template {
  display: grid;
  grid-template-rows: auto 1fr auto;
  grid-template-areas:
    "chrome"
    "board"
    "hand";
  height: 100%;
}

.grid-board-template__chrome,
.grid-board-template__hand {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px;
  max-width: 100cqw;
  box-sizing: border-box;
}

.grid-board-template__chrome {
  grid-area: chrome;
}

.grid-board-template__board {
  grid-area: board;
  min-height: 0;
  max-width: 100cqw;
  min-width: min-content;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: flex-start;
  justify-content: safe center;
}

.grid-board-template__hand {
  grid-area: hand;
  max-height: clamp(96px, 22vh, 180px);
  overflow-y: auto;
}
</style>
