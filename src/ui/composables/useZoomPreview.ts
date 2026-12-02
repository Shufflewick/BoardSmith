import { ref, reactive, onMounted, onUnmounted } from 'vue';
import { devWarn } from '../../utils/dev.js';

export interface CardPreviewData {
  /** Card rank (e.g., 'A', '5', 'K') */
  rank?: string;
  /** Card suit (e.g., 'H', 'S', 'C', 'D') */
  suit?: string;
  /** Face image - can be URL string or sprite object */
  faceImage?: unknown;
  /** Back image - can be URL string or sprite object */
  backImage?: unknown;
  /** Whether to show the back of the card */
  showBack?: boolean;
  /** Optional label to display */
  label?: string;
  /** Original card width in pixels (for non-standard shapes) */
  width?: number;
  /** Original card height in pixels (for non-standard shapes) */
  height?: number;
}

export interface DiePreviewData {
  /** Number of sides (4, 6, 8, 10, 12, or 20) */
  sides: 4 | 6 | 8 | 10 | 12 | 20;
  /** Current face value */
  value: number;
  /** Die color (CSS color string) */
  color?: string;
  /** Custom face labels (optional) */
  faceLabels?: string[];
  /** Custom face images (optional) */
  faceImages?: string[];
}

export interface PreviewState {
  /** Whether the preview is currently visible */
  visible: boolean;
  /** X position for the preview */
  x: number;
  /** Y position for the preview */
  y: number;
  /** The card data to display (if using data-card-preview) */
  cardData: CardPreviewData | null;
  /** The die data to display (if using data-die-preview) */
  dieData: DiePreviewData | null;
  /** The cloned element to display (if no card/die data) */
  clonedElement: HTMLElement | null;
  /** Scale factor for the preview */
  scale: number;
  /** Original element width (for sizing the wrapper in clone mode) */
  originalWidth: number;
  /** Original element height (for sizing the wrapper in clone mode) */
  originalHeight: number;
}

export interface ZoomPreviewReturn {
  /** The current preview state */
  previewState: PreviewState;
}

const ZOOMABLE = '[data-card-preview], [data-card-id], .card, .card-back, .card-container, .deck-card, .hand-card, [data-die-preview], [data-die-id], .die-container';

const isAltPressed = ref(false);

const globalsCleanupMap = new WeakMap<Window, () => void>();

let globalsAttached = false;
let instanceCount = 0;

function attachGlobals() {
  if (globalsAttached) return;

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Alt') {
      isAltPressed.value = true;
    }
  };

  const handleKeyUp = (e: KeyboardEvent) => {
    if (e.key === 'Alt') {
      isAltPressed.value = false;
    }
  };

  const handleBlur = () => {
    isAltPressed.value = false;
  };

  window.addEventListener('keydown', handleKeyDown);
  window.addEventListener('keyup', handleKeyUp);
  window.addEventListener('blur', handleBlur);

  // A long press on a zoomable element must show the zoom, not the iOS callout or a text selection.
  const touchStyle = document.head.appendChild(document.createElement('style'));
  touchStyle.textContent = `:is(${ZOOMABLE}) { -webkit-touch-callout: none; -webkit-user-select: none; user-select: none; }`;

  globalsAttached = true;

  globalsCleanupMap.set(window, () => {
    window.removeEventListener('keydown', handleKeyDown);
    window.removeEventListener('keyup', handleKeyUp);
    window.removeEventListener('blur', handleBlur);
    touchStyle.remove();
    globalsAttached = false;
  });
}

function detachGlobals() {
  const cleanup = globalsCleanupMap.get(window);
  if (cleanup) {
    cleanup();
    globalsCleanupMap.delete(window);
  }
  // isAltPressed outlives every instance, so left true the next mount would think Alt is held and zoom the first card touched.
  isAltPressed.value = false;
}

