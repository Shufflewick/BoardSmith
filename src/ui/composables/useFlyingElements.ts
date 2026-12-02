import { ref, shallowRef, shallowReactive, computed, watch, onUnmounted, onScopeDispose, isRef, type Ref, type ComputedRef } from 'vue';
import { prefersReducedMotion } from './reducedMotion.js';
import { easeOutCubic } from '../../utils/easing.js';
import { tryUseBoardInteraction } from './useBoardInteraction.js';
import { boardZoomAt, injectBoardZoom } from './boardRegionPin.js';
import { isAnimationTestModeEnabled, recordTrace } from './useAnimationTestMode.js';
import { isDevThrowEnabled } from '../../utils/dev.js';
import { isHiddenPlaceholder, isPlaceholderId } from '../../engine/element/hidden-placeholder.js';
import { getElementCount } from './useGameViewHelpers.js';
import type { SpriteData } from '../utils/image.js';

/**
 * Game element type for auto-watch mode
 */
export interface AutoWatchGameElement {
  id: number;
  name?: string;
  className?: string;
  attributes?: Record<string, unknown>;
  children?: AutoWatchGameElement[];
  childCount?: number;
}

/**
 * Data about a flying element for rendering
 */
export interface FlyingCardData {
  /** Card rank (e.g., 'A', '2', 'K') */
  rank?: string;
  /** Card suit (e.g., 'H', 'D', 'C', 'S') */
  suit?: string;
  /** Whether the element starts face up */
  faceUp?: boolean;
  /** Custom back color/gradient (e.g., 'var(--bsg-surface-2)' or 'linear-gradient(...)') */
  backColor?: string;
  /** Face image - URL string or sprite object */
  faceImage?: string | SpriteData;
  /** Back image - URL string or sprite object */
  backImage?: string | SpriteData;
  /** Player seat who owns this element (for piece rendering) */
  playerSeat?: number;
  /** Any additional data for custom rendering */
  [key: string]: unknown;
}

/**
 * A flying element in the animation system
 */
export interface FlyingCard {
  /** Unique identifier for this flying element */
  id: string;
  /** Element data for rendering */
  cardData: FlyingCardData;
  /** Current position/transform style */
  style: {
    position: 'fixed';
    left: string;
    top: string;
    width: string;
    height: string;
    transform: string;
    transition: string;
    zIndex: number;
    pointerEvents: 'none';
    opacity?: number;
  };
  /** Whether the element is currently flipped (face down) */
  isFlipped: boolean;
  /** Animation progress (0-1) */
  progress: number;
}

/**
 * Configuration for a flying element
 */
export interface FlyConfig {
  /** Unique identifier for this flight */
  id: string;

  /**
   * Starting position (DOMRect, element, or function returning either).
   *
   * The flying card scales to the board zoom at each end (#1664): an element
   * gives its own, and a DOMRect is taken as measured on the board. Pass the
   * element for an end outside the board, such as a player panel.
   *
   * Fail-loud: if this resolves to `null`/`undefined` on first resolution
   * (before the flying element is created), it is NOT a silent no-op —
   * throws in dev, `console.error`s and skips in production (ANIM-03).
   */
  startRect: DOMRect | HTMLElement | (() => DOMRect | HTMLElement | null);

  /**
   * Ending position (use function to track moving targets).
   *
   * Fail-loud: same first-resolution behavior as `startRect` above — a
   * `null`/`undefined` first resolution throws in dev / logs+skips in
   * production, rather than silently no-op'ing (ANIM-03). A target that
   * later disappears DURING flight is unaffected by this and stays a
   * silent complete (see `animate()`'s per-frame re-check).
   */
  endRect: DOMRect | HTMLElement | (() => DOMRect | HTMLElement | null);

  /** Data about the element being animated (for rendering) */
  elementData: FlyingCardData;

  /** Whether to flip the element during flight (default: false) */
  flip?: boolean;

  /** Animation duration in ms (overrides default) */
  duration?: number;

  /** Z-index for the flying element (default: 1000) */
  zIndex?: number;

  /** Element dimensions (default: 60x84) */
  elementSize?: { width: number; height: number };

  /** Hold duration at end position before removing (default: 0) */
  holdDuration?: number;

