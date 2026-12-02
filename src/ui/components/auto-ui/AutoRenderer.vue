<script setup lang="ts">

// Must be imported before any component that uses resolveRenderer().
import './builtin-renderers.js';

import { computed, inject, onMounted, onUnmounted, provide, ref, watch } from 'vue';
import type { PresentationOverlay } from './presentation.js';
import { parseImageInfo, type ImageInfo } from '../../utils/image.js';
import { DIE_ANIMATION_CONTEXT_KEY, createDieAnimationContext } from '../dice/die3d-state.js';
import { selectArchetype } from './archetype-selector.js';
import GridBoardTemplate from './archetypes/GridBoardTemplate.vue';
import CardTemplate from './archetypes/CardTemplate.vue';
import TableauTemplate from './archetypes/TableauTemplate.vue';
import UnsupportedTopologyPanel from './archetypes/UnsupportedTopologyPanel.vue';
import { GAME_VIEW_KEY, type GameElement } from './auto-ui-helpers.js';
import { syncReducedMotionClass } from '../../composables/reducedMotion.js';
import { REQUEST_HOST_STATE_KEY } from '../../composables/requestHostState.js';
import { useAnimationEvents } from '../../composables/useAnimationEvents.js';

syncReducedMotionClass();

const props = defineProps<{
  /** The game view tree from the server */
  gameView: GameElement | null | undefined;
  /** Current player's seat */
  playerSeat: number;
  /** Per-UI presentation overlay for visual metadata (D-04) */
  presentation?: PresentationOverlay;
}>();

const dieAnimationContext = createDieAnimationContext();
provide(DIE_ANIMATION_CONTEXT_KEY, dieAnimationContext);

provide('playerSeat', props.playerSeat);
provide('presentation', computed(() => props.presentation));
provide(GAME_VIEW_KEY, computed(() => props.gameView));

// Without this claim the queue waits 3s per event for a handler, hiding the Action Panel.
useAnimationEvents()?.claimNoEvents();

function findDefaultBackImage(element: GameElement | null | undefined): ImageInfo | null {
  if (!element) return null;

  const images = element.attributes?.$images as Record<string, unknown> | undefined;
  const back = parseImageInfo(images?.back);
  if (back) return back;

  if (element.children) {
    for (const child of element.children) {
      const found = findDefaultBackImage(child);
      if (found) return found;
    }
  }

  return null;
}

const defaultBackImage = computed(() => findDefaultBackImage(props.gameView));
provide('defaultBackImage', defaultBackImage);

const topLevelChildren = computed(() => {
  if (!props.gameView) return [];
  return props.gameView.children ?? [];
});

const archetype = computed(() => selectArchetype(topLevelChildren.value));

const LOAD_TIMEOUT_MS = 8000;
const loadTimedOut = ref(false);
let loadTimer: ReturnType<typeof setTimeout> | null = null;

function armLoadTimer() {
  if (loadTimer !== null) clearTimeout(loadTimer);
  loadTimer = setTimeout(() => {
    loadTimedOut.value = true;
  }, LOAD_TIMEOUT_MS);
}

const requestHostState = inject(REQUEST_HOST_STATE_KEY, null);

function handleRetry(request: () => void) {
  loadTimedOut.value = false;
  armLoadTimer();
  request();
}

onMounted(() => {
  if (!props.gameView) armLoadTimer();
});

onUnmounted(() => {
  if (loadTimer !== null) {
    clearTimeout(loadTimer);
    loadTimer = null;
  }
});

watch(
  () => props.gameView,
  (newView) => {
    if (newView) {
      if (loadTimer !== null) {
        clearTimeout(loadTimer);
        loadTimer = null;
      }
      loadTimedOut.value = false;
    } else {
      armLoadTimer();
    }
  },
);
</script>

<template>
  <div class="auto-renderer">
    <div v-if="!gameView" class="auto-renderer-empty">
      <div class="auto-renderer-skeleton" aria-busy="true" aria-label="Loading game…">
        <span class="sr-only">Loading game…</span>
        <div class="skeleton-bar skeleton-bar--wide" aria-hidden="true"></div>
        <div class="skeleton-bar skeleton-bar--medium" aria-hidden="true"></div>
        <div class="skeleton-bar skeleton-bar--narrow" aria-hidden="true"></div>
        <div class="skeleton-bar skeleton-bar--wide" aria-hidden="true"></div>
      </div>
      <div v-if="loadTimedOut" class="auto-renderer-retry">
        <p class="auto-renderer-retry__message">Still waiting for the game host&hellip;</p>
        <button v-if="requestHostState" class="auto-renderer-retry__btn" type="button" @click="handleRetry(requestHostState)">Retry</button>
      </div>
    </div>

    <GridBoardTemplate
      v-else-if="archetype === 'grid-board'"
      :top-level-children="topLevelChildren"
    />
    <CardTemplate
      v-else-if="archetype === 'card'"
      :top-level-children="topLevelChildren"
    />
    <UnsupportedTopologyPanel
      v-else-if="archetype === 'unsupported'"
    />
    <TableauTemplate
      v-else-if="gameView"
      :top-level-children="topLevelChildren"
    />
  </div>
</template>

<style scoped src="../sr-only.css"></style>

<style scoped>
.auto-renderer {
  position: relative;
  height: 100%;
}

.auto-renderer-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 24px;
  height: 100%;
  padding: 32px;
}

.auto-renderer-skeleton {
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: 100%;
  max-width: 400px;
}

.skeleton-bar {
  height: 16px;
  border-radius: var(--bsg-r-sm);
  background: var(--bsg-field);
  animation: skeleton-pulse var(--bsg-dur-base, 1s) ease-in-out infinite;
}

.skeleton-bar--wide  { width: 100%; }
.skeleton-bar--medium { width: 72%; }
.skeleton-bar--narrow { width: 48%; }

@keyframes skeleton-pulse {
  0%,
  100% { opacity: 1; }
  50%  { opacity: 0.4; }
}

.bs-reduce-motion .skeleton-bar {
  animation: none;
}

.auto-renderer-retry {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}

.auto-renderer-retry__message {
  color: var(--bsg-ink-3);
  font-size: 14px;
  margin: 0;
}

.auto-renderer-retry__btn {
  padding: 8px 20px;
  border-radius: var(--bsg-r-sm);
  border: 1px solid var(--bsg-line);
  background: var(--bsg-surface);
  color: var(--bsg-ink);
  font-size: 14px;
  cursor: pointer;
}

@media (hover: hover) {
  .auto-renderer-retry__btn:hover {
    background: var(--bsg-field);
  }
}
</style>
