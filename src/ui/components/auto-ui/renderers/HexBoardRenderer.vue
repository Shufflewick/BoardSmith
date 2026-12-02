<script setup lang="ts">
// Safari and VoiceOver focus on SVG <g> cells is unverified; if VoiceOver cannot reach them, overlay a button per hex.

import { computed } from 'vue';
import { hexToPixel, getHexPolygonPoints, hexCoordNames, hexBounds } from '../../../composables/useHexGrid.js';
import { tryUseBoardInteraction } from '../../../composables/useBoardInteraction.js';
import ElementRenderer from './ElementRenderer.vue';
import { usePresentationEntry } from '../../../composables/usePresentationEntry.js';
import { cellCoordinateError, placedCells, useBoardCells, type GameElement } from '../auto-ui-helpers.js';

const props = defineProps<{
  element: GameElement;
}>();

const boardInteraction = tryUseBoardInteraction();

const hexSize = computed(() => (props.element.attributes?.$hexSize as number) ?? 50);
// $hexSize is an abstract viewBox unit games pick freely, so each hex is drawn at most this many pixels whatever the unit.
const NATURAL_HEX_PX = 52;
const renderScale = computed(() => NATURAL_HEX_PX / hexSize.value);
const orientation = computed(
  () => (props.element.attributes?.$hexOrientation as 'flat' | 'pointy') ?? 'pointy'
);

const coordNames = computed(() => hexCoordNames(props.element));
const qCoordName = computed(() => coordNames.value.q);
const rCoordName = computed(() => coordNames.value.r);

const coordError = computed(() => cellCoordinateError(props.element, qCoordName.value, rCoordName.value, 'Hex board'));
const coord = (cell: GameElement, name: string) => cell.attributes![name] as number;

function place(cell: GameElement) {
  const q = coord(cell, qCoordName.value);
  const r = coord(cell, rCoordName.value);
  return { q, r, ...hexToPixel(q, r, hexSize.value, orientation.value) };
}
const cellPlaces = computed(() => new Map(hexCells.value.map((cell) => [cell, place(cell)] as const)));
const placeOf = (cell: GameElement) => cellPlaces.value.get(cell) ?? place(cell);

const hexPoints = computed(() =>
  getHexPolygonPoints(hexSize.value, orientation.value)
);

const svgBounds = computed(() => hexBounds(hexCells.value.map(placeOf), hexSize.value));

const svgSize = computed(() => ({
  '--natural-width': `${svgBounds.value.width * renderScale.value}px`,
  '--hexes-across': svgBounds.value.width / (Math.sqrt(3) * hexSize.value),
}));

const viewBox = computed(
  () =>
    `${svgBounds.value.minX} ${svgBounds.value.minY} ${svgBounds.value.width} ${svgBounds.value.height}`
);

function getPieceColor(piece: GameElement, _pieceIndex: number): string {
  const player = piece.attributes?.player as { seat?: number; color?: string } | undefined;
  if (player?.color) return player.color;
  // Seats are 1-indexed: subtract 1 before the modulo, or seat tokens shift by one.
  if (player?.seat !== undefined) return `var(--bsg-seat-${((player.seat - 1) % 6) + 1})`;
  return 'var(--bsg-ink-3)';
}

function getPieceGlyph(piece: GameElement): string {
  const player = piece.attributes?.player as { seat?: number } | undefined;
  if (player?.seat !== undefined) return String(player.seat);
  return '';
}

const pieceRadius = computed(() => hexSize.value * 0.35);

const presentationEntry = usePresentationEntry(() => props.element);

const displayLabel = computed(
  () => presentationEntry.value?.label ?? props.element.name ?? props.element.className
);

const hexCells = computed(() => (coordError.value ? [] : placedCells(props.element, qCoordName.value, rCoordName.value)));

