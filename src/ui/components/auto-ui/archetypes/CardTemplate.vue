<script setup lang="ts">

import { computed } from 'vue';
import ElementRenderer from '../renderers/ElementRenderer.vue';
import { isHand } from '../archetype-selector.js';
import type { GameElement } from '../auto-ui-helpers.js';

const props = defineProps<{
  topLevelChildren: GameElement[];
}>();

const handElements = computed(() =>
  props.topLevelChildren.filter(isHand)
);

const peripheralElements = computed(() =>
  props.topLevelChildren.filter(el => !isHand(el))
);
</script>

<template>
  <div class="card-template">
    <div v-if="peripheralElements.length > 0" class="card-template__peripheral">
      <ElementRenderer
        v-for="el in peripheralElements"
        :key="el.id"
        :element="el"
        details
      />
    </div>

    <div class="card-template__hands">
      <ElementRenderer
        v-for="el in handElements"
        :key="el.id"
        :element="el"
      />
    </div>
  </div>
</template>

<style scoped>
.card-template {
  display: flex;
  flex-direction: column;
  height: 100%;
}

.card-template__peripheral {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  padding: 16px;
  max-width: 100cqw;
  box-sizing: border-box;
}

.card-template__hands {
  flex: 1;
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  padding: 16px;
  max-width: 100cqw;
  box-sizing: border-box;
  align-items: center;
  justify-content: center;
  overflow: auto;
}
</style>
