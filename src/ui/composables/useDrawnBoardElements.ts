import { watch, type Ref } from 'vue';
import {
  ANCHOR_ATTRIBUTES,
  CANDIDATE_ATTRIBUTE,
  PICK_SURFACE_ATTRIBUTE,
  anchoredRefsIn,
  offeredRefsIn,
  pickSurfacesIn,
  type BoardInteraction,
} from './useBoardInteraction.js';

export function useDrawnBoardElements(
  boardInteraction: BoardInteraction | null | undefined,
  container: Ref<HTMLElement | null | undefined>,
): void {
  if (!boardInteraction) return;
  watch(container, (el, _previous, onCleanup) => {
    if (!el) return;
    const report = () => {
      boardInteraction.setDrawnElements(anchoredRefsIn(el));
      boardInteraction.setOfferedCandidates(offeredRefsIn(el));
      boardInteraction.setPickSurfaces(pickSurfacesIn(el));
    };
    const observer = new MutationObserver(report);
    observer.observe(el, { subtree: true, childList: true, attributes: true, attributeFilter: [...ANCHOR_ATTRIBUTES, CANDIDATE_ATTRIBUTE, PICK_SURFACE_ATTRIBUTE] });
    report();
    onCleanup(() => {
      observer.disconnect();
      boardInteraction.setDrawnElements([]);
      boardInteraction.setOfferedCandidates([]);
      boardInteraction.setPickSurfaces([]);
    });
  }, { immediate: true, flush: 'post' });
}
