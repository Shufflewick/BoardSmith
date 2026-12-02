<script setup lang="ts">

import { computed, inject, type Ref } from 'vue';
import AnnotationLayer from './AnnotationLayer.vue';
import type { Annotation } from '../../../engine/tutorial/types.js';
import { NOTHING_TO_SHOW } from './overlay-utils.js';
import { GAME_CONTEXT_KEYS } from '../../composables/useGameContext.js';

const gameState = inject(GAME_CONTEXT_KEYS.gameState, undefined) as
  | Ref<{ state: { tutorial?: { content?: Annotation[] } } } | null>
  | undefined;

const annotations = computed<readonly Annotation[]>(
  () => gameState?.value?.state?.tutorial?.content ?? NOTHING_TO_SHOW,
);
</script>

<template>
  <AnnotationLayer :annotations="annotations" overlay-class="bsg-tutorial-overlay" untargeted="board-top" />
</template>
