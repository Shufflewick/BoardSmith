<script setup lang="ts">
import { ref, watch } from 'vue';
import { syncReducedMotionClass } from '../composables/reducedMotion.js';

syncReducedMotionClass();

const props = withDefaults(
  defineProps<{
    /** The resolved asset URL, or null when there is no art (yet) for this thing. */
    src?: string | null;
    /**
     * The box both the fallback and the image fill, e.g. `'2 / 3'`. Required
     * rather than defaulted: reserving the right box is what makes a later
     * asset swap a zero-layout-change edit, and only the caller knows the box.
     * Pass `'auto'` when an ancestor already sizes the art.
     */
    aspectRatio: string;
    /**
     * Alt text for the image. Required rather than defaulted so every call site
     * makes the decision; pass `''` when the fallback slot already carries the
     * same words as visible text.
     */
    alt: string;
  }>(),
  {
    src: null,
  },
);

const loaded = ref(false);

watch(
  () => props.src,
  () => {
    loaded.value = false;
  },
);

function onLoad() {
  loaded.value = true;
}

function onError() {
  loaded.value = false;
}
</script>

<template>
  <div class="asset-image" :style="{ aspectRatio: props.aspectRatio }">
    <div class="asset-image-fallback">
      <slot />
    </div>
    <!-- decoding=async is safe because the img starts at opacity 0 over the fallback; no width/height since CSS fills the aspect box. -->
    <img
      v-if="props.src"
      class="asset-image-img"
      :class="{ 'is-loaded': loaded }"
      :src="props.src"
      :alt="props.alt"
      decoding="async"
      @load="onLoad"
      @error="onError"
    />
  </div>
</template>

<style scoped>
.asset-image {
  position: relative;
  width: 100%;
  overflow: hidden;
}

.asset-image-fallback {
  position: absolute;
  inset: 0;
}

.asset-image-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  opacity: 0;
  transition: opacity var(--bsg-dur-base) var(--bsg-ease);
}

.asset-image-img.is-loaded {
  opacity: 1;
}

.bs-reduce-motion .asset-image-img {
  transition: none;
}
</style>
