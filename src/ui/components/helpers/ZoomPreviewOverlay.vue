<script lang="ts">
// Module scope, not setup, so the missing-dice warning fires once per page load, not per preview or remount.
let warnedNoDiceSupport = false;
</script>

<script setup lang="ts">
import { computed, ref, watchEffect } from 'vue';
import type { PreviewState } from '../../composables/useZoomPreview.js';
// Looked up, not imported: importing Die3D put the three.js chunk into every game; it now ships only with boardsmith/ui/dice.
import { ADD_DICE_SUPPORT_ADVICE, getDiePreviewComponent } from '../dice/die-preview-registry.js';
import { parseImageInfo, getSpriteStyle } from '../../utils/image.js';
import { getSuitSymbol, getSuitColor } from '../../composables/useCardDisplay.js';
import { syncReducedMotionClass } from '../../composables/reducedMotion.js';

syncReducedMotionClass();

const props = defineProps<{
  /** Preview state from useZoomPreview */
  previewState: PreviewState;
}>();

const DEFAULT_CARD_WIDTH = 60;
const DEFAULT_CARD_HEIGHT = 84;

const PREVIEW_SCALE = 3;

const previewDimensions = computed(() => {
  const cardData = props.previewState.cardData;
  const cardWidth = cardData?.width ?? DEFAULT_CARD_WIDTH;
  const cardHeight = cardData?.height ?? DEFAULT_CARD_HEIGHT;

  return {
    width: cardWidth * PREVIEW_SCALE,
    height: cardHeight * PREVIEW_SCALE,
  };
});

const imageInfo = computed(() => {
  const cardData = props.previewState.cardData;
  if (!cardData) return null;

  const image = cardData.showBack ? cardData.backImage : cardData.faceImage;
  return parseImageInfo(image);
});

const positionStyle = computed(() => ({
  left: `${props.previewState.x}px`,
  top: `${props.previewState.y}px`,
}));

const isCloneMode = computed(() => props.previewState.clonedElement !== null);
const isCardDataMode = computed(() => props.previewState.cardData !== null);
const isDieDataMode = computed(() => props.previewState.dieData !== null);

// Read on request, not at setup: the registry is not reactive, and a dev UI may import boardsmith/ui/dice after mount (#599).
const diePreview = computed(() => (props.previewState.dieData ? getDiePreviewComponent() : null));

if (import.meta.env.DEV) {
  watchEffect(() => {
    if (props.previewState.dieData && !diePreview.value && !warnedNoDiceSupport) {
      warnedNoDiceSupport = true;
      console.warn(
        'A die zoom-preview was requested but this bundle has no dice support, so nothing will render. '
        + `To fix it, ${ADD_DICE_SUPPORT_ADVICE}`,
      );
    }
  });
}

const DIE_PREVIEW_SIZE = 150;

const cloneContainer = ref<HTMLElement | null>(null);

watchEffect(() => {
  if (cloneContainer.value) {
    cloneContainer.value.innerHTML = '';

    if (props.previewState.clonedElement) {
      cloneContainer.value.appendChild(props.previewState.clonedElement);
    }
  }
});

const cloneScaleStyle = computed(() => ({
  transform: `scale(${props.previewState.scale})`,
  transformOrigin: 'top left',
}));

const cloneWrapperStyle = computed(() => ({
  width: `${props.previewState.originalWidth * props.previewState.scale}px`,
  height: `${props.previewState.originalHeight * props.previewState.scale}px`,
}));

const previewCardStyle = computed(() => ({
  width: `${previewDimensions.value.width}px`,
  height: `${previewDimensions.value.height}px`,
}));
</script>

