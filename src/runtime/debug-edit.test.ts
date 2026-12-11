import { describe, it, expect, beforeEach } from 'vitest';
import { executeDebugEdit } from './debug-edit.js';
import type { DebugEdit } from '../engine/action/types.js';
import { Game, Space, Piece, Player } from '../engine/index.js';

class TestPiece extends Piece<TestGame> {
  value: number = 0;
}

class TestSpace extends Space<TestGame> {}

class TestGame extends Game<TestGame, Player> {}

describe('executeDebugEdit', () => {
  let game: TestGame;
  let board: TestSpace;
  let hand: TestSpace;

  beforeEach(() => {
    game = new TestGame({ playerCount: 2 });
    board = game.create(TestSpace, 'board');
    hand = game.create(TestSpace, 'hand');
  });

  it('rejects an unknown command type with an error naming the type', () => {
    const result = executeDebugEdit(game, { type: 'NOT_A_COMMAND' } as unknown as DebugEdit);
    expect(result.success).toBe(false);
    expect(result).toMatchObject({ success: false, error: expect.stringContaining('NOT_A_COMMAND') });
  });

  it('converts a thrown error into a failed result instead of propagating', () => {
    const outer = board.create(TestSpace, 'outer');
    const inner = outer.create(TestSpace, 'inner');
    const result = executeDebugEdit(game, { type: 'move', elementId: outer.id, destinationId: inner.id });
    expect(result).toMatchObject({ success: false, error: expect.stringMatching(/\S/) });
    expect(outer.parent).toBe(board);
  });

  describe('move', () => {
    it('reparents the element', () => {
      const piece = board.create(TestPiece, 'p');
      const result = executeDebugEdit(game, { type: 'move', elementId: piece.id, destinationId: hand.id });
      expect(result.success).toBe(true);
      expect(piece.parent).toBe(hand);
    });

    it("honours position 'first'", () => {
      hand.create(TestPiece, 'a');
      const b = board.create(TestPiece, 'b');
      executeDebugEdit(game, { type: 'move', elementId: b.id, destinationId: hand.id, position: 'first' });
      expect(hand.all(TestPiece).map((p) => p.name)).toEqual(['b', 'a']);
    });

    it('fails when the element is missing', () => {
      const result = executeDebugEdit(game, { type: 'move', elementId: 99999, destinationId: hand.id });
      expect(result.success).toBe(false);
      expect(result).toMatchObject({ success: false, error: expect.stringContaining('99999') });
    });

    it('fails when the destination is missing', () => {
      const piece = board.create(TestPiece, 'p');
      const result = executeDebugEdit(game, { type: 'move', elementId: piece.id, destinationId: 99999 });
      expect(result.success).toBe(false);
      expect(result).toMatchObject({ success: false, error: expect.stringContaining('Destination') });
      expect(piece.parent).toBe(board);
    });
  });

  describe('shuffle', () => {
    it('keeps every child, only reorders', () => {
      for (let i = 0; i < 20; i++) board.create(TestPiece, `p${i}`, { value: i });
      const result = executeDebugEdit(game, { type: 'shuffle', spaceId: board.id });
      expect(result.success).toBe(true);
      expect(board.all(TestPiece).map((p) => p.value).sort((a, b) => a - b))
        .toEqual(Array.from({ length: 20 }, (_, i) => i));
    });

    it('fails when the space is missing', () => {
      const result = executeDebugEdit(game, { type: 'shuffle', spaceId: 99999 });
      expect(result.success).toBe(false);
      expect(result).toMatchObject({ success: false, error: expect.stringContaining('99999') });
    });

    it('refuses a piece, naming it, instead of failing inside the engine (#818)', () => {
      const piece = board.create(TestPiece, 'card');
      const result = executeDebugEdit(game, { type: 'shuffle', spaceId: piece.id });
      expect(result).toEqual({
        success: false,
        error: `Element ${piece.id} ("card") is not a space, so it has no children to shuffle. Shuffle the space that holds it.`,
      });
    });
  });

  describe('reorder', () => {
    it('moves a child to the target index', () => {
      const pieces = ['a', 'b', 'c'].map((n) => board.create(TestPiece, n));
      const result = executeDebugEdit(game, { type: 'reorder', elementId: pieces[2].id, targetIndex: 0 });
      expect(result.success).toBe(true);
      expect(board.all(TestPiece).map((p) => p.name)).toEqual(['c', 'a', 'b']);
    });

    it('rejects an out-of-range index without disturbing the order', () => {
      const pieces = ['a', 'b'].map((n) => board.create(TestPiece, n));
      for (const targetIndex of [-1, 2]) {
        const result = executeDebugEdit(game, { type: 'reorder', elementId: pieces[0].id, targetIndex });
        expect(result.success).toBe(false);
        expect(result).toMatchObject({ success: false, error: expect.stringContaining('Invalid target index') });
      }
      expect(board.all(TestPiece).map((p) => p.name)).toEqual(['a', 'b']);
    });

    it('refuses an index that is not a whole number without disturbing the order (#818)', () => {
      const pieces = ['a', 'b', 'c'].map((n) => board.create(TestPiece, n));
      for (const targetIndex of [Number.NaN, 1.5]) {
        const result = executeDebugEdit(game, { type: 'reorder', elementId: pieces[2].id, targetIndex });
        expect(result).toEqual({
          success: false,
          error: `Invalid target index: ${targetIndex}. Use a whole number from 0 to 2.`,
        });
      }
      expect(board.all(TestPiece).map((p) => p.name)).toEqual(['a', 'b', 'c']);
    });

    it('fails for an element with no parent', () => {
      const result = executeDebugEdit(game, { type: 'reorder', elementId: game.id, targetIndex: 0 });
      expect(result.success).toBe(false);
      expect(result).toMatchObject({ success: false, error: expect.stringContaining('no parent') });
    });
  });
});
