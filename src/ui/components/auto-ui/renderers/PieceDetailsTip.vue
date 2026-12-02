<script setup lang="ts">
import { ref, watch, onMounted, onBeforeUnmount } from 'vue';
import { computePopoverPosition } from '../../helpers/popover-position.js';
import type { GameElement } from '../auto-ui-helpers.js';
import PieceDetails from './PieceDetails.vue';

const props = defineProps<{
  id: string;
  elements: GameElement[];
  anchor: HTMLElement;
}>();

const emit = defineEmits<{ close: [] }>();

const box = ref<HTMLDivElement | null>(null);
const place = ref({ top: '0px', left: '0px', maxHeight: '' });

function placeBox() {
  const { top, left, maxHeight } = computePopoverPosition(
    props.anchor.getBoundingClientRect(),
    box.value!.offsetHeight,
    box.value!.offsetWidth,
    'cover-trigger',
  );
  place.value = { top: `${top}px`, left: `${left}px`, maxHeight: `${maxHeight}px` };
}

// A fixed tip would stay behind as the board scrolls away from its piece.
function onScroll() {
  emit('close');
}

watch(() => props.elements, placeBox, { flush: 'post' });

onMounted(() => {
  placeBox();
  props.anchor.ownerDocument.addEventListener('scroll', onScroll, true);
});

onBeforeUnmount(() => props.anchor.ownerDocument.removeEventListener('scroll', onScroll, true));
</script>

<template>
  <Teleport to="body">
    <div :id="id" ref="box" role="tooltip" class="piece-details-tip" :style="place">
      <PieceDetails v-for="element in elements" :key="element.id" :element="element" />
    </div>
  </Teleport>
</template>

<style scoped>
.piece-details-tip {
  position: fixed;
  z-index: 70;
  display: flex;
  flex-direction: column;
  gap: var(--bsg-s2);
  max-width: 260px;
  box-sizing: border-box;
  overflow-y: auto;
  padding: var(--bsg-s2) var(--bsg-s3);
  font-family: var(--bsg-font);
  background: var(--bsg-surface-3);
  border: 1px solid var(--bsg-line-2);
  border-radius: var(--bsg-r-md);
  box-shadow: var(--bsg-shadow-sm);
  /* Never eats the pointer: it can open right under a finger about to tap again. */
  pointer-events: none;
}
</style>
