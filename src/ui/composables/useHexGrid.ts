import { computed, type ComputedRef } from 'vue';
import { findElement } from './useGameViewHelpers.js';
import { cellCoordinateError, placedCells } from '../components/auto-ui/auto-ui-helpers.js';
import type { GameViewElement, BaseElementAttributes } from '../types.js';
import type { HexOrientation } from '../../engine/element/hex-grid.js';
import { hexCoordinateNames } from '../../engine/element/hex-coordinates.js';

export interface HexGridOptions {
  /** Function that returns the current game view */
  gameView: () => GameViewElement | null | undefined;
  /** Class name of the board element (default: 'Board') */
  boardClassName?: string;
  /** Class name of cell elements (default: 'Cell') */
  cellClassName?: string;
  /** Attribute name for q coordinate (default: the board's `$qCoord`, else 'q') */
  qAttr?: string;
  /** Attribute name for r coordinate (default: the board's `$rCoord`, else 'r') */
  rAttr?: string;
  /** Default hex size in pixels (default: 50, can be overridden by board attributes) */
  defaultHexSize?: number;
  /** Default orientation (default: 'pointy', can be overridden by board attributes) */
  defaultOrientation?: HexOrientation;
}

export interface HexPosition {
  x: number;
  y: number;
}

export interface HexBounds {
  minX: number;
  minY: number;
  width: number;
  height: number;
}

export interface HexGridReturn<TCell = GameViewElement> {
  /** The board element */
  board: ComputedRef<GameViewElement | null | undefined>;
  /** All cell elements */
  cells: ComputedRef<TCell[]>;
  /** Current hex size (from board attributes or default) */
  hexSize: ComputedRef<number>;
  /** Current orientation (from board attributes or default) */
  orientation: ComputedRef<HexOrientation>;
  /** Get cell at q/r coordinates */
  getCellAt: (q: number, r: number) => TCell | undefined;
  /** Get first child of a specific class at q/r */
  getChildAt: (q: number, r: number, className: string) => GameViewElement | undefined;
  /** Convert axial coordinates to pixel position */
  getHexPosition: (q: number, r: number) => HexPosition;
  /** Generate SVG polygon points for a hex (scale 1.0 = full size) */
  getHexPoints: (scale?: number) => string;
  /** Calculate SVG viewBox bounds for all cells */
  hexGridBounds: ComputedRef<HexBounds>;
  /** Get hex distance between two cells (in hex steps) */
  hexDistance: (q1: number, r1: number, q2: number, r2: number) => number;
  /** Get neighboring hex coordinates */
  getNeighbors: (q: number, r: number) => Array<{ q: number; r: number }>;
}

const NEIGHBORS = [
  { q: 1, r: 0 },
  { q: 1, r: -1 },
  { q: 0, r: -1 },
  { q: -1, r: 0 },
  { q: -1, r: 1 },
  { q: 0, r: 1 },
];

export function hexCoordNames(board: { attributes?: Record<string, unknown> }): { q: string; r: string } {
  const attrs = board.attributes ?? {};
  const system = attrs.$coordSystem;
  if (system !== undefined && system !== 'axial') {
    throw new Error(
      `This hex board sets $coordSystem '${String(system)}', but BoardSmith supports only 'axial'. ` +
      `Give each cell axial coordinates in the attributes named by $qCoord/$rCoord, and remove $coordSystem.`,
    );
  }
  const [q, r] = hexCoordinateNames(attrs);
  return { q, r };
}

/**
 * Create hex grid utilities for a hexagonal game board.
 */
