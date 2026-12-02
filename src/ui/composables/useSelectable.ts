import { computed, nextTick, watch, type ComputedRef } from 'vue';
import { ref } from 'vue';
import { anchorAttrs, candidateAttrs } from './useBoardInteraction.js';
import type { BoardInteraction, ElementRef } from './useBoardInteraction.js';

/**
 * What `useSelectable().attrs` spreads onto an element: the ARIA button wiring
 * plus the `data-*` anchor and candidate attributes, whose names depend on the
 * element's identity.
 */
interface SelectableAttrs {
  role: 'button';
  tabindex: '0' | '-1';
  'aria-disabled': true | undefined;
  [dataAttribute: string]: string | true | undefined;
}

/**
 * Wire click and keydown (Enter/Space) to triggerElementSelect for a single element.
 *
 * @param boardInteraction - From tryUseBoardInteraction(); may be null or undefined
 * @param isActionSelectable - True when this element is a valid pick target
 * @param isDisabled - True when this element is disabled for selection
 * @param elementType - Your element kind (e.g. `'card'`, `'piece'`, `'die'`), the dedup
 *   key of `anchorAttrs()`'s missing-anchor dev warning, so each renderer warns once
 *
 * @returns { onActivate, onKeydown, attrs }
 *   - onActivate: bind to @click on the element root
 *   - onKeydown: bind to @keydown on the element root (handles Enter and Space only)
 *   - attrs: computed object; spread onto the element root with v-bind
 */
export function useSelectable(
  identity: () => ElementRef,
  boardInteraction: BoardInteraction | null | undefined,
  isActionSelectable: ComputedRef<boolean>,
  isDisabled: ComputedRef<boolean>,
  elementType?: string,
) {
  function handleActivate() {
    if (!boardInteraction || !isActionSelectable.value) return;
    if (isDisabled.value) return;
    boardInteraction.triggerElementSelect(identity());
  }

  const attrs = computed((): SelectableAttrs => ({
    role: 'button',
    tabindex: isActionSelectable.value ? '0' : '-1',
    'aria-disabled': isDisabled.value || undefined,
    ...anchorAttrs(identity(), elementType),
    ...candidateAttrs(boardInteraction?.candidateLabel(identity()) ?? null),
  }));

  return {
    onActivate: (_e?: MouseEvent) => handleActivate(),
    onKeydown: (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        handleActivate();
      }
    },
    attrs,
  };
}

/**
 * Manage roving-tabindex keyboard navigation for a 2D grid of board cells. The
 * composable owns both the cursor and DOM focus.
 *
 * @example
 * ```ts
 * const { currentIdx, handleGridKeydown, handleGridFocusIn, registerCell, cellAttrs } = useSelectableGrid(
 *   squares, // ComputedRef<Square[]>, in any order
 *   (sq) => ({ row: 8 - sq.rank, col: sq.file - 1 }),
 *   (sq) => ({ id: sq.id }),
 *   board,
 *   (sq) => board.triggerElementSelect({ id: sq.id }),
 *   'square',
 * );
 * ```
 *
 * The grid container should receive:
 *   role="grid"  aria-label="Game board, N by M"
 *
 * Each cell should receive:
 *   role="gridcell"  :tabindex="currentIdx === cellIndex ? '0' : '-1'"
 *
 * @param cells - All grid cells, in any order
 * @param position - A cell's row and column on the board. Arrow keys move to the
 *   nearest cell in the same row or column, so tree order and gaps never matter.
 * @param boardInteraction - From tryUseBoardInteraction(); may be null or undefined
 * @param onActivate - What Enter/Space does to a cell; see `handleGridKeydown` for
 *   which cell it is called with.
 * @param elementType - Your grid-cell kind (e.g. `'grid-cell'`, `'hex-cell'`), the
 *   dedup key of `anchorAttrs()`'s missing-anchor dev warning, so each renderer warns once
 * @param isCandidate - Whether a cell is a valid target for the choice being made.
 *   Supplying it makes the cursor candidate-aware (see `focusFirstCandidate`); omit
 *   it for a plain spatial cursor over every cell.
 *
 * @returns { currentIdx, focusCell, handleGridKeydown, handleGridFocusIn, registerCell,
 *            focusCursorCell, cellAttrs, candidateIndices, focusFirstCandidate }
 *   - currentIdx: reactive index of the cell that owns tabindex="0"
 *   - focusCell(i): move the cursor to cell i (clamped to valid range); not DOM focus
 *   - handleGridKeydown: bind to @keydown on the grid container: navigation and
 *     Enter/Space activation
 *   - handleGridFocusIn: bind to @focusin on the grid container element
 *   - registerCell(el, i): bind as each cell's :ref, so the composable can move focus
 *   - focusCursorCell: put DOM focus on the cursor's cell
 *   - cellAttrs(cell): the cell's anchor and candidate attributes
 *   - candidateIndices: indices of the cells that are valid targets right now
 *   - focusFirstCandidate: put the cursor on the first of them; returns whether it could
 */
