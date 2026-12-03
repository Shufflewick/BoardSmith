export interface TouchHandlers {
  /** The touch that started on the control, at its start and at each move while the control is on the page. */
  touch(event: PointerEvent): void;
  /** The touch lifted (`true`), or ended some other way (`false`): cancelled, the page hidden, the control gone. */
  end(lifted: boolean): void;
}

export interface FollowedTouch {
  /** Whether the control is on the page; ends the touch when it is not, since a browser sends no event for that. */
  onPage(): boolean;
  /** End any touch and take the control off the page. */
  destroy(): void;
}

/**
 * Makes `element` a touch control that follows the one touch that starts on it, so another finger can work another
 * control, and keeps its gestures from scrolling, zooming or opening a menu.
 */
export function followTouch(element: HTMLElement, handlers: TouchHandlers): FollowedTouch {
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
  element.addEventListener('contextmenu', (event) => event.preventDefault());

  return {
    onPage,
    destroy() {
      stop(false);
      element.remove();
    },
  };
}
