<script setup lang="ts">

import { ref, computed, inject, type Ref } from 'vue';
import type { HeatmapEntry } from '../../../session/types.js';
import { buildSelector, NOTHING_TO_SHOW } from './overlay-utils.js';
import { GAME_CONTEXT_KEYS } from '../../composables/useGameContext.js';
import { useOverlayTracking } from '../../composables/useOverlayTracking.js';
import { syncReducedMotionClass } from '../../composables/reducedMotion.js';

syncReducedMotionClass();

const gameState = inject(GAME_CONTEXT_KEYS.gameState, undefined) as
  | Ref<{ state: { heatmap?: { visible: boolean; entries: HeatmapEntry[] } } } | null>
  | undefined;

const entries = computed<readonly HeatmapEntry[]>(
  () =>
    gameState?.value?.state?.heatmap?.visible
      ? (gameState.value.state.heatmap.entries ?? NOTHING_TO_SHOW)
      : NOTHING_TO_SHOW,
);

const hasContent = computed(() => entries.value.length > 0);

interface ResolvedChip {
  entry: HeatmapEntry;
  cx: number;
  cy: number;
  size: number;
}

const overlayRoot = ref<HTMLElement | null>(null);
const resolvedChips = ref<ResolvedChip[]>([]);

function measure() {
  const chips: ResolvedChip[] = [];
  for (const entry of entries.value) {
    const selector = buildSelector({ kind: 'element', ref: entry.cellRef });
    if (!selector) continue;
    const el = document.querySelector(selector);
    if (!el) continue;
    const rect = el.getBoundingClientRect();
    const size = Math.max(24, Math.min(Math.floor(Math.min(rect.width, rect.height) * 0.68), 52));
    chips.push({
      entry,
      cx: rect.left + rect.width / 2,
      cy: rect.top + rect.height / 2,
      size,
    });
  }
  resolvedChips.value = chips;
}

function chipIntensity(normalizedValue: number): number {
  return 15 + Math.round(normalizedValue * 70);
}

function chipBackground(normalizedValue: number): string {
  const pct = chipIntensity(normalizedValue);
  return `color-mix(in srgb, var(--bsg-accent) ${pct}%, transparent)`;
}

function chipBorder(entry: HeatmapEntry): string {
  if (entry.isBest) {
    return '2px solid var(--bsg-accent)';
  }
  const pct = chipIntensity(entry.normalizedValue) + 15;
  return `1px solid color-mix(in srgb, var(--bsg-accent) ${pct}%, transparent)`;
}

function chipTextColor(normalizedValue: number): string {
  return chipIntensity(normalizedValue) >= 55
    ? 'var(--bsg-accent-ink)'
    : 'var(--bsg-ink)';
}

function chipBadge(normalizedValue: number): string {
  return `${Math.round(normalizedValue * 100)}%`;
}

function chipStyle(chip: ResolvedChip): Record<string, string> {
  const { entry, cx, cy, size } = chip;
  return {
    position: 'absolute',
    left: `${cx}px`,
    top: `${cy}px`,
    transform: 'translate(-50%, -50%)',
    width: `${size}px`,
    height: `${size}px`,
    background: chipBackground(entry.normalizedValue),
    border: chipBorder(entry),
    color: chipTextColor(entry.normalizedValue),
    borderRadius: 'var(--bsg-r-pill)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontFamily: 'var(--bsg-font)',
    fontSize: 'var(--bsg-text-xs)',
    fontWeight: '600',
    lineHeight: 'var(--bsg-line-tight)',
    pointerEvents: 'none',
    animation: 'bsg-chip-in var(--bsg-dur-base) var(--bsg-ease) both',
  };
}

useOverlayTracking({
  root: overlayRoot,
  content: entries,
  targetOf: (entry) => ({ kind: 'element', ref: entry.cellRef }),
  measure,
});
</script>

<template>
  <Teleport to="body">
    <div
      v-if="hasContent"
      ref="overlayRoot"
      class="bsg-heatmap-overlay"
    >
      <div
        v-for="(chip, i) in resolvedChips"
        :key="i"
        :style="chipStyle(chip)"
        aria-hidden="true"
      >{{ chipBadge(chip.entry.normalizedValue) }}</div>
    </div>
  </Teleport>
</template>

<style scoped>
.bsg-heatmap-overlay {
  /* Teleported out of the shell root, so it does not inherit the shell's font (#451). */
  font-family: var(--bsg-font);
  position: fixed;
  inset: 0;
  z-index: 15;
  pointer-events: none;
  overflow: visible;
}

@keyframes bsg-chip-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

.bs-reduce-motion .bsg-heatmap-overlay > * {
  animation: none !important;
}
</style>
