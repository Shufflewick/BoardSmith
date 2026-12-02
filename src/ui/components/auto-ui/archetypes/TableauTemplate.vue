<script setup lang="ts">

import ElementRenderer from '../renderers/ElementRenderer.vue';
import type { GameElement } from '../auto-ui-helpers.js';

defineProps<{
  topLevelChildren: GameElement[];
}>();
</script>

<template>
  <div class="tableau-template">
    <ElementRenderer
      v-for="el in topLevelChildren"
      :key="el.id"
      :element="el"
      details
    />
  </div>
</template>

<style scoped>
.tableau-template {
  display: flex;
  flex-wrap: wrap;
  gap: var(--bsg-s4);
  height: 100%;
  overflow: auto;
  padding: var(--bsg-s4);
  max-width: 100cqw;
  box-sizing: border-box;
  align-content: flex-start;
}
</style>
