import { describe, it, expect } from 'vitest';
import { Game, Space, Player } from '../index.js';

class NotationGame extends Game<NotationGame, Player> {}

class Square extends Space<NotationGame> {
  declare row: number;
  col!: number;
  get notation(): string {
    return `${String.fromCharCode(97 + this.col)}${8 - this.row}`;
  }
}

class Plain extends Space<NotationGame> {}

describe('notation getter serialization', () => {
  it('serializes a notation getter into attributes', () => {
    const game = new NotationGame({ playerCount: 2 });
    const square = game.create(Square, 'sq', { row: 4, col: 3 });
    const json = square.toJSON();
    expect(json.attributes.notation).toBe('d4');
    expect(json.attributes.row).toBe(4);
    expect(json.attributes.col).toBe(3);
  });

  it('does not invent a notation attribute for elements without the getter', () => {
    const game = new NotationGame({ playerCount: 2 });
    const plain = game.create(Plain, 'p');
    expect(plain.toJSON().attributes.notation).toBeUndefined();
  });
});