<template>
  <Teleport to="body">
    <Transition name="zoom-preview">
      <div
        v-if="previewState.visible && (previewState.cardData || previewState.dieData || previewState.clonedElement)"
        class="zoom-preview-overlay"
        :style="positionStyle"
      >
        <div v-if="isCloneMode" class="zoom-preview-clone-wrapper" :style="cloneWrapperStyle">
          <div
            ref="cloneContainer"
            class="zoom-preview-clone"
            :style="cloneScaleStyle"
          ></div>
        </div>

        <div v-else-if="isDieDataMode && previewState.dieData && diePreview" class="zoom-preview-die">
          <component
            :is="diePreview"
            :sides="previewState.dieData.sides"
            :value="previewState.dieData.value"
            :color="previewState.dieData.color"
            :face-labels="previewState.dieData.faceLabels"
            :face-images="previewState.dieData.faceImages"
            :size="DIE_PREVIEW_SIZE"
          />
        </div>

        <div v-else-if="isCardDataMode" class="zoom-preview-card" :style="previewCardStyle">
          <template v-if="imageInfo">
            <img
              v-if="imageInfo.type === 'url'"
              :src="imageInfo.src"
              class="preview-image"
              :alt="previewState.cardData?.label || 'Card'"
            />
            <div
              v-else-if="imageInfo.type === 'sprite'"
              class="preview-image preview-sprite"
              :style="getSpriteStyle(imageInfo, previewDimensions.width, previewDimensions.height)"
            ></div>
          </template>
          <template v-else>
            <div v-if="previewState.cardData?.showBack" class="preview-card-back">
              <div class="card-back-pattern"></div>
            </div>
            <div
              v-else
              class="preview-fallback"
              :style="{ color: getSuitColor(previewState.cardData?.suit || '') }"
            >
              <span class="preview-rank">{{ previewState.cardData?.rank }}</span>
              <span class="preview-suit">{{ getSuitSymbol(previewState.cardData?.suit || '') }}</span>
            </div>
          </template>
        </div>

      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.zoom-preview-overlay {
  /* Teleported out of the shell root, so it does not inherit the shell's font (#451). */
  font-family: var(--bsg-font);
  position: fixed;
  z-index: 10000;
  pointer-events: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.zoom-preview-clone-wrapper {
  border-radius: 12px;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4), 0 0 0 2px rgba(255, 255, 255, 0.2);
  overflow: hidden;
  background: transparent;
}

.zoom-preview-clone {
}

.zoom-preview-die {
  border-radius: 12px;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4), 0 0 0 2px rgba(255, 255, 255, 0.2);
  background: rgba(30, 30, 50, 0.95);
  padding: 10px;
}

.zoom-preview-card {
  border-radius: 12px;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4), 0 0 0 2px rgba(255, 255, 255, 0.2);
  overflow: hidden;
  background: var(--bsg-surface);
}

.preview-image {
  width: 100%;
  height: 100%;
  object-fit: contain;
  border-radius: 12px;
}

.preview-sprite {
  width: 100%;
  height: 100%;
  border-radius: 12px;
}

.preview-fallback {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  background: var(--bsg-surface);
  border-radius: 12px;
}

.preview-card-back {
  width: 100%;
  height: 100%;
  background: var(--bsg-card-back);
  border-radius: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 3px solid var(--bsg-line-2);
}

.card-back-pattern {
  width: 70%;
  height: 80%;
  border: 2px solid rgba(255, 255, 255, 0.3);
  border-radius: 8px;
  background: repeating-linear-gradient(
    45deg,
    transparent,
    transparent 10px,
    rgba(255, 255, 255, 0.05) 10px,
    rgba(255, 255, 255, 0.05) 20px
  );
}

.preview-rank {
  font-size: 3rem;
  font-weight: bold;
}

.preview-suit {
  font-size: 4rem;
}

.zoom-preview-enter-active {
  transition: opacity 0.15s ease, transform 0.15s ease;
}

.zoom-preview-leave-active {
  transition: opacity 0.1s ease, transform 0.1s ease;
}

.zoom-preview-enter-from {
  opacity: 0;
  transform: scale(0.8);
}

.zoom-preview-leave-to {
  opacity: 0;
  transform: scale(0.9);
}

.bs-reduce-motion .zoom-preview-enter-active,
.bs-reduce-motion .zoom-preview-leave-active {
  transition: opacity 0.1s ease;
}

.bs-reduce-motion .zoom-preview-enter-from,
.bs-reduce-motion .zoom-preview-leave-to {
  transform: none;
}
</style>