export function useZoomPreview(): ZoomPreviewReturn {
  const scale = 2.5;

  const previewState = reactive<PreviewState>({
    visible: false,
    x: 0,
    y: 0,
    cardData: null,
    dieData: null,
    clonedElement: null,
    scale,
    originalWidth: 0,
    originalHeight: 0,
  });

  let currentHoveredElement: HTMLElement | null = null;
  let currentMouseEvent: MouseEvent | null = null;

  let longPressTimer: ReturnType<typeof setTimeout> | null = null;
  let touchStartPos: { x: number; y: number } | null = null;
  let pressedCard: HTMLElement | null = null;
  const LONG_PRESS_DURATION = 400;
  const TOUCH_MOVE_THRESHOLD = 10;

  const PREVIEW_OFFSET = 20;

  // Vue scoped styles do not apply to a clone teleported outside its component, so the computed styles are copied over.
  function copyVisualStyles(element: HTMLElement, original: HTMLElement) {
    const computed = window.getComputedStyle(original);

    element.style.backgroundColor = computed.backgroundColor;
    element.style.backgroundImage = computed.backgroundImage;
    element.style.backgroundPosition = computed.backgroundPosition;
    element.style.backgroundSize = computed.backgroundSize;
    element.style.backgroundRepeat = computed.backgroundRepeat;
    element.style.border = computed.border;
    element.style.borderRadius = computed.borderRadius;
    element.style.boxShadow = computed.boxShadow;
    element.style.color = computed.color;
    element.style.fontSize = computed.fontSize;
    element.style.fontWeight = computed.fontWeight;
    element.style.textAlign = computed.textAlign;
  }

  // transform: scale() does not scale background-position or background-size, so CSS sprites are rescaled by hand.
  function scaleSpriteBackground(element: HTMLElement, original: HTMLElement, scaleFactor: number) {
    const computed = window.getComputedStyle(original);
    const bgImage = computed.backgroundImage;
    const bgPosition = computed.backgroundPosition;
    const bgSize = computed.backgroundSize;

    if (!bgImage || bgImage === 'none') return;

    if (bgPosition && bgPosition !== '0% 0%' && bgPosition !== '0px 0px') {
      const scaled = scalePixelPair(bgPosition, scaleFactor);
      if (scaled) element.style.backgroundPosition = scaled;
    }

    if (bgSize && bgSize !== 'auto' && bgSize !== 'cover' && bgSize !== 'contain') {
      const scaled = scalePixelPair(bgSize, scaleFactor);
      if (scaled) element.style.backgroundSize = scaled;
    }
  }

  function scalePixelPair(value: string, factor: number): string | undefined {
    const match = value.match(/(-?\d+(?:\.\d+)?)(px|%)\s+(-?\d+(?:\.\d+)?)(px|%)/);
    if (!match) return undefined;
    const scaled = (amount: string, unit: string) => `${unit === 'px' ? parseFloat(amount) * factor : parseFloat(amount)}${unit}`;
    return `${scaled(match[1], match[2])} ${scaled(match[3], match[4])}`;
  }

  function warnMalformedPreviewAttribute(
    element: HTMLElement,
    attribute: string,
    value: string,
    error: unknown
  ): void {
    const where = element.tagName.toLowerCase() +
      (element.id ? `#${element.id}` : '') +
      (element.className ? `.${String(element.className).split(/\s+/).filter(Boolean).join('.')}` : '');
    devWarn(
      `zoom-preview-malformed:${attribute}:${where}`,
      `<${where}> has a ${attribute} attribute that is not valid JSON, so the zoom preview ` +
      `cannot use it. Serialize the payload with JSON.stringify(...).\n` +
      `  Attribute: ${value.length > 200 ? `${value.slice(0, 200)}…` : value}\n` +
      `  Parse error: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  function showPreviewFromElement(element: HTMLElement, event: MouseEvent) {
    if (!isAltPressed.value) return;

    const dieDataAttr = element.getAttribute('data-die-preview');
    if (dieDataAttr) {
      try {
        previewState.dieData = JSON.parse(dieDataAttr);
        previewState.cardData = null;
        previewState.clonedElement = null;
        previewState.visible = true;
        updatePosition(event);
        return;
      } catch (error) {
        warnMalformedPreviewAttribute(element, 'data-die-preview', dieDataAttr, error);
      }
    }

    const cardDataAttr = element.getAttribute('data-card-preview');
    if (cardDataAttr) {
      try {
        previewState.cardData = JSON.parse(cardDataAttr);
        previewState.dieData = null;
        previewState.clonedElement = null;
      } catch (error) {
        warnMalformedPreviewAttribute(element, 'data-card-preview', cardDataAttr, error);
        previewState.cardData = { label: cardDataAttr };
        previewState.dieData = null;
        previewState.clonedElement = null;
      }
    } else {
      const clone = element.cloneNode(true) as HTMLElement;
      const rect = element.getBoundingClientRect();

      previewState.originalWidth = rect.width;
      previewState.originalHeight = rect.height;

      clone.classList.remove('selectable', 'selected', 'clickable', 'action-selectable');
      clone.style.cursor = 'default';
      clone.style.pointerEvents = 'none';
      clone.style.transform = 'none';
      clone.style.transition = 'none';
      clone.style.animation = 'none';
      clone.style.margin = '0';
      clone.style.position = 'relative';

      copyVisualStyles(clone, element);

      scaleSpriteBackground(clone, element, scale);

      const originalChildren = element.querySelectorAll('*');
      const cloneChildren = clone.querySelectorAll('*');

      cloneChildren.forEach((cloneChild, index) => {
        const el = cloneChild as HTMLElement;
        const originalChild = originalChildren[index] as HTMLElement;

        el.style.transform = 'none';
        el.style.transition = 'none';
        el.style.animation = 'none';

        if (originalChild) {
          copyVisualStyles(el, originalChild);
          scaleSpriteBackground(el, originalChild, scale);
        }
      });

      previewState.cardData = null;
      previewState.dieData = null;
      previewState.clonedElement = clone;
    }

    previewState.visible = true;
    updatePosition(event);
  }

  function hidePreview() {
    previewState.visible = false;
    previewState.cardData = null;
    previewState.dieData = null;
    previewState.clonedElement = null;
  }

  function updatePosition(event: MouseEvent) {
    if (!previewState.visible) return;

    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;

    const previewWidth = 80 * scale;
    const previewHeight = 120 * scale;

    let x = event.clientX + PREVIEW_OFFSET;
    let y = event.clientY + PREVIEW_OFFSET;

    if (x + previewWidth > viewportWidth - 10) {
      x = event.clientX - previewWidth - PREVIEW_OFFSET;
    }

    if (y + previewHeight > viewportHeight - 10) {
      y = event.clientY - previewHeight - PREVIEW_OFFSET;
    }

    x = Math.max(10, x);
    y = Math.max(10, y);

    previewState.x = x;
    previewState.y = y;
  }

  function findCardElement(target: EventTarget | null): HTMLElement | null {
    return target instanceof Element ? target.closest<HTMLElement>(ZOOMABLE) : null;
  }

  function handleMouseOver(event: MouseEvent) {
    const cardElement = findCardElement(event.target);

    if (cardElement) {
      currentHoveredElement = cardElement;
      currentMouseEvent = event;

      if (isAltPressed.value) {
        showPreviewFromElement(cardElement, event);
      }
    }
  }

  function handleMouseOut(event: MouseEvent) {
    const cardElement = findCardElement(event.target);

    const relatedCard = findCardElement(event.relatedTarget);
    if (cardElement && relatedCard !== cardElement) {
      if (currentHoveredElement === cardElement) {
        currentHoveredElement = null;
        currentMouseEvent = null;
        hidePreview();
      }
    }
  }

  function handleMouseMove(event: MouseEvent) {
    const cardElement = findCardElement(event.target);

    if (cardElement) {
      currentMouseEvent = event;
      if (previewState.visible) {
        updatePosition(event);
      }
    }
  }

  function handleAltKeyDown() {
    if (currentHoveredElement && currentMouseEvent) {
      showPreviewFromElement(currentHoveredElement, currentMouseEvent);
    }
  }

  function handleAltKeyUp() {
    hidePreview();
  }

  function cancelLongPress() {
    if (longPressTimer) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
    touchStartPos = null;
  }

  function handleTouchStart(event: TouchEvent) {
    const touch = event.touches[0];
    const cardElement = findCardElement(event.target);
    pressedCard = cardElement;

    if (cardElement) {
      cancelLongPress();
      touchStartPos = { x: touch.clientX, y: touch.clientY };

      longPressTimer = setTimeout(() => {
        const syntheticEvent = {
          clientX: touch.clientX,
          clientY: touch.clientY,
        } as MouseEvent;

        const wasAltPressed = isAltPressed.value;
        isAltPressed.value = true;
        showPreviewFromElement(cardElement, syntheticEvent);
        isAltPressed.value = wasAltPressed;
      }, LONG_PRESS_DURATION);
    }
  }

  function handleTouchMove(event: TouchEvent) {
    if (!touchStartPos || !longPressTimer) return;

    const touch = event.touches[0];
    const deltaX = Math.abs(touch.clientX - touchStartPos.x);
    const deltaY = Math.abs(touch.clientY - touchStartPos.y);

    if (deltaX > TOUCH_MOVE_THRESHOLD || deltaY > TOUCH_MOVE_THRESHOLD) {
      cancelLongPress();
    }

    if (previewState.visible) {
      const syntheticEvent = {
        clientX: touch.clientX,
        clientY: touch.clientY,
      } as MouseEvent;
      updatePosition(syntheticEvent);
    }
  }

  function handleTouchEnd() {
    pressedCard = null;
    cancelLongPress();
    hidePreview();
  }

  // A long press opens the context menu on Android; on a zoomable element it shows the zoom instead. A right-click keeps its menu.
  function handleContextMenu(event: MouseEvent) {
    if (pressedCard && findCardElement(event.target) === pressedCard) event.preventDefault();
  }

  let removeContainerListeners: (() => void) | null = null;

  onMounted(() => {
    instanceCount++;
    attachGlobals();

    const container = document.body;

    container.addEventListener('mouseover', handleMouseOver);
    container.addEventListener('mouseout', handleMouseOut);
    container.addEventListener('mousemove', handleMouseMove);

    container.addEventListener('touchstart', handleTouchStart, { passive: true });
    container.addEventListener('touchmove', handleTouchMove, { passive: true });
    container.addEventListener('touchend', handleTouchEnd);
    container.addEventListener('touchcancel', handleTouchEnd);
    container.addEventListener('contextmenu', handleContextMenu);

    const checkAlt = (e: KeyboardEvent) => {
      if (e.key !== 'Alt') return;
      if (e.type === 'keydown') handleAltKeyDown();
      else handleAltKeyUp();
    };

    window.addEventListener('keydown', checkAlt);
    window.addEventListener('keyup', checkAlt);

    removeContainerListeners = () => {
      container.removeEventListener('mouseover', handleMouseOver);
      container.removeEventListener('mouseout', handleMouseOut);
      container.removeEventListener('mousemove', handleMouseMove);
      container.removeEventListener('touchstart', handleTouchStart);
      container.removeEventListener('touchmove', handleTouchMove);
      container.removeEventListener('touchend', handleTouchEnd);
      container.removeEventListener('touchcancel', handleTouchEnd);
      container.removeEventListener('contextmenu', handleContextMenu);
      window.removeEventListener('keydown', checkAlt);
      window.removeEventListener('keyup', checkAlt);
      pressedCard = null;
      cancelLongPress();
    };
  });

  onUnmounted(() => {
    instanceCount--;
    if (instanceCount === 0) {
      detachGlobals();
    }

    removeContainerListeners?.();
    removeContainerListeners = null;

    previewState.visible = false;
    currentHoveredElement = null;
    currentMouseEvent = null;
  });

  return { previewState };
}
