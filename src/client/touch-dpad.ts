import { followTouch } from './follow-touch.js';

export type DpadDirection = 'up' | 'down' | 'left' | 'right';

/** What a pad made with `diagonals` holds: one direction, or a vertical and a horizontal one together, such as `['up', 'right']`. */
export type DpadDirections = readonly [DpadDirection] | readonly ['up' | 'down', 'left' | 'right'];

type DpadArms = 'pointed' | 'square';

interface TouchDpadLook {
  /** `'pointed'` (the default) draws arms meeting in an X at the centre; `'square'` draws four square keys around an empty centre square. */
  arms?: DpadArms;
}

export interface TouchDpadOptions extends TouchDpadLook {
  diagonals?: false;
  /** Called each time the held direction changes, with null once nothing is held. */
  onChange?(direction: DpadDirection | null): void;
}

export interface DiagonalTouchDpadOptions extends TouchDpadLook {
  /** A touch in a corner holds the two directions beside it, such as up and right. */
  diagonals: true;
  /** Called each time the held directions change, with null once nothing is held. */
  onChange?(directions: DpadDirections | null): void;
}

export interface TouchDpad<Held = DpadDirection> {
  /** The control. Put it over the game's view, a canvas included, and place and size it with its style. */
  readonly element: HTMLElement;
  /** The direction held now, or null. */
  readonly held: Held | null;
  /**
   * Read once for each input sample, such as from `startRealtime`'s `readInput`: the direction held now or, when
   * none is, a direction tapped and let go since the last read, so a tap shorter than a step still counts.
   */
  read(): Held | null;
  /**
   * Draw `direction` as the held arm from now on, in place of the pad's own touch, which it still reports through
   * `onChange` and `read()`. For a page whose input comes from more than this pad, such as a real-time game's controls,
   * so the pad shows the direction the page holds.
   */
  show(direction: Held | null): void;
  /** Let go of any held direction and take the control off the page. */
  destroy(): void;
}

const SIZE = 144;
// A touch this close to the centre, as a share of the pad's half-width, holds no direction.
const CENTRE = 0.2;
// tan(22.5 degrees): a diagonal pad splits the pad into eight equal slices.
const DIAGONAL_SLOPE = Math.tan(Math.PI / 8);
const POINTED_ARMS: Record<DpadDirection, string> = {
  up: 'M36 4h28v30L50 48 36 34z',
  down: 'M36 96h28V66L50 52 36 66z',
  left: 'M4 36v28h30l14-14-14-14z',
  right: 'M96 36v28H66L52 50l14-14z',
};
const KEY_SIZE = 30;
// Each square key's top-left corner: inset 3 so the stroke stays inside the pad, 2 clear of the centre square.
const SQUARE_KEYS: Record<DpadDirection, readonly [number, number]> = {
  up: [35, 3], down: [35, 67], left: [3, 35], right: [67, 35],
};
// One value for each way a diagonal pad can be held, so a held value compares with ===.
const ONE: Record<DpadDirection, DpadDirections> = { up: ['up'], down: ['down'], left: ['left'], right: ['right'] };
const BOTH: Record<'up' | 'down', Record<'left' | 'right', DpadDirections>> = {
  up: { left: ['up', 'left'], right: ['up', 'right'] },
  down: { left: ['down', 'left'], right: ['down', 'right'] },
};

function fourWay(dx: number, dy: number): DpadDirection {
  if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? 'right' : 'left';
  return dy > 0 ? 'down' : 'up';
}

function eightWay(dx: number, dy: number): DpadDirections {
  const vertical = dy > 0 ? 'down' : 'up';
  const horizontal = dx > 0 ? 'right' : 'left';
  if (Math.abs(dx) < DIAGONAL_SLOPE * Math.abs(dy)) return ONE[vertical];
  if (Math.abs(dy) < DIAGONAL_SLOPE * Math.abs(dx)) return ONE[horizontal];
  return BOTH[vertical][horizontal];
}

/**
 * A four-direction touch pad, or with `diagonals` an eight-direction one. It follows the one touch that starts on it,
 * so another finger can work another control, and lets go when that touch lifts or is cancelled, the page goes into
 * the background, or the control leaves the page. Games place it themselves; `handedness` says which side a player
 * wants it on.
 */
export function createTouchDpad(options?: TouchDpadOptions): TouchDpad;
export function createTouchDpad(options: DiagonalTouchDpadOptions): TouchDpad<DpadDirections>;
export function createTouchDpad(options: TouchDpadOptions | DiagonalTouchDpadOptions = {}): TouchDpad | TouchDpad<DpadDirections> {
  const shape = options.arms ?? 'pointed';
  return options.diagonals
    ? createPad(shape, eightWay, (held) => held, options.onChange)
    : createPad(shape, fourWay, (held) => [held], options.onChange);
}

function drawArm(shape: DpadArms, direction: DpadDirection): SVGElement {
  if (shape === 'pointed') {
    const arm = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    arm.setAttribute('d', POINTED_ARMS[direction]);
    return arm;
  }
  const key = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  const [x, y] = SQUARE_KEYS[direction];
  for (const [name, value] of Object.entries({ x, y, width: KEY_SIZE, height: KEY_SIZE, rx: 4 })) {
    key.setAttribute(name, String(value));
  }
  return key;
}

function createPad<Held>(
  shape: DpadArms,
  heldAt: (dx: number, dy: number) => Held,
  arms: (held: Held) => readonly DpadDirection[],
  onChange: ((held: Held | null) => void) | undefined,
): TouchDpad<Held> {
  const element = document.createElement('div');
  element.className = 'bs-touch-dpad';
  Object.assign(element.style, { width: `${SIZE}px`, height: `${SIZE}px` });
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('width', '100%');
  svg.setAttribute('height', '100%');
  const drawnArms = new Map<DpadDirection, SVGElement>();
  for (const direction of ['up', 'down', 'left', 'right'] as const) {
    const arm = drawArm(shape, direction);
    arm.style.stroke = 'var(--bs-dpad-stroke, rgba(0, 0, 0, 0.45))';
    arm.style.strokeWidth = '2';
    arm.dataset.direction = direction;
    drawnArms.set(direction, arm);
    svg.append(arm);
  }
  element.append(svg);

  let held: Held | null = null;
  let tapped: Held | null = null;
  let shown: Held | null | undefined;

  function paint(): void {
    const lit = shown === undefined ? held : shown;
    const litArms = lit === null ? [] : arms(lit);
    for (const [direction, arm] of drawnArms) {
      arm.style.fill = litArms.includes(direction)
        ? 'var(--bs-dpad-held, rgba(255, 255, 255, 0.85))'
        : 'var(--bs-dpad-fill, rgba(255, 255, 255, 0.35))';
    }
  }

  function hold(next: Held | null): void {
    if (next === held) return;
    held = next;
    if (next !== null) tapped = next;
    paint();
    onChange?.(next);
  }

  function heldAtPoint(x: number, y: number): Held | null {
    const rect = element.getBoundingClientRect();
    const dx = x - (rect.left + rect.width / 2);
    const dy = y - (rect.top + rect.height / 2);
    if (Math.hypot(dx, dy) < (CENTRE * Math.min(rect.width, rect.height)) / 2) return null;
    return heldAt(dx, dy);
  }

  const touch = followTouch(element, {
    touch: (event) => hold(heldAtPoint(event.clientX, event.clientY)),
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
      const value = held ?? tapped;
      tapped = null;
      return value;
    },
    show(value) {
      shown = value;
      paint();
    },
    destroy: touch.destroy,
  };
}
