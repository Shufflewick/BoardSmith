<script setup lang="ts">

import { computed, inject, type Ref } from 'vue';
import AnnotationLayer from './AnnotationLayer.vue';
import type { Annotation } from '../../../engine/tutorial/types.js';
import { NOTHING_TO_SHOW } from './overlay-utils.js';
import { GAME_CONTEXT_KEYS } from '../../composables/useGameContext.js';

const gameState = inject(GAME_CONTEXT_KEYS.gameState, undefined) as
  | Ref<{ state: { hint?: { annotation: Annotation } } } | null>
  | undefined;

const annotations = computed<readonly Annotation[]>(() => {
  const annotation = gameState?.value?.state?.hint?.annotation;
  return annotation ? [annotation] : NOTHING_TO_SHOW;
});
</script>

<template>
  <AnnotationLayer :annotations="annotations" overlay-class="bsg-hint-overlay" untargeted="below-board" />
</template>
