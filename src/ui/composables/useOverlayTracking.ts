import { onMounted, onUnmounted, watch, nextTick, type Ref } from 'vue';
import type { AnnotationTarget } from '../../engine/tutorial/types.js';
import { findAnchor } from '../components/helpers/overlay-utils.js';

export function useOverlayTracking<T>(options: {
  root: Ref<HTMLElement | null>;
  content: Ref<readonly T[]>;
  targetOf: (item: T) => AnnotationTarget | undefined;
  measure: (boardRect: DOMRect | null) => void;
}): void {
  const { root, content, targetOf, measure } = options;

  let resizeObserver: ResizeObserver | null = null;
  let scrollRegion: Element | null = null;

  // With Teleport the root sits in <body>, so closest() finds nothing and the document query does.
  const boardRegion = (): Element | null =>
    root.value?.closest('.boardregion') ?? document.querySelector('.boardregion');

  function remeasure() {
    measure(content.value.length > 0 ? (boardRegion()?.getBoundingClientRect() ?? null) : null);
  }

  function onChange() {
    void nextTick(remeasure);
  }

  function stop() {
    resizeObserver?.disconnect();
    resizeObserver = null;
    scrollRegion?.removeEventListener('scroll', onChange);
    scrollRegion = null;
  }

  function rebuildObservers() {
    stop();
    if (!root.value) return;

    resizeObserver = new ResizeObserver(onChange);
    const observed = new Set<Element>([root.value]);
    for (const item of content.value) {
      const target = targetOf(item);
      const el = target ? findAnchor(target) : null;
      if (el) observed.add(el);
    }
    const region = boardRegion();
    if (region) {
      observed.add(region);
      region.addEventListener('scroll', onChange, { passive: true });
      scrollRegion = region;
    }
    for (const el of observed) resizeObserver.observe(el);
  }

  function refresh() {
    remeasure();
    rebuildObservers();
  }

  watch(content, () => void nextTick(refresh), { immediate: true });
  onMounted(refresh);
  onUnmounted(stop);
}