const hexCols = computed(() => {
  const cells = hexCells.value;
  if (!cells.length) return 1;
  let maxQ = -Infinity;
  let minQ = Infinity;
  for (const cell of cells) {
    const { q } = placeOf(cell);
    maxQ = Math.max(maxQ, q);
    minQ = Math.min(minQ, q);
  }
  return maxQ - minQ + 1;
});

const hexRows = computed(() => {
  const cells = hexCells.value;
  if (!cells.length) return 1;
  let maxR = -Infinity;
  let minR = Infinity;
  for (const cell of cells) {
    const { r } = placeOf(cell);
    maxR = Math.max(maxR, r);
    minR = Math.min(minR, r);
  }
  return maxR - minR + 1;
});

function hexCellAxes(cell: GameElement) {
  const { q, r } = placeOf(cell);
  return { row: r, col: q };
}

const {
  cellIdentity,
  isCellHighlighted,
  isCellSelected,
  isCellActionSelectable,
  isCellDropTarget,
  isCellDropHover,
  isCellDisabled,
  cellStateLabel,
  currentIdx,
  handleGridKeydown,
  handleGridFocusIn,
  registerCell,
  cellAttrs,
  activateCell,
} = useBoardCells(boardInteraction, hexCells, hexCellAxes, 'hex-cell');

function hexCellAriaLabel(cell: GameElement): string {
  const label = cell.name ?? `(${placeOf(cell).q},${placeOf(cell).r})`;
  const pieces = cell.children ?? [];
  const occupant = pieces.length > 0
    ? `, ${pieces.map(p => p.name ?? 'piece').join(', ')}`
    : '';
  return `${label}${occupant}, ${cellStateLabel(cell)}`;
}
</script>

<template>
  <div class="hex-board-container">
    <div class="hex-board-header">{{ displayLabel }}</div>
    <!-- focusin and keydown sit on the root: focusin bubbles where focus does not, so the roving cursor follows real focus (#190). -->
    <div v-if="coordError" class="hex-error-panel">
      <span class="hex-error-panel__text">{{ coordError }}</span>
    </div>
    <svg
      v-else
      class="hex-board-svg"
      :key="`hex-svg-${element.id}`"
      :viewBox="viewBox"
      :style="svgSize"
      preserveAspectRatio="xMidYMid meet"
      role="grid"
      :aria-label="displayLabel"
      :aria-rowcount="hexRows"
      :aria-colcount="hexCols"
      @keydown="handleGridKeydown"
      @focusin="handleGridFocusIn"
    >
      <g
        v-for="(cell, idx) in hexCells"
        :key="cell.id"
        :ref="(el) => registerCell(el as Element | null, idx)"
        v-bind="cellAttrs(cell)"
        class="hex-cell-group"
        role="gridcell"
        :tabindex="idx === currentIdx ? '0' : '-1'"
        :aria-label="hexCellAriaLabel(cell)"
        :aria-selected="isCellSelected(cell) || undefined"
        :aria-disabled="isCellDisabled(cell) || undefined"
        :transform="`translate(${placeOf(cell).x}, ${placeOf(cell).y})`"
        @click="activateCell(cell)"
      >
        <polygon
          :points="hexPoints"
          class="hex-polygon"
          :class="{
            'has-children': (cell.children?.length ?? 0) > 0,
            'action-selectable': isCellActionSelectable(cell),
            'is-board-highlighted': isCellHighlighted(cell),
            'is-board-selected': isCellSelected(cell),
            'is-drop-target': isCellDropTarget(cell),
            'is-drop-hover': isCellDropHover(cell),
            'is-disabled': isCellDisabled(cell),
          }"
        />

        <g
          v-for="(piece, pieceIndex) in (cell.children ?? [])"
          :key="piece.id"
          class="hex-piece-group"
          aria-hidden="true"
        >
          <circle
            :r="pieceRadius"
            class="hex-piece-circle"
            :style="{ fill: getPieceColor(piece, pieceIndex) }"
          />
          <text
            class="hex-piece-glyph"
            text-anchor="middle"
            dominant-baseline="middle"
          >{{ getPieceGlyph(piece) }}</text>
          <title>{{ piece.name }}</title>
        </g>

        <text
          v-if="cell.name"
          class="hex-label"
          text-anchor="middle"
          dominant-baseline="middle"
          :y="hexSize * 0.7"
        >{{ cell.name }}</text>
      </g>
    </svg>
  </div>
