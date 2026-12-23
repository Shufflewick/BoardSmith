// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createTouchDpad, type DpadDirection, type DpadDirections, type TouchDpad } from './touch-dpad.js';

const mounted: Array<{ destroy(): void }> = [];

// The pad spans 0..100 on both axes, centred on (50, 50).
function mount(): { pad: TouchDpad; changes: (DpadDirection | null)[] } {
  const changes: (DpadDirection | null)[] = [];
  const pad = createTouchDpad({ onChange: (direction) => changes.push(direction) });
  pad.element.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
  document.body.append(pad.element);
  mounted.push(pad);
  return { pad, changes };
}

function mountDiagonal(): { pad: TouchDpad<DpadDirections>; changes: (DpadDirections | null)[] } {
  const changes: (DpadDirections | null)[] = [];
  const pad = createTouchDpad({ diagonals: true, onChange: (directions) => changes.push(directions) });
  pad.element.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
  document.body.append(pad.element);
  mounted.push(pad);
  return { pad, changes };
}

const arm = (pad: TouchDpad, direction: DpadDirection) => pad.element.querySelector<SVGElement>(`[data-direction="${direction}"]`)!;

const litArms = (element: HTMLElement) => [...element.querySelectorAll<SVGElement>('[data-direction]')]
  .filter((arm) => arm.style.fill.includes('--bs-dpad-held')).map((arm) => arm.dataset.direction);

function finger(type: string, target: EventTarget, id: number, x: number, y: number): PointerEvent {
  const event = new PointerEvent(type, {
    bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', button: 0, clientX: x, clientY: y,
  });
  target.dispatchEvent(event);
  return event;
}

// A browser sends a touch's own events alongside its pointer events; jsdom has no Touch, so the touch is a plain record.
function touch(type: 'touchstart' | 'touchend' | 'touchcancel', target: EventTarget, identifier: number): void {
  const event = new TouchEvent(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'changedTouches', { value: [{ identifier, target }] });
  target.dispatchEvent(event);
}

// jsdom has no pointer capture; a browser's lost capture is dispatched by hand where a test needs it.
beforeAll(() => {
  HTMLElement.prototype.setPointerCapture = () => {};
});

afterEach(() => {
  mounted.splice(0).forEach((pad) => pad.destroy());
});

