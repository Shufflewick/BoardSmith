import { watch, nextTick, type Ref } from 'vue';
import type { BoardInteraction } from './useBoardInteraction.js';
import { getFocusable } from './useFocusTrap.js';

/**
 * Focus the first tab stop inside `container`. Returns whether focus landed, so
 * a caller can tell "there was nothing to focus" from "focus moved".
 */
export function focusFirstBoardTarget(container: HTMLElement | null | undefined): boolean {
  if (!container) return false;
  for (const target of getFocusable(container).filter((el) => el.tabIndex >= 0)) {
    target.focus();
    if (document.activeElement === target) return true;
  }
  return false;
}

/**
 * Wire the board container to `requestBoardFocus()`. Call once, in the component
 * that owns the board region.
 */
export function useBoardFocusHandoff(
  boardInteraction: BoardInteraction | null | undefined,
  container: Ref<HTMLElement | null | undefined>,
): void {
  if (!boardInteraction) return;

  watch(
    () => boardInteraction.boardFocusRequest,
    async (tick) => {
      if (!tick) return;
      // Two ticks: board renderers do their own candidate-aware focus on the first; this fallback runs only if they did not.
      await nextTick();
      await nextTick();
      const el = container.value;
      if (!el) return;
      if (el.contains(document.activeElement)) return;
      focusFirstBoardTarget(el);
    },
  );
}
