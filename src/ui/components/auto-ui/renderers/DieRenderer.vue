<script lang="ts">
// Module scope, not setup: the missing-dice warning fires once per page load, not per die or remount.
let warnedNoDiceSupport = false;
</script>

<script setup lang="ts">
// Die3D comes from the die registry, never an import, so games without dice do not ship three.js (#590).

import { computed } from 'vue';
import { ADD_DICE_SUPPORT_ADVICE, getDiePreviewComponent } from '../../dice/die-preview-registry.js';
import { dieAriaLabel } from '../../dice/die-label.js';
import { useElementBoardState } from '../../../composables/useElementBoardState.js';
import { useSelectable } from '../../../composables/useSelectable.js';
import type { GameElement } from '../auto-ui-helpers.js';

const props = defineProps<{
  element: GameElement;
}>();

const Die3D = getDiePreviewComponent();

if (import.meta.env.DEV && !Die3D && !warnedNoDiceSupport) {
  warnedNoDiceSupport = true;
  console.warn(
    `The auto-UI found a die (${props.element.name || props.element.className}) but this bundle has no ` +
      `dice support, so only its label is drawn. If the auto-UI draws your dice in play, ${ADD_DICE_SUPPORT_ADVICE}`,
  );
}

const {
  boardInteraction,
  identity: elementIdentity,
  isHighlighted: isBoardHighlighted,
  isSelected: isBoardSelected,
  isActionSelectable,
  isDisabled,
} = useElementBoardState(() => props.element);

const { onActivate: onClick, onKeydown, attrs: selectableAttrs } = useSelectable(
  elementIdentity,
  boardInteraction,
  isActionSelectable,
  isDisabled,
  'die',
);

const dieProps = computed(() => {
  const attrs = props.element.attributes ?? {};
  return {
    sides: ((attrs.sides as number) ?? 6) as 4 | 6 | 8 | 10 | 12 | 20,
    value: (attrs.value as number) ?? 0,
    color: attrs.color as string | undefined,
    rollCount: (attrs.rollCount as number) ?? 0,
    faceLabels: attrs.faceLabels as string[] | undefined,
    faceImages: attrs.faceImages as string[] | undefined,
  };
});

const displayLabel = computed(() => props.element.name || props.element.className);

const ariaLabel = computed(() => {
  const { sides, value, faceLabels } = dieProps.value;
  const base = `${displayLabel.value}, ${dieAriaLabel(sides, value, faceLabels)}`;
  if (isDisabled.value) return `${base}, unavailable`;
  if (isBoardSelected.value) return `${base}, selected`;
  if (isActionSelectable.value) return `${base}, selectable`;
  return base;
});
</script>

<template>
  <div
    v-bind="selectableAttrs"
    :aria-label="ariaLabel"
    :aria-pressed="isBoardSelected || undefined"
    :aria-disabled="isDisabled || undefined"
    class="die-container"
    :class="{
      'action-selectable': isActionSelectable,
      'is-board-highlighted': isBoardHighlighted,
      'is-board-selected': isBoardSelected,
      'is-disabled': isDisabled,
    }"
    :data-animatable="true"
    :data-die-preview="JSON.stringify(dieProps)"
    @click="onClick"
    @keydown="onKeydown"
  >
    <component
      :is="Die3D"
      v-if="Die3D"
      :sides="dieProps.sides"
      :value="dieProps.value"
      :color="dieProps.color"
      :roll-count="dieProps.rollCount"
      :die-id="element.id"
      :face-labels="dieProps.faceLabels"
      :face-images="dieProps.faceImages"
      :size="60"
    />
    <span class="die-label">{{ displayLabel }}</span>
  </div>
</template>

<style scoped>
.die-container {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 8px;
  border-radius: var(--bsg-r-sm);
  transition: all var(--bsg-dur-base) var(--bsg-ease);
}

.die-container.action-selectable {
  cursor: pointer;
  background: var(--bsg-selectable);
  outline: 2px dashed var(--bsg-accent);
  outline-offset: 2px;
}

@media (hover: hover) {
  .die-container.action-selectable:hover {
    background: var(--bsg-selectable);
    outline-style: solid;
    transform: scale(1.05);
  }
}

.die-container.is-board-highlighted {
  outline: 3px solid var(--bsg-accent-2);
  outline-offset: 2px;
  background: var(--bsg-droptarget-hover);
}

.die-container.is-board-selected {
  background: var(--bsg-selected);
  outline: 2px solid var(--bsg-accent);
  outline-offset: 2px;
  box-shadow: var(--bsg-ring);
}

.die-container.is-board-selected .die-label {
  color: var(--bsg-accent-ink);
}

.die-container.is-disabled {
  background-image: repeating-linear-gradient(45deg, var(--bsg-cell), var(--bsg-cell) 5px, transparent 5px, transparent 10px);
  opacity: 0.6;
  cursor: not-allowed;
}

@media (hover: hover) {
  .die-container.is-disabled:hover {
    transform: none;
  }
}

.die-label {
  font-size: 0.75rem;
  color: var(--bsg-ink-2);
  text-transform: uppercase;
}
</style>