  /**
   * Container/anchor identity this element flies FROM, for animation-trace
   * assertions in test mode (ANIM-01..03). Optional — `autoWatch` supplies
   * this automatically from its container names; manual `fly()`/`flyMultiple()`
   * calls may omit it (falls back to the `startRect` element's anchor
   * attribute when it's an `HTMLElement`, else stays `undefined` for a raw
   * `DOMRect`/function target).
   */
  from?: string;

  /**
   * Container/anchor identity this element flies TO, for animation-trace
   * assertions in test mode (ANIM-01..03). Same fallback rules as `from`.
   */
  to?: string;

  /**
   * Element identity recorded as the trace's `element` field, for animation-
   * trace assertions in test mode (ANIM-01..03). Distinct from `id` (which is
   * this flight's internal animation-bookkeeping key and, for `autoWatch`, is
   * a generated composite string like `auto-fly-{elementId}-{timestamp}` —
   * not assertable). `autoWatch` supplies the engine element id here
   * automatically; manual `fly()`/`flyMultiple()` calls default to `id`.
   */
  element?: string;
}

/**
 * Options for the flyOnAppear helper
 */
export interface FlyOnAppearOptions<T> {
  /** Reactive element that triggers the animation when it becomes truthy */
  element: Ref<T | null | undefined> | ComputedRef<T | null | undefined>;

  /** Ref to the source element (where the element flies from) */
  sourceRef: Ref<HTMLElement | null>;

  /** Ref to the target element (where the element flies to) */
  targetRef: Ref<HTMLElement | null>;

  /** Function to extract element data for rendering */
  getElementData: (el: T) => FlyingCardData;

  /** Whether to flip the element during flight (default: true) */
  flip?: boolean;

  /** Animation duration in ms (default: 500) */
  duration?: number;

  /** Element dimensions (default: { width: 60, height: 84 }) */
  elementSize?: { width: number; height: number };

  /** Callback when animation completes */
  onComplete?: () => void;
}

/**
 * Container configuration for auto-watch mode
 */
export interface AutoWatchContainer {
  /** Ref to the container DOM element */
  ref: Ref<HTMLElement | null>;

  /** Unique name for this container (used for tracking and routes) */
  name: string;

  /**
   * Game element that corresponds to this container.
   * Used for matching elements in the game view tree.
   * Can be a reactive getter for dynamic matching.
   */
  element?: AutoWatchGameElement | (() => AutoWatchGameElement | null | undefined);
}

/**
 * Count-based route for tracking hidden element movements
 */
export interface CountBasedRoute {
  /** Source container name */
  from: string;

  /** Destination container name */
  to: string;

  /** Function to get element data for the flying element */
  getElementData?: () => FlyingCardData;

  /** Whether to flip during this transition */
  flip?: boolean;
}

/**
 * Auto-watch configuration for automatic cross-container flying animations
 */
export interface AutoWatchOptions {
  /**
   * Reactive getter for the game view tree.
   * The watcher will trigger when this changes.
   */
  gameView: () => AutoWatchGameElement | null | undefined;

  /**
   * Container configurations for tracking element positions.
   * Can be a plain array or a reactive ref/computed for dynamic containers.
   */
  containers: AutoWatchContainer[] | Ref<AutoWatchContainer[]> | ComputedRef<AutoWatchContainer[]>;

  /**
   * Extract element data for rendering the flying element.
   * Called when an element moves between containers.
   */
  getElementData: (element: AutoWatchGameElement) => FlyingCardData;

  /**
   * Routes for tracking elements that become hidden, or move between face-down piles.
   * When elements disappear from a container and another container's count increases,
   * fly from source to destination. A face-down pile's cards carry no stable ids, so
   * auto-watch never follows them one by one: a flight out of one needs a route here.
   */
  countBasedRoutes?: CountBasedRoute[];

  /**
   * Animation duration for auto-watch animations.
   * Overrides the default duration.
   */
  duration?: number;

  /**
   * Stagger delay between multiple simultaneous animations (default: 50ms).
   */
  staggerMs?: number;
}

/**
 * Options for useFlyingElements composable
 */
export interface UseFlyingElementsOptions {
  /** Default animation duration in ms (default: 400) */
  duration?: number;

  /** Default hold duration at end position (default: 0) */
  holdDuration?: number;

  /** Default element size (default: { width: 60, height: 84 }) */
  elementSize?: { width: number; height: number };

  /**
   * Auto-watch configuration for automatic cross-container flying animations.
   * When provided, the composable will watch the game view and automatically
   * trigger flying animations when elements move between containers.
   */
  autoWatch?: AutoWatchOptions;
}

