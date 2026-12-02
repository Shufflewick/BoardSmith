import { nextTick, watch, type ComputedRef, type InjectionKey, type Ref } from 'vue';
import type { BoardInteraction, ElementRef } from '../../composables/useBoardInteraction.js';
import { boardCellStates } from '../../composables/useElementBoardState.js';
import { useSelectableGrid } from '../../composables/useSelectable.js';
import { parseImageInfo, type ImageInfo } from '../../utils/image.js';
import { isHiddenPlaceholder } from '../../../engine/element/hidden-placeholder.js';
import { isGameAttributeName } from '../../../engine/element/engine-attributes.js';
import type { PlayerRef } from '../../types.js';
import { findElement } from '../../composables/useGameViewHelpers.js';

export interface GameElement {
  id: number;
  name?: string;
  className: string;
  attributes?: Record<string, unknown>;
  children?: GameElement[];
  childCount?: number;
  zoneVisibility?: { mode: string };
}

export const STANDS_ON_KEY: InjectionKey<() => ElementRef | undefined> = Symbol('bs:standsOn');

export const GAME_VIEW_KEY: InjectionKey<Ref<GameElement | null | undefined>> = Symbol('bs:gameView');

export type PieceVisual =
  | { kind: 'image'; src: string }
  | { kind: 'sprite'; image: Extract<ImageInfo, { type: 'sprite' }> }
  | { kind: 'token'; color: string; label: string };

export type GridResult =
  | { ok: true; rows: number; cols: number; position: (cell: GameElement) => { row: number; col: number } }
  | { ok: false; error: string };

export function resolvePieceVisual(element: GameElement): PieceVisual {
  const attrs = element.attributes ?? {};
  const images = attrs.$images;

  if (typeof images === 'string') {
    return { kind: 'image', src: images };
  }

  if (images !== null && typeof images === 'object') {
    const face = parseImageInfo((images as Record<string, unknown>).face);
    if (face?.type === 'url') return { kind: 'image', src: face.src };
    if (face?.type === 'sprite') return { kind: 'sprite', image: face };
  }

  const player = attrs.player as { color?: string } | undefined;
  return {
    kind: 'token',
    color: player?.color ?? '#888888',
    label: element.name ?? element.className,
  };
}

export function gameAttributeRows(element: GameElement, root: GameElement | null | undefined): [string, string][] {
  const attrs = element.attributes ?? {};
  return Object.entries(attrs)
    .filter(([key]) => key !== 'notation' && isGameAttributeName(key, attrs.$type))
    .map(([key, value]) => [key, attributeText(value, root)]);
}

type AttributeRef = Partial<PlayerRef> & { __elementId?: number; __elementRef?: string };

function attributeText(value: unknown, root: GameElement | null | undefined): string {
  if (Array.isArray(value)) return value.map((item) => attributeText(item, root)).join(', ');
  if (value === null || typeof value !== 'object') return String(value);
  const ref = value as AttributeRef;
  if (ref.__playerRef !== undefined) return ref.name ?? `Seat ${ref.seat}`;
  if (ref.__elementId !== undefined || ref.__elementRef !== undefined) return referencedName(ref, root);
  return Object.entries(value).map(([key, nested]) => `${key} ${attributeText(nested, root)}`).join(', ');
}

function referencedName(ref: AttributeRef, root: GameElement | null | undefined): string {
  const target = ref.__elementId !== undefined
    ? findElement(root, { id: ref.__elementId })
    : ref.__elementRef?.split('/').reduce<GameElement | undefined>((at, index) => at?.children?.[Number(index)], root ?? undefined);
  return target ? (target.name ?? target.className) : 'unseen';
}

// Never guesses coordinate names or uses tree order: boards built column by column or with gaps are common.
export function resolveGridSize(element: GameElement): GridResult {
  const rowCoord = element.attributes?.$rowCoord as string | undefined;
  const colCoord = element.attributes?.$colCoord as string | undefined;
  if (!rowCoord || !colCoord) {
    return { ok: false, error: `${cantRender(element, 'Grid')} — declare $rowCoord/$colCoord on the Grid element` };
  }
  const error = cellCoordinateError(element, rowCoord, colCoord, 'Grid');
  if (error) return { ok: false, error };
  const children = placedCells(element, rowCoord, colCoord);
  const coord = (cell: GameElement, name: string) => cell.attributes![name] as number;
  const [minRow, rows] = span(children.map((c) => coord(c, rowCoord)));
  const [minCol, cols] = span(children.map((c) => coord(c, colCoord)));
  return {
    ok: true,
    rows,
    cols,
    position: (cell) => ({ row: coord(cell, rowCoord) - minRow, col: coord(cell, colCoord) - minCol }),
  };
}

const cantRender = (board: GameElement, kind: BoardKind) => `${kind} "${board.name ?? board.id}" can't render`;

type BoardKind = 'Grid' | 'Hex board';

const hasCoordinates = (cell: GameElement, first: string, second: string) =>
  typeof cell.attributes?.[first] === 'number' && typeof cell.attributes?.[second] === 'number';

export function placedCells(element: GameElement, first: string, second: string): GameElement[] {
  return (element.children ?? []).filter((child) => !isHiddenPlaceholder(child) || hasCoordinates(child, first, second));
}

export function cellCoordinateError(element: GameElement, first: string, second: string, kind: BoardKind): string | undefined {
  for (const child of placedCells(element, first, second)) {
    const missing = [first, second].find((name) => typeof child.attributes?.[name] !== 'number');
    if (missing) {
      return `${cantRender(element, kind)}: cell "${child.name ?? child.id}" has no numeric "${missing}"; give every cell numeric ${first} and ${second} values`;
    }
  }
  return undefined;
}

function span(values: number[]): [number, number] {
  if (values.length === 0) return [0, 0];
  const min = values.reduce((a, b) => Math.min(a, b));
  const max = values.reduce((a, b) => Math.max(a, b));
  return [min, max - min + 1];
}

export function useBoardCells(
  boardInteraction: BoardInteraction | undefined,
  cells: ComputedRef<GameElement[]>,
  position: (cell: GameElement) => { row: number; col: number },
  elementType: string,
) {
  const states = boardCellStates(boardInteraction);
  const { cellIdentity, isCellDisabled } = states;

  function activateCell(cell: GameElement) {
    if (!boardInteraction) return;
    if (isCellDisabled(cell)) return;
    if (boardInteraction.isSelectableElement(cellIdentity(cell))) {
      boardInteraction.triggerElementSelect(cellIdentity(cell));
    } else if (cell.name) {
      boardInteraction.selectElement(cellIdentity(cell));
    }
  }

  const grid = useSelectableGrid(cells, position, cellIdentity, boardInteraction, activateCell, elementType, states.isCellActionSelectable);

  watch(
    () => boardInteraction?.boardFocusRequest,
    (tick) => {
      if (!tick) return;
      if (!grid.focusFirstCandidate()) return;
      void nextTick(grid.focusCursorCell);
    },
  );

  return { ...states, ...grid, activateCell };
}
