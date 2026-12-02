import { describe, it, expect } from 'vitest';
import { Game, Space, Action, eachPlayer, actionStep } from '../../src/engine/index.ts';
import { startGame } from './probe.mjs';

class TinyGame extends Game {
  constructor(options) {
    super(options);
    this.create(Space, 'board');
    this.registerAction(Action.create('pass').execute(() => ({ success: true })));
    this.setFlow({ root: eachPlayer({ do: actionStep({ actions: ['pass'] }) }) });
  }
}

const definition = { gameClass: TinyGame, gameType: 'tiny' };

describe('startGame', () => {
  it('builds a game whose element ids are the same every time', () => {
    const ids = () => startGame(definition, { playerCount: 2, options: {} }).game.all(Space).map((space) => space.id);
    expect(ids()).toEqual(ids());
  });
});
