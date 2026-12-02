// A cell re-addressed in place is found at its old coordinates: take it out, change it, put it back.
import { isDevMode } from '../../utils/dev.js';
import { GameElement, reachPartition } from './game-element.js';
import { stateChanged } from './state-version.js';
import type { ElementClass, ElementFinder } from './types.js';

type CellMap = Map<unknown, Map<unknown, GameElement[]>>;

const cellMaps = new WeakMap<GameElement, CellMap>();

export function childrenChanged(parent: GameElement | undefined): void {
  if (!parent) return;
  cellMaps.delete(parent);
  stateChanged(parent._ctx);
}

export function firstCell<F extends GameElement>(
  grid: GameElement,
  cellClass: ElementClass,
  coordinates: readonly [string, string] | undefined,
  classNameOrFinder: ElementClass<F> | ElementFinder<F> | undefined,
  finders: ElementFinder<F>[],
  search: () => F | undefined,
): F | undefined {
  const coordinate = coordinates && cellQuery(cellClass, coordinates, classNameOrFinder, finders);
  if (!coordinate || grid._ctx._pit02RecordingActive) return search();

  const className = classNameOrFinder as ElementClass<F>;
  const layers = cellsOf(grid, cellClass, coordinates).get(coordinate[0])?.get(coordinate[1]);
  const cell = layers?.find((layer): layer is F => layer instanceof className);
  if (isDevMode()) {
    const searched = search();
    if (searched !== cell) throw coordinatesChanged(grid, finders[0] as Record<string, unknown>, cell, searched);
  }
  return reachPartition(cell);
}

function cellQuery(
  cellClass: ElementClass,
  [first, second]: readonly [string, string],
  classNameOrFinder: unknown,
  finders: readonly unknown[],
): [unknown, unknown] | undefined {
  const finder = finders[0];
  if (!isCellClass(classNameOrFinder, cellClass) || finders.length !== 1) return undefined;
  if (typeof finder !== 'object' || finder === null) return undefined;
  const keys = Object.keys(finder);
  if (keys.length !== 2 || !keys.includes(first) || !keys.includes(second)) return undefined;
  const values = finder as Record<string, unknown>;
  return [values[first], values[second]];
}

function isCellClass(value: unknown, cellClass: ElementClass): boolean {
  return typeof value === 'function' && (value === cellClass || value.prototype instanceof cellClass);
}

function cellsOf(grid: GameElement, cellClass: ElementClass, [first, second]: readonly [string, string]): CellMap {
  let cells = cellMaps.get(grid);
  if (cells) return cells;
  cells = new Map();
  for (const child of grid._t.children) {
    if (!(child instanceof cellClass)) continue;
    const attributes = child as unknown as Record<string, unknown>;
    let row = cells.get(attributes[first]);
    if (!row) cells.set(attributes[first], (row = new Map()));
    const layers = row.get(attributes[second]);
    if (layers) layers.push(child);
    else row.set(attributes[second], [child]);
  }
  // A projection's index would outlive the tree changes that drop the grid's own (#1791).
  if (GameElement._isLive(grid)) cellMaps.set(grid, cells);
  return cells;
}

function coordinatesChanged(
  grid: GameElement,
  asked: Record<string, unknown>,
  indexed: GameElement | undefined,
  searched: GameElement | undefined,
): Error {
  const name = (element: GameElement | undefined) =>
    element ? `"${element.name ?? element.constructor.name}"` : 'no cell';
  const coordinates = Object.entries(asked).map(([key, value]) => `${key}: ${String(value)}`).join(', ');
  return new Error(
    `Grid "${grid.name ?? grid.constructor.name}" looked up the cell at { ${coordinates} } and found ` +
      `${name(indexed)}, but searching the grid finds ${name(searched)}. A cell's coordinates ` +
      `changed while it was in the grid, and a grid finds its cells by the coordinates they had ` +
      `when they entered it.\n` +
      `  Fix: to give a cell new coordinates, take it out of the grid first (for example ` +
      `cell.reparent(holdingSpace)), change them, and put it back (cell.reparent(grid)).`,
  );
}
