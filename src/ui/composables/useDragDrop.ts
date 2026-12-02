import { anchorAttrs, tryUseBoardInteraction, type ElementRef } from './useBoardInteraction.js';
import { startPointerDrag } from './pointerDrag.js';
import { devWarn } from '../../utils/dev.js';
import { syncReducedMotionClass } from './reducedMotion.js';

const warnNoProvider = (): void =>
  devWarn(
    'useDragDrop-no-provider',
    'useDragDrop() drag-and-drop is inactive because there is no <GameShell> ' +
      'board-interaction provider. Render this component inside <GameShell> ' +
      '(or use tryUseBoardInteraction() directly if drag-and-drop is optional here).'
  );

/**
 * What `drag()` spreads onto a draggable element. `onClick` chooses it, the tap
 * path, and is always there; `onPointerdown` and the style that keeps the browser
 * from scrolling under a finger are there only while the element may drag.
 */
export interface DragProps {
  onClick: (e: MouseEvent) => void;
  onPointerdown?: (e: PointerEvent) => void;
  style?: { touchAction: 'none'; userSelect: 'none' };
}

/**
 * What `drop()` spreads onto a drop target: its anchor attributes, which the
 * drag hit-tests to find the target under the pointer, and a click that chooses
 * it, the tap path.
 */
export interface DropProps {
  onClick: (e: MouseEvent) => void;
  [anchorAttribute: `data-${string}`]: string;
}

/**
 * Options for drag binding.
 */
export interface DragOptions {
  /** Condition for enabling drag. Can be a boolean or a function returning boolean. */
  when?: boolean | (() => boolean);
  /** Called when drag starts */
  onDragStart?: () => void;
  /** Called when drag ends (regardless of drop success) */
  onDragEnd?: () => void;
}

/**
 * CSS classes for draggable elements.
 * Apply with :class="drag(...).classes" or :class="dragClasses(...)"
 */
export interface DragClasses {
  /** True when element can be dragged (`when` passes and it is not a disabled candidate) */
  'bs-draggable': boolean;
  /** True when element is currently being dragged */
  'bs-dragging': boolean;
}

/**
 * CSS classes for drop target elements.
 * Apply with :class="drop(...).classes" or :class="dropClasses(...)"
 */
export interface DropClasses {
  /** True when element is a valid drop target for the current drag */
  'bs-drop-target': boolean;
  /** True when a dragged element is hovering over this drop target */
  'bs-drop-hover': boolean;
}

/**
 * Combined result from drag() helper - includes props and classes.
 */
export interface DragResult {
  /** Props to spread onto the element: no drag handler while it may not drag. */
  props: DragProps;
  /** Classes to apply to the element */
  classes: DragClasses;
}

/**
 * Combined result from drop() helper - includes props and classes.
 */
export interface DropResult {
  /** Props to spread onto the element */
  props: DropProps;
  /** Classes to apply to the element */
  classes: DropClasses;
}

export interface UseDragDropReturn {
  /**
   * Returns props to make an element draggable. Honors `options.when` (UIX-04)
   * and the board's rule that a disabled candidate drags for nothing (#1299):
   * when either refuses, it returns only the click handler.
   */
  dragProps: (ref: ElementRef, options?: DragOptions) => DragProps;
  /** Returns props to make an element a drop target */
  dropProps: (ref: ElementRef) => DropProps;
  /** Check if an element is currently being dragged */
  isDragging: (ref: ElementRef) => boolean;
  /** Check if an element is a valid drop target */
  isDropTarget: (ref: ElementRef) => boolean;
  /** Check if a dragged element is hovering over this drop target */
  isOver: (ref: ElementRef) => boolean;
  /**
   * PIT OF SUCCESS: Combined props + classes for draggable elements.
   * Returns props (conditional) and CSS classes in one call.
   * @example
   * <div v-bind="drag({ id: card.id }, { when: canDrag }).props"
   *      :class="drag({ id: card.id }, { when: canDrag }).classes">
   */
  drag: (ref: ElementRef, options?: DragOptions) => DragResult;
  /**
   * PIT OF SUCCESS: Combined props + classes for drop targets.
   * Returns props and CSS classes in one call.
   * @example
   * <div v-bind="drop({ id: zone.id }).props"
   *      :class="drop({ id: zone.id }).classes">
   */
  drop: (ref: ElementRef) => DropResult;
  /** Returns just the CSS classes for draggable elements */
  dragClasses: (ref: ElementRef, options?: DragOptions) => DragClasses;
  /** Returns just the CSS classes for drop targets */
  dropClasses: (ref: ElementRef) => DropClasses;
}

