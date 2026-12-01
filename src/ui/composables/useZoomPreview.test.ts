// @vitest-environment jsdom
/**
 * Alt+hover (and long-press) card zoom. GameShell mounts this for every game,
 * so the gating matters: nothing must appear unless Alt is held, and the
 * preview must stay inside the viewport wherever the cursor is.
 *
 * Mounted through a host component because the composable registers its DOM
 * listeners in onMounted.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { defineComponent, h, nextTick } from 'vue';
import { mount } from '@vue/test-utils';
import { useZoomPreview, type ZoomPreviewReturn } from './useZoomPreview.js';

function withPreview() {
  let result!: ZoomPreviewReturn;
  const Host = defineComponent({
    setup() {
      result = useZoomPreview();
      return () => h('div');
    },
  });
  const wrapper = mount(Host, { attachTo: document.body });
  return { preview: result, wrapper };
}

/** Alt is global state shared by every instance; press/release it explicitly. */
const pressAlt = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt' }));
const releaseAlt = () => window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt' }));

const card = (setup: (el: HTMLElement) => void = () => {}) => {
  const element = document.createElement('div');
  element.classList.add('card');
  setup(element);
  document.body.appendChild(element);
  return element;
};

const hover = (element: HTMLElement, x = 0, y = 0) => {
  element.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: x, clientY: y }));
};

const moveOver = (element: HTMLElement, x: number, y: number) => {
  element.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y }));
};

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
});

