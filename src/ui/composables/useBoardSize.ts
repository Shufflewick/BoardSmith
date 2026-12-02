// For content-sized boards: width 100% under GameShell's max-content zoom container never wraps, so pin to the region width.
import { ref, computed, watch, onBeforeUnmount, type Ref } from 'vue';
import { injectBoardZoom, regionWidth, cqwOverhang } from './boardRegionPin.js';

export function useBoardSize(boardEl: Ref<HTMLElement | null>) {
  /** The zoom GameShell's magnifier applies to the board, 1 outside a shell.
   *  The region is not zoomed and the board is, so a board fitting itself to
   *  the region divides region pixels by this. Watch it to re-fit: a zoom
   *  change resizes nothing a ResizeObserver sees. */
  const zoom = injectBoardZoom();

  /** Width available to the board, in CSS pixels: the region's content box
   *  with its vertical scrollbar showing, whether or not it shows (#1343), or
   *  the parent's client box less padding outside a region. 0 until measured. */
  const availWidth = ref(0);

  const inRegion = ref(false);

  const overhang = ref(0);

  /** Bind to the board root. Empty until measured, so the board keeps its
   *  natural size for the first paint rather than flashing at width 0. In a
   *  region the pin is capped at `100cqw`, the region's content box at layout
   *  time: the pin is re-measured only after layout, and a pin from before the
   *  region narrowed would otherwise overflow it sideways for a frame (#1336).
   *  Less the scrollbar `100cqw` leaves out where the region has no gutter (#1353). */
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
