import { computed, inject, type ComputedRef } from 'vue';
import { resolvePresentation, type PresentationOverlay } from '../components/auto-ui/presentation.js';
import { GAME_CONTEXT_KEYS } from './useGameContext.js';

export function usePresentationEntry(element: () => Parameters<typeof resolvePresentation>[0]) {
  const overlay = inject(GAME_CONTEXT_KEYS.presentation, undefined) as ComputedRef<PresentationOverlay | undefined> | undefined;
  return computed(() => resolvePresentation(element(), overlay?.value));
}
