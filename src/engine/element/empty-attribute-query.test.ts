import { describe, it, expect } from 'vitest';
import { Game, Player, Piece, Space } from '../index.js';

class Plot extends Space<FarmGame> {
  empty = false;
}

class FarmGame extends Game<FarmGame, Player> {}

describe('an element query on a game attribute named empty', () => {
  it('matches the attribute, not whether the element holds anything', () => {
    const game = new FarmGame({ playerCount: 2, seed: 'empty-attribute' });
    game.registerElements([Plot]);
    const occupied = game.create(Plot, 'occupied', { empty: true });
    occupied.create(Piece, 'crop');
    game.create(Plot, 'vacant', { empty: false });

    expect(game.all(Plot, { empty: true }).map((plot) => plot.name)).toEqual(['occupied']);
    expect(game.all(Plot, { empty: false }).map((plot) => plot.name)).toEqual(['vacant']);
  });
});