afterEach(() => {
  releaseAlt();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('useZoomPreview', () => {
  describe('initial state', () => {
    it('starts hidden with nothing to show', () => {
      const { preview, wrapper } = withPreview();
      expect(preview.previewState.visible).toBe(false);
      expect(preview.previewState.cardData).toBeNull();
      expect(preview.previewState.dieData).toBeNull();
      expect(preview.previewState.clonedElement).toBeNull();
      wrapper.unmount();
    });

    it('defaults to a 2.5x zoom', () => {
      const { preview, wrapper } = withPreview();
      expect(preview.previewState.scale).toBe(2.5);
      wrapper.unmount();
    });
  });

  describe('Alt key tracking', () => {
    it('zooms while Alt is held and stops when it is released', () => {
      const { preview, wrapper } = withPreview();
      pressAlt();
      hover(card());
      expect(preview.previewState.visible).toBe(true);
      releaseAlt();
      expect(preview.previewState.visible).toBe(false);
      hover(card());
      expect(preview.previewState.visible).toBe(false);
      wrapper.unmount();
    });

    it('drops the Alt state when the window loses focus', () => {
      const { preview, wrapper } = withPreview();
      pressAlt();
      window.dispatchEvent(new Event('blur'));
      hover(card());
      expect(preview.previewState.visible).toBe(false);
      wrapper.unmount();
    });

    it('ignores other keys', () => {
      const { preview, wrapper } = withPreview();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift' }));
      hover(card());
      expect(preview.previewState.visible).toBe(false);
      wrapper.unmount();
    });
  });

  describe('position', () => {
    const open = () => {
      const mounted = withPreview();
      pressAlt();
      const element = card();
      hover(element);
      return { ...mounted, element };
    };

    it('places the preview down-right of the cursor when it opens', () => {
      const { preview, wrapper } = withPreview();
      pressAlt();
      hover(card(), 100, 120);
      expect(preview.previewState.x).toBe(120);
      expect(preview.previewState.y).toBe(140);
      wrapper.unmount();
    });

    it('follows the cursor across the card', () => {
      const { preview, wrapper, element } = open();
      moveOver(element, 300, 300);
      expect(preview.previewState.x).toBe(320);
      expect(preview.previewState.y).toBe(320);
      wrapper.unmount();
    });

    it('flips to the left of the cursor near the right edge', () => {
      const { preview, wrapper, element } = open();
      moveOver(element, 980, 300);
      expect(preview.previewState.x).toBeLessThan(980);
      wrapper.unmount();
    });

    it('flips above the cursor near the bottom edge', () => {
      const { preview, wrapper, element } = open();
      moveOver(element, 300, 790);
      expect(preview.previewState.y).toBeLessThan(790);
      wrapper.unmount();
    });

    it('stays on screen from every corner of the viewport', () => {
      const { preview, wrapper, element } = open();
      for (const [x, y] of [[0, 0], [999, 0], [0, 799], [999, 799], [500, 400]]) {
        moveOver(element, x, y);
        expect(preview.previewState.x).toBeGreaterThanOrEqual(10);
        expect(preview.previewState.y).toBeGreaterThanOrEqual(10);
        expect(preview.previewState.x).toBeLessThan(1000);
        expect(preview.previewState.y).toBeLessThan(800);
      }
      wrapper.unmount();
    });

    it('does nothing while the preview is hidden', () => {
      const { preview, wrapper } = withPreview();
      moveOver(card(), 300, 300);
      expect(preview.previewState.x).toBe(0);
      expect(preview.previewState.y).toBe(0);
      wrapper.unmount();
    });
  });

  describe('hover detection', () => {
    it('shows nothing when hovering a card without Alt', async () => {
      const { preview, wrapper } = withPreview();
      hover(card());
      await nextTick();
      expect(preview.previewState.visible).toBe(false);
      wrapper.unmount();
    });

    it('clones a hovered card when Alt is held', async () => {
      const { preview, wrapper } = withPreview();
      pressAlt();
      await nextTick();
      hover(card((el) => { el.textContent = 'Ace of Hearts'; }));
      await nextTick();
      expect(preview.previewState.visible).toBe(true);
      expect(preview.previewState.clonedElement?.textContent).toBe('Ace of Hearts');
      wrapper.unmount();
    });

    it('prefers explicit card data over cloning', async () => {
      const { preview, wrapper } = withPreview();
      pressAlt();
      await nextTick();
      hover(card((el) => el.setAttribute('data-card-preview', '{"rank":"K","suit":"S"}')));
      await nextTick();
      expect(preview.previewState.cardData).toEqual({ rank: 'K', suit: 'S' });
      expect(preview.previewState.clonedElement).toBeNull();
      wrapper.unmount();
    });

    it('falls back to a label when the card data is not valid JSON', async () => {
      const { preview, wrapper } = withPreview();
      pressAlt();
      await nextTick();
      hover(card((el) => el.setAttribute('data-card-preview', 'Just a label')));
      await nextTick();
      expect(preview.previewState.cardData).toEqual({ label: 'Just a label' });
      wrapper.unmount();
    });

    it('shows die data rather than cloning a WebGL canvas', async () => {
      const { preview, wrapper } = withPreview();
      pressAlt();
      await nextTick();
      hover(card((el) => el.setAttribute('data-die-preview', '{"sides":20,"value":17}')));
      await nextTick();
      expect(preview.previewState.dieData).toEqual({ sides: 20, value: 17 });
      expect(preview.previewState.clonedElement).toBeNull();
      wrapper.unmount();
    });

    it('replaces a die preview when the cursor moves straight onto a card', () => {
      const { preview, wrapper } = withPreview();
      pressAlt();
      hover(card((el) => el.setAttribute('data-die-preview', '{"sides":6,"value":3}')));
      hover(card((el) => el.setAttribute('data-card-preview', '{"rank":"A"}')));
      expect(preview.previewState.dieData).toBeNull();
      expect(preview.previewState.cardData).toEqual({ rank: 'A' });
      wrapper.unmount();
    });

    it('recognises a card by data-card-id as well as by class', async () => {
      const { preview, wrapper } = withPreview();
      pressAlt();
      await nextTick();
      const element = document.createElement('div');
      element.setAttribute('data-card-id', '7');
      document.body.appendChild(element);
      hover(element);
      await nextTick();
      expect(preview.previewState.visible).toBe(true);
      wrapper.unmount();
    });

    it('ignores a hover over something that is not a card', async () => {
      const { preview, wrapper } = withPreview();
      pressAlt();
      await nextTick();
      const element = document.createElement('div');
      document.body.appendChild(element);
      hover(element);
      await nextTick();
      expect(preview.previewState.visible).toBe(false);
      wrapper.unmount();
    });

    it('finds the card when the hover lands on a child of it', async () => {
      const { preview, wrapper } = withPreview();
      pressAlt();
      await nextTick();
      const child = document.createElement('span');
      card((el) => el.appendChild(child));
      hover(child);
      await nextTick();
      expect(preview.previewState.visible).toBe(true);
      wrapper.unmount();
    });

    it('hides the preview when the cursor leaves the card', async () => {
      const { preview, wrapper } = withPreview();
      pressAlt();
      await nextTick();
      const element = card();
      hover(element);
      await nextTick();
      element.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
      await nextTick();
      expect(preview.previewState.visible).toBe(false);
      expect(preview.previewState.cardData).toBeNull();
      expect(preview.previewState.dieData).toBeNull();
      expect(preview.previewState.clonedElement).toBeNull();
      wrapper.unmount();
    });

    it('shows the card already hovered when Alt goes down', () => {
      const { preview, wrapper } = withPreview();
      hover(card((el) => { el.textContent = 'Queen of Spades'; }));
      pressAlt();
      expect(preview.previewState.clonedElement?.textContent).toBe('Queen of Spades');
      wrapper.unmount();
    });

    it('strips interactive state from the clone', async () => {
      const { preview, wrapper } = withPreview();
      pressAlt();
      await nextTick();
      hover(card((el) => el.classList.add('selectable', 'selected')));
      await nextTick();
      const clone = preview.previewState.clonedElement!;
      expect(clone.classList.contains('selectable')).toBe(false);
      expect(clone.classList.contains('selected')).toBe(false);
      expect(clone.style.pointerEvents).toBe('none');
      wrapper.unmount();
    });
  });

  describe('teardown', () => {
    it('stops responding to hovers after unmount', async () => {
      const { preview, wrapper } = withPreview();
      pressAlt();
      await nextTick();
      wrapper.unmount();

      const element = document.createElement('div');
      element.classList.add('card');
      document.body.appendChild(element);
      element.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      await nextTick();
      expect(preview.previewState.visible).toBe(false);
    });

    it('forgets a held Alt key, so the next mount does not start zoomed', async () => {
      // isAltPressed is module-global and survives unmount. With the listeners
      // detached nothing can observe the keyup, so a stale `true` would make
      // the next UI (a UI switch, a new game, an HMR reload) zoom the first
      // card the cursor touches.
      const first = withPreview();
      pressAlt();
      await nextTick();
      first.wrapper.unmount();

      const second = withPreview();
      const element = document.createElement('div');
      element.classList.add('card');
      document.body.appendChild(element);
      element.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      await nextTick();
      expect(second.preview.previewState.visible).toBe(false);
      second.wrapper.unmount();
    });

    it('hides any open preview on unmount', async () => {
      const { preview, wrapper } = withPreview();
      pressAlt();
      hover(card());
      expect(preview.previewState.visible).toBe(true);
      wrapper.unmount();
      expect(preview.previewState.visible).toBe(false);
    });
  });

  describe('cleanup per instance (#749)', () => {
    it('two instances on the same container each remove their own listeners', () => {
      const first = withPreview();
      const second = withPreview();
      const removeSpy = vi.spyOn(document.body, 'removeEventListener');

      first.wrapper.unmount();
      second.wrapper.unmount();

      const removedHover = removeSpy.mock.calls.filter(([type]) => type === 'mouseover');
      expect(removedHover).toHaveLength(2);
      expect(removedHover[0]![1]).not.toBe(removedHover[1]![1]);
    });

    it('a second touchstart clears the first long-press timer', () => {
      vi.useFakeTimers();
      try {
        const { preview, wrapper } = withPreview();
        const element = document.createElement('div');
        element.classList.add('card');
        document.body.appendChild(element);
        const touch = (type: string) => {
          const event = new Event(type, { bubbles: true, cancelable: true });
          Object.defineProperty(event, 'touches', { value: [{ clientX: 10, clientY: 10 }] });
          element.dispatchEvent(event);
        };

        touch('touchstart');
        vi.advanceTimersByTime(300);
        touch('touchstart');
        vi.advanceTimersByTime(50);
        touch('touchend');
        // Past the first press's deadline: its timer must be gone, not fire after the finger lifted.
        vi.advanceTimersByTime(400);

        expect(preview.previewState.visible).toBe(false);
        wrapper.unmount();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('touch on a phone (#1607)', () => {
    it('registers no touch listener that can block scrolling', () => {
      const addSpy = vi.spyOn(document.body, 'addEventListener');
      const { wrapper } = withPreview();
      const touch = addSpy.mock.calls.filter(([type]) => type === 'touchstart' || type === 'touchmove');
      expect(touch.map(([type]) => type).sort()).toEqual(['touchmove', 'touchstart']);
      for (const [, , options] of touch) expect(options).toMatchObject({ passive: true });
      wrapper.unmount();
    });

    it('cancels the context menu of a long press on a zoomable card, and nothing else (#1607 review F3)', () => {
      const { wrapper } = withPreview();
      const card = document.createElement('div');
      card.classList.add('card');
      const elsewhere = document.createElement('div');
      document.body.append(card, elsewhere);
      const touch = (type: string, target: HTMLElement) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'touches', { value: type === 'touchstart' ? [{ clientX: 10, clientY: 10 }] : [] });
        target.dispatchEvent(event);
      };
      const contextMenu = (target: HTMLElement) => {
        const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
        target.dispatchEvent(event);
        return event.defaultPrevented;
      };

      expect(contextMenu(card)).toBe(false); // a right-click keeps the browser's menu
      touch('touchstart', card);
      expect(contextMenu(card)).toBe(true);
      touch('touchend', card);
      touch('touchstart', elsewhere);
      expect(contextMenu(elsewhere)).toBe(false);
      touch('touchend', elsewhere);
      touch('touchstart', card);
      wrapper.unmount();
      expect(contextMenu(card)).toBe(false);
    });
  });
});
