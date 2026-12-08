interface TouchHandlers {
  touch(event: PointerEvent): void;
  end(lifted: boolean): void;
}

// Follows the one touch that starts on the control, so another finger can work another control.
export function followTouch(element: HTMLElement, handlers: TouchHandlers): { onPage(): boolean; destroy(): void } {
  // Players at a keyboard use the game's keys, so touch controls are left out of the accessibility tree.
  element.setAttribute('aria-hidden', 'true');
  Object.assign(element.style, {
    touchAction: 'none',
    userSelect: 'none',
    webkitUserSelect: 'none',
    webkitTouchCallout: 'none',
  });

  let pointer: number | null = null;

  function follow(event: PointerEvent): void {
    if (event.pointerId === pointer && onPage()) handlers.touch(event);
  }
  function lift(event: PointerEvent): void {
    if (event.pointerId === pointer) stop(true);
  }
  function cancel(event: PointerEvent): void {
    if (event.pointerId === pointer) stop(false);
  }
  function hidden(): void {
    if (document.visibilityState === 'hidden') stop(false);
  }

  function stop(lifted: boolean): void {
    pointer = null;
    window.removeEventListener('pointermove', follow);
    window.removeEventListener('pointerup', lift);
    window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('lostpointercapture', cancel);
    document.removeEventListener('visibilitychange', hidden);
    handlers.end(lifted);
  }

  // A browser sends no event when the control leaves the page, so each look at it checks.
  function onPage(): boolean {
    if (!element.isConnected) stop(false);
    return element.isConnected;
  }

  element.addEventListener('pointerdown', (event) => {
    if (pointer !== null || event.button !== 0) return;
    event.preventDefault();
    element.setPointerCapture(event.pointerId);
    pointer = event.pointerId;
    window.addEventListener('pointermove', follow);
    window.addEventListener('pointerup', lift);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('lostpointercapture', cancel);
    document.addEventListener('visibilitychange', hidden);
    follow(event);
  });
  // Safari can double-tap zoom an overlay even with touch-action: none.
  element.addEventListener('touchend', (event) => event.preventDefault(), { passive: false });
  element.addEventListener('contextmenu', (event) => event.preventDefault());

  return {
    onPage,
    destroy() {
      stop(false);
      element.remove();
    },
  };
}