/**
 * Return type for useFlyingElements composable
 */
export interface UseFlyingElementsReturn {
  /** Fly a single element from start to end position */
  fly: (config: FlyConfig) => Promise<void>;

  /** Fly multiple elements with optional stagger delay */
  flyMultiple: (configs: FlyConfig[], staggerMs?: number) => Promise<void>;

  /**
   * Declarative "fly when element appears" helper.
   * Encapsulates the watch, null checks, reduced motion check, and state management.
   */
  flyOnAppear: <T>(options: FlyOnAppearOptions<T>) => { isFlying: Ref<boolean> };

  /** Whether any flying animation is currently running */
  isAnimating: Ref<boolean>;

  /** Currently active flying elements (for rendering in overlay) */
  flyingElements: ComputedRef<FlyingCard[]>;

  /** Cancel all active flying animations */
  cancelAll: () => void;
}

const DEFAULT_DURATION = 400;
const DEFAULT_HOLD_DURATION = 0;
const DEFAULT_ELEMENT_SIZE = { width: 60, height: 84 };
const DEFAULT_Z_INDEX = 1000;

function resolveTarget(
  target: DOMRect | HTMLElement | (() => DOMRect | HTMLElement | null)
): DOMRect | HTMLElement | null {
  return typeof target === 'function' ? target() : target;
}

function rectOf(target: DOMRect | HTMLElement): DOMRect {
  return target instanceof DOMRect ? target : target.getBoundingClientRect();
}

const FLY_ANCHOR_ATTRS = ['data-bs-el-id', 'data-card-id', 'data-piece-id', 'data-element-id'];

function getAnchorId(el: HTMLElement): string | undefined {
  for (const attr of FLY_ANCHOR_ATTRS) {
    const value = el.getAttribute(attr);
    if (value) return value;
  }
  return el.id || undefined;
}

function deriveAnchorId(
  target: DOMRect | HTMLElement | (() => DOMRect | HTMLElement | null)
): string | undefined {
  return target instanceof HTMLElement ? getAnchorId(target) : undefined;
}

function reportMissingFlyTarget(which: 'start' | 'end', id: string): void {
  const message = `Flying element ${which} position resolved to null for fly() config "${id}". Ensure the ${which}Rect target (element, ref, or function) resolves to a real element or DOMRect before calling fly()/flyMultiple().`;
  if (isDevThrowEnabled()) {
    throw new Error(message);
  }
  console.error(`[BoardSmith] ${message}`);
}

/**
 * Unified flying elements composable.
 *
 * Provides methods for flying elements between positions with optional flipping.
 *
 * @param options - Configuration options
 * @returns Flying element controls
 */
