/** A step across a grid: rows down, then columns right. */
export type Offset = readonly [rows: number, cols: number];

/** Where a cell sits: its row from the top and its column from the left, both from 0. */
export interface Cell {
  readonly row: number;
  readonly col: number;
}

/** The ways out of a cell: a square's four sides, its four corners, and a hex's six sides. */
export const directions = {
  orthogonal: [[-1, 0], [0, -1], [0, 1], [1, 0]],
  diagonal: [[-1, -1], [-1, 1], [1, -1], [1, 1]],
  hex: [[-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0]],
} as const satisfies Record<string, readonly Offset[]>;

/** A board of cells named as on a chess board: a column letter, then the row counted from the bottom (`a1` is bottom left). */
export interface Board {
  /** Every cell's name, row by row from the top, each row left to right. */
  readonly cells: readonly string[];
  /** Set on a grid of hexes. */
  readonly hex?: true;
  cell(name: string): Cell;
  /** The cell `times` steps of `by` away, or null off the board. */
  offset(name: string, by: Offset, times?: number): string | null;
  /** The cells next to this one: the grid's own sides unless other directions are given. */
  neighbors(name: string, ways?: readonly Offset[]): string[];
  /** Every cell from this one to the edge in one direction, nearest first, leaving out this one. */
  ray(name: string, direction: Offset): string[];
  /** The cells strictly between two cells on one straight line, or null when no line joins them. */
  between(from: string, to: string): string[] | null;
}

function grid(cols: number, rows: number, sides: readonly Offset[], lines: readonly Offset[]): Board {
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || cols > 26 || rows < 1) {
    throw new Error(`A grid needs 1 to 26 columns and at least 1 row, got ${cols} by ${rows}.`);
  }
  const nameAt = (row: number, col: number): string | null => (row >= 0 && row < rows && col >= 0 && col < cols ? `${String.fromCharCode(97 + col)}${rows - row}` : null);
  const places = new Map<string, Cell>();
  for (let row = 0; row < rows; row += 1) for (let col = 0; col < cols; col += 1) places.set(nameAt(row, col)!, { row, col });
  const cell = (name: string): Cell => {
    const found = places.get(name);
    if (found === undefined) throw new Error(`There is no cell ${name} on this ${cols} by ${rows} grid.`);
    return found;
  };
  const offset = (name: string, [dRow, dCol]: Offset, times = 1): string | null => {
    if (![dRow, dCol, times].every(Number.isInteger)) throw new Error(`A step across a grid is a whole number of rows and columns, a whole number of times; got [${dRow}, ${dCol}] ${times} times.`);
    const { row, col } = cell(name);
    return nameAt(row + dRow * times, col + dCol * times);
  };
  const ray = (name: string, direction: Offset): string[] => {
    if (direction[0] === 0 && direction[1] === 0) throw new Error(`A ray needs a direction that moves: got [0, 0].`);
    const found: string[] = [];
    for (let next = offset(name, direction); next !== null; next = offset(next, direction)) found.push(next);
    return found;
  };
  return {
    cells: [...places.keys()],
    cell,
    offset,
    neighbors: (name, ways = sides) => ways.map((way) => offset(name, way)).filter((next) => next !== null),
    ray,
    between: (from, to) => {
      cell(to);
      for (const line of lines) {
        const path = ray(from, line);
        const at = path.indexOf(to);
        if (at >= 0) return path.slice(0, at);
      }
      return null;
    },
  };
}

/** A grid of squares. Its neighbours share a side; its lines run along rows, columns and diagonals. */
export function squareGrid(cols: number, rows: number): Board {
  return grid(cols, rows, directions.orthogonal, [...directions.orthogonal, ...directions.diagonal]);
}

/** A rhombus of hexes, as a Hex board is laid out: each row sits half a hex right of the one above. Neighbours and lines run along the six sides. */
export function hexGrid(cols: number, rows: number): Board {
  return { ...grid(cols, rows, directions.hex, directions.hex), hex: true };
}
