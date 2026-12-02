// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ref, nextTick } from 'vue';

vi.stubGlobal(
  'matchMedia',
  vi.fn(() => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })),
);

vi.stubGlobal(
  'ResizeObserver',
  vi.fn(() => ({
    observe: vi.fn(),
    unobserve: vi.fn(),
    disconnect: vi.fn(),
  })),
);

// vi.hoisted, so the state is reachable inside the vi.mock factory, which vitest hoists above the imports.
const devModeState = vi.hoisted(() => ({ override: null as boolean | null }));

vi.mock('../../utils/dev.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../utils/dev.js')>();
  return {
    ...actual,
    isDevMode: () => (devModeState.override !== null ? devModeState.override : actual.isDevMode()),
    isDevThrowEnabled: () => (devModeState.override !== null ? devModeState.override : actual.isDevThrowEnabled()),
  };
});

// Dynamic import: reducedMotion.js reads matchMedia at load, and a static import would hoist above the stubs.
const { useFLIP } = await import('./useFLIP.js');
const { enableAnimationTestMode, disableAnimationTestMode, getAnimationTrace, clearAnimationTrace } =
  await import('./useAnimationTestMode.js');
const { prefersReducedMotion } = await import('./reducedMotion.js');

function makeContainer(): HTMLElement {
  const container = document.createElement('div');
  document.body.appendChild(container);
  return container;
}

function makeRect(overrides: Partial<DOMRect>): DOMRect {
  return {
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    width: 0,
    height: 0,
    x: 0,
    y: 0,
    toJSON() {
      return {};
    },
    ...overrides,
  } as DOMRect;
}

