// For content-sized boards: width 100% under GameShell's max-content zoom container never wraps, so pin to the region width.
import { ref, computed, watch, onBeforeUnmount, type Ref } from 'vue';
import { injectBoardZoom, regionWidth, cqwOverhang } from './boardRegionPin.js';

export function useBoardSize(boardEl: Ref<HTMLElement | null>) {
  const zoom = injectBoardZoom();

  const availWidth = ref(0);

  const inRegion = ref(false);

  const overhang = ref(0);

  // Capped at 100cqw: the pin is re-measured only after layout, so an old pin would overflow a narrowed region for a frame (#1336).
  const boardStyle = computed(() => {
    if (!availWidth.value) return {};
    const pin = `${availWidth.value}px`;
    const cap = overhang.value ? `calc(100cqw - ${overhang.value}px)` : '100cqw';
    return { width: inRegion.value ? `min(${pin}, ${cap})` : pin };
  });

  function measure() {
    const region = boardEl.value?.closest('.boardregion') as HTMLElement | null | undefined;
    inRegion.value = !!region;
    if (region) {
      overhang.value = cqwOverhang(region);
      availWidth.value = regionWidth(region);
      return;
    }
    const parent = boardEl.value?.parentElement;
    if (!parent) return;
    const cs = getComputedStyle(parent);
    const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    availWidth.value = Math.max(0, parent.clientWidth - padX);
  }

  let regionObserver: ResizeObserver | null = null;
  let firstFrame: number | null = null;

  function teardown() {
    if (firstFrame !== null) cancelAnimationFrame(firstFrame);
    firstFrame = null;
    regionObserver?.disconnect();
    regionObserver = null;
    window.removeEventListener('resize', measure);
  }

  watch(boardEl, (el) => {
    teardown();
    if (!el) return;
    measure();
    firstFrame = requestAnimationFrame(() => {
      firstFrame = null;
      measure();
    });

    const region = el.closest('.boardregion') as HTMLElement | null;
    if (region && typeof ResizeObserver !== 'undefined') {
      regionObserver = new ResizeObserver(measure);
      regionObserver.observe(region);
    }
    window.addEventListener('resize', measure);
  }, { immediate: true, flush: 'post' });

  onBeforeUnmount(teardown);

  return { availWidth, boardStyle, measure, zoom };
}