export function useSelectableGrid<T>(
  cells: ComputedRef<T[]>,
  position: (cell: T) => { row: number; col: number },
  getIdentity: (cell: T) => ElementRef,
  boardInteraction: BoardInteraction | null | undefined,
  onActivate: (cell: T) => void,
  elementType?: string,
  isCandidate?: (cell: T) => boolean,
) {
  const currentIdx = ref(0);

  const cellEls: (HTMLElement | SVGElement)[] = [];

  /** Bind as each cell's `:ref`. */
  function registerCell(el: Element | null, idx: number) {
    // An unmounting cell reports null under its old index, which a live cell may hold by now; skip it and let the trim drop extras.
    if (el instanceof HTMLElement || el instanceof SVGElement) cellEls[idx] = el;
    cellEls.length = Math.min(cellEls.length, cells.value.length);
  }

  function cellIndexOf(node: Node | null): number {
    if (!node) return -1;
    for (let i = 0; i < cellEls.length; i++) {
      const el = cellEls[i];
      if (el && (el === node || el.contains(node))) return i;
    }
    return -1;
  }

  function gridOwnsFocus(): boolean {
    if (typeof document === 'undefined') return false;
    return cellIndexOf(document.activeElement) !== -1;
  }

  /**
   * Bind to `@focusin` on the grid container: the cursor follows real focus.
   *
   * `focusin` bubbles and `focus` does not, which is why this lives on the
   * container rather than on each cell — one listener that cannot be missed,
   * and it catches focus landing inside a cell as well as on it.
   */
  function handleGridFocusIn(e: FocusEvent) {
    const idx = cellIndexOf(e.target as Node | null);
    if (idx !== -1) currentIdx.value = idx;
  }

  /** Put DOM focus on the cursor's cell, so the tab stop and the focus ring agree. */
  function focusCursorCell() {
    cellEls[currentIdx.value]?.focus();
  }

  /**
   * Indices of the cells the current choice will actually accept, so the cursor
   * never leaves a keyboard player arrowing through cells that cannot be chosen.
   */
  const candidateIndices = computed<number[]>(() => {
    if (!isCandidate) return [];
    const out: number[] = [];
    cells.value.forEach((cell, i) => {
      if (isCandidate(cell)) out.push(i);
    });
    return out;
  });

  /**
   * Move the cursor to the first cell the current choice accepts. Returns false
   * (and leaves the cursor alone) when there is nothing to move to, so a caller
   * can fall back rather than silently doing nothing.
   */
  function focusFirstCandidate(): boolean {
    const first = candidateIndices.value[0];
    if (first === undefined) return false;
    currentIdx.value = first;
    return true;
  }

  watch(candidateIndices, (indices) => {
    if (indices.length === 0) return;
    if (indices.includes(currentIdx.value)) return;
    // Never move the cursor while the player has focus on the grid: candidates are re-offered every update (#190).
    if (gridOwnsFocus()) return;
    currentIdx.value = indices[0];
  }, { immediate: true });

  /**
   * Move the roving-tabindex cursor to cell i, clamped to [0, cells.length - 1].
   * It moves only the cursor, not DOM focus; call `focusCursorCell` to put focus on it.
   */
  function focusCell(i: number) {
    const len = cells.value.length;
    if (len === 0) return;
    currentIdx.value = Math.max(0, Math.min(len - 1, i));
  }

  const MOVES: Record<string, ['row' | 'col', 1 | -1, boolean]> = {
    ArrowRight: ['col', 1, false],
    ArrowLeft: ['col', -1, false],
    ArrowDown: ['row', 1, false],
    ArrowUp: ['row', -1, false],
    Home: ['col', -1, true],
    End: ['col', 1, true],
  };

  function moveCursorBy(key: string): boolean {
    const move = MOVES[key];
    if (!move) return false;
    const [axis, dir, farthest] = move;
    const cross = axis === 'row' ? 'col' : 'row';
    const current = cells.value[currentIdx.value];
    if (current === undefined) return true;
    const here = position(current);
    let best = -1;
    let bestDist = 0;
    cells.value.forEach((cell, i) => {
      const p = position(cell);
      const dist = (p[axis] - here[axis]) * dir;
      if (p[cross] !== here[cross] || dist <= 0) return;
      if (best === -1 || (farthest ? dist > bestDist : dist < bestDist)) {
        best = i;
        bestDist = dist;
      }
    });
    if (best !== -1) currentIdx.value = best;
    return true;
  }

  /**
   * Handle the grid's keyboard: Enter/Space activate, Arrow/Home/End navigate and
   * carry DOM focus with them. Bind to @keydown on the `role="grid"` container.
   *
   * When the event's target is inside a registered cell, the cursor moves to that
   * cell first, since a `.focus()` call does not always fire a focus event; Enter/Space
   * then activates it. Otherwise Enter/Space activates the cursor's cell.
   */
  function handleGridKeydown(e: KeyboardEvent) {
    const focusedIdx = cellIndexOf(e.target as Node | null);
    if (focusedIdx !== -1) currentIdx.value = focusedIdx;

    if (e.key === 'Enter' || e.key === ' ') {
      const cell = cells.value[currentIdx.value];
      if (cell) onActivate(cell);
      e.preventDefault();
      return;
    }

    if (!moveCursorBy(e.key)) return;
    e.preventDefault();
    void nextTick(focusCursorCell);
  }

  /**
   * Return the anchor and candidate attributes for a single grid cell.
   * Delegates entirely to anchorAttrs and candidateAttrs — the single sources
   * of those attribute names.
   * Bind via `v-bind="cellAttrs(cell)"` on each cell root element.
   */
  function cellAttrs(cell: T): Record<string, string> {
    const identity = getIdentity(cell);
    return {
      ...anchorAttrs(identity, elementType),
      ...candidateAttrs(boardInteraction?.candidateLabel(identity) ?? null),
    };
  }

  return {
    currentIdx,
    focusCell,
    handleGridKeydown,
    handleGridFocusIn,
    registerCell,
    focusCursorCell,
    cellAttrs,
    candidateIndices,
    focusFirstCandidate,
  };
}
