<script setup lang="ts">

import { computed, inject, ref, watch, useId, onMounted, onBeforeUnmount } from 'vue';
import { resolvePieceVisual, type PieceVisual } from '../auto-ui-helpers.js';
import { getSpriteStyle } from '../../../utils/image.js';
import { useElementBoardState } from '../../../composables/useElementBoardState.js';
import { useSelectable } from '../../../composables/useSelectable.js';
import { startPointerDrag } from '../../../composables/pointerDrag.js';
import { usePresentationEntry } from '../../../composables/usePresentationEntry.js';
import { STANDS_ON_KEY, type GameElement } from '../auto-ui-helpers.js';
import { isKeyboardModality, trackInputModality } from '../../../composables/useDisabledReasonTooltip.js';
import PieceDetailsTip from './PieceDetailsTip.vue';

const props = defineProps<{
  element: GameElement;
  detailsBeside?: boolean;
}>();

const {
  boardInteraction,
  identity: elementIdentity,
  isHighlighted,
  isSelected: isBoardSelected,
  isActionSelectable: isCandidate,
  isDraggableSelected,
  isDisabled,
  canStartDrag,
  isDragged,
} = useElementBoardState(() => props.element);

// A piece can be dragged, so it also offers the auto-filled first pick to drag on.
const isActionSelectable = computed(() => isCandidate.value || isDraggableSelected.value);

const pieceVisual = computed((): PieceVisual => resolvePieceVisual(props.element));

const presentationEntry = usePresentationEntry(() => props.element);

const standsOn = inject(STANDS_ON_KEY, () => undefined);

// A drag starts from the piece if it may, else from the candidate square it stands on (#943, #1299); a disabled one starts nothing (#1190).
const dragIdentity = computed(() => {
  if (!boardInteraction) return null;
  if (isActionSelectable.value && canStartDrag.value) return elementIdentity();
  const square = standsOn();
  return square && boardInteraction.isSelectableElement(square) && boardInteraction.canStartDrag(square) ? square : null;
});

const canDrag = computed(() => dragIdentity.value !== null);

const showsDragging = computed(() => {
  const square = standsOn();
  return isDragged.value || (!!square && !!boardInteraction?.isDraggedElement(square));
});

const ariaPressed = computed(() => isBoardSelected.value || undefined);

const ariaLabel = computed(() => {
  const notation = props.element.attributes?.notation as string | undefined;
  const name = notation || props.element.name || props.element.className;
  if (isDisabled.value) return `${name}, unavailable`;
  if (isBoardSelected.value) return `${name}, selected`;
  if (isActionSelectable.value) return `${name}, selectable`;
  return name;
});

const { attrs: selectableAttrs, onActivate, onKeydown } =
  useSelectable(elementIdentity, boardInteraction, isActionSelectable, isDisabled, 'piece');

function handlePointerdown(event: PointerEvent) {
  const dragged = dragIdentity.value;
  if (boardInteraction && dragged) startPointerDrag(event, dragged, boardInteraction);
}

const effectivePieceImage = computed((): string | null => {
  if (presentationEntry.value?.image) return presentationEntry.value.image;
  if (pieceVisual.value.kind === 'image') return pieceVisual.value.src;
  return null;
});

const pieceFallbackLabel = computed(() => {
  if (presentationEntry.value?.label) return presentationEntry.value.label;
  if (pieceVisual.value.kind === 'token') return pieceVisual.value.label;
  return (props.element.attributes?.notation as string | undefined) ?? props.element.name ?? props.element.className;
});

const pieceFallbackColor = computed(() => {
  if (pieceVisual.value.kind === 'token') return pieceVisual.value.color;
  return 'var(--bsg-ink-3)';
});

const pieceEl = ref<HTMLElement | null>(null);
const tipOpen = ref(false);
const tipId = `bs-piece-tip-${useId()}`;
const describedBy = computed(() => (tipOpen.value ? tipId : undefined));

function openTip() {
  if (props.detailsBeside || tipOpen.value) return;
  tipOpen.value = true;
  pieceEl.value!.ownerDocument.addEventListener('pointerdown', onDocumentPointerdown, true);
}

function closeTip() {
  tipOpen.value = false;
  pieceEl.value?.ownerDocument.removeEventListener('pointerdown', onDocumentPointerdown, true);
}

function onDocumentPointerdown(event: Event) {
  if (!pieceEl.value?.contains(event.target as Node)) closeTip();
}

// Hover is a mouse's: a board redrawn under a lifted finger must not close the tip its tap opened.
function onPointerHover(event: PointerEvent, then: () => void) {
  if (event.pointerType === 'mouse') then();
}

// Focus a redraw places is not the player reaching the piece, and nothing would close its tip (#261).
function onFocus() {
  if (isKeyboardModality()) openTip();
}

function onBlur() {
  if (isKeyboardModality()) closeTip();
}

onMounted(() => trackInputModality(pieceEl.value!.ownerDocument));

