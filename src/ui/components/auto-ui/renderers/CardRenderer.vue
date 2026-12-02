<script setup lang="ts">

import { computed, inject, ref, watch, type Ref } from 'vue';
import { useElementBoardState } from '../../../composables/useElementBoardState.js';
import { useSelectable } from '../../../composables/useSelectable.js';
import { startPointerDrag } from '../../../composables/pointerDrag.js';
import { usePresentationEntry } from '../../../composables/usePresentationEntry.js';
import { isHiddenPlaceholder } from '../../../../engine/element/hidden-placeholder.js';
import { getSpriteStyle, parseImageInfo, type ImageInfo } from '../../../utils/image.js';
import CardBack from './CardBack.vue';
import type { GameElement } from '../auto-ui-helpers.js';

const props = defineProps<{
  element: GameElement;
}>();

const defaultBackImage = inject<Ref<ImageInfo | null>>('defaultBackImage', ref(null));

const {
  boardInteraction,
  identity: elementIdentity,
  isHighlighted: isBoardHighlighted,
  isSelected: isBoardSelected,
  isActionSelectable: isCandidate,
  isDraggableSelected,
  isDisabled,
  canStartDrag,
  isDropTarget,
  isDragged,
  isDropHover,
} = useElementBoardState(() => props.element);

// A card can be dragged, so it also offers the auto-filled first pick to drag on.
const isActionSelectable = computed(() => isCandidate.value || isDraggableSelected.value);

const presentationEntry = usePresentationEntry(() => props.element);

const isHidden = computed(() => isHiddenPlaceholder(props.element));

// A disabled candidate starts no drag, as a click on it chooses nothing (#1190).
const canDrag = computed(() => isActionSelectable.value && canStartDrag.value);

const isInteractiveForTabindex = computed(
  () => isActionSelectable.value || isDropTarget.value,
);

const ariaLabel = computed(() => {
  const name = (props.element.attributes?.notation as string | undefined) || props.element.name || props.element.className;
  if (isDisabled.value) return `${name}, unavailable`;
  if (isDropTarget.value) return `${name}, drop target`;
  if (isBoardSelected.value) return `${name}, selected`;
  if (isActionSelectable.value) return `${name}, selectable`;
  return name;
});

const { attrs: selectableAttrs, onActivate, onKeydown: onSelectKey } =
  useSelectable(elementIdentity, boardInteraction, isInteractiveForTabindex, isDisabled, 'card');

const cardImages = computed(() => {
  const attrs = props.element.attributes;
  if (!attrs?.$images) return null;
  const images = attrs.$images as Record<string, unknown>;
  return { face: images.face, back: images.back };
});

const currentCardImage = computed((): ImageInfo | null => {
  if (!cardImages.value) return null;

  return parseImageInfo(isHidden.value ? cardImages.value.back : cardImages.value.face);
});

const backImageFallback = computed((): ImageInfo | null => {
  const ownImages = props.element.attributes?.$images as Record<string, unknown> | undefined;
  return parseImageInfo(ownImages?.back) ?? defaultBackImage.value;
});

const displayLabel = computed(
  () => presentationEntry.value?.label ?? props.element.name ?? props.element.className
);

const effectiveCardImage = computed((): ImageInfo | null => {
  const overlayImage = presentationEntry.value?.image;
  if (overlayImage) {
    return { type: 'url', src: overlayImage };
  }
  return currentCardImage.value;
});

const loaded = ref(false);
watch(
  () => (effectiveCardImage.value?.type === 'url' ? effectiveCardImage.value.src : null),
  () => {
    loaded.value = false;
  },
);

function handlePointerdown(event: PointerEvent) {
  if (boardInteraction && canDrag.value) startPointerDrag(event, elementIdentity(), boardInteraction);
}


</script>

