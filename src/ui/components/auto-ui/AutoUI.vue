<script setup lang="ts">
import { inject, onUnmounted } from 'vue';
import AutoRenderer from './AutoRenderer.vue';
import { AUTO_UI_ON_SCREEN } from '../../composables/actionBarStart.js';
import type { GameViewElement } from './index';
import type { PresentationOverlay } from './presentation.js';

defineProps<{
  /** The game view tree */
  gameView: GameViewElement | null | undefined;
  /** Current player's seat */
  playerSeat: number;
  /** Per-UI presentation overlay — keyed by element class/name/attribute → visuals (D-04). */
  presentation?: PresentationOverlay;
}>();

// The panel is the only way to start most actions here, so the shell keeps the bar open (#1826).
const onScreen = inject(AUTO_UI_ON_SCREEN, null);
if (onScreen) {
  onScreen.value++;
  onUnmounted(() => { onScreen.value--; });
}
</script>

<template>
  <div class="auto-ui">
    <AutoRenderer
      :game-view="gameView"
      :player-seat="playerSeat"
      :presentation="presentation"
    />
  </div>
</template>

<style scoped>
.auto-ui {
  height: 100%;
  position: relative;
}
</style>
