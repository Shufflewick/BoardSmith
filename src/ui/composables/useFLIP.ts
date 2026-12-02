import { ref, watch, computed, type Ref, onUnmounted, getCurrentInstance } from 'vue';
import { prefersReducedMotion } from './reducedMotion.js';
import { isAnimationTestModeEnabled, recordTrace } from './useAnimationTestMode.js';
import { isDevThrowEnabled } from '../../utils/dev.js';
import { boardZoomAt } from './boardRegionPin.js';

/**
 * Configuration for a single FLIP container
 */
export interface FLIPContainer {
  /** Reference to the container element */
  ref: Ref<HTMLElement | null>;
  /** CSS selector for elements to animate (default: '[data-element-id]') */
  selector?: string;
  /** Animation duration in ms (overrides default) */
  duration?: number;
  /** CSS easing string (overrides default) */
  easing?: string;
}

/**
 * Options for useFLIP composable
 */
export interface UseFLIPOptions {
  /**
   * Single container reference (use this OR containers, not both)
   */
  containerRef?: Ref<HTMLElement | null>;

  /**
   * Multiple containers (use this OR containerRef, not both)
   */
  containers?: FLIPContainer[];

  /** CSS selector for elements to animate (default: '[data-element-id]') */
  selector?: string;

  /** Animation duration in ms (default: 300) */
  duration?: number;

  /** CSS easing string for Web Animations API (default: 'ease-out') */
  easing?: string;

  /**
   * Enable automatic mode - automatically capture before and animate after
   * state changes. Requires `gameView` option.
   */
  auto?: boolean;

  /**
   * Function returning the game view to watch for changes.
   * Required when `auto: true`.
   */
  gameView?: () => unknown;
}

/**
 * Return type for useFLIP composable
 */
export interface UseFLIPReturn {
  /** Capture current element positions (call before state change) */
  capture: () => void;

  /** Animate elements from captured positions to current positions */
  animate: () => Promise<void>;

  /** Whether any FLIP animation is currently running */
  isAnimating: Ref<boolean>;

  /** Clear captured positions without animating */
  clear: () => void;
}

const DEFAULT_SELECTOR = '[data-element-id]';
const DEFAULT_DURATION = 300;
const DEFAULT_EASING = 'ease-out';

function getElementId(el: Element): string | null {
  return (
    el.getAttribute('data-card-id') ||
    el.getAttribute('data-piece-id') ||
    el.getAttribute('data-element-id') ||
    el.getAttribute('id') ||
    null
  );
}

function reportMissingAnchor(el: Element): void {
  const message =
    `useFLIP: an element could not be tracked because it has no anchor attribute. ` +
    `useFLIP identifies elements via data-card-id, data-piece-id, data-element-id, or id ` +
    `(checked in that order) — none were found on <${el.tagName.toLowerCase()}>. ` +
    `Add one of these attributes (e.g. spread anchorAttrs(ref) onto the element, or bind ` +
    `useSelectable()'s attrs) so useFLIP can track it across DOM updates.`;
  if (isDevThrowEnabled()) {
    throw new Error(message);
  }
  console.error(`[BoardSmith] ${message}`);
}

function forEachCaptured(
  handler: ContainerHandler,
  container: HTMLElement,
  visit: (el: Element, id: string, oldRect: DOMRect, newRect: DOMRect) => void,
): void {
  container.querySelectorAll(handler.selector).forEach((el) => {
    const id = getElementId(el);
    if (!id) {
      reportMissingAnchor(el);
      return;
    }
    const oldRect = handler.positions.get(id);
    if (oldRect) visit(el, id, oldRect, el.getBoundingClientRect());
  });
}

interface ContainerHandler {
  containerRef: Ref<HTMLElement | null>;
  selector: string;
  duration: number;
  easing: string;
  positions: Map<string, DOMRect>;
}

/**
 * Unified FLIP animation composable.
 *
 * Provides both manual and automatic modes for FLIP animations.
 * Supports single container or multiple containers.
 *
 * @param options - Configuration options
 * @returns FLIP animation controls
 */