<template>
  <div
    :class="[
      'card-container',
      {
        'action-selectable': isActionSelectable,
        'is-board-highlighted': isBoardHighlighted,
        'is-board-selected': isBoardSelected,
        'is-hidden': isHidden,
        'is-disabled': isDisabled,
        'is-draggable': canDrag,
        'is-dragging': isDragged,
        'is-drop-target': isDropTarget,
        'is-drop-hover': isDropHover,
        'has-image': !!(effectiveCardImage || presentationEntry?.image),
      },
    ]"
    :data-animatable="true"
    v-bind="selectableAttrs"
    :aria-label="ariaLabel"
    :aria-pressed="isBoardSelected || undefined"
    @click="onActivate"
    @keydown="onSelectKey"
    @pointerdown="handlePointerdown"
  >
    <component
      v-if="presentationEntry?.render"
      :is="presentationEntry.render"
      :element="element"
    />

    <!-- The drawn face stays underneath at the fixed card size and the img overlays it, so a load or error never resizes the slot. -->
    <div v-else-if="effectiveCardImage?.type === 'url'" class="card-face-container">
      <div class="card-face">
        {{ displayLabel }}
      </div>
      <img
        :src="effectiveCardImage.src"
        class="card-image card-image-overlay"
        :class="{
          'card-image-back': isHidden,
          'is-loaded': loaded,
        }"
        :alt="displayLabel"
        @load="loaded = true"
        @error="loaded = false"
      />
    </div>

    <div
      v-else-if="effectiveCardImage?.type === 'sprite'"
      class="card-image card-sprite"
      :class="{ 'card-image-back': isHidden }"
      :style="getSpriteStyle(effectiveCardImage)"
    ></div>

    <template v-else>
      <CardBack v-if="isHidden" :image="backImageFallback" />
      <div v-else class="card-face">
        {{ displayLabel }}
      </div>
    </template>

    <dl v-if="presentationEntry?.stats" class="card-stats">
      <template v-for="(val, key) in presentationEntry.stats" :key="key">
        <dt>{{ key }}</dt>
        <dd>{{ val }}</dd>
      </template>
    </dl>
  </div>
</template>

<style scoped>
.card-container {
  --card-w: clamp(max(24px, var(--bsg-tap-min)), 20cqw, var(--bsg-card-w));
  --card-h: calc(var(--card-w) * 1.4);
  display: inline-block;
  transition: transform var(--bsg-dur-base) var(--bsg-ease);
}

.card-container.action-selectable {
  cursor: pointer;
  outline: 2px dashed var(--bsg-accent);
  outline-offset: 2px;
  border-radius: var(--bsg-r-sm);
  background: var(--bsg-selectable);
  box-shadow: var(--bsg-ring);
}

@media (hover: hover) {
  .card-container.action-selectable:hover {
    outline-color: var(--bsg-accent-2);
    outline-width: 3px;
    transform: translateY(-8px);
  }
}

.card-container.is-board-highlighted {
  outline: 3px solid var(--bsg-accent-2);
  outline-offset: 2px;
  background: var(--bsg-droptarget-hover);
}

.card-container.is-board-selected {
  background: color-mix(in srgb, var(--bsg-selected) 20%, transparent);
}

.card-container.is-hidden {
  opacity: 0.5;
}

.card-container.is-disabled {
  background-image: repeating-linear-gradient(45deg, var(--bsg-cell), var(--bsg-cell) 5px, transparent 5px, transparent 10px);
  opacity: 0.6;
  cursor: not-allowed;
}

@media (hover: hover) {
  .card-container.is-disabled:hover {
    transform: none;
    box-shadow: none;
  }
}

.card-container.is-draggable {
  touch-action: none;
  -webkit-user-select: none;
  user-select: none;
}

.card-container.is-dragging {
  opacity: var(--bsg-dragging-opacity);
  transform: scale(var(--bsg-dragging-scale));
}

.card-container.is-drop-target {
  background: var(--bsg-droptarget);
  outline: 1px dotted var(--bsg-accent-2);
  outline-offset: 2px;
}

.card-container.is-drop-hover {
  background: var(--bsg-droptarget-hover);
}

.card-face {
  width: var(--card-w);
  height: var(--card-h);
  background: var(--bsg-surface);
  border-radius: var(--bsg-r-sm);
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: bold;
  font-size: var(--bsg-text-sm);
  color: var(--bsg-ink);
  text-align: center;
  padding: var(--bsg-s1);
  border: 1px solid var(--bsg-line);
  box-shadow: var(--bsg-shadow-sm);
  flex-shrink: 0;
}

.card-image {
  width: var(--card-w);
  height: var(--card-h);
  border-radius: var(--bsg-r-sm);
  box-shadow: var(--bsg-shadow-sm);
  flex-shrink: 0;
  object-fit: contain;
}

.card-face-container {
  position: relative;
  width: var(--card-w);
  height: var(--card-h);
  flex-shrink: 0;
}

.card-face-container .card-face {
  width: 100%;
  height: 100%;
}

.card-image-overlay {
  position: absolute;
  inset: 0;
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--bsg-dur-base) var(--bsg-ease);
}

.card-image-overlay.is-loaded {
  opacity: 1;
}

.card-sprite {
  width: var(--card-w);
  height: var(--card-h);
  border-radius: var(--bsg-r-sm);
  box-shadow: var(--bsg-shadow-sm);
  flex-shrink: 0;
  background-repeat: no-repeat;
}

.card-stats {
  margin: var(--bsg-s1) 0 0;
  font-size: var(--bsg-text-xs);
  color: var(--bsg-ink-2);
  display: grid;
  grid-template-columns: auto auto;
  gap: 2px 8px;
}

.card-stats dt {
  font-weight: 700;
  color: var(--bsg-ink-3);
}

.card-stats dd {
  margin: 0;
  color: var(--bsg-ink);
}
</style>
