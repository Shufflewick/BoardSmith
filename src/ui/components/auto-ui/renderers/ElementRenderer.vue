<script setup lang="ts">

import { computed, provide } from 'vue';
import { resolveRenderer } from '../renderer-registry.js';
import { STANDS_ON_KEY, type GameElement } from '../auto-ui-helpers.js';
import type { ElementRef } from '../../../composables/useBoardInteraction.js';
import PieceRenderer from './PieceRenderer.vue';
import PieceDetails from './PieceDetails.vue';

const props = defineProps<{
  element: GameElement;
  standsOn?: ElementRef;
  details?: boolean;
}>();

// Provided even when absent, so an element never inherits a cell from further up.
provide(STANDS_ON_KEY, () => props.standsOn);

const rendererComponent = computed(() => resolveRenderer(props.element));

const showsDetails = computed(() => props.details && rendererComponent.value === PieceRenderer);
</script>

<template>
  <div v-if="showsDetails" class="piece-with-details">
    <PieceRenderer :element="element" details-beside />
    <PieceDetails :element="element" />
  </div>
  <component
    v-else-if="rendererComponent"
    :is="rendererComponent"
    :element="element"
  />
</template>

<style scoped>
.piece-with-details {
  display: flex;
  align-items: center;
  gap: 8px;
}
</style>
