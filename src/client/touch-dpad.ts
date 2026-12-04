import { followTouch } from './follow-touch.js';

export type DpadDirection = 'up' | 'down' | 'left' | 'right';

export interface TouchDpadOptions {
  /** Called each time the held direction changes, with null once nothing is held. */
  onChange?(direction: DpadDirection | null): void;
}

export interface TouchDpad {
  /** The control. Put it over the game's view, a canvas included, and place and size it with its style. */
  readonly element: HTMLElement;
  /** The direction held now, or null. */
  readonly held: DpadDirection | null;
  /**
   * Read once for each input sample, such as from `startRealtime`'s `readInput`: the direction held now or, when
   * none is, a direction tapped and let go since the last read, so a tap shorter than a step still counts.
   */
  read(): DpadDirection | null;
  /**
   * Draw `direction` as the held arm from now on, in place of the pad's own touch, which it still reports through
   * `onChange` and `read()`. For a page whose input comes from more than this pad, such as RealtimeShell's controls,
   * so the pad shows the direction the page holds.
   */
  show(direction: DpadDirection | null): void;
  /** Let go of any held direction and take the control off the page. */
  destroy(): void;
}

const SIZE = 144;
// A touch this close to the centre, as a share of the pad's half-width, holds no direction.
const CENTRE = 0.2;
const ARMS: Record<DpadDirection, string> = {
  up: 'M36 4h28v30L50 48 36 34z',
  down: 'M36 96h28V66L50 52 36 66z',
  left: 'M4 36v28h30l14-14-14-14z',
  right: 'M96 36v28H66L52 50l14-14z',
};

function directionAt(rect: DOMRect, x: number, y: number): DpadDirection | null {
  const dx = x - (rect.left + rect.width / 2);
  const dy = y - (rect.top + rect.height / 2);
  if (Math.hypot(dx, dy) < (CENTRE * Math.min(rect.width, rect.height)) / 2) return null;
  if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? 'right' : 'left';
  return dy > 0 ? 'down' : 'up';
}

/**
 * A four-direction touch pad. It follows the one touch that starts on it, so another finger can work another
 * control, and lets go when that touch lifts or is cancelled, the page goes into the background, or the control
 * leaves the page. Games place it themselves; `handedness` says which side a player wants it on.
 */
export function createTouchDpad(options: TouchDpadOptions = {}): TouchDpad {
  const element = document.createElement('div');
  element.className = 'bs-touch-dpad';
  Object.assign(element.style, { width: `${SIZE}px`, height: `${SIZE}px` });
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('width', '100%');
  svg.setAttribute('height', '100%');
  const arms = new Map<DpadDirection, SVGPathElement>();
  for (const [direction, d] of Object.entries(ARMS) as [DpadDirection, string][]) {
    const arm = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    arm.setAttribute('d', d);
    arm.style.stroke = 'var(--bs-dpad-stroke, rgba(0, 0, 0, 0.45))';
    arm.style.strokeWidth = '2';
    arm.dataset.direction = direction;
    arms.set(direction, arm);
    svg.append(arm);
  }
  element.append(svg);

  let held: DpadDirection | null = null;
  let tapped: DpadDirection | null = null;
  let shown: DpadDirection | null | undefined;

  function paint(): void {
    const lit = shown === undefined ? held : shown;
    for (const [direction, arm] of arms) {
      arm.style.fill = direction === lit
        ? 'var(--bs-dpad-held, rgba(255, 255, 255, 0.85))'
        : 'var(--bs-dpad-fill, rgba(255, 255, 255, 0.35))';
    }
  }

  function hold(direction: DpadDirection | null): void {
    if (direction === held) return;
    held = direction;
    if (direction) tapped = direction;
    paint();
    options.onChange?.(direction);
  }

  const touch = followTouch(element, {
    touch: (event) => hold(directionAt(element.getBoundingClientRect(), event.clientX, event.clientY)),
    end(lifted) {
      // A touch that ended other than by lifting leaves no tap, even for a read from onChange.
      if (!lifted) tapped = null;
      hold(null);
    },
  });
  paint();

  return {
    element,
    get held() {
      touch.onPage();
      return held;
    },
    read() {
      touch.onPage();
      const direction = held ?? tapped;
      tapped = null;
      return direction;
    },
    show(direction) {
      shown = direction;
      paint();
    },
    destroy: touch.destroy,
  };
}
