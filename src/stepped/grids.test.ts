import { describe, expect, it } from 'vitest';
import { directions, hexGrid, squareGrid } from './index.js';

describe('a square grid', () => {
  const board = squareGrid(8, 8);

  it('names its cells as a chess board does, row by row from the top', () => {
    expect(board.cells).toHaveLength(64);
    expect(board.cells.slice(0, 3)).toEqual(['a8', 'b8', 'c8']);
    expect(board.cells.at(-1)).toBe('h1');
    expect(board.cell('a8')).toEqual({ row: 0, col: 0 });
    expect(board.cell('h1')).toEqual({ row: 7, col: 7 });
  });

  it('refuses a cell it does not have, naming the grid', () => {
    expect(() => board.cell('i9')).toThrow('There is no cell i9 on this 8 by 8 grid.');
  });

  it('steps by an offset any number of times, and leaves the board as null', () => {
    expect(board.offset('b6', [1, 1])).toBe('c5');
    expect(board.offset('b6', [1, 1], 2)).toBe('d4');
    expect(board.offset('a8', [-1, 0])).toBeNull();
  });

  it('lists the orthogonal neighbours by default, or those of any directions it is given', () => {
    expect(board.neighbors('a8')).toEqual(['b8', 'a7']);
    expect(board.neighbors('d4', directions.diagonal)).toEqual(['c5', 'e5', 'c3', 'e3']);
  });

  it('refuses a step that is not a whole number of cells, or a ray that goes nowhere', () => {
    expect(() => board.offset('a8', [1, 0], 0.5)).toThrow('A step across a grid is a whole number of rows and columns, a whole number of times; got [1, 0] 0.5 times.');
    expect(() => board.offset('a8', [0.5, 0])).toThrow('got [0.5, 0] 1 times');
    expect(() => board.ray('a1', [0, 0])).toThrow('A ray needs a direction that moves: got [0, 0].');
  });

  it('casts a ray to the edge, nearest first', () => {
    expect(board.ray('f3', [1, 1])).toEqual(['g2', 'h1']);
    expect(board.ray('h1', [1, 1])).toEqual([]);
  });

  it('gives the cells strictly between two cells on one line, or null when no line joins them', () => {
    expect(board.between('a1', 'a4')).toEqual(['a2', 'a3']);
    expect(board.between('b6', 'd4')).toEqual(['c5']);
    expect(board.between('b6', 'c5')).toEqual([]);
    expect(board.between('a1', 'b3')).toBeNull();
  });

  it('refuses a size it cannot name', () => {
    expect(() => squareGrid(27, 3)).toThrow('A grid needs 1 to 26 columns and at least 1 row, got 27 by 3.');
  });
});

describe('a hex grid', () => {
  const board = hexGrid(11, 11);

  it('joins each cell to six neighbours, fewer at the edge', () => {
    expect(board.neighbors('f6')).toEqual(['f7', 'g7', 'e6', 'g6', 'e5', 'f5']);
    expect(board.neighbors('a11')).toEqual(['b11', 'a10']);
  });

  it('runs its lines along the six sides only', () => {
    expect(board.between('a11', 'a8')).toEqual(['a10', 'a9']);
    expect(board.between('a1', 'b3')).toBeNull();
    expect(board.ray('c1', directions.hex[1]!)).toEqual(['d2', 'e3', 'f4', 'g5', 'h6', 'i7', 'j8', 'k9']);
  });
});
