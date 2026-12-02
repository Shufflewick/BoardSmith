<script setup lang="ts">

import { computed, inject, type Ref } from 'vue';
import { useElementBoardState } from '../../../composables/useElementBoardState.js';
import { useSelectable } from '../../../composables/useSelectable.js';
import ElementRenderer from './ElementRenderer.vue';
import CardBack from './CardBack.vue';
import GrantedCards from './GrantedCards.vue';
import { usePresentationEntry } from '../../../composables/usePresentationEntry.js';
import { isHiddenPlaceholder } from '../../../../engine/element/hidden-placeholder.js';
import { seatDisplayName } from '../../../../engine/element/seat-defaults.js';
import { injectPlayerSeat } from '../../../composables/useGameContext.js';
import { parseImageInfo, type ImageInfo } from '../../../utils/image.js';
import { directChildren, getElementCount, isSizeHidden } from '../../../composables/useGameViewHelpers.js';
import type { GameElement } from '../auto-ui-helpers.js';

const props = defineProps<{
  element: GameElement;
}>();

const playerSeat = injectPlayerSeat();
const defaultBackImage = inject<Ref<ImageInfo | null>>('defaultBackImage');

const {
  boardInteraction,
  identity: elementIdentity,
  isHighlighted: isBoardHighlighted,
  isSelected: isBoardSelected,
  isActionSelectable,
  isDisabled,
  isDropTarget,
  isDropHover,
} = useElementBoardState(() => props.element);

const presentationEntry = usePresentationEntry(() => props.element);

const playerInfo = computed(() => {
  const player = props.element.attributes?.player as { seat?: number; name?: string } | undefined;
  return player;
});

const isOwned = computed(() => playerInfo.value?.seat === playerSeat);

const ownerLabel = computed(() => {
  if (isOwned.value) return 'Your Hand';
  const seat = playerInfo.value?.seat;
  return seat === undefined ? 'Hand' : `${seatDisplayName(seat, playerInfo.value?.name)}'s Hand`;
});

const isFan = computed(() => props.element.attributes?.$fan === true);
const fanAngle = computed(() => (props.element.attributes?.$fanAngle as number) ?? 30);
const hasOverlap = computed(() => props.element.attributes?.$overlap !== undefined);

const visibleChildren = computed(() => {
  if (isHiddenPlaceholder(props.element)) return [];
  return directChildren(props.element);
});

const sizeHidden = computed(() => isSizeHidden(props.element));
const childCountLabel = computed(() => (sizeHidden.value ? '' : `(${getElementCount(props.element)})`));
const handAriaLabel = computed(() =>
  sizeHidden.value ? ownerLabel.value : `${ownerLabel.value}, ${getElementCount(props.element)} cards`);

const childBackImage = computed((): ImageInfo | null => {
  // Its own cards' back: a granted card may be of another deck.
  for (const child of directChildren(props.element)) {
    const images = child.attributes?.$images as Record<string, unknown> | undefined;
    const back = parseImageInfo(images?.back);
    if (back) return back;
  }
  return defaultBackImage?.value ?? null;
});

const MAX_CARDS_PER_ROW = 10;

const sortedHandCards = computed(() => {
  const cards = [...visibleChildren.value];
  return cards.sort((a, b) => {
    const nameA = a.name || '';
    const nameB = b.name || '';
    const parseCard = (name: string) => {
      const match = name.match(/^(\d+|[AJQK])([CDHS]?)$/i);
      if (!match) return { rank: 0, suit: name };
      const rankStr = match[1].toUpperCase();
      const suit = (match[2] || '').toUpperCase();
      const rankMap: Record<string, number> = { 'A': 1, 'J': 11, 'Q': 12, 'K': 13 };
      const rank = rankMap[rankStr] ?? parseInt(rankStr, 10);
      return { rank, suit };
    };
    const cardA = parseCard(nameA);
    const cardB = parseCard(nameB);
    if (cardA.rank !== cardB.rank) return cardA.rank - cardB.rank;
    return cardA.suit.localeCompare(cardB.suit);
  });
});

const handNeedsTwoRows = computed(() => {
  const count = visibleChildren.value.length || props.element.childCount || 0;
  return count > MAX_CARDS_PER_ROW;
});

const backRowCards = computed(() => {
  if (!handNeedsTwoRows.value) return [];
  const cards = sortedHandCards.value;
  const halfPoint = Math.ceil(cards.length / 2);
  return cards.slice(0, halfPoint);
});