export function useDragDrop(): UseDragDropReturn {
  syncReducedMotionClass();
  const boardInteraction = tryUseBoardInteraction();

  const dragProps = (ref: ElementRef, options?: DragOptions): DragProps => propsFor(ref, mayDrag(ref, options), options);

  const choose = (ref: ElementRef) => (e: MouseEvent) => {
    if (!boardInteraction) return warnNoProvider();
    if (!boardInteraction.isSelectableElement(ref) || boardInteraction.isDisabledElement(ref)) return;
    e.stopPropagation();
    boardInteraction.triggerElementSelect(ref);
  };

  const propsFor = (ref: ElementRef, draggable: boolean, options?: DragOptions): DragProps =>
    draggable
      ? {
          onClick: choose(ref),
          onPointerdown: (e: PointerEvent) => {
            if (!boardInteraction) return warnNoProvider();
            startPointerDrag(e, ref, boardInteraction, options);
          },
          style: { touchAction: 'none', userSelect: 'none' },
        }
      : { onClick: choose(ref) };

  const dropProps = (ref: ElementRef): DropProps => ({ ...anchorAttrs(ref, 'drop-target'), onClick: choose(ref) });

  const isDragging = (ref: ElementRef): boolean => {
    if (!boardInteraction) {
      warnNoProvider();
      return false;
    }
    return boardInteraction.isDraggedElement(ref);
  };

  const isDropTarget = (ref: ElementRef): boolean => {
    if (!boardInteraction) {
      warnNoProvider();
      return false;
    }
    return boardInteraction.isDropTarget(ref);
  };

  const isOver = (ref: ElementRef): boolean => {
    if (!boardInteraction) {
      warnNoProvider();
      return false;
    }
    return boardInteraction.isHoveredDropTarget(ref);
  };

  const evalCondition = (options?: DragOptions): boolean => {
    if (options?.when === undefined) return true;
    return typeof options.when === 'function' ? options.when() : options.when;
  };

  const mayDrag = (ref: ElementRef, options?: DragOptions): boolean =>
    evalCondition(options) && (boardInteraction?.canStartDrag(ref) ?? true);

  const dragClasses = (ref: ElementRef, options?: DragOptions): DragClasses =>
    classesFor(ref, mayDrag(ref, options));

  const classesFor = (ref: ElementRef, draggable: boolean): DragClasses => ({
    'bs-draggable': draggable,
    'bs-dragging': isDragging(ref),
  });

  const dropClasses = (ref: ElementRef): DropClasses => ({
    'bs-drop-target': isDropTarget(ref),
    'bs-drop-hover': isOver(ref),
  });

  const drag = (ref: ElementRef, options?: DragOptions): DragResult => {
    const draggable = mayDrag(ref, options);
    return { props: propsFor(ref, draggable, options), classes: classesFor(ref, draggable) };
  };

  const drop = (ref: ElementRef): DropResult => ({
    props: dropProps(ref),
    classes: dropClasses(ref),
  });

  return {
    dragProps,
    dropProps,
    isDragging,
    isDropTarget,
    isOver,
    drag,
    drop,
    dragClasses,
    dropClasses,
  };
}