describe('useFLIP', () => {
  beforeEach(() => {
    disableAnimationTestMode();
    clearAnimationTrace();
    devModeState.override = null;
  });

  afterEach(() => {
    disableAnimationTestMode();
    clearAnimationTrace();
    devModeState.override = null;
    vi.restoreAllMocks();
    delete (HTMLElement.prototype as any).animate;
    document.body.innerHTML = '';
  });

  describe('test mode', () => {
    it('records a flip trace keyed by element identity instead of animating', async () => {
      const container = makeContainer();
      const child = document.createElement('div');
      child.setAttribute('data-element-id', 'card-1');
      container.appendChild(child);

      const containerRef = ref<HTMLElement | null>(container);
      const { capture, animate } = useFLIP({ containerRef });

      capture();
      enableAnimationTestMode();
      await animate();

      const trace = getAnimationTrace();
      expect(trace).toHaveLength(1);
      expect(trace[0]).toMatchObject({ kind: 'flip', element: 'card-1' });
    });

    it('does not call el.animate() while in test mode', async () => {
      const container = makeContainer();
      const child = document.createElement('div');
      child.setAttribute('data-element-id', 'card-2');
      container.appendChild(child);

      const animateSpy = vi.fn().mockReturnValue({ finished: Promise.resolve(), cancel: vi.fn() });
      (HTMLElement.prototype as any).animate = animateSpy;

      const containerRef = ref<HTMLElement | null>(container);
      const { capture, animate } = useFLIP({ containerRef });

      capture();
      enableAnimationTestMode();
      await animate();

      expect(animateSpy).not.toHaveBeenCalled();
    });
  });

  describe('auto mode (auto: true)', () => {
    it('records a flip trace in test mode even when reduced motion is preferred (CR-02)', async () => {
      prefersReducedMotion.value = true;

      const container = makeContainer();
      const child = document.createElement('div');
      child.setAttribute('data-element-id', 'card-auto-1');
      container.appendChild(child);

      const containerRef = ref<HTMLElement | null>(container);
      const gameViewRef = ref<{ n: number }>({ n: 0 });

      useFLIP({
        containerRef,
        auto: true,
        gameView: () => gameViewRef.value,
      });

      gameViewRef.value = { n: 1 };
      await nextTick();

      enableAnimationTestMode();
      gameViewRef.value = { n: 2 };
      await nextTick();

      expect(getAnimationTrace()).toContainEqual(
        expect.objectContaining({ kind: 'flip', element: 'card-auto-1' })
      );

      prefersReducedMotion.value = false;
    });

    it('animates on a new view without walking the view', async () => {
      let elementReads = 0;
      const element = {};
      Object.defineProperty(element, 'name', {
        enumerable: true,
        get: () => {
          elementReads++;
          return 'card';
        },
      });

      const container = makeContainer();
      const child = document.createElement('div');
      child.setAttribute('data-element-id', 'card-auto-2');
      container.appendChild(child);

      const gameViewRef = ref({ children: [element] });
      useFLIP({ containerRef: ref(container), auto: true, gameView: () => gameViewRef.value });

      enableAnimationTestMode();
      gameViewRef.value = { children: [element] };
      await nextTick();

      expect(getAnimationTrace()).toContainEqual(
        expect.objectContaining({ kind: 'flip', element: 'card-auto-2' })
      );
      expect(elementReads).toBe(0);
    });
  });

  describe('real path (mocked WAAPI + distinct rects)', () => {
    it('invokes the stubbed animate() for a moved element', async () => {
      const container = makeContainer();
      const child = document.createElement('div');
      child.setAttribute('data-element-id', 'card-3');
      container.appendChild(child);

      const beforeRect = makeRect({ left: 0, top: 0 });
      const afterRect = makeRect({ left: 100, top: 100 });
      let call = 0;
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => {
        const rect = call === 0 ? beforeRect : afterRect;
        call++;
        return rect;
      });

      const animateSpy = vi.fn().mockReturnValue({ finished: Promise.resolve(), cancel: vi.fn() });
      (HTMLElement.prototype as any).animate = animateSpy;

      const containerRef = ref<HTMLElement | null>(container);
      const { capture, animate } = useFLIP({ containerRef });

      capture();
      await animate();

      expect(animateSpy).toHaveBeenCalledTimes(1);
      expect(getAnimationTrace()).toHaveLength(0);
    });

    it('stays animating until the last of two overlapping runs finishes (#868)', async () => {
      const container = makeContainer();
      const child = document.createElement('div');
      child.setAttribute('data-element-id', 'card-3');
      container.appendChild(child);
      let left = 0;
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => makeRect({ left: (left += 100) }));
      const finishers: Array<() => void> = [];
      (HTMLElement.prototype as any).animate = () => ({
        finished: new Promise<void>((resolve) => finishers.push(resolve)),
        cancel: vi.fn(),
      });
      const { capture, animate, isAnimating } = useFLIP({ containerRef: ref(container) });

      capture();
      const first = animate();
      capture();
      const second = animate();
      expect(finishers).toHaveLength(2);

      finishers[0]();
      await first;
      expect(isAnimating.value).toBe(true);

      finishers[1]();
      await second;
      expect(isAnimating.value).toBe(false);
    });
  });

  describe('fail-loud missing anchor', () => {
    it('throws in dev mode when a tracked element has no anchor attribute', () => {
      devModeState.override = true;

      const container = makeContainer();
      const child = document.createElement('div');
      // Matches the custom selector but deliberately carries none of the recognized anchor attributes.
      child.className = 'flip-target';
      container.appendChild(child);

      const containerRef = ref<HTMLElement | null>(container);
      const { capture } = useFLIP({ containerRef, selector: '.flip-target' });

      expect(() => capture()).toThrow(/data-card-id|data-piece-id|data-element-id|anchor/);
    });

    it('console.errors and skips (does not throw) in prod mode', () => {
      devModeState.override = false;
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const container = makeContainer();
      const child = document.createElement('div');
      child.className = 'flip-target';
      container.appendChild(child);

      const containerRef = ref<HTMLElement | null>(container);
      const { capture } = useFLIP({ containerRef, selector: '.flip-target' });

      expect(() => capture()).not.toThrow();
      expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
      expect(String(consoleErrorSpy.mock.calls[0]?.[0])).toMatch(/anchor/);
    });
  });
});
