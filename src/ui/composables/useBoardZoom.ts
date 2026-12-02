// The region is touch-action none because iOS will not let a page turn its own pinch off, so pinch and pan are handled here.
import { nextTick, ref, watch, type Ref } from 'vue';
import { provideBoardZoom } from './boardRegionPin.js';
import { DRAG_THRESHOLD } from './pointerDrag.js';

export const ZOOM_MIN = 1;
export const ZOOM_MAX = 2;

export interface BoardZoomElements {
  regionEl: Readonly<Ref<HTMLElement | null>>;
  boardEl: Readonly<Ref<HTMLElement | null>>;
}

export function useBoardZoom({ regionEl, boardEl }: BoardZoomElements) {
  const zoomLevel = ref(1);
  provideBoardZoom(zoomLevel);

  function setZoom(value: number) {
    zoomLevel.value = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value));
  }

  function resetZoom() {
    zoomLevel.value = 1;
  }

  watch(regionEl, (region, _previous, onCleanup) => {
    if (!region) return;
    const win = region.ownerDocument.defaultView!;
    const fingers = new Map<number, { x: number; y: number }>();
    const theirs = new Set<number>();
    let start: { x: number; y: number; spread: number; zoom: number; left: number; top: number; cornerX: number; cornerY: number } | null = null;
    let moved = false;
    // The browser may still send a click for a finished pan; it is the pan's, not a choice.
    let swallowClick = false;

    const span = () => {
      const [a, b = a] = [...fingers.values()];
      return { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2, spread: Math.hypot(a!.x - b!.x, a!.y - b!.y) };
    };
    const begin = () => {
      const corner = boardEl.value?.getBoundingClientRect() ?? { left: 0, top: 0 };
      start = fingers.size ? { ...span(), zoom: zoomLevel.value, left: region.scrollLeft, top: region.scrollTop, cornerX: corner.left, cornerY: corner.top } : null;
    };
    const handlesItsOwnTouch = (target: EventTarget | null) => {
      for (let el = target instanceof Element ? target : null; el && el !== region; el = el.parentElement) {
        if (el.matches('input, textarea, select, [contenteditable]') || win.getComputedStyle(el).touchAction !== 'auto') return true;
      }
      return false;
    };

    const down = (e: PointerEvent) => {
      swallowClick = false;
      if (e.pointerType === 'mouse') return;
      if (handlesItsOwnTouch(e.target)) {
        theirs.add(e.pointerId);
        fingers.clear();
        start = null;
        return;
      }
      if (theirs.size || fingers.size === 2) return;
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      begin();
    };
    const move = (e: PointerEvent) => {
      if (!fingers.has(e.pointerId) || !start) return;
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const now = span();
      if (!moved && fingers.size === 1 && Math.hypot(now.x - start.x, now.y - start.y) < DRAG_THRESHOLD) return;
      moved = true;
      const from = start;
      if (fingers.size === 2 && from.spread > 0) setZoom(from.zoom * (now.spread / from.spread));
      const ratio = zoomLevel.value / from.zoom;
      void nextTick(() => region.scrollTo(
        from.left + (from.x - from.cornerX) * ratio + from.cornerX - now.x,
        from.top + (from.y - from.cornerY) * ratio + from.cornerY - now.y,
      ));
    };
    const up = (e: PointerEvent) => {
      theirs.delete(e.pointerId);
      if (!fingers.delete(e.pointerId)) return;
      if (fingers.size === 0) {
        swallowClick = moved;
        moved = false;
      }
      begin();
    };
    const click = (e: MouseEvent) => {
      if (!swallowClick) return;
      swallowClick = false;
      e.stopPropagation();
      e.preventDefault();
    };

    // A finger can lift anywhere, even off the region, so the window hears every move and release.
    region.addEventListener('pointerdown', down);
    win.addEventListener('pointermove', move);
    win.addEventListener('pointerup', up);
    win.addEventListener('pointercancel', up);
    region.addEventListener('click', click, { capture: true });
    onCleanup(() => {
      region.removeEventListener('pointerdown', down);
      win.removeEventListener('pointermove', move);
      win.removeEventListener('pointerup', up);
      win.removeEventListener('pointercancel', up);
      region.removeEventListener('click', click, { capture: true });
    });
  }, { flush: 'post', immediate: true });

  return { zoomLevel, setZoom, resetZoom };
}
