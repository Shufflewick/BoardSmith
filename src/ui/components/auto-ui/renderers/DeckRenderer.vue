<script setup lang="ts">

import { computed, inject, ref, type Ref } from 'vue';
import { useElementBoardState } from '../../../composables/useElementBoardState.js';
import { useSelectable } from '../../../composables/useSelectable.js';
import { parseImageInfo, type ImageInfo } from '../../../utils/image.js';
import { directChildren, getElementCount, isSizeHidden as sizeIsHidden } from '../../../composables/useGameViewHelpers.js';
import ElementRenderer from './ElementRenderer.vue';
import CardBack from './CardBack.vue';
import GrantedCards from './GrantedCards.vue';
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
  isActionSelectable,
  isDisabled,
} = useElementBoardState(() => props.element);

const displayLabel = computed(() => props.element.name || props.element.className);

const childCount = computed(() => getElementCount(props.element));

// The first card is the top card (#893), so it is raised highest while staying first in reading order.
const stackCards = computed(() => {
  const top = directChildren(props.element).slice(0, 3);
  return top.map((card, i) => ({ card, stackIndex: top.length - 1 - i }));
});

// A 'hidden' zone sends neither its cards nor their count (#1056): its size is unknown, not 0.
const isSizeHidden = computed(() => sizeIsHidden(props.element));

const isEmpty = computed(() => !isSizeHidden.value && childCount.value === 0);

const countText = computed(() => {
  if (isSizeHidden.value) return 'Size hidden';
  return childCount.value > 0 ? `${childCount.value} cards` : '';
});

const backImage = computed(
  () => parseImageInfo((props.element.attributes?.$images as Record<string, unknown> | undefined)?.back) ?? defaultBackImage.value,
);

const ariaLabel = computed(() => {
  const name = props.element.name || props.element.className;
  const label = countText.value ? `${name}, ${countText.value.toLowerCase()}` : name;
  if (isDisabled.value) return `${label}, unavailable`;
  if (isBoardSelected.value) return `${label}, selected`;
  if (isActionSelectable.value) return `${label}, selectable`;
  return label;
});

const { attrs: selectableAttrs, onActivate, onKeydown } =
  useSelectable(elementIdentity, boardInteraction, isActionSelectable, isDisabled, 'deck');
</script>

<template>
  <div
    :class="[
      'deck-container',
      {
        'action-selectable': isActionSelectable,
        'is-board-highlighted': isBoardHighlighted,
        'is-board-selected': isBoardSelected,
        'is-disabled': isDisabled,
      },
    ]"
    :data-zone="element.name"
    :data-zone-id="element.id"
    v-bind="selectableAttrs"
    :aria-label="ariaLabel"
    :aria-pressed="isBoardSelected || undefined"
    @click="onActivate"
    @keydown="onKeydown"
  >
    <div class="deck-header">
      <span class="deck-label">{{ displayLabel }}</span>{{ ' ' }}<span v-if="countText" class="deck-count">{{ countText }}</span>
    </div>

    <div v-if="!isEmpty" class="deck-stack">
      <template v-if="stackCards.length">
        <ElementRenderer
          v-for="{ card, stackIndex } in stackCards"
          :key="card.id"
          :element="card"
          class="deck-card"
          :style="{ '--stack-index': stackIndex, zIndex: stackIndex }"
        />
      </template>
      <CardBack
        v-for="stackIndex in [2, 1, 0]"
        v-else
        :key="stackIndex"
        :image="backImage"
        class="deck-card"
        :style="{ '--stack-index': stackIndex, zIndex: stackIndex }"
      />
    </div>

    <div v-else class="deck-empty">
      <span class="empty-text">Empty</span>
    </div>
    <GrantedCards :element="element" />
  </div>
</template>

<style scoped>
.deck-container {
  --card-w: clamp(max(24px, var(--bsg-tap-min)), 20cqw, var(--bsg-card-w));
  --card-h: calc(var(--card-w) * 1.4);
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  background: var(--bsg-surface);
  border: 1px solid var(--bsg-line);
  border-radius: 12px;
  transition: all var(--bsg-dur-base) var(--bsg-ease);
}

.deck-container.action-selectable {
  cursor: pointer;
  outline: 2px dashed var(--bsg-accent);
  outline-offset: 2px;
  background: var(--bsg-selectable);
}

@media (hover: hover) {
  .deck-container.action-selectable:hover {
    outline-style: solid;
    transform: translateY(-2px);
    box-shadow: var(--bsg-shadow-sm);
  }
}

.deck-container.is-board-highlighted {
  outline: 3px solid var(--bsg-accent-2);
  outline-offset: 2px;
  background: var(--bsg-droptarget-hover);
}

.deck-container.is-board-selected {
  outline: 2px solid var(--bsg-accent);
  outline-offset: 2px;
  background: var(--bsg-selected);
}

.deck-container.is-board-selected .deck-label,
.deck-container.is-board-selected .deck-count {
  color: var(--bsg-accent-ink);
}

.deck-container.is-disabled {
  background-image: repeating-linear-gradient(45deg, var(--bsg-cell), var(--bsg-cell) 5px, transparent 5px, transparent 10px);
  opacity: 0.6;
  cursor: not-allowed;
}

@media (hover: hover) {
  .deck-container.is-disabled:hover {
    transform: none;
    box-shadow: none;
  }
}

.deck-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}

.deck-label {
  font-size: 20px;
  font-weight: bold;
  color: var(--bsg-ink);
  font-family: var(--bsg-display);
  text-shadow: 0 1px 2px rgba(0,0,0,.25);
}

.deck-count {
  font-size: 13px;
  color: var(--bsg-ink-2);
}

.deck-stack {
  position: relative;
  isolation: isolate;
  width: var(--card-w);
  height: var(--card-h);
  align-self: flex-start;
}

.deck-card {
  position: absolute;
  top: calc(var(--stack-index, 0) * -2px);
  left: calc(var(--stack-index, 0) * 1px);
}

.deck-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 20px;
}

.empty-text {
  font-style: italic;
  color: var(--bsg-ink-3);
}
</style>