</template>

<style scoped>
.hex-board-container {
  background: var(--bsg-surface);
  border-radius: 12px;
  padding: 16px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  width: fit-content;
  position: relative;
  min-height: 0;
}

.hex-board-header {
  font-weight: bold;
  color: var(--bsg-ink);
  margin-bottom: 12px;
  flex: none;
}

.hex-board-svg {
  display: block;
  width: clamp(calc(var(--hexes-across) * max(24px, var(--bsg-tap-min))), 100cqw - 32px, var(--natural-width));
  height: auto;
}

.hex-cell-group {
  cursor: pointer;
}

.hex-error-panel {
  background: color-mix(in srgb, var(--bsg-danger) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--bsg-danger) 40%, transparent);
  border-radius: 8px;
  padding: 16px;
}

.hex-error-panel__text {
  color: var(--bsg-danger);
  font-size: 14px;
  font-weight: 700;
}

.hex-polygon {
  fill: var(--bsg-cell);
  stroke: var(--bsg-cell-line);
  stroke-width: 1.5;
  transition: all 0.15s ease;
}

@media (hover: hover) {
  .hex-polygon:hover {
    fill: var(--bsg-selectable);
    stroke: var(--bsg-accent);
  }
}

.hex-polygon.has-children {
  fill: var(--bsg-surface-2);
}

.hex-polygon.action-selectable {
  fill: var(--bsg-selectable);
  stroke: var(--bsg-accent);
  stroke-width: 2;
  stroke-dasharray: 4 2;
}

@media (hover: hover) {
  .hex-polygon.action-selectable:hover {
    fill: var(--bsg-droptarget-hover);
  }
}

.hex-polygon.is-board-highlighted {
  fill: var(--bsg-droptarget-hover);
  stroke: var(--bsg-accent-2);
  stroke-width: 3;
  stroke-dasharray: none;
}

.hex-polygon.is-board-selected {
  fill: var(--bsg-selected);
  stroke: var(--bsg-accent);
  stroke-width: 2.5;
}

.hex-polygon.is-drop-target {
  fill: var(--bsg-droptarget);
  stroke: var(--bsg-accent-2);
  stroke-width: 2;
  stroke-dasharray: 3 2;
}

.hex-polygon.is-drop-hover {
  fill: var(--bsg-droptarget-hover);
}

/* SVG polygons cannot take a background-image, so a dashed stroke marks disabled without relying on opacity alone. */
.hex-polygon.is-disabled {
  opacity: 0.4;
  stroke: var(--bsg-ink-3);
  stroke-width: 2;
  stroke-dasharray: 4 3;
  cursor: not-allowed;
}

@media (hover: hover) {
  .hex-polygon.is-disabled:hover {
    fill: var(--bsg-cell);
    stroke: var(--bsg-ink-3);
  }
}

.hex-piece-group {
  pointer-events: none;
}

.hex-piece-circle {
  fill: var(--bsg-ink-3);
  stroke: rgba(0, 0, 0, 0.3);
  stroke-width: 2;
  filter: drop-shadow(0 2px 4px rgba(0, 0, 0, 0.3));
  transition: transform 0.15s ease;
}

@media (hover: hover) {
  .hex-piece-group:hover .hex-piece-circle {
    transform: scale(1.05);
  }
}

.hex-piece-glyph {
  font-size: 11px;
  fill: var(--bsg-surface);
  pointer-events: none;
  font-weight: bold;
}

.hex-label {
  font-size: 12px;
  fill: var(--bsg-ink-3);
  pointer-events: none;
}
</style>