describe('createTouchDpad (#1901)', () => {
  it('holds the direction the touch presses, and lets go when it lifts', () => {
    const { pad, changes } = mount();
    finger('pointerdown', pad.element, 1, 50, 10);
    expect(pad.held).toBe('up');
    expect(pad.read()).toBe('up');
    finger('pointerup', window, 1, 50, 10);
    expect(pad.held).toBeNull();
    expect(changes).toEqual(['up', null]);
  });

  it('changes direction as the touch slides across the pad, and past its edge', () => {
    const { pad, changes } = mount();
    finger('pointerdown', pad.element, 1, 90, 50);
    finger('pointermove', window, 1, 50, 95);
    finger('pointermove', window, 1, -40, 60);
    expect(changes).toEqual(['right', 'down', 'left']);
  });

  it('holds nothing while the touch rests in the centre', () => {
    const { pad, changes } = mount();
    finger('pointerdown', pad.element, 1, 52, 48);
    expect(pad.held).toBeNull();
    finger('pointermove', window, 1, 50, 90);
    expect(changes).toEqual(['down']);
  });

  it('reports a tap that starts and ends between two reads once, at the next read', () => {
    const { pad } = mount();
    expect(pad.read()).toBeNull();
    finger('pointerdown', pad.element, 1, 10, 50);
    finger('pointerup', window, 1, 10, 50);
    expect(pad.held).toBeNull();
    expect(pad.read()).toBe('left');
    expect(pad.read()).toBeNull();
  });

  it('follows only the touch that started on it, so a second finger can work another control', () => {
    const { pad, changes } = mount();
    const button = document.body.appendChild(document.createElement('button'));
    finger('pointerdown', pad.element, 1, 90, 50);
    finger('pointerdown', button, 2, 400, 400);
    finger('pointermove', window, 2, 50, 95);
    finger('pointerup', window, 2, 400, 400);
    finger('pointerdown', pad.element, 3, 50, 95);
    expect(pad.held).toBe('right');
    expect(changes).toEqual(['right']);
    button.remove();
  });

  it('lets go, and forgets a tap, when the touch is cancelled', () => {
    const { pad } = mount();
    finger('pointerdown', pad.element, 1, 50, 10);
    finger('pointercancel', window, 1, 50, 10);
    expect(pad.held).toBeNull();
    expect(pad.read()).toBeNull();
  });

  it('lets go when the game goes into the background', () => {
    const { pad, changes } = mount();
    finger('pointerdown', pad.element, 1, 50, 10);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    try {
      document.dispatchEvent(new Event('visibilitychange'));
    } finally {
      delete (document as { visibilityState?: unknown }).visibilityState;
    }
    expect(pad.read()).toBeNull();
    expect(changes).toEqual(['up', null]);
  });

  it('lets go when it is destroyed, and leaves the page', () => {
    const { pad, changes } = mount();
    finger('pointerdown', pad.element, 1, 50, 10);
    pad.destroy();
    expect(pad.element.isConnected).toBe(false);
    expect(pad.read()).toBeNull();
    finger('pointermove', window, 1, 90, 50);
    expect(changes).toEqual(['up', null]);
  });

  it('lets go when it is taken off the page some other way, at the next read', () => {
    const { pad, changes } = mount();
    finger('pointerdown', pad.element, 1, 50, 10);
    pad.element.remove();
    expect(pad.read()).toBeNull();
    expect(changes).toEqual(['up', null]);
  });

  it('lets go when it is taken off the page some other way, at the next move or look at what is held', () => {
    const moved = mount();
    finger('pointerdown', moved.pad.element, 1, 50, 10);
    moved.pad.element.remove();
    finger('pointermove', window, 1, 10, 50);
    expect(moved.changes).toEqual(['up', null]);

    const looked = mount();
    finger('pointerdown', looked.pad.element, 2, 50, 10);
    looked.pad.element.remove();
    expect(looked.pad.held).toBeNull();
    expect(looked.changes).toEqual(['up', null]);
  });

  it('lets go, and takes the next touch, when it loses the touch it captured', () => {
    const { pad } = mount();
    finger('pointerdown', pad.element, 1, 50, 10);
    finger('lostpointercapture', pad.element, 1, 50, 10);
    expect(pad.read()).toBeNull();
    finger('pointerdown', pad.element, 2, 90, 50);
    expect(pad.held).toBe('right');
  });

  it('lets go, keeping a quick tap, and takes the next touch, when its touch ends with no pointerup (#2159)', () => {
    const { pad, changes } = mount();
    finger('pointerdown', arm(pad, 'down'), 1, 50, 95);
    touch('touchstart', arm(pad, 'down'), 7);
    touch('touchend', arm(pad, 'down'), 7);
    expect(pad.held).toBeNull();
    expect(pad.read()).toBe('down');
    finger('pointerdown', arm(pad, 'up'), 2, 50, 10);
    expect(pad.held).toBe('up');
    expect(changes).toEqual(['down', null, 'up']);
  });

  it('lets go, and forgets a tap, when its touch is cancelled with no pointercancel (#2159)', () => {
    const { pad } = mount();
    finger('pointerdown', arm(pad, 'down'), 1, 50, 95);
    touch('touchstart', arm(pad, 'down'), 7);
    touch('touchcancel', arm(pad, 'down'), 7);
    expect(pad.read()).toBeNull();
  });

  it('holds when another finger on it lifts, and lets go when its own touch ends with no pointerup (#2159)', () => {
    const { pad } = mount();
    finger('pointerdown', arm(pad, 'down'), 1, 50, 95);
    touch('touchstart', arm(pad, 'down'), 7);
    finger('pointerdown', arm(pad, 'up'), 2, 50, 10);
    touch('touchstart', arm(pad, 'up'), 8);
    touch('touchend', arm(pad, 'up'), 8);
    expect(pad.held).toBe('down');
    touch('touchend', arm(pad, 'down'), 7);
    expect(pad.held).toBeNull();
  });

  it('holds what the mouse presses while a finger taps it (#2159)', () => {
    const { pad } = mount();
    pad.element.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', button: 0, clientX: 50, clientY: 95,
    }));
    finger('pointerdown', arm(pad, 'up'), 2, 50, 10);
    touch('touchstart', arm(pad, 'up'), 7);
    touch('touchend', arm(pad, 'up'), 7);
    expect(pad.held).toBe('down');
  });

  it('keeps its gestures from scrolling, zooming or opening a menu', () => {
    const { pad } = mount();
    expect(pad.element.style.touchAction).toBe('none');
    expect(finger('pointerdown', pad.element, 1, 50, 10).defaultPrevented).toBe(true);
    const touchend = new TouchEvent('touchend', { bubbles: true, cancelable: true });
    expect(pad.element.querySelector('[data-direction="up"]')?.dispatchEvent(touchend)).toBe(false);
    const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    pad.element.dispatchEvent(menu);
    expect(menu.defaultPrevented).toBe(true);
  });

  it('ignores a mouse button other than the main one', () => {
    const { pad } = mount();
    pad.element.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', button: 2, clientX: 50, clientY: 10,
    }));
    expect(pad.held).toBeNull();
  });

  it('draws the direction it is shown in place of its own touch, which it still reports (#1928)', () => {
    const { pad, changes } = mount();
    const lit = () => litArms(pad.element);
    pad.show('left');
    expect(lit()).toEqual(['left']);
    finger('pointerdown', pad.element, 1, 50, 10);
    expect(changes).toEqual(['up']);
    expect(lit()).toEqual(['left']);
    pad.show(null);
    expect(lit()).toEqual([]);
  });

  it('holds one direction at a corner unless it is made with diagonals', () => {
    const { pad } = mount();
    finger('pointerdown', pad.element, 1, 95, 15);
    expect(pad.held).toBe('right');
  });
});