onBeforeUnmount(closeTip);

const loaded = ref(false);
watch(effectivePieceImage, () => {
  loaded.value = false;
});
</script>

<template>
  <div
    ref="pieceEl"
    :class="[
      'piece',
      {
        'action-selectable': isActionSelectable,
        'is-board-highlighted': isHighlighted,
        'is-board-selected': isBoardSelected,
        'is-disabled': isDisabled,
        'is-draggable': canDrag,
        'is-dragging': showsDragging,
      },
    ]"
    :data-animatable="true"
    v-bind="selectableAttrs"
    :aria-label="ariaLabel"
    :aria-pressed="ariaPressed"
    :aria-describedby="describedBy"
    @click="onActivate($event); openTip()"
    @keydown="onKeydown"
    @pointerdown="handlePointerdown"
    @pointerenter="onPointerHover($event, openTip)"
    @pointerleave="onPointerHover($event, closeTip)"
    @focus="onFocus"
    @blur="onBlur"
  >
    <PieceDetailsTip v-if="tipOpen" :id="tipId" :elements="[element]" :anchor="pieceEl!" @close="closeTip" />
    <component
      v-if="presentationEntry?.render"
      :is="presentationEntry.render"
      :element="element"
    />

    <div v-else-if="effectivePieceImage" class="piece-image-container">
      <div class="piece-token" :style="{ background: pieceFallbackColor }">
        <span class="piece-token-label">{{ pieceFallbackLabel }}</span>
      </div>
      <img
        class="piece-image piece-image-overlay"
        :class="{ 'is-loaded': loaded }"
        :src="effectivePieceImage"
        alt=""
        aria-hidden="true"
        @load="loaded = true"
        @error="loaded = false"
      />
    </div>

    <div
      v-else-if="pieceVisual.kind === 'sprite'"
      class="piece-sprite"
      :style="getSpriteStyle(pieceVisual.image)"
    />

    <!-- v-else-if on the kind, not v-else, so a future fourth kind renders nothing instead of falling into the token branch. -->
    <div
      v-else-if="pieceVisual.kind === 'token'"
      class="piece-token"
      :style="{ background: pieceVisual.color }"
    >
      <span class="piece-token-label">{{ presentationEntry?.label ?? pieceVisual.label }}</span>
    </div>
  </div>
</template>

<style scoped>
.piece {
  --piece: max(max(24px, var(--bsg-tap-min)), min(40px, var(--cell, 40px)));
  width: var(--piece);
  height: var(--piece);
  background: transparent;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 0.8rem;
  color: var(--bsg-ink);
  font-weight: bold;
  box-shadow: var(--bsg-shadow-sm);
  transition: transform var(--bsg-dur-base) var(--bsg-ease);
  cursor: default;
}

@media (hover: hover) {
  .piece:hover {
    transform: scale(1.05);
  }
}

.piece.action-selectable {
  cursor: pointer;
  outline: 2px dashed var(--bsg-accent);
  outline-offset: 2px;
  background: var(--bsg-selectable);
}

@media (hover: hover) {
  .piece.action-selectable:hover {
    outline-style: solid;
    transform: scale(1.1);
  }
}

.piece.is-board-highlighted {
  outline: 3px solid var(--bsg-accent-2);
  outline-offset: 2px;
  background: var(--bsg-droptarget-hover);
}

.piece.is-board-selected {
  outline: 2px solid var(--bsg-accent);
  outline-offset: 2px;
  background: var(--bsg-selected);
  box-shadow: var(--bsg-ring);
  transform: scale(1.02);
}

.piece.is-disabled {
  background-image: repeating-linear-gradient(45deg, var(--bsg-cell), var(--bsg-cell) 5px, transparent 5px, transparent 10px);
  opacity: 0.6;
  cursor: not-allowed;
}

@media (hover: hover) {
  .piece.is-disabled:hover {
    transform: none;
  }
}

.piece.is-draggable {
  cursor: grab;
  touch-action: none;
  -webkit-user-select: none;
  user-select: none;
}

.piece.is-dragging {
  opacity: var(--bsg-dragging-opacity);
  transform: scale(var(--bsg-dragging-scale));
}

.piece-image {
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: 50%;
  display: block;
}

.piece-image-container {
  position: relative;
  width: 100%;
  height: 100%;
}

.piece-image-container .piece-token {
  width: 100%;
  height: 100%;
}

.piece-image-overlay {
  position: absolute;
  inset: 0;
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--bsg-dur-base) var(--bsg-ease);
}

.piece-image-overlay.is-loaded {
  opacity: 1;
}

.piece-sprite {
  width: 100%;
  height: 100%;
  border-radius: 50%;
}

.piece-token {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.piece-token-label {
  font-size: 12px;
  font-weight: 700;
  color: var(--bsg-ink);
  line-height: 1;
  text-align: center;
  pointer-events: none;
  user-select: none;
  overflow: hidden;
  max-width: 36px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
