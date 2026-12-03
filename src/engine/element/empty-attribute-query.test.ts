import { describe, it, expect } from 'vitest';
import { Game, Player, Piece, Space, type GameOptions } from '../index.js';

class Plot extends Space<FarmGame> {
  empty = false;
}

class FarmGame extends Game<FarmGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Plot]);
    this.create(Plot, 'occupied', { empty: true }).create(Piece, 'crop');
    this.create(Plot, 'vacant', { empty: false });
  }
}

describe('an element query on a game attribute named empty', () => {
  it('matches the attribute, not whether the element holds anything', () => {
    const game = new FarmGame({ playerCount: 2, seed: 'empty-attribute' });

    expect(game.all(Plot, { empty: true }).map((plot) => plot.name)).toEqual(['occupied']);
    expect(game.all(Plot, { empty: false }).map((plot) => plot.name)).toEqual(['vacant']);
  });
});
