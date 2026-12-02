import { describe, it, expect } from 'vitest';
import { Game, Space, Piece, Player } from '../index.js';
import { serializedRoundTrip } from './serialized-round-trip.test-helper.js';

class BoardGame extends Game<BoardGame, Player> {}
class Board extends Space<BoardGame> {}
class Square extends Space<BoardGame> {}
class Checker extends Piece<BoardGame> {}

function buildGame(): BoardGame {
  const game = new BoardGame({ playerCount: 2 });
  const board = game.create(Board, 'board');
  const square = board.create(Square, 'a1');
  square.create(Checker, 'checker');
  return game;
}

describe('snapshot restore preserves element.game', () => {
  it('a nested element keeps its game back-reference after restore', async () => {
    const game = buildGame();
    const restored = await serializedRoundTrip(game, BoardGame);
    const checker = restored.first(Board)!.first(Square)!.first(Checker)!;

    expect(checker.game).toBe(restored);
  });

  it('remove() works on a nested element after restore (the checkers-capture crash)', async () => {
    const game = buildGame();
    const restored = await serializedRoundTrip(game, BoardGame);
    const checker = restored.first(Board)!.first(Square)!.first(Checker)!;

    expect(() => checker.remove()).not.toThrow();
    expect(restored.pile.count(Checker)).toBe(1);
  });
});
