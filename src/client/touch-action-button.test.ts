// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createTouchActionButton, type TouchActionButton } from './touch-action-button.js';
import { createTouchDpad } from './touch-dpad.js';

const mounted: { destroy(): void }[] = [];

function mount(): { button: TouchActionButton; changes: boolean[] } {
  const changes: boolean[] = [];
  const button = createTouchActionButton({ label: 'Push', onChange: (pressed) => changes.push(pressed) });
  document.body.append(button.element);
  mounted.push(button);
  return { button, changes };
}

function finger(type: string, target: EventTarget, id: number): PointerEvent {
  const event = new PointerEvent(type, {
    bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', button: 0, clientX: 10, clientY: 10,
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
  mounted.splice(0).forEach((control) => control.destroy());
});

describe('createTouchActionButton (#1902)', () => {
  it('shows the label the game gives it', () => {
    const { button } = mount();
    expect(button.element.textContent).toBe('Push');
  });

  it('reports a press, and its release when the touch lifts', () => {
    const { button, changes } = mount();
    finger('pointerdown', button.element, 1);
    expect(button.pressed).toBe(true);
    expect(button.read()).toBe(true);
    finger('pointermove', window, 1);
    expect(button.read()).toBe(true);
    finger('pointerup', window, 1);
    expect(button.pressed).toBe(false);
    expect(button.read()).toBe(false);
    expect(changes).toEqual([true, false]);
  });

  it('reports a tap that starts and ends between two reads once, at the next read', () => {
    const { button } = mount();
    expect(button.read()).toBe(false);
    finger('pointerdown', button.element, 1);
    finger('pointerup', window, 1);
    expect(button.pressed).toBe(false);
    expect(button.read()).toBe(true);
    expect(button.read()).toBe(false);
  });

  it('reports a cancelled touch as a release, and forgets it as a tap', () => {
    const { button, changes } = mount();
    finger('pointerdown', button.element, 1);
    finger('pointercancel', window, 1);
    expect(button.read()).toBe(false);
    expect(changes).toEqual([true, false]);
  });

  it('counts no tap for a cancelled touch, even when read from its own release', () => {
    const reads: boolean[] = [];
    const button = createTouchActionButton({ label: 'Push', onChange: (pressed) => pressed || reads.push(button.read()) });
    document.body.append(button.element);
    mounted.push(button);
    finger('pointerdown', button.element, 1);
    finger('pointercancel', window, 1);
    expect(reads).toEqual([false]);
  });

  it('takes the next touch when the browser refuses to capture one', () => {
    const { button } = mount();
    const capture = HTMLElement.prototype.setPointerCapture;
    HTMLElement.prototype.setPointerCapture = () => {
      throw new DOMException('No active pointer with the given id is found.', 'NotFoundError');
    };
    const errors: unknown[] = [];
    const report = (event: ErrorEvent): void => {
      event.preventDefault();
      errors.push(event.error);
    };
    window.addEventListener('error', report);
    try {
      finger('pointerdown', button.element, 1);
    } finally {
      window.removeEventListener('error', report);
      HTMLElement.prototype.setPointerCapture = capture;
    }
    expect(errors).toHaveLength(1);
    finger('pointerdown', button.element, 2);
    expect(button.pressed).toBe(true);
  });

  it('lets go, and takes the next touch, when it loses the touch it captured', () => {
    const { button } = mount();
    finger('pointerdown', button.element, 1);
    finger('lostpointercapture', button.element, 1);
    expect(button.read()).toBe(false);
    finger('pointerdown', button.element, 2);
    expect(button.pressed).toBe(true);
  });

  it('lets go when the game goes into the background', () => {
    const { button, changes } = mount();
    finger('pointerdown', button.element, 1);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    try {
      document.dispatchEvent(new Event('visibilitychange'));
    } finally {
      delete (document as { visibilityState?: unknown }).visibilityState;
    }
    expect(button.read()).toBe(false);
    expect(changes).toEqual([true, false]);
  });

  it('lets go when it is destroyed, and leaves the page', () => {
    const { button, changes } = mount();
    finger('pointerdown', button.element, 1);
    button.destroy();
    expect(button.element.isConnected).toBe(false);
    expect(button.read()).toBe(false);
    expect(changes).toEqual([true, false]);
  });

  it('lets go when it is taken off the page some other way, at the next look at it', () => {
    const { button, changes } = mount();
    finger('pointerdown', button.element, 1);
    button.element.remove();
    expect(button.pressed).toBe(false);
    expect(button.read()).toBe(false);
    expect(changes).toEqual([true, false]);
  });

  it('releases, keeping a quick tap, and takes the next touch, when its touch ends with no pointerup (#2159)', () => {
    const { button, changes } = mount();
    finger('pointerdown', button.element, 1);
    touch('touchstart', button.element, 7);
    touch('touchend', button.element, 7);
    expect(button.pressed).toBe(false);
    expect(button.read()).toBe(true);
    finger('pointerdown', button.element, 2);
    expect(button.pressed).toBe(true);
    expect(changes).toEqual([true, false, true]);
  });

  it('releases, and forgets a tap, when its touch is cancelled with no pointercancel (#2159)', () => {
    const { button } = mount();
    finger('pointerdown', button.element, 1);
    touch('touchstart', button.element, 7);
    touch('touchcancel', button.element, 7);
    expect(button.read()).toBe(false);
  });

  it('stays pressed when a finger on the D-pad lifts with no pointerup, and the D-pad holds when this one does (#2159)', () => {
    const { button } = mount();
    const dpad = createTouchDpad();
    dpad.element.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
    document.body.append(dpad.element);
    mounted.push(dpad);
    dpad.element.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, cancelable: true, pointerId: 1, pointerType: 'touch', button: 0, clientX: 50, clientY: 10,
    }));
    touch('touchstart', dpad.element, 7);
    finger('pointerdown', button.element, 2);
    touch('touchstart', button.element, 8);
    touch('touchend', button.element, 8);
    expect(dpad.held).toBe('up');
    finger('pointerdown', button.element, 3);
    touch('touchstart', button.element, 9);
    touch('touchend', dpad.element, 7);
    expect(button.pressed).toBe(true);
    expect(dpad.held).toBeNull();
  });

  it('stays pressed while another finger holds a direction on the D-pad', () => {
    const { button } = mount();
    const dpad = createTouchDpad();
    dpad.element.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
    document.body.append(dpad.element);
    mounted.push(dpad);
    dpad.element.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, cancelable: true, pointerId: 1, pointerType: 'touch', button: 0, clientX: 50, clientY: 10,
    }));
    finger('pointerdown', button.element, 2);
    finger('pointerup', window, 2);
    expect(dpad.held).toBe('up');
    expect(button.read()).toBe(true);
    finger('pointerdown', button.element, 3);
    finger('pointerup', window, 1);
    expect(button.pressed).toBe(true);
    expect(dpad.held).toBeNull();
  });

  it('keeps its gestures from scrolling, zooming or opening a menu', () => {
    const { button } = mount();
    expect(button.element.style.touchAction).toBe('none');
    expect(finger('pointerdown', button.element, 1).defaultPrevented).toBe(true);
    const touchend = new TouchEvent('touchend', { bubbles: true, cancelable: true });
    expect(button.element.dispatchEvent(touchend)).toBe(false);
    const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    button.element.dispatchEvent(menu);
    expect(menu.defaultPrevented).toBe(true);
  });

  it('ignores a mouse button other than the main one', () => {
    const { button } = mount();
    button.element.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', button: 2, clientX: 10, clientY: 10,
    }));
    expect(button.pressed).toBe(false);
  });

  it('draws the press it is shown in place of its own touch, which it still reports (#1928)', () => {
    const { button, changes } = mount();
    const lit = () => button.element.style.background.includes('--bs-action-held');
    button.show(true);
    expect(lit()).toBe(true);
    finger('pointerdown', button.element, 1);
    finger('pointerup', window, 1);
    expect(changes).toEqual([true, false]);
    expect(lit()).toBe(true);
    button.show(false);
    expect(lit()).toBe(false);
  });
});