const frontRowCards = computed(() => {
  if (!handNeedsTwoRows.value) return sortedHandCards.value;
  const cards = sortedHandCards.value;
  const halfPoint = Math.ceil(cards.length / 2);
  return cards.slice(halfPoint);
});

const widestRow = computed(() => {
  const count = visibleChildren.value.length || props.element.childCount || 0;
  return handNeedsTwoRows.value ? Math.ceil(count / 2) : count;
});

const { onActivate: handleSelect, onKeydown, attrs: selectableAttrs } = useSelectable(
  elementIdentity,
  boardInteraction,
  isActionSelectable,
  isDisabled,
  'hand',
);

</script>

<template>
  <div
    v-bind="selectableAttrs"
    role="group"
    :aria-label="handAriaLabel"
    :class="[
      'hand-container',
      {
        'action-selectable': isActionSelectable,
        'is-board-highlighted': isBoardHighlighted,
        'is-board-selected': isBoardSelected,
        'is-drop-target': isDropTarget,
        'is-drop-hover': isDropHover,
        'is-disabled': isDisabled,
      },
    ]"
    :data-zone="element.name"
    :data-zone-id="element.id"
    @click="handleSelect"
    @keydown="onKeydown"
  >
    <div class="hand-header">
      <span class="hand-label">
        {{ presentationEntry?.label ?? element.name ?? ownerLabel }}
      </span>
      <span class="hand-count">{{ childCountLabel }}</span>
    </div>

    <div
      class="hand-cards-wrapper"
      :class="{
        'has-fan': isFan,
        'has-overlap': hasOverlap,
        'two-rows': handNeedsTwoRows,
      }"
      :style="isFan ? { '--layout-fan-angle': `${fanAngle}deg`, '--row-count': widestRow } : { '--row-count': widestRow }"
    >
      <div v-if="handNeedsTwoRows" class="hand-cards hand-cards-back">
        <template v-if="visibleChildren.length > 0">
          <ElementRenderer
            v-for="(child, index) in backRowCards"
            :key="child.id"
            :element="child"
            class="hand-card"
            :style="{ '--card-index': index, '--card-count': backRowCards.length, '--row': 'back' }"
          />
        </template>
        <template v-else-if="element.childCount">
          <CardBack
            v-for="i in Math.ceil(element.childCount / 2)"
            :key="i"
            :image="childBackImage"
            class="hand-card"
            :style="{ '--card-index': i - 1, '--card-count': Math.ceil(element.childCount / 2), '--row': 'back' }"
          />
        </template>
      </div>

      <div class="hand-cards hand-cards-front" :data-zone="element.name">
        <template v-if="visibleChildren.length > 0">
          <ElementRenderer
            v-for="(child, index) in frontRowCards"
            :key="child.id"
            :element="child"
            class="hand-card"
            :style="{ '--card-index': index, '--card-count': frontRowCards.length, '--row': 'front' }"
          />
        </template>
        <template v-else-if="element.childCount">
          <CardBack
            v-for="i in (handNeedsTwoRows ? Math.floor(element.childCount / 2) : element.childCount)"
            :key="i"
            :image="childBackImage"
            class="hand-card"
            :style="{ '--card-index': i - 1, '--card-count': handNeedsTwoRows ? Math.floor(element.childCount / 2) : element.childCount, '--row': 'front' }"
          />
        </template>
      </div>
    </div>

    <GrantedCards :element="element" />
  </div>
</template>

<style scoped>
.hand-container {
  --card-w: clamp(max(24px, var(--bsg-tap-min)), 20cqw, var(--bsg-card-w));
  --card-h: calc(var(--card-w) * 1.4);
  --overlap-step: 0px;
  /* A flex item would otherwise keep a fan's whole row, and stick out of a narrow board (#1797). */
  min-width: 0;
  background: var(--bsg-surface);
  border-radius: var(--bsg-r-md);
  padding: var(--bsg-s4);
  transition: all var(--bsg-dur-base) var(--bsg-ease);
  overflow: visible;
  position: relative;
}

.hand-container.action-selectable {
  cursor: pointer;
  outline: 2px dashed var(--bsg-accent);
  outline-offset: 4px;
  background: var(--bsg-selectable);
  box-shadow: var(--bsg-ring);
}

@media (hover: hover) {
  .hand-container.action-selectable:hover {
    outline-color: var(--bsg-accent-2);
    background: color-mix(in srgb, var(--bsg-accent) 22%, transparent);
    transform: translateY(-2px);
    box-shadow: var(--bsg-shadow-sm);
  }
}