export function useHexGrid<TCell = GameViewElement>(
  options: HexGridOptions
): HexGridReturn<TCell> {
  const {
    gameView,
    boardClassName = 'Board',
    cellClassName = 'Cell',
    defaultHexSize = 50,
    defaultOrientation = 'pointy',
  } = options;

  const board = computed(() => {
    const view = gameView();
    if (!view) return null;
    const found = findElement(view, { className: boardClassName });
    if (found) hexCoordNames(found);
    return found;
  });

  function getAttrs(element: GameViewElement): BaseElementAttributes & Record<string, unknown> {
    return (element.attributes ?? {}) as BaseElementAttributes & Record<string, unknown>;
  }

  const hexSize = computed(() => {
    if (!board.value) return defaultHexSize;
    const attrs = getAttrs(board.value);
    return attrs.$hexSize ?? defaultHexSize;
  });

  const orientation = computed<HexOrientation>(() => {
    if (!board.value) return defaultOrientation;
    const attrs = getAttrs(board.value);
    return attrs.$hexOrientation ?? defaultOrientation;
  });

  const cells = computed<TCell[]>(() => {
    if (!board.value?.children) return [];
    const { q, r } = coordAttrs.value;
    const scope = { ...board.value, children: board.value.children.filter((c) => c.className === cellClassName) };
    const error = cellCoordinateError(scope, q, r, 'Hex board');
    if (error) throw new Error(error);
    return placedCells(scope, q, r) as unknown as TCell[];
  });

  const coordAttrs = computed(() => {
    const names = hexCoordNames(board.value ?? {});
    return { q: options.qAttr ?? names.q, r: options.rAttr ?? names.r };
  });

  const cellMap = computed<Map<string, TCell>>(() => {
    const map = new Map<string, TCell>();
    const { q: qAttr, r: rAttr } = coordAttrs.value;
    for (const cell of cells.value) {
      const attrs = getAttrs(cell as unknown as GameViewElement);
      map.set(`${attrs[qAttr as keyof typeof attrs]},${attrs[rAttr as keyof typeof attrs]}`, cell);
    }
    return map;
  });

  function getKey(q: number, r: number): string {
    return `${q},${r}`;
  }

  function getCellAt(q: number, r: number): TCell | undefined {
    return cellMap.value.get(getKey(q, r));
  }

  function getChildAt(q: number, r: number, className: string): GameViewElement | undefined {
    const cell = getCellAt(q, r) as GameViewElement | undefined;
    if (!cell?.children) return undefined;
    return cell.children.find((c) => c.className === className);
  }

  function getHexPosition(q: number, r: number): HexPosition {
    return hexToPixel(q, r, hexSize.value, orientation.value);
  }

  function getHexPoints(scale: number = 1): string {
    return getHexPolygonPoints(hexSize.value, orientation.value, scale);
  }

  const hexGridBounds = computed<HexBounds>(() => {
    const { q: qAttr, r: rAttr } = coordAttrs.value;
    return hexBounds(
      cells.value.map((cell) => {
        const attrs = getAttrs(cell as unknown as GameViewElement);
        return getHexPosition(attrs[qAttr as keyof typeof attrs] as number, attrs[rAttr as keyof typeof attrs] as number);
      }),
      hexSize.value,
    );
  });

  function hexDistance(q1: number, r1: number, q2: number, r2: number): number {
    return calculateHexDistance(q1, r1, q2, r2);
  }

  function getNeighbors(q: number, r: number): Array<{ q: number; r: number }> {
    return NEIGHBORS.map((offset) => ({
      q: q + offset.q,
      r: r + offset.r,
    }));
  }

  return {
    board,
    cells,
    hexSize,
    orientation,
    getCellAt,
    getChildAt,
    getHexPosition,
    getHexPoints,
    hexGridBounds,
    hexDistance,
    getNeighbors,
  };
}

/**
 * Standalone hex position calculation (for use without the full composable).
 */
export function hexToPixel(
  q: number,
  r: number,
  hexSize: number,
  orientation: HexOrientation = 'pointy'
): HexPosition {
  if (orientation === 'pointy') {
    return {
      x: hexSize * (Math.sqrt(3) * q + (Math.sqrt(3) / 2) * r),
      y: hexSize * ((3 / 2) * r),
    };
  } else {
    return {
      x: hexSize * ((3 / 2) * q),
      y: hexSize * ((Math.sqrt(3) / 2) * q + Math.sqrt(3) * r),
    };
  }
}

export function hexBounds(positions: readonly HexPosition[], size: number): HexBounds {
  if (!positions.length) return { minX: 0, minY: 0, width: 400, height: 400 };

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const pos of positions) {
    minX = Math.min(minX, pos.x - size);
    maxX = Math.max(maxX, pos.x + size);
    minY = Math.min(minY, pos.y - size);
    maxY = Math.max(maxY, pos.y + size);
  }

  return {
    minX: minX - size,
    minY: minY - size,
    width: maxX - minX + size * 2,
    height: maxY - minY + size * 2,
  };
}

/**
 * Standalone hex polygon points generation.
 */
export function getHexPolygonPoints(
  hexSize: number,
  orientation: HexOrientation = 'pointy',
  scale: number = 1
): string {
  const size = hexSize * scale;
  const points: string[] = [];

  for (let i = 0; i < 6; i++) {
    const angleDeg = orientation === 'pointy' ? 60 * i - 30 : 60 * i;
    const angleRad = (Math.PI / 180) * angleDeg;
    const x = size * Math.cos(angleRad);
    const y = size * Math.sin(angleRad);
    points.push(`${x},${y}`);
  }

  return points.join(' ');
}

/**
 * Calculate hex distance between two axial coordinates.
 */
export function calculateHexDistance(q1: number, r1: number, q2: number, r2: number): number {
  const x1 = q1, z1 = r1, y1 = -x1 - z1;
  const x2 = q2, z2 = r2, y2 = -x2 - z2;
  return Math.max(Math.abs(x1 - x2), Math.abs(y1 - y2), Math.abs(z1 - z2));
}