describe('createTouchDpad with diagonals (#1944)', () => {
  it('holds a vertical and a horizontal direction together at a corner, and one direction along an arm', () => {
    const { pad, changes } = mountDiagonal();
    finger('pointerdown', pad.element, 1, 50, 10);
    finger('pointermove', window, 1, 90, 10);
    finger('pointermove', window, 1, 90, 45);
    finger('pointermove', window, 1, 10, 90);
    expect(pad.held).toEqual(['down', 'left']);
    finger('pointerup', window, 1, 10, 90);
    expect(changes).toEqual([['up'], ['up', 'right'], ['right'], ['down', 'left'], null]);
  });

  it('lights both arms of a diagonal, from its own touch or from what it is shown', () => {
    const { pad } = mountDiagonal();
    finger('pointerdown', pad.element, 1, 90, 90);
    expect(litArms(pad.element)).toEqual(['down', 'right']);
    pad.show(['up', 'left']);
    expect(litArms(pad.element)).toEqual(['up', 'left']);
  });

  it('reports a quick diagonal tap once, as both directions, at the next read', () => {
    const { pad } = mountDiagonal();
    finger('pointerdown', pad.element, 1, 90, 10);
    finger('pointerup', window, 1, 90, 10);
    expect(pad.read()).toEqual(['up', 'right']);
    expect(pad.read()).toBeNull();
  });

  it('reads what is held over an earlier tap, and never joins two separate taps into a diagonal', () => {
    const { pad } = mountDiagonal();
    finger('pointerdown', pad.element, 1, 90, 10);
    finger('pointerup', window, 1, 90, 10);
    finger('pointerdown', pad.element, 2, 10, 50);
    expect(pad.read()).toEqual(['left']);
    finger('pointerup', window, 2, 10, 50);
    finger('pointerdown', pad.element, 3, 50, 10);
    finger('pointerup', window, 3, 50, 10);
    finger('pointerdown', pad.element, 4, 90, 50);
    finger('pointerup', window, 4, 90, 50);
    expect(pad.read()).toEqual(['right']);
  });

  it('forgets a diagonal tap when its touch is cancelled', () => {
    const { pad } = mountDiagonal();
    finger('pointerdown', pad.element, 1, 90, 10);
    finger('pointercancel', window, 1, 90, 10);
    expect(pad.read()).toBeNull();
  });
});

describe('createTouchDpad with square keys (#1945)', () => {
  function keys(element: HTMLElement): Map<string | undefined, { x: number; y: number; size: number }> {
    return new Map([...element.querySelectorAll<SVGElement>('[data-direction]')].map((key) => {
      expect(key.tagName).toBe('rect');
      const [x, y, width, height] = ['x', 'y', 'width', 'height'].map((name) => Number(key.getAttribute(name)));
      expect(width).toBe(height);
      return [key.dataset.direction, { x, y, size: width }];
    }));
  }

  it('draws four square keys around an empty centre square, one on each side', () => {
    const pad = createTouchDpad({ arms: 'square' });
    mounted.push(pad);
    const { up, down, left, right } = Object.fromEntries(keys(pad.element));
    expect(up.y + up.size).toBeLessThan(left.y);
    expect(down.y).toBeGreaterThan(left.y + left.size);
    expect(left.x + left.size).toBeLessThan(up.x);
    expect(right.x).toBeGreaterThan(up.x + up.size);
    expect([up.x, down.x]).toEqual([left.y, right.y]);
  });

  it('lights the held key, and holds a diagonal when made with diagonals', () => {
    const pad = createTouchDpad({ arms: 'square', diagonals: true });
    pad.element.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
    document.body.append(pad.element);
    mounted.push(pad);
    finger('pointerdown', pad.element, 1, 90, 10);
    expect(pad.held).toEqual(['up', 'right']);
    expect(litArms(pad.element)).toEqual(['up', 'right']);
  });
});