export function useFLIP(options: UseFLIPOptions): UseFLIPReturn {
  const {
    containerRef,
    containers,
    selector: defaultSelector = DEFAULT_SELECTOR,
    duration: defaultDuration = DEFAULT_DURATION,
    easing: defaultEasing = DEFAULT_EASING,
    auto = false,
    gameView,
  } = options;

  const isAnimating = ref(false);
  let activeRuns = 0;

  const handlers: ContainerHandler[] = [];

  if (containers && containers.length > 0) {
    for (const container of containers) {
      handlers.push({
        containerRef: container.ref,
        selector: container.selector ?? defaultSelector,
        duration: container.duration ?? defaultDuration,
        easing: container.easing ?? defaultEasing,
        positions: new Map(),
      });
    }
  } else if (containerRef) {
    handlers.push({
      containerRef,
      selector: defaultSelector,
      duration: defaultDuration,
      easing: defaultEasing,
      positions: new Map(),
    });
  }

  function capture(): void {
    for (const handler of handlers) {
      handler.positions.clear();

      const container = handler.containerRef?.value;
      if (!container) continue;

      const elements = container.querySelectorAll(handler.selector);
      elements.forEach((el) => {
        const id = getElementId(el);
        if (id) {
          handler.positions.set(id, el.getBoundingClientRect());
        } else {
          reportMissingAnchor(el);
        }
      });
    }
  }

  async function animate(): Promise<void> {
    if (isAnimationTestModeEnabled()) {
      for (const handler of handlers) {
        const container = handler.containerRef?.value;
        if (container && handler.positions.size > 0) {
          const containerLabel = getElementId(container) ?? handler.selector;
          forEachCaptured(handler, container, (_el, id, oldRect, newRect) => {
            recordTrace({
              kind: 'flip',
              element: id,
              from: containerLabel,
              to: containerLabel,
              meta: {
                deltaX: oldRect.left - newRect.left,
                deltaY: oldRect.top - newRect.top,
              },
            });
          });
        }
        handler.positions.clear();
      }
      return;
    }

    if (prefersReducedMotion.value) {
      for (const handler of handlers) {
        handler.positions.clear();
      }
      return;
    }

    const allAnimations: Animation[] = [];
    let hasAnyAnimations = false;

    for (const handler of handlers) {
      const container = handler.containerRef?.value;
      if (!container || handler.positions.size === 0) {
        handler.positions.clear();
        continue;
      }

      const zoom = boardZoomAt(container);
      forEachCaptured(handler, container, (el, _id, oldRect, newRect) => {
        const deltaX = oldRect.left - newRect.left;
        const deltaY = oldRect.top - newRect.top;

        if (Math.abs(deltaX) < 1 && Math.abs(deltaY) < 1) {
          return;
        }

        const animation = (el as HTMLElement).animate(
          [
            { transform: `translate(${deltaX / zoom}px, ${deltaY / zoom}px)` },
            { transform: 'translate(0, 0)' },
          ],
          {
            duration: handler.duration,
            easing: handler.easing,
            fill: 'backwards',
          }
        );

        allAnimations.push(animation);
        hasAnyAnimations = true;
      });

      handler.positions.clear();
    }

    if (hasAnyAnimations) {
      activeRuns++;
      isAnimating.value = true;
      try {
        await Promise.all(allAnimations.map((a) => a.finished));
      } finally {
        if (--activeRuns === 0) isAnimating.value = false;
      }
    }
  }

  function clear(): void {
    for (const handler of handlers) {
      handler.positions.clear();
    }
  }

  if (auto && gameView) {
    watch(
      gameView,
      () => {
        capture();
      },
      { flush: 'sync' }
    );

    // No reduced-motion guard on the call: animate() checks test mode first, and gating here would defeat test mode.
    watch(
      gameView,
      async () => {
        await animate();
      },
      { flush: 'post' }
    );

    const instance = getCurrentInstance();
    if (instance) {
      onUnmounted(() => {
        clear();
      });
    }
  }

  return {
    capture,
    animate,
    isAnimating,
    clear,
  };
}

/**
 * One-off FLIP animation: `useFLIP` captured on creation. `animate()` plays once,
 * records traces in animation test mode, and reports an element with no anchor attribute.
 *
 * @param containerRef - Ref to container element
 * @param selector - CSS selector for elements to animate
 * @param options - Animation options
 * @returns The animate function for the positions captured now
 */
export function createFLIPSnapshot(
  containerRef: Ref<HTMLElement | null>,
  selector: string = '[data-card-id]',
  options: { duration?: number; easing?: string } = {}
): { animate: () => Promise<void> } {
  const flip = useFLIP({ containerRef, selector, duration: options.duration, easing: options.easing });
  flip.capture();
  return { animate: flip.animate };
}
