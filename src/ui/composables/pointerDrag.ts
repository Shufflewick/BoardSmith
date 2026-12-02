// Native HTML5 drag never starts from a touch (#1605); a draggable needs touch-action: none or the browser scrolls instead.
import { watch } from 'vue';
import { ANCHOR_SELECTOR, anchoredRef, type BoardInteraction, type ElementRef } from './useBoardInteraction.js';

export const DRAG_THRESHOLD = 6;

export interface PointerDragHooks {
  onDragStart?: () => void;
  onDragEnd?: () => void;
}

function dropTargetAt(doc: Document, x: number, y: number, board: BoardInteraction): { node: Element; ref: ElementRef } | null {
  for (let node = doc.elementFromPoint(x, y)?.closest(ANCHOR_SELECTOR); node; node = node.parentElement?.closest(ANCHOR_SELECTOR)) {
    const ref = anchoredRef(node);
    if (board.isDropTarget(ref)) return { node, ref };
  }
  return null;
}

const claimed = new WeakSet<Event>();

function ghostOf(source: HTMLElement): HTMLElement {
  const rect = source.getBoundingClientRect();
  const width = source.offsetWidth || rect.width;
  const height = source.offsetHeight || rect.height;
  const ghost = source.cloneNode(true) as HTMLElement;
  for (const node of [ghost, ...ghost.querySelectorAll('*')]) {
    for (const { name } of [...node.attributes]) {
      if (name === 'id' || (name.startsWith('data-') && !name.startsWith('data-v-'))) node.removeAttribute(name);
    }
  }
  ghost.setAttribute('aria-hidden', 'true');
  Object.assign(ghost.style, {
    position: 'fixed',
    left: `${rect.left + (rect.width - width) / 2}px`,
    top: `${rect.top + (rect.height - height) / 2}px`,
    width: `${width}px`,
    height: `${height}px`,
    margin: '0',
    boxSizing: 'border-box',
    transform: 'none',
    transition: 'none',
    pointerEvents: 'none',
    zIndex: '2147483647',
  });
  source.ownerDocument.body.appendChild(ghost);
  return ghost;
}

export function startPointerDrag(press: PointerEvent, dragged: ElementRef, board: BoardInteraction, hooks: PointerDragHooks = {}): void {
  if (!press.isPrimary || press.button !== 0 || claimed.has(press)) return;
  claimed.add(press);
  const source = press.currentTarget as HTMLElement;
  const doc = source.ownerDocument;
  const win = doc.defaultView!;
  let ghost: HTMLElement | null = null;
  let over: Element | null = null;
  let at = { x: press.clientX, y: press.clientY };
  let stopWatch = (): void => {};

  const hover = () => {
    const target = dropTargetAt(doc, at.x, at.y, board);
    if ((target?.node ?? null) === over) return;
    over = target?.node ?? null;
    board.setHoveredDropTarget(target?.ref ?? null);
  };

  const move = (e: PointerEvent) => {
    if (e.pointerId !== press.pointerId) return;
    if (e.buttons === 0) return finish();
    at = { x: e.clientX, y: e.clientY };
    const dx = at.x - press.clientX;
    const dy = at.y - press.clientY;
    if (!ghost) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      if (!board.startDrag(dragged)) return finish();
      ghost = ghostOf(source);
      stopWatch = watch(() => board.dropTargets, hover);
      hooks.onDragStart?.();
    }
    ghost.style.translate = `${dx}px ${dy}px`;
    hover();
  };

  const up = (e: PointerEvent) => {
    if (e.pointerId !== press.pointerId) return;
    if (ghost) {
      const target = dropTargetAt(doc, e.clientX, e.clientY, board);
      if (target) board.triggerDrop(target.ref);
      swallowNextClick(win);
    }
    finish();
  };

  const cancel = (e: PointerEvent) => {
    if (e.pointerId === press.pointerId) finish();
  };

  // A pressed image or link would start a native drag, which cancels the pointer.
  const noNativeDrag = (e: DragEvent) => e.preventDefault();

  function finish(): void {
    win.removeEventListener('pointermove', move);
    win.removeEventListener('pointerup', up);
    win.removeEventListener('pointercancel', cancel);
    win.removeEventListener('blur', finish);
    doc.removeEventListener('dragstart', noNativeDrag, true);
    if (!ghost) return;
    stopWatch();
    ghost.remove();
    hooks.onDragEnd?.();
    if (board.isDragging) board.endDrag();
  }

  win.addEventListener('pointermove', move);
  win.addEventListener('pointerup', up);
  win.addEventListener('pointercancel', cancel);
  win.addEventListener('blur', finish);
  doc.addEventListener('dragstart', noNativeDrag, true);
}

function swallowNextClick(win: Window): void {
  const swallow = (e: Event) => {
    e.stopPropagation();
    e.preventDefault();
  };
  win.addEventListener('click', swallow, { capture: true, once: true });
  // The click, when there is one, is dispatched in the same task as the pointerup.
  win.setTimeout(() => win.removeEventListener('click', swallow, { capture: true }), 0);
}