.hand-container.is-board-highlighted {
  outline: 3px solid var(--bsg-accent-2);
  outline-offset: 4px;
  background: var(--bsg-droptarget-hover);
}

.hand-container.is-board-selected {
  background: color-mix(in srgb, var(--bsg-selected) 20%, transparent);
}

.hand-container.is-drop-target {
  background: var(--bsg-droptarget);
  outline: 1px dotted var(--bsg-accent-2);
  outline-offset: 2px;
}

.hand-container.is-drop-hover {
  background: var(--bsg-droptarget-hover);
}

.hand-container.is-disabled {
  background-image: repeating-linear-gradient(45deg, var(--bsg-cell), var(--bsg-cell) 5px, transparent 5px, transparent 10px);
  opacity: 0.6;
  cursor: not-allowed;
}

@media (hover: hover) {
  .hand-container.is-disabled:hover {
    transform: none;
    box-shadow: none;
  }
}

.hand-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: var(--bsg-s3);
}

.hand-label {
  font-weight: bold;
  color: var(--bsg-ink);
}

.hand-count {
  color: var(--bsg-ink-3);
  font-size: var(--bsg-text-sm);
}

.hand-cards-wrapper {
  display: flex;
  flex-direction: column;
  align-items: center;
  position: relative;
}

.hand-cards-wrapper.two-rows .hand-cards-back {
  margin-bottom: -50px;
  z-index: 1;
}

.hand-cards-wrapper.two-rows .hand-cards-front {
  z-index: 2;
}

.hand-cards {
  display: flex;
  flex-direction: var(--layout-direction, row);
  align-items: flex-end;
  justify-content: center;
  gap: var(--bsg-s2);
  flex-wrap: wrap;
}

.hand-cards-wrapper.has-fan {
  --fan-side: max(var(--bsg-s2), calc(var(--card-h) * sin(var(--layout-fan-angle, 30deg) / 2) - var(--bsg-s4)));
  width: calc(var(--row-count, 1) * var(--card-w) - (var(--row-count, 1) - 1) * var(--overlap-step) + 2 * var(--fan-side));
  max-width: 100%;
}

.hand-cards-wrapper.has-fan .hand-cards {
  width: 100%;
  box-sizing: border-box;
  padding: 20px var(--fan-side) 10px;
  gap: 0;
}

.hand-cards-wrapper.has-overlap .hand-cards {
  gap: 0;
}

.hand-card {
  flex-shrink: 0;
  transition: transform var(--bsg-dur-base) var(--bsg-ease), z-index 0s;
}

@media (hover: hover) {
  .hand-card:hover {
    z-index: 100 !important;
  }
}

@media (hover: hover) {
  .hand-cards-wrapper:not(.has-fan) .hand-card:hover {
    transform: translateY(-8px);
  }
}

.hand-cards-wrapper.has-overlap {
  --overlap-step: min((var(--row-count, 1) - 1) * 4px, max(var(--card-w) - max(24px, var(--bsg-tap-min)), 0px));
}

.hand-cards-wrapper.has-overlap .hand-card {
  margin-right: calc(-1 * var(--overlap-step));
}

/* 100% less a pixel, so rounding cannot push the last card onto a new line (#1797). */
.hand-cards-wrapper.has-fan .hand-card {
  margin-right: max(
    -1 * max(var(--card-w) - max(24px, var(--bsg-tap-min)), 0px),
    min((100% - 1px - var(--card-count, 1) * var(--card-w)) / (var(--card-count, 1) - 1), -1 * var(--overlap-step))
  );
}

.hand-cards-wrapper.has-overlap .hand-card:last-child,
.hand-cards-wrapper.has-fan .hand-card:last-child {
  margin-right: 0;
}

.hand-cards-wrapper.has-fan .hand-card {
  --fan-angle: var(--layout-fan-angle, 30deg);
  --half-count: calc((var(--card-count, 1) - 1) / 2);
  --angle-step: calc(var(--fan-angle) / max(var(--card-count, 1) - 1, 1));
  --rotation: calc((var(--card-index, 0) - var(--half-count)) * var(--angle-step));
  transform: rotate(var(--rotation));
  transform-origin: center bottom;
}

@media (hover: hover) {
  .hand-cards-wrapper.has-fan .hand-card:hover {
    transform: rotate(0deg) translateY(-15px) scale(1.05);
    z-index: 100 !important;
  }
}
</style>