export function useFlyingElements(
  options: UseFlyingElementsOptions = {}
): UseFlyingElementsReturn {
  const {
    duration: defaultDuration = DEFAULT_DURATION,
    holdDuration: defaultHoldDuration = DEFAULT_HOLD_DURATION,
    elementSize: defaultElementSize = DEFAULT_ELEMENT_SIZE,
  } = options;

  const flyingCards = shallowRef<FlyingCard[]>([]);
  const activeAnimations = new Map<string, { cancel: () => void }>();
  const isAnimating = ref(false);
  const boardInteraction = tryUseBoardInteraction();
  const boardZoom = injectBoardZoom();

  function zoomOf(target: DOMRect | HTMLElement): number {
    return target instanceof DOMRect ? boardZoom.value : boardZoomAt(target);
  }

  async function fly(config: FlyConfig): Promise<void> {
    const {
      id,
      startRect: startTarget,
      endRect: endTarget,
      elementData: cardData,
      flip = false,
      duration = defaultDuration,
      zIndex = DEFAULT_Z_INDEX,
      elementSize = defaultElementSize,
      holdDuration = defaultHoldDuration,
      from: fromOverride,
      to: toOverride,
      element: elementOverride,
    } = config;

    const start = resolveTarget(startTarget);
    if (!start) {
      reportMissingFlyTarget('start', id);
      return;
    }
    const initialEnd = resolveTarget(endTarget);
    if (!initialEnd) {
      reportMissingFlyTarget('end', id);
      return;
    }
    const startRect = rectOf(start);
    const initialEndRect = rectOf(initialEnd);

    if (isAnimationTestModeEnabled()) {
      recordTrace({
        kind: 'fly',
        element: elementOverride ?? id,
        from: fromOverride ?? deriveAnchorId(startTarget),
        to: toOverride ?? deriveAnchorId(endTarget),
        meta: { startRect, endRect: initialEndRect },
      });
      return;
    }

    if (prefersReducedMotion.value) {
      return;
    }

    const startZoom = zoomOf(start);

    const cardWidth = elementSize.width;
    const cardHeight = elementSize.height;

    const startCenterX = startRect.left + startRect.width / 2;
    const startCenterY = startRect.top + startRect.height / 2;
    const startX = startCenterX - cardWidth / 2;
    const startY = startCenterY - cardHeight / 2;

    const startFlipped = cardData.faceUp === false;

    // The flight moves it by transform alone, so no frame makes the page lay out again.
    const flyingCard = shallowReactive<FlyingCard>({
      id,
      cardData,
      style: {
        position: 'fixed',
        left: `${startX}px`,
        top: `${startY}px`,
        width: `${cardWidth}px`,
        height: `${cardHeight}px`,
        transform: `rotateY(0deg) scale(${startZoom})`,
        transition: 'none',
        zIndex,
        pointerEvents: 'none',
      },
      isFlipped: startFlipped,
      progress: 0,
    });

    flyingCards.value = [...flyingCards.value, flyingCard];
    isAnimating.value = true;

    return new Promise<void>((resolve) => {
      let cancelled = false;
      let animationFrameId: number;
      const startTime = performance.now();

      const finish = () => {
        flyingCards.value = flyingCards.value.filter((c) => c.id !== id);
        activeAnimations.delete(id);
        updateAnimatingState();
        resolve();
      };

      const cancel = () => {
        cancelled = true;
        if (animationFrameId) {
          cancelAnimationFrame(animationFrameId);
        }
        finish();
      };

      activeAnimations.set(id, { cancel });

      function animate(currentTime: number) {
        if (cancelled) return;

        const elapsed = currentTime - startTime;
        const rawProgress = Math.min(elapsed / duration, 1);
        const progress = easeOutCubic(rawProgress);

        const end = resolveTarget(endTarget);
        if (!end) {
          finish();
          return;
        }

        const endRect = rectOf(end);
        const scale = startZoom + (zoomOf(end) - startZoom) * progress;

        const endCenterX = endRect.left + endRect.width / 2;
        const endCenterY = endRect.top + endRect.height / 2;

        const currentCenterX = startCenterX + (endCenterX - startCenterX) * progress;
        const currentCenterY = startCenterY + (endCenterY - startCenterY) * progress;

        const flipRotation = flip ? progress * 180 : 0;

        // A new style object: Vue skips a style it has already applied by reference.
        flyingCard.style = {
          ...flyingCard.style,
          transform: `translate(${currentCenterX - startCenterX}px, ${currentCenterY - startCenterY}px) rotateY(${flipRotation}deg) scale(${scale})`,
        };
        flyingCard.progress = progress;

        if (rawProgress < 1) {
          animationFrameId = requestAnimationFrame(animate);
        } else if (holdDuration > 0) {
          const holdStartTime = performance.now();

          function animateHold(holdTime: number) {
            if (cancelled) return;

            const holdElapsed = holdTime - holdStartTime;
            const holdProgress = Math.min(holdElapsed / holdDuration, 1);
            const opacity = 1 - holdProgress;

            flyingCard.style = { ...flyingCard.style, opacity };

            if (holdProgress < 1) {
              animationFrameId = requestAnimationFrame(animateHold);
            } else {
              finish();
            }
          }

          animationFrameId = requestAnimationFrame(animateHold);
        } else {
          finish();
        }
      }

      animationFrameId = requestAnimationFrame(animate);
    });
  }

  function updateAnimatingState() {
    isAnimating.value = flyingCards.value.length > 0;
  }

  async function flyMultiple(configs: FlyConfig[], staggerMs: number = 50): Promise<void> {
    if (configs.length === 0) {
      return;
    }

    const promises: Promise<void>[] = [];

    for (let i = 0; i < configs.length; i++) {
      if (staggerMs > 0 && i > 0 && !isAnimationTestModeEnabled()) {
        await new Promise((r) => setTimeout(r, staggerMs));
      }
      promises.push(fly(configs[i]));
    }

    await Promise.all(promises);
  }

  // A counter, not a timestamp: two flights in one millisecond would share an id and remove each other's ghost.
  let appearFlightCount = 0;

  function flyOnAppear<T>(appearOptions: FlyOnAppearOptions<T>): { isFlying: Ref<boolean> } {
    const {
      element,
      sourceRef,
      targetRef,
      getElementData,
      flip = true,
      duration = 500,
      elementSize = defaultElementSize,
      onComplete,
    } = appearOptions;

    const isFlying = ref(false);

    watch(
      () => element.value,
      async (newElement, oldElement) => {
        if (!newElement || oldElement) return;

        const sourceRect = sourceRef.value?.getBoundingClientRect();
        const targetRect = targetRef.value?.getBoundingClientRect();

        if (!sourceRect || !targetRect) return;

        const elementData = getElementData(newElement);

        isFlying.value = true;

        await fly({
          id: `fly-appear-${++appearFlightCount}`,
          startRect: sourceRect,
          endRect: () => targetRef.value ?? targetRect,
          elementData,
          flip,
          duration,
          elementSize,
        });

        isFlying.value = false;
        onComplete?.();
      }
    );

    return { isFlying };
  }

  function cancelAll(): void {
    for (const { cancel } of activeAnimations.values()) {
      cancel();
    }
    activeAnimations.clear();
    flyingCards.value = [];
    isAnimating.value = false;
  }

  // Frames from fly() keep running after unmount unless the owner's scope cancels them (#749).
  onScopeDispose(cancelAll, true);

  if (options.autoWatch) {
    const {
      gameView,
      containers,
      getElementData: autoWatchGetElementData,
      countBasedRoutes = [],
      duration: autoWatchDuration = defaultDuration,
      staggerMs = 50,
    } = options.autoWatch;

    function getContainers(): AutoWatchContainer[] {
      if (isRef(containers)) {
        return containers.value;
      }
      return containers;
    }

    const elementLocations = new Map<number, string>();
    const elementDataCache = new Map<number, { element: AutoWatchGameElement; wasHidden: boolean }>();
    const containerCounts = new Map<string, number>();

    function mapElementContainers(
      containerElements: Map<string, AutoWatchGameElement | null>
    ): Map<number, string> {
      const result = new Map<number, string>();
      function visit(element: AutoWatchGameElement, name: string): void {
        for (const child of element.children ?? []) {
          if (!result.has(child.id)) result.set(child.id, name);
          visit(child, name);
        }
      }
      for (const [name, containerEl] of containerElements) {
        if (containerEl) visit(containerEl, name);
      }
      return result;
    }

    function collectElements(
      root: AutoWatchGameElement,
      elementContainers: Map<number, string>,
      result: Map<number, { element: AutoWatchGameElement; container: string | null; isHidden: boolean }>
    ): void {
      const container = elementContainers.get(root.id) ?? null;

      if ((container || elementLocations.has(root.id)) && !isPlaceholderId(root.id)) {
        result.set(root.id, { element: root, container, isHidden: isHiddenPlaceholder(root) });
      }

      for (const child of root.children ?? []) {
        collectElements(child, elementContainers, result);
      }
    }

    function getContainerElement(container: AutoWatchContainer): AutoWatchGameElement | null {
      if (!container.element) return null;
      if (typeof container.element === 'function') {
        return container.element() ?? null;
      }
      return container.element;
    }

    function visibilityChanged(element: AutoWatchGameElement): boolean {
      const cached = elementDataCache.get(element.id);
      const wasHidden = cached?.wasHidden ?? false;
      const isHidden = isHiddenPlaceholder(element);
      return wasHidden !== isHidden;
    }

    function flightBetween(
      from: string,
      to: string,
      key: string,
      elementData: FlyingCardData,
      flip: boolean,
      element?: string,
    ): FlyConfig | null {
      const fromRef = getContainers().find((c) => c.name === from)?.ref;
      const toRef = getContainers().find((c) => c.name === to)?.ref;
      if (!fromRef?.value || !toRef?.value) return null;
      return {
        id: `auto-fly-${key}-${Date.now()}`,
        startRect: fromRef.value.getBoundingClientRect(),
        endRect: () => toRef.value ?? null,
        elementData,
        flip,
        duration: autoWatchDuration,
        from,
        to,
        element,
      };
    }

    const stopWatcher = watch(
      gameView,
      async (newView, oldView) => {
        if (!newView) return;
        // No blanket reduced-motion return here: each fly() checks test mode first, so test mode still records traces.

        const containerElements = new Map<string, AutoWatchGameElement | null>();
        for (const container of getContainers()) {
          const el = getContainerElement(container);
          containerElements.set(container.name, el);
        }

        const currentElements = new Map<number, { element: AutoWatchGameElement; container: string | null; isHidden: boolean }>();
        collectElements(newView, mapElementContainers(containerElements), currentElements);


        const currentCounts = new Map<string, number>();
        for (const container of getContainers()) {
          const el = getContainerElement(container);
          currentCounts.set(container.name, getElementCount(el));
        }

        if (!oldView) {
          for (const [id, { container, element, isHidden }] of currentElements) {
            if (container) {
              elementLocations.set(id, container);
              elementDataCache.set(id, { element, wasHidden: isHidden });
            }
          }
          for (const [name, count] of currentCounts) {
            containerCounts.set(name, count);
          }
          return;
        }

        const flyConfigs: FlyConfig[] = [];
        const lastDroppedElementId = boardInteraction?.consumeLastDroppedElementId() ?? null;
        const appeared: { id: number; element: AutoWatchGameElement; container: string }[] = [];

        for (const [id, { element, container: newContainer, isHidden }] of currentElements) {
          const oldContainer = elementLocations.get(id);
          if (!oldContainer && newContainer && !isHidden) appeared.push({ id, element, container: newContainer });

          if (oldContainer && newContainer && oldContainer !== newContainer) {
            // Skip only the animation of a just-dropped element, never the tracking below, or the next update flies a phantom move.
            if (lastDroppedElementId !== id) {
              const flight = flightBetween(oldContainer, newContainer, `${id}`, autoWatchGetElementData(element), visibilityChanged(element), String(id));
              if (flight) flyConfigs.push(flight);
            }
          }

          if (newContainer) {
            elementLocations.set(id, newContainer);
            elementDataCache.set(id, { element, wasHidden: isHidden });
          } else {
            elementLocations.delete(id);
            elementDataCache.delete(id);
          }
        }

        for (const [id, oldContainer] of elementLocations) {
          if (!currentElements.has(id)) {
            const cachedData = elementDataCache.get(id);

            for (const route of countBasedRoutes) {
              if (route.from !== oldContainer) continue;

              const oldCount = containerCounts.get(route.to) ?? 0;
              const newCount = currentCounts.get(route.to) ?? 0;

              if (newCount > oldCount) {
                const elementData = route.getElementData?.() ??
                  (cachedData ? autoWatchGetElementData(cachedData.element) : { faceUp: false });
                const flight = flightBetween(route.from, route.to, `count-${id}`, elementData, route.flip ?? true, String(id));
                if (flight) flyConfigs.push(flight);
              }
            }

            elementLocations.delete(id);
            elementDataCache.delete(id);
          }
        }

        const flightsBetween = (from: string | null, to: string | null) =>
          flyConfigs.filter((c) => (from === null || c.from === from) && (to === null || c.to === to)).length;
        const gained = (name: string) => (currentCounts.get(name) ?? 0) - (containerCounts.get(name) ?? 0);
        for (const { id, element, container } of appeared) {
          if (flightsBetween(null, container) >= gained(container)) continue;
          const route = countBasedRoutes.find((r) => r.to === container && -gained(r.from) > flightsBetween(r.from, null));
          const flight = route && flightBetween(
            route.from, container, `appear-${id}`, { ...autoWatchGetElementData(element), faceUp: false }, route.flip ?? true, String(id),
          );
          if (flight) flyConfigs.push(flight);
        }

        for (const route of countBasedRoutes) {
          const owed = Math.min(-gained(route.from) - flightsBetween(route.from, null), gained(route.to) - flightsBetween(null, route.to));
          for (let i = 0; i < owed; i++) {
            const elementData = route.getElementData?.() ?? { faceUp: false };
            const flight = flightBetween(route.from, route.to, `count-${route.from}-${route.to}-${i}`, elementData, route.flip ?? true);
            if (flight) flyConfigs.push(flight);
          }
        }

        for (const [name, count] of currentCounts) {
          containerCounts.set(name, count);
        }

        if (flyConfigs.length > 0) {
          await flyMultiple(flyConfigs, staggerMs);
        }
      },
      { deep: false }
    );

    onUnmounted(stopWatcher);
  }

  return {
    fly,
    flyMultiple,
    flyOnAppear,
    isAnimating,
    flyingElements: computed(() => flyingCards.value),
    cancelAll,
  };
}

