import { hasInjectionContext, inject, provide, readonly, ref, type InjectionKey, type Ref } from 'vue';

const BOARD_ZOOM: InjectionKey<Readonly<Ref<number>>> = Symbol('boardsmith:board-zoom');

const UNZOOMED: Readonly<Ref<number>> = readonly(ref(1));

export function provideBoardZoom(zoom: Readonly<Ref<number>>): void {
  provide(BOARD_ZOOM, readonly(zoom));
}

export function injectBoardZoom(): Readonly<Ref<number>> {
  // Outside a component, Vue's inject returns undefined, not the default.
  return hasInjectionContext() ? inject(BOARD_ZOOM, UNZOOMED) : UNZOOMED;
}

export function boardZoomAt(el: Element): number {
  const zoomContainer = el.closest('.game-shell__zoom-container');
  return zoomContainer ? parseFloat(getComputedStyle(zoomContainer).getPropertyValue('--zoom-level')) : 1;
}

// Measured with the scrollbar forced on, so a scrollbar coming or going never changes the pin (#1343).
export function regionWidth(region: HTMLElement): number {
  const overflowY = region.style.overflowY;
  region.style.overflowY = 'scroll';
  const width = parseFloat(getComputedStyle(region).width) || 0;
  region.style.overflowY = overflowY;
  return width;
}

// With no reserved scrollbar gutter (Safari before 18.2, or auto), Chromium and WebKit size 100cqw as if no scrollbar were there (#1353).
export function cqwOverhang(region: HTMLElement): number {
  const probe = document.createElement('div');
  probe.style.cssText = 'position: absolute; width: 100cqw; height: 0';
  region.append(probe);
  const cqw = parseFloat(getComputedStyle(probe).width) || 0;
  probe.remove();
  return Math.max(0, cqw - regionWidth(region));
}
